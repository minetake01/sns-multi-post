import {
  type Diagnosis,
  FAILURE_CODES,
  MAX_FRAMES,
  MAX_TABS,
  PAGE_STATES,
  type PageView,
  REASON,
  TAB_PLACES,
  type TabView,
  X_CLIENTS,
} from './fault';
import { SERVICE_NAMES, type Service } from './model';

/** Everything a report consists of. The extension and the receiver both enforce it. */
export interface Report extends Diagnosis {
  version: string;
  browser: 'chrome' | 'firefox';
  browserVersion: number;
  source: Service;
  /** Absent when the post could not even be read from the page. */
  target?: Service;
}

const matches = (pattern: RegExp) => (value: unknown) => typeof value === 'string' && pattern.test(value);
const oneOf = (values: readonly string[]) => (value: unknown) =>
  typeof value === 'string' && values.includes(value);
const integer = (min: number, max: number) => (value: unknown) =>
  Number.isInteger(value) && Number(value) >= min && Number(value) <= max;
const optional = (accepts: (value: unknown) => boolean) => (value: unknown) =>
  value === undefined || accepts(value);

const service = oneOf(Object.keys(SERVICE_NAMES));
const frame = matches(/^(?:background|agent|page):\d{1,7}:\d{1,7}$/);

type Fields<T> = Record<keyof T, (value: unknown) => boolean>;

const boolean = (value: unknown) => typeof value === 'boolean';
const listOf = (max: number, accepts: (value: unknown) => boolean) => (value: unknown) =>
  Array.isArray(value) && value.length <= max && value.every(accepts);

/** Refuses unknown fields too, so nothing can be added to a report without being declared here. */
function check<T>(fields: Fields<T>, value: unknown): asserts value is T {
  if (typeof value !== 'object' || value === null) throw new TypeError('A report must consist of objects');
  if (Object.keys(value).some((key) => !Object.hasOwn(fields, key)))
    throw new TypeError('A report has an undeclared field');
  for (const [key, accepts] of Object.entries<(value: unknown) => boolean>(fields))
    if (!accepts((value as Record<string, unknown>)[key]))
      throw new TypeError(`Invalid report field: ${key}`);
}
const shaped =
  <T>(fields: Fields<T>) =>
  (value: unknown) => {
    check(fields, value);
    return true;
  };

const page = shaped<PageView>({
  state: oneOf(PAGE_STATES),
  client: optional(oneOf(X_CLIENTS)),
  scripts: optional(integer(0, 99_999)),
});
const withoutAgent = oneOf(['absent', 'silent']);
const tab = shaped<TabView>({
  temporary: boolean,
  place: oneOf(TAB_PLACES),
  loading: boolean,
  agent: (value) => withoutAgent(value) || page(value),
});

const FIELDS: Fields<Report> = {
  version: matches(/^\d{1,5}(?:\.\d{1,5}){0,3}$/),
  browser: oneOf(['chrome', 'firefox']),
  browserVersion: integer(1, 9999),
  source: service,
  target: optional(service),
  code: oneOf(FAILURE_CODES),
  status: optional(integer(100, 599)),
  reason: optional(matches(REASON)),
  error: matches(/^[A-Z][A-Za-z]{2,63}$/),
  frames: listOf(MAX_FRAMES, frame),
  tabs: optional(listOf(MAX_TABS, tab)),
};

export function parseReport(value: unknown): Report {
  check(FIELDS, value);
  return value;
}
