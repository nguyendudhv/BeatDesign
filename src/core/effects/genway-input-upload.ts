import { and, eq } from 'drizzle-orm';

import { generationIntentUpload, userAsset } from '@/config/db/schema';
import {
  describeGenwayError,
  GenwayApiError,
  genwayRequest,
  isTransientGenwayError,
  readString,
  wait,
} from '@/core/adapters/genway-client';
import { getDb } from '@/core/workspace-lib/db-adapter';
import {
  readResponseBodyWithLimit,
  ResponseBodyTooLargeError,
} from '@/lib/response-body-limit';

import { fetchTrustedMedia, isTrustedMediaUrl } from './provider-media-url';

export const GENWAY_STORAGE_PROVIDER = 'genway';

export type GenwayMediaKind = 'image' | 'video' | 'audio';

const MEGABYTE = 1024 * 1024;
export const GENWAY_INPUT_MAX_BYTES: Record<GenwayMediaKind, number> = {
  image: 50 * MEGABYTE,
  video: 100 * MEGABYTE,
  audio: 50 * MEGABYTE,
};

const FILE_TRANSFER_TIMEOUT_MS = 300_000;
const COMPLETE_TIMEOUT_MS = 120_000;
/** Uploads are free, so a dropped connection or a full queue is simply retried. */
const UPLOAD_RETRY_DELAYS_MS = [1_000, 3_000, 8_000];
const MAX_RETRY_AFTER_MS = 30_000;

type GenwayInputType = {
  kind: GenwayMediaKind;
  contentType: string;
  extension: string;
};

const INPUT_TYPES: ReadonlyArray<GenwayInputType & { aliases: string[] }> = [
  { kind: 'image', contentType: 'image/png', extension: 'png', aliases: [] },
  {
    kind: 'image',
    contentType: 'image/jpeg',
    extension: 'jpg',
    aliases: ['image/jpg', 'image/pjpeg'],
  },
  { kind: 'image', contentType: 'image/webp', extension: 'webp', aliases: [] },
  { kind: 'video', contentType: 'video/mp4', extension: 'mp4', aliases: [] },
  { kind: 'video', contentType: 'video/quicktime', extension: 'mov', aliases: [] },
  { kind: 'audio', contentType: 'audio/mpeg', extension: 'mp3', aliases: ['audio/mp3'] },
  {
    kind: 'audio',
    contentType: 'audio/wav',
    extension: 'wav',
    aliases: ['audio/x-wav', 'audio/wave', 'audio/vnd.wave'],
  },
];

const GENERIC_CONTENT_TYPES = new Set([
  '',
  'application/octet-stream',
  'binary/octet-stream',
]);

/** Null when the file is not one of the formats Genway accepts. */
export function resolveGenwayInputType({
  contentType,
  filename,
}: {
  contentType: string;
  filename: string;
}): GenwayInputType | null {
  const mime = contentType.split(';')[0].trim().toLowerCase();
  const rawExtension = filename.split('.').pop()?.toLowerCase() ?? '';
  const extension = rawExtension === 'jpeg' ? 'jpg' : rawExtension;
  const match = INPUT_TYPES.find((type) =>
    GENERIC_CONTENT_TYPES.has(mime)
      ? type.extension === extension
      : type.contentType === mime || type.aliases.includes(mime)
  );
  return match
    ? { kind: match.kind, contentType: match.contentType, extension: match.extension }
    : null;
}

type Sleep = (ms: number) => Promise<void>;

const retryAfterMs = (error: unknown) => {
  if (!(error instanceof GenwayApiError)) return null;
  const seconds = error.params.retryAfterS;
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0
    ? Math.min(seconds * 1000, MAX_RETRY_AFTER_MS)
    : null;
};

async function withUploadRetry<T>(run: () => Promise<T>, sleep: Sleep): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (
        attempt >= UPLOAD_RETRY_DELAYS_MS.length ||
        !isTransientGenwayError(error)
      ) {
        throw error;
      }
      await sleep(retryAfterMs(error) ?? UPLOAD_RETRY_DELAYS_MS[attempt]);
    }
  }
}

export type GenwayUpload = { id: string; url: string };

const readUpload = (payload: Record<string, unknown>): GenwayUpload => {
  const id = readString(payload.id);
  const url = readString(payload.url);
  if (!id || !url || !isTrustedMediaUrl(url)) {
    throw new Error('Genway upload response is incomplete');
  }
  return { id, url };
};

async function uploadPicture({
  apiKey,
  body,
  type,
  sleep,
}: {
  apiKey: string;
  body: Blob;
  type: GenwayInputType;
  sleep: Sleep;
}) {
  return readUpload(
    await withUploadRetry(() => {
      const form = new FormData();
      form.set(
        'file',
        new File([body], `reference.${type.extension}`, { type: type.contentType })
      );
      return genwayRequest({
        apiKey,
        path: '/v1/uploads',
        method: 'POST',
        body: form,
        timeoutMs: FILE_TRANSFER_TIMEOUT_MS,
      });
    }, sleep)
  );
}

const readMissingParts = (error: unknown, parts: number) => {
  if (
    !(error instanceof GenwayApiError) ||
    error.code !== 'invalid_params' ||
    !Array.isArray(error.params.missing)
  ) {
    return [];
  }
  return error.params.missing.filter(
    (part): part is number => Number.isInteger(part) && part >= 1 && part <= parts
  );
};

