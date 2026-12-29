import { createFileRoute } from '@tanstack/react-router';

import { GenwayApiError, genwayRequest } from '@/core/adapters/genway-client';
import { DEFAULT_GENWAY_BASE_URL } from '@/core/beatcanvas/providers/provider-config';
import { maskApiKeyPreview } from '@/lib/mask-api-key';
import {
  MAX_WORKSPACE_JSON_REQUEST_BYTES,
  readRequestJsonWithLimit,
  RequestBodyTooLargeError,
} from '@/lib/request-body-limit';
import { respData, respErr } from '@/lib/resp';
import { validateTrustedLocalJsonMutation } from '@/lib/trusted-local-request';
import { getConfig, saveConfigs } from '@/modules/config/service';

const CONNECTION_TEST_TIMEOUT_MS = 15_000;
/** Printable ASCII without spaces: the only characters a header token can carry. */
const API_KEY_PATTERN = /^[\x21-\x7e]{1,512}$/;

/**
 * Workspace-level Genway configuration. The endpoint is fixed, so a local user
 * only has to paste an API key.
 */
async function GET() {
  try {
    const apiKey = (await getConfig('GENWAY_API_KEY')) || '';

    return respData({
      baseUrl: DEFAULT_GENWAY_BASE_URL,
      apiKeyConfigured: Boolean(apiKey),
      apiKeyPreview: apiKey ? maskApiKeyPreview(apiKey) : '',
    });
  } catch {
    return respErr('Internal error', 500);
  }
}

async function POST({ request }: { request: Request }) {
  try {
    const trust = validateTrustedLocalJsonMutation(request);
    if (!trust.ok) {
      return respErr(trust.message, trust.status);
    }
    const body = await readRequestJsonWithLimit<{ apiKey?: unknown }>(
      request,
      MAX_WORKSPACE_JSON_REQUEST_BYTES
    ).catch((error) => {
      if (error instanceof RequestBodyTooLargeError) throw error;
      return null;
    });
    if (!body || typeof body !== 'object') return respErr('Invalid body');

    const submittedKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    const apiKey = submittedKey || (await getConfig('GENWAY_API_KEY')) || '';
    if (!apiKey) return respErr('Genway API key is required', 400);
    if (!API_KEY_PATTERN.test(apiKey)) {
      return respErr('Genway API key contains unsupported characters', 400);
    }

    try {
      await genwayRequest({
        apiKey,
        path: '/v1/me',
        timeoutMs: CONNECTION_TEST_TIMEOUT_MS,
      });
    } catch (error) {
      return respErr(
        error instanceof GenwayApiError && error.status === 401
          ? 'Genway did not accept this API key'
          : 'Genway connection test failed. Try again.',
        400
      );
    }

    if (submittedKey) await saveConfigs({ GENWAY_API_KEY: submittedKey });
    return respData({
      ok: true,
      connected: true,
      apiKeyPreview: maskApiKeyPreview(apiKey),
    });
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return respErr('Request body is too large', 413);
    }
    return respErr('Internal error', 500);
  }
}

export const Route = createFileRoute('/api/config/genway')({
  server: {
    handlers: { GET, POST },
  },
});
