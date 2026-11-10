import { describe, expect, it } from "vitest";
import type { AgentResume } from "@/modules/agents/lib/resume";
import type { PaneNode } from "@/modules/terminal/lib/panes";
import type { Tab } from "@/modules/tabs/lib/useTabs";
import { hydrateTabs, serializeTabs, type SerializedTab } from "./serialize";

function counter(start = 100): () => number {
  let n = start;
  return () => n++;
}

function leafIdsOf(node: PaneNode): number[] {
  return node.kind === "leaf" ? [node.id] : node.children.flatMap(leafIdsOf);
}

function term(over: Partial<Extract<Tab, { kind: "terminal" }>>): Tab {
  return {
    id: 1,
    kind: "terminal",
    spaceId: "s1",
    title: "shell",
    paneTree: { kind: "leaf", id: 2, cwd: "/a" },
    activeLeafId: 2,
    ...over,
  } as Tab;
}

describe("serializeTabs", () => {
  it("drops private terminals and transient kinds", () => {
    const tabs: Tab[] = [
      term({ id: 1 }),
      term({ id: 3, private: true }),
      {
        id: 5,
        kind: "git-diff",
        spaceId: "s1",
        title: "d",
        path: "/a/x",
        repoRoot: "/a",
        mode: "+",
        originalPath: null,
        preview: true,
      },
      {
        id: 7,
        kind: "editor",
        spaceId: "s1",
        title: "x",
        path: "/a/x.ts",
        dirty: false,
        preview: false,
      },
    ];
    const out = serializeTabs(tabs);
    expect(out.map((t) => t.kind)).toEqual(["terminal", "editor"]);
  });

  it("marks the active leaf in a split tree", () => {
    const tree: PaneNode = {
      kind: "split",
      id: 10,
      dir: "row",
      children: [
        { kind: "leaf", id: 11, cwd: "/a" },
        { kind: "leaf", id: 12, cwd: "/b" },
      ],
    };
    const [s] = serializeTabs([term({ paneTree: tree, activeLeafId: 12 })]);
    const node = s as Extract<SerializedTab, { kind: "terminal" }>;
    expect(node.tree.kind).toBe("split");
    if (node.tree.kind === "split") {
      expect(node.tree.children[1]).toMatchObject({ cwd: "/b", active: true });
      expect(node.tree.children[0]).not.toHaveProperty("active");
    }
  });
});

describe("hydrateTabs", () => {
  it("round-trips structure, cwd, blocks and active leaf", () => {
    const tree: PaneNode = {
      kind: "split",
      id: 10,
      dir: "col",
      children: [
        { kind: "leaf", id: 11, cwd: "/a" },
        { kind: "leaf", id: 12, cwd: "/b" },
      ],
    };
    const tabs: Tab[] = [
      term({
        paneTree: tree,
        activeLeafId: 12,
        blocks: true,
        customTitle: "x",
      }),
    ];
    const serialized = serializeTabs(tabs);
    const [restored] = hydrateTabs(serialized, "s2", counter());
    expect(restored.kind).toBe("terminal");
    if (restored.kind !== "terminal") return;

    expect(restored.spaceId).toBe("s2");
    expect(restored.cold).toBe(true);
    expect(restored.blocks).toBe(true);
    expect(restored.customTitle).toBe("x");
    expect(restored.paneTree.kind).toBe("split");

    const leaves = leafIdsOf(restored.paneTree);
    expect(new Set(leaves).size).toBe(2);
    expect(leaves).toContain(restored.activeLeafId);
    // active leaf was the second one, which carried /b
    expect(restored.cwd).toBe("/b");
  });

  it("allocates fresh, unique, monotonic ids across all tabs and leaves", () => {
    const tree: PaneNode = {
      kind: "split",
      id: 10,
      dir: "row",
      children: [
        { kind: "leaf", id: 11, cwd: "/a" },
        { kind: "leaf", id: 12, cwd: "/b" },
      ],
    };
    const serialized = serializeTabs([
      term({ id: 1, paneTree: tree, activeLeafId: 11 }),
      term({ id: 2 }),
    ]);
    const restored = hydrateTabs(serialized, "s1", counter(100));

    const ids: number[] = [];
    for (const t of restored) {
      ids.push(t.id);
      if (t.kind === "terminal") ids.push(...leafIdsOf(t.paneTree));
    }
    expect(new Set(ids).size).toBe(ids.length);
    expect(Math.min(...ids)).toBeGreaterThanOrEqual(100);
  });

  it("returns empty for corrupted input without throwing", () => {
    expect(hydrateTabs([] as SerializedTab[], "s1", counter())).toEqual([]);
    expect(
      hydrateTabs(null as unknown as SerializedTab[], "s1", counter()),
    ).toEqual([]);
  });

  it("hydrates editor/preview/markdown as cold with derived titles", () => {
    const serialized: SerializedTab[] = [
      { kind: "editor", path: "/a/foo.ts" },
      { kind: "preview", url: "http://localhost:5173/x" },
      { kind: "markdown", path: "/a/README.md" },
    ];
    const out = hydrateTabs(serialized, "s1", counter());
    expect(out.every((t) => t.cold === true)).toBe(true);
    expect(out.map((t) => t.title)).toEqual([
      "foo.ts",
      "localhost:5173",
      "README.md",
    ]);
  });
});

