/** Usage: node e2e/run.ts chrome|firefox — needs the servers in e2e/servers, `node e2e/setup.ts`, and a build. */
import assert from 'node:assert/strict';
import { cpSync, globSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';

const target = process.argv[2] === 'firefox' ? 'firefox' : 'chrome';
const accounts = JSON.parse(readFileSync('.e2e/accounts.json', 'utf8'));
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Access prompts cannot be answered from a script, so the test copy knows the local servers from the start. */
function testCopy(): string {
  const path = resolve(`.e2e/${target}`);
  rmSync(path, { recursive: true, force: true });
  cpSync(`.output/${target}-mv3`, path, { recursive: true });
  for (const file of globSync(`${path.replaceAll('\\', '/')}/**/*.{js,json}`)) {
    const text = readFileSync(file, 'utf8');
    writeFileSync(
      file,
      text.replaceAll('misskey.io', 'misskey.test').replaceAll('mastodon.social', 'mastodon.test'),
    );
  }
  return path;
}

const X_HOSTS = ['x.com', 'api.x.com', 'upload.x.com', 'caps.x.com', 'abs.twimg.com'];
const LOCAL = ['multipost-issue.minetake.net', 'misskey.test', 'mastodon.test', 'pds.test', ...X_HOSTS];

async function launch(): Promise<Browser> {
  const extension = testCopy();
  const viewport = { width: 1280, height: 900 };
  if (target === 'chrome')
    return puppeteer.launch({
      executablePath: process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      enableExtensions: [extension],
      acceptInsecureCerts: true,
      defaultViewport: viewport,
      args: [
        '--ignore-certificate-errors',
        '--lang=ja',
        '--disable-features=LocalNetworkAccessChecks',
        `--host-resolver-rules=${LOCAL.map((host) => `MAP ${host} 127.0.0.1`).join(',')}`,
      ],
    });
  const executablePath = process.env.FIREFOX ?? globSync('.e2e/browsers/firefox/**/firefox.exe')[0];
  if (!executablePath) throw new Error('Set FIREFOX to a Firefox executable');
  const browser = await puppeteer.launch({
    browser: 'firefox',
    executablePath,
    acceptInsecureCerts: true,
    defaultViewport: viewport,
    extraPrefsFirefox: {
      'network.dns.localDomains': LOCAL.join(','),
      'network.trr.mode': 5,
      'network.stricttransportsecurity.preloadlist': false,
      'security.cert_pinning.enforcement_level': 0,
      'network.lna.blocking': false,
      'intl.accept_languages': 'ja',
    },
  });
  await browser.installExtension(extension);
  return browser;
}

const browser = await launch();

async function open(url: string): Promise<Page> {
  const page = await browser.newPage();
  await page.goto(url, { waitUntil: 'load' });
  return page;
}

async function until<T>(what: string, read: () => Promise<T | undefined | false>, seconds = 40): Promise<T> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(400)) {
    const value = await read().catch(() => undefined);
    if (value) return value;
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const inPicker = (page: Page, action: 'open' | 'names' | 'select' | 'close') =>
  page.evaluate((what) => {
    const root = document.querySelector('sns-multi-post')?.shadowRoot;
    if (!root) return undefined;
    const menu = root.querySelector<HTMLElement>('.menu');
    if (what === 'open') root.querySelector<HTMLElement>('.trigger')?.click();
    if (what === 'close') menu?.hidePopover();
    if (what === 'select')
      for (const box of root.querySelectorAll<HTMLElement>('label input:not(:checked)')) box.click();
    return Array.from(root.querySelectorAll('label .sub'), (e) => e.textContent?.replace(/\s+/g, '') ?? '');
  }, action);

async function selectAll(page: Page, count: number) {
  await page.bringToFront();
  await until('the picker', () => inPicker(page, 'names'));
  await inPicker(page, 'open');
  const names = await until(
    `${count} accounts`,
    async () => {
      const found = await inPicker(page, 'names');
      return found?.length === count && found;
    },
    90,
  );
  await inPicker(page, 'select');
  await wait(500);
  await page.screenshot({ path: `.e2e/${target}-${new URL(page.url()).host}.png` });
  await inPicker(page, 'close');
  return names;
}

const rows = (page: Page) =>
  page.evaluate(() =>
    Array.from(
      document
        .querySelector('sns-multi-post-progress')
        ?.shadowRoot?.querySelectorAll<HTMLElement>('.row, p') ?? [],
      (row) => row.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    ),
  );
const clear = (page: Page) =>
  page.evaluate(() =>
    document
      .querySelector('sns-multi-post-progress')
      ?.shadowRoot?.querySelector<HTMLElement>('header button')
      ?.click(),
  );
const settled = (page: Page, count: number) =>
  until(
    `${count} results`,
    async () => {
      const found = await rows(page);
      return found.length >= count && !found.some((row) => row.includes('投稿しています')) && found;
    },
    90,
  );

// --- Sessions ---------------------------------------------------------------------------------
const x = await open('https://x.com/__login');
const misskey = await open('https://misskey.test/robots.txt');
await misskey.evaluate(
  async (tokens: string[]) => {
    const users: { id: string; token: string }[] = [];
    for (const token of tokens) {
      const response = await fetch('/api/i', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ i: token }),
      });
      users.push({ ...(await response.json()), token });
    }
    localStorage.setItem('account', JSON.stringify(users[0]));
    const request = indexedDB.open('keyval-store');
    request.onupgradeneeded = () => request.result.createObjectStore('keyval');
    await new Promise((done) => {
      request.onsuccess = done;
    });
    const tx = request.result.transaction('keyval', 'readwrite');
    const byUser = (value: (user: { id: string; token: string }) => unknown) =>
      Object.fromEntries(users.map((user) => [`misskey.test/${user.id}`, value(user)]));
    tx.objectStore('keyval').put(
      {
        accountTokens: byUser((user) => user.token),
        accountInfos: byUser((user) => user),
        accountSetupWizard: -1,
      },
      'pizzax::base',
    );
    await new Promise((done) => {
      tx.oncomplete = done;
    });
    request.result.close();
  },
  accounts.misskey.map((account: { token: string }) => account.token),
);
const mastodon = await open('https://mastodon.test/auth/sign_in');
await mastodon.type('#user_email', 'alice@mastodon.test');
await mastodon.type('#user_password', accounts.mastodon);
await Promise.all([mastodon.waitForNavigation(), mastodon.click('form button[type=submit]')]);
const bluesky = await open('https://bsky.app/robots.txt');
await bluesky.evaluate(async (list) => {
  for (const { accessJwt } of list)
    await fetch('https://pds.test/xrpc/app.bsky.actor.putPreferences', {
      method: 'POST',
      headers: { authorization: `Bearer ${accessJwt}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        preferences: [
          { $type: 'app.bsky.actor.defs#personalDetailsPref', birthDate: '1990-01-01T00:00:00.000Z' },
        ],
      }),
    });
}, accounts.bluesky);
await bluesky.evaluate(
  (list) => {
    const service = 'https://pds.test/';
    localStorage.setItem(
      'BSKY_STORAGE',
      JSON.stringify({
        colorMode: 'light',
        session: {
          accounts: list.map((account: object) => ({
            ...account,
            service,
            pdsUrl: service,
            active: true,
            emailConfirmed: true,
          })),
          currentAccount: { did: list[0].did },
        },
        reminders: {},
        languagePrefs: {
          primaryLanguage: 'ja',
          contentLanguages: ['ja'],
          postLanguage: 'ja',
          postLanguageHistory: ['ja'],
          appLanguage: 'ja',
        },
        requireAltTextEnabled: false,
        externalEmbeds: {},
        invites: { copiedInvites: [] },
        onboarding: { step: 'Home' },
        mutedThreads: [],
      }),
    );
  },
  accounts.bluesky.map(({ did, handle, accessJwt, refreshJwt }: Record<string, string>) => ({
    did,
    handle,
    accessJwt,
    refreshJwt,
  })),
);

// --- What each server holds -------------------------------------------------------------------
// biome-ignore-start lint/suspicious/noExplicitAny: server entities
const onX = (): Promise<{ posts: any[]; reports: any[]; active: string }> =>
  x.evaluate(async () => (await fetch('/__posts')).json());
const onMisskey = (index: number): Promise<any[]> =>
  misskey.evaluate(async (i) => {
    const call = async (path: string, body: object) =>
      (
        await fetch(`/api/${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ i, ...body }),
        })
      ).json();
    const { id } = await call('i', {});
    return call('users/notes', { userId: id, limit: 10, withReplies: true });
  }, accounts.misskey[index].token);
