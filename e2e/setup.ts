import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

// The servers use certificates from Caddy's local authority and exist only on this machine.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const compose = (...args: string[]) =>
  execFileSync('docker', ['compose', '-f', 'e2e/servers/compose.yml', ...args], {
    encoding: 'utf8',
    // Docker may be a command script on Windows, which only a shell can start.
    shell: true,
  });

// Node has no resolver rules, so requests go to the proxy through curl.
function post(host: string, path: string, body: object) {
  const output = execFileSync(
    'curl.exe',
    ['-sk', '--resolve', `${host}:443:127.0.0.1`, `https://${host}${path}`].concat([
      '-H',
      'content-type: application/json',
      '--data-binary',
      '@-',
    ]),
    { input: JSON.stringify(body), encoding: 'utf8' },
  );
  return output ? JSON.parse(output) : undefined;
}

const root = post('misskey.test', '/api/admin/accounts/create', {
  username: 'alice',
  password: 'password',
  setupPassword: 'setup',
});
if (!root.token) throw new Error(JSON.stringify(root));
const second = post('misskey.test', '/api/admin/accounts/create', {
  i: root.token,
  username: 'bob',
  password: 'password',
});
if (!second.token) throw new Error(JSON.stringify(second));

const created = compose(
  'exec',
  '-T',
  'mastodon',
  'bin/tootctl',
  'accounts',
  'create',
  'alice',
  '--email',
  'alice@mastodon.test',
  '--confirmed',
  '--approve',
);
const password = created.match(/New password: (\S+)/)?.[1];
if (!password) throw new Error(created);

const bluesky = ['alice', 'bob'].map((name) =>
  post('pds.test', '/xrpc/com.atproto.server.createAccount', {
    handle: `${name}.pds.test`,
    email: `${name}@pds.test`,
    password: 'password',
  }),
);
for (const account of bluesky) if (!account.did) throw new Error(JSON.stringify(account));

mkdirSync('.e2e', { recursive: true });
writeFileSync('.e2e/accounts.json', JSON.stringify({ misskey: [root, second], mastodon: password, bluesky }));
console.log('ready');
