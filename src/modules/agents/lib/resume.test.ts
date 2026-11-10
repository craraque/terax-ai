import { describe, expect, it } from "vitest";
import type { AgentHookEvent } from "../model/types";
import {
  type AgentResumes,
  agentResumeCommand,
  applyResumeHook,
  isResumableSessionId,
  parseAgentResume,
  planResumeLaunches,
  retainResumes,
} from "./resume";

const ID = "3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c";
const OTHER = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";

function hook(over: Partial<AgentHookEvent>): AgentHookEvent {
  return {
    paneId: 7,
    ptyId: 70,
    agent: "claude",
    kind: "session-start",
    sessionId: ID,
    at: 1,
    ...over,
  };
}

describe("session id validation", () => {
  it("accepts only canonical UUIDs", () => {
    expect(isResumableSessionId(ID)).toBe(true);
    expect(isResumableSessionId(ID.toUpperCase())).toBe(true);
    for (const bad of [
      "x; rm -rf ~",
      `${ID}; rm -rf ~`,
      `${ID}\n`,
      ` ${ID}`,
      `$(${ID})`,
      "3f2b8c1e9a4d4e7b8c2a1d5e6f7a8b9c",
      "3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9g",
      "",
      null,
      42,
      { toString: () => ID },
    ]) {
      expect(isResumableSessionId(bad)).toBe(false);
    }
  });

  it("parses only a known agent with a valid id", () => {
    expect(parseAgentResume({ kind: "claude", sessionId: ID })).toEqual({
      kind: "claude",
      sessionId: ID,
    });
    expect(
      parseAgentResume({ kind: "claude", sessionId: ID, extra: "$(boom)" }),
    ).toEqual({ kind: "claude", sessionId: ID });
    expect(parseAgentResume({ kind: "codex", sessionId: ID })).toBeNull();
    expect(
      parseAgentResume({ kind: "claude", sessionId: "x; rm -rf ~" }),
    ).toBeNull();
    expect(parseAgentResume({ kind: "claude" })).toBeNull();
    expect(parseAgentResume([ID])).toBeNull();
    expect(parseAgentResume("claude")).toBeNull();
    expect(parseAgentResume(undefined)).toBeNull();
  });
});

describe("agentResumeCommand", () => {
  it("appends the resume flag to the user's start command", () => {
    expect(
      agentResumeCommand({ kind: "claude", sessionId: ID }, "claude"),
    ).toBe(`claude --resume ${ID}`);
    expect(
      agentResumeCommand(
        { kind: "claude", sessionId: ID },
        "  claude --verbose ",
      ),
    ).toBe(`claude --verbose --resume ${ID}`);
  });

  it("refuses an unsafe id even when the caller skipped parsing", () => {
    expect(
      agentResumeCommand(
        { kind: "claude", sessionId: "x; rm -rf ~" },
        "claude",
      ),
    ).toBeNull();
  });

  it("refuses an invalid start command", () => {
    const resume = { kind: "claude", sessionId: ID } as const;
    expect(agentResumeCommand(resume, "")).toBeNull();
    expect(agentResumeCommand(resume, "claude\nrm -rf ~")).toBeNull();
  });
});

describe("applyResumeHook", () => {
  it("records the session from session-start and prompt hooks", () => {
    const started = applyResumeHook({}, hook({}));
    expect(started).toEqual({ 7: { kind: "claude", sessionId: ID } });
    const prompted = applyResumeHook(
      {},
      hook({ kind: "prompt", sessionId: OTHER }),
    );
    expect(prompted).toEqual({ 7: { kind: "claude", sessionId: OTHER } });
  });

  it("follows a new conversation in the same pane", () => {
    const first = applyResumeHook({}, hook({}));
    const cleared = applyResumeHook(
      applyResumeHook(first, hook({ kind: "session-end" })),
      hook({ sessionId: OTHER, reason: "clear" }),
    );
    expect(cleared).toEqual({ 7: { kind: "claude", sessionId: OTHER } });
  });

  it("forgets the pane when the agent ends its session", () => {
    const first = applyResumeHook({}, hook({}));
    expect(applyResumeHook(first, hook({ kind: "session-end" }))).toEqual({});
  });

  it("ignores other agents, unsafe ids and late non-recording hooks", () => {
    const empty: AgentResumes = {};
    expect(applyResumeHook(empty, hook({ agent: "codex" }))).toBe(empty);
    expect(applyResumeHook(empty, hook({ sessionId: "x; rm -rf ~" }))).toBe(
      empty,
    );
    expect(applyResumeHook(empty, hook({ sessionId: undefined }))).toBe(empty);
    expect(applyResumeHook(empty, hook({ kind: "stop" }))).toBe(empty);
    expect(applyResumeHook(empty, hook({ kind: "notification" }))).toBe(empty);
  });

  it("returns the same object when nothing changed", () => {
    const first = applyResumeHook({}, hook({}));
    expect(applyResumeHook(first, hook({ kind: "prompt" }))).toBe(first);
  });
});

describe("retainResumes", () => {
  it("drops panes that no longer exist", () => {
    const resumes: AgentResumes = {
      1: { kind: "claude", sessionId: ID },
      2: { kind: "claude", sessionId: OTHER },
    };
    expect(retainResumes(resumes, new Set([2]))).toEqual({
      2: { kind: "claude", sessionId: OTHER },
    });
    expect(retainResumes(resumes, new Set([1, 2]))).toBe(resumes);
  });
});

describe("planResumeLaunches", () => {
  const resumes: AgentResumes = {
    1: { kind: "claude", sessionId: ID },
    2: { kind: "claude", sessionId: OTHER },
  };
  const claude = () => "claude";

  it("launches only mounted panes and keeps the rest pending", () => {
    const plan = planResumeLaunches(
      new Set([1, 2]),
      resumes,
      new Set([1, 9]),
      claude,
    );
    expect(plan.launches).toEqual([
      { leafId: 1, command: `claude --resume ${ID}` },
    ]);
    expect([...plan.pending]).toEqual([2]);
  });

  it("keeps the pending set when nothing is mounted", () => {
    const pending = new Set([1, 2]);
    const plan = planResumeLaunches(pending, resumes, new Set(), claude);
    expect(plan.launches).toEqual([]);
    expect(plan.pending).toBe(pending);
  });

  it("drops a pending pane whose entry is gone or unsafe", () => {
    const unsafe = {
      3: { kind: "claude", sessionId: "x; rm -rf ~" },
    } as unknown as AgentResumes;
    const plan = planResumeLaunches(
      new Set([3, 4]),
      unsafe,
      new Set([3, 4]),
      claude,
    );
    expect(plan.launches).toEqual([]);
    expect(plan.pending.size).toBe(0);
  });
});
