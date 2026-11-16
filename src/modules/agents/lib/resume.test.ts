import { describe, expect, it } from "vitest";
import {
  type AgentResumes,
  agentResumeCommand,
  isResumableSessionId,
  parseAgentResume,
  planResumeLaunches,
  reconcileResumes,
  retainResumes,
} from "./resume";

const ID = "3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c";
const OTHER = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";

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

describe("reconcileResumes", () => {
  const none: ReadonlySet<number> = new Set();
  const a = { kind: "claude", sessionId: ID } as const;
  const b = { kind: "claude", sessionId: OTHER } as const;

  it("records exactly the conversations running now", () => {
    expect(reconcileResumes({}, { 1: a, 2: b }, none, none)).toEqual({
      1: a,
      2: b,
    });
    // An agent that exited is no longer resumed; a /clear follows the new id.
    expect(reconcileResumes({ 1: a, 2: b }, { 2: a }, none, none)).toEqual({
      2: a,
    });
  });

  it("never drops or overwrites a restored pane that has not resumed", () => {
    const resumes: AgentResumes = { 1: a, 2: b };
    const waiting = new Set([1, 2]);
    expect(reconcileResumes(resumes, {}, waiting, none)).toBe(resumes);
    expect(reconcileResumes(resumes, { 1: b }, waiting, none)).toBe(resumes);
    expect(reconcileResumes(resumes, { 3: a }, waiting, none)).toEqual({
      1: a,
      2: b,
      3: a,
    });
  });

  it("keeps a just-resumed pane until its agent shows up", () => {
    const resumes: AgentResumes = { 1: a };
    const starting = new Set([1]);
    expect(reconcileResumes(resumes, {}, none, starting)).toBe(resumes);
    expect(reconcileResumes(resumes, { 1: b }, none, starting)).toEqual({
      1: b,
    });
  });

  it("ignores detected entries with an unsafe id", () => {
    const unsafe = {
      1: { kind: "claude", sessionId: "x; rm -rf ~" },
    } as unknown as AgentResumes;
    expect(reconcileResumes({}, unsafe, none, none)).toEqual({});
  });

  it("returns the same object when nothing changed", () => {
    const resumes: AgentResumes = { 1: a };
    expect(reconcileResumes(resumes, { 1: { ...a } }, none, none)).toBe(
      resumes,
    );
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
