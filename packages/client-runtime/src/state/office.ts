import {
  isListedThreadLineage,
  type EnvironmentId,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ThreadId,
} from "@t3tools/contracts";
import { foldWords } from "@t3tools/shared/paletteSearch";
import { foldLatinDiacritics } from "@t3tools/shared/path";

import {
  threadRuntimeIsActive,
  type EnvironmentProject,
  type EnvironmentThreadShell,
} from "./models.ts";
import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "../environment/scoped.ts";
import { filterVisibleThreadListThreads } from "./threadList.ts";
import { hasUnseenCompletion } from "./threadStatus.ts";

export type OfficeStatus = "needsYou" | "working" | "shipped" | "onBreak";

/** One drawn pet per Provider kind; anything unknown or custom uses the generic pet. */
export type OfficePetKind =
  | "claude"
  | "codex"
  | "opencode"
  | "antigravity"
  | "hermes"
  | "pi"
  | "generic";

export interface OfficeProviderInput {
  readonly driverKind: ProviderDriverKind;
  readonly acpRegistryAgentId?: string | undefined;
  readonly displayName?: string | undefined;
}

function acpRegistryPetKind(provider: OfficeProviderInput): OfficePetKind {
  switch (provider.acpRegistryAgentId) {
    case "claude-acp":
      return "claude";
    case "codex-acp":
      return "codex";
    case "antigravity-acp":
      return "antigravity";
    case "opencode":
    case "opencode-v2":
      return "opencode";
    default:
      // Hermes is not in the public ACP registry and may run through a wrapper,
      // so only its agent id or display name identifies it.
      return [provider.acpRegistryAgentId, provider.displayName].some((value) =>
        value?.toLowerCase().includes("hermes"),
      )
        ? "hermes"
        : "generic";
  }
}

export function resolveOfficePetKind(provider: OfficeProviderInput): OfficePetKind {
  switch (provider.driverKind) {
    case "claudeAgent":
      return "claude";
    case "codex":
      return "codex";
    case "opencode":
      return "opencode";
    case "antigravity":
      return "antigravity";
    case "pi":
      return "pi";
    case "acpRegistry":
      return acpRegistryPetKind(provider);
    default:
      return "generic";
  }
}

/** Aggregate state of a desk's helpers; `waiting` means a helper itself waits on the user. */
export type OfficeHelperState = "working" | "waiting" | "finished";

export interface OfficeHelperSummary {
  readonly count: number;
  readonly state: OfficeHelperState;
}

/**
 * The shell fields the Office reads. `lastVisitedAt` is the caller's resolved
 * watermark (server visit, or the local fallback on older servers), so the
 * derivation stays free of any client store.
 */
export type OfficeThreadInput = Pick<
  EnvironmentThreadShell,
  | "archivedAt"
  | "delegatedFrom"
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
> & {
  // Optional on the shell: restated so an absent value stays assignable under
  // `exactOptionalPropertyTypes`.
  readonly blockedOnThreadWait?: EnvironmentThreadShell["blockedOnThreadWait"];
  readonly lastVisitedAt?: EnvironmentThreadShell["lastVisitedAt"];
  readonly runningSubagentCount?: EnvironmentThreadShell["runningSubagentCount"];
};

