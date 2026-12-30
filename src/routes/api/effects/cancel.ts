import { createFileRoute } from '@tanstack/react-router';
import { cancelGenerationJob } from '@/core/effects/canvas-job-control';
import { noteGenerationRead } from '@/core/effects/generation-reads';
import {
  MAX_WORKSPACE_JSON_REQUEST_BYTES,
  readRequestJsonWithLimit,
  RequestBodyTooLargeError,
} from '@/lib/request-body-limit';
import { validateTrustedWorkspaceJsonMutation } from '@/lib/trusted-local-request';

async function POST({ request }: { request: Request }) {
  const trust = validateTrustedWorkspaceJsonMutation(request);
  if (!trust.ok) {
    return Response.json({ error: trust.message }, { status: trust.status });
  }
  try {
    const { projectId, wmTaskId } = await readRequestJsonWithLimit<{
      projectId?: string;
      wmTaskId?: string;
    }>(request, MAX_WORKSPACE_JSON_REQUEST_BYTES);
    if (!projectId || !wmTaskId) {
      return Response.json(
        { error: 'A project and a task are required.' },
        { status: 400 }
      );
    }
    // The page writes the card of a job it cancels.
    noteGenerationRead(wmTaskId);
    const result = await cancelGenerationJob({ projectId, wmTaskId });
    if (!result.ok) {
      return Response.json({ error: result.error }, { status: result.httpStatus });
    }
    return Response.json({ status: result.status, error: result.error });
  } catch (error) {
    console.error('effects.cancel error:', error);
    return Response.json(
      { error: error instanceof Error ? error.message : 'Cancel failed.' },
      { status: error instanceof RequestBodyTooLargeError ? 413 : 502 }
    );
  }
}

export const Route = createFileRoute('/api/effects/cancel')({
  server: { handlers: { POST } },
});