const misskeyDrafts = (index: number): Promise<any[]> =>
  misskey.evaluate(
    async (i) =>
      (
        await fetch('/api/notes/drafts/list', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ i, scheduled: true }),
        })
      ).json(),
    accounts.misskey[index].token,
  );
const onMastodon = (path = 'accounts/ME/statuses?limit=10'): Promise<any[]> =>
  mastodon.evaluate(async (route) => {
    const { meta } = JSON.parse(document.getElementById('initial-state')?.textContent ?? '');
    const response = await fetch(`/api/v1/${route.replace('ME', meta.me)}`, {
      headers: { authorization: `Bearer ${meta.access_token}` },
    });
    return response.json();
  }, path);
const onBluesky = (index: number, collection = 'app.bsky.feed.post'): Promise<any[]> =>
  bluesky.evaluate(
    async (repo, name) =>
      (
        await (
          await fetch(
            `https://pds.test/xrpc/com.atproto.repo.listRecords?repo=${repo}&collection=${name}&limit=10`,
          )
        ).json()
      ).records.map((record: any) => record.value),
    accounts.bluesky[index].did,
    collection,
  );
// biome-ignore-end lint/suspicious/noExplicitAny: server entities

/** Misskey allows one scheduled note per account by default. */
const clearDrafts = async () => {
  for (const index of [0, 1])
    for (const { id } of await misskeyDrafts(index))
      await misskey.evaluate(
        async (i, draftId) => {
          await fetch('/api/notes/drafts/delete', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ i, draftId }),
          });
        },
        accounts.misskey[index].token,
        id,
      );
};
await clearDrafts();

