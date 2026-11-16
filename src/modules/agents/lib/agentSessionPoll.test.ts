import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));

import { pollAgentSessions, toLeafResumes } from "./agentSessionPoll";

const A = "3f2b8c1e-9a4d-4e7b-8c2a-1d5e6f7a8b9c";
const B = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const leafFor = (ptyId: number) => (ptyId < 100 ? ptyId * 10 : null);

beforeEach(() => {
  vi.useFakeTimers();
  native.invoke.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("toLeafResumes", () => {
  it("maps pty ids to leaves and keeps only safe session ids", () => {
    expect(
      toLeafResumes(
        [
          { id: 1, sessionId: A },
          { id: 2, sessionId: "x; rm -rf ~" },
          { id: 3, sessionId: `${B}\n` },
          { id: 500, sessionId: B },
          { id: "4", sessionId: B },
          null,
        ],
        leafFor,
      ),
    ).toEqual({ 10: { kind: "claude", sessionId: A } });
    expect(toLeafResumes({ id: 1, sessionId: A }, leafFor)).toEqual({});
  });
});

describe("pollAgentSessions", () => {
  it("reads at once, then on every interval until stopped", async () => {
    native.invoke.mockResolvedValue([{ id: 2, sessionId: B }]);
    const onDetected = vi.fn();
    const stop = pollAgentSessions({
      leafIdForPty: leafFor,
      onDetected,
      intervalMs: 1000,
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(native.invoke).toHaveBeenCalledWith("pty_agent_sessions");
    expect(onDetected).toHaveBeenLastCalledWith({
      20: { kind: "claude", sessionId: B },
    });

    await vi.advanceTimersByTimeAsync(1000);
    expect(native.invoke).toHaveBeenCalledTimes(2);

    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(native.invoke).toHaveBeenCalledTimes(2);
    expect(onDetected).toHaveBeenCalledTimes(2);
  });

  it("reports nothing for a failed read and keeps polling", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    native.invoke
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce([]);
    const onDetected = vi.fn();
    const stop = pollAgentSessions({
      leafIdForPty: leafFor,
      onDetected,
      intervalMs: 1000,
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(onDetected).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(onDetected).toHaveBeenCalledWith({});
    stop();
    warn.mockRestore();
  });

  it("drops a reply that lands after it was stopped", async () => {
    let resolve: (value: unknown) => void = () => {};
    native.invoke.mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    const onDetected = vi.fn();
    const stop = pollAgentSessions({ leafIdForPty: leafFor, onDetected });
    stop();
    resolve([{ id: 1, sessionId: A }]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onDetected).not.toHaveBeenCalled();
    expect(native.invoke).toHaveBeenCalledTimes(1);
  });
});
