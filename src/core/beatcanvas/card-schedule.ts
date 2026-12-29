import type { CanvasCard } from '@/core/beatcanvas/canvas-types';

/** Where a node's result belongs in the finished video. Times are in seconds. */
export type CanvasCardSchedule = {
  index?: number | null;
  startTime?: number | null;
  endTime?: number | null;
};

export const MAX_SCHEDULE_INDEX = 100_000;
export const MAX_SCHEDULE_SECONDS = 86_400;

export type CanvasScheduleProblem =
  | 'index'
  | 'startTime'
  | 'endTime'
  | 'endWithoutStart';

const isIndex = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isInteger(value) &&
  value >= 0 &&
  value <= MAX_SCHEDULE_INDEX;

const isTime = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= MAX_SCHEDULE_SECONDS;

const isSet = (value: unknown) => value !== null && value !== undefined;

export function findScheduleProblem({
  index,
  startTime,
  endTime,
}: CanvasCardSchedule): CanvasScheduleProblem | null {
  if (isSet(index) && !isIndex(index)) return 'index';
  if (isSet(startTime) && !isTime(startTime)) return 'startTime';
  if (!isSet(endTime)) return null;
  if (!isSet(startTime)) return 'endWithoutStart';
  return isTime(endTime) && endTime > (startTime as number) ? null : 'endTime';
}

/** Keeps only the valid fields, so cards without a schedule gain no keys. */
export function pickCardSchedule(value: {
  index?: unknown;
  startTime?: unknown;
  endTime?: unknown;
}): { index?: number; startTime?: number; endTime?: number } {
  const startTime = isTime(value.startTime) ? value.startTime : undefined;
  const endTime =
    startTime !== undefined &&
    isTime(value.endTime) &&
    value.endTime > startTime
      ? value.endTime
      : undefined;
  return {
    ...(isIndex(value.index) ? { index: value.index } : {}),
    ...(startTime !== undefined ? { startTime } : {}),
    ...(endTime !== undefined ? { endTime } : {}),
  };
}

/** An output card follows the node it came from, which the user edits. */
export function resolveScheduleNode(
  card: CanvasCard,
  cards: Record<string, CanvasCard>
) {
  const node =
    card.kind === 'output' && card.sourceConfigCardId
      ? cards[card.sourceConfigCardId]
      : null;
  return node ?? card;
}

/** Seconds, or `m:ss`, or `h:mm:ss`. Empty text is `null`; bad text is `undefined`. */
export function parseScheduleTime(text: string): number | null | undefined {
  const value = text.trim();
  if (!value) return null;
  const parts = value.split(':');
  if (parts.length > 3) return undefined;
  const last = parts.length - 1;
  let seconds = 0;
  for (const [position, part] of parts.entries()) {
    // Only the seconds may have a fraction, and only the first part may pass 59.
    const pattern = position === last ? /^\d+(\.\d+)?$/ : /^\d+$/;
    if (!pattern.test(part) || (position > 0 && Number(part) >= 60)) {
      return undefined;
    }
    seconds = seconds * 60 + Number(part);
  }
  return isTime(seconds) ? Math.round(seconds * 1000) / 1000 : undefined;
}

export function formatScheduleTime(seconds: number) {
  const total = Math.round(seconds * 1000);
  const hours = Math.floor(total / 3_600_000);
  const minutes = Math.floor((total % 3_600_000) / 60_000);
  const rest = (total % 60_000) / 1000;
  const secondsText = `${rest < 10 ? '0' : ''}${rest}`;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${secondsText}`
    : `${minutes}:${secondsText}`;
}

/** `#1 · 0:00–0:10`, or an empty string when nothing is declared. */
export function formatCardSchedule(card: CanvasCardSchedule) {
  const { index, startTime, endTime } = pickCardSchedule(card);
  const time =
    startTime === undefined
      ? null
      : endTime === undefined
        ? formatScheduleTime(startTime)
        : `${formatScheduleTime(startTime)}–${formatScheduleTime(endTime)}`;
  return [index === undefined ? null : `#${index}`, time]
    .filter(Boolean)
    .join(' · ');
}
