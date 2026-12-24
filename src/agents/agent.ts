import type { CapturedMedia } from '../core/messages';
import { type Account, type AccountId, type Media, mediaKind, type Ref, type Thread } from '../core/model';

/** Acts on one service from a page of its origin, with the session stored there. */
export interface Agent {
  accounts(): Promise<Account[]>;
  /** Yields each post as soon as it exists, so an interrupted thread can be continued. */
  publish(account: AccountId, thread: Thread): AsyncGenerator<Ref>;
  resolveMedia(media: CapturedMedia, author: AccountId): Promise<Media>;
}

export class NotLoggedIn extends Error {
  constructor() {
    super('ログインしていません');
  }
}

export async function request(url: string | URL, init?: RequestInit): Promise<Response> {
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`${describe(await response.text())}（${response.status}）`);
  return response;
}

function describe(body: string): string {
  try {
    const data = JSON.parse(body);
    const error = data.errors?.[0] ?? data.error;
    return error?.message ?? data.message ?? (typeof error === 'string' ? error : body.slice(0, 200));
  } catch {
    return 'サーバーがエラーを返しました';
  }
}

export async function download(media: CapturedMedia): Promise<Media> {
  const blob = media.blob ?? (await (await request(media.url ?? '')).blob());
  return { blob, kind: mediaKind(blob.type), alt: media.alt, sensitive: media.sensitive };
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Undefined when the image host does not allow reading; the interface then shows an initial. */
export async function thumbnail(url: string | null | undefined): Promise<string | undefined> {
  if (!url) return undefined;
  try {
    const bitmap = await createImageBitmap(await (await request(url)).blob());
    const canvas = new OffscreenCanvas(64, 64);
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, 64, 64);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/webp' })).arrayBuffer());
    return `data:image/webp;base64,${btoa(String.fromCharCode(...bytes))}`;
  } catch {
    return undefined;
  }
}

export interface FittedImage {
  blob: Blob;
  width: number;
  height: number;
}

/** Re-encodes only when the service would reject the original. */
export async function fitImage(source: Blob, maxBytes: number, maxSide: number): Promise<FittedImage> {
  const bitmap = await createImageBitmap(source);
  const accepted = ['image/jpeg', 'image/png', 'image/webp'].includes(source.type);
  let scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  if (accepted && scale === 1 && source.size <= maxBytes)
    return { blob: source, width: bitmap.width, height: bitmap.height };
  for (; ; scale *= 0.8) {
    const width = Math.round(bitmap.width * scale);
    const height = Math.round(bitmap.height * scale);
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('画像を変換できませんでした');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0, width, height);
    for (const quality of [0.92, 0.8]) {
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
      if (blob.size <= maxBytes) return { blob, width, height };
    }
  }
}

export function videoSize(
  blob: Blob,
): Promise<{ width: number; height: number; seconds: number } | undefined> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    const url = URL.createObjectURL(blob);
    const finish = (size?: { width: number; height: number; seconds: number }) => {
      URL.revokeObjectURL(url);
      resolve(size);
    };
    video.preload = 'metadata';
    video.onloadedmetadata = () =>
      finish(
        video.videoWidth
          ? { width: video.videoWidth, height: video.videoHeight, seconds: video.duration }
          : undefined,
      );
    video.onerror = () => finish();
    video.src = url;
  });
}
