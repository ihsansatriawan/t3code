import {
  deriveOffice,
  filterOfficeToNeedsYou,
  officeDeskKey,
  officeDeskStatuses,
  officeProviderKey,
  resolveOfficePetKind,
  resolveOfficeShippedTransitions,
  searchOffice,
  type OfficeCounts,
  type OfficeDesk,
  type OfficeHelperState,
  type OfficeModel,
  type OfficePetKind,
  type OfficeSearchStatusWords,
  type OfficeStatus,
} from "@t3tools/client-runtime/state/office";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedProjectKey,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { Link, useNavigate } from "@tanstack/react-router";
import { msg, part, plural, T, useGT, useMessages, type Msg } from "gt-react";
import { SearchIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { isElectron } from "~/env";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { deriveProviderEntriesByEnvironment } from "~/providerInstances";
import { useDelegatedUnderParent, useProjects, useVisibleThreadShells } from "~/state/entities";
import { useEnvironmentProviders, useEnvironments } from "~/state/environments";
import { buildThreadRouteParams } from "~/threadRoutes";
import { useUiStateStore } from "~/uiStateStore";

import { resolveThreadLastVisitedAt, sortScopedProjectsForSidebar } from "../Sidebar.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { SidebarInset } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Toggle } from "../ui/toggle";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ProviderPet } from "./ProviderPet";
import { cn } from "~/lib/utils";

const STATUS_LABELS = {
  working: msg("Working"),
  needsYou: msg("Needs you"),
  shipped: msg("Shipped"),
  onBreak: msg("On break"),
};

const BADGE_TONE: Record<
  OfficeStatus | OfficeHelperState,
  "info" | "warning" | "success" | "label"
> = {
  working: "info",
  needsYou: "warning",
  shipped: "success",
  onBreak: "label",
  waiting: "warning",
  finished: "label",
};

const HELPER_STATE_LABELS: Record<OfficeHelperState, string | Msg> = {
  working: msg("Working"),
  waiting: msg("Waiting"),
  finished: msg("Finished"),
};

export function OfficePage() {
  const officeEnabled = useClientSettings((settings) => settings.officeEnabled);

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={isElectron} className="border-b">
        <h1 className="truncate text-sm font-medium">
          <T>Office</T>
        </h1>
      </WorkspacePageHeader>
      {officeEnabled ? <OfficeLive /> : <OfficeOff />}
    </SidebarInset>
  );
}