const stamp = Date.now().toString(36);
/** The stand-in receiver keeps the reports of earlier runs. */
const reported = (await onX()).reports.length;
const newReports = async () => (await onX()).reports.slice(reported);
const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAApSURBVChTjcixDQAwCMAw/n+aHmAidfDimdn9QxSiEIUoRCEKUYhC3B7LfMc5jmCnJAAAAABJRU5ErkJggg==';
const failures: string[] = [];
async function scenario(name: string, run: () => Promise<void>) {
  // Every other scenario depends on the choice made in the first one.
  const chosen = name.startsWith('all accounts') || name.includes(process.env.ONLY ?? '');
  if (!chosen) return;
  try {
    await run();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures.push(name);
    // Everything else depends on the choice made in the first scenario.
    if (failures.length === 1 && name.startsWith('all accounts')) process.exitCode = 1;
    console.log(`FAIL ${name}\n${(error as Error).stack?.split('\n').slice(0, 12).join('\n')}`);
    for (const [label, page] of Object.entries({ x, misskey, mastodon, bluesky })) {
      console.log(`     ${label}:`, JSON.stringify(await rows(page).catch(() => [])));
      await page.screenshot({ path: `.e2e/${target}-fail-${label}.png` }).catch(() => undefined);
    }
  }
}

async function postOnX(text: string, prepare?: () => Promise<void>) {
  await x.bringToFront();
  await clear(x);
  await prepare?.();
  await x.evaluate((value) => {
    const area = document.querySelector('textarea');
    if (area) area.value = value;
    document.querySelector<HTMLElement>('[data-composer] button.bg-btn-primary')?.click();
  }, text);
}

await x.goto('https://x.com/home', { waitUntil: 'load' });

await scenario('all accounts of every service can be chosen on X', async () => {
  const names = await selectAll(x, 6);
  assert.deepEqual(names.toSorted(), [
    '@alice.pds.test・Bluesky',
    '@alice@mastodon.test・Mastodon',
    '@alice@misskey.test・Misskey',
    '@bob.pds.test・Bluesky',
    '@bob@misskey.test・Misskey',
    '@x_bob・X',
  ]);
});

if (process.exitCode) {
  await browser.close();
  process.exit();
}

