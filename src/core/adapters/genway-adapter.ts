import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import {
  findKnownGenwayUploadId,
  GENWAY_INPUT_MAX_BYTES,
  type GenwayMediaKind,
  importGenwayInputUrl,
  resolveGenwayInputType,
} from '@/core/effects/genway-input-upload';
import { isTrustedMediaUrl } from '@/core/effects/provider-media-url';
import { UNCONFIRMED_SUBMIT_MESSAGE } from '@/core/effects/unconfirmed-submit';
import type { GenerationReferenceFile } from '@/core/generation-providers/contracts';
import {
  type GenwayModelSpec,
  type GenwayOutputKey,
  getGenwayModelSpec,
} from '@/core/generation-providers/genway-models';

import {
  BaseAdapter,
  type CreateGenerationOptions,
  type EffectRecord,
  type GenerationResult,
} from './base-adapter';
import {
  asRecord,
  describeGenwayError,
  GenwayApiError,
  GenwayUnreachableError,
  genwayRequest,
  isTransientGenwayError,
  readString,
  requireGenwayApiKey,
  wait,
} from './genway-client';

const SUBMIT_TIMEOUT_MS = 60_000;
const SUBMIT_RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 15_000];
const MOTION_CLIP_SECONDS = { min: 3, max: 30 } as const;

const inputSchema = z.object({
  prompt: z.string(),
  aspect_ratio: z.string().optional(),
  wmDuration: z.string().optional(),
  wmOutputQuality: z.string().optional(),
  quality: z.string().optional(),
  wmSound: z.boolean().optional(),
  characterOrientation: z.enum(['image', 'video']).optional(),
  image_urls: z.array(z.string().url()).optional(),
  video_urls: z.array(z.string().url()).optional(),
  audio_urls: z.array(z.string().url()).optional(),
  sourceVideoDurationSeconds: z.number().positive().optional(),
});

type GenwayInput = z.infer<typeof inputSchema>;

type GenwayReferenceRole =
  | 'first_frame'
  | 'last_frame'
  | 'reference'
  | 'reference_video'
  | 'audio'
  | 'motion';

type GenwayReference = {
  role: GenwayReferenceRole;
  kind: GenwayMediaKind;
  url: string;
};

type GenwayOutput = {
  aspect?: string;
  resolution?: string;
  durationS?: number;
  audio?: boolean;
  quality?: string;
  orientation?: string;
};

export type GenwayJobRequest = {
  model: string;
  prompt: { positive: string };
  references: GenwayReference[];
  output: GenwayOutput;
};

const parseInput = (input: unknown): GenwayInput => {
  const unknownKeys = Object.keys(asRecord(input) ?? {}).filter(
    (key) => !(key in inputSchema.shape)
  );
  if (unknownKeys.length > 0) {
    throw new Error(`Unsupported model parameters: ${unknownKeys.join(', ')}`);
  }
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      `Invalid model parameter ${issue?.path.join('.') || 'input'}: ${issue?.message ?? 'unsupported value'}`
    );
  }
  return parsed.data;
};

const parseDurationSeconds = (value: string) => {
  const match = /^(\d+)s?$/i.exec(value.trim());
  if (!match) throw new Error(`Unsupported duration: ${value}`);
  return Number(match[1]);
};

const FRAME_DIRECTIVE = /@Image(\d+)\s+as\s+(?:the\s+)?(first|last)\s+frame\b/giu;

/**
 * The images the prompt names as frames, first frame first, or null when it
 * names none. A directive that cannot be followed exactly is refused: sending
 * something else would charge for a clip the user did not ask for.
 */