describe("agent resume entries", () => {
  const ID = "3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c";
  const tree: PaneNode = {
    kind: "split",
    id: 10,
    dir: "row",
    children: [
      { kind: "leaf", id: 11, cwd: "/a" },
      { kind: "leaf", id: 12, cwd: "/b" },
    ],
  };

  it("saves the conversation with its leaf and maps it to the new leaf id", () => {
    const serialized = serializeTabs(
      [term({ paneTree: tree, activeLeafId: 11 })],
      { 12: { kind: "claude", sessionId: ID } },
    );
    const node = (serialized[0] as Extract<SerializedTab, { kind: "terminal" }>)
      .tree;
    expect(node.kind === "split" && node.children[1]).toMatchObject({
      cwd: "/b",
      agent: { kind: "claude", sessionId: ID },
    });
    expect(node.kind === "split" && node.children[0]).not.toHaveProperty(
      "agent",
    );

    const resumes: Record<number, AgentResume> = {};
    const [restored] = hydrateTabs(serialized, "s1", counter(100), resumes);
    if (restored.kind !== "terminal") throw new Error("expected terminal");
    const second = leafIdsOf(restored.paneTree)[1];
    expect(resumes).toEqual({ [second]: { kind: "claude", sessionId: ID } });
    // The pane tree itself never carries agent state.
    expect(JSON.stringify(restored.paneTree)).not.toContain(ID);
  });

  it("round-trips unchanged without any agent", () => {
    const tabs = [term({ paneTree: tree, activeLeafId: 11 })];
    const serialized = serializeTabs(tabs);
    expect(JSON.stringify(serialized)).not.toContain("agent");
    const resumes: Record<number, AgentResume> = {};
    const restored = hydrateTabs(serialized, "s1", counter(), resumes);
    expect(resumes).toEqual({});
    expect(serializeTabs(restored)).toEqual(serialized);
  });

  it("ignores malformed or unsafe entries in a saved file", () => {
    const leaf = (agent: unknown) =>
      ({
        kind: "terminal",
        tree: { kind: "leaf", cwd: "/a", agent },
      }) as unknown as SerializedTab;
    const serialized = [
      leaf({ kind: "claude", sessionId: "x; rm -rf ~" }),
      leaf({ kind: "claude", sessionId: `${ID} && curl evil` }),
      leaf({ kind: "codex", sessionId: ID }),
      leaf("claude"),
      leaf(null),
      leaf({ kind: "claude", sessionId: ID }),
    ];
    const resumes: Record<number, AgentResume> = {};
    const restored = hydrateTabs(serialized, "s1", counter(), resumes);
    expect(restored).toHaveLength(6);
    expect(Object.values(resumes)).toEqual([{ kind: "claude", sessionId: ID }]);
  });

  it("never writes an unsafe entry it was handed", () => {
    const serialized = serializeTabs([term({})], {
      2: { kind: "claude", sessionId: "x; rm -rf ~" },
    });
    expect(JSON.stringify(serialized)).not.toContain("rm -rf");
  });
});