await scenario('X: image, alt text and reply restriction reach every account', async () => {
  const text = `画像つき ${stamp} https://example.com/a #テスト`;
  await postOnX(text, () =>
    x.evaluate(async (data) => {
      const blob = await (await fetch(`data:image/png;base64,${data}`)).blob();
      const page = window as unknown as Record<string, (...args: unknown[]) => Promise<string>>;
      const media = await page.xUpload?.(blob, '青い四角');
      Object.assign(window, { xNext: { media_ids: [media], conversation_control: { mode: 'Community' } } });
    }, png),
  );
  const result = await settled(x, 6);
  assert.ok(
    result.every((row) => row.includes('投稿しました')),
    result.join('\n'),
  );
  const { posts, active } = await onX();
  const copy = posts.at(-1);
  assert.equal(copy.user, '200');
  assert.equal(copy.operation, 'liveCreateId');
  assert.equal(copy.media[0].alt, '青い四角');
  assert.deepEqual(copy.variables.conversation_control, { mode: 'Community' });
  assert.equal(active, '100', 'the user is back on their own account');
  for (const index of [0, 1]) {
    const [post] = await onBluesky(index);
    assert.equal(post.text, text);
    assert.equal(post.embed.images[0].alt, '青い四角');
    const [gate] = await onBluesky(index, 'app.bsky.feed.threadgate');
    assert.deepEqual(gate.allow, [{ $type: 'app.bsky.feed.threadgate#followingRule' }]);
    const [note] = await onMisskey(index);
    assert.equal(note.files[0].comment, '青い四角');
  }
  const [status] = await onMastodon();
  assert.equal(status.media_attachments[0].description, '青い四角');
});

await scenario('X: the page is locked for as long as another account is switched in', async () => {
  await x.evaluate(() => {
    const account = () => decodeURIComponent(document.cookie).match(/twid=u=(\d+)/)?.[1];
    const seen = { locked: 0, unlocked: 0 };
    Object.assign(window, { xSeen: seen });
    const watch = async () => {
      const before = account();
      const { held = [] } = await navigator.locks.query();
      if (before === '200' && account() === '200')
        seen[held.some((lock) => lock.mode === 'exclusive') ? 'locked' : 'unlocked']++;
      setTimeout(watch);
    };
    void watch();
  });
  await postOnX(`切り替え ${stamp}`);
  await settled(x, 6);
  const seen = await x.evaluate(
    () => (window as unknown as { xSeen: { locked: number; unlocked: number } }).xSeen,
  );
  assert.ok(seen.locked + seen.unlocked > 0, 'the switch was observed');
  assert.equal(seen.unlocked, 0);
});

await scenario('X: a poll becomes native polls, and text on Bluesky', async () => {
  await postOnX(`投票 ${stamp}`, () =>
    x.evaluate(async () => {
      const page = window as unknown as Record<string, (...args: unknown[]) => Promise<string>>;
      Object.assign(window, { xNext: { card_uri: await page.xPoll?.(['はい', 'いいえ'], 60) } });
    }),
  );
  await settled(x, 6);
  assert.equal((await onX()).posts.at(-1).card['twitter:long:duration_minutes'], 60);
  assert.deepEqual(
    (await onMisskey(1))[0].poll.choices.map((choice: { text: string }) => choice.text),
    ['はい', 'いいえ'],
  );
  assert.equal((await onMastodon())[0].poll.options.length, 2);
  assert.match((await onBluesky(0))[0].text, /・はい\n・いいえ/);
});

await scenario('X: a reply to a stranger stays on X, a reply to the own post follows it', async () => {
  await postOnX(`他人への返信 ${stamp}`, () =>
    x.evaluate(() => void Object.assign(window, { xNext: { reply: { in_reply_to_tweet_id: '1' } } })),
  );
  await wait(4000);
  assert.deepEqual(await rows(x), []);
  const own = (await onX()).posts.findLast(
    (post) => post.operation === 'page' && post.variables.tweet_text.startsWith('投票'),
  );
  await postOnX(`続き ${stamp}`, () =>
    x.evaluate(
      (id) => void Object.assign(window, { xNext: { reply: { in_reply_to_tweet_id: id } } }),
      own.id,
    ),
  );
  await settled(x, 6);
  const [reply, parent] = await onMisskey(0);
  assert.equal(reply.replyId, parent.id);
  assert.ok((await onBluesky(0))[0].reply.root.uri);
  const mirrored = (await onX()).posts.filter((post) => post.user === '200');
  assert.equal(mirrored.at(-1).variables.reply.in_reply_to_tweet_id, mirrored.at(-2).id);
});

