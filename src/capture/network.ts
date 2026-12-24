export type Body = NonNullable<ConstructorParameters<typeof Response>[0]>;

export interface Call {
  url: URL;
  body: Body | undefined;
  /** Parsed JSON; undefined for an empty response. */
  response: unknown;
}

export interface Tap {
  matches(url: URL, method: string): boolean;
  observe(call: Call): void | Promise<void>;
}

export interface Gate {
  matches(url: URL, method: string): boolean;
  run<T>(send: (csrf: string | undefined) => Promise<T>): Promise<T>;
}

export const readText = (body: Body | undefined) => new Response(body).text();
// biome-ignore lint/suspicious/noExplicitAny: request bodies are owned by the sites and checked by use
export const readJson = async (body: Body | undefined): Promise<any> => JSON.parse(await readText(body));

/** Watches the page's own requests. A failure here must never disturb the page. */
export function tapNetwork(taps: Tap[], onError: (error: unknown) => void, gate?: Gate) {
  let queue = Promise.resolve();
  const notify = (tap: Tap, url: URL, body: Body | undefined, text: string) => {
    queue = queue
      .then(() => tap.observe({ url, body, response: text ? JSON.parse(text) : undefined }))
      .catch(onError);
  };

  const nativeFetch = window.fetch;
  window.fetch = async function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
    const request = input instanceof Request ? input : undefined;
    const url = new URL(request?.url ?? String(input), location.href);
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    const tap = taps.find((candidate) => candidate.matches(url, method));
    let body: Body | undefined;
    let options = init;
    if (tap) {
      if (init?.body instanceof ReadableStream) {
        const [forPage, forTap] = init.body.tee();
        options = { ...init, body: forPage };
        body = forTap;
      } else body = init?.body ?? (request?.body ? request.clone().body : undefined) ?? undefined;
    }
    const response = gate?.matches(url, method)
      ? await gate.run((csrf) => {
          const headers = new Headers(options?.headers ?? request?.headers);
          if (csrf && headers.has('x-csrf-token')) headers.set('x-csrf-token', csrf);
          return nativeFetch.call(window, input, { ...options, headers });
        })
      : await nativeFetch.call(window, input, options);
    if (tap && response.ok)
      response
        .clone()
        .text()
        .then((text) => notify(tap, url, body, text), onError);
    return response;
  };

  const sent = new WeakMap<XMLHttpRequest, { url: URL; method: string; async: boolean; csrf?: string }>();
  const { open, send, setRequestHeader } = XMLHttpRequest.prototype;
  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    target: string | URL,
    async: boolean = true,
    ...rest: (string | null | undefined)[]
  ) {
    sent.set(this, { url: new URL(target, location.href), method: method.toUpperCase(), async });
    return open.call(this, method, target, async, ...rest);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    const call = sent.get(this);
    // Held back until sending: a header cannot be replaced once set.
    if (call?.async && gate?.matches(call.url, call.method) && name.toLowerCase() === 'x-csrf-token')
      call.csrf = value;
    else setRequestHeader.call(this, name, value);
  };
  XMLHttpRequest.prototype.send = function (body) {
    const call = sent.get(this);
    if (!call) return send.call(this, body);
    const tap = taps.find((candidate) => candidate.matches(call.url, call.method));
    if (tap)
      this.addEventListener('load', () => {
        if (this.status < 200 || this.status >= 300) return;
        const text = this.responseType === 'json' ? JSON.stringify(this.response) : this.responseText;
        notify(tap, call.url, (body as Body | null) ?? undefined, text);
      });
    if (!call.async || !gate?.matches(call.url, call.method)) return send.call(this, body);
    void gate.run(
      (csrf) =>
        new Promise<void>((resolve) => {
          // The page aborted while waiting.
          if (this.readyState !== XMLHttpRequest.OPENED) return resolve();
          this.addEventListener('loadend', () => resolve(), { once: true });
          const token = call.csrf === undefined ? undefined : (csrf ?? call.csrf);
          if (token !== undefined) setRequestHeader.call(this, 'x-csrf-token', token);
          send.call(this, body);
        }),
    );
  };
}
