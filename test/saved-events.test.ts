import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

async function connect(apiKey?: string) {
  vi.resetModules();
  process.env.WASMACHEN_API_URL = 'https://api.example';
  process.env.PUBLIC_SITE_URL = 'https://wasmachen.at';
  const { buildMcpServer } = await import('../src/server.js');
  const server = buildMcpServer({ apiKey });
  const client = new Client({ name: 'test', version: '1.0.0' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}

const json = (status: number, body: unknown) => ({
  ok: status < 400,
  status,
  statusText: 'x',
  json: async () => body,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('saved events tools', () => {
  it('lists the user’s saved events with their token', async () => {
    const fetchSpy = vi.fn(async (url: string) => {
      if (url.endsWith('/api/mcp-api-keys/authorize')) return json(200, { authorized: true });
      if (url.endsWith('/api/mcp-api-keys/usage')) return json(200, { ok: true });
      if (url.includes('/api/mcp-account/saved-events?page=0&limit=20')) {
        return json(200, {
          items: [
            {
              _id: '6b2055eb0069c9dc047fa942',
              name: 'Winterzauber',
              slug: 'winterzauber',
              startDateTime: '2026-12-20T17:00:00.000Z',
              venue: { name: 'Rathausplatz', address: { city: 'Wien' } },
            },
          ],
          total: 1,
          page: 0,
          limit: 20,
        });
      }
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchSpy);
    const client = await connect('wmo_at_token');
    const result: any = await client.callTool({ name: 'get-my-saved-events', arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.events[0]).toMatchObject({
      name: 'Winterzauber',
      url: 'https://wasmachen.at/event/winterzauber',
      city: 'Wien',
    });
    const accountCall = fetchSpy.mock.calls.find(([url]) => url.includes('/mcp-account/'));
    expect((accountCall as any)[1].headers.authorization).toBe('Bearer wmo_at_token');
  });

  it('asks to sign in when there is no account (stdio without key)', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const client = await connect(undefined);
    const result: any = await client.callTool({
      name: 'save-event',
      arguments: { eventId: '6b2055eb0069c9dc047fa942' },
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('signing in');
  });

  it('passes a backend 404 on as a readable error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.includes('/mcp-account/')
          ? json(404, { message: 'Event not found' })
          : json(200, { authorized: true }),
      ),
    );
    const client = await connect('wmo_at_token');
    const result: any = await client.callTool({
      name: 'save-event',
      arguments: { eventId: '6b2055eb0069c9dc047fa942' },
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe('Event not found');
  });
});
