// Stands in for X, whose accounts cannot be created for a test, and for Bluesky's AppView, which
// does not know accounts of a local PDS, and for the receiver of failure reports. The X half enforces what its web client was seen to send.
import { createServer } from 'node:http';

const users = {
  100: { user_id: '100', screen_name: 'x_alice', name: 'X Alice' },
  200: { user_id: '200', screen_name: 'x_bob', name: 'X Bob' },
};
const media = new Map();
const cards = new Map();
const posts = [];
const reports = [];
const failing = new Set();
/** Which web client X serves: 'modern', 'legacy' or 'none'. */
let client = 'modern';
let next = 1000;
const id = () => String(++next);

const cookies = (user) => [
  `twid=u%3D${user}; Domain=.x.com; Path=/; Secure`,
  `ct0=csrf-${user}; Domain=.x.com; Path=/; Secure`,
];

const page = `<!doctype html><title>X</title><body style="background:#fff;color:#0f1419;font-family:sans-serif">
<div data-composer="v2" style="margin:80px;padding:16px;width:560px;border:1px solid #ddd">
  <textarea style="width:100%;height:80px"></textarea>
  <div style="display:flex;justify-content:flex-end;align-items:center">
    <button class="bg-btn-primary text-inverted" style="background:#0f1419;color:#fff;border:0;border-radius:99px;height:36px;padding:0 16px">Post</button>
  </div>
</div>
<script type="module" src="https://abs.twimg.com/x-web/x-web/assets/startup-dynamic-e2e.js"></script>`;

// Shaped like the real bundle: the signer is recognized by its source.
const bundle = `
async function uve(e,t,n){let r=new URL(t,\`https://\${e}\`);return btoa((n||\`GET\`).toUpperCase()+r.pathname)}
const m={params:{id:\`liveCreateId\`,metadata:{},name:\`CreateTweet\`,operationKind:\`mutation\`,text:null,providedVariables:{__relay_internal__pv__a:1}}};
const api = 'https://api.x.com';
const csrf = () => document.cookie.match(/ct0=([^;]*)/)[1];
const headers = (extra) => ({ authorization: 'Bearer page', 'x-csrf-token': csrf(), 'x-twitter-auth-type': 'OAuth2Session', ...extra });
const upload = (params, body) => new Promise((resolve, reject) => {
  const xhr = new XMLHttpRequest();
  xhr.open('POST', 'https://upload.x.com/i/media/upload.json?' + new URLSearchParams(params));
  xhr.withCredentials = true;
  for (const [k, v] of Object.entries(headers())) xhr.setRequestHeader(k, v);
  xhr.onload = () => xhr.status < 300 ? resolve(xhr.responseText && JSON.parse(xhr.responseText)) : reject(xhr.status);
  xhr.send(body);
});
const graphql = async (name, variables) => {
  const path = '/i/api/graphql/page/' + name;
  const r = await fetch(path, { method: 'POST', credentials: 'include', headers: headers({ 'content-type': 'application/json', 'x-client-transaction-id': await uve('x.com', path, 'POST') }), body: JSON.stringify({ queryId: 'page', variables }) });
  return r.json();
};
window.xUpload = async (blob, alt) => {
  const { media_id_string } = await upload({ command: 'INIT', media_category: 'tweet_image', media_type: blob.type, total_bytes: blob.size });
  const half = Math.ceil(blob.size / 2);
  for (const i of [1, 0]) { const f = new FormData(); f.append('media', blob.slice(i * half, (i + 1) * half)); await upload({ command: 'APPEND', media_id: media_id_string, segment_index: i }, f); }
  await upload({ command: 'FINALIZE', media_id: media_id_string });
  if (alt) await fetch(api + '/1.1/media/metadata/create.json', { method: 'POST', credentials: 'include', headers: headers({ 'content-type': 'application/json' }), body: JSON.stringify({ media_id: media_id_string, alt_text: { text: alt } }) });
  return media_id_string;
};
window.xPoll = async (choices, minutes) => {
  const card = { 'twitter:card': 'poll' + choices.length + 'choice_text_only', 'twitter:long:duration_minutes': minutes };
  choices.forEach((c, i) => { card['twitter:string:choice' + (i + 1) + '_label'] = c; });
  const r = await fetch('https://caps.x.com/v2/cards/create.json', { method: 'POST', credentials: 'include', headers: headers({ 'content-type': 'application/x-www-form-urlencoded' }), body: new URLSearchParams({ card_data: JSON.stringify(card) }).toString() });
  return (await r.json()).card_uri;
};
window.xNext = {};
document.querySelector('button').onclick = () => {
  const text = document.querySelector('textarea').value;
  const { execute_at, media_ids, ...rest } = window.xNext;
  window.xNext = {};
  return execute_at
    ? graphql('scheduleTweetCreateMutation', { execute_at, post_tweet_request: { status: text } })
    : graphql('CreateTweet', { tweet_text: text, ...(media_ids && { media: { media_entities: media_ids.map((media_id) => ({ media_id })) } }), ...rest });
};
export { uve as gp };
`;

