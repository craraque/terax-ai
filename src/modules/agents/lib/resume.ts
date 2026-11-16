import { validateAgentLaunchCommand } from "./launcher";

/** A coding-agent conversation to reopen in its pane on the next launch. */
export type AgentResume = { kind: "claude"; sessionId: string };

export type AgentResumeKind = AgentResume["kind"];

/** Leaf id -> the conversation running in it. */
export type AgentResumes = Readonly<Record<number, AgentResume>>;

// The id is typed into a shell, so only a canonical UUID is ever accepted.
const SESSION_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const RESUME_ARGS: Record<AgentResumeKind, (sessionId: string) => string> = {
  claude: (sessionId) => `--resume ${sessionId}`,
};

export function isResumableSessionId(value: unknown): value is string {
  return typeof value === "string" && SESSION_UUID.test(value);
}

/** Reads a persisted resume entry; null for anything malformed or unknown. */
export function parseAgentResume(value: unknown): AgentResume | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const { kind, sessionId } = value as Record<string, unknown>;
  if (kind !== "claude" || !isResumableSessionId(sessionId)) return null;
  return { kind, sessionId };
}

/**
 * The shell line that reopens the conversation, built from the user's start
 * command for that agent. Null when either part fails validation.
 */
export function agentResumeCommand(
  resume: AgentResume,
  launchCommand: string,
): string | null {
  const parsed = parseAgentResume(resume);
  const command = validateAgentLaunchCommand(launchCommand);
  if (!parsed || !command.ok) return null;
  return `${command.command} ${RESUME_ARGS[parsed.kind](parsed.sessionId)}`;
}

/**
 * The conversations to save: exactly what the process tree shows running now,
 * except for restored panes whose resume has not run yet (`waiting`), which
 * keep their saved entry untouched, and panes whose resume was just typed
 * (`starting`), which keep it until the agent shows up under their shell.
 */
export function reconcileResumes(
  resumes: AgentResumes,
  detected: AgentResumes,
  waiting: ReadonlySet<number>,
  starting: ReadonlySet<number>,
): AgentResumes {
  const next: Record<number, AgentResume> = {};
  for (const [key, resume] of Object.entries(detected)) {
    const leafId = Number(key);
    const parsed = parseAgentResume(resume);
    if (parsed && !waiting.has(leafId)) next[leafId] = parsed;
  }
  for (const [key, resume] of Object.entries(resumes)) {
    const leafId = Number(key);
    if (waiting.has(leafId) || (starting.has(leafId) && !(leafId in next))) {
      next[leafId] = resume;
    }
  }
  return sameResumes(resumes, next) ? resumes : next;
}

function sameResumes(a: AgentResumes, b: AgentResumes): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => {
    const mine = a[Number(key)];
    const other = b[Number(key)];
    return (
      other !== undefined &&
      other.kind === mine.kind &&
      other.sessionId === mine.sessionId
    );
  });
}

/** Drops entries for panes that no longer exist. */
export function retainResumes(
  resumes: AgentResumes,
  leafIds: ReadonlySet<number>,
): AgentResumes {
  let next: Record<number, AgentResume> | null = null;
  for (const key of Object.keys(resumes)) {
    const leafId = Number(key);
    if (leafIds.has(leafId)) continue;
    next ??= { ...resumes };
    delete next[leafId];
  }
  return next ?? resumes;
}

export type ResumeLaunch = { leafId: number; command: string };

/**
 * Splits restored resumes into the ones whose pane is mounted now (launch
 * them) and the ones still waiting for their tab to open.
 */
export function planResumeLaunches(
  pending: ReadonlySet<number>,
  resumes: AgentResumes,
  mountedLeafIds: ReadonlySet<number>,
  launchCommandFor: (kind: AgentResumeKind) => string,
): { launches: ResumeLaunch[]; pending: ReadonlySet<number> } {
  const launches: ResumeLaunch[] = [];
  let rest: Set<number> | null = null;
  for (const leafId of pending) {
    if (!mountedLeafIds.has(leafId)) continue;
    rest ??= new Set(pending);
    rest.delete(leafId);
    const resume = resumes[leafId];
    const command =
      resume && agentResumeCommand(resume, launchCommandFor(resume.kind));
    if (command) launches.push({ leafId, command });
  }
  return { launches, pending: rest ?? pending };
}
