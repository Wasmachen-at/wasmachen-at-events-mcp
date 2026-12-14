import { createHash } from 'node:crypto';
import { config } from './config.js';
import { callerHeaders } from './api-client.js';

/**
 * Sign-in with a wasmachen account (OAuth 2.1, MCP authorization spec).
 *
 * This server is the protected resource; the website is the authorization
 * server. Search stays open to everyone ("lazy authentication"): only the
 * personal tools below need a signed-in user, and a call to one of them
 * without a token is answered with HTTP 401 + `WWW-Authenticate` before the
 * MCP SDK runs. That 401 is what makes Claude/ChatGPT show their Connect
 * button and retry the call with a token afterwards.
 *
 * Any bearer the client does send (an OAuth token or a `wm_` API key) is
 * checked against the backend first, so an expired token is a 401 too and the
 * client refreshes it, instead of a tool error the model can't act on.
 */

/** Tools that act on the signed-in user's own data. */
export const PROTECTED_TOOLS = new Set(['get-my-saved-events', 'save-event', 'unsave-event']);

export const OAUTH_SCOPE = 'events';

export function resourceMetadataUrl(): string {
  const url = new URL(config.publicUrl);
  return `${url.origin}/.well-known/oauth-protected-resource${url.pathname === '/' ? '' : url.pathname}`;
}

/** RFC 9728 protected resource metadata. */
export function protectedResourceMetadata() {
  return {
    resource: config.publicUrl,
    authorization_servers: [config.oauthIssuer],
    scopes_supported: [OAUTH_SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'wasmachen.at events',
    resource_documentation: `${config.siteUrl}/user/dev`,
  };
}

export function wwwAuthenticate(error: 'invalid_token', description: string): string {
  const escape = (value: string) => value.replace(/["\\]/g, '');
  return (
    `Bearer error="${error}", error_description="${escape(description)}", ` +
    `resource_metadata="${resourceMetadataUrl()}", scope="${OAUTH_SCOPE}"`
  );
}

/** Whether a JSON-RPC body (single or batch) calls one of the protected tools. */
export function callsProtectedTool(body: unknown): boolean {
  const messages = Array.isArray(body) ? body : [body];
  return messages.some((message) => {
    if (!message || typeof message !== 'object') return false;
    const { method, params } = message as { method?: unknown; params?: { name?: unknown } };
    return (
      method === 'tools/call' &&
      typeof params?.name === 'string' &&
      PROTECTED_TOOLS.has(params.name)
    );
  });
}

export type BearerCheck = 'valid' | 'invalid' | 'unavailable';

/**
 * Valid bearers seen in the last minute, by SHA-256. Only positive answers are
 * cached: a refreshed token is a new string anyway, and a revoked one stops
 * working at the latest a minute later here (the backend refuses it at once
 * for every tool call).
 */
const VALID_TTL_MS = 60 * 1000;
const MAX_CACHE = 5000;
const validBearers = new Map<string, number>();

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Test hook. */
export function clearBearerCache(): void {
  validBearers.clear();
}

export function isRecentlyValidBearer(bearer?: string): boolean {
  if (!bearer) return false;
  const expires = validBearers.get(digest(bearer));
  return expires !== undefined && expires > Date.now();
}

/** Asks the backend whether an API key or OAuth token is valid for this server. */
export async function checkBearer(bearer: string): Promise<BearerCheck> {
  if (isRecentlyValidBearer(bearer)) return 'valid';
  try {
    const response = await fetch(`${config.apiUrl}/api/mcp-api-keys/validate`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${bearer}`,
        ...callerHeaders(),
      },
      signal: AbortSignal.timeout(config.upstreamTimeoutMs),
    });
    if (response.ok) {
      if (validBearers.size >= MAX_CACHE) validBearers.clear();
      validBearers.set(digest(bearer), Date.now() + VALID_TTL_MS);
      return 'valid';
    }
    if (response.status === 401 || response.status === 403) return 'invalid';
    return 'unavailable';
  } catch {
    return 'unavailable';
  }
}
