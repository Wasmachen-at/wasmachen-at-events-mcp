import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadOAuth(env: Record<string, string> = {}) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) process.env[k] = v;
  return import('../src/oauth.js');
}

const originalEnv = { ...process.env };

afterEach(() => {
  process.env = { ...originalEnv };
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('protected resource metadata', () => {
  it('names this MCP endpoint and the website as issuer', async () => {
    const oauth = await loadOAuth({
      MCP_PUBLIC_URL: 'https://mcp-api.wasmachen.de/mcp/',
      PUBLIC_SITE_URL: 'https://wasmachen.de',
    });
    expect(oauth.protectedResourceMetadata()).toMatchObject({
      resource: 'https://mcp-api.wasmachen.de/mcp',
      authorization_servers: ['https://wasmachen.de'],
      scopes_supported: ['events'],
    });
    expect(oauth.resourceMetadataUrl()).toBe(
      'https://mcp-api.wasmachen.de/.well-known/oauth-protected-resource/mcp',
    );
    expect(oauth.wwwAuthenticate('invalid_token', 'Sign "in"')).toBe(
      'Bearer error="invalid_token", error_description="Sign in", ' +
        'resource_metadata="https://mcp-api.wasmachen.de/.well-known/oauth-protected-resource/mcp", scope="events"',
    );
  });
});

describe('callsProtectedTool', () => {
  it('spots personal tool calls, single or batched', async () => {
    const { callsProtectedTool } = await loadOAuth();
    const call = (name: string) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name } });
    expect(callsProtectedTool(call('get-my-saved-events'))).toBe(true);
    expect(callsProtectedTool([call('search-events'), call('save-event')])).toBe(true);
    expect(callsProtectedTool(call('search-events'))).toBe(false);
    expect(callsProtectedTool({ method: 'tools/list' })).toBe(false);
    expect(callsProtectedTool({ method: 'initialize' })).toBe(false);
    expect(callsProtectedTool(null)).toBe(false);
  });
});

describe('checkBearer', () => {
  it('asks the backend once and caches a valid answer', async () => {
    const oauth = await loadOAuth({ WASMACHEN_API_URL: 'https://api.example' });
    const fetchSpy = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchSpy);
    expect(await oauth.checkBearer('wmo_at_good')).toBe('valid');
    expect(await oauth.checkBearer('wmo_at_good')).toBe('valid');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe('https://api.example/api/mcp-api-keys/validate');
    expect(fetchSpy.mock.calls[0][1].headers.authorization).toBe('Bearer wmo_at_good');
    expect(oauth.isRecentlyValidBearer('wmo_at_good')).toBe(true);
  });

  it('reports refused and unreachable separately, without caching', async () => {
    const oauth = await loadOAuth();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 401 }));
    expect(await oauth.checkBearer('wmo_at_expired')).toBe('invalid');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 502 }));
    expect(await oauth.checkBearer('wmo_at_x')).toBe('unavailable');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
    expect(await oauth.checkBearer('wmo_at_x')).toBe('unavailable');
    expect(oauth.isRecentlyValidBearer('wmo_at_expired')).toBe(false);
  });
});