const resolveDirectedFrames = (
  { modelId, frames: maxFrames, maxReferenceImages }: GenwayModelSpec,
  prompt: string,
  images: string[]
) => {
  const frames: { first?: number; last?: number } = {};
  for (const [, number, word] of prompt.matchAll(FRAME_DIRECTIVE)) {
    const role = word.toLowerCase() === 'first' ? 'first' : 'last';
    const index = Number(number) - 1;
    if (!images[index]) {
      throw new Error(
        `The prompt uses @Image${number} as the ${role} frame, but that image is not attached`
      );
    }
    if (frames[role] !== undefined && frames[role] !== index) {
      throw new Error(`The prompt names more than one ${role} frame`);
    }
    frames[role] = index;
  }
  if (frames.first === undefined && frames.last === undefined) return null;
  if (frames.last !== undefined && maxFrames < 2) {
    throw new Error(`${modelId} supports a first frame only`);
  }

  if (maxReferenceImages === 0) {
    // Every image is a frame here, so one directive also settles the other image.
    if (images.length > maxFrames) return images;
    if (images.length === 2) {
      frames.first ??= frames.last === 0 ? 1 : 0;
      frames.last ??= frames.first === 0 ? 1 : 0;
    }
  }
  if (images.some((_, index) => index !== frames.first && index !== frames.last)) {
    throw new Error(
      `${modelId} cannot mix a first or last frame with other images. Name a frame for every attached image, remove the other images, or take the frame wording out of the prompt`
    );
  }
  if (frames.first === undefined) {
    throw new Error(`A last frame needs a first frame on ${modelId}`);
  }
  return [frames.first, frames.last].flatMap((index) =>
    index === undefined ? [] : [images[index]]
  );
};

const assertAtMost = (model: string, kind: string, count: number, max: number) => {
  if (count <= max) return;
  throw new Error(
    max === 0
      ? `${model} does not support reference ${kind}`
      : `${model} accepts at most ${max} reference ${kind}`
  );
};

const resolveMotionReferences = (
  spec: GenwayModelSpec,
  input: GenwayInput
): GenwayReference[] => {
  const images = input.image_urls ?? [];
  const videos = input.video_urls ?? [];
  if (images.length !== 1) {
    throw new Error(`${spec.modelId} requires exactly one image`);
  }
  if (videos.length !== 1) {
    throw new Error(`${spec.modelId} requires exactly one motion video`);
  }
  assertAtMost(spec.modelId, 'audio', input.audio_urls?.length ?? 0, 0);
  const seconds = input.sourceVideoDurationSeconds;
  if (
    seconds !== undefined &&
    (seconds < MOTION_CLIP_SECONDS.min || seconds > MOTION_CLIP_SECONDS.max)
  ) {
    throw new Error(
      `${spec.modelId} motion video must be between ${MOTION_CLIP_SECONDS.min} and ${MOTION_CLIP_SECONDS.max} seconds`
    );
  }
  return [
    { role: 'first_frame', kind: 'image', url: images[0] },
    { role: 'motion', kind: 'video', url: videos[0] },
  ];
};

const resolveReferences = (
  spec: GenwayModelSpec,
  input: GenwayInput
): GenwayReference[] => {
  if (spec.motionControl) return resolveMotionReferences(spec, input);

  const images = input.image_urls ?? [];
  const videos = input.video_urls ?? [];
  const audios = input.audio_urls ?? [];
  assertAtMost(spec.modelId, 'videos', videos.length, spec.maxReferenceVideos);
  assertAtMost(spec.modelId, 'audio', audios.length, spec.maxReferenceAudios);

  const directedFrames =
    spec.frames > 0 ? resolveDirectedFrames(spec, input.prompt, images) : null;
  const frames =
    directedFrames ?? (spec.frames > 0 && spec.maxReferenceImages === 0 ? images : null);
  if (frames?.length) {
    if (frames.length > spec.frames) {
      throw new Error(
        spec.frames === 1
          ? `${spec.modelId} supports a first frame only`
          : `${spec.modelId} accepts at most a first and a last frame`
      );
    }
    if (videos.length || audios.length) {
      throw new Error(
        `${spec.modelId} first or last frames cannot be combined with reference video or audio`
      );
    }
    return frames.map((url, index) => ({
      role: index === 0 ? 'first_frame' : 'last_frame',
      kind: 'image',
      url,
    }));
  }

  assertAtMost(spec.modelId, 'images', images.length, spec.maxReferenceImages);
  return [
    ...images.map((url) => ({ role: 'reference', kind: 'image', url }) as const),
    ...videos.map((url) => ({ role: 'reference_video', kind: 'video', url }) as const),
    ...audios.map((url) => ({ role: 'audio', kind: 'audio', url }) as const),
  ];
};

/**
 * Genway ignores `aspect` next to a first frame on most models and follows the
 * picture. Veo has no such rule: leaving it out would fall back to 16:9.
 */
const ASPECT_APPLIES_WITH_FIRST_FRAME = new Set(['veo-3.1-lite']);

