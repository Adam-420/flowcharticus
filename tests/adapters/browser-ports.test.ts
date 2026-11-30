import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BrowserClipboardAdapter,
  BrowserFileTransferAdapter,
  CryptoIdGenerator,
  MediaQueryMotionAdapter,
  SequenceIdGenerator,
  SystemClock,
  BrowserFullscreenAdapter,
} from '../../src/adapters/browser/browser-ports.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

import { sanitizeFileName } from '../../src/domain/file-name.js';

describe('SequenceIdGenerator', () => {
  it('generates sequential deterministic IDs with default and custom prefixes', () => {
    const ids = new SequenceIdGenerator();

    expect(ids.nextId()).toBe('id1');
    expect(ids.nextId()).toBe('id2');
    expect(ids.nextId('n')).toBe('n3');
    expect(ids.nextId('e')).toBe('e4');
  });

  it('supports custom initial counter and reset', () => {
    const ids = new SequenceIdGenerator(10);
    expect(ids.nextId('node_')).toBe('node_10');
    expect(ids.nextId('node_')).toBe('node_11');

    ids.reset(1);
    expect(ids.nextId()).toBe('id1');
  });
});

describe('CryptoIdGenerator', () => {
  it('uses crypto.getRandomValues when available to produce 8-char alphanumeric IDs', () => {
    const getRandomValues = vi.fn(<T extends ArrayBufferView>(arr: T): T => {
      const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
      for (let i = 0; i < bytes.length; i += 1) {
        bytes[i] = i;
      }
      return arr;
    });
    vi.stubGlobal('crypto', { getRandomValues });

    const ids = new CryptoIdGenerator();
    const plain = ids.nextId();
    const prefixed = ids.nextId('n');

    expect(getRandomValues).toHaveBeenCalledTimes(2);
    expect(plain).toMatch(/^[0-9a-z]{8}$/);
    expect(prefixed).toMatch(/^n[0-9a-z]{8}$/);
  });

  it('falls back to Math.random when crypto.getRandomValues is unavailable', () => {
    vi.stubGlobal('crypto', undefined);
    const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0);

    const ids = new CryptoIdGenerator();
    const id = ids.nextId('e');

    expect(randomSpy).toHaveBeenCalled();
    expect(id).toBe('e00000000');
  });

  it('generates distinct IDs in default runtime', () => {
    const ids = new CryptoIdGenerator();
    const seen = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      seen.add(ids.nextId());
    }
    expect(seen.size).toBe(50);
  });
});

describe('SystemClock', () => {
  it('delegates now() to Date.now', () => {
    const clock = new SystemClock();
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);

    expect(clock.now()).toBe(1_700_000_000_000);
  });

  it('delegates setTimeout and clearTimeout to global timers', () => {
    vi.useFakeTimers();
    const clock = new SystemClock();
    const fired = vi.fn();
    const cancelled = vi.fn();

    clock.setTimeout(fired, 250);
    const cancelledId = clock.setTimeout(cancelled, 250);
    clock.clearTimeout(cancelledId);

    vi.advanceTimersByTime(250);
    expect(fired).toHaveBeenCalledTimes(1);
    expect(cancelled).not.toHaveBeenCalled();
  });
});

describe('BrowserClipboardAdapter', () => {
  it('copies text via navigator.clipboard.writeText and returns true', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    const clipboard = new BrowserClipboardAdapter();
    await expect(clipboard.copyText('hello world')).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith('hello world');
  });

  it('returns false when navigator.clipboard.writeText rejects', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('Permission denied'));
    vi.stubGlobal('navigator', { clipboard: { writeText } });

    const clipboard = new BrowserClipboardAdapter();
    await expect(clipboard.copyText('hello')).resolves.toBe(false);
  });

  it('returns false safely when navigator or clipboard API is unavailable', async () => {
    vi.stubGlobal('navigator', undefined);

    const clipboard = new BrowserClipboardAdapter();
    await expect(clipboard.copyText('hello')).resolves.toBe(false);
  });
});

