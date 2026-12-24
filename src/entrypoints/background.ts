import { browser } from '#imports';
import { addServer, discover, registerScripts, removeServer, saveStatus } from '../background/hosts';
import { cancel, onAlarm, recover, retry, submit } from '../background/jobs';
import { reportFailure } from '../background/reports';
import type { BackgroundRequest } from '../core/messages';
import { accountKey } from '../core/model';
import { hostStatuses } from '../core/settings';

export default defineBackground(() => {
  const recovered = recover();

  async function handle(message: BackgroundRequest, tab?: number) {
    await recovered;
    switch (message.type) {
      case 'report':
        return saveStatus(message.host, message.status);
      case 'discover':
        return discover();
      case 'add-server':
        return addServer(message.host);
      case 'remove-server':
        return removeServer(message.host);
      case 'publish': {
        const statuses = Object.values(await hostStatuses.getValue());
        const accounts = statuses.flatMap((status) => ('accounts' in status ? status.accounts : []));
        const targets = accounts.filter((account) => message.targets.includes(accountKey(account)));
        return submit(message.publication, targets, tab);
      }
      case 'capture-failed':
        return reportFailure(message.diagnosis, message.service);
      case 'retry':
        return retry(message.job, tab);
      case 'cancel':
        return cancel(message.job);
    }
  }

  browser.runtime.onMessage.addListener((message: BackgroundRequest, sender, respond) => {
    handle(message, sender.tab?.id).then(
      () => respond({}),
      (error) => respond({ error: error.message }),
    );
    return true;
  });
  browser.alarms.onAlarm.addListener(async ({ name }) => {
    await recovered;
    await onAlarm(name);
  });
  const hostOf = (origin: string) => new URL(origin.replace('/*', '/')).host;
  browser.permissions.onAdded.addListener(({ origins = [] }) => {
    // Granting every site at once names no server.
    for (const origin of origins.filter((pattern) => !pattern.includes('://*')))
      addServer(hostOf(origin)).catch((error) => console.warn(origin, error));
  });
  browser.permissions.onRemoved.addListener(({ origins = [] }) => {
    for (const origin of origins.filter((pattern) => !pattern.includes('://*')))
      void removeServer(hostOf(origin));
  });
  browser.runtime.onInstalled.addListener(() => void registerScripts());
});
