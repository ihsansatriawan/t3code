import { EnvironmentId, ProjectId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { threadKey } from "./entities.ts";
import { deriveOffice, resolveOfficeThreadStatus, type OfficeThreadInput } from "./office.ts";

const environmentId = EnvironmentId.make("environment-1");
const otherEnvironmentId = EnvironmentId.make("environment-2");
const projectId = ProjectId.make("project-1");
const otherProjectId = ProjectId.make("project-2");
const now = "2026-06-20T12:00:00.000Z";
const hourAgo = "2026-06-20T11:00:00.000Z";
const visitedBeforeCompletion = "2026-06-20T10:00:00.000Z";

function makeThread(id: string, overrides: Partial<OfficeThreadInput> = {}): OfficeThreadInput {
  return {
    id: ThreadId.make(id),
    environmentId,
    projectId,
    title: `Thread ${id}`,
    providerInstanceId: ProviderInstanceId.make("codex"),
    archivedAt: null,
    deletedAt: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: ThreadId.make(id),
    },
    handoff: null,
    delegatedFrom: null,
    blockedOnThreadWait: false,
    runningSubagentCount: undefined,
    runtime: null,
    remoteWorking: undefined,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    latestRun: null,
    latestUserMessageAt: null,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: hourAgo,
    settledOverride: null,
    snoozedUntil: null,
    lastVisitedAt: visitedBeforeCompletion,
    ...overrides,
  };
}

