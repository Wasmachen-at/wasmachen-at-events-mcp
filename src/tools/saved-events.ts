import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import {
  BackendError,
  getSavedEvents,
  saveEvent,
  unsaveEvent,
} from '../api-client.js';
import { mapFullEventToSummary, summarizeEventsAsText } from '../mappers.js';
import type { EventSummary } from '../mappers.js';
import { eventSummarySchema } from './search-events.js';
import {
  authorize,
  rateLimitedResult,
  recordUsage,
  unauthorizedResult,
  type AuthContext,
} from '../auth.js';

/**
 * The signed-in user's saved events ("Favoriten" on wasmachen.at). These tools
 * need the user's account: over HTTP the server answers a call without a token
 * with 401, which makes Claude/ChatGPT ask the user to sign in (see oauth.ts);
 * over stdio they need a personal WASMACHEN_MCP_API_KEY.
 */

const EVENT_ID = z
  .string()
  .regex(/^[a-f0-9]{24}$/i, 'Use the event id from a search-events or get-event result')
  .describe('The event `id` from search-events, get-event, nearby-events or trending-events');

function errorResult(text: string) {
  return {
    content: [{ type: 'text' as const, text }],
    structuredContent: { events: [] },
    isError: true,
  };
}

function signInResult() {
  return errorResult(
    'This needs the user’s wasmachen.at account. Ask them to connect this server by ' +
      'signing in (Claude/ChatGPT show a Connect button), or to add their personal ' +
      'API key from wasmachen.at → Profile → AI assistants.',
  );
}

function describeFailure(error: unknown, tool: string) {
  if (error instanceof BackendError) {
    if (error.status === 401 || error.status === 403) return signInResult();
    if (error.status === 404) return errorResult(error.message || 'Not found.');
    if (error.status === 429) return rateLimitedResult();
  }
  console.error(`${tool}: backend request failed`, error);
  return errorResult('wasmachen.at is not reachable right now. Please try again.');
}

export function registerSavedEventsTools(server: McpServer, context: AuthContext = {}): void {
  const guard = async () => {
    if (!context.apiKey) return signInResult();
    const auth = await authorize(context.apiKey);
    if (!auth.ok) {
      return auth.rateLimited ? rateLimitedResult(auth.retryAfter) : unauthorizedResult();
    }
    return null;
  };

  server.registerTool(
    'get-my-saved-events',
    {
      title: 'My saved events',
      description:
        'List the events the signed-in user saved (liked) on wasmachen.at, newest ' +
        'first. Needs the user to be signed in with their wasmachen.at account.',
      inputSchema: {
        page: z.number().int().min(0).max(100).optional().describe('Page, from 0'),
        limit: z.number().int().min(1).max(48).optional().describe('Events per page (default 20)'),
      },
      outputSchema: {
        events: z.array(eventSummarySchema),
        total: z.number().optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ page, limit }: { page?: number; limit?: number }) => {
      const refused = await guard();
      if (refused) return refused;
      try {
        const result = await getSavedEvents(context.apiKey as string, page ?? 0, limit ?? 20);
        const events = result.items
          .map((item) => mapFullEventToSummary(item))
          .filter((event): event is EventSummary => event !== null);
        recordUsage(context.apiKey, 'get-my-saved-events', events.length);
        const text = events.length
          ? `${summarizeEventsAsText(events)}\n(${result.total} saved in total)`
          : 'The user has no saved events yet.';
        return {
          content: [{ type: 'text' as const, text }],
          structuredContent: { events, total: result.total },
        };
      } catch (error) {
        return describeFailure(error, 'get-my-saved-events');
      }
    },
  );

  server.registerTool(
    'save-event',
    {
      title: 'Save an event',
      description:
        'Save (like) an event to the signed-in user’s wasmachen.at favourites, so it ' +
        'shows in their saved events on the website and app and they get reminders. ' +
        'Only do this when the user asks for it.',
      inputSchema: { eventId: EVENT_ID },
      annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ eventId }: { eventId: string }) => {
      const refused = await guard();
      if (refused) return refused;
      try {
        await saveEvent(context.apiKey as string, eventId);
        recordUsage(context.apiKey, 'save-event', 1);
        return {
          content: [{ type: 'text' as const, text: 'Saved to the user’s favourites.' }],
        };
      } catch (error) {
        return describeFailure(error, 'save-event');
      }
    },
  );

  server.registerTool(
    'unsave-event',
    {
      title: 'Remove a saved event',
      description:
        'Remove an event from the signed-in user’s wasmachen.at favourites. Only do ' +
        'this when the user asks for it.',
      inputSchema: { eventId: EVENT_ID },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ eventId }: { eventId: string }) => {
      const refused = await guard();
      if (refused) return refused;
      try {
        await unsaveEvent(context.apiKey as string, eventId);
        recordUsage(context.apiKey, 'unsave-event', 1);
        return {
          content: [{ type: 'text' as const, text: 'Removed from the user’s favourites.' }],
        };
      } catch (error) {
        return describeFailure(error, 'unsave-event');
      }
    },
  );
}