describe('BrowserFileTransferAdapter', () => {
  it('sanitizes export filenames into FlowCharticus_<title>.json', () => {
    expect(sanitizeFileName('Example: sample lifecycle')).toBe(
      'FlowCharticus_Example_sample_lifecycle.json',
    );
    expect(sanitizeFileName('')).toBe('FlowCharticus_Flowchart.json');
    expect(sanitizeFileName('   ///   ')).toBe('FlowCharticus_Flowchart.json');
    expect(sanitizeFileName('FlowCharticus_My_Chart.json')).toBe('FlowCharticus_My_Chart.json');
    expect(sanitizeFileName('a'.repeat(100))).toBe(`FlowCharticus_${'a'.repeat(70)}.json`);
  });

  it('creates Blob, ObjectURL, triggers anchor download click, removes anchor, and revokes URL', () => {
    vi.useFakeTimers();

    const anchor = {
      href: '',
      download: '',
      click: vi.fn(),
      remove: vi.fn(),
    };
    const appendChild = vi.fn();
    const createElement = vi.fn().mockReturnValue(anchor);
    const createObjectURL = vi.fn().mockReturnValue('blob:flowchart-1');
    const revokeObjectURL = vi.fn();

    vi.stubGlobal('document', {
      createElement,
      body: { appendChild },
    });
    vi.stubGlobal('URL', {
      createObjectURL,
      revokeObjectURL,
    });

    const transfer = new BrowserFileTransferAdapter();
    transfer.downloadJson('Lab Process: v1', '{"title":"Lab Process: v1"}');

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blobArg = createObjectURL.mock.calls[0]?.[0];
    expect(blobArg).toBeInstanceOf(Blob);
    expect((blobArg as Blob).type).toBe('application/json');

    expect(createElement).toHaveBeenCalledWith('a');
    expect(anchor.href).toBe('blob:flowchart-1');
    expect(anchor.download).toBe('FlowCharticus_Lab_Process_v1.json');
    expect(appendChild).toHaveBeenCalledWith(anchor);
    expect(anchor.click).toHaveBeenCalledTimes(1);
    expect(anchor.remove).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1000);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:flowchart-1');
  });
});

describe('MediaQueryMotionAdapter', () => {
  it('returns true when prefers-reduced-motion matches', () => {
    const matchMedia = vi.fn().mockReturnValue({ matches: true });
    vi.stubGlobal('window', { matchMedia });

    const motion = new MediaQueryMotionAdapter();
    expect(motion.prefersReducedMotion()).toBe(true);
    expect(matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)');
  });

  it('returns false when prefers-reduced-motion does not match', () => {
    const matchMedia = vi.fn().mockReturnValue({ matches: false });
    vi.stubGlobal('window', { matchMedia });

    const motion = new MediaQueryMotionAdapter();
    expect(motion.prefersReducedMotion()).toBe(false);
  });

  it('returns false safely when window or matchMedia is unavailable', () => {
    vi.stubGlobal('window', undefined);

    const motion = new MediaQueryMotionAdapter();
    expect(motion.prefersReducedMotion()).toBe(false);
  });
});

describe('BrowserFullscreenAdapter', () => {
  it('enters and leaves full screen, ignoring a refusal', async () => {
    const doc = {
      fullscreenEnabled: true,
      fullscreenElement: null as object | null,
      documentElement: { requestFullscreen: vi.fn().mockResolvedValue(undefined) },
      exitFullscreen: vi.fn().mockRejectedValue(new Error('refused')),
      addEventListener: vi.fn(),
    };
    const adapter = new BrowserFullscreenAdapter(doc as unknown as Document);
    const listener = vi.fn();
    adapter.onChange(listener);

    expect(adapter.isSupported()).toBe(true);
    await adapter.toggle();
    expect(doc.documentElement.requestFullscreen).toHaveBeenCalled();
    doc.fullscreenElement = {};
    expect(adapter.isActive()).toBe(true);
    await expect(adapter.toggle()).resolves.toBeUndefined();
    expect(doc.exitFullscreen).toHaveBeenCalled();
    expect(doc.addEventListener).toHaveBeenCalledWith('fullscreenchange', listener);
  });
});
