import { beforeEach, describe, expect, it } from "vitest";
import type { Tab } from "@/modules/tabs/lib/useTabs";
import type { PaneNode } from "@/modules/terminal/lib/panes";
import { useAgentResumeStore } from "../store/agentResumeStore";
import { DEFAULT_AGENT_LAUNCH_COMMANDS } from "./launcher";
import { restoreAgentResumes, syncAgentResumes } from "./resumeSync";

const A = "3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c";
const B = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const commands = DEFAULT_AGENT_LAUNCH_COMMANDS;

function terminal(id: number, paneTree: PaneNode, cold: boolean): Tab {
  return {
    id,
    kind: "terminal",
    spaceId: "s1",
    title: "shell",
    cold,
    paneTree,
    activeLeafId: paneTree.kind === "leaf" ? paneTree.id : 0,
  } as Tab;
}

const split: PaneNode = {
  kind: "split",
  id: 10,
  dir: "row",
  children: [
    { kind: "leaf", id: 11, cwd: "/a" },
    { kind: "leaf", id: 12, cwd: "/b" },
  ],
};
const restored = {
  11: { kind: "claude", sessionId: A },
  21: { kind: "claude", sessionId: B },
} as const;

beforeEach(() => {
  useAgentResumeStore.setState({
    resumes: {},
    pending: new Set(),
    starting: new Set(),
  });
});

describe("agent resume on restore", () => {
  it("sends nothing when the setting is off", () => {
    restoreAgentResumes(restored, false);
    const tabs = [
      terminal(1, split, false),
      terminal(2, { kind: "leaf", id: 21 }, false),
    ];
    expect(syncAgentResumes(tabs, false, commands)).toEqual([]);
    expect(useAgentResumeStore.getState().resumes).toEqual({});
  });

  it("sends exactly one resume command per restored pane", () => {
    restoreAgentResumes(restored, true);
    const tabs = [
      terminal(1, split, false),
      terminal(2, { kind: "leaf", id: 21 }, true),
    ];

    expect(syncAgentResumes(tabs, true, commands)).toEqual([
      { leafId: 11, command: `claude --resume ${A}` },
    ]);
    // Re-renders of the same tabs must not type it again.
    expect(syncAgentResumes(tabs, true, commands)).toEqual([]);

    const opened = [tabs[0], terminal(2, { kind: "leaf", id: 21 }, false)];
    expect(syncAgentResumes(opened, true, commands)).toEqual([
      { leafId: 21, command: `claude --resume ${B}` },
    ]);
    expect(syncAgentResumes(opened, true, commands)).toEqual([]);

    // The conversation stays saved until the agent itself goes away.
    expect(useAgentResumeStore.getState().resumes).toEqual(restored);
  });

  it("uses the configured Claude start command", () => {
    restoreAgentResumes({ 11: restored[11] }, true);
    const launches = syncAgentResumes([terminal(1, split, false)], true, {
      ...commands,
      claude: "claude --model opus",
    });
    expect(launches).toEqual([
      { leafId: 11, command: `claude --model opus --resume ${A}` },
    ]);
  });

  it("drops conversations of panes closed before they resumed", () => {
    restoreAgentResumes(restored, true);
    const tabs = [terminal(2, { kind: "leaf", id: 21 }, true)];
    expect(syncAgentResumes(tabs, true, commands)).toEqual([]);
    const state = useAgentResumeStore.getState();
    expect(state.resumes).toEqual({ 21: restored[21] });
    expect([...state.pending]).toEqual([21]);
  });

  it("keeps unvisited restored panes through detection polls", () => {
    restoreAgentResumes(restored, true);
    const tabs = [
      terminal(1, split, false),
      terminal(2, { kind: "leaf", id: 21 }, true),
    ];
    syncAgentResumes(tabs, true, commands);
    const store = useAgentResumeStore.getState;

    // Nothing runs yet: pane 11 was just resumed, pane 21 was never shown.
    store().reconcile({});
    expect(store().resumes).toEqual(restored);

    // Pane 12 starts Claude; it is recorded next to the restored ones.
    store().reconcile({ 12: { kind: "claude", sessionId: B } });
    expect(store().resumes).toEqual({
      ...restored,
      12: { kind: "claude", sessionId: B },
    });

    // Once pane 11's resume settled, detection alone decides for it.
    store().settle(11);
    store().reconcile({});
    expect(store().resumes).toEqual({ 21: restored[21] });
    expect([...store().pending]).toEqual([21]);
  });

  it("stops treating a resumed pane as starting once its agent runs", () => {
    restoreAgentResumes({ 11: restored[11] }, true);
    syncAgentResumes([terminal(1, split, false)], true, commands);
    const store = useAgentResumeStore.getState;
    expect([...store().starting]).toEqual([11]);
    store().reconcile({ 11: restored[11] });
    expect(store().starting.size).toBe(0);
    store().reconcile({});
    expect(store().resumes).toEqual({});
  });

  it("forgets everything when cleared", () => {
    restoreAgentResumes(restored, true);
    useAgentResumeStore.getState().clear();
    const state = useAgentResumeStore.getState();
    expect(state.resumes).toEqual({});
    expect(state.pending.size).toBe(0);
  });
});
