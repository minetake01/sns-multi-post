import { mount, unmount } from 'svelte';
import { browser } from '#imports';
import { activeAccount, agents } from '../agents';
import { restoreAccount } from '../agents/x';
import { diagnose, type Fault, messageOf } from '../core/fault';
import {
  type AgentRequest,
  type BackgroundRequest,
  type Captured,
  CHANNEL,
  type HostStatus,
  type PageMessage,
  type PublishResult,
} from '../core/messages';
import { accountKey, type Publication, type Ref } from '../core/model';
import { hostStatuses, selections, serviceOf } from '../core/settings';
import { followComposers } from '../ui/composers';
import Picker from '../ui/Picker.svelte';
import Progress from '../ui/Progress.svelte';
import { PickerState, ProgressState } from '../ui/state.svelte';

async function background(message: BackgroundRequest) {
  const reply = await browser.runtime.sendMessage(message);
  if (reply?.error) throw new Error(reply.error);
}

export default defineContentScript({
  matches: ['https://x.com/*', 'https://bsky.app/*', 'https://misskey.io/*', 'https://mastodon.social/*'],
  runAt: 'document_idle',
  async main() {
    const progress = new ProgressState();
    const found = serviceOf(location.host);

    const accounts = async (): Promise<HostStatus> => {
      const service = await found;
      if (!service) return { error: '対応していないサーバーです' };
      return agents[service].accounts().then(
        (list) => ({ accounts: list }),
        (error) => ({ error: messageOf(error) }),
      );
    };

    const handle = async (message: AgentRequest): Promise<unknown> => {
      switch (message.type) {
        case 'ping':
          return { app: appLoaded() };
        case 'accounts':
          return accounts();
        case 'progress':
          return progress.update(message.row);
        case 'publish': {
          const refs: Ref[] = [];
          try {
            for await (const ref of agents[message.account.service].publish(message.account, message.thread))
              refs.push(ref);
            return { refs } satisfies PublishResult;
          } catch (error) {
            return { refs, fault: diagnose(error) } satisfies PublishResult;
          }
        }
      }
    };
    browser.runtime.onMessage.addListener((message: AgentRequest, _sender, respond) => {
      handle(message).then(respond, (error) => respond({ error: messageOf(error) }));
      return true;
    });

    const service = await found;
    if (!service || document.contentType !== 'text/html') return;

    if (service === 'x' && (await restoreAccount())) return location.reload();

    const picker = new PickerState();
    const refreshActive = () => {
      picker.active = activeAccount(service);
    };
    refreshActive();
    await picker.load();

    const known = (await hostStatuses.getValue())[location.host];
    const active = picker.active;
    if (
      active &&
      !(known && 'accounts' in known && known.accounts.some((account) => account.id === active.id))
    )
      void accounts().then((status) => background({ type: 'report', service, host: location.host, status }));

    followComposers(service, (root) => {
      const component = mount(Picker, {
        target: root,
        props: { picker, service, refreshActive, discover: () => background({ type: 'discover' }) },
      });
      return () => void unmount(component);
    });

    const host = document.createElement('sns-multi-post-progress');
    document.body.append(host);
    mount(Progress, {
      target: host.attachShadow({ mode: 'open' }),
      props: {
        progress,
        retry: (job: string) => void background({ type: 'retry', job }).catch(report),
      },
    });
    const report = (error: unknown) => void progress.errors.push(messageOf(error));
    const captureFailed = ({ message, diagnosis }: Fault) => {
      progress.errors.push(message);
      void background({ type: 'capture-failed', service, diagnosis });
    };

    const targetsFor = async (author?: string) => {
      const own = activeAccount(service);
      const chosen = own ? ((await selections.getValue())[accountKey(own)] ?? []) : [];
      return chosen.filter((key) => key !== author);
    };
    const publish = async (captured: Captured) => {
      const targets = await targetsFor(accountKey(captured.author));
      if (!targets.length) return;
      const items = [];
      for (const item of captured.items) {
        const media = [];
        for (const attachment of item.media)
          media.push(await agents[service].resolveMedia(attachment, captured.author));
        items.push({ ...item, media });
      }
      const publication: Publication = { ...captured, items };
      void background({ type: 'publish', publication, targets }).catch(report);
    };

    // Posts of a thread arrive one by one and must be handed over in the same order.
    let queue = Promise.resolve();
    window.addEventListener('message', ({ source, data }: MessageEvent<PageMessage>) => {
      if (source !== window || data?.channel !== CHANNEL) return;
      if (data.type === 'published') {
        const { publication } = data;
        queue = queue.then(() => publish(publication)).catch((error) => captureFailed(diagnose(error)));
      } else if (data.type === 'capture-failed') {
        const { fault } = data;
        void targetsFor().then((targets) => targets.length && captureFailed(fault));
      }
    });
  },
});

/** Whether X's own scripts, which hold its request signer, are in this page. */
function appLoaded(): boolean {
  return (
    document.readyState === 'complete' &&
    performance
      .getEntriesByType('resource')
      .some(({ name }) => /\/x-web\/assets\/startup-dynamic-|\/client-web\/main\./.test(name))
  );
}