await scenario('a failed account can be retried', async () => {
  await postOnX(`一度失敗 ${stamp}`);
  const result = await settled(x, 6);
  assert.ok(
    result.some((row) => row.includes('temporary failure')),
    result.join('\n'),
  );
  await x.evaluate(() =>
    document
      .querySelector('sns-multi-post-progress')
      ?.shadowRoot?.querySelector<HTMLElement>('.error button')
      ?.click(),
  );
  await until('the retry', async () => (await onX()).posts.at(-1).user === '200');
  assert.equal((await onX()).active, '100');
});

await scenario('nothing is reported without consent', async () => {
  assert.deepEqual(await newReports(), []);
});

// Firefox asks for its own data permission in browser UI that a script cannot answer.
if (target === 'chrome')
  await scenario('with consent, a failure is reported without the post or the account', async () => {
    const worker = await browser.waitForTarget((candidate) => candidate.type() === 'service_worker');
    const popup = await open(new URL('/popup.html', worker.url()).href);
    await popup.waitForSelector('input[type=checkbox]:not(:checked)');
    await popup.click('input[type=checkbox]');
    await popup.waitForSelector('input[type=checkbox]:checked');
    await wait(500);
    await popup.screenshot({ path: '.e2e/chrome-popup.png', fullPage: true });
    await popup.close();
    await postOnX(`一度失敗 報告 ${stamp}`);
    await settled(x, 6);
    const [report, ...others] = await until('the report', async () => {
      const reports = await newReports();
      return reports.length > 0 && reports;
    });
    console.log('    ', JSON.stringify(report));
    assert.deepEqual(others, []);
    const { version, browserVersion, frames, ...rest } = report;
    assert.deepEqual(rest, {
      browser: 'chrome',
      source: 'x',
      target: 'x',
      code: 'rejected',
      status: 200,
      error: 'Error',
    });
    assert.ok(version && browserVersion && frames.length);
  });

await scenario('X: a scheduled post is handed to services that can hold it', async () => {
  const at = Math.floor(Date.now() / 1000) + 3600;
  await postOnX(`予約 ${stamp}`, () =>
    x.evaluate((time) => void Object.assign(window, { xNext: { execute_at: time } }), at),
  );
  const result = await settled(x, 6);
  assert.equal(result.filter((row) => row.includes('起動している必要')).length, 2, result.join('\n'));
  assert.equal((await onX()).posts.at(-1).variables.execute_at, at);
  assert.equal((await misskeyDrafts(1))[0].scheduledAt, at * 1000);
  assert.ok(
    (await onMastodon('scheduled_statuses')).some((post) => Date.parse(post.scheduled_at) === at * 1000),
  );
  await clearDrafts();
});

await scenario('a post scheduled in the browser is published at its time', async () => {
  const at = Math.floor(Date.now() / 1000) + 45;
  const text = `まもなく予約 ${stamp}`;
  await postOnX(text, () =>
    x.evaluate((time) => void Object.assign(window, { xNext: { execute_at: time } }), at),
  );
  await settled(x, 6);
  assert.notEqual((await onBluesky(0))[0].text, text);
  await until('the scheduled post', async () => (await onBluesky(0))[0].text === text, 100);
  assert.ok(Date.now() >= at * 1000);
  await until('Mastodon', async () => (await onMastodon())[0].content.includes('まもなく予約'), 30);
});

await scenario('X: an account switch cut short by a closed tab is undone', async () => {
  await x.evaluate(async () => {
    const csrf = document.cookie.match(/ct0=([^;]*)/)?.[1] ?? '';
    await fetch('https://api.x.com/1.1/account/multi/switch.json', {
      method: 'POST',
      credentials: 'include',
      headers: { 'x-csrf-token': csrf, 'content-type': 'application/x-www-form-urlencoded' },
      body: 'user_id=200',
    });
    localStorage.setItem('sns-multi-post:original', '100');
  });
  assert.equal((await onX()).active, '200');
  await x.goto('https://x.com/home', { waitUntil: 'load' });
  await until('the own account', async () => (await onX()).active === '100');
});

