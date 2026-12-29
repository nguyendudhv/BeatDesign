import { useEffect, useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  findScheduleProblem,
  formatScheduleTime,
  parseScheduleTime,
  type CanvasCardSchedule,
  type CanvasScheduleProblem,
} from '@/core/beatcanvas/card-schedule';
import type { CanvasCard } from '@/core/beatcanvas/canvas-types';
import { useTranslations } from '@/core/workspace-lib/shims/next-intl';

import {
  CARD_SCHEDULE_EVENT,
  type CardScheduleRequest,
} from './card-schedule-action';

/** Seconds the node's result lasts, to suggest an end for a new start. */
const nodeSeconds = (card: CanvasCard) => {
  if (typeof card.durationSec === 'number' && card.durationSec > 0) {
    return card.durationSec;
  }
  if (card.kind !== 'generation' || card.type !== 'video') return null;
  const seconds = Number.parseFloat(card.duration);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
};

const suggestEnd = (card: CanvasCard, startText: string) => {
  const start = parseScheduleTime(startText);
  const seconds = nodeSeconds(card);
  return typeof start === 'number' && seconds !== null ? start + seconds : null;
};

export function CardScheduleDialog({
  getCard,
  onSave,
}: {
  getCard: (nodeId: string) => CanvasCard | undefined;
  onSave: (nodeId: string, schedule: Required<CanvasCardSchedule>) => void;
}) {
  const t = useTranslations('AppShell.studio.schedule');
  const [card, setCard] = useState<CanvasCard | null>(null);
  const [open, setOpen] = useState(false);
  const [fields, setFields] = useState({ index: '', start: '', end: '' });
  const [problem, setProblem] = useState<CanvasScheduleProblem | null>(null);

  useEffect(() => {
    const handleRequest = (event: Event) => {
      const next = getCard(
        (event as CustomEvent<CardScheduleRequest>).detail.nodeId
      );
      if (!next) return;
      const time = (value: number | null | undefined) =>
        typeof value === 'number' ? formatScheduleTime(value) : '';
      setCard(next);
      setFields({
        index: typeof next.index === 'number' ? String(next.index) : '',
        start: time(next.startTime),
        end: time(next.endTime),
      });
      setProblem(null);
      setOpen(true);
    };
    window.addEventListener(CARD_SCHEDULE_EVENT, handleRequest);
    return () => window.removeEventListener(CARD_SCHEDULE_EVENT, handleRequest);
  }, [getCard]);

  if (!card) return null;
  const suggestedEnd = suggestEnd(card, fields.start);

  const save = (schedule: Required<CanvasCardSchedule>) => {
    setOpen(false);
    onSave(card.id, schedule);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const indexText = fields.index.trim();
    const index = indexText ? Number(indexText) : null;
    const startTime = parseScheduleTime(fields.start);
    const typedEnd = parseScheduleTime(fields.end);
    if (startTime === undefined) return setProblem('startTime');
    if (typedEnd === undefined) return setProblem('endTime');
    const schedule = {
      index,
      startTime,
      endTime: typedEnd ?? suggestedEnd,
    };
    const found = findScheduleProblem(schedule);
    if (found) return setProblem(found);
    save(schedule);
  };

  const field = (
    name: keyof typeof fields,
    label: string,
    placeholder: string,
    invalid: boolean
  ) => (
    <label className="flex flex-col gap-1.5 text-[12px] font-semibold text-[var(--beat-text-2)]">
      {label}
      <Input
        name={name}
        value={fields[name]}
        placeholder={placeholder}
        inputMode={name === 'index' ? 'numeric' : 'text'}
        autoComplete="off"
        aria-invalid={invalid || undefined}
        className="h-10 text-[13px] tabular-nums md:text-[13px]"
        onChange={(event) => {
          setProblem(null);
          setFields((current) => ({ ...current, [name]: event.target.value }));
        }}
      />
    </label>
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) setOpen(false);
      }}
    >
      <DialogContent
        showCloseButton={false}
        // `nokey` keeps Delete in this dialog from removing Canvas nodes.
        className="nokey border border-[var(--beat-border-strong)] bg-[var(--beat-surface)] p-6 text-[var(--beat-text-1)] ring-0 sm:max-w-[420px]"
      >
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold leading-6">
              {t('title', { name: card.name })}
            </DialogTitle>
            <DialogDescription className="text-[13px] leading-6 text-[var(--beat-text-2)]">
              {t('hint')}
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-3 gap-3">
            {field('index', t('index'), '1', problem === 'index')}
            {field(
              'start',
              t('start'),
              '0:00',
              problem === 'startTime' || problem === 'endWithoutStart'
            )}
            {field(
              'end',
              t('end'),
              suggestedEnd === null
                ? '0:10'
                : formatScheduleTime(suggestedEnd),
              problem === 'endTime'
            )}
          </div>
          {problem ? (
            <p
              role="alert"
              className="text-[12px] leading-5 text-[var(--beatcanvas-error)]"
            >
              {t(`problem.${problem}`)}
            </p>
          ) : null}
          <DialogFooter className="mx-0 mb-0 flex-row items-center justify-end gap-2 rounded-none border-0 bg-transparent p-0">
            <Button
              type="button"
              variant="ghost"
              className="mr-auto h-11 px-3 text-[13px] text-[var(--beat-text-3)]"
              onClick={() =>
                save({ index: null, startTime: null, endTime: null })
              }
            >
              {t('clear')}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-11 border-white/12 bg-transparent px-4 text-[13px] text-[var(--beat-text-2)] hover:bg-white/[0.06] hover:text-white"
              onClick={() => setOpen(false)}
            >
              {t('cancel')}
            </Button>
            <Button
              type="submit"
              className="h-11 bg-[var(--beat-accent)] px-4 text-[13px] font-semibold text-[var(--beat-accent-ink)] hover:bg-[var(--beat-accent-hover)]"
            >
              {t('save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
