import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { threadKey } from "./entities.ts";
import {
  deriveOffice,
  filterOfficeToNeedsYou,
  officeDeskKey,
  officeDeskStatuses,
  resolveOfficePetKind,
  resolveOfficeShippedTransitions,
  resolveOfficeThreadStatus,
  searchOffice,
  type OfficeModel,
  type OfficeStatus,
  type OfficeThreadInput,
} from "./office.ts";

const environmentId = EnvironmentId.make("environment-1");
const otherEnvironmentId = EnvironmentId.make("environment-2");
const projectId = ProjectId.make("project-1");
const otherProjectId = ProjectId.make("project-2");
const thirdProjectId = ProjectId.make("project-3");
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
    latestUserMessageAt: hourAgo,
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
  { environmentId, id: thirdProjectId, title: "Gamma" },
  { environmentId: otherEnvironmentId, id: projectId, title: "Alpha elsewhere" },
  { environmentId: otherEnvironmentId, id: otherProjectId, title: "Beta elsewhere" },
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

function allDesksOf(model: OfficeModel) {
  return model.sections.flatMap((section) => section.floors.flatMap((floor) => floor.desks));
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
  it("includes a thread active within 24h, and one at exactly 24h", () => {
    const desks = desksOf([
      makeThread("recent", { latestUserMessageAt: "2026-06-19T12:00:01.000Z" }),
      makeThread("boundary", { latestUserMessageAt: "2026-06-19T12:00:00.000Z" }),
      makeThread("stale", { latestUserMessageAt: "2026-06-19T11:59:59.000Z" }),
    ]);
    expect(desks.map(({ desk }) => desk.threadId)).toEqual([
      ThreadId.make("recent"),
      ThreadId.make("boundary"),
    ]);
  });

  it("gives no desk to a thread with no agent activity at all", () => {
    // A rename or a pin writes the shell, never the run or the user message, so
    // neither can age an idle desk into the live window.
    expect(desksOf([makeThread("draft", { latestUserMessageAt: null })])).toEqual([]);
  });

  it("keeps Working, Needs you, and Shipped desks past the 24h window", () => {
    const old = "2026-06-17T12:00:00.000Z";
    const desks = desksOf([
      makeThread("working", { latestUserMessageAt: old, runtime: runningRuntime() }),
      makeThread("waiting", { latestUserMessageAt: old, hasPendingApprovals: true }),
      makeThread("shipped", {
        latestUserMessageAt: old,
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

  it.each([
    ["failed", latestRun("failed")],
    ["interrupted", latestRun("interrupted")],
  ] as const)("keeps a settled desk with an unseen %s turn", (_name, run) => {
    const desks = desksOf([makeThread("a", { settledOverride: "settled", latestRun: run })]);
    expect(desks.map(({ desk }) => desk.status)).toEqual(["onBreak"]);
  });

  it("dismisses a settled desk once its failed turn has been seen", () => {
    const desks = desksOf([
      makeThread("a", {
        settledOverride: "settled",
        latestRun: latestRun("failed"),
        lastVisitedAt: "2026-06-20T11:30:00.000Z",
      }),
    ]);
    expect(desks).toEqual([]);
  });

  it("dismisses a settled desk whose failure aged out of the live window", () => {
    const old = "2026-06-18T12:00:00.000Z";
    const desks = desksOf([
      makeThread("a", { settledOverride: "settled", latestRun: latestRun("failed", old) }),
    ]);
    expect(desks).toEqual([]);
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
        makeThread("stale", {
          projectId: otherProjectId,
          latestUserMessageAt: "2026-06-01T00:00:00.000Z",
        }),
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
      makeThread("break", { latestUserMessageAt: hourAgo, lastVisitedAt: now }),
      makeThread("shipped", { latestRun: latestRun("completed") }),
      makeThread("working", {
        runtime: runningRuntime(),
        latestUserMessageAt: "2026-06-20T11:30:00.000Z",
      }),
      makeThread("needs-you", { hasPendingApprovals: true }),
    ]);
    expect(desks.map(({ desk }) => desk.status)).toEqual([
      "needsYou",
      "working",
      "shipped",
      "onBreak",
    ]);
  });

  it("keeps status priority ahead of recency, ordering same-status desks by recent activity", () => {
    const desks = desksOf([
      makeThread("break-newest", {
        title: "Newest break",
        latestUserMessageAt: "2026-06-20T11:59:00.000Z",
        lastVisitedAt: now,
      }),
      makeThread("shipped-newer", {
        title: "Shipped",
        latestRun: latestRun("completed", "2026-06-20T11:30:00.000Z"),
      }),
      makeThread("working-older", {
        title: "Working",
        runtime: runningRuntime(),
        latestUserMessageAt: "2026-06-20T11:00:00.000Z",
      }),
      makeThread("needs-you-oldest", {
        title: "Needs you",
        hasPendingApprovals: true,
        latestUserMessageAt: "2026-06-20T10:00:00.000Z",
      }),
      makeThread("break-older", {
        title: "Alpha break",
        latestUserMessageAt: "2026-06-20T11:15:00.000Z",
        lastVisitedAt: now,
      }),
      makeThread("break-same-time", {
        title: "Zulu break",
        latestUserMessageAt: "2026-06-20T11:59:00.000Z",
        lastVisitedAt: now,
      }),
    ]);
    expect(desks.map(({ desk }) => desk.threadId)).toEqual([
      ThreadId.make("needs-you-oldest"),
      ThreadId.make("working-older"),
      ThreadId.make("shipped-newer"),
      ThreadId.make("break-newest"),
      ThreadId.make("break-same-time"),
      ThreadId.make("break-older"),
    ]);
  });

  it("orders Needs you floors by recent activity, ahead of a more recent On break floor", () => {
    const model = deriveOffice({
      threads: [
        makeThread("alpha-needs-you", {
          latestUserMessageAt: "2026-06-19T13:00:00.000Z",
          hasPendingUserInput: true,
        }),
        makeThread("beta-needs-you", {
          projectId: otherProjectId,
          latestUserMessageAt: "2026-06-20T11:00:00.000Z",
          hasPendingApprovals: true,
        }),
        makeThread("gamma-break", {
          projectId: thirdProjectId,
          latestUserMessageAt: "2026-06-20T11:59:00.000Z",
          lastVisitedAt: now,
        }),
      ],
      projects,
      environments,
      now,
    });
    expect(model.sections[0]?.floors.map((floor) => floor.title)).toEqual([
      "Beta",
      "Alpha",
      "Gamma",
    ]);
    expect(model.sections[0]?.floors.map((floor) => floor.hasNeedsYou)).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("orders floors without Needs you by recent activity, then title on ties", () => {
    const byActivity = deriveOffice({
      threads: [
        makeThread("alpha", {
          latestUserMessageAt: "2026-06-20T11:00:00.000Z",
          lastVisitedAt: now,
        }),
        makeThread("beta", {
          projectId: otherProjectId,
          latestUserMessageAt: "2026-06-20T11:30:00.000Z",
          lastVisitedAt: now,
        }),
      ],
      projects,
      environments,
      now,
    });
    expect(byActivity.sections[0]?.floors.map((floor) => floor.title)).toEqual(["Beta", "Alpha"]);

    const byTitle = deriveOffice({
      threads: [
        makeThread("beta", {
          projectId: otherProjectId,
          latestUserMessageAt: hourAgo,
          lastVisitedAt: now,
        }),
        makeThread("alpha", { latestUserMessageAt: hourAgo, lastVisitedAt: now }),
      ],
      projects,
      environments,
      now,
    });
    expect(byTitle.sections[0]?.floors.map((floor) => floor.title)).toEqual(["Alpha", "Beta"]);
  });

  it("omits an environment with no live desk and keeps input environment order", () => {
    const model = deriveOffice({
      threads: [
        makeThread("here", {}),
        makeThread("elsewhere-stale", {
          environmentId: otherEnvironmentId,
          latestUserMessageAt: "2026-06-01T00:00:00.000Z",
        }),
      ],
      projects,
      environments: [environments[1]!, environments[0]!],
      now,
    });
    expect(model.sections.map((section) => section.label)).toEqual(["This machine"]);

    const reversed = deriveOffice({
      threads: [makeThread("here", {}), makeThread("there", { environmentId: otherEnvironmentId })],
      projects,
      environments: [environments[1]!, environments[0]!],
      now,
    });
    expect(reversed.sections.map((section) => section.label)).toEqual([
      "Other machine",
      "This machine",
    ]);
  });

  it("promotes Needs you floors within each environment section", () => {
    const model = deriveOffice({
      threads: [
        makeThread("alpha-break", {
          latestUserMessageAt: "2026-06-20T11:59:00.000Z",
          lastVisitedAt: now,
        }),
        makeThread("beta-needs-you", {
          projectId: otherProjectId,
          latestUserMessageAt: "2026-06-19T13:00:00.000Z",
          hasPendingUserInput: true,
        }),
        makeThread("elsewhere-break", {
          environmentId: otherEnvironmentId,
          latestUserMessageAt: "2026-06-20T11:59:00.000Z",
          lastVisitedAt: now,
        }),
        makeThread("elsewhere-needs-you", {
          environmentId: otherEnvironmentId,
          projectId: otherProjectId,
          latestUserMessageAt: "2026-06-19T13:00:00.000Z",
          hasPendingApprovals: true,
        }),
      ],
      projects,
      environments,
      now,
    });
    expect(model.sections.map((section) => section.floors.map((floor) => floor.title))).toEqual([
      ["Beta", "Alpha"],
      ["Beta elsewhere", "Alpha elsewhere"],
    ]);
  });

  it("suppresses environment headers for a single-environment user", () => {
    const model = deriveOffice({
      threads: [makeThread("only", {})],
      projects,
      environments: [environments[0]!],
      now,
    });
    expect(model.sections).toHaveLength(1);
    expect(model.showEnvironmentHeaders).toBe(false);
  });

  it("suppresses environment headers when only one Environment contributes desks", () => {
    const model = deriveOffice({
      threads: [makeThread("only", {})],
      projects,
      environments,
      now,
    });
    expect(model.sections).toHaveLength(1);
    expect(model.showEnvironmentHeaders).toBe(false);
  });

  it("suppresses environment headers when nothing renders at all", () => {
    const model = deriveOffice({ threads: [], projects, environments, now });
    expect(model.showEnvironmentHeaders).toBe(false);
  });

  it("shows environment headers when desks span multiple environments", () => {
    const model = deriveOffice({
      threads: [makeThread("here", {}), makeThread("there", { environmentId: otherEnvironmentId })],
      projects,
      environments: [environments[0]!],
      now,
    });
    expect(model.sections.map((section) => section.label)).toEqual([
      "This machine",
      "environment-2",
    ]);
    expect(model.showEnvironmentHeaders).toBe(true);
  });

  it("puts a floor with a Needs you desk before a more recently active floor", () => {
    const model = deriveOffice({
      threads: [
        makeThread("recent-break", { latestUserMessageAt: hourAgo, lastVisitedAt: now }),
        makeThread("old-needs-you", {
          projectId: otherProjectId,
          latestUserMessageAt: "2026-06-19T13:00:00.000Z",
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

describe("deriveOffice counts", () => {
  it("counts each status across the desks it renders", () => {
    const model = deriveOffice({
      threads: [
        makeThread("working", { runtime: runningRuntime() }),
        makeThread("needs-you", { projectId: otherProjectId, hasPendingUserInput: true }),
        makeThread("shipped", { latestRun: latestRun("completed") }),
        makeThread("break", { lastVisitedAt: now }),
        // Threads with no desk never reach the counts.
        makeThread("stale", {
          latestUserMessageAt: "2026-06-01T00:00:00.000Z",
          lastVisitedAt: now,
        }),
        makeThread("archived-needs-you", { archivedAt: now, hasPendingApprovals: true }),
      ],
      projects,
      environments,
      now,
    });
    expect(model.counts).toEqual({ needsYou: 1, working: 1, shipped: 1, onBreak: 1 });
    const total =
      model.counts.needsYou + model.counts.working + model.counts.shipped + model.counts.onBreak;
    expect(total).toBe(allDesksOf(model).length);
  });

  it("counts a parent as Working once busy helpers lift it out of On break", () => {
    const model = deriveOffice({
      threads: [
        makeThread("parent"),
        helperThread("child", "parent", { runtime: runningRuntime() }),
      ],
      projects,
      environments,
      now,
    });
    expect(allDesksOf(model).map((desk) => desk.status)).toEqual(["working"]);
    expect(model.counts).toEqual({ needsYou: 0, working: 1, shipped: 0, onBreak: 0 });
  });

  it("derives live counts from the current threads", () => {
    const waiting = deriveOffice({
      threads: [makeThread("a", { hasPendingApprovals: true })],
      projects,
      environments,
      now,
    });
    expect(waiting.counts).toEqual({ needsYou: 1, working: 0, shipped: 0, onBreak: 0 });

    const cleared = deriveOffice({
      threads: [makeThread("a", { lastVisitedAt: now })],
      projects,
      environments,
      now,
    });
    expect(cleared.counts).toEqual({ needsYou: 0, working: 0, shipped: 0, onBreak: 1 });
  });

  it("reports zero counts when the clock is unparseable", () => {
    const model = deriveOffice({
      threads: [makeThread("a", { hasPendingApprovals: true })],
      projects,
      environments,
      now: "not-a-timestamp",
    });
    expect(model.sections).toEqual([]);
    expect(model.counts).toEqual({ needsYou: 0, working: 0, shipped: 0, onBreak: 0 });
  });
});

describe("filterOfficeToNeedsYou", () => {
  const threads = [
    makeThread("working", { runtime: runningRuntime() }),
    makeThread("needs-you", { projectId: otherProjectId, hasPendingUserInput: true }),
    makeThread("shipped", { latestRun: latestRun("completed") }),
    makeThread("break", { lastVisitedAt: now }),
  ];

  function model() {
    return deriveOffice({ threads, projects, environments, now });
  }

  it("keeps only Needs-you desks, and drops empty floors and sections", () => {
    const filtered = filterOfficeToNeedsYou(model());
    expect(allDesksOf(filtered).map((desk) => desk.status)).toEqual(["needsYou"]);
    expect(allDesksOf(filtered)).toHaveLength(1);
    expect(filtered.sections).toHaveLength(1);
    expect(filtered.sections[0]?.floors.map((floor) => floor.projectId)).toEqual([otherProjectId]);
  });

  it("carries the unfiltered counts and section headers through unchanged", () => {
    const unfiltered = model();
    const filtered = filterOfficeToNeedsYou(unfiltered);
    expect(filtered.counts).toEqual(unfiltered.counts);
    expect(filtered.counts).toEqual({ needsYou: 1, working: 1, shipped: 1, onBreak: 1 });
    expect(filtered.showEnvironmentHeaders).toBe(unfiltered.showEnvironmentHeaders);
    // Filtering is a view over the same desks, never a second derivation.
    const floorCount = (model: OfficeModel) =>
      model.sections.reduce((sum, section) => sum + section.floors.length, 0);
    expect(floorCount(unfiltered)).toBeGreaterThan(floorCount(filtered));
  });

  it("filters an office with no Needs-you desk to nothing while keeping its counts", () => {
    const unfiltered = deriveOffice({
      threads: [makeThread("working", { runtime: runningRuntime() })],
      projects,
      environments,
      now,
    });
    const filtered = filterOfficeToNeedsYou(unfiltered);
    expect(filtered.sections).toEqual([]);
    expect(filtered.counts).toEqual({ needsYou: 0, working: 1, shipped: 0, onBreak: 0 });
  });

  it("does not mutate the source model", () => {
    const unfiltered = model();
    const sectionsBefore = unfiltered.sections;
    const desksBefore = allDesksOf(unfiltered);
    filterOfficeToNeedsYou(unfiltered);
    expect(unfiltered.sections).toBe(sectionsBefore);
    expect(allDesksOf(unfiltered)).toEqual(desksBefore);
  });
});

describe("resolveOfficeShippedTransitions", () => {
  function officeStatuses(threads: ReadonlyArray<OfficeThreadInput>) {
    return officeDeskStatuses(deriveOffice({ threads, projects, environments, now }));
  }

  /** `null` previous is the page's first look, which never sparkles. */
  function sparks(
    previous: ReadonlyArray<OfficeThreadInput> | null,
    current: ReadonlyArray<OfficeThreadInput>,
  ) {
    return resolveOfficeShippedTransitions({
      previous: previous === null ? null : officeStatuses(previous),
      current: officeStatuses(current),
      reducedMotion: false,
    });
  }

  const sparkleKeys = (keys: ReadonlySet<string>) => [...keys].sort();
  const deskKey = (id: string) => officeDeskKey({ environmentId, threadId: ThreadId.make(id) });

  it("sparkles a desk that becomes Shipped since the last look", () => {
    expect(
      sparkleKeys(
        sparks([makeThread("a")], [makeThread("a", { latestRun: latestRun("completed") })]),
      ),
    ).toEqual([deskKey("a")]);
  });

  it("sparkles every desk that becomes Shipped at once", () => {
    expect(
      sparkleKeys(
        sparks(
          [makeThread("a"), makeThread("b"), makeThread("c")],
          [
            makeThread("a", { latestRun: latestRun("completed") }),
            makeThread("b", { latestRun: latestRun("completed") }),
            makeThread("c", { runtime: runningRuntime() }),
          ],
        ),
      ),
    ).toEqual([deskKey("a"), deskKey("b")]);
  });

  it("stays quiet for a desk that was already Shipped before the look", () => {
    const shipped = [makeThread("a", { latestRun: latestRun("completed") })];
    expect(sparkleKeys(sparks(shipped, shipped))).toEqual([]);
  });

  it.each([
    [
      "left Shipped after a visit",
      makeThread("a", {
        latestRun: latestRun("completed"),
        lastVisitedAt: "2026-06-20T11:30:00.000Z",
      }),
    ],
    ["became Needs you", makeThread("a", { hasPendingApprovals: true })],
    ["started Working", makeThread("a", { runtime: runningRuntime() })],
  ])("stays quiet for a Shipped desk that %s", (_name, current) => {
    const previous = [makeThread("a", { latestRun: latestRun("completed") })];
    expect(sparkleKeys(sparks(previous, [current]))).toEqual([]);
  });

  it("stays quiet on the first look, when the page never saw a desk arrive", () => {
    expect(
      sparkleKeys(sparks(null, [makeThread("a", { latestRun: latestRun("completed") })])),
    ).toEqual([]);
  });

  it("sparkles a desk that arrives already Shipped while the page watched", () => {
    // The thread was created and finished between two looks, so its very first
    // appearance is Shipped; the page witnessed the arrival either way.
    expect(
      sparkleKeys(
        sparks(
          [makeThread("other")],
          [makeThread("other"), makeThread("a", { latestRun: latestRun("completed") })],
        ),
      ),
    ).toEqual([deskKey("a")]);
  });

  it("scopes desk keys to their environment", () => {
    const there = makeThread("a", {
      environmentId: otherEnvironmentId,
      latestRun: latestRun("completed"),
    });
    // Same thread id, other Environment: the Shipped desk there neither silences
    // nor stands in for the desk that just shipped here.
    expect(
      sparkleKeys(
        sparks(
          [there, makeThread("a")],
          [there, makeThread("a", { latestRun: latestRun("completed") })],
        ),
      ),
    ).toEqual([deskKey("a")]);
  });

  it("plays nothing at all under reduced motion", () => {
    const transitions = resolveOfficeShippedTransitions({
      previous: officeStatuses([makeThread("a")]),
      current: officeStatuses([makeThread("a", { latestRun: latestRun("completed") })]),
      reducedMotion: true,
    });
    expect(sparkleKeys(transitions)).toEqual([]);
  });
});

describe("resolveOfficePetKind", () => {
  const kind = (driver: string) => ProviderDriverKind.make(driver);

  it.each([
    ["Claude Code is a crab", { driverKind: kind("claudeAgent") }, "claude"],
    ["Codex is a robot", { driverKind: kind("codex") }, "codex"],
    ["OpenCode is a penguin", { driverKind: kind("opencode") }, "opencode"],
    ["Antigravity is an astronaut", { driverKind: kind("antigravity") }, "antigravity"],
    ["Pi is a sheep", { driverKind: kind("pi") }, "pi"],
    [
      "Hermes by its ACP agent id is a herald",
      { driverKind: kind("acpRegistry"), acpRegistryAgentId: "hermes-agent" },
      "hermes",
    ],
    [
      "Claude through the ACP registry is still a crab",
      { driverKind: kind("acpRegistry"), acpRegistryAgentId: "claude-acp" },
      "claude",
    ],
    [
      "Codex through the ACP registry is still a robot",
      { driverKind: kind("acpRegistry"), acpRegistryAgentId: "codex-acp" },
      "codex",
    ],
    [
      "Antigravity through the ACP registry is still an astronaut",
      { driverKind: kind("acpRegistry"), acpRegistryAgentId: "antigravity-acp" },
      "antigravity",
    ],
    [
      "OpenCode through the ACP registry is still a penguin",
      { driverKind: kind("acpRegistry"), acpRegistryAgentId: "opencode-v2" },
      "opencode",
    ],
    [
      "Hermes behind a wrapper matches on its display name",
      { driverKind: kind("acpRegistry"), displayName: "Hermes Agent" },
      "hermes",
    ],
    [
      "another ACP agent is the generic pet",
      { driverKind: kind("acpRegistry"), acpRegistryAgentId: "gemini" },
      "generic",
    ],
    ["Cursor is the generic pet", { driverKind: kind("cursor") }, "generic"],
    ["Grok is the generic pet", { driverKind: kind("grok") }, "generic"],
    ["Kiro is the generic pet", { driverKind: kind("kiro") }, "generic"],
    ["Muse is the generic pet", { driverKind: kind("muse") }, "generic"],
    ["fx is the generic pet", { driverKind: kind("fx") }, "generic"],
    ["a custom driver kind is the generic pet", { driverKind: kind("myCustomAgent") }, "generic"],
  ] as const)("%s", (_name, provider, expected) => {
    expect(resolveOfficePetKind(provider)).toBe(expected);
  });
});

describe("searchOffice", () => {
  const statusWords: Record<OfficeStatus, ReadonlyArray<string>> = {
    working: ["Arbeitet", "Working"],
    needsYou: ["Braucht dich", "Needs you"],
    shipped: ["Geliefert", "Shipped"],
    onBreak: ["Pause", "On break"],
  };
  const providers = new Map([
    [`${environmentId}:${ProviderInstanceId.make("claudeAgent")}`, { displayName: "Claude" }],
  ]);

  function officeModel() {
    return deriveOffice({
      threads: [
        makeThread("working", { title: "Fix login flow", runtime: runningRuntime() }),
        makeThread("shipped", {
          title: "Review sidebar",
          projectId: otherProjectId,
          latestRun: latestRun("completed"),
        }),
        makeThread("break", {
          title: "Café parser",
          projectId: thirdProjectId,
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        }),
      ],
      projects,
      environments,
      now,
    });
  }

  function search(query: string, model: OfficeModel = officeModel()) {
    const result = searchOffice(model, { query, statusWords, providers });
    return {
      ...result,
      desks: result.sections.flatMap((section) => section.floors.flatMap((floor) => floor.desks)),
    };
  }

  function matchingThreadIds(query: string, model?: OfficeModel) {
    return search(query, model)
      .desks.filter((desk) => desk.matchesQuery)
      .map((desk) => String(desk.threadId));
  }

  it.each(["", "   "])("the empty query %j matches every desk and navigates nowhere", (query) => {
    const { desks, search: state } = search(query);
    expect(state).toEqual({ active: false, matchCount: 3, totalCount: 3, firstMatch: null });
    expect(desks.map((desk) => desk.matchesQuery)).toEqual([true, true, true]);
  });

  it("matches only desks holding every query word across title, Floor, Provider, or status", () => {
    expect(matchingThreadIds("fix alpha")).toEqual(["working"]);
    expect(matchingThreadIds("cafe claude pause")).toEqual(["break"]);
    expect(matchingThreadIds("fix sidebar")).toEqual([]);
  });

  it("matches status words in the UI language and in English", () => {
    expect(matchingThreadIds("arbeitet")).toEqual(["working"]);
    expect(matchingThreadIds("WORKING")).toEqual(["working"]);
    expect(matchingThreadIds("gELiefert")).toEqual(["shipped"]);
    expect(matchingThreadIds("on break")).toEqual(["break"]);
  });

  it("matches the provider instance id a desk shows when the catalog has no name", () => {
    expect(matchingThreadIds("codex")).toEqual(["working", "shipped"]);
  });

  it("folds case and diacritics in the query and in the fields", () => {
    expect(matchingThreadIds("CAFÉ parser")).toEqual(["break"]);
    expect(matchingThreadIds("review")).toEqual(["shipped"]);
  });

  it("keeps every desk in place, counts the matches, and names the first one", () => {
    const model = officeModel();
    const { desks, search: state } = search("fix alpha", model);
    const before = model.sections.flatMap((section) =>
      section.floors.flatMap((floor) => floor.desks),
    );
    expect(desks.map((desk) => `${desk.environmentId}:${desk.threadId}`)).toEqual(
      before.map((desk) => `${desk.environmentId}:${desk.threadId}`),
    );
    expect(desks.map((desk) => desk.matchesQuery)).toEqual([true, false, false]);
    expect(state).toEqual({
      active: true,
      matchCount: 1,
      totalCount: 3,
      firstMatch: { environmentId, threadId: ThreadId.make("working") },
    });
  });

  it("takes the first match in desk order, not the first thread in the list", () => {
    const model = deriveOffice({
      threads: [
        makeThread("calm", { title: "Alpha calm", runtime: runningRuntime() }),
        makeThread("ask", { title: "Alpha ask", hasPendingApprovals: true }),
      ],
      projects,
      environments,
      now,
    });
    expect(search("alpha", model).search.firstMatch?.threadId).toBe(ThreadId.make("ask"));
  });

  it("counts only the desks the Needs-you filter left on screen", () => {
    const model = deriveOffice({
      threads: [
        makeThread("ask", { title: "Alpha ask", hasPendingApprovals: true }),
        makeThread("calm", { title: "Alpha calm", runtime: runningRuntime() }),
      ],
      projects,
      environments,
      now,
    });
    const { desks, search: state } = search("alpha", filterOfficeToNeedsYou(model));
    expect(desks.map((desk) => String(desk.threadId))).toEqual(["ask"]);
    expect(state).toEqual({
      active: true,
      matchCount: 1,
      totalCount: 1,
      firstMatch: { environmentId, threadId: ThreadId.make("ask") },
    });
  });
});
