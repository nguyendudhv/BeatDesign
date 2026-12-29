import { useBlocker } from '@tanstack/react-router';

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

/**
 * Asks before the Canvas is left while nodes still wait to be sent: the queue
 * lives here, so they would never be. Sent jobs go on either way.
 */
export function GenerationQueueLeaveGuard({
  waitingCount,
}: {
  waitingCount: number;
}) {
  const t = useTranslations('Organization');
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) =>
      waitingCount > 0 && current.pathname !== next.pathname,
    // The browser shows its own wording for a reload or a closed tab.
    enableBeforeUnload: () => waitingCount > 0,
    withResolver: true,
  });
  if (blocker.status !== 'blocked') return null;

  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open) blocker.reset();
      }}
    >
      <DialogContent
        showCloseButton={false}
        // `nokey` keeps Delete in this dialog from removing Canvas nodes.
        className="nokey border border-[var(--beat-border-strong)] bg-[var(--beat-surface)] p-6 text-[var(--beat-text-1)] ring-0 sm:max-w-[420px]"
      >
        <DialogHeader>
          <DialogTitle className="text-base font-semibold leading-6">
            {t('generationQueueLeaveTitle')}
          </DialogTitle>
          <DialogDescription className="text-[13px] leading-6 text-[var(--beat-text-2)]">
            {t('generationQueueLeaveBody', { count: waitingCount })}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="mx-0 mb-0 mt-1 flex-row justify-end gap-2 rounded-none border-0 bg-transparent p-0">
          <Button
            type="button"
            variant="outline"
            className="h-11 border-white/12 bg-transparent px-4 text-[13px] text-[var(--beat-text-2)] hover:bg-white/[0.06] hover:text-white"
            onClick={() => blocker.proceed()}
          >
            {t('generationQueueLeave')}
          </Button>
          <Button
            type="button"
            className="h-11 bg-[var(--beat-accent)] px-4 text-[13px] font-semibold text-[var(--beat-accent-ink)] hover:bg-[var(--beat-accent-hover)]"
            onClick={() => blocker.reset()}
          >
            {t('generationQueueStay')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
