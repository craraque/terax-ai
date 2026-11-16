//! Which Claude Code conversation runs in each terminal, read from the
//! process tree instead of the agent's hooks.
//!
//! While it runs, Claude Code keeps `~/.claude/sessions/<pid>.json` with its
//! current `sessionId` (updated after `/clear`) and removes it on exit. A
//! session belongs to a terminal when that process's parent is the
//! terminal's shell, i.e. Claude was started from the pane's prompt.

// Elsewhere `detect` reports nothing, leaving the parsing to the tests.
#![cfg_attr(not(any(target_os = "macos", target_os = "linux")), allow(dead_code))]

use std::fs;
use std::io::Read;
use std::path::Path;

/// Larger files are not Claude's small state file; never read them whole.
const MAX_SESSION_FILE: u64 = 64 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyAgentSession {
    /// The pty id.
    pub id: u32,
    pub session_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ClaudeProcess {
    pid: u32,
    session_id: String,
    updated_at: u64,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionFile {
    pid: u32,
    session_id: String,
    kind: Option<String>,
    updated_at: Option<u64>,
}

/// The id is typed into a shell by the frontend, so only a canonical UUID
/// (8-4-4-4-12 hex digits) is ever reported.
fn is_canonical_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => *b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

/// The pid a state file is named after: `<digits>.json`, nothing else.
fn file_pid(name: &str) -> Option<u32> {
    let digits = name.strip_suffix(".json")?;
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok()
}

fn parse_session_file(name: &str, contents: &[u8]) -> Option<ClaudeProcess> {
    let pid = file_pid(name)?;
    let file: SessionFile = serde_json::from_slice(contents).ok()?;
    if file.pid != pid || !is_canonical_uuid(&file.session_id) {
        return None;
    }
    if file
        .kind
        .as_deref()
        .is_some_and(|kind| kind != "interactive")
    {
        return None;
    }
    Some(ClaudeProcess {
        pid,
        session_id: file.session_id,
        updated_at: file.updated_at.unwrap_or(0),
    })
}

fn read_bounded(path: &Path) -> Option<Vec<u8>> {
    let file = fs::File::open(path).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut contents = Vec::new();
    file.take(MAX_SESSION_FILE + 1)
        .read_to_end(&mut contents)
        .ok()?;
    (contents.len() as u64 <= MAX_SESSION_FILE).then_some(contents)
}

fn read_sessions_dir(dir: &Path) -> Vec<ClaudeProcess> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name();
            let name = name.to_str()?;
            file_pid(name)?;
            parse_session_file(name, &read_bounded(&entry.path())?)
        })
        .collect()
}

/// Pairs each terminal (pty id, shell pid) with the conversation whose
/// process the shell started; the most recently updated one when several are.
fn match_sessions(
    shells: &[(u32, u32)],
    processes: &[ClaudeProcess],
    parent_of: impl Fn(u32) -> Option<u32>,
) -> Vec<PtyAgentSession> {
    let parents: Vec<(Option<u32>, &ClaudeProcess)> =
        processes.iter().map(|p| (parent_of(p.pid), p)).collect();
    let mut matched: Vec<PtyAgentSession> = shells
        .iter()
        .filter(|(_, shell_pid)| *shell_pid != 0)
        .filter_map(|&(id, shell_pid)| {
            parents
                .iter()
                .filter(|(parent, _)| *parent == Some(shell_pid))
                .max_by_key(|(_, p)| (p.updated_at, p.pid))
                .map(|(_, p)| PtyAgentSession {
                    id,
                    session_id: p.session_id.clone(),
                })
        })
        .collect();
    matched.sort_by_key(|s| s.id);
    matched
}

#[cfg(target_os = "macos")]
fn parent_pid(pid: u32) -> Option<u32> {
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::uninit();
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
    let written = unsafe {
        libc::proc_pidinfo(
            pid as libc::c_int,
            libc::PROC_PIDTBSDINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        )
    };
    if written != size {
        return None;
    }
    Some(unsafe { info.assume_init() }.pbi_ppid)
}

#[cfg(target_os = "linux")]
fn parent_pid(pid: u32) -> Option<u32> {
    let stat = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    super::foreground::stat_parent(&stat)
}