function OfficeOff() {
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>
          <T>Office is off</T>
        </EmptyTitle>
        <EmptyDescription>
          <T>
            Turn it on in{" "}
            <Link to="/settings/labs" className="underline underline-offset-2">
              Settings → Labs
            </Link>
            .
          </T>
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

const HEADER_STATUS_ORDER: ReadonlyArray<OfficeStatus> = [
  "working",
  "needsYou",
  "shipped",
  "onBreak",
];

function OfficeLive() {
  const gt = useGT();
  const resolve = useMessages();
  // Page-local only: leaving the page drops the filter, and it never reaches
  // storage or the URL.
  const [needsYouOnly, setNeedsYouOnly] = useState(false);
  const [query, setQuery] = useState("");
  const threads = useVisibleThreadShells();
  const projects = useProjects();
  const { environments } = useEnvironments();
  const providersByEnvironment = useEnvironmentProviders();
  const delegatedUnderParent = useDelegatedUnderParent();
  const localVisitedById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const now = useNowMinute();
  const startNewThread = useNewThreadHandler();
  const navigate = useNavigate({ from: "/office" });
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");

  const model = deriveOffice({
    threads: threads.map((thread) => ({
      ...thread,
      lastVisitedAt: resolveThreadLastVisitedAt(
        thread.lastVisitedAt,
        localVisitedById[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
      ),
    })),
    projects,
    environments: environments.map((environment) => ({
      environmentId: environment.environmentId,
      label: environment.label,
    })),
    now,
    delegatedUnderParent,
  });
  const { sparkled: sparkledDeskKeys, dismissSparkle } = useShippedSparkles(model, reducedMotion);

  const providerEntries = new Map<
    string,
    { readonly displayName: string; readonly petKind: OfficePetKind }
  >();
  for (const [environmentId, entries] of deriveProviderEntriesByEnvironment(
    providersByEnvironment,
  )) {
    for (const [instanceId, entry] of entries) {
      providerEntries.set(officeProviderKey({ environmentId, providerInstanceId: instanceId }), {
        displayName: entry.displayName,
        petKind: resolveOfficePetKind(entry),
      });
    }
  }

  const statusWords: OfficeSearchStatusWords = {
    working: [STATUS_LABELS.working, resolve(STATUS_LABELS.working)],
    needsYou: [STATUS_LABELS.needsYou, resolve(STATUS_LABELS.needsYou)],
    shipped: [STATUS_LABELS.shipped, resolve(STATUS_LABELS.shipped)],
    onBreak: [STATUS_LABELS.onBreak, resolve(STATUS_LABELS.onBreak)],
  };

  const mostRecentProject =
    sortScopedProjectsForSidebar(
      projects.filter((project) => project.archivedAt == null),
      threads,
      "updated_at",
    )[0] ?? null;

  // The header always counts the unfiltered model, so toggling the filter can
  // never move a number; the filter only narrows which sections render below.
  const visibleModel = needsYouOnly ? filterOfficeToNeedsYou(model) : model;
  // Search runs last, over whatever the Needs-you filter left, so its count
  // describes the desks on screen and never drops one from the layout.
  const { sections, search } = searchOffice(visibleModel, {
    query,
    statusWords,
    providers: providerEntries,
  });
  const header = (
    <OfficeHeader
      counts={model.counts}
      needsYouOnly={needsYouOnly}
      onNeedsYouOnlyChange={setNeedsYouOnly}
    />
  );

  if (model.sections.length === 0) {
    return (
      <>
        {header}
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>
              <T>No agents at work</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>
                Nothing is live right now. Desks appear here while a thread is working, waiting on
                you, or freshly finished.
              </T>
            </EmptyDescription>
            <div className="mt-5 flex justify-center">
              <Button
                size="sm"
                onClick={() => {
                  void (mostRecentProject === null
                    ? navigate({ to: "/" })
                    : startNewThread(
                        scopeProjectRef(mostRecentProject.environmentId, mostRecentProject.id),
                      ));
                }}
              >
                <T>Start a new thread</T>
              </Button>
            </div>
          </EmptyHeader>
        </Empty>
      </>
    );
  }

  if (visibleModel.sections.length === 0) {
    return (
      <>
        {header}
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>
              <T>No one needs you</T>
            </EmptyTitle>
            <EmptyDescription>
              <T>Nothing is waiting on you right now.</T>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </>
    );
  }

  return (
    <>
      {header}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-gutter-both">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-10 p-6">
          <div className="flex min-w-0 items-center gap-3">
            <InputGroup className="max-w-64">
              <InputGroupAddon>
                <SearchIcon aria-hidden className="size-3.5" />
              </InputGroupAddon>
              <InputGroupInput
                type="search"
                size="sm"
                value={query}
                placeholder={gt`Find staff`}
                aria-label={gt`Find staff`}
                onChange={(event) => setQuery(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || search.firstMatch === null) return;
                  event.preventDefault();
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(
                      scopeThreadRef(search.firstMatch.environmentId, search.firstMatch.threadId),
                    ),
                  });
                }}
              />
              {query.length > 0 ? (
                <InputGroupAddon align="inline-end" inset="pill">
                  <Button
                    type="button"
                    size="icon-micro"
                    variant="ghost-muted"
                    aria-label={gt`Clear find staff`}
                    onClick={() => setQuery("")}
                  >
                    <XIcon className="size-3" />
                  </Button>
                </InputGroupAddon>
              ) : null}
            </InputGroup>
            {search.active ? (
              <p
                className="whitespace-nowrap text-xs text-muted-foreground tabular-nums"
                aria-live="polite"
              >
                {gt`${{ matches: String(search.matchCount) }} of ${{ total: String(search.totalCount) }}`}
              </p>
            ) : null}
          </div>
          {sections.map((section) => (
            <section
              key={section.environmentId}
              aria-label={model.showEnvironmentHeaders ? section.label : undefined}
            >
              {model.showEnvironmentHeaders ? (
                <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  {section.label}
                </h2>
              ) : null}
              <div className={cn("flex flex-col gap-8", model.showEnvironmentHeaders && "mt-4")}>
                {section.floors.map((floor) => (
                  <div
                    key={scopedProjectKey(scopeProjectRef(floor.environmentId, floor.projectId))}
                  >
                    <h3 className="text-sm font-medium">{floor.title}</h3>
                    <div className="mt-3 flex flex-wrap gap-3">
                      {floor.desks.map((desk) => {
                        const deskKey = officeDeskKey(desk);
                        const statusWord = resolve(STATUS_LABELS[desk.status]);
                        const provider = providerEntries.get(officeProviderKey(desk)) ?? {
                          displayName: String(desk.providerInstanceId),
                          petKind: "generic" as const,
                        };
                        const baseAriaLabel = gt`${{ title: desk.title }}, ${{ provider: provider.displayName }}, ${{ status: statusWord }}`;
                        const helperLabel =
                          desk.helpers === null
                            ? null
                            : gt`+${{ count: desk.helpers.count }} ${{ state: resolve(HELPER_STATE_LABELS[desk.helpers.state]) }}`;
                        return (
                          <OfficeDeskCard
                            key={deskKey}
                            desk={desk}
                            petKind={provider.petKind}
                            providerName={provider.displayName}
                            statusWord={statusWord}
                            helperLabel={helperLabel}
                            sparkled={sparkledDeskKeys.has(deskKey)}
                            onSparkleEnd={() => dismissSparkle(deskKey)}
                            dimmed={search.active && !desk.matchesQuery}
                            highlighted={search.active && desk.matchesQuery}
                            ariaLabel={
                              helperLabel === null
                                ? baseAriaLabel
                                : gt`${{ base: baseAriaLabel }}, ${{ helpers: helperLabel }}`
                            }
                          />
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </>
  );
}

function OfficeHeader({
  counts,
  needsYouOnly,
  onNeedsYouOnlyChange,
}: {
  readonly counts: OfficeCounts;
  readonly needsYouOnly: boolean;
  readonly onNeedsYouOnlyChange: (pressed: boolean) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  return (
    <div className="border-b">
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-5 gap-y-2 px-6 py-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
          {HEADER_STATUS_ORDER.map((status) => (
            <span key={status}>
              <span className="font-medium text-foreground tabular-nums">{counts[status]}</span>{" "}
              {resolve(STATUS_LABELS[status])}
            </span>
          ))}
        </div>
        <div className="ms-auto">
          <Toggle
            variant="pill"
            size="sm"
            pressed={needsYouOnly}
            onPressedChange={onNeedsYouOnlyChange}
          >
            {gt`${plural(
              { count: counts.needsYou },
              {
                one: part`${{ count: counts.needsYou }} needs you`,
                other: part`${{ count: counts.needsYou }} need you`,
              },
            )}`}
          </Toggle>
        </div>
      </div>
    </div>
  );
}

const NO_SPARKLES: ReadonlySet<string> = new Set();

/**
 * Desk keys that just became Shipped. That transition is an event observed
 * between renders, so it is compared against the last snapshot the page saw
 * rather than derived from the current status; reduced motion keeps it empty.
 */
function useShippedSparkles(model: OfficeModel, reducedMotion: boolean) {
  const [sparkled, setSparkled] = useState<ReadonlySet<string>>(NO_SPARKLES);
  const previousStatuses = useRef<ReadonlyMap<string, OfficeStatus> | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a Shipped transition happens between renders, and the sparkle must not restart when a desk merely re-renders still Shipped
  useEffect(() => {
    const current = officeDeskStatuses(model);
    const previous = previousStatuses.current;
    previousStatuses.current = current;
    const transitions = resolveOfficeShippedTransitions({ previous, current, reducedMotion });
    if (transitions.size > 0) setSparkled(transitions);
  }, [model, reducedMotion]);

  const dismissSparkle = (deskKey: string) => {
    setSparkled((current) => {
      if (!current.has(deskKey)) return current;
      const next = new Set(current);
      next.delete(deskKey);
      return next;
    });
  };

  return { sparkled, dismissSparkle };
}

/** Decorative one-shot completion sparkle; unmounts itself on animationend. */
function DeskSparkle({ onEnd }: { readonly onEnd: () => void }) {
  return (
    <span
      aria-hidden="true"
      onAnimationEnd={onEnd}
      className="pointer-events-none absolute inset-0 overflow-hidden rounded-lg opacity-0 motion-safe:animate-office-sparkle"
    >
      <span className="absolute top-1.5 left-2 size-1.5 bg-warning" />
      <span className="absolute top-4 right-3 size-1 bg-warning" />
      <span className="absolute right-6 bottom-2.5 size-1.5 bg-warning" />
      <span className="absolute bottom-4 left-5 size-1 bg-warning" />
    </span>
  );
}

function OfficeDeskCard({
  desk,
  petKind,
  providerName,
  statusWord,
  helperLabel,
  ariaLabel,
  sparkled,
  onSparkleEnd,
  dimmed,
  highlighted,
}: {
  readonly desk: OfficeDesk;
  readonly petKind: OfficePetKind;
  readonly providerName: string;
  readonly statusWord: string;
  readonly helperLabel: string | null;
  readonly ariaLabel: string;
  readonly sparkled: boolean;
  readonly onSparkleEnd: () => void;
  readonly dimmed: boolean;
  readonly highlighted: boolean;
}) {
  const helperState = desk.helpers?.state ?? null;
  // Dimming the content, never the card, so the focus ring composites at full strength.
  const contentTone = dimmed ? "opacity-40" : null;
  return (
    <Link
      to="/$environmentId/$threadId"
      params={buildThreadRouteParams(scopeThreadRef(desk.environmentId, desk.threadId))}
      aria-label={ariaLabel}
      className={cn(
        "relative flex w-60 shrink-0 flex-col gap-2 rounded-lg border bg-card p-3 text-card-foreground shadow-sm/5 outline-none",
        "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        "hover:bg-accent/40",
        highlighted && "border-ring/60 bg-accent/30 ring-1 ring-ring/50",
      )}
    >
      {sparkled ? <DeskSparkle onEnd={onSparkleEnd} /> : null}
      <div className={cn("flex min-w-0 items-start gap-3", contentTone)}>
        <ProviderPet kind={petKind} />
        <div className="flex min-w-0 flex-col gap-0.5">
          {/* The nameplate truncates, so hover reveals the full thread title. */}
          <SharedTooltipTrigger
            render={<span className="truncate text-sm font-medium" />}
            label={desk.title}
          >
            {desk.title}
          </SharedTooltipTrigger>
          <span className="truncate text-xs text-muted-foreground">{providerName}</span>
        </div>
      </div>
      <span className={cn("flex flex-wrap items-center gap-1.5", contentTone)}>
        <Badge variant={BADGE_TONE[desk.status]} size="sm">
          {statusWord}
        </Badge>
        {helperLabel === null || helperState === null ? null : (
          <Badge variant={BADGE_TONE[helperState]} size="sm">
            {helperLabel}
          </Badge>
        )}
      </span>
    </Link>
  );
}
