import { browser } from '#imports';
import { reportingAllowed } from '../core/consent';
import type { Diagnosis } from '../core/fault';
import type { Service } from '../core/model';
import { parseReport } from '../core/report';

const ENDPOINT = 'https://multipost-issue.minetake.net/reports';

/** Tells the developer about a failed post if the user agreed. Never holds up the post itself. */
export function reportFailure(diagnosis: Diagnosis, source: Service, target?: Service) {
  send(diagnosis, source, target).catch((error) => console.warn('Report not sent', error));
}

async function send(diagnosis: Diagnosis, source: Service, target?: Service) {
  if (!(await reportingAllowed())) return;
  const report = parseReport({
    ...diagnosis,
    version: browser.runtime.getManifest().version,
    browser: import.meta.env.FIREFOX ? 'firefox' : 'chrome',
    browserVersion: Number(navigator.userAgent.match(/(?:Firefox|Chrome)\/(\d+)/)?.[1]),
    source,
    target,
  });
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(report),
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
}