const buildOutput = (
  spec: GenwayModelSpec,
  input: GenwayInput,
  references: GenwayReference[]
): GenwayOutput => {
  const lists = (key: GenwayOutputKey) => spec.outputKeys.includes(key);
  const output: GenwayOutput = {};
  const hasFirstFrame = references.some(({ role }) => role === 'first_frame');

  if (
    lists('aspect') &&
    input.aspect_ratio &&
    (!hasFirstFrame || ASPECT_APPLIES_WITH_FIRST_FRAME.has(spec.modelId))
  ) {
    output.aspect = input.aspect_ratio;
  }
  if (lists('resolution') && input.wmOutputQuality) {
    output.resolution = input.wmOutputQuality.toLowerCase();
  }
  if (lists('quality') && input.quality) output.quality = input.quality.toLowerCase();
  if (lists('audio') && input.wmSound !== undefined) output.audio = input.wmSound;
  if (lists('orientation')) {
    // The motion clip sets the length in this orientation, so no `durationS`.
    if ((input.characterOrientation ?? 'video') !== 'video') {
      throw new Error(`${spec.modelId} supports only the video character orientation`);
    }
    output.orientation = 'video';
  } else if (lists('durationS') && input.wmDuration) {
    output.durationS = parseDurationSeconds(input.wmDuration);
  }
  return output;
};

/** Combinations Genway documents as unavailable, refused before any upload. */
const assertSupportedCombination = (
  spec: GenwayModelSpec,
  output: GenwayOutput,
  references: GenwayReference[]
) => {
  const hasRole = (role: GenwayReferenceRole) =>
    references.some((reference) => reference.role === role);

  // The workspace localizes messages that start with "Unsupported <key> for model".
  const refuse = (key: 'wmOutputQuality' | 'wmSound', value: unknown, reason: string) => {
    throw new Error(`Unsupported ${key} for model ${spec.modelId}: ${value}. ${reason}`);
  };

  if (spec.modelId === 'kling-2.6') {
    const resolution = output.resolution ?? '720p (default)';
    if (hasRole('last_frame') && output.audio) {
      refuse('wmSound', true, 'A last frame needs sound off.');
    }
    if (hasRole('last_frame') && resolution !== '1080p') {
      refuse('wmOutputQuality', resolution, 'A last frame needs 1080p.');
    }
    if (output.audio && resolution !== '1080p') {
      refuse('wmOutputQuality', resolution, 'Sound needs 1080p.');
    }
  }
  if (
    spec.modelId === 'grok-imagine-video-1.5' &&
    output.resolution === '1080p' &&
    (hasRole('last_frame') || hasRole('reference'))
  ) {
    refuse('wmOutputQuality', '1080p', 'At 1080p only a first frame is accepted.');
  }
};

export const buildGenwayJobRequest = ({
  model,
  input: source,
}: {
  model: string;
  input: unknown;
}): GenwayJobRequest => {
  const spec = getGenwayModelSpec(model);
  if (!spec) throw new Error(`Unsupported Genway model: ${model}`);
  const input = parseInput(source);
  const prompt = input.prompt.trim();
  if (!prompt) throw new Error('Prompt is required.');
  const references = resolveReferences(spec, input);
  const output = buildOutput(spec, input, references);
  assertSupportedCombination(spec, output, references);
  return { model: spec.genwayKey, prompt: { positive: prompt }, references, output };
};

const JPEG_AND_PNG_ONLY_MODELS = new Set([
  'veo-3.1-lite',
  'kling-v4',
  'kling-3',
  'kling-2.6',
  'kling-3-motion-control',
  'kling-2.6-motion-control',
]);

/** Refuses a reference file the model cannot read before anything is uploaded. */
export const assertGenwayReferenceFile = ({
  model,
  file,
}: {
  model: string;
  file: GenerationReferenceFile;
}) => {
  const type = resolveGenwayInputType({
    contentType: file.mimeType,
    filename: file.filename,
  });
  if (!type) throw new Error(describeGenwayError({ code: 'unsupported_format' }));
  const maxBytes = GENWAY_INPUT_MAX_BYTES[type.kind];
  if (file.sizeBytes !== null && file.sizeBytes > maxBytes) {
    throw new Error(
      `Reference file "${file.filename}" is larger than the ${maxBytes / (1024 * 1024)} MB limit`
    );
  }
  const modelId = getGenwayModelSpec(model)?.modelId ?? model;
  if (type.contentType === 'image/webp' && JPEG_AND_PNG_ONLY_MODELS.has(modelId)) {
    throw new Error(
      `${modelId} accepts only JPEG and PNG pictures, and "${file.filename}" is WebP`
    );
  }
};

