import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runInNewContext } from 'node:vm';
import { MailMeow } from '../../src';

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const payload = { from: 'a@b.co', to: 'c@d.co', subject: 's', text: 't', replyTo: 'r@d.co' };
const boom = { statusCode: 500, name: 'application_error', message: 'boom' };

function setup(...responses: Array<Response | Error>) {
  const queue = [...responses];
  const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
    const next = queue.shift();
    if (!next) throw new Error('no more stubbed responses');
    if (next instanceof Error) throw next;
    return next;
  });
  return { fetchMock, meow: new MailMeow('mm_test_k', { baseUrl: 'http://api.test/', fetch: fetchMock as unknown as typeof fetch }) };
}
const droppedBody = (status: number, headers: Record<string, string> = {}) =>
  Object.assign(json(status, {}, headers), { text: () => Promise.reject(new TypeError('terminated')) });
const keyOf = (c: unknown[]) => ((c[1] as RequestInit).headers as Record<string, string>)['Idempotency-Key'];

describe('construction', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });
  it('needs a key', () => {
    delete process.env.MAILMEOW_API_KEY;
    expect(() => new MailMeow()).toThrow('Missing API key');
  });
  it('reads MAILMEOW_API_KEY and MAILMEOW_BASE_URL', async () => {
    process.env.MAILMEOW_API_KEY = 'mm_test_env';
    process.env.MAILMEOW_BASE_URL = 'http://env.test';
    const fetchMock = vi.fn(async () => json(200, { id: 'x' }));
    const meow = new MailMeow(undefined, { fetch: fetchMock as unknown as typeof fetch });
    await meow.emails.get('abc');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://env.test/emails/abc');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer mm_test_env');
  });
});

describe('send', () => {
  it('sends snake_case and returns { data, error, headers }', async () => {
    const { fetchMock, meow } = setup(json(200, { id: 'e1' }, { 'x-test': '1' }));
    const res = await meow.emails.send(payload);
    expect(res.data).toEqual({ id: 'e1' });
    expect(res.error).toBeNull();
    expect(res.headers?.['x-test']).toBe('1');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://api.test/emails');
    expect(JSON.parse(init.body as string)).toEqual({ from: 'a@b.co', to: 'c@d.co', subject: 's', text: 't', reply_to: 'r@d.co' });
  });
  it('sends attachment bytes as base64 with snake_case fields, and strings as given', async () => {
    const { fetchMock, meow } = setup(json(200, { id: 'e1' }));
    const bytes = new Uint8Array([0, 255, 10, 13, 37]);
    await meow.emails.send({
      ...payload,
      attachments: [
        { filename: 'a.bin', content: Buffer.from(bytes) },
        { filename: 'b.bin', content: bytes.buffer },
        { filename: 'logo.png', content: 'aGk=', contentType: 'image/png', contentId: 'logo' },
      ],
    });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const b64 = Buffer.from(bytes).toString('base64');
    expect(JSON.parse(init.body as string).attachments).toEqual([
      { filename: 'a.bin', content: b64 },
      { filename: 'b.bin', content: b64 },
      { filename: 'logo.png', content: 'aGk=', content_type: 'image/png', content_id: 'logo' },
    ]);
  });

  it('reads an ArrayBuffer from another realm and a Buffer slice with a byte offset', async () => {
    const { fetchMock, meow } = setup(json(200, { id: 'e1' }));
    const foreign = runInNewContext('new ArrayBuffer(3)') as ArrayBuffer;
    expect(foreign instanceof ArrayBuffer).toBe(false);
    new Uint8Array(foreign).set([1, 2, 3]);
    const slice = Buffer.from([9, 9, 4, 5, 6, 9]).subarray(2, 5);
    await meow.emails.send({
      ...payload,
      attachments: [
        { filename: 'a.bin', content: foreign },
        { filename: 'b.bin', content: slice },
      ],
    });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string).attachments).toEqual([
      { filename: 'a.bin', content: Buffer.from([1, 2, 3]).toString('base64') },
      { filename: 'b.bin', content: Buffer.from([4, 5, 6]).toString('base64') },
    ]);
  });

  it('adds an Idempotency-Key when none is given, and uses the caller key when given', async () => {
    const { fetchMock, meow } = setup(json(200, { id: 'a' }), json(200, { id: 'b' }), json(200, { id: 'c' }));
    await meow.emails.send(payload);
    await meow.emails.send(payload);
    await meow.emails.send(payload, { idempotencyKey: 'mine' });
    const keys = fetchMock.mock.calls.map(keyOf);
    expect(keys[0]).toBeTruthy();
    expect(keys[0]).not.toBe(keys[1]);
    expect(keys[2]).toBe('mine');
  });
  it('returns API errors instead of throwing', async () => {
    const e = { statusCode: 422, name: 'validation_error', message: 'The `scheduled_at` field is not supported yet.' };
    const { fetchMock, meow } = setup(json(422, e));
    const res = await meow.emails.send({ ...payload, scheduled_at: '2026-12-01T00:00:00Z' } as never);
    expect(res).toMatchObject({ data: null, error: e });
    expect(JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string)).toHaveProperty('scheduled_at');
  });
  it('turns a non-JSON error body into application_error', async () => {
    const { meow } = setup(new Response('<html>bad gateway</html>', { status: 400 }));
    const res = await meow.emails.get('x');
    expect(res.error).toMatchObject({ statusCode: 400, name: 'application_error' });
  });
});

