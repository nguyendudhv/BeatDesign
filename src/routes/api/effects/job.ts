import { createFileRoute } from '@tanstack/react-router';
import { findCanvasJob } from '@/core/effects/canvas-job-control';

const readDate = (value: string | null) => {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

async function GET({ request }: { request: Request }) {
  const params = new URL(request.url).searchParams;
  const projectId = params.get('projectId');
  const sourceCardId = params.get('sourceCardId');
  const since = readDate(params.get('since'));
  const until = readDate(params.get('until'));
  if (!projectId || !sourceCardId || !since || until === null) {
    return Response.json(
      { error: 'A project, a node and a start time are required.' },
      { status: 400 }
    );
  }
  try {
    const job = await findCanvasJob({ projectId, sourceCardId, since, until });
    return Response.json({ job });
  } catch (cause) {
    console.error('effects.job error:', cause);
    return Response.json({ error: 'Failed to look up the job.' }, { status: 500 });
  }
}

export const Route = createFileRoute('/api/effects/job')({
  server: { handlers: { GET } },
});