const readOutputs = (job: Record<string, unknown>) =>
  (Array.isArray(job.outputs) ? job.outputs : []).flatMap((item) => {
    const output = asRecord(item);
    const url = readString(output?.url);
    return url ? [{ url, kind: output?.kind }] : [];
  });

export const normalizeGenwayJob = (
  job: Record<string, unknown>,
  taskId: string
): GenerationResult => {
  const status = readString(job.status)?.toLowerCase();
  const outputs = readOutputs(job);
  const urlsOfKind = (kind: string) =>
    outputs.filter((item) => item.kind === kind).map(({ url }) => url);
  const imageUrls = urlsOfKind('image');
  const videoUrls = urlsOfKind('video');
  const base = {
    taskId,
    provider: 'genway',
    ...(typeof job.progress === 'number' ? { progress: job.progress } : {}),
    ...(asRecord(job.usage) ? { usage: job.usage } : {}),
  };

  if (status === 'failed') {
    const error = asRecord(job.error);
    return {
      status: 'failed',
      output: base,
      error: describeGenwayError({
        code: readString(error?.code) ?? 'generation_failed',
        params: asRecord(error?.params) ?? {},
      }),
    };
  }
  if (status === 'cancelled') {
    return {
      status: 'failed',
      output: base,
      error: 'The job was cancelled on Genway. A cancelled job keeps its charge.',
    };
  }
  if (status === 'queued') return { status: 'pending', output: base };
  if (status !== 'succeeded') return { status: 'processing', output: base };

  // Checked before the addresses: an expired job may still list dead links.
  if (job.expired === true) {
    return {
      status: 'failed',
      output: base,
      error: `Genway deleted the files of job ${taskId} after its retention period.`,
    };
  }
  if (outputs.length === 0) {
    return {
      status: 'failed',
      output: base,
      error: `Genway finished job ${taskId} without returning a file.`,
    };
  }
  if (outputs.some(({ url }) => !isTrustedMediaUrl(url))) {
    return {
      status: 'failed',
      output: base,
      error: `Genway returned an untrusted media address for job ${taskId}.`,
    };
  }
  return {
    status: 'succeeded',
    output: {
      ...base,
      result_url: outputs[0].url,
      resultUrls: outputs.map(({ url }) => url),
      ...(imageUrls.length ? { image_urls: imageUrls } : {}),
      ...(videoUrls.length ? { video_urls: videoUrls } : {}),
    },
  };
};

/** Refusals that share a status with transient faults but will not clear in seconds. */
const FINAL_SUBMIT_CODES = new Set([
  'model_unavailable',
  'maintenance',
  'too_many_in_flight',
  'too_many_refusals',
]);

const canRetrySubmit = (error: unknown) =>
  (error instanceof GenwayApiError && error.code === 'idempotency_in_progress') ||
  (isTransientGenwayError(error) &&
    !(error instanceof GenwayApiError && FINAL_SUBMIT_CODES.has(error.code ?? '')));

/** Refusals that only mean "not now": too many running, or too many this minute. */
const CAPACITY_CODES = new Set(['too_many_in_flight', 'too_many_jobs']);

const isAtCapacity = (error: unknown) =>
  error instanceof GenwayApiError && CAPACITY_CODES.has(error.code ?? '');

/** A throttled submit never started; every other retryable failure might have. */
const mayHaveCreatedJob = (error: unknown) =>
  !(error instanceof GenwayApiError && error.status === 429);

/** Hides the last refusal on purpose: it says nothing about the earlier attempt. */
const createUnconfirmedSubmitError = () =>
  new Error(UNCONFIRMED_SUBMIT_MESSAGE);

