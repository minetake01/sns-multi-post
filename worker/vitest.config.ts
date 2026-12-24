import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      config: true,
      miniflare: {
        bindings: { SENDER_KEY: 'test', MIGRATIONS: await readD1Migrations('migrations') },
      },
    })),
  ],
  test: { include: ['tests/**/*.test.ts'] },
});
