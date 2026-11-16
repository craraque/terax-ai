import { invoke } from "@tauri-apps/api/core";
import { type AgentResume, isResumableSessionId } from "./resume";

/** How often the running conversations are read from the process tree. */
export const AGENT_SESSION_POLL_MS = 5_000;

type PtyAgentSession = { id: number; sessionId: string };

type PollOptions = {
  leafIdForPty: (ptyId: number) => number | null;
  onDetected: (detected: Record<number, AgentResume>) => void;
  intervalMs?: number;
};

/** Pty ids from the backend mapped to leaves; unsafe ids never get through. */
export function toLeafResumes(
  sessions: unknown,
  leafIdForPty: (ptyId: number) => number | null,
): Record<number, AgentResume> {
  const detected: Record<number, AgentResume> = {};
  if (!Array.isArray(sessions)) return detected;
  for (const entry of sessions as Partial<PtyAgentSession>[]) {
    if (typeof entry?.id !== "number") continue;
    if (!isResumableSessionId(entry.sessionId)) continue;
    const leafId = leafIdForPty(entry.id);
    if (leafId !== null) {
      detected[leafId] = { kind: "claude", sessionId: entry.sessionId };
    }
  }
  return detected;
}

/**
 * Reads which Claude Code conversation runs in each terminal now and every
 * `intervalMs` after, one request at a time, until the returned stop runs.
 * A failed read reports nothing, so a transient error never forgets panes.
 */
export function pollAgentSessions({
  leafIdForPty,
  onDetected,
  intervalMs = AGENT_SESSION_POLL_MS,
}: PollOptions): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const tick = async () => {
    timer = null;
    try {
      const sessions = await invoke<unknown>("pty_agent_sessions");
      if (!stopped) onDetected(toLeafResumes(sessions, leafIdForPty));
    } catch (e) {
      console.warn("[terax] could not read running agent sessions", e);
    }
    if (!stopped) timer = setTimeout(() => void tick(), intervalMs);
  };

  void tick();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