describe('retries', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('retries 5xx and 429 with the same key, then succeeds', async () => {
    const { fetchMock, meow } = setup(json(500, boom), json(429, { statusCode: 429, name: 'rate_limit_exceeded', message: 'slow' }, { 'retry-after': '2' }), json(200, { id: 'ok' }));
    const p = meow.emails.send(payload);
    await vi.advanceTimersByTimeAsync(500);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect((await p).data).toEqual({ id: 'ok' });
    const keys = fetchMock.mock.calls.map(keyOf);
    expect(new Set(keys).size).toBe(1);
  });
  it('retries network errors, and gives up after 2 retries with an error result', async () => {
    const { fetchMock, meow } = setup(new TypeError('fetch failed'), new TypeError('fetch failed'), new TypeError('fetch failed'));
    const p = meow.emails.send(payload);
    await vi.advanceTimersByTimeAsync(10_000);
    const res = await p;
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(res).toMatchObject({ data: null, error: { name: 'application_error', statusCode: null }, headers: null });
  });
  it('retries with the same key when the connection drops while the body is read, then succeeds', async () => {
    const { fetchMock, meow } = setup(droppedBody(200), json(200, { id: 'ok' }));
    const p = meow.emails.send(payload);
    await vi.advanceTimersByTimeAsync(499);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toMatchObject({ data: { id: 'ok' }, error: null });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const keys = fetchMock.mock.calls.map(keyOf);
    expect(keys[0]).toBeTruthy();
    expect(new Set(keys).size).toBe(1);
  });
  it('gives up with the network error result when the body read fails on every try', async () => {
    const { fetchMock, meow } = setup(droppedBody(200), droppedBody(200), droppedBody(200));
    const p = meow.emails.send(payload);
    await vi.advanceTimersByTimeAsync(1499);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toEqual({
      data: null,
      error: { statusCode: null, name: 'application_error', message: 'Unable to fetch data. The request could not be resolved.' },
      headers: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const keys = fetchMock.mock.calls.map(keyOf);
    expect(keys[0]).toBeTruthy();
    expect(new Set(keys).size).toBe(1);
  });
  it('still waits for retry-after when the body of a 429 cannot be read', async () => {
    const { fetchMock, meow } = setup(droppedBody(429, { 'retry-after': '2' }), json(200, { id: 'ok' }));
    const p = meow.emails.send(payload);
    await vi.advanceTimersByTimeAsync(1999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect((await p).data).toEqual({ id: 'ok' });
  });
  it('returns the last 5xx error after 2 retries', async () => {
    const { fetchMock, meow } = setup(json(500, boom), json(500, boom), json(500, boom));
    const p = meow.emails.get('x');
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await p).error).toMatchObject({ name: 'application_error', statusCode: 500 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
  it('does not retry other 4xx', async () => {
    const { fetchMock, meow } = setup(json(409, { statusCode: 409, name: 'invalid_idempotent_request', message: 'm' }));
    const res = await meow.emails.send(payload);
    expect(res.error?.name).toBe('invalid_idempotent_request');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('list', () => {
  it('builds the query string', async () => {
    const { fetchMock, meow } = setup(json(200, { object: 'list', has_more: false, data: [] }), json(200, { object: 'list', has_more: false, data: [] }));
    await meow.emails.list();
    await meow.emails.list({ limit: 2, after: 'abc' });
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['http://api.test/emails', 'http://api.test/emails?limit=2&after=abc']);
  });
});
