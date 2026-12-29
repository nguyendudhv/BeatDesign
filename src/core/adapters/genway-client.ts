import { DEFAULT_GENWAY_BASE_URL } from '@/core/beatcanvas/providers/provider-config';
import { readResponseJsonWithLimit } from '@/lib/response-body-limit';
import { getConfig } from '@/modules/config/service';

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 1_000_000;

export const GENWAY_KEY_REQUIRED_MESSAGE =
  'Connect a Genway API key before generating.';

type GenwayErrorParams = Record<string, unknown>;

/** Genway answered and refused the request. */
export class GenwayApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly params: GenwayErrorParams;

  constructor({
    status,
    code,
    params,
  }: {
    status: number;
    code: string | null;
    params: GenwayErrorParams;
  }) {
    super(describeGenwayError({ status, code, params }));
    this.name = 'GenwayApiError';
    this.status = status;
    this.code = code;
    this.params = params;
  }
}

/** No usable answer arrived, so the request may or may not have been served. */
export class GenwayUnreachableError extends Error {
  constructor(message = 'Could not reach Genway. Check your connection and try again.') {
    super(message);
    this.name = 'GenwayUnreachableError';
  }
}

export const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

export const readString = (value: unknown) =>
  typeof value === 'string' && value ? value : null;

const readNumber = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const upTo = (value: unknown, unit = '') => {
  const limit = readNumber(value);
  return limit === null ? '' : ` (limit: ${limit}${unit})`;
};

const upToMegabytes = (value: unknown) => {
  const bytes = readNumber(value);
  return bytes === null
    ? ''
    : ` (limit: ${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB)`;
};

const listed = (label: string, value: unknown) => {
  const items = (Array.isArray(value) ? value : [value]).filter(
    (item): item is string | number =>
      typeof item === 'string' || typeof item === 'number'
  );
  return items.length ? ` ${label}: ${items.join(', ')}.` : '';
};

const named = (value: unknown) => {
  const name = readString(value);
  return name ? ` "${name}"` : '';
};

const ERROR_MESSAGES: Record<string, (params: GenwayErrorParams) => string> = {
  invalid_api_key: () =>
    'Genway did not accept the API key. Update it in the connection settings.',
  unauthenticated: () =>
    'Genway did not accept the API key. Update it in the connection settings.',
  api_key_not_allowed: () => 'This Genway API key cannot make this request.',
  api_disabled: () => 'The Genway API is disabled for this account.',
  rate_limited: () => 'Genway is receiving too many requests. Try again in a minute.',
  internal_error: () => 'Genway had an internal error. Try again later.',
  model_not_found: () => 'This model is not available on Genway.',
  model_unavailable: () =>
    'This model is unavailable on Genway right now. Try again later or choose another model.',
  maintenance: () =>
    'Genway has paused new generations for maintenance. Nothing was charged.',
  param_unsupported: (params) =>
    `This model does not take the${named(params.param)} option.`,
  param_value_unsupported: (params) =>
    `This model does not support the selected${named(params.param)} value.`,
  mode_unsupported: (params) =>
    `This model cannot use this combination of references.${listed('It supports', params.allowed)}`,
  prompt_too_long: (params) =>
    readNumber(params.maxTokens) === null
      ? `The prompt is too long for this model${upTo(params.max, ' characters')}.`
      : `The prompt is too long for this model${upTo(params.maxTokens, ' tokens')}.`,
  negative_prompt_too_long: (params) =>
    `The negative prompt is too long${upTo(params.max, ' characters')}.`,
  reference_not_found: () =>
    'A reference file is no longer on Genway. Add it again and retry.',
  reference_role_unsupported: () => 'This model does not take this kind of reference.',
  references_mixed: () =>
    'First and last frames cannot be combined with other references on this model.',
  too_many_references: (params) =>
    `Too many references for this model${upTo(params.max)}.`,
  last_frame_needs_first: () => 'A last frame needs a first frame.',
  reference_kind_mismatch: (params) =>
    `A reference has the wrong media type.${listed('Expected', params.expected)}`,
  reference_format_unsupported: (params) =>
    `This model cannot read the format of a reference.${listed('Accepted', params.accepted)}`,
  reference_too_large: (params) =>
    `A reference file is too large for this model${upToMegabytes(params.maxBytes)}.`,
  reference_too_small: (params) => {
    const min = readNumber(params.minPx);
    return `A reference picture is too small${min === null ? '' : ` (shortest side at least ${min} px)`}.`;
  },
  reference_dimensions_unsupported: (params) =>
    `A reference picture is too large in pixels${upTo(params.maxPx, ' px on the longest side')}.`,
  reference_aspect_unsupported: () =>
    'The shape of a reference picture is too wide or too tall for this model.',
  reference_too_long: (params) =>
    `A reference clip is too long${upTo(params.maxSeconds, ' s')}.`,
  references_too_long: (params) =>
    `The reference clips are too long together${upTo(params.maxSeconds, ' s')}.`,
  reference_too_short: (params) => {
    const min = readNumber(params.minSeconds);
    return `A reference clip is too short${min === null ? '' : ` (at least ${min} s)`}.`;
  },
  reference_rejected: () => 'The model could not use one of the reference files.',
  references_too_large: (params) =>
    `The references are too large together${upToMegabytes(params.maxBytes)}.`,
  insufficient_credits: (params) => {
    const required = readNumber(params.required);
    const balance = readNumber(params.balance);
    return required === null || balance === null
      ? 'Not enough Genway credits for this generation.'
      : `Not enough Genway credits: this generation needs ${required} and the balance is ${balance}.`;
  },
  too_many_jobs: () => 'Too many Genway jobs were submitted this minute. Try again shortly.',
  too_many_in_flight: (params) =>
    `Too many Genway jobs are already running${upTo(params.max)}. Wait for one to finish.`,
  too_many_refusals: () =>
    'Genway paused submissions because several prompts were refused by content policy. Try again later.',
  idempotency_in_progress: () => 'Genway is still processing this submission.',
  idempotency_mismatch: () =>
    'Genway already received a different request for this generation. Generate again.',
  job_not_found: () =>
    'Genway has no such job for this API key. It was deleted or belongs to another account.',
  file_too_large: (params) =>
    `The file is too large for Genway${upToMegabytes(params.maxBytes)}.`,
  unsupported_format: () =>
    'Genway accepts JPEG, PNG and WebP pictures, MP4 and MOV clips, and MP3 and WAV sounds.',
  too_many_uploads: () => 'Too many Genway uploads are running. Try again shortly.',
  upload_not_found: () => 'The Genway upload session expired. Try again.',
  generation_failed: () => 'The generation did not complete. Its credits were returned.',
  blocked: () =>
    'The model refused the prompt or a reference under its content policy. The credits were returned.',
  bad_params: () => 'The model refused these settings. The credits were returned.',
  prompt_conflict: () =>
    'The prompt asks for a different aspect ratio or length than the settings. Make them agree. The credits were returned.',
};