// X's previous client: a webpack registry, whose signer module is recognized by its source. Like the
// real one, it keeps clearing the browser's list of loaded files.
const legacyBundle = `
const modules = { 1: (exports) => {
  const names = ['rweb_client_transaction_id_enabled', 'jf.x.com'];
  exports.sign = async (host, path, method) => btoa(method.toUpperCase() + path);
} };
const load = (id) => { const exports = {}; modules[id](exports); return exports; };
load.m = modules;
window.webpackChunk_twitter_responsive_web = { push: ([, , run]) => run(load) };
setInterval(() => performance.clearResourceTimings(), 50);
`;
const clients = {
  modern: page,
  // The button sits alone in a column that is dimmed while nothing can be posted.
  legacy: `<!doctype html><title>X</title><body style="background:#000;color:#e7e9ea;font-family:sans-serif">
<div style="margin:80px;width:560px;display:flex;flex-direction:row;align-items:center;justify-content:space-between">
  <div>toolbar</div>
  <div style="display:flex;flex-direction:row;align-items:center">
    <div style="display:flex;flex-direction:column;align-items:stretch;margin-inline-start:12px;opacity:.5">
      <button data-testid="tweetButton" style="background:#eff3f4;border:0;border-radius:99px;height:36px;padding:0 16px">ポストする</button>
    </div>
  </div>
</div>
<script src="https://abs.twimg.com/responsive-web/client-web/main.e2e.js"></script>`,
  none: page.replace(/<script.*/, ''),
};

