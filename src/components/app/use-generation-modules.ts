import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import { getWorkspaceModelsByType } from '@/core/effects/workspace-models';
import {
  ALL_GENERATION_MODULES,
  getUsableGenerationModules,
  parseGenerationModules,
} from '@/core/generation-providers/generation-modules';
import { apiGet } from '@/lib/api-client';

export const GENERATION_MODULES_QUERY_KEY = ['generation-modules'] as const;

/** Models the workspace can offer, by kind. */
export const getModuleModels = () => ({
  image: getWorkspaceModelsByType('ai-image').filter(
    (model) => model.available !== false
  ),
  video: getWorkspaceModelsByType('ai-video').filter(
    (model) => model.available !== false
  ),
});

/** The switches as saved. All on until they arrive; the server refuses either way. */
export function useGenerationModuleSettings() {
  const { data } = useQuery({
    queryKey: GENERATION_MODULES_QUERY_KEY,
    queryFn: async () =>
      parseGenerationModules(await apiGet('/api/config/modules')),
  });
  return data ?? ALL_GENERATION_MODULES;
}

/** What can be generated now: a kind with every model off is off too. */
export function useGenerationModules() {
  const settings = useGenerationModuleSettings();
  return useMemo(
    () => getUsableGenerationModules(settings, getModuleModels()),
    [settings]
  );
}
