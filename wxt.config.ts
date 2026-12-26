import { defineConfig } from 'wxt';

export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-svelte'],
  manifestVersion: 3,
  vite: () => ({
    plugins: [
      {
        // twitter-text imports core-js 2, which every supported browser makes redundant and which
        // calls Function(), forbidden under the page policies that Firefox applies to content scripts.
        name: 'drop-core-js',
        enforce: 'pre' as const,
        resolveId: (id: string) => (id.startsWith('core-js/') ? '\0core-js' : undefined),
        load: (id: string) => (id === '\0core-js' ? 'export default undefined' : undefined),
      },
    ],
  }),
  manifest: ({ browser }) => ({
    name: 'SNS Multi Post',
    description:
      'X・Bluesky・Misskey・Mastodonの投稿画面から、ログイン済みの他のアカウントへ同時投稿します。',
    permissions: ['storage', 'unlimitedStorage', 'scripting', 'alarms'],
    host_permissions: [
      'https://x.com/*',
      'https://bsky.app/*',
      'https://misskey.io/*',
      'https://mastodon.social/*',
    ],
    optional_host_permissions: ['https://*/*'],
    ...(browser === 'firefox'
      ? {
          browser_specific_settings: {
            gecko: {
              id: 'sns-multi-post@minetake',
              strict_min_version: '140.0',
              data_collection_permissions: {
                required: ['personalCommunications', 'websiteContent'],
                optional: ['technicalAndInteraction'],
              },
            },
          },
        }
      : {
          ...(browser === 'opera' ? { minimum_opera_version: '132' } : { minimum_chrome_version: '148' }),
          // Attachments travel between contexts as Blobs, which JSON messaging cannot carry.
          message_serialization: 'structured_clone',
        }),
  }),
});
