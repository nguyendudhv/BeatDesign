import { createHash } from 'node:crypto';

import { describeGenwayError, requireGenwayApiKey } from '@/core/adapters/genway-client';
import {
  GENWAY_INPUT_MAX_BYTES,
  GENWAY_STORAGE_PROVIDER,
  resolveGenwayInputType,
  uploadGenwayInputFile,
} from '@/core/effects/genway-input-upload';
import { validateStorageEndpoint } from '@/core/workspace-storage/endpoint-policy';
import { createUploadCache } from '@/core/workspace-storage/generation-input-cache';
import { S3Provider } from '@/core/workspace-storage/provider/s3';
import type { StorageConfig } from '@/core/workspace-storage/types';
import { getConfig } from '@/modules/config/service';

export type ManagedGenerationInput = {
  provider: 'genway' | 's3';
  bucket: string;
  key: string;
  url: string;
};

const uploads = createUploadCache<ManagedGenerationInput>();

/** Drops stored copies of reference files that a generation failed with. */
export const forgetManagedGenerationInputs = uploads.forget;

const digest = (data: string | Uint8Array) =>
  createHash('sha256').update(data).digest('hex');

const FOLDERS = {
  image: 'workspace/images',
  video: 'workspace/videos',
  audio: 'workspace/audio',
} as const;

async function loadCustomStorageConfig(): Promise<StorageConfig> {
  const [
    region,
    endpoint,
    accessKeyId,
    secretAccessKey,
    bucketName,
    legacyVideoBucket,
    publicUrl,
    legacyVideoPublicUrl,
    forcePathStyle,
  ] = await Promise.all([
    getConfig('R2_REGION'),
    getConfig('R2_ENDPOINT'),
    getConfig('R2_ACCESS_KEY_ID'),
    getConfig('R2_SECRET_ACCESS_KEY'),
    getConfig('R2_BUCKET_NAME'),
    getConfig('R2_VIDEO_BUCKET_NAME'),
    getConfig('R2_PUBLIC_URL'),
    getConfig('R2_VIDEO_PUBLIC_URL'),
    getConfig('R2_FORCE_PATH_STYLE'),
  ]);
  const resolvedBucket = bucketName || legacyVideoBucket;
  const resolvedPublicUrl = publicUrl || legacyVideoPublicUrl;
  if (
    !endpoint ||
    !accessKeyId ||
    !secretAccessKey ||
    !resolvedBucket ||
    !resolvedPublicUrl
  ) {
    throw new Error(
      'Configure your own R2/S3 connection before using custom upload storage.'
    );
  }
  const endpointPolicy = validateStorageEndpoint(endpoint, {
    allowPrivate: false,
  });
  if (!endpointPolicy.ok) throw new Error(endpointPolicy.message);
  return {
    region: region || 'auto',
    endpoint: endpointPolicy.endpoint,
    accessKeyId,
    secretAccessKey,
    bucketName: resolvedBucket,
    publicUrl: resolvedPublicUrl,
    forcePathStyle: forcePathStyle !== 'false',
  };
}

/**
 * Stores one confirmed reference file where the provider can read it: Genway
 * uploads by default, or the user's own bucket, which the adapter then imports.
 */
export async function uploadManagedGenerationInput({
  body,
  filename,
  contentType,
}: {
  body: Blob;
  filename: string;
  contentType: string;
}): Promise<ManagedGenerationInput> {
  // Both destinations end up in Genway, so both take only what Genway reads.
  const type = resolveGenwayInputType({ contentType, filename });
  if (!type) throw new Error(describeGenwayError({ code: 'unsupported_format' }));
  const maxBytes = GENWAY_INPUT_MAX_BYTES[type.kind];
  if (body.size <= 0 || body.size > maxBytes) {
    throw new Error(
      `Generation input must be between 1 byte and ${maxBytes / (1024 * 1024)} MB.`
    );
  }

  // The same bytes for the same destination are stored once. The account or
  // bucket is part of the key: a copy made for another one is no use.
  const content = `${type.contentType}:${digest(new Uint8Array(await body.arrayBuffer()))}`;

  if ((await getConfig('WORKSPACE_STORAGE_MODE')) === 's3') {
    const config = await loadCustomStorageConfig();
    const destination = `s3:${config.endpoint}:${config.bucketName}:${config.publicUrl}`;
    return uploads.reuse(`${destination}:${content}`, async () => {
      const result = await new S3Provider(config).uploadFile({
        file: body,
        filename,
        contentType: type.contentType,
        folder: FOLDERS[type.kind],
      });
      return {
        provider: 's3',
        bucket: config.bucketName,
        key: result.key,
        url: result.url,
      };
    });
  }

  const apiKey = await requireGenwayApiKey();
  return uploads.reuse(`genway:${digest(apiKey)}:${content}`, async () => {
    const upload = await uploadGenwayInputFile({
      apiKey,
      body,
      contentType: type.contentType,
      filename,
    });
    return {
      provider: GENWAY_STORAGE_PROVIDER,
      bucket: GENWAY_STORAGE_PROVIDER,
      key: upload.id,
      url: upload.url,
    };
  });
}
