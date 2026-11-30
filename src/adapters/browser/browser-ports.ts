import type {
  ClipboardPort,
  ClockPort,
  FileTransferPort,
  FullscreenPort,
  IdGenerator,
  MotionPreferencePort,
} from '../../application/ports.js';
import { sanitizeFileName } from '../../domain/file-name.js';

const BASE36_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
const ID_TOKEN_LENGTH = 8;
const REVOKE_DELAY_MS = 1000;

function generateCryptoToken(cryptoSource: Crypto): string {
  const bytes = new Uint8Array(ID_TOKEN_LENGTH);
  cryptoSource.getRandomValues(bytes);
  let token = '';
  for (const byte of bytes) {
    token += BASE36_ALPHABET[byte % BASE36_ALPHABET.length] ?? '0';
  }
  return token;
}

function generateMathRandomToken(): string {
  let token = '';
  for (let index = 0; index < ID_TOKEN_LENGTH; index += 1) {
    const randomIndex = Math.floor(Math.random() * BASE36_ALPHABET.length);
    token += BASE36_ALPHABET[randomIndex] ?? '0';
  }
  return token;
}

/** Generates compact 8-char alphanumeric IDs using Web Crypto with Math.random fallback. */
export class CryptoIdGenerator implements IdGenerator {
  /** Returns a compact URL-safe ID, optionally prepended with prefix. */
  nextId(prefix = ''): string {
    const cryptoObj = globalThis.crypto;
    const token =
      cryptoObj && typeof cryptoObj.getRandomValues === 'function'
        ? generateCryptoToken(cryptoObj)
        : generateMathRandomToken();
    return `${prefix}${token}`;
  }
}

/** Deterministic sequential ID generator for predictable unit and integration tests. */
export class SequenceIdGenerator implements IdGenerator {
  private counter: number;

  constructor(start = 1) {
    this.counter = start;
  }

  /** Returns the next deterministic sequential ID with optional prefix. */
  nextId(prefix = 'id'): string {
    const id = `${prefix}${this.counter}`;
    this.counter += 1;
    return id;
  }

  /** Resets the internal counter to the specified starting number. */
  reset(start = 1): void {
    this.counter = start;
  }
}

/** ClockPort implementation wrapping standard Date.now and global timer functions. */
export class SystemClock implements ClockPort {
  /** Returns the current epoch timestamp in milliseconds. */
  now(): number {
    return Date.now();
  }

  /** Schedules a callback after ms milliseconds using globalThis.setTimeout. */
  setTimeout(fn: () => void, ms: number): number {
    return globalThis.setTimeout(fn, ms);
  }

  /** Cancels a scheduled timeout using globalThis.clearTimeout. */
  clearTimeout(id: number): void {
    globalThis.clearTimeout(id);
  }
}

/** ClipboardPort implementation backed by navigator.clipboard.writeText. */
export class BrowserClipboardAdapter implements ClipboardPort {
  /** Attempts to write text to the system clipboard, resolving false on failure. */
  async copyText(text: string): Promise<boolean> {
    if (typeof navigator === 'undefined') {
      return false;
    }
    const clipboard = navigator.clipboard;
    if (!clipboard || typeof clipboard.writeText !== 'function') {
      return false;
    }

    try {
      await clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
}

/** FileTransferPort implementation that triggers JSON file downloads via Blob + anchor. */
export class BrowserFileTransferAdapter implements FileTransferPort {
  /** Triggers a browser download for the given JSON content and sanitized filename. */
  downloadJson(filename: string, content: string): void {
    if (
      typeof document === 'undefined' ||
      !document.body ||
      typeof URL === 'undefined' ||
      typeof Blob === 'undefined'
    ) {
      return;
    }

    const blob = new Blob([content], { type: 'application/json' });
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = sanitizeFileName(filename);

    document.body.appendChild(anchor);
    try {
      anchor.click();
    } finally {
      anchor.remove();
      globalThis.setTimeout(() => {
        URL.revokeObjectURL(objectUrl);
      }, REVOKE_DELAY_MS);
    }
  }
}

/** MotionPreferencePort implementation querying the prefers-reduced-motion media query. */
export class MediaQueryMotionAdapter implements MotionPreferencePort {
  /** Returns true when the user agent indicates reduced-motion preference. */
  prefersReducedMotion(): boolean {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    try {
      return Boolean(window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch {
      return false;
    }
  }
}

/** FullscreenPort implementation using the browser's Fullscreen API. */
export class BrowserFullscreenAdapter implements FullscreenPort {
  constructor(private readonly doc: Document) {}

  isSupported(): boolean {
    return this.doc.fullscreenEnabled === true;
  }

  isActive(): boolean {
    return Boolean(this.doc.fullscreenElement);
  }

  async toggle(): Promise<void> {
    try {
      if (this.isActive()) await this.doc.exitFullscreen();
      else await this.doc.documentElement.requestFullscreen();
    } catch {
      // The button stays as it was, which shows that nothing happened
    }
  }

  onChange(listener: () => void): void {
    this.doc.addEventListener('fullscreenchange', listener);
  }
}
