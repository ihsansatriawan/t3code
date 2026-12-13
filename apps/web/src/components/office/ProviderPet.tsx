import type { OfficePetKind } from "@t3tools/client-runtime/state/office";

import { cn } from "~/lib/utils";

const LIGHT = "var(--background)";
const DIM = "var(--muted-foreground)";
const PRIMARY = "var(--primary)";
const INFO = "var(--info)";
const WARNING = "var(--warning)";
const SUCCESS = "var(--success)";

interface PetRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fill: string;
  readonly rx?: number;
}

/**
 * Decorative Provider pets, drawn as plain rects. A pet never carries status:
 * the desk's chip text is always the source of truth.
 */
const PETS: Record<OfficePetKind, ReadonlyArray<PetRect>> = {
  claude: [
    { x: 1, y: 7, width: 4, height: 4, fill: WARNING, rx: 1 },
    { x: 19, y: 7, width: 4, height: 4, fill: WARNING, rx: 1 },
    { x: 4, y: 9, width: 16, height: 9, fill: WARNING, rx: 3 },
    { x: 7, y: 6, width: 3, height: 3, fill: LIGHT },
    { x: 14, y: 6, width: 3, height: 3, fill: LIGHT },
    { x: 8, y: 7, width: 1, height: 1, fill: DIM },
    { x: 15, y: 7, width: 1, height: 1, fill: DIM },
    { x: 6, y: 18, width: 2, height: 3, fill: WARNING },
    { x: 11, y: 18, width: 2, height: 4, fill: WARNING },
    { x: 16, y: 18, width: 2, height: 3, fill: WARNING },
    { x: 9, y: 12, width: 6, height: 1, fill: DIM },
  ],
  codex: [
    { x: 10, y: 1, width: 4, height: 2, fill: INFO, rx: 1 },
    { x: 11, y: 3, width: 2, height: 2, fill: DIM },
    { x: 3, y: 7, width: 2, height: 4, fill: DIM, rx: 1 },
    { x: 19, y: 7, width: 2, height: 4, fill: DIM, rx: 1 },
    { x: 5, y: 5, width: 14, height: 11, fill: INFO, rx: 2 },
    { x: 7, y: 7, width: 10, height: 5, fill: LIGHT, rx: 1 },
    { x: 9, y: 8, width: 2, height: 2, fill: DIM },
    { x: 13, y: 8, width: 2, height: 2, fill: DIM },
    { x: 9, y: 13, width: 6, height: 1, fill: DIM },
    { x: 8, y: 16, width: 8, height: 3, fill: DIM, rx: 1 },
  ],
  opencode: [
    { x: 5, y: 4, width: 14, height: 15, fill: PRIMARY, rx: 4 },
    { x: 8, y: 8, width: 8, height: 10, fill: LIGHT, rx: 3 },
    { x: 8, y: 6, width: 4, height: 2, fill: LIGHT, rx: 1 },
    { x: 13, y: 6, width: 4, height: 2, fill: LIGHT, rx: 1 },
    { x: 10, y: 9, width: 5, height: 2, fill: WARNING, rx: 1 },
    { x: 7, y: 19, width: 4, height: 2, fill: WARNING, rx: 1 },
    { x: 13, y: 19, width: 4, height: 2, fill: WARNING, rx: 1 },
  ],
  antigravity: [
    { x: 8, y: 18, width: 8, height: 4, fill: DIM, rx: 1 },
    { x: 4, y: 3, width: 16, height: 15, fill: DIM, rx: 5 },
    { x: 6, y: 5, width: 12, height: 9, fill: INFO, rx: 3 },
    { x: 8, y: 7, width: 5, height: 2, fill: LIGHT, rx: 1 },
    { x: 16, y: 10, width: 3, height: 2, fill: WARNING },
    { x: 9, y: 13, width: 5, height: 1, fill: LIGHT },
    { x: 10, y: 16, width: 4, height: 1, fill: DIM },
  ],
  hermes: [
    { x: 9, y: 4, width: 6, height: 5, fill: SUCCESS, rx: 2 },
    { x: 8, y: 2, width: 8, height: 2, fill: DIM, rx: 1 },
    { x: 4, y: 7, width: 5, height: 3, fill: DIM, rx: 1 },
    { x: 15, y: 7, width: 5, height: 3, fill: DIM, rx: 1 },
    { x: 9, y: 10, width: 6, height: 6, fill: SUCCESS, rx: 2 },
    { x: 9, y: 16, width: 2, height: 4, fill: DIM },
    { x: 13, y: 16, width: 2, height: 4, fill: DIM },
    { x: 15, y: 12, width: 6, height: 2, fill: DIM, rx: 1 },
    { x: 20, y: 10, width: 3, height: 6, fill: WARNING, rx: 1 },
    { x: 9, y: 9, width: 1, height: 1, fill: LIGHT },
    { x: 14, y: 9, width: 1, height: 1, fill: LIGHT },
  ],
  pi: [
    { x: 6, y: 17, width: 2, height: 4, fill: DIM, rx: 1 },
    { x: 12, y: 17, width: 2, height: 4, fill: DIM, rx: 1 },
    { x: 16, y: 17, width: 2, height: 4, fill: DIM, rx: 1 },
    { x: 3, y: 8, width: 18, height: 10, fill: DIM, rx: 5 },
    { x: 13, y: 9, width: 6, height: 7, fill: PRIMARY, rx: 2 },
    { x: 12, y: 8, width: 3, height: 2, fill: PRIMARY, rx: 1 },
    { x: 18, y: 8, width: 3, height: 2, fill: PRIMARY, rx: 1 },
    { x: 15, y: 11, width: 1, height: 1, fill: LIGHT },
    { x: 17, y: 11, width: 1, height: 1, fill: LIGHT },
  ],
  generic: [
    { x: 5, y: 11, width: 14, height: 8, fill: PRIMARY, rx: 4 },
    { x: 6, y: 7, width: 5, height: 5, fill: PRIMARY, rx: 2 },
    { x: 14, y: 7, width: 5, height: 5, fill: PRIMARY, rx: 2 },
    { x: 6, y: 13, width: 3, height: 3, fill: LIGHT, rx: 1 },
    { x: 14, y: 13, width: 3, height: 3, fill: LIGHT, rx: 1 },
    { x: 8, y: 19, width: 3, height: 2, fill: DIM },
    { x: 14, y: 19, width: 3, height: 2, fill: DIM },
  ],
};

export function ProviderPet({
  kind,
  className,
}: {
  readonly kind: OfficePetKind;
  readonly className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      className={cn("pointer-events-none size-10 shrink-0", className)}
    >
      {PETS[kind].map((rect) => (
        <rect
          key={`${rect.x}:${rect.y}:${rect.width}:${rect.height}`}
          x={rect.x}
          y={rect.y}
          width={rect.width}
          height={rect.height}
          rx={rect.rx}
          fill={rect.fill}
        />
      ))}
    </svg>
  );
}