/**
 * Turns a stable Genway code into a readable message. The upstream message and
 * headers are never echoed, so a response cannot leak request details.
 */
export function describeGenwayError({
  code,
  params = {},
  status,
}: {
  code: string | null;
  params?: GenwayErrorParams;
  status?: number;
}) {
  if (code && Object.hasOwn(ERROR_MESSAGES, code)) {
    return ERROR_MESSAGES[code](params);
  }
  if (code && /^[a-z0-9_]{1,64}$/i.test(code)) {
    return `Genway refused the request (${code}).`;
  }
  return `Genway request failed${status ? ` with status ${status}` : ''}.`;
}

/** Network trouble, throttling, and server faults say nothing about a job. */
export const isTransientGenwayError = (error: unknown) =>
  error instanceof GenwayUnreachableError ||
  (error instanceof GenwayApiError &&
    (error.status === 408 || error.status === 429 || error.status >= 500));

export async function requireGenwayApiKey() {
  const apiKey = await getConfig('GENWAY_API_KEY');
  if (!apiKey) throw new Error(GENWAY_KEY_REQUIRED_MESSAGE);
  return apiKey;
}

export async function genwayRequest({
  apiKey,
  path,
  method = 'GET',
  body,
  headers,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}: {
  apiKey: string;
  path: string;
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: BodyInit;
  headers?: Record<string, string>;
  timeoutMs?: number;
}): Promise<Record<string, unknown>> {
  let response: Response;
  let payload: unknown;
  try {
    response = await fetch(`${DEFAULT_GENWAY_BASE_URL}${path}`, {
      method,
      body,
      // The key must never follow a redirect to another host.
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { ...headers, Authorization: `Bearer ${apiKey}` },
    });
    payload = await readResponseJsonWithLimit(response, MAX_RESPONSE_BYTES);
  } catch {
    // The original error is dropped on purpose: fetch quotes an invalid header
    // value, which would put the API key into messages and logs.
    throw new GenwayUnreachableError();
  }
  const root = asRecord(payload);
  if (!response.ok) {
    const error = asRecord(root?.error);
    throw new GenwayApiError({
      status: response.status,
      code: readString(error?.code),
      params: asRecord(error?.params) ?? {},
    });
  }
  if (!root) throw new GenwayUnreachableError('Genway sent an unreadable answer.');
  return root;
}

export const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));