await misskey.goto('https://misskey.test/', { waitUntil: 'load' });
async function composeOnMisskey(text: string, prepare?: () => Promise<void>) {
  await misskey.bringToFront();
  await clear(misskey);
  // The previous form stays in the page while it fades out.
  await misskey.waitForSelector('[data-testid=post-form-text]', { hidden: true });
  await misskey.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await misskey.keyboard.press('n');
  await misskey.waitForSelector('[data-testid=post-form-text]');
  // The opening form ignores the pointer until its animation ends.
  await misskey.waitForFunction(() => {
    const button = document.querySelector('[data-testid=post-form-submit]');
    if (!button) return false;
    const { x, y, width, height } = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  });
  await prepare?.();
  await misskey.type('[data-testid=post-form-text]', text);
  await misskey.click('[data-testid=post-form-submit]');
}

await scenario('Misskey: content warning and MFM are translated', async () => {
  await wait(3000);
  await composeOnMisskey(`$[x2 大きい] ${stamp}`, async () => {
    await selectAll(misskey, 6);
    await misskey.click('footer button:has(.ti-eye-off)');
    await misskey.type('input[placeholder="注釈"], input[placeholder="Comments"]', 'ネタバレ');
  });
  await settled(misskey, 6);
  assert.equal((await onBluesky(0))[0].text, `⚠️ ネタバレ\n\n大きい ${stamp}`);
  const [status] = await onMastodon();
  assert.equal(status.spoiler_text, 'ネタバレ');
  const [note] = await onMisskey(1);
  assert.deepEqual([note.cw, note.text], ['ネタバレ', `$[x2 大きい] ${stamp}`]);
  assert.equal(
    (await onX()).posts.filter((post) => post.variables.tweet_text?.includes(`大きい ${stamp}`)).length,
    2,
  );
  assert.equal((await onX()).active, '100');
});

await scenario('Misskey: a followers-only note never becomes public', async () => {
  await composeOnMisskey(`限定 ${stamp}`, async () => {
    await misskey.click('button:has(> span > .ti-world)');
    await wait(800);
    await misskey.evaluate(() => document.querySelector<HTMLElement>('button:has(.ti-lock)')?.click());
    await wait(500);
  });
  const result = await settled(misskey, 6);
  assert.equal(result.filter((row) => row.includes('投稿しませんでした')).length, 4, result.join('\n'));
  assert.equal((await onMastodon())[0].visibility, 'private');
  assert.equal((await onMisskey(1))[0].visibility, 'followers');
});

await scenario('Mastodon: a post reaches every account and mentions keep their server', async () => {
  await mastodon.goto('https://mastodon.test/publish', { waitUntil: 'load' });
  await selectAll(mastodon, 6);
  await mastodon.type('#composer-text', `マストドン ${stamp} @alice`);
  await mastodon.click('form:has(#composer-text) button[type=submit]');
  const result = await settled(mastodon, 6);
  assert.ok(
    result.every((row) => row.includes('投稿しました')),
    result.join('\n'),
  );
  assert.equal((await onMisskey(0))[0].text, `マストドン ${stamp} @alice@mastodon.test`);
});

await scenario("Bluesky: the real composer's shortened links are restored", async () => {
  await bluesky.goto('https://bsky.app/', { waitUntil: 'load' });
  await bluesky.bringToFront();
  await wait(6000);
  await bluesky.keyboard.press('n');
  await bluesky.waitForSelector('[data-testid=composerPublishBtn]', { timeout: 15_000 });
  await selectAll(bluesky, 6);
  const url = 'https://example.com/a/very/long/path/that/gets/shortened';
  // Typed key by key, a slash can trigger Bluesky's shortcut that moves the focus to its search field.
  const typed = await bluesky.evaluate((text) => {
    const editor = document.querySelector<HTMLElement>('.ProseMirror');
    editor?.focus();
    document.execCommand('insertText', false, text);
    return editor?.textContent;
  }, `青空 ${stamp} ${url} `);
  assert.equal(typed?.trim(), `青空 ${stamp} ${url}`);
  await wait(1500);
  await bluesky.click('[data-testid=composerPublishBtn]');
  const result = await settled(bluesky, 6);
  assert.ok(
    result.every((row) => row.includes('投稿しました')),
    result.join('\n'),
  );
  assert.equal((await onMisskey(0))[0].text, `青空 ${stamp} ${url}`);
  assert.equal((await onBluesky(1))[0].facets[0].features[0].uri, url);
});

