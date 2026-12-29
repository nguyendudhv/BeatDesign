import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import {
  GENERATION_MODULES,
  type GenerationModule,
  type GenerationModuleSettings,
} from '@/core/generation-providers/generation-modules';
import { useTranslations } from '@/core/workspace-lib/shims/next-intl';
import { apiPost } from '@/lib/api-client';
import { cn } from '@/lib/utils';

import {
  GENERATION_MODULES_QUERY_KEY,
  getModuleModels,
  useGenerationModuleSettings,
} from './use-generation-modules';

type ModuleChange = Partial<Record<GenerationModule, boolean>> & {
  models?: Record<string, boolean>;
};

function SwitchRow({
  label,
  checked,
  disabled,
  className,
  onToggle,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  className: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={onToggle}
      className={cn(
        'flex w-full items-center justify-between gap-3 px-3.5 text-left transition hover:bg-white/[0.05] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#ff7a33]/45 disabled:pointer-events-none disabled:opacity-40',
        className
      )}
    >
      <span className="min-w-0 truncate">{label}</span>
      <span
        aria-hidden="true"
        className={cn(
          'relative h-5 w-9 shrink-0 rounded-full transition',
          checked ? 'bg-[#ff7a33]' : 'bg-white/15'
        )}
      >
        <span
          className={cn(
            'absolute top-0.5 size-4 rounded-full bg-white transition-all',
            checked ? 'left-[18px]' : 'left-0.5'
          )}
        />
      </span>
    </button>
  );
}

/** Switches for each kind and each model; every change is saved at once. */
export function GenerationModulesForm() {
  const t = useTranslations('AppShell.header.apiConfig.modules');
  const settings = useGenerationModuleSettings();
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: (change: ModuleChange) =>
      apiPost<GenerationModuleSettings>('/api/config/modules', change),
    onSuccess: (saved) =>
      queryClient.setQueryData(GENERATION_MODULES_QUERY_KEY, saved),
    onError: () => toast.error(t('saveFailed')),
  });
  const models = getModuleModels();
  const labels: Record<GenerationModule, string> = {
    image: t('image'),
    video: t('video'),
  };

  return (
    <div className="space-y-4 px-5 pb-5 pt-4">
      {GENERATION_MODULES.map((module) => (
        <section
          key={module}
          aria-label={labels[module]}
          className="overflow-hidden rounded-[12px] border border-white/[0.09] bg-white/[0.02]"
        >
          <SwitchRow
            label={labels[module]}
            checked={settings[module]}
            disabled={save.isPending}
            className="h-11 bg-white/[0.04] text-[13px] font-semibold text-white"
            onToggle={() => save.mutate({ [module]: !settings[module] })}
          />
          {models[module].map((model) => {
            const enabled = !settings.disabledModels.includes(model.id);
            return (
              <SwitchRow
                key={model.id}
                label={model.name}
                checked={enabled}
                disabled={save.isPending || !settings[module]}
                className="h-10 border-t border-white/[0.06] text-[12px] text-white/75"
                onToggle={() =>
                  save.mutate({ models: { [model.id]: !enabled } })
                }
              />
            );
          })}
        </section>
      ))}
    </div>
  );
}
