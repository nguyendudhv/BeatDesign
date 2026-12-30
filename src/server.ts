import handler from '@tanstack/react-start/server-entry';
import { createFirstRequestTask } from './core/effects/first-request-task';
import { isTrustedWorkspaceHost } from './lib/trusted-workspace-host';

import { getWwwRedirectLocation } from './lib/canonical-url';
import { normalizeProjectAssetMediaRequest } from './lib/project-asset-media-request';
import { paraglideMiddleware } from './paraglide/server.js';

// Jobs outlive the server process that submitted them. This only reads their
// state from the provider; it never submits anything.
const resumeGenerationsOnce = createFirstRequestTask(
  'resuming unfinished generations',
  async () => {
    const { resumeUnfinishedGenerations } = await import(
      './core/effects/server-poller'
    );
    await resumeUnfinishedGenerations();
  }
);

// Nodes queued for generation are sent from here, with or without a browser.
const startGenerationQueueOnce = createFirstRequestTask(
  'starting the generation queue',
  async () => {
    const { getCanvasQueueWorker } = await import(
      './core/server-queue/worker'
    );
    getCanvasQueueWorker();
  }
);

// Custom server entry — wraps every request in Paraglide's middleware so
// getLocale() resolves per-request (AsyncLocalStorage) during SSR.
export default {
  async fetch(req: Request): Promise<Response> {
    if (!isTrustedWorkspaceHost(req)) return new Response('Untrusted workspace host.', {status:403});
    resumeGenerationsOnce();
    startGenerationQueueOnce();
    const redirectLocation = getWwwRedirectLocation(req.url);
    if (redirectLocation) {
      return new Response(null, {
        status: 301,
        headers: {
          Location: redirectLocation,
        },
      });
    }

    const routedRequest = normalizeProjectAssetMediaRequest(req);
    return paraglideMiddleware(routedRequest, () => handler.fetch(routedRequest));
  },
};
