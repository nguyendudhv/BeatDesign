import { createFileRoute } from '@tanstack/react-router';
import { noteGenerationRead } from '@/core/effects/generation-reads';
import { getGenerationById } from '@/core/effects/record-generation';
import { getUnavailableProviderError } from '@/core/effects/generation-sync';
import { startBackendPollingForGeneration } from '@/core/effects/server-poller';

async function GET({ request }: { request: Request }) {
  const params = new URL(request.url).searchParams;
  const wmTaskId = params.get('wmTaskId');
  if (!wmTaskId) {
    return Response.json({ error: 'Missing wmTaskId' }, { status: 400 });
  }
  noteGenerationRead(wmTaskId);
  try {
    const generation = await getGenerationById({ id: wmTaskId });
    if (!generation) return Response.json({ error: 'Task not found' }, { status: 404 });
    if (generation.status === 'pending' || generation.status === 'processing') {
      const unavailableError = await getUnavailableProviderError(generation);
      if (unavailableError) {
        return Response.json({ error: unavailableError }, { status: 410 });
      }
      startBackendPollingForGeneration({ wmTaskId, effectId: generation.effectId });
    }
    return Response.json({
      success: generation.status === 'succeeded',
      wmTaskId,
      status: generation.status,
      output: generation.output,
      error: generation.status === 'failed' ? generation.error ?? 'Generation failed.' : null,
    });
  } catch (cause) {
    console.error('effects.status error:', cause);
    return Response.json({ error: 'Failed to query task status.' }, { status: 500 });
  }
}

export const Route = createFileRoute('/api/effects/status')({
  server: { handlers: { GET } },
});
