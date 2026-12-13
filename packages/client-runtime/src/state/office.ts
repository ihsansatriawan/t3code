import type { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";

import {
  threadRuntimeIsActive,
  type EnvironmentProject,
  type EnvironmentThreadShell,
} from "./models.ts";
import { filterVisibleThreadListThreads } from "./threadList.ts";
import { hasUnseenCompletion } from "./threadStatus.ts";

export type OfficeStatus = "needsYou" | "working" | "shipped" | "onBreak";

/**
 * The shell fields the Office reads. `lastVisitedAt` is the caller's resolved
 * watermark (server visit, or the local fallback on older servers), so the
 * derivation stays free of any client store.
 */
export type OfficeThreadInput = Pick<
  EnvironmentThreadShell,
  | "archivedAt"
  | "createdAt"
  | "deletedAt"
  | "environmentId"
  | "handoff"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "id"
  | "latestRun"
  | "latestUserMessageAt"
  | "lineage"
  | "pendingSubagentRequest"
  | "projectId"
  | "providerInstanceId"
  | "remoteWorking"
  | "runtime"
  | "settledOverride"
  | "snoozedUntil"
  | "title"
  | "updatedAt"
> & {
  readonly lastVisitedAt?: string | null | undefined;
};

export interface OfficeDesk {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly status: OfficeStatus;
  readonly activityAt: string | null;
}

export interface OfficeFloor {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly title: string;
  readonly desks: ReadonlyArray<OfficeDesk>;
  readonly hasNeedsYou: boolean;
  readonly lastActivityAt: string | null;
}

export interface OfficeSection {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly floors: ReadonlyArray<OfficeFloor>;
}

export interface OfficeModel {
  readonly sections: ReadonlyArray<OfficeSection>;
  /**
   * Whether to render Environment section headers. A single-Environment user
   * gets no section chrome; a multi-Environment user always sees which machine
   * owns a desk, even when only one Environment currently has desks.
   */
  readonly showEnvironmentHeaders: boolean;
}

export interface DeriveOfficeInput {
  readonly threads: ReadonlyArray<OfficeThreadInput>;
  readonly projects: ReadonlyArray<Pick<EnvironmentProject, "environmentId" | "id" | "title">>;
  /** Environment sections in display order; environments with no desks are dropped. */
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  /** ISO timestamp; injected so the 24h live window is testable without a wall clock. */
  readonly now: string;
  readonly delegatedUnderParent?: ReadonlySet<string> | undefined;
}

const OFFICE_LIVE_WINDOW_MS = 24 * 60 * 60 * 1000;

const STATUS_ORDER: Record<OfficeStatus, number> = {
  needsYou: 0,
  working: 1,
  shipped: 2,
  onBreak: 3,
};

/**
 * A child's rolled-up ask (`pendingSubagentRequest`) never makes the parent
 * Needs you: only the thread's own permission prompt or question does, and a
 * parent merely waiting on its helpers is Working.
 */
export function resolveOfficeThreadStatus(thread: OfficeThreadInput): OfficeStatus {
  if (thread.hasPendingApprovals || thread.hasPendingUserInput) {
    return "needsYou";
  }
  if (threadRuntimeIsActive(thread.runtime) || thread.remoteWorking === true) {
    return "working";
  }
  // hasUnseenCompletion also fires for failed runs, so Shipped requires a completed turn.
  if (
    thread.latestRun?.status === "completed" &&
    hasUnseenCompletion({ latestRun: thread.latestRun, lastVisitedAt: thread.lastVisitedAt })
  ) {
    return "shipped";
  }
  return "onBreak";
}

function activityOf(thread: OfficeThreadInput): { at: string | null; ms: number } {
  // Agent activity, not any shell write: the last run, then the last user message.
  const candidates = [
    thread.latestRun?.completedAt,
    thread.latestRun?.startedAt,
    thread.latestUserMessageAt,
    thread.updatedAt,
    thread.createdAt,
  ];
  for (const candidate of candidates) {
    if (candidate == null) continue;
    const ms = Date.parse(candidate);
    if (!Number.isNaN(ms)) return { at: candidate, ms };
  }
  return { at: null, ms: Number.NEGATIVE_INFINITY };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

interface DeskWithActivity {
  readonly desk: OfficeDesk;
  readonly activityMs: number;
}

export function deriveOffice(input: DeriveOfficeInput): OfficeModel {
  const nowMs = Date.parse(input.now);
  if (Number.isNaN(nowMs)) {
    return { sections: [], showEnvironmentHeaders: input.environments.length > 1 };
  }

  const listed = filterVisibleThreadListThreads(input.threads, {
    delegatedUnderParent: input.delegatedUnderParent,
  }).filter((thread) => thread.deletedAt === null);

  const projectTitles = new Map<string, string>();
  for (const project of input.projects) {
    projectTitles.set(`${project.environmentId}:${project.id}`, project.title);
  }

  // Floors keyed by physical (environment, project): the same repository in
  // two environments is two Floors, each under its own Environment section.
  const floorsByKey = new Map<string, { floor: OfficeFloor; desks: DeskWithActivity[] }>();
  for (const thread of listed) {
    const status = resolveOfficeThreadStatus(thread);
    const activity = activityOf(thread);
    if (status === "onBreak") {
      // Settled or snoozed idle threads stay dismissed; Working, Needs you,
      // and Shipped desks are live regardless of the window.
      if (thread.settledOverride === "settled") continue;
      const snoozedUntilMs = thread.snoozedUntil == null ? null : Date.parse(thread.snoozedUntil);
      if (snoozedUntilMs !== null && !Number.isNaN(snoozedUntilMs) && snoozedUntilMs > nowMs) {
        continue;
      }
      if (!(nowMs - activity.ms < OFFICE_LIVE_WINDOW_MS)) continue;
    }
    const desk: OfficeDesk = {
      environmentId: thread.environmentId,
      projectId: thread.projectId,
      threadId: thread.id,
      title: thread.title,
      providerInstanceId: thread.providerInstanceId,
      status,
      activityAt: activity.at,
    };
    const key = `${thread.environmentId}:${thread.projectId}`;
    let entry = floorsByKey.get(key);
    if (!entry) {
      entry = {
        floor: {
          environmentId: thread.environmentId,
          projectId: thread.projectId,
          title: projectTitles.get(key) ?? String(thread.projectId),
          desks: [],
          hasNeedsYou: false,
          lastActivityAt: null,
        },
        desks: [],
      };
      floorsByKey.set(key, entry);
    }
    entry.desks.push({ desk, activityMs: activity.ms });
  }

  const floors: Array<{ floor: OfficeFloor; lastActivityMs: number }> = [];
  for (const { floor, desks } of floorsByKey.values()) {
    const sorted = [...desks].sort((a, b) => {
      const byStatus = STATUS_ORDER[a.desk.status] - STATUS_ORDER[b.desk.status];
      if (byStatus !== 0) return byStatus;
      if (a.activityMs !== b.activityMs) return b.activityMs - a.activityMs;
      const byTitle = compareText(a.desk.title, b.desk.title);
      return byTitle !== 0 ? byTitle : compareText(a.desk.threadId, b.desk.threadId);
    });
    const lastActivityMs = sorted.reduce(
      (max, { activityMs }) => Math.max(max, activityMs),
      Number.NEGATIVE_INFINITY,
    );
    const lastActivity =
      sorted.find(({ activityMs }) => activityMs === lastActivityMs)?.desk.activityAt ?? null;
    floors.push({
      floor: {
        ...floor,
        desks: sorted.map(({ desk }) => desk),
        hasNeedsYou: sorted.some(({ desk }) => desk.status === "needsYou"),
        lastActivityAt: lastActivity,
      },
      lastActivityMs,
    });
  }

  floors.sort((a, b) => {
    if (a.floor.hasNeedsYou !== b.floor.hasNeedsYou) return a.floor.hasNeedsYou ? -1 : 1;
    if (a.lastActivityMs !== b.lastActivityMs) return b.lastActivityMs - a.lastActivityMs;
    const byTitle = compareText(a.floor.title, b.floor.title);
    return byTitle !== 0 ? byTitle : compareText(a.floor.projectId, b.floor.projectId);
  });

  const sections: OfficeSection[] = [];
  const sectionByEnvironment = new Map<string, OfficeSection>();
  const pushFloor = (environmentId: EnvironmentId, label: string, floor: OfficeFloor) => {
    const key = String(environmentId);
    let section = sectionByEnvironment.get(key);
    if (!section) {
      section = { environmentId, label, floors: [] };
      sectionByEnvironment.set(key, section);
      sections.push(section);
    }
    (section.floors as OfficeFloor[]).push(floor);
  };

  // Known environments first, in caller order; unknown ones follow in floor order.
  const floorsByEnvironment = new Map<string, OfficeFloor[]>();
  for (const { floor } of floors) {
    const key = String(floor.environmentId);
    const group = floorsByEnvironment.get(key) ?? [];
    group.push(floor);
    floorsByEnvironment.set(key, group);
  }
  for (const environment of input.environments) {
    const group = floorsByEnvironment.get(String(environment.environmentId));
    if (!group?.length) continue;
    for (const floor of group) pushFloor(floor.environmentId, environment.label, floor);
    floorsByEnvironment.delete(String(environment.environmentId));
  }
  for (const { floor } of floors) {
    if (!floorsByEnvironment.has(String(floor.environmentId))) continue;
    pushFloor(floor.environmentId, String(floor.environmentId), floor);
    floorsByEnvironment.delete(String(floor.environmentId));
  }

  return {
    sections,
    showEnvironmentHeaders: sections.length > 1 || input.environments.length > 1,
  };
}
