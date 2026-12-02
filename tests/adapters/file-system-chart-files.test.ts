import { describe, expect, it, vi } from 'vitest';
import { FilePermissionError } from '../../src/application/ports.js';
import {
  FileSystemChartFiles,
  type FileHandleLike,
} from '../../src/adapters/browser/file-system-chart-files.js';

function makeHandle(overrides: Partial<FileHandleLike> = {}) {
  const stream = {
    write: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    abort: vi.fn(async () => undefined),
  };
  const handle: FileHandleLike = {
    name: 'chart.json',
    getFile: async () => ({ text: async () => 'contents' }),
    createWritable: async () => stream,
    requestPermission: vi.fn(async () => 'granted'),
    ...overrides,
  };
  return { handle, stream };
}

const abort = () => Object.assign(new Error('cancelled'), { name: 'AbortError' });

describe('FileSystemChartFiles', () => {
  it('is supported only when both pickers exist', () => {
    expect(new FileSystemChartFiles({}).isSupported()).toBe(false);
    const host = {
      showOpenFilePicker: async () => [],
      showSaveFilePicker: async () => makeHandle().handle,
    };
    expect(new FileSystemChartFiles(host).isSupported()).toBe(true);
  });

  it('opens a file, asks for write access, and reads and writes it', async () => {
    const { handle, stream } = makeHandle();
    const files = new FileSystemChartFiles({ showOpenFilePicker: async () => [handle] });

    const file = await files.pickOpen();
    expect(file?.name).toBe('chart.json');
    expect(handle.requestPermission).toHaveBeenCalledWith({ mode: 'readwrite' });
    await expect(file?.read()).resolves.toBe('contents');

    await file?.write('new contents');
    expect(stream.write).toHaveBeenCalledWith('new contents');
    expect(stream.close).toHaveBeenCalled();
  });

  it('still opens the file when asking for write access fails', async () => {
    const { handle } = makeHandle({
      requestPermission: async () => {
        throw new Error('no activation');
      },
    });
    const files = new FileSystemChartFiles({ showOpenFilePicker: async () => [handle] });
    await expect(files.pickOpen()).resolves.not.toBeNull();
  });

  it('abandons a write that fails, leaving the file as it was', async () => {
    const { handle, stream } = makeHandle();
    stream.write.mockRejectedValue(new Error('disk full'));
    const files = new FileSystemChartFiles({ showSaveFilePicker: async () => handle });

    const file = await files.pickNew('chart.json');
    await expect(file?.write('x')).rejects.toThrow('disk full');
    expect(stream.abort).toHaveBeenCalled();
    expect(stream.close).not.toHaveBeenCalled();
  });

  it('resolves null when cancelled and passes other errors on', async () => {
    let error = abort();
    const fail = async () => {
      throw error;
    };
    const files = new FileSystemChartFiles({
      showOpenFilePicker: fail,
      showSaveFilePicker: fail,
    });
    await expect(files.pickOpen()).resolves.toBeNull();
    await expect(files.pickNew('a.json')).resolves.toBeNull();

    error = new Error('blocked');
    await expect(files.pickOpen()).rejects.toThrow('blocked');
    await expect(files.pickNew('a.json')).rejects.toThrow('blocked');
  });

  it('reports a refusal of permission in the terms of the port', async () => {
    const refuse = async (): Promise<never> => {
      throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    };
    const { handle } = makeHandle({ getFile: refuse, createWritable: refuse });
    const file = await new FileSystemChartFiles({
      showSaveFilePicker: async () => handle,
    }).pickNew('a.json');
    await expect(file?.read()).rejects.toThrow(FilePermissionError);
    await expect(file?.write('x')).rejects.toThrow(FilePermissionError);

    const { handle: failing, stream } = makeHandle();
    stream.close.mockImplementation(refuse);
    const files = new FileSystemChartFiles({
      showOpenFilePicker: refuse,
      showSaveFilePicker: async () => failing,
    });
    await expect(files.pickOpen()).rejects.toThrow(FilePermissionError);
    await expect((await files.pickNew('a.json'))?.write('x')).rejects.toThrow(FilePermissionError);
  });

  it('resolves null when there is nothing to pick with', async () => {
    const files = new FileSystemChartFiles({});
    await expect(files.pickOpen()).resolves.toBeNull();
    await expect(files.pickNew('a.json')).resolves.toBeNull();
  });
});
