import { loadApp } from './app.js';
import { bytesOf, knowLength, lengthOf } from './body-length.js';
import { thrownAcross } from './crossing.js';
import { executionContext } from './execution-context.js';
import { nextTurn } from './real-time.js';
import { unsupported } from './unsupported.js';

/** A request as a test writes it: the standard one, and what Cloudflare knows of the visitor. */
type Asked = RequestInit & { cf?: unknown };

const MOST_REDIRECTS = 20;

/** The request as the Worker receives it, with its body's length among its headers. */
async function arriving(sent: Request, body: unknown): Promise<Request> {
  const headers = new Headers(sent.headers);
  const standard = { method: sent.method, headers, signal: sent.signal, redirect: 'manual' as const };
  if (!sent.body) return new Request(sent.url, standard);
  // A test's own stream: nobody can say how long it is before it ends.
  if (body instanceof ReadableStream && lengthOf(body) === undefined) {
    return new Request(sent.url, { ...standard, body: sent.body, duplex: 'half' } as RequestInit);
  }
  const bytes = await bytesOf(sent.body);
  if (!headers.has('content-length')) headers.set('content-length', String(bytes.byteLength));
  const request = new Request(sent.url, { ...standard, body: bytes });
  knowLength(request.body, bytes.byteLength);
  return request;
}

/** The Worker, asked at its own front door. */
export async function fetchFromWorker(env: object, url: RequestInfo | URL, { cf, ...init }: Asked = {}): Promise<Response> {
  const { worker } = await loadApp();
  const streamed = init.body instanceof ReadableStream ? { duplex: 'half' } : {};
  const sent = new Request(url, { ...init, ...streamed } as RequestInit);
  let request = await arriving(sent, init.body);
  for (let hops = 0; hops <= MOST_REDIRECTS; hops += 1) {
    Object.defineProperty(request, 'cf', { value: cf ?? (url as Asked).cf });
    await nextTurn();
    let response: Response;
    try {
      response = await worker.fetch(request, env as never, executionContext());
    } catch (error) {
      throw thrownAcross(error);
    }
    const location = response.headers.get('location');
    if (sent.redirect === 'manual' || response.status < 300 || response.status > 399 || location === null) return answered(response, request, hops > 0);
    if (sent.redirect === 'error') throw new TypeError(`Unexpected redirect to ${location}`);
    request = following(request, response.status, location);
  }
  throw new TypeError('Too many redirects.');
}

/** The next request of a redirect: a GET without a body where the last was a POST, as a browser and Cloudflare both make it. */
function following(request: Request, status: number, location: string): Request {
  const asGet = status === 303 || (status < 303 && request.method === 'POST');
  if (!asGet && request.body) unsupported(`following a ${status} with a body`)();
  const headers = new Headers(request.headers);
  if (asGet) headers.delete('content-length');
  return new Request(new URL(location, request.url), { method: asGet ? 'GET' : request.method, headers, signal: request.signal, redirect: 'manual' });
}

/** The answer as the caller holds it: with the address it came from, and nothing under a HEAD. */
function answered(response: Response, request: Request, redirected: boolean): Response {
  const answer = request.method === 'HEAD' && response.body ? new Response(null, response) : response;
  return Object.defineProperties(answer, { url: { value: request.url }, redirected: { value: redirected } });
}