export interface OfficeDesk {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly status: OfficeStatus;
  readonly activityAt: string | null;
  /** Helpers aggregated onto this desk; `null` when the thread has none. */
  readonly helpers: OfficeHelperSummary | null;
  /** Whether the active search query leaves this desk dimmed; it still renders in place. */
  readonly matchesQuery: boolean;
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

export type OfficeCounts = Record<OfficeStatus, number>;

export interface OfficeModel {
  readonly sections: ReadonlyArray<OfficeSection>;
  /** Live desk counts per status across every section (the unfiltered set). */
  readonly counts: OfficeCounts;
  /**
   * Whether to render Environment section headers. Only Environments that
   * actually contribute desks count, so a single live machine gets no section
   * chrome even when the catalog knows other, idle machines.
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
  if (
    threadRuntimeIsActive(thread.runtime) ||
    thread.remoteWorking === true ||
    thread.blockedOnThreadWait === true
  ) {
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

function isHelperChild(thread: OfficeThreadInput): boolean {
  if (thread.archivedAt !== null || thread.deletedAt !== null) return false;
  if (thread.lineage.relationshipToParent === "subagent" && thread.lineage.sideChat !== true) {
    return true;
  }
  return thread.delegatedFrom != null;
}

/**
 * The listed ancestor a helper counts toward: same-environment subagents walk
 * `lineage.parentThreadId`, cross-environment tasks walk `delegatedFrom`.
 * A delegated task whose parent is archived keeps its own desk, so no count.
 */
function topLevelParentKeyOf(
  child: OfficeThreadInput,
  byScopedKey: ReadonlyMap<string, OfficeThreadInput>,
): string | null {
  let current = child;
  const seen = new Set([scopedThreadKey(scopeThreadRef(current.environmentId, current.id))]);
  for (;;) {
    let parentRef: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null =
      null;
    if (!isListedThreadLineage(current.lineage)) {
      if (
        current.lineage.relationshipToParent !== "subagent" ||
        current.lineage.sideChat === true ||
        current.lineage.parentThreadId === null
      ) {
        return null;
      }
      parentRef = {
        environmentId: current.environmentId,
        threadId: current.lineage.parentThreadId,
      };
    } else if (current.delegatedFrom != null) {
      parentRef = current.delegatedFrom;
    } else {
      return current === child
        ? null
        : scopedThreadKey(scopeThreadRef(current.environmentId, current.id));
    }
    const parentKey = scopedThreadKey(parentRef);
    if (seen.has(parentKey)) return null;
    const parent = byScopedKey.get(parentKey);
    if (parent === undefined) return null;
    if (
      isListedThreadLineage(current.lineage) &&
      current.delegatedFrom != null &&
      parent.archivedAt !== null
    ) {
      return null;
    }
    seen.add(parentKey);
    current = parent;
  }
}

function helperStateOf(helper: OfficeThreadInput): OfficeHelperState {
  switch (resolveOfficeThreadStatus(helper)) {
    case "needsYou":
      return "waiting";
    case "working":
      return "working";
    default:
      return "finished";
  }
}

function aggregateHelpers(
  parent: OfficeThreadInput,
  helpersByParentKey: ReadonlyMap<string, ReadonlyArray<OfficeThreadInput>>,
): OfficeHelperSummary | null {
  const helpers =
    helpersByParentKey.get(scopedThreadKey(scopeThreadRef(parent.environmentId, parent.id))) ?? [];
  let waiting = false;
  let working = false;
  let activeCount = 0;
  for (const helper of helpers) {
    const state = helperStateOf(helper);
    if (state === "waiting") waiting = true;
    if (state === "working") working = true;
    if (state !== "finished") activeCount += 1;
  }
  // runningSubagentCount already includes shell helpers with pending subagent work;
  // only the excess is provider-native helpers that have no shell of their own.
  const extra = Math.max(0, (parent.runningSubagentCount ?? 0) - activeCount);
  const count = helpers.length + extra;
  if (count === 0) return null;
  if (waiting) return { count, state: "waiting" };
  if (working || extra > 0) return { count, state: "working" };
  return { count, state: "finished" };
}

/**
 * Agent activity only: the last run, then the last user message. Shell writes
 * such as a rename or a pin never keep an idle desk alive, and a thread with no
 * agent activity at all has no age, so it stays off the floor.
 */
function activityOf(thread: OfficeThreadInput): { at: string | null; ms: number } {
  const candidates = [
    thread.latestRun?.completedAt,
    thread.latestRun?.startedAt,
    thread.latestUserMessageAt,
  ];
  for (const candidate of candidates) {
    if (candidate == null) continue;
    const ms = Date.parse(candidate);
    if (!Number.isNaN(ms)) return { at: candidate, ms };
  }
  return { at: null, ms: Number.NEGATIVE_INFINITY };
}

/**
 * A settled desk keeps its place only while its failed or interrupted last turn
 * is still unseen: settling is not reviewing. Any other settled thread was read
 * before it was dismissed, so it gets no desk.
 */
function settledWithUnseenFailure(thread: OfficeThreadInput): boolean {
  const run = thread.latestRun;
  if (run === null) return false;
  if (run.status !== "failed" && run.status !== "interrupted") return false;
  if (run.completedAt === null) return false;
  const completedMs = Date.parse(run.completedAt);
  if (Number.isNaN(completedMs)) return false;
  if (thread.lastVisitedAt == null) return true;
  const visitedMs = Date.parse(thread.lastVisitedAt);
  return Number.isNaN(visitedMs) || completedMs > visitedMs;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

interface DeskWithActivity {
  readonly desk: OfficeDesk;
  readonly activityMs: number;
}

/**
 * The Needs-you view of a model: floors and sections without a Needs-you desk
 * are dropped, while `counts` describes the unfiltered office either way.
 */
export function filterOfficeToNeedsYou(model: OfficeModel): OfficeModel {
  const sections = model.sections.flatMap((section) => {
    const floors = section.floors.flatMap((floor) => {
      const desks = floor.desks.filter((desk) => desk.status === "needsYou");
      return desks.length === 0 ? [] : [{ ...floor, desks }];
    });
    return floors.length === 0 ? [] : [{ ...section, floors }];
  });
  return { ...model, sections };
}

export function deriveOffice(input: DeriveOfficeInput): OfficeModel {
  const nowMs = Date.parse(input.now);
  if (Number.isNaN(nowMs)) {
    return {
      sections: [],
      counts: { needsYou: 0, working: 0, shipped: 0, onBreak: 0 },
      showEnvironmentHeaders: false,
    };
  }

  const listed = filterVisibleThreadListThreads(input.threads, {
    delegatedUnderParent: input.delegatedUnderParent,
  }).filter((thread) => thread.deletedAt === null);

  const byScopedKey = new Map<string, OfficeThreadInput>();
  for (const thread of input.threads) {
    byScopedKey.set(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)), thread);
  }
  const helpersByParentKey = new Map<string, OfficeThreadInput[]>();
  for (const thread of input.threads) {
    if (!isHelperChild(thread)) continue;
    const parentKey = topLevelParentKeyOf(thread, byScopedKey);
    if (parentKey === null) continue;
    const helpers = helpersByParentKey.get(parentKey) ?? [];
    helpers.push(thread);
    helpersByParentKey.set(parentKey, helpers);
  }

