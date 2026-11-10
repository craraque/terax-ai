import { create } from "zustand";
import type { AgentHookEvent } from "../model/types";
import {
  type AgentResumeKind,
  type AgentResumes,
  applyResumeHook,
  forgetResume,
  planResumeLaunches,
  type ResumeLaunch,
  retainResumes,
} from "../lib/resume";

type AgentResumeState = {
  /** Persisted with the pane layout; empty unless the setting is on. */
  resumes: AgentResumes;
  /** Restored panes whose resume command has not been sent yet. */
  pending: ReadonlySet<number>;
  restore: (resumes: AgentResumes) => void;
  applyHook: (event: AgentHookEvent) => void;
  forget: (leafId: number) => void;
  retain: (leafIds: ReadonlySet<number>) => void;
  /** Removes and returns the launches due now, so each pane resumes once. */
  takeLaunches: (
    mountedLeafIds: ReadonlySet<number>,
    launchCommandFor: (kind: AgentResumeKind) => string,
  ) => ResumeLaunch[];
  clear: () => void;
};

const NONE: ReadonlySet<number> = new Set();

export const useAgentResumeStore = create<AgentResumeState>((set, get) => ({
  resumes: {},
  pending: NONE,

  restore: (resumes) =>
    set({
      resumes,
      pending: new Set(Object.keys(resumes).map(Number)),
    }),

  applyHook: (event) =>
    set((s) => {
      const resumes = applyResumeHook(s.resumes, event);
      return resumes === s.resumes ? s : { resumes };
    }),

  forget: (leafId) =>
    set((s) => {
      const resumes = forgetResume(s.resumes, leafId);
      if (resumes === s.resumes && !s.pending.has(leafId)) return s;
      const pending = new Set(s.pending);
      pending.delete(leafId);
      return { resumes, pending };
    }),

  retain: (leafIds) =>
    set((s) => {
      const resumes = retainResumes(s.resumes, leafIds);
      const stale = [...s.pending].some((id) => !leafIds.has(id));
      if (resumes === s.resumes && !stale) return s;
      const pending = stale
        ? new Set([...s.pending].filter((id) => leafIds.has(id)))
        : s.pending;
      return { resumes, pending };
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
    if (plan.pending !== s.pending) set({ pending: plan.pending });
    return plan.launches;
  },

  clear: () =>
    set((s) =>
      Object.keys(s.resumes).length === 0 && s.pending.size === 0
        ? s
        : { resumes: {}, pending: NONE },
    ),
}));
