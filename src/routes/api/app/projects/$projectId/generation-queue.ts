import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';

import { getActiveProject } from '@/core/projects/projects';
import { getCanvasQueueWorker } from '@/core/server-queue/worker';
import {
  MAX_WORKSPACE_JSON_REQUEST_BYTES,
  readRequestJsonWithLimit,
  RequestBodyTooLargeError,
} from '@/lib/request-body-limit';
import { validateTrustedWorkspaceJsonMutation } from '@/lib/trusted-local-request';

const cardId = z.string().trim().min(1).max(200);
const addSchema = z.object({
  cardIds: z.array(cardId).min(1).max(2000),
  requestedCardId: cardId.optional(),
});
const removeSchema = z.object({
  cardIds: z.array(cardId).max(2000).optional(),
});

type Params = { projectId: string };

const notFound = () =>
  Response.json({ error: 'Project not found' }, { status: 404 });

/** A trusted, well-formed body for an active project, or the refusal. */
async function readMutation<T>(
  request: Request,
  projectId: string,
  schema: z.ZodType<T>
): Promise<{ body: T } | { refusal: Response }> {
  const trust = validateTrustedWorkspaceJsonMutation(request);
  if (!trust.ok) {
    return {
      refusal: Response.json(
        { error: trust.message },
        { status: trust.status }
      ),
    };
  }
  let payload: unknown;
  try {
    payload = await readRequestJsonWithLimit(
      request,
      MAX_WORKSPACE_JSON_REQUEST_BYTES
    );
  } catch (error) {
    const isTooLarge = error instanceof RequestBodyTooLargeError;
    return {
      refusal: Response.json(
        { error: isTooLarge ? 'Request body is too large' : 'Invalid JSON' },
        { status: isTooLarge ? 413 : 400 }
      ),
    };
  }
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    return {
      refusal: Response.json(
        { error: 'Invalid queue request.' },
        { status: 400 }
      ),
    };
  }
  if (!(await getActiveProject({ projectId }))) {
    return { refusal: notFound() };
  }
  return { body: parsed.data };
}

async function GET({ params }: { params: Params }) {
  if (!(await getActiveProject({ projectId: params.projectId }))) {
    return notFound();
  }
  const items = await getCanvasQueueWorker().list(params.projectId);
  return Response.json({ items }, { headers: { 'cache-control': 'no-store' } });
}

async function POST({
  request,
  params,
}: {
  request: Request;
  params: Params;
}) {
  const read = await readMutation(request, params.projectId, addSchema);
  if ('refusal' in read) return read.refusal;
  const cardIds = await getCanvasQueueWorker().enqueue({
    projectId: params.projectId,
    ...read.body,
  });
  return Response.json({ cardIds });
}

async function DELETE({
  request,
  params,
}: {
  request: Request;
  params: Params;
}) {
  const read = await readMutation(request, params.projectId, removeSchema);
  if ('refusal' in read) return read.refusal;
  const cardIds = await getCanvasQueueWorker().remove({
    projectId: params.projectId,
    ...read.body,
  });
  return Response.json({ cardIds });
}

export const Route = createFileRoute(
  '/api/app/projects/$projectId/generation-queue'
)({
  server: { handlers: { GET, POST, DELETE } },
});
