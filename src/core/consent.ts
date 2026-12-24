import { browser, storage } from '#imports';

const reporting = storage.defineItem<boolean>('local:reporting', { fallback: false });

// The shared browser types follow Chrome, which has no data collection permissions.
const permissions = browser.permissions as unknown as {
  getAll(): Promise<{ data_collection?: string[] }>;
  request(wanted: { data_collection: string[] }): Promise<boolean>;
};
const TECHNICAL = 'technicalAndInteraction';

/** Firefox may grant its permission while installing, so that alone does not count as consent. */
export async function reportingAllowed(): Promise<boolean> {
  if (!(await reporting.getValue())) return false;
  return (
    !import.meta.env.FIREFOX || Boolean((await permissions.getAll()).data_collection?.includes(TECHNICAL))
  );
}

/** Must be called directly from a click: Firefox only asks in response to a user action. */
export async function allowReporting(): Promise<void> {
  // Saved without waiting for the answer, because Firefox closes the popup while asking.
  const saved = reporting.setValue(true);
  const granted = !import.meta.env.FIREFOX || (await permissions.request({ data_collection: [TECHNICAL] }));
  await saved;
  if (!granted) await reporting.setValue(false);
}

export const stopReporting = () => reporting.setValue(false);