  const projectTitles = new Map<string, string>();
  for (const project of input.projects) {
    projectTitles.set(
      scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
      project.title,
    );
  }

  // Floors keyed by physical (environment, project): the same repository in
  // two environments is two Floors, each under its own Environment section.
  const floorsByKey = new Map<string, { floor: OfficeFloor; desks: DeskWithActivity[] }>();
  for (const thread of listed) {
    const helpers = aggregateHelpers(thread, helpersByParentKey);
    let status = resolveOfficeThreadStatus(thread);
    // Busy helpers keep an otherwise idle parent Working; its own ask still wins above.
    if (status !== "needsYou" && helpers?.state === "working") status = "working";
    const activity = activityOf(thread);
    if (status === "onBreak") {
      // Working, Needs you, and Shipped desks are live regardless of the window.
      if (thread.settledOverride === "settled" && !settledWithUnseenFailure(thread)) continue;
      const snoozedUntilMs = thread.snoozedUntil == null ? null : Date.parse(thread.snoozedUntil);
      if (snoozedUntilMs !== null && !Number.isNaN(snoozedUntilMs) && snoozedUntilMs > nowMs) {
        continue;
      }
      // Inclusive: "active within the last 24 hours" counts exactly 24h.
      if (!(nowMs - activity.ms <= OFFICE_LIVE_WINDOW_MS)) continue;
    }
    const desk: OfficeDesk = {
      environmentId: thread.environmentId,
      projectId: thread.projectId,
      threadId: thread.id,
      title: thread.title,
      providerInstanceId: thread.providerInstanceId,
      status,
      activityAt: activity.at,
      helpers,
      matchesQuery: true,
    };
    const key = scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId));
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

  // Count the desks that actually rendered, so the header can never disagree
  // with the screen (helper promotion included).
  const counts: OfficeCounts = { needsYou: 0, working: 0, shipped: 0, onBreak: 0 };
  for (const section of sections) {
    for (const floor of section.floors) {
      for (const desk of floor.desks) counts[desk.status] += 1;
    }
  }

  return {
    sections,
    counts,
    showEnvironmentHeaders: sections.length > 1,
  };
}

export type OfficeSearchStatusWords = Readonly<Record<OfficeStatus, ReadonlyArray<string>>>;

export interface OfficeSearchInput {
  readonly query: string;
  /** Each status's words in the active UI language and in English; either one matches. */
  readonly statusWords: OfficeSearchStatusWords;
  /** Provider display names keyed by `officeProviderKey`. */
  readonly providers?: ReadonlyMap<string, { readonly displayName: string }> | undefined;
}