function x(request, url, body, response) {
  const jar = Object.fromEntries((request.headers.cookie ?? '').split('; ').map((pair) => pair.split('=')));
  const user = decodeURIComponent(jar.twid ?? '').replace('u=', '');
  const json = (value, status = 200) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(value));
  };
  const reject = (message, status = 403) => json({ errors: [{ message }] }, status);
  const path = url.pathname;
  if (path === '/robots.txt') return response.setHeader('content-type', 'text/plain').end('');
  if (path === '/__login') {
    client = 'modern';
    return response.writeHead(200, { 'set-cookie': cookies('100') }).end('ok');
  }
  if (path === '/__client') {
    client = url.searchParams.get('serve');
    return json({});
  }
  if (path === '/__posts') return json({ posts, reports, active: user });
  if (request.method === 'GET' && request.headers['sec-fetch-dest'] === 'document')
    return response.setHeader('content-type', 'text/html').end(clients[client]);

  if (!users[user]) return reject('not logged in', 401);
  if (request.headers['x-csrf-token'] !== jar.ct0) return reject('csrf mismatch');
  if (path.endsWith('/multi/list.json')) return json({ users: Object.values(users) });
  if (path.endsWith('/multi/switch.json')) {
    response.setHeader('set-cookie', cookies(new URLSearchParams(body.toString()).get('user_id')));
    return json({});
  }
  if (path === '/i/media/upload.json') {
    const command = url.searchParams.get('command');
    if (command === 'INIT') {
      const media_id_string = id();
      media.set(media_id_string, { user, size: Number(url.searchParams.get('total_bytes')), got: 0 });
      return json({ media_id_string });
    }
    const item = media.get(url.searchParams.get('media_id'));
    if (item?.user !== user) return reject('media belongs to another account');
    if (command === 'APPEND') item.got += body.length;
    if (command === 'FINALIZE') return item.got >= item.size ? json({}) : reject('bytes missing', 400);
    return response.writeHead(204).end();
  }
  if (path.endsWith('/media/metadata/create.json')) {
    const { media_id, alt_text } = JSON.parse(body);
    media.get(media_id).alt = alt_text?.text;
    return response.writeHead(200).end();
  }
  if (path === '/v2/cards/create.json') {
    const card_uri = `card://${id()}`;
    cards.set(card_uri, JSON.parse(new URLSearchParams(body.toString()).get('card_data')));
    return json({ status: 'OK', card_uri });
  }
  if (path.includes('/graphql/')) {
    if (request.headers['x-client-transaction-id'] !== btoa(`POST${path}`)) return reject('bad signature');
    const [, operation, name] = path.match(/graphql\/([^/]+)\/(.+)/);
    const { variables } = JSON.parse(body);
    const text = variables.tweet_text ?? variables.post_tweet_request.status;
    const ids = variables.media?.media_entities?.map((entity) => entity.media_id) ?? [];
    if (ids.some((mediaId) => media.get(mediaId)?.user !== user)) return reject('foreign media');
    if (operation !== 'page' && text.includes('一度失敗') && !failing.has(text)) {
      failing.add(text);
      return json({ data: {}, errors: [{ message: 'temporary failure' }] });
    }
    const rest_id = id();
    posts.push({
      id: rest_id,
      user,
      operation,
      name,
      variables,
      media: ids.map((i) => media.get(i)),
      card: cards.get(variables.card_uri),
    });
    return json({
      data:
        name === 'CreateTweet'
          ? { create_tweet: { tweet_results: { rest_id } } }
          : { scheduledtweet_v2_insert: { rest_id } },
    });
  }
  reject(`unexpected ${path}`, 404);
}

function appview(url, response) {
  const method = url.pathname.replace('/xrpc/', '');
  const did = url.searchParams.get('actor') ?? 'did:plc:unknown';
  const answers = {
    'app.bsky.actor.getProfile': { did, handle: 'alice.pds.test', viewer: {}, labels: [] },
    'app.bsky.actor.getProfiles': { profiles: [] },
    'app.bsky.ageassurance.getState': {
      state: { status: 'assured', access: 'full' },
      metadata: { accountCreatedAt: '2024-01-01T00:00:00.000Z' },
    },
    'app.bsky.feed.getTimeline': { feed: [] },
    'app.bsky.feed.getFeed': { feed: [] },
    'app.bsky.labeler.getServices': { views: [] },
    'app.bsky.notification.listNotifications': { notifications: [] },
    'app.bsky.notification.getUnreadCount': { count: 0 },
  };
  const answer = answers[method];
  response.writeHead(answer ? 200 : 404, { 'content-type': 'application/json' });
  response.end(JSON.stringify(answer ?? { error: 'MethodNotImplemented', message: method }));
}

createServer(async (request, response) => {
  const url = new URL(request.url, `https://${request.headers.host}`);
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  if (url.host === 'abs.twimg.com') {
    response.writeHead(200, { 'content-type': 'application/javascript', 'access-control-allow-origin': '*' });
    return response.end(url.pathname.includes('/client-web/') ? legacyBundle : bundle);
  }
  if (url.host === 'multipost-issue.minetake.net') {
    if (request.method === 'POST') reports.push(JSON.parse(Buffer.concat(chunks)));
    return response
      .writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type' })
      .end();
  }
  if (!/(^|\.)x\.com$/.test(url.host)) return appview(url, response);
  if (request.headers.origin) {
    response.setHeader('access-control-allow-origin', request.headers.origin);
    response.setHeader('access-control-allow-credentials', 'true');
    response.setHeader(
      'access-control-allow-headers',
      request.headers['access-control-request-headers'] ?? '',
    );
  }
  if (request.method === 'OPTIONS') return response.writeHead(200).end();
  x(request, url, Buffer.concat(chunks), response);
}).listen(3000);
