import { parseReport, type Report } from '../src/core/report';
import { networkOf, senderId } from './sender';

const MAX_BYTES = 4096;
/** Browsers do not let a website claim such an origin. Firefox's differs for each installation. */
const EXTENSION = /^(?:chrome|moz)-extension:\/\/[\w-]+$/;

const currentHour = () => `${new Date().toISOString().slice(0, 13)}:00:00Z`;

async function receive(request: Request, env: Env): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204 });
  if (request.method !== 'POST') return new Response('Only POST is accepted', { status: 405 });
  const address = request.headers.get('cf-connecting-ip');
  if (!address) throw new Error('Cloudflare did not pass the sender address');
  const network = networkOf(address);
  const { success } = await env.LIMIT.limit({ key: network });
  if (!success) return new Response('Too many requests', { status: 429 });
  const length = request.headers.get('content-length');
  if (length === null) return new Response('Content-Length is required', { status: 411 });
  if (Number(length) > MAX_BYTES) return new Response('Report too large', { status: 413 });

  let report: Report;
  try {
    report = parseReport(await request.json());
  } catch (error) {
    return new Response(error instanceof TypeError ? error.message : 'Invalid JSON', { status: 400 });
  }
  const hour = currentHour();
  const sender = await senderId(env.SENDER_KEY, network, hour, report.target ?? report.source);
  const [, stored] = await env.DB.batch([
    env.DB.prepare('INSERT INTO senders (id, hour) VALUES (?, ?) ON CONFLICT DO NOTHING').bind(sender, hour),
    // changes() is 0 when the sender was already there.
    env.DB.prepare(
      `INSERT INTO reports (received_at, version, browser, browser_version, source, target, code, status, reason, error, frames, tabs)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() > 0`,
    ).bind(
      hour,
      report.version,
      report.browser,
      report.browserVersion,
      report.source,
      report.target ?? null,
      report.code,
      report.status ?? null,
      report.reason ?? null,
      report.error,
      JSON.stringify(report.frames),
      report.tabs ? JSON.stringify(report.tabs) : null,
    ),
  ]);
  if (!stored?.meta.changes) return new Response('Already reported this hour', { status: 429 });
  return new Response(null, { status: 204 });
}

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== '/reports') return new Response('Not found', { status: 404 });
    const origin = request.headers.get('origin');
    if (!origin || !EXTENSION.test(origin))
      return new Response('Only the extension may report', { status: 403 });
    const response = await receive(request, env);
    response.headers.set('access-control-allow-origin', origin);
    response.headers.set('access-control-allow-headers', 'content-type');
    response.headers.set('access-control-max-age', '86400');
    response.headers.set('vary', 'origin');
    return response;
  },

  async scheduled(_controller, env) {
    await env.DB.prepare('DELETE FROM senders WHERE hour < ?').bind(currentHour()).run();
  },
} satisfies ExportedHandler<Env>;