export interface OfficeDeskRef {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

export interface OfficeSearchState {
  /** False for a query with no words, which dims nothing and navigates nowhere. */
  readonly active: boolean;
  readonly matchCount: number;
  readonly totalCount: number;
  readonly firstMatch: OfficeDeskRef | null;
}

export interface OfficeSearchResult {
  /** The same Floors and desks in the same order, each flagged with `matchesQuery`. */
  readonly sections: ReadonlyArray<OfficeSection>;
  readonly search: OfficeSearchState;
}

function foldField(value: string): string {
  return foldWords(foldLatinDiacritics(value));
}

function deskMatchesQuery(
  desk: OfficeDesk,
  floorTitle: string,
  words: ReadonlyArray<string>,
  input: OfficeSearchInput,
): boolean {
  const fields = [
    desk.title,
    floorTitle,
    // The desk shows the instance id when the provider catalog has no name for it,
    // so searching that name finds the desk.
    input.providers?.get(officeProviderKey(desk))?.displayName ?? String(desk.providerInstanceId),
    ...input.statusWords[desk.status],
  ].map(foldField);
  return words.every((word) => fields.some((field) => field.includes(word)));
}

/**
 * Dims, never removes: every desk keeps its slot so nothing shifts while typing.
 * A desk matches when each query word appears in its title, Floor, Provider, or
 * one of its status words (the UI language's and English).
 */
export function searchOffice(model: OfficeModel, input: OfficeSearchInput): OfficeSearchResult {
  const words = foldWords(foldLatinDiacritics(input.query))
    .split(" ")
    .filter((word) => word.length > 0);
  let matchCount = 0;
  let totalCount = 0;
  let firstMatch: OfficeDeskRef | null = null;
  const sections = model.sections.map((section) => ({
    ...section,
    floors: section.floors.map((floor) => ({
      ...floor,
      desks: floor.desks.map((desk) => {
        totalCount += 1;
        const matchesQuery =
          words.length === 0 || deskMatchesQuery(desk, floor.title, words, input);
        if (matchesQuery) matchCount += 1;
        // An empty query dims nothing, so Enter has nothing to open.
        if (matchesQuery && words.length > 0) {
          firstMatch ??= { environmentId: desk.environmentId, threadId: desk.threadId };
        }
        return { ...desk, matchesQuery };
      }),
    })),
  }));
  return {
    sections,
    search: { active: words.length > 0, matchCount, totalCount, firstMatch },
  };
}

/** Stable desk identity across renders and page visits; Environment-scoped to avoid collisions. */
export function officeDeskKey(desk: Pick<OfficeDesk, "environmentId" | "threadId">): string {
  return `${desk.environmentId}:${desk.threadId}`;
}

/** The sibling of `officeDeskKey` for a desk's Provider catalog entry. */
export function officeProviderKey(provider: {
  readonly environmentId: string;
  readonly providerInstanceId: string;
}): string {
  return `${provider.environmentId}:${provider.providerInstanceId}`;
}

/** Flat `deskKey -> status` snapshot, for comparing one Office model against the last one seen. */
export function officeDeskStatuses(model: OfficeModel): ReadonlyMap<string, OfficeStatus> {
  const statuses = new Map<string, OfficeStatus>();
  for (const section of model.sections) {
    for (const floor of section.floors) {
      for (const desk of floor.desks) statuses.set(officeDeskKey(desk), desk.status);
    }
  }
  return statuses;
}

export interface OfficeShippedTransitionsInput {
  /** The last snapshot the page saw, or `null` before its first look. */
  readonly previous: ReadonlyMap<string, OfficeStatus> | null;
  readonly current: ReadonlyMap<string, OfficeStatus>;
  /** `prefers-reduced-motion: reduce` disables the sparkle outright, not just its CSS. */
  readonly reducedMotion: boolean;
}

/**
 * Desk keys that became Shipped since the last look, for the one-shot sparkle:
 * either the desk changed status, or it first appeared while the page watched.
 * A mount's first look counts nothing, so page loads and revisits stay quiet.
 */
export function resolveOfficeShippedTransitions(
  input: OfficeShippedTransitionsInput,
): ReadonlySet<string> {
  if (input.reducedMotion || input.previous === null) return new Set();
  const transitions = new Set<string>();
  for (const [key, status] of input.current) {
    if (status === "shipped" && input.previous.get(key) !== "shipped") transitions.add(key);
  }
  return transitions;
}
