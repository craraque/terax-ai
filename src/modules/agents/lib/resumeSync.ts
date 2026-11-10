import type { Tab } from "@/modules/tabs/lib/useTabs";
import { leafIds } from "@/modules/terminal/lib/panes";
import { useAgentResumeStore } from "../store/agentResumeStore";
import type { AgentLaunchCommands } from "./launcher";
import type { AgentResumes, ResumeLaunch } from "./resume";

/** Seeds the conversations saved with the layout; nothing when opted out. */
export function restoreAgentResumes(
  resumes: AgentResumes,
  enabled: boolean,
): void {
  if (enabled) useAgentResumeStore.getState().restore(resumes);
}

/**
 * Reconciles the store with the current tabs and returns the resume commands
 * to send now: one per restored pane, the first time its tab is mounted.
 */
export function syncAgentResumes(
  tabs: readonly Tab[],
  enabled: boolean,
  commands: AgentLaunchCommands,
): ResumeLaunch[] {
  if (!enabled) return [];
  const all = new Set<number>();
  const mounted = new Set<number>();
  for (const tab of tabs) {
    if (tab.kind !== "terminal") continue;
    for (const id of leafIds(tab.paneTree)) {
      all.add(id);
      if (!tab.cold) mounted.add(id);
    }
  }
  const store = useAgentResumeStore.getState();
  store.retain(all);
  return store.takeLaunches(mounted, (kind) => commands[kind]);
}
