import {
  generateEffect,
  type getEffectStatus,
  precheckEffect,
  resolveWmTaskId,
} from '@/core/effects/client-api';
import { resolveWorkspaceAspectRatioFromDimensions } from '@/core/beatcanvas/composer';
import { getWorkspaceEffectRegistryEntry } from '@/core/effects/effect-registry';
import { resolveOutputMedia } from '@/core/effects/output-media';
import { getGenerationPromptMaxChars } from '@/core/effects/validation';
import { waitForGenerationResult } from '@/core/effects/wait-for-generation';
import { uploadLocalProjectAsset } from '@/core/workspace-lib/app/local-project-asset-client';
import { GENERATION_REQUEST_VERSION } from '@/core/commands/generation-contract';

/** The one offered model that takes a clip as a reference next to a prompt. */
export const EDITOR_REDO_MODEL_ID = 'muse-video';
export const EDITOR_REDO_MIN_SECONDS = 4;
export const EDITOR_REDO_MAX_SECONDS = 10;

const redoModel = getWorkspaceEffectRegistryEntry(EDITOR_REDO_MODEL_ID);
export const EDITOR_REDO_MODEL_NAME = redoModel?.name ?? EDITOR_REDO_MODEL_ID;

const CLIP_DIRECTIVE = 'Edit @Video1.\n\n';
export const EDITOR_REDO_PROMPT_MAX_CHARS =
  getGenerationPromptMaxChars({ modelId: EDITOR_REDO_MODEL_ID }) -
  CLIP_DIRECTIVE.length;

export const isRedoDurationSupported = (durationSec: number) =>
  durationSec >= EDITOR_REDO_MIN_SECONDS &&
  durationSec <= EDITOR_REDO_MAX_SECONDS;

/** The model only looks at the clip when the prompt names it. */
const withClipDirective = (prompt: string) =>
  /@Video1\b/i.test(prompt) ? prompt : `${CLIP_DIRECTIVE}${prompt}`;

const readAssetId = (output: unknown) => {
  if (!output || typeof output !== 'object') return null;
  const value = (output as Record<string, unknown>).assetIds;
  return Array.isArray(value) && typeof value[0] === 'string' ? value[0] : null;
};

/** Resolves to null when the caller stops waiting; the paid job keeps running. */
export async function redoTimelineSelection({
  projectId,
  file,
  prompt,
  durationSec,
  width,
  height,
  onStatus,
  precheckEffectImpl = precheckEffect,
  uploadFileImpl = uploadLocalProjectAsset,
  generateEffectImpl = generateEffect,
  getEffectStatusImpl,
  sleepImpl,
  shouldStop,
}: {
  projectId: string;
  file: File;
  prompt: string;
  durationSec: number;
  width?: number | null;
  height?: number | null;
  onStatus?: (status: string) => void;
  precheckEffectImpl?: typeof precheckEffect;
  uploadFileImpl?: typeof uploadLocalProjectAsset;
  generateEffectImpl?: typeof generateEffect;
  getEffectStatusImpl?: typeof getEffectStatus;
  sleepImpl?: (ms: number) => Promise<void>;
  shouldStop?: () => boolean;
}) {
  const trimmedPrompt = prompt.trim();
  if (!trimmedPrompt) throw new Error('Describe how the selected clip should change.');
  if (!isRedoDurationSupported(durationSec)) {
    throw new Error(
      `AI redo needs a selection between ${EDITOR_REDO_MIN_SECONDS} and ${EDITOR_REDO_MAX_SECONDS} seconds.`
    );
  }

  onStatus?.('validating');
  const uploaded = await uploadFileImpl({ projectId, file, assetClass: 'derived' });
  const generation = {
    version: GENERATION_REQUEST_VERSION,
    projectId,
    mode: 'video',
    modelId: EDITOR_REDO_MODEL_ID,
    prompt: withClipDirective(trimmedPrompt),
    references: [{ assetId: uploaded.id, role: 'source' }],
    parameters: {
      aspect_ratio: resolveWorkspaceAspectRatioFromDimensions({
        width: width ?? 0,
        height: height ?? 0,
        fallback: redoModel?.defaultAspectRatio ?? '16:9',
        candidates: redoModel?.supportedAspectRatios,
      }),
      wmDuration: `${Math.round(durationSec)}s`,
      wmOutputQuality: redoModel?.defaultOutputQuality ?? '720p',
    },
  };
  const precheck = await precheckEffectImpl({ generation });
  if (!precheck.ok || !precheck.data.uploadIntentToken) {
    throw new Error(precheck.data.error || 'Generation request validation failed.');
  }
  onStatus?.('submitting');
  const created = await generateEffectImpl({
    generation,
    generationIntentToken: precheck.data.uploadIntentToken,
  });
  if (!created.ok || created.data.status === 'failed') {
    throw new Error(created.data.error || 'Genway generation failed.');
  }

  const generationId = resolveWmTaskId(created.data);
  let output = created.data.output;
  if (created.data.status !== 'succeeded') {
    if (!generationId) throw new Error('Genway task id is missing.');
    onStatus?.('processing');
    const result = await waitForGenerationResult({
      wmTaskId: generationId,
      shouldStop,
      getEffectStatusImpl,
      sleepImpl,
    });
    if (result.outcome === 'stopped') return null;
    if (result.outcome !== 'succeeded') {
      throw new Error(result.error || 'Genway generation failed.');
    }
    output = result.output ?? output;
  }

  const resultUrl = resolveOutputMedia(output).resultUrl;
  if (!resultUrl) throw new Error('Genway completed without a video result.');
  onStatus?.('succeeded');
  return {
    resultUrl,
    assetId: readAssetId(output),
    generationId,
    output,
  };
}
