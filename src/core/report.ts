import { type Diagnosis, FAILURE_CODES, MAX_FRAMES, REASON } from './fault';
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

const FIELDS: Record<keyof Report, (value: unknown) => boolean> = {
  version: matches(/^\d{1,5}(?:\.\d{1,5}){0,3}$/),
  browser: oneOf(['chrome', 'firefox']),
  browserVersion: integer(1, 9999),
  source: service,
  target: optional(service),
  code: oneOf(FAILURE_CODES),
  status: optional(integer(100, 599)),
  reason: optional(matches(REASON)),
  error: matches(/^[A-Z][A-Za-z]{2,63}$/),
  frames: (value) => Array.isArray(value) && value.length <= MAX_FRAMES && value.every(frame),
};

/** Refuses unknown fields too, so nothing can be added to a report without being declared here. */
export function parseReport(value: unknown): Report {
  if (typeof value !== 'object' || value === null) throw new TypeError('A report must be an object');
  if (Object.keys(value).some((key) => !Object.hasOwn(FIELDS, key)))
    throw new TypeError('A report has an undeclared field');
  for (const [key, accepts] of Object.entries(FIELDS))
    if (!accepts((value as Record<string, unknown>)[key]))
      throw new TypeError(`Invalid report field: ${key}`);
  return value as Report;
}