/// Conversations running in the given terminals. Empty where Claude Code's
/// per-process state is not mapped to shells (Windows, other Unixes).
pub(super) fn detect(shells: &[(u32, u32)]) -> Vec<PtyAgentSession> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        let Some(home) = dirs::home_dir() else {
            return Vec::new();
        };
        let processes = read_sessions_dir(&home.join(".claude").join("sessions"));
        if processes.is_empty() {
            return Vec::new();
        }
        match_sessions(shells, &processes, parent_pid)
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = shells;
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    const A: &str = "3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c";
    const B: &str = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";

    fn state(pid: u32, session_id: &str, extra: &str) -> String {
        format!(r#"{{"pid":{pid},"sessionId":"{session_id}","cwd":"/w","updatedAt":5{extra}}}"#)
    }

    fn process(pid: u32, session_id: &str, updated_at: u64) -> ClaudeProcess {
        ClaudeProcess {
            pid,
            session_id: session_id.into(),
            updated_at,
        }
    }

    #[test]
    fn only_canonical_uuids_are_reported() {
        assert!(is_canonical_uuid(A));
        assert!(is_canonical_uuid(&A.to_uppercase()));
        for bad in [
            "",
            "x; rm -rf ~",
            "3f2b8c1e9a4d4e7b8c2a1d5e6f7a8b9c",
            "3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9g",
            "3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c\n",
            " 3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9",
            "3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c; x",
        ] {
            assert!(!is_canonical_uuid(bad), "{bad:?}");
        }
    }

    #[test]
    fn parses_an_interactive_state_file() {
        let parsed = parse_session_file(
            "42.json",
            state(42, A, r#","kind":"interactive""#).as_bytes(),
        );
        assert_eq!(parsed, Some(process(42, A, 5)));
        // `kind` is optional; older versions did not write it.
        assert!(parse_session_file("42.json", state(42, A, "").as_bytes()).is_some());
    }

    #[test]
    fn rejects_unsafe_mismatched_or_non_interactive_files() {
        let bad = state(42, "x; rm -rf ~", "");
        assert_eq!(parse_session_file("42.json", bad.as_bytes()), None);
        assert_eq!(
            parse_session_file("43.json", state(42, A, "").as_bytes()),
            None
        );
        let sdk = state(42, A, r#","kind":"sdk-cli""#);
        assert_eq!(parse_session_file("42.json", sdk.as_bytes()), None);
        assert_eq!(parse_session_file("42.json", b"{not json"), None);
        assert_eq!(
            parse_session_file("42.json", br#"{"pid":"42","sessionId":"x"}"#),
            None
        );
        for name in ["42.abc.key", "42.json.bak", "x42.json", ".json", "-1.json"] {
            assert_eq!(file_pid(name), None, "{name}");
        }
    }

    #[test]
    fn reads_only_bounded_pid_named_state_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        fs::write(
            path.join("10.json"),
            state(10, A, r#","kind":"interactive""#),
        )
        .unwrap();
        fs::write(path.join("10.0123abcd.key"), state(10, B, "")).unwrap();
        fs::write(path.join("11.json"), "garbage").unwrap();
        fs::write(path.join("notes.json"), state(12, B, "")).unwrap();
        let padding = " ".repeat(MAX_SESSION_FILE as usize);
        fs::write(path.join("13.json"), state(13, B, &padding)).unwrap();
        fs::create_dir(path.join("14.json")).unwrap();

        assert_eq!(read_sessions_dir(path), vec![process(10, A, 5)]);
        assert!(read_sessions_dir(&path.join("missing")).is_empty());
    }

    #[test]
    fn a_conversation_belongs_to_the_shell_that_started_it() {
        let parents: HashMap<u32, u32> = HashMap::from([(100, 10), (200, 20), (300, 99)]);
        let processes = [process(100, A, 1), process(200, B, 1), process(300, A, 1)];
        let shells = [(1, 10), (2, 20), (3, 30), (4, 0)];

        let matched = match_sessions(&shells, &processes, |pid| parents.get(&pid).copied());
        assert_eq!(
            matched,
            vec![
                PtyAgentSession {
                    id: 1,
                    session_id: A.into()
                },
                PtyAgentSession {
                    id: 2,
                    session_id: B.into()
                },
            ]
        );
    }

    #[test]
    fn a_dead_or_foreign_process_is_ignored() {
        let processes = [process(100, A, 1)];
        assert!(match_sessions(&[(1, 10)], &processes, |_| None).is_empty());
        assert!(match_sessions(&[(1, 10)], &processes, |_| Some(11)).is_empty());
        // An unknown shell pid (0) never matches a parent of 0.
        assert!(match_sessions(&[(1, 0)], &processes, |_| Some(0)).is_empty());
    }

    #[test]
    fn the_most_recently_updated_conversation_wins_in_one_shell() {
        let processes = [process(100, A, 1), process(101, B, 9)];
        let matched = match_sessions(&[(1, 10)], &processes, |_| Some(10));
        assert_eq!(
            matched,
            vec![PtyAgentSession {
                id: 1,
                session_id: B.into()
            }]
        );
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn parent_pid_reads_the_real_process_table() {
        let child = std::process::Command::new("sleep")
            .arg("30")
            .spawn()
            .expect("spawn sleep");
        assert_eq!(parent_pid(child.id()), Some(std::process::id()));
        let mut child = child;
        let _ = child.kill();
        let _ = child.wait();
        assert_eq!(parent_pid(0x7fff_fff0), None);
    }
}
