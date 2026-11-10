import type { AgentHookEvent } from "../model/types";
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

// Only hooks that prove the agent is still running record its session; a late
// event after `session-end` must not bring a closed conversation back.
const RECORDING_HOOKS: ReadonlySet<AgentHookEvent["kind"]> = new Set([
  "session-start",
  "prompt",
]);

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

function without(resumes: AgentResumes, leafId: number): AgentResumes {
  if (!(leafId in resumes)) return resumes;
  const next = { ...resumes };
  delete next[leafId];
  return next;
}

/** Tracks which conversation each pane runs from the agent's own hooks. */
export function applyResumeHook(
  resumes: AgentResumes,
  event: AgentHookEvent,
): AgentResumes {
  if (event.agent !== "claude") return resumes;
  if (event.kind === "session-end") return without(resumes, event.paneId);
  if (!RECORDING_HOOKS.has(event.kind)) return resumes;
  if (!isResumableSessionId(event.sessionId)) return resumes;
  if (resumes[event.paneId]?.sessionId === event.sessionId) return resumes;
  return {
    ...resumes,
    [event.paneId]: { kind: "claude", sessionId: event.sessionId },
  };
}

export function forgetResume(
  resumes: AgentResumes,
  leafId: number,
): AgentResumes {
  return without(resumes, leafId);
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
