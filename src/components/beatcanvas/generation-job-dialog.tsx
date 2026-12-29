import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useTranslations } from '@/core/workspace-lib/shims/next-intl';

import {
  GENERATION_JOB_ACTION_EVENT,
  type GenerationJobAction,
} from './generation-job-action';

/**
 * Asks before a node's job is cancelled or run again: one gives up money already
 * charged, the other charges again.
 */
export function GenerationJobDialog({
  onCancelJob,
  onRemoveQueued,
  onRunAgain,
}: {
  onCancelJob: (nodeId: string) => void;
  onRemoveQueued: (nodeId: string) => void;
  onRunAgain: (nodeId: string) => void;
}) {
  const t = useTranslations('AppShell.studio.jobDialog');
  const [request, setRequest] = useState<GenerationJobAction | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const handleRequest = (event: Event) => {
      const detail = (event as CustomEvent<GenerationJobAction>).detail;
      // Nothing was sent or charged yet, so there is nothing to ask about.
      if (detail.action === 'dequeue') {
        onRemoveQueued(detail.nodeId);
        return;
      }
      setRequest(detail);
      setOpen(true);
    };
    window.addEventListener(GENERATION_JOB_ACTION_EVENT, handleRequest);
    return () =>
      window.removeEventListener(GENERATION_JOB_ACTION_EVENT, handleRequest);
  }, [onRemoveQueued]);

  // The request is kept while the dialog closes, so its text does not change.
  if (!request) return null;
  const isCancel = request.action === 'cancel';

  return (
    <Dialog
      open={open}
      disablePointerDismissal
      onOpenChange={(nextOpen) => {
        if (!nextOpen) setOpen(false);
      }}
    >
      <DialogContent
        showCloseButton={false}
        // `nokey` keeps Delete in this dialog from removing Canvas nodes.
        className="nokey border border-[var(--beat-border-strong)] bg-[var(--beat-surface)] p-6 text-[var(--beat-text-1)] ring-0 sm:max-w-[420px]"
      >
        <DialogHeader>
          <DialogTitle className="text-base font-semibold leading-6">
            {t(isCancel ? 'cancelTitle' : 'runAgainTitle')}
          </DialogTitle>
          <DialogDescription className="text-[13px] leading-6 text-[var(--beat-text-2)]">
            {t(isCancel ? 'cancelCost' : 'runAgainCost')}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="mx-0 mb-0 mt-1 flex-row justify-end gap-2 rounded-none border-0 bg-transparent p-0">
          <Button
            type="button"
            variant="outline"
            className="h-11 border-white/12 bg-transparent px-4 text-[13px] text-[var(--beat-text-2)] hover:bg-white/[0.06] hover:text-white"
            onClick={() => setOpen(false)}
          >
            {t(isCancel ? 'keepRunning' : 'dismiss')}
          </Button>
          <Button
            type="button"
            className="h-11 bg-[var(--beat-accent)] px-4 text-[13px] font-semibold text-[var(--beat-accent-ink)] hover:bg-[var(--beat-accent-hover)]"
            onClick={(event) => {
              // A double click on the node button can end on this one.
              if (event.detail > 1) return;
              setOpen(false);
              (isCancel ? onCancelJob : onRunAgain)(request.nodeId);
            }}
          >
            {t(isCancel ? 'confirmCancel' : 'confirmRunAgain')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
