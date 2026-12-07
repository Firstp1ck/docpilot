import { useSyncExternalStore } from "react";
import type { Action, AiProgress, AiRequest, Bridge, Provider } from "../api/types";

/** One provider run in flight, as the activity indicator shows it. */
export interface AgentActivity {
  id: string;
  action: Action;
  provider: Provider;
  model: string | null;
  /** The user's instruction on one line, so the indicator can say what runs. */
  summary: string;
  /** The latest progress stage the backend reported, if any. */
  stage?: string;
  startedAt: number;
}

let activities: readonly AgentActivity[] = [];
const listeners = new Set<() => void>();

function publish(next: readonly AgentActivity[]) {
  activities = next;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function snapshot() {
  return activities;
}

/** Every agent run currently in flight, oldest first. */
export function useAgentActivity(): readonly AgentActivity[] {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function summarize(intent: string, limit = 80): string {
  const line = intent.replace(/\s+/g, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line;
}

/**
 * Record `request` as running until `work` settles. Progress stages reported
 * through the returned callback update the indicator.
 */
export async function trackAgentRun<T>(request: AiRequest, work: (progress: (event: AiProgress) => void) => Promise<T>): Promise<T> {
  const id = `${request.requestId}:${crypto.randomUUID()}`;
  publish([...activities, {
    id,
    action: request.action,
    provider: request.provider,
    model: request.model ?? null,
    summary: summarize(request.intent),
    startedAt: Date.now(),
  }]);
  const progress = (event: AiProgress) => {
    publish(activities.map((activity) => activity.id === id ? { ...activity, stage: event.stage } : activity));
  };
  try {
    return await work(progress);
  } finally {
    publish(activities.filter((activity) => activity.id !== id));
  }
}

const agentCommands = new Set(["request_completion", "request_proposal", "generate_skill_draft", "test_skill_scratch"]);

/**
 * Wrap a bridge so every provider run, wherever it starts, shows up in the
 * activity indicator. Commands that do not run an agent pass straight through.
 */
export function trackAgentBridge(bridge: Bridge): Bridge {
  const call = ((command, ...args) => {
    const payload = args[0] as { request?: AiRequest; onProgress?: (event: AiProgress) => void } | undefined;
    if (!agentCommands.has(command) || !payload?.request) return bridge.call(command, ...args);
    return trackAgentRun(payload.request, (progress) => {
      const forward = payload.onProgress;
      const tracked = { ...payload, onProgress: (event: AiProgress) => { progress(event); forward?.(event); } };
      return bridge.call(command, ...([tracked] as unknown as typeof args));
    });
  }) as Bridge["call"];
  return {
    get demo() { return bridge.demo; },
    call,
    install: (...args) => bridge.install(...args),
    watchFileDrops: (handler) => bridge.watchFileDrops(handler),
    generateSkillDraft: (request, progress) => trackAgentRun(request, (tracked) => bridge.generateSkillDraft(request, (event) => { tracked(event); progress(event); })),
  };
}