async function uploadInParts({
  apiKey,
  body,
  kind,
  sleep,
}: {
  apiKey: string;
  body: Blob;
  kind: 'video' | 'audio';
  sleep: Sleep;
}) {
  const session = await withUploadRetry(
    () =>
      genwayRequest({
        apiKey,
        path: '/v1/uploads/video/init',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bytes: body.size, kind }),
      }),
    sleep
  );
  const sessionId = readString(session.id);
  if (!sessionId) throw new Error('Genway upload response is incomplete');
  const sessionPath = `/v1/uploads/video/${encodeURIComponent(sessionId)}`;

  try {
    const partBytes = Number(session.partBytes);
    const parts = Number(session.parts);
    if (
      !Number.isInteger(partBytes) ||
      partBytes <= 0 ||
      parts !== Math.ceil(body.size / partBytes)
    ) {
      throw new Error('Genway upload response is incomplete');
    }
    const sendPart = (part: number) =>
      withUploadRetry(
        () =>
          genwayRequest({
            apiKey,
            path: `${sessionPath}/parts/${part}`,
            method: 'PUT',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: body.slice((part - 1) * partBytes, part * partBytes),
            timeoutMs: FILE_TRANSFER_TIMEOUT_MS,
          }),
        sleep
      );
    const complete = () =>
      withUploadRetry(
        () =>
          genwayRequest({
            apiKey,
            path: `${sessionPath}/complete`,
            method: 'POST',
            timeoutMs: COMPLETE_TIMEOUT_MS,
          }),
        sleep
      );

    for (let part = 1; part <= parts; part += 1) await sendPart(part);
    try {
      return readUpload(await complete());
    } catch (error) {
      // Genway keeps the session open and names the pieces it did not store.
      const missing = readMissingParts(error, parts);
      if (missing.length === 0) throw error;
      for (const part of missing) await sendPart(part);
      return readUpload(await complete());
    }
  } catch (error) {
    await genwayRequest({ apiKey, path: sessionPath, method: 'DELETE' }).catch(
      () => undefined
    );
    throw error;
  }
}

/** Stores one reference file on Genway. Uploading costs no credits. */
export async function uploadGenwayInputFile({
  apiKey,
  body,
  contentType,
  filename,
  sleep = wait,
}: {
  apiKey: string;
  body: Blob;
  contentType: string;
  filename: string;
  sleep?: Sleep;
}): Promise<GenwayUpload> {
  const type = resolveGenwayInputType({ contentType, filename });
  if (!type) throw new Error(describeGenwayError({ code: 'unsupported_format' }));
  if (body.size <= 0 || body.size > GENWAY_INPUT_MAX_BYTES[type.kind]) {
    throw new Error(
      `Generation input must be between 1 byte and ${
        GENWAY_INPUT_MAX_BYTES[type.kind] / MEGABYTE
      } MB.`
    );
  }
  return type.kind === 'image'
    ? uploadPicture({ apiKey, body, type, sleep })
    : uploadInParts({ apiKey, body, kind: type.kind, sleep });
}

/** Finds the upload id behind a URL this workspace already sent to Genway. */
export async function findKnownGenwayUploadId(url: string): Promise<string | null> {
  const db = await getDb();
  const [upload] = await db
    .select({ uploadId: generationIntentUpload.objectKey })
    .from(generationIntentUpload)
    .where(
      and(
        eq(generationIntentUpload.publicUrl, url),
        eq(generationIntentUpload.storageProvider, GENWAY_STORAGE_PROVIDER),
        eq(generationIntentUpload.status, 'uploaded')
      )
    )
    .limit(1);
  if (upload?.uploadId) return upload.uploadId;
  const [asset] = await db
    .select({ uploadId: userAsset.objectKey })
    .from(userAsset)
    .where(
      and(
        eq(userAsset.publicUrl, url),
        eq(userAsset.storageProvider, GENWAY_STORAGE_PROVIDER)
      )
    )
    .limit(1);
  return asset?.uploadId ?? null;
}

const filenameFromUrl = (url: string) =>
  new URL(url).pathname.split('/').pop() ?? '';

const FALLBACK_CONTENT_TYPES: Record<GenwayMediaKind, string> = {
  image: 'image/png',
  video: 'video/mp4',
  audio: 'audio/mpeg',
};

/** Copies a public reference file into Genway uploads. */
export async function importGenwayInputUrl({
  apiKey,
  url,
  kind,
  sleep,
}: {
  apiKey: string;
  url: string;
  kind: GenwayMediaKind;
  sleep?: Sleep;
}): Promise<GenwayUpload> {
  if (!isTrustedMediaUrl(url)) {
    throw new Error('Reference files must use a public HTTPS address');
  }
  const maxBytes = GENWAY_INPUT_MAX_BYTES[kind];
  let bytes: Uint8Array;
  let declaredType: string;
  try {
    const response = await fetchTrustedMedia(url, {
      timeoutMs: FILE_TRANSFER_TIMEOUT_MS,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`status ${response.status}`);
    }
    declaredType = response.headers.get('content-type')?.split(';')[0].trim() ?? '';
    bytes = await readResponseBodyWithLimit(response, maxBytes);
  } catch (error) {
    if (error instanceof ResponseBodyTooLargeError) {
      throw new Error(
        `A reference ${kind} is larger than the ${maxBytes / MEGABYTE} MB limit`
      );
    }
    throw new Error(`Could not read a reference ${kind} from its public address`);
  }

  const filename = filenameFromUrl(url);
  const type = resolveGenwayInputType({ contentType: declaredType, filename });
  if (type && type.kind !== kind) {
    throw new Error(`A reference ${kind} points to a file of another type`);
  }
  if (!type && !GENERIC_CONTENT_TYPES.has(declaredType.toLowerCase())) {
    throw new Error(describeGenwayError({ code: 'unsupported_format' }));
  }
  return uploadGenwayInputFile({
    apiKey,
    body: new Blob([new Uint8Array(bytes)]),
    contentType: type?.contentType ?? FALLBACK_CONTENT_TYPES[kind],
    filename,
    sleep,
  });
}
