export const FAILURE_CODES = [
  'unexpected',
  'rejected',
  'not-logged-in',
  'account-switch',
  'account-changed',
  'author-unknown',
  'embed-unsupported',
  'media-type',
  'media-unread',
  'media-conversion',
  'media-upload',
  'media-processing',
  'poll',
  'text-unsplittable',
  'signer-missing',
  'signer-failed',
  'signer-timeout',
  'tab-unavailable',
  'late',
  'interrupted',
] as const;
export type FailureCode = (typeof FAILURE_CODES)[number];

/** What may leave the browser about an error. Free text never belongs here: it can quote the post. */
export interface Diagnosis {
  code: FailureCode;
  /** HTTP status the service answered with. */
  status?: number;
  /** The service's own machine-readable error code. */
  reason?: string;
  /** Class of the error, such as TypeError. */
  error: string;
  /** Positions in this extension's scripts, innermost first: `agent:12:345`. */
  frames: string[];
}

export interface Fault {
  /** For the user's eyes only. */
  message: string;
  diagnosis: Diagnosis;
}

export class Failure extends Error {
  constructor(
    readonly code: FailureCode,
    message: string,
    readonly details: Partial<Diagnosis> = {},
  ) {
    super(message);
  }
}

export const MAX_FRAMES = 8;
export const REASON = /^(?:\d{1,5}|[A-Z][A-Z\d_]{2,63}|[A-Z][A-Za-z]{2,63})$/;

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function diagnose(error: unknown): Fault {
  return {
    message: messageOf(error),
    diagnosis: {
      code: error instanceof Failure ? error.code : 'unexpected',
      error: error instanceof Error ? error.name : 'Unknown',
      frames: error instanceof Error ? framesOf(error.stack ?? '') : [],
      ...(error instanceof Failure ? error.details : {}),
    },
  };
}

/** Drops the address before the script name, since Firefox's is unique to each installation. */
const framesOf = (stack: string) =>
  Array.from(
    stack.matchAll(
      /-extension:\/\/[\w-]+\/(?:content-scripts\/)?(background|agent|page)\.js:(\d{1,7}):(\d{1,7})/g,
    ),
    ([, script, line, column]) => `${script}:${line}:${column}`,
  ).slice(0, MAX_FRAMES);

/** Finds the error code in an answer. Mastodon only sends sentences, so it has none. */
// biome-ignore lint/suspicious/noExplicitAny: each service has its own error format
export function reasonOf(body: any): string | undefined {
  const code = body?.errors?.[0]?.code ?? body?.error?.code ?? (body?.message ? body.error : undefined);
  return (typeof code === 'number' || typeof code === 'string') && REASON.test(String(code))
    ? String(code)
    : undefined;
}