export class GenwayAdapter extends BaseAdapter {
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    effect: EffectRecord,
    { sleep = wait }: { sleep?: (ms: number) => Promise<void> } = {}
  ) {
    super(effect);
    this.sleep = sleep;
  }

  private async resolveUploads(
    apiKey: string,
    references: GenwayReference[],
    { reuseKnown }: { reuseKnown: boolean }
  ) {
    const resolved: Array<{ role: GenwayReferenceRole; uploadId: string }> = [];
    let reused = false;
    // One at a time: Genway allows only a few uploads at once per account.
    for (const { role, kind, url } of references) {
      const knownId = reuseKnown ? await findKnownGenwayUploadId(url) : null;
      if (knownId) reused = true;
      const uploadId =
        knownId ??
        (await importGenwayInputUrl({ apiKey, url, kind, sleep: this.sleep })).id;
      resolved.push({ role, uploadId });
    }
    return { references: resolved, reused };
  }

  /**
   * Submitting charges credits, so every attempt repeats one key and one body:
   * Genway then answers with the first job instead of charging again.
   */
  private async submit(apiKey: string, idempotencyKey: string, body: string) {
    let jobMayExist = false;
    for (let attempt = 0; ; attempt += 1) {
      try {
        const job = await genwayRequest({
          apiKey,
          path: '/v1/jobs',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': idempotencyKey,
          },
          body,
          timeoutMs: SUBMIT_TIMEOUT_MS,
        });
        const taskId = readString(job.id);
        if (!taskId) throw new GenwayUnreachableError();
        return normalizeGenwayJob(job, taskId);
      } catch (error) {
        const canRetry = canRetrySubmit(error);
        if (canRetry) jobMayExist ||= mayHaveCreatedJob(error);
        if (!canRetry || attempt >= SUBMIT_RETRY_DELAYS_MS.length) {
          throw jobMayExist ? createUnconfirmedSubmitError() : error;
        }
        await this.sleep(SUBMIT_RETRY_DELAYS_MS[attempt]);
      }
    }
  }

  async createGeneration(
    input: unknown,
    { idempotencyKey = randomUUID() }: CreateGenerationOptions = {}
  ): Promise<GenerationResult> {
    try {
      const request = buildGenwayJobRequest({ model: this.effect.model, input });
      const apiKey = await requireGenwayApiKey();
      const buildBody = (references: Array<{ role: string; uploadId: string }>) =>
        JSON.stringify({
          model: request.model,
          prompt: request.prompt,
          ...(references.length ? { references } : {}),
          output: request.output,
        });

      const uploads = await this.resolveUploads(apiKey, request.references, {
        reuseKnown: true,
      });
      try {
        return await this.submit(apiKey, idempotencyKey, buildBody(uploads.references));
      } catch (error) {
        const lostReusedUpload =
          uploads.reused &&
          error instanceof GenwayApiError &&
          error.code === 'reference_not_found';
        if (!lostReusedUpload) throw error;
        // The recorded upload was deleted or belongs to a previous account. No
        // attempt went unanswered, or `submit` would have thrown its own error,
        // so nothing was charged and the new body can take a key of its own.
        const fresh = await this.resolveUploads(apiKey, request.references, {
          reuseKnown: false,
        });
        return await this.submit(
          apiKey,
          `${idempotencyKey}:reupload`,
          buildBody(fresh.references)
        );
      }
    } catch (error) {
      return {
        status: 'failed',
        error: error instanceof Error ? error.message : 'Genway request failed',
        // `submit` throws Genway's own refusal only when no earlier attempt
        // can have created the job.
        ...(isAtCapacity(error) ? { refusal: 'at_capacity' as const } : {}),
      };
    }
  }

  /**
   * A cancelled job keeps its charge: Genway refunds only a failed one. A refusal
   * is thrown, because the job then goes on.
   */
  async cancelGeneration(taskId: string): Promise<GenerationResult> {
    const apiKey = await requireGenwayApiKey();
    const job = await genwayRequest({
      apiKey,
      path: `/v1/jobs/${encodeURIComponent(taskId)}/cancel`,
      method: 'POST',
    });
    return normalizeGenwayJob(job, taskId);
  }

  /**
   * Only Genway's own answer about this job ends it. Anything else, such as a
   * dropped connection, throttling, or a rejected key, keeps a paid job open.
   */
  async checkStatus(taskId: string): Promise<GenerationResult> {
    try {
      const apiKey = await requireGenwayApiKey();
      const job = await genwayRequest({
        apiKey,
        path: `/v1/jobs/${encodeURIComponent(taskId)}`,
      });
      return normalizeGenwayJob(job, taskId);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Genway request failed';
      if (error instanceof GenwayApiError && error.code === 'job_not_found') {
        return { status: 'failed', error: message };
      }
      console.warn(`[genway] status check for job ${taskId} will be retried: ${message}`);
      return { status: 'processing' };
    }
  }
}
