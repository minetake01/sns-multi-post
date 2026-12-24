import { bindings, defineConfig, triggers } from 'cf/config';
import * as entrypoint from './index.ts' with { type: 'cf-worker' };

export default defineConfig({
  accountId: 'bfe50b7c7b33d62fdfca95ef4b43e4bd',
  worker: {
    name: 'multipost-issue',
    entrypoint,
    compatibilityDate: '2026-12-17',
    domains: ['multipost-issue.minetake.net'],
    workersDev: false,
    previewUrls: false,
    // Request logs would keep the sender's address.
    observability: { enabled: false },
    // Forgets the senders of past hours.
    triggers: [triggers.scheduled({ schedule: '0 * * * *' })],
    env: {
      SENDER_KEY: bindings.secret(),
      DB: bindings.d1({ name: 'multipost-issue', id: 'c710d539-6dce-4957-8b4f-cd8ba54ea6d6' }),
      LIMIT: bindings.rateLimit({ namespace: '12240', simple: { limit: 30, period: 60 } }),
    },
  },
});
