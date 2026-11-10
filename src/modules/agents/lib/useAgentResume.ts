import { subscribeAgentEvents } from "@/modules/control/agents";
import { usePreferencesStore } from "@/modules/settings/preferences";
import type { Tab } from "@/modules/tabs";
import {
  leafIdForPty,
  subscribeAgentSignals,
  whenSessionReady,
  writeToSession,
} from "@/modules/terminal";
import { useEffect, useRef } from "react";
import { useAgentResumeStore } from "../store/agentResumeStore";
import type { ResumeLaunch } from "./resume";
import { syncAgentResumes } from "./resumeSync";

// A restored tab mounts its terminals when it is first shown; the first one
// also waits for the terminal runtime to load, so allow more than a new tab.
const RESUME_READY_TIMEOUT_MS = 15_000;

async function launch({ leafId, command }: ResumeLaunch): Promise<void> {
  await whenSessionReady(leafId, RESUME_READY_TIMEOUT_MS);
  if (!writeToSession(leafId, `${command}\r`)) {
    console.warn(`[terax] terminal ${leafId} closed before its agent resumed`);
  }
}

/**
 * Records which Claude Code conversation runs in each pane (from Terax's
 * hooks) so the layout can be saved with it, and resumes the restored ones
 * once their pane is shown. Inert while the setting is off.
 */
export function useAgentResume(tabs: readonly Tab[]): void {
  const enabled = usePreferencesStore((s) => s.resumeAgentSessions);
  const wasEnabled = useRef(false);

  useEffect(() => {
    const store = useAgentResumeStore.getState;
    if (!enabled) {
      // Turning it off forgets every recorded conversation at once.
      if (wasEnabled.current) store().clear();
      wasEnabled.current = false;
      return;
    }
    wasEnabled.current = true;
    const stopEvents = subscribeAgentEvents((event) =>
      store().applyHook(event),
    );
    const stopSignals = subscribeAgentSignals((signal) => {
      if (signal.kind !== "exited") return;
      const leafId = leafIdForPty(signal.id);
      if (leafId !== null) store().forget(leafId);
    });
    return () => {
      stopEvents();
      stopSignals();
    };
  }, [enabled]);

  useEffect(() => {
    const commands = usePreferencesStore.getState().agentLaunchCommands;
    for (const due of syncAgentResumes(tabs, enabled, commands)) {
      void launch(due);
    }
  }, [tabs, enabled]);
}