function runningRuntime() {
  return {
    status: "running" as const,
    activeRunId: RunId.make("run-1"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: null,
    lastError: null,
    updatedAt: now,
  };
}

function latestRun(status: string, completedAt: string | null = hourAgo) {
  return {
    runId: RunId.make("run-1"),
    status: status as NonNullable<OfficeThreadInput["latestRun"]>["status"],
    requestedAt: "2026-06-20T10:30:00.000Z",
    startedAt: "2026-06-20T10:31:00.000Z",
    completedAt,
    assistantMessageId: null,
  };
}

const projects = [
  { environmentId, id: projectId, title: "Alpha" },
  { environmentId, id: otherProjectId, title: "Beta" },
  { environmentId: otherEnvironmentId, id: projectId, title: "Alpha elsewhere" },
];
const environments = [
  { environmentId, label: "This machine" },
  { environmentId: otherEnvironmentId, label: "Other machine" },
];

function desksOf(threads: ReadonlyArray<OfficeThreadInput>) {
  return deriveOffice({ threads, projects, environments, now }).sections.flatMap((section) =>
    section.floors.flatMap((floor) => floor.desks.map((desk) => ({ floor, desk }))),
  );
}

function helperThread(
  id: string,
  parentId: string,
  overrides: Partial<OfficeThreadInput> = {},
): OfficeThreadInput {
  return makeThread(id, {
    lineage: {
      parentThreadId: ThreadId.make(parentId),
      relationshipToParent: "subagent",
      rootThreadId: ThreadId.make(parentId),
    },
    ...overrides,
  });
}

describe("resolveOfficeThreadStatus", () => {
  it.each([
    ["own approval is Needs you", makeThread("a", { hasPendingApprovals: true }), "needsYou"],
    ["own question is Needs you", makeThread("a", { hasPendingUserInput: true }), "needsYou"],
    [
      "Needs you outranks Working",
      makeThread("a", { hasPendingUserInput: true, runtime: runningRuntime() }),
      "needsYou",
    ],
    [
      "a child-only ask is Working while the parent runs",
      makeThread("a", { pendingSubagentRequest: "approval", runtime: runningRuntime() }),
      "working",
    ],
    [
      "waiting only on helpers (blocked on thread wait) is Working",
      makeThread("a", { runtime: runningRuntime() }),
      "working",
    ],
    ["remote working is Working", makeThread("a", { remoteWorking: true }), "working"],
    [
      "unread completed turn is Shipped",
      makeThread("a", { latestRun: latestRun("completed") }),
      "shipped",
    ],
    [
      "failed latest turn is never Shipped",
      makeThread("a", { latestRun: latestRun("failed") }),
      "onBreak",
    ],
    [
      "interrupted latest turn is never Shipped",
      makeThread("a", { latestRun: latestRun("interrupted") }),
      "onBreak",
    ],
    [
      "completed turn already visited is On break",
      makeThread("a", {
        latestRun: latestRun("completed"),
        lastVisitedAt: "2026-06-20T11:30:00.000Z",
      }),
      "onBreak",
    ],
    ["idle thread is On break", makeThread("a"), "onBreak"],
  ])("%s", (_name, input, expected) => {
    expect(resolveOfficeThreadStatus(input)).toBe(expected);
  });
});

describe("deriveOffice live set", () => {
  it("includes a thread active within 24h and excludes one at exactly 24h", () => {
    const desks = desksOf([
      makeThread("recent", { updatedAt: "2026-06-19T12:00:01.000Z" }),
      makeThread("boundary", { updatedAt: "2026-06-19T12:00:00.000Z" }),
      makeThread("stale", { updatedAt: "2026-06-19T11:59:59.000Z" }),
    ]);
    expect(desks.map(({ desk }) => desk.threadId)).toEqual([ThreadId.make("recent")]);
  });

  it("keeps Working, Needs you, and Shipped desks past the 24h window", () => {
    const old = "2026-06-17T12:00:00.000Z";
    const desks = desksOf([
      makeThread("working", { updatedAt: old, runtime: runningRuntime() }),
      makeThread("waiting", { updatedAt: old, hasPendingApprovals: true }),
      makeThread("shipped", {
        updatedAt: old,
        latestRun: latestRun("completed", old),
        lastVisitedAt: "2026-06-16T12:00:00.000Z",
      }),
    ]);
    expect(new Set(desks.map(({ desk }) => desk.threadId))).toEqual(
      new Set([ThreadId.make("working"), ThreadId.make("waiting"), ThreadId.make("shipped")]),
    );
  });

  it.each([
    ["archived", makeThread("a", { archivedAt: now, runtime: runningRuntime() })],
    ["deleted", makeThread("a", { deletedAt: now, runtime: runningRuntime() })],
    ["settled idle", makeThread("a", { settledOverride: "settled" as const })],
    ["snoozed idle", makeThread("a", { snoozedUntil: "2026-06-21T12:00:00.000Z" })],
    [
      "subagent child",
      makeThread("a", {
        lineage: {
          parentThreadId: ThreadId.make("parent"),
          relationshipToParent: "subagent",
          rootThreadId: ThreadId.make("parent"),
        },
        runtime: runningRuntime(),
      }),
    ],
    [
      "side chat",
      makeThread("a", {
        lineage: {
          parentThreadId: ThreadId.make("parent"),
          relationshipToParent: null,
          rootThreadId: ThreadId.make("parent"),
          sideChat: true,
        },
        runtime: runningRuntime(),
      }),
    ],
    [
      "workflow step",
      makeThread("a", {
        lineage: {
          parentThreadId: ThreadId.make("parent"),
          relationshipToParent: null,
          rootThreadId: ThreadId.make("parent"),
          workflowStep: true,
        },
        runtime: runningRuntime(),
      }),
    ],
  ])("gives no desk to a %s thread", (_name, input) => {
    expect(desksOf([input])).toEqual([]);
  });

  it("hides a delegated task shown under its parent", () => {
    const input = makeThread("a", { runtime: runningRuntime() });
    const model = deriveOffice({
      threads: [input],
      projects,
      environments,
      now,
      delegatedUnderParent: new Set([
        threadKey({ environmentId: input.environmentId, threadId: input.id }),
      ]),
    });
    expect(model.sections).toEqual([]);
  });
});

describe("deriveOffice grouping and ordering", () => {
  it("groups by physical project per environment, drops empty floors and sections, keeps environment order", () => {
    const model = deriveOffice({
      threads: [
        makeThread("other-env", { environmentId: otherEnvironmentId }),
        makeThread("stale", { projectId: otherProjectId, updatedAt: "2026-06-01T00:00:00.000Z" }),
        makeThread("alpha", {}),
      ],
      projects,
      environments,
      now,
    });
    expect(model.sections.map((section) => section.label)).toEqual([
      "This machine",
      "Other machine",
    ]);
    expect(model.sections[0]?.floors.map((floor) => floor.title)).toEqual(["Alpha"]);
    expect(model.sections[1]?.floors.map((floor) => floor.title)).toEqual(["Alpha elsewhere"]);
  });

  it("orders desks Needs you, Working, Shipped, On break, then recent activity", () => {
    const desks = desksOf([
      makeThread("break", { updatedAt: hourAgo, lastVisitedAt: now }),
      makeThread("shipped", { latestRun: latestRun("completed") }),
      makeThread("working", { runtime: runningRuntime(), updatedAt: "2026-06-20T11:30:00.000Z" }),
      makeThread("needs-you", { hasPendingApprovals: true }),
    ]);
    expect(desks.map(({ desk }) => desk.status)).toEqual([
      "needsYou",
      "working",
      "shipped",
      "onBreak",
    ]);
  });

  it("puts a floor with a Needs you desk before a more recently active floor", () => {
    const model = deriveOffice({
      threads: [
        makeThread("recent-break", { updatedAt: hourAgo, lastVisitedAt: now }),
        makeThread("old-needs-you", {
          projectId: otherProjectId,
          updatedAt: "2026-06-19T13:00:00.000Z",
          hasPendingUserInput: true,
        }),
      ],
      projects,
      environments,
      now,
    });
    expect(model.sections[0]?.floors.map((floor) => floor.title)).toEqual(["Beta", "Alpha"]);
  });
});

describe("deriveOffice helpers", () => {
  it("gives a desk no helpers when the thread has none", () => {
    const desks = desksOf([makeThread("parent", { runtime: runningRuntime() })]);
    expect(desks).toHaveLength(1);
    expect(desks[0]?.desk.helpers).toBeNull();
  });

  it("aggregates finished helpers on the parent desk and gives the child no desk", () => {
    const desks = desksOf([
      makeThread("parent"),
      helperThread("child", "parent", { latestRun: latestRun("completed") }),
    ]);
    expect(desks.map(({ desk }) => desk.threadId)).toEqual([ThreadId.make("parent")]);
    expect(desks[0]?.desk.helpers).toEqual({ count: 1, state: "finished" });
  });

  it("aggregates waiting helpers ahead of working ones without making the parent Needs you", () => {
    const desks = desksOf([
      makeThread("parent", {
        runtime: runningRuntime(),
        blockedOnThreadWait: true,
        pendingSubagentRequest: "approval",
      }),
      helperThread("waiting", "parent", {
        runtime: runningRuntime(),
        hasPendingApprovals: true,
      }),
      helperThread("busy", "parent", { runtime: runningRuntime() }),
    ]);
    expect(desks.map(({ desk }) => desk.threadId)).toEqual([ThreadId.make("parent")]);
    expect(desks[0]?.desk.status).toBe("working");
    expect(desks[0]?.desk.helpers).toEqual({ count: 2, state: "waiting" });
  });

  it("reads Working when the parent waits for busy helpers", () => {
    const desks = desksOf([
      makeThread("parent", { runtime: runningRuntime(), blockedOnThreadWait: true }),
      helperThread("child", "parent", { runtime: runningRuntime() }),
    ]);
    expect(desks[0]?.desk.status).toBe("working");
    expect(desks[0]?.desk.helpers).toEqual({ count: 1, state: "working" });
  });

  it("reads Working for an idle parent whose helpers are still busy", () => {
    const desks = desksOf([
      makeThread("parent"),
      helperThread("child", "parent", { runtime: runningRuntime() }),
    ]);
    expect(desks[0]?.desk.status).toBe("working");
    expect(desks[0]?.desk.helpers).toEqual({ count: 1, state: "working" });
  });

  it.each([
    ["own permission prompt", { hasPendingApprovals: true }],
    ["own question", { hasPendingUserInput: true }],
  ] as const)("reads Needs you for the parent's %s regardless of busy helpers", (_name, ownAsk) => {
    const desks = desksOf([
      makeThread("parent", { runtime: runningRuntime(), ...ownAsk }),
      helperThread("child", "parent", { runtime: runningRuntime() }),
    ]);
    expect(desks[0]?.desk.status).toBe("needsYou");
    expect(desks[0]?.desk.helpers).toEqual({ count: 1, state: "working" });
  });

  it("counts nested subagents on their top-level parent only", () => {
    const desks = desksOf([
      makeThread("top", { runtime: runningRuntime(), blockedOnThreadWait: true }),
      helperThread("child", "top", { runtime: runningRuntime() }),
      makeThread("grandchild", {
        runtime: runningRuntime(),
        lineage: {
          parentThreadId: ThreadId.make("child"),
          relationshipToParent: "subagent",
          rootThreadId: ThreadId.make("top"),
        },
      }),
    ]);
    expect(desks.map(({ desk }) => desk.threadId)).toEqual([ThreadId.make("top")]);
    expect(desks[0]?.desk.helpers).toEqual({ count: 2, state: "working" });
  });

  it("counts cross-environment delegated helpers on the parent desk", () => {
    const parent = makeThread("parent", { runtime: runningRuntime(), blockedOnThreadWait: true });
    const delegated = makeThread("delegated", {
      environmentId: otherEnvironmentId,
      runtime: runningRuntime(),
      delegatedFrom: {
        environmentId,
        threadId: ThreadId.make("parent"),
        title: "Thread parent",
      },
    });
    const model = deriveOffice({
      threads: [parent, delegated],
      projects,
      environments,
      now,
      delegatedUnderParent: new Set([
        threadKey({ environmentId: delegated.environmentId, threadId: delegated.id }),
      ]),
    });
    const desks = model.sections.flatMap((section) =>
      section.floors.flatMap((floor) => floor.desks),
    );
    expect(desks.map((desk) => desk.threadId)).toEqual([ThreadId.make("parent")]);
    expect(desks[0]?.helpers).toEqual({ count: 1, state: "working" });
  });

  it("does not count side chats as helpers", () => {
    const desks = desksOf([
      makeThread("parent"),
      makeThread("side", {
        lineage: {
          parentThreadId: ThreadId.make("parent"),
          relationshipToParent: null,
          rootThreadId: ThreadId.make("parent"),
          sideChat: true,
        },
        runtime: runningRuntime(),
      }),
    ]);
    expect(desks.map(({ desk }) => desk.threadId)).toEqual([ThreadId.make("parent")]);
    expect(desks[0]?.desk.helpers).toBeNull();
  });

  it("counts provider-native helpers from runningSubagentCount when no child shells are present", () => {
    const desks = desksOf([
      makeThread("parent", {
        runtime: runningRuntime(),
        blockedOnThreadWait: true,
        runningSubagentCount: 2,
      }),
    ]);
    expect(desks[0]?.desk.helpers).toEqual({ count: 2, state: "working" });
  });

  it("does not double-count a shell helper already in runningSubagentCount", () => {
    const desks = desksOf([
      makeThread("parent", {
        runtime: runningRuntime(),
        blockedOnThreadWait: true,
        runningSubagentCount: 1,
      }),
      helperThread("child", "parent", { runtime: runningRuntime() }),
    ]);
    expect(desks[0]?.desk.helpers).toEqual({ count: 1, state: "working" });
  });
});
