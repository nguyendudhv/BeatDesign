import { createFileRoute } from '@tanstack/react-router';

import { GENWAY_KEY_REQUIRED_MESSAGE } from '@/core/adapters/genway-client';
import {
  claimGenerationUploadSlot,
  completeGenerationUploadSlot,
  getGenerationUploadIntentEffectId,
  releaseGenerationUploadSlot,
} from '@/core/effects/generation-upload-intent';
import {
  GENWAY_INPUT_MAX_BYTES,
  resolveGenwayInputType,
} from '@/core/effects/genway-input-upload';
import { GENWAY_MODELS } from '@/core/generation-providers/genway-models';
import {
  type ManagedGenerationInput,
  uploadManagedGenerationInput,
} from '@/core/workspace-storage/managed-generation-input';
import {
  readRequestFormDataWithLimit,
  RequestBodyTooLargeError,
} from '@/lib/request-body-limit';
import { getConfig } from '@/modules/config/service';

const MEGABYTE = 1024 * 1024;
const MAX_MOTION_IMAGE_BYTES = 10 * MEGABYTE;
const MAX_MULTIPART_OVERHEAD_BYTES = MEGABYTE;

async function POST({ request }: { request: Request }) {
  try {
    const authorizedProjectId = request.headers
      .get('x-beatapi-project-id')
      ?.trim();
    const authorizedIntent = request.headers
      .get('x-beatapi-generation-intent')
      ?.trim();
    if (!authorizedProjectId || !authorizedIntent) {
      return Response.json(
        { error: 'A confirmed generation is required before managed upload' },
        { status: 403 }
      );
    }
    const formData = await readRequestFormDataWithLimit(
      request,
      GENWAY_INPUT_MAX_BYTES.video + MAX_MULTIPART_OVERHEAD_BYTES
    );
    const file = formData.get('file');
    const projectId = formData.get('projectId');
    const generationIntentToken = formData.get('generationIntentToken');
    if (!(file instanceof File)) {
      return Response.json({ error: 'file is required' }, { status: 400 });
    }
    if (
      typeof projectId !== 'string' ||
      projectId.trim() !== authorizedProjectId ||
      typeof generationIntentToken !== 'string' ||
      generationIntentToken.trim() !== authorizedIntent
    ) {
      return Response.json(
        { error: 'A confirmed generation is required before managed upload' },
        { status: 403 }
      );
    }

    const type = resolveGenwayInputType({
      contentType: file.type,
      filename: file.name,
    });
    if (!type) {
      return Response.json({ error: 'Unsupported file type' }, { status: 415 });
    }
    const intentEffectId = await getGenerationUploadIntentEffectId({
      intentId: authorizedIntent,
      projectId: authorizedProjectId,
    });
    const isMotionControl = GENWAY_MODELS.some(
      (model) => model.effectId === intentEffectId && model.motionControl
    );
    const maxFileBytes =
      isMotionControl && type.kind === 'image'
        ? MAX_MOTION_IMAGE_BYTES
        : GENWAY_INPUT_MAX_BYTES[type.kind];
    if (file.size <= 0 || file.size > maxFileBytes) {
      return Response.json(
        { error: `File must be between 1 byte and ${maxFileBytes / MEGABYTE} MB` },
        { status: 413 }
      );
    }
    if (!(await getConfig('GENWAY_API_KEY'))) {
      return Response.json({ error: GENWAY_KEY_REQUIRED_MESSAGE }, { status: 403 });
    }

    const slotId = await claimGenerationUploadSlot({
      intentId: authorizedIntent,
      projectId: authorizedProjectId,
    });
    if (!slotId) {
      return Response.json(
        { error: 'Generation upload authorization is invalid, expired, or already used' },
        { status: 403 }
      );
    }

    let result: ManagedGenerationInput;
    try {
      result = await uploadManagedGenerationInput({
        body: file,
        filename: file.name,
        contentType: type.contentType,
      });
      const completed = await completeGenerationUploadSlot({
        intentId: authorizedIntent,
        upload: {
          slotId,
          ...result,
          filename: file.name,
          mimeType: type.contentType,
          sizeBytes: file.size,
        },
      });
      if (!completed) {
        throw new Error('Generation upload authorization expired before completion');
      }
    } catch (error) {
      await releaseGenerationUploadSlot({
        intentId: authorizedIntent,
        slotId,
      }).catch(() => undefined);
      throw error;
    }

    return Response.json({
      url: result.url,
      key: result.key,
      provider: result.provider,
    });
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return Response.json(
        { error: 'Upload request exceeds the 100 MB video limit' },
        { status: 413 }
      );
    }
    console.error('workspace upload failed:', error);
    return Response.json(
      { error: error instanceof Error ? error.message : 'File upload failed' },
      { status: 400 }
    );
  }
}

export const Route = createFileRoute('/api/storage/upload')({
  server: { handlers: { POST } },
});
