import type { EditorOperation } from '@/core/commands/editor-commands';
import type {
  TimelineClip,
  TimelineDocument,
} from '@/core/editor/timeline-document';

export type TimelineEntry = {
  assetId: string;
  name: string;
  sourceType: 'image' | 'video' | 'audio';
  sourceDuration: number;
  /** The Canvas node the clip is made from, with what it declares. */
  cardId?: string;
  index?: number | null;
  startTime?: number | null;
  endTime?: number | null;
};

type Span = { start: number; end: number };

type Slot = {
  entry: TimelineEntry;
  clipId: string;
  kind: 'video' | 'audio';
  span: Span;
  /** The clip this node put on the Timeline before, if it is still there. */
  previous: TimelineClip | null;
};

const EPSILON = 0.001;

const overlaps = (left: Span, right: Span) =>
  left.start < right.end - EPSILON && right.start < left.end - EPSILON;

const spanOf = (clip: TimelineClip): Span => ({
  start: clip.startTime,
  end: clip.startTime + clip.duration,
});

const byIndex = (left: TimelineEntry, right: TimelineEntry) =>
  (left.index ?? Number.MAX_SAFE_INTEGER) -
  (right.index ?? Number.MAX_SAFE_INTEGER);

/**
 * Entries with a start time go to that second, so clips that are not made yet
 * leave their place empty. The others follow each other after the last clip.
 *
 * A clip already at its second with the same media is left alone, to keep the
 * trims and volume set in the Editor.
 */
export function planTimelineOperations({
  document,
  entries,
  batchId,
}: {
  document: TimelineDocument | null;
  entries: TimelineEntry[];
  batchId: string;
}) {
  const clipsOn = (kind: 'video' | 'audio') =>
    document?.tracks
      .filter((track) => track.kind === kind)
      .flatMap((track) => track.clips) ?? [];

  const slots: Slot[] = [];
  let alreadyPlaced = 0;
  const scheduled = entries
    .filter((entry) => entry.cardId && typeof entry.startTime === 'number')
    .sort(
      (left, right) =>
        (left.startTime as number) - (right.startTime as number) ||
        byIndex(left, right)
    );
  for (const entry of scheduled) {
    const start = entry.startTime as number;
    const kind = entry.sourceType === 'audio' ? 'audio' : 'video';
    const wanted =
      typeof entry.endTime === 'number' ? entry.endTime - start : null;
    // A still can be held for any length; footage only as long as it lasts.
    const duration =
      wanted === null
        ? entry.sourceDuration
        : entry.sourceType === 'image'
          ? wanted
          : Math.min(wanted, entry.sourceDuration);
    const clipId = `clip:slot:${entry.cardId}`;
    const clips = clipsOn(kind);
    const isThere = clips.some(
      (clip) =>
        clip.assetId === entry.assetId &&
        Math.abs(clip.startTime - start) < EPSILON
    );
    if (isThere) {
      alreadyPlaced += 1;
      continue;
    }
    slots.push({
      entry,
      clipId,
      kind,
      span: { start, end: start + duration },
      previous: clips.find((clip) => clip.id === clipId) ?? null,
    });
  }

  // A node that cannot be placed keeps its old clip, which then takes up room
  // itself, so start again until the rest fit.
  const rejected = new Set<Slot>();
  let accepted: Slot[] = [];
  for (let settled = false; !settled; ) {
    settled = true;
    accepted = [];
    const moving = new Set(
      slots.filter((slot) => !rejected.has(slot)).map((slot) => slot.clipId)
    );
    for (const slot of slots) {
      if (rejected.has(slot)) continue;
      const taken =
        clipsOn(slot.kind).some(
          (clip) => !moving.has(clip.id) && overlaps(spanOf(clip), slot.span)
        ) ||
        accepted.some(
          (other) =>
            other.kind === slot.kind && overlaps(other.span, slot.span)
        );
      if (taken) {
        rejected.add(slot);
        settled = false;
        break;
      }
      accepted.push(slot);
    }
  }

  // Every old clip leaves first, so two nodes can swap places.
  const operations: EditorOperation[] = accepted.flatMap((slot) =>
    slot.previous ? [{ type: 'remove_clip', clipId: slot.clipId }] : []
  );
  for (const { entry, clipId, span } of accepted) {
    operations.push({
      type: 'add_clip',
      clipId,
      assetId: entry.assetId,
      sourceUrl: '',
      name: entry.name,
      sourceType: entry.sourceType,
      sourceDuration: entry.sourceDuration,
      startTime: span.start,
      ...(entry.sourceType === 'audio' ? { audioRole: 'music' as const } : {}),
    });
    const duration = span.end - span.start;
    if (Math.abs(duration - entry.sourceDuration) < EPSILON) continue;
    operations.push(
      entry.sourceType === 'image'
        ? { type: 'set_clip_duration', clipId, duration }
        : { type: 'trim_clip', clipId, inPoint: 0, outPoint: duration }
    );
  }

  const loose = entries
    .filter((entry) => !scheduled.includes(entry))
    .sort(byIndex);
  for (const [position, entry] of loose.entries()) {
    operations.push({
      type: 'add_clip',
      clipId: `clip:${batchId}:${entry.assetId}:${position}`,
      assetId: entry.assetId,
      sourceUrl: '',
      name: entry.name,
      sourceType: entry.sourceType,
      sourceDuration: entry.sourceDuration,
      ...(entry.sourceType === 'audio'
        ? { startTime: 0, audioRole: 'music' as const }
        : {}),
    });
  }

  return {
    operations,
    alreadyPlaced,
    /** Names of the entries whose seconds another clip occupies. */
    occupied: [...rejected].map((slot) => slot.entry.name),
  };
}
