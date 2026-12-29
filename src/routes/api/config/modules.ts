import { createFileRoute } from '@tanstack/react-router';

import { getWorkspaceModelsByType } from '@/core/effects/workspace-models';
import {
  isGenerationModule,
  type GenerationModuleSettings,
} from '@/core/generation-providers/generation-modules';
import {
  readGenerationModules,
  saveGenerationModules,
} from '@/core/generation-providers/generation-modules-store';
import {
  MAX_WORKSPACE_JSON_REQUEST_BYTES,
  readRequestJsonWithLimit,
  RequestBodyTooLargeError,
} from '@/lib/request-body-limit';
import { respData, respErr } from '@/lib/resp';
import { validateTrustedLocalJsonMutation } from '@/lib/trusted-local-request';

const isModelChange = ([id, on]: [string, unknown]) =>
  typeof on === 'boolean' &&
  [
    ...getWorkspaceModelsByType('ai-image'),
    ...getWorkspaceModelsByType('ai-video'),
  ].some((model) => model.id === id);

/** `image` and `video` switch a whole kind; `models` switches single models. */
function parseChange(body: unknown) {
  if (!body || typeof body !== 'object') return null;
  const { models, ...kinds } = body as Record<string, unknown>;
  const kindChanges = Object.entries(kinds);
  const modelChanges = Object.entries(
    models && typeof models === 'object' ? models : {}
  );
  const valid =
    kindChanges.length + modelChanges.length > 0 &&
    kindChanges.every(
      ([name, on]) => isGenerationModule(name) && typeof on === 'boolean'
    ) &&
    modelChanges.every(isModelChange);
  return valid ? { kindChanges, modelChanges } : null;
}

/** Which generation features this workspace allows. */
async function GET() {
  try {
    return respData(await readGenerationModules());
  } catch {
    return respErr('Internal error', 500);
  }
}

async function POST({ request }: { request: Request }) {
  try {
    const trust = validateTrustedLocalJsonMutation(request);
    if (!trust.ok) return respErr(trust.message, trust.status);
    const body = await readRequestJsonWithLimit<unknown>(
      request,
      MAX_WORKSPACE_JSON_REQUEST_BYTES
    ).catch((error) => {
      if (error instanceof RequestBodyTooLargeError) throw error;
      return null;
    });
    const change = parseChange(body);
    if (!change) return respErr('Invalid body', 400);

    const current = await readGenerationModules();
    const disabled = new Set(current.disabledModels);
    for (const [id, on] of change.modelChanges) {
      if (on) disabled.delete(id);
      else disabled.add(id);
    }
    const modules: GenerationModuleSettings = {
      ...current,
      ...Object.fromEntries(change.kindChanges),
      disabledModels: [...disabled].sort(),
    };
    await saveGenerationModules(modules);
    return respData(modules);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return respErr('Request body is too large', 413);
    }
    return respErr('Internal error', 500);
  }
}

export const Route = createFileRoute('/api/config/modules')({
  server: {
    handlers: { GET, POST },
  },
});
