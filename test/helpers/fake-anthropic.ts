/**
 * A scripted stand-in for the Anthropic Messages and Models APIs on 127.0.0.1, for unit tests of
 * the provider adapter and for e2e (the app reaches it through `FLOWTALLY_AI_BASE_URL`, honoured
 * only in unpackaged test runs). It never sees a real key.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export const FAKE_MODELS = [
  { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5' },
];

/** The key tests use (any other non-empty key is refused with 401 unless `acceptAnyKey`). */
export const FAKE_KEY = 'test-key-not-real';

export interface FakeUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

export type FakeBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'thinking'; thinking: string; signature: string };

export type FakeReply =
  | {
      content: FakeBlock[];
      stop_reason?: 'end_turn' | 'tool_use' | 'max_tokens' | 'refusal' | 'pause_turn';
      usage?: FakeUsage;
      model?: string;
    }
  | { status: number; type: string; message: string };

/** The parsed body of a `POST /v1/messages` request. */
export interface MessagesBody {
  model: string;
  system?: unknown;
  tools?: { name: string }[];
  messages: { role: string; content: unknown }[];
  [k: string]: unknown;
}

export interface FakeRequest {
  method: string;
  path: string;
  /** Whether an `x-api-key` header was sent (its value is never kept). */
  hasKey: boolean;
  /** The `anthropic-beta` header, if any. */
  beta?: string;
  body?: MessagesBody;
}

export type Responder = (body: MessagesBody, call: number) => FakeReply;

export interface FakeAnthropicOptions {
  respond?: Responder;
  acceptAnyKey?: boolean;
}

export interface FakeAnthropic {
  /** Base URL to give the SDK (`http://127.0.0.1:<port>`). */
  readonly url: string;
  readonly requests: FakeRequest[];
  /** Replaces the Messages responder (the call counter restarts). */
  setResponder(respond: Responder): void;
  close(): Promise<void>;
}

export const text = (t: string): FakeBlock => ({ type: 'text', text: t });
export const toolUse = (id: string, name: string, input: unknown): FakeBlock => ({
  type: 'tool_use',
  id,
  name,
  input,
});

const defaultResponder: Responder = () => ({ content: [text('Done.')] });

function send(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'request-id': 'req_fake' });
  res.end(JSON.stringify(body));
}

function modelObject(m: (typeof FAKE_MODELS)[number]) {
  return {
    type: 'model',
    id: m.id,
    display_name: m.display_name,
    created_at: '2026-09-01T00:00:00Z',
  };
}

export async function startFakeAnthropic(opts: FakeAnthropicOptions = {}): Promise<FakeAnthropic> {
  let respond = opts.respond ?? defaultResponder;
  let calls = 0;
  let seq = 0;
  const requests: FakeRequest[] = [];

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const key = req.headers['x-api-key'];
      const beta = req.headers['anthropic-beta'];
      const entry: FakeRequest = {
        method: req.method ?? 'GET',
        path: url.pathname,
        hasKey: typeof key === 'string' && key !== '',
        ...(typeof beta === 'string' && { beta }),
      };
      requests.push(entry);
      if (typeof key !== 'string' || (!opts.acceptAnyKey && key !== FAKE_KEY)) {
        send(res, 401, {
          type: 'error',
          error: { type: 'authentication_error', message: 'invalid x-api-key' },
        });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/models') {
        send(res, 200, {
          data: FAKE_MODELS.map(modelObject),
          has_more: false,
          first_id: FAKE_MODELS[0]!.id,
          last_id: FAKE_MODELS[FAKE_MODELS.length - 1]!.id,
        });
        return;
      }
      const one = /^\/v1\/models\/([^/]+)$/.exec(url.pathname);
      if (req.method === 'GET' && one) {
        const m = FAKE_MODELS.find((x) => x.id === decodeURIComponent(one[1]!));
        if (m) send(res, 200, modelObject(m));
        else
          send(res, 404, { type: 'error', error: { type: 'not_found_error', message: 'model' } });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v1/messages') {
        let body: MessagesBody;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as MessagesBody;
        } catch {
          send(res, 400, {
            type: 'error',
            error: { type: 'invalid_request_error', message: 'bad json' },
          });
          return;
        }
        entry.body = body;
        let reply: FakeReply;
        try {
          reply = respond(body, calls++);
        } catch (e) {
          send(res, 500, { type: 'error', error: { type: 'api_error', message: String(e) } });
          return;
        }
        if ('status' in reply) {
          send(res, reply.status, {
            type: 'error',
            error: { type: reply.type, message: reply.message },
          });
          return;
        }
        const hasTool = reply.content.some((b) => b.type === 'tool_use');
        send(res, 200, {
          id: `msg_fake_${++seq}`,
          type: 'message',
          role: 'assistant',
          model: reply.model ?? body.model,
          content: reply.content,
          stop_reason: reply.stop_reason ?? (hasTool ? 'tool_use' : 'end_turn'),
          stop_sequence: null,
          usage: {
            input_tokens: 1200,
            output_tokens: 150,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            ...reply.usage,
          },
        });
        return;
      }
      send(res, 404, { type: 'error', error: { type: 'not_found_error', message: url.pathname } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    setResponder(next) {
      respond = next;
      calls = 0;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

// ---- Reading the app's requests ----

/** Tool results the last user message carries. */
export function lastToolResults(body: MessagesBody): { tool_use_id: string; content: unknown }[] {
  const last = body.messages[body.messages.length - 1];
  if (!last || last.role !== 'user' || !Array.isArray(last.content)) return [];
  return (last.content as { type: string; tool_use_id: string; content: unknown }[]).filter(
    (b) => b.type === 'tool_result',
  );
}

/** The text of the first user message. */
export function firstUserText(body: MessagesBody): string {
  const first = body.messages[0];
  if (!first) return '';
  if (typeof first.content === 'string') return first.content;
  return (first.content as { type: string; text?: string }[])
    .filter((b) => b.type === 'text')
    .map((b) => b.text ?? '')
    .join('\n');
}

/**
 * The flows a `suggest` task asks about. The task message carries them as a JSON array right
 * after a line `Flows to map:` (core/ai prompts keep that shape for this reason).
 */
export function suggestSources(
  body: MessagesBody,
): { key: string; name: string; context: string; unit: string }[] {
  const t = firstUserText(body);
  const at = t.indexOf('Flows to map:');
  if (at < 0) return [];
  const start = t.indexOf('[', at);
  if (start < 0) return [];
  let depth = 0;
  for (let i = start; i < t.length; i++) {
    const c = t[i];
    if (c === '"') {
      // Skip strings (they may hold brackets).
      for (i++; i < t.length && t[i] !== '"'; i++) if (t[i] === '\\') i++;
    } else if (c === '[') depth++;
    else if (c === ']' && --depth === 0) {
      return JSON.parse(t.slice(start, i + 1)) as ReturnType<typeof suggestSources>;
    }
  }
  return [];
}
