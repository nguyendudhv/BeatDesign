import { createFileRoute } from '@tanstack/react-router';

import { duplicateProject } from '@/core/projects/duplicate-project';
import {
  MAX_WORKSPACE_JSON_REQUEST_BYTES,
  readRequestJsonWithLimit,
  RequestBodyTooLargeError,
} from '@/lib/request-body-limit';
import { validateTrustedWorkspaceJsonMutation } from '@/lib/trusted-local-request';

async function POST({
  request,
  params,
}: {
  request: Request;
  params: { projectId: string };
}) {
  const trust = validateTrustedWorkspaceJsonMutation(request);
  if (!trust.ok) {
    return Response.json({ error: trust.message }, { status: trust.status });
  }

  let payload: { name?: unknown } | null = null;
  try {
    payload = await readRequestJsonWithLimit<{ name?: unknown }>(
      request,
      MAX_WORKSPACE_JSON_REQUEST_BYTES
    );
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return Response.json({ error: 'Request body is too large' }, { status: 413 });
    }
    return Response.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  try {
    const copy = await duplicateProject({
      projectId: params.projectId,
      name: typeof payload?.name === 'string' ? payload.name : '',
    });
    return copy
      ? Response.json(copy)
      : Response.json({ error: 'Project not found' }, { status: 404 });
  } catch (error) {
    console.error('project duplication failed:', error);
    return Response.json({ error: 'Project could not be copied' }, { status: 500 });
  }
}

export const Route = createFileRoute('/api/app/projects/$projectId/duplicate')({
  server: {
    handlers: { POST },
  },
});