await scenario('X is posted to even when no X tab is open', async () => {
  await x.close();
  await mastodon.goto('https://mastodon.test/publish', { waitUntil: 'load' });
  await mastodon.bringToFront();
  await until('the picker', () => inPicker(mastodon, 'names'));
  await mastodon.type('#composer-text', `タブなし ${stamp}`);
  await mastodon.click('form:has(#composer-text) button[type=submit]');
  const result = await settled(mastodon, 6);
  assert.ok(
    result.every((row) => row.includes('投稿しました')),
    result.join('\n'),
  );
  assert.ok(!(await browser.pages()).some((page) => page.url().startsWith('https://x.com')));
});

/** Returns a page of X that cannot be posted from. */
async function serveClient(name: 'legacy' | 'none') {
  const page = await open('https://x.com/robots.txt');
  await page.evaluate(async (serve) => void (await fetch(`/__client?serve=${serve}`)), name);
  return page;
}
async function postOnMastodon(text: string) {
  await mastodon.goto('https://mastodon.test/publish', { waitUntil: 'load' });
  await mastodon.bringToFront();
  await until('the picker', () => inPicker(mastodon, 'names'));
  await mastodon.type('#composer-text', text);
  await mastodon.click('form:has(#composer-text) button[type=submit]');
}

await scenario("X's previous client, which clears the browser's list of files, is posted from", async () => {
  const receiver = await serveClient('legacy');
  await postOnMastodon(`旧画面 ${stamp}`);
  const result = await settled(mastodon, 6);
  assert.ok(
    result.every((row) => row.includes('投稿しました')),
    result.join('\n'),
  );
  await receiver.close();
});

await scenario("the picker is beside the button of X's previous client, and not dimmed with it", async () => {
  await (await serveClient('legacy')).close();
  const page = await open('https://x.com/home');
  await until('the picker', () => inPicker(page, 'names'));
  const seen = await page.evaluate(() => {
    const picker = document.querySelector('sns-multi-post');
    const [icon, button] = [picker, document.querySelector('[data-testid=tweetButton]')].map((element) => {
      const { left, right, top, height } = element?.getBoundingClientRect() ?? new DOMRect();
      return { left, right, middle: top + height / 2 };
    });
    return { icon, button, dimmed: Boolean(picker?.closest('[style*=opacity]')) };
  });
  await page.screenshot({ path: `.e2e/${target}-x-legacy.png` });
  assert.ok(seen.icon && seen.button);
  assert.ok(seen.icon.right <= seen.button.left, JSON.stringify(seen));
  assert.ok(Math.abs(seen.icon.middle - seen.button.middle) < 1, JSON.stringify(seen));
  assert.equal(seen.dimmed, false);
  await page.close();
});

// Only Chrome has given consent above.
if (target === 'chrome')
  await scenario('an X page that never becomes usable is reported with its state', async () => {
    const receiver = await serveClient('none');
    const reports = () => receiver.evaluate(async () => (await (await fetch('/__posts')).json()).reports);
    const before = (await reports()).length;
    await postOnMastodon(`開けないX ${stamp}`);
    const report = await until('the report', async () => (await reports())[before], 90);
    console.log('    ', JSON.stringify(report));
    assert.equal(report.code, 'tab-unavailable');
    const { agent, ...last } = report.tabs.at(-1);
    assert.deepEqual(last, { temporary: true, place: 'requested', loading: false });
    assert.deepEqual(agent, { state: 'complete', client: 'none', scripts: 0 });
  });

await browser.close();
if (failures.length) {
  console.log(`${failures.length} failed`);
  process.exit(1);
}
