import { Clock3 } from 'lucide-react';

import { cn } from '@/lib/utils';

import {
  CARD_SCHEDULE_EVENT,
  type CardScheduleRequest,
} from '../card-schedule-action';

/**
 * A node's place in the finished video, above its top right corner. A node
 * without one offers to set it while the pointer is over it.
 */
export function CardScheduleChip({
  nodeId,
  schedule,
  selected,
  emptyLabel,
  editLabel,
}: {
  nodeId: string;
  /** Formatted schedule; empty when none is declared. */
  schedule: string;
  selected?: boolean;
  emptyLabel: string;
  editLabel: string;
}) {
  return (
    <div className="absolute bottom-full right-0 z-[6] pb-1.5">
      <button
        type="button"
        aria-label={`${editLabel}: ${schedule || emptyLabel}`}
        className={cn(
          'nodrag nopan flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border border-white/12 bg-[rgba(8,9,10,0.78)] px-2 py-0.5 text-[11px] font-semibold tabular-nums leading-4 hover:border-[var(--beat-graph)] focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-[var(--beat-graph)]',
          schedule
            ? 'text-[var(--beat-text-1)]'
            : 'text-[var(--beat-text-3)] [.react-flow\\_\\_node:hover_&]:opacity-100',
          !schedule && !selected && 'opacity-0'
        )}
        // The click must not select the node or open its preview.
        onPointerDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          window.dispatchEvent(
            new CustomEvent<CardScheduleRequest>(CARD_SCHEDULE_EVENT, {
              detail: { nodeId },
            })
          );
        }}
      >
        <Clock3 aria-hidden="true" size={11} strokeWidth={2.2} />
        {schedule || emptyLabel}
      </button>
    </div>
  );
}
