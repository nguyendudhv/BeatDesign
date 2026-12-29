import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { MAX_PARALLEL_GENERATIONS } from '@/core/beatcanvas/generation-queue';
import { useTranslations } from '@/core/workspace-lib/shims/next-intl';

type GroupGenerationCounts = {
  submitCount: number;
  skippedCount: number;
  /** One translated line for each reason that applies. */
  skipReasons: string[];
};

export type GroupGenerationDialogProps = GroupGenerationCounts & {
  open: boolean;
  /** The group, or for a chain the node that was asked for. */
  groupName: string;
  /** Node names in running order, only for a chain. */
  steps?: string[];
  onConfirm: () => void;
  onCancel: () => void;
};

export function GroupGenerationSummary({
  submitCount,
  skippedCount,
  skipReasons,
}: GroupGenerationCounts) {
  const t = useTranslations('Organization');
  return (
    <div className="space-y-2 text-[13px] leading-6">
      <p className="font-medium text-[var(--beat-text-1)]">
        {t('generateGroupSubmitCount', { count: submitCount })}
      </p>
      {skippedCount > 0 ? (
        <div className="text-[var(--beat-text-2)]">
          <p>{t('generateGroupSkippedCount', { count: skippedCount })}</p>
          <ul className="list-disc pl-5">
            {skipReasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/** Asks before a group is submitted, because every node can cost money. */
export function GroupGenerationDialog({
  open,
  groupName,
  steps,
  onConfirm,
  onCancel,
  ...counts
}: GroupGenerationDialogProps) {
  const t = useTranslations('Organization');
  return (
    <Dialog
      open={open}
      // The second click of a double click lands outside and would close it.
      disablePointerDismissal
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onCancel();
      }}
    >
      <DialogContent
        showCloseButton={false}
        // `nokey` keeps Delete in this dialog from removing Canvas nodes.
        className="nokey border border-[var(--beat-border-strong)] bg-[var(--beat-surface)] p-6 text-[var(--beat-text-1)] ring-0 sm:max-w-[420px]"
      >
        <DialogHeader>
          <DialogTitle className="break-words text-base font-semibold leading-6">
            {t(steps ? 'generateChainTitle' : 'generateGroupTitle', {
              name: groupName,
            })}
          </DialogTitle>
          <DialogDescription className="text-[13px] leading-6 text-[var(--beat-text-2)]">
            {t('generateGroupCost')}{' '}
            {t('generateGroupQueueNote', { limit: MAX_PARALLEL_GENERATIONS })}
          </DialogDescription>
        </DialogHeader>
        <GroupGenerationSummary {...counts} />
        {steps ? (
          <div className="text-[13px] leading-6 text-[var(--beat-text-2)]">
            <p>{t('generateChainOrder')}</p>
            <ol className="list-decimal pl-5">
              {steps.map((name, index) => (
                <li key={`${index}:${name}`} className="break-words">
                  {name}
                </li>
              ))}
            </ol>
          </div>
        ) : null}
        <DialogFooter className="mx-0 mb-0 mt-1 flex-row justify-end gap-2 rounded-none border-0 bg-transparent p-0">
          <Button
            type="button"
            variant="outline"
            className="h-11 border-white/12 bg-transparent px-4 text-[13px] text-[var(--beat-text-2)] hover:bg-white/[0.06] hover:text-white"
            onClick={onCancel}
          >
            {t('cancel')}
          </Button>
          <Button
            type="button"
            className="h-11 bg-[var(--beat-accent)] px-4 text-[13px] font-semibold text-[var(--beat-accent-ink)] hover:bg-[var(--beat-accent-hover)]"
            onClick={(event) => {
              // A double click on the group button can end on this one. It
              // must not confirm a dialog that nobody has read.
              if (event.detail > 1) return;
              onConfirm();
            }}
          >
            {t('generateGroupConfirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
