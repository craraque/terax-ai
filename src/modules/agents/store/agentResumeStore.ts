import { create } from "zustand";
import {
  type AgentResumeKind,
  type AgentResumes,
  planResumeLaunches,
  type ResumeLaunch,
  reconcileResumes,
  retainResumes,
} from "../lib/resume";

type AgentResumeState = {
  /** Persisted with the pane layout; empty unless the setting is on. */
  resumes: AgentResumes;
  /** Restored panes whose resume command has not been sent yet. */
  pending: ReadonlySet<number>;
  /** Panes whose resume was just typed and whose agent may not be up yet. */
  starting: ReadonlySet<number>;
  restore: (resumes: AgentResumes) => void;
  /** Replaces the live panes' entries with what the process tree shows. */
  reconcile: (detected: AgentResumes) => void;
  retain: (leafIds: ReadonlySet<number>) => void;
  /** Removes and returns the launches due now, so each pane resumes once. */
  takeLaunches: (
    mountedLeafIds: ReadonlySet<number>,
    launchCommandFor: (kind: AgentResumeKind) => string,
  ) => ResumeLaunch[];
  /** The pane's resume had its chance to start; detection owns it now. */
  settle: (leafId: number) => void;
  clear: () => void;
};

const NONE: ReadonlySet<number> = new Set();

function withoutIds(
  ids: ReadonlySet<number>,
  drop: (id: number) => boolean,
): ReadonlySet<number> {
  return [...ids].some(drop)
    ? new Set([...ids].filter((id) => !drop(id)))
    : ids;
}

export const useAgentResumeStore = create<AgentResumeState>((set, get) => ({
  resumes: {},
  pending: NONE,
  starting: NONE,

  restore: (resumes) =>
    set({
      resumes,
      pending: new Set(Object.keys(resumes).map(Number)),
      starting: NONE,
    }),

  reconcile: (detected) =>
    set((s) => {
      const resumes = reconcileResumes(
        s.resumes,
        detected,
        s.pending,
        s.starting,
      );
      // Once its agent is seen running, a starting pane is a live one.
      const starting = withoutIds(s.starting, (id) => id in detected);
      if (resumes === s.resumes && starting === s.starting) return s;
      return { resumes, starting };
    }),

  retain: (leafIds) =>
    set((s) => {
      const resumes = retainResumes(s.resumes, leafIds);
      const gone = (id: number) => !leafIds.has(id);
      const pending = withoutIds(s.pending, gone);
      const starting = withoutIds(s.starting, gone);
      if (
        resumes === s.resumes &&
        pending === s.pending &&
        starting === s.starting
      ) {
        return s;
      }
      return { resumes, pending, starting };
    }),

  takeLaunches: (mountedLeafIds, launchCommandFor) => {
    const s = get();
    if (s.pending.size === 0) return [];
    const plan = planResumeLaunches(
      s.pending,
      s.resumes,
      mountedLeafIds,
      launchCommandFor,
    );
    if (plan.pending !== s.pending) {
      const starting = new Set(s.starting);
      for (const { leafId } of plan.launches) starting.add(leafId);
      set({
        pending: plan.pending,
        starting: plan.launches.length > 0 ? starting : s.starting,
      });
    }
    return plan.launches;
  },

  settle: (leafId) =>
    set((s) => {
      const starting = withoutIds(s.starting, (id) => id === leafId);
      return starting === s.starting ? s : { starting };
    }),

  clear: () =>
    set((s) =>
      Object.keys(s.resumes).length === 0 &&
      s.pending.size === 0 &&
      s.starting.size === 0
        ? s
        : { resumes: {}, pending: NONE, starting: NONE },
    ),
}));
