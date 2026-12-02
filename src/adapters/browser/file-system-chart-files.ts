import {
  FilePermissionError,
  type ChartFile,
  type ChartFilePort,
} from '../../application/ports.js';

// The File System Access API is only in Chromium browsers and is not in TypeScript's DOM library
interface WritableStreamLike {
  write(content: string): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

export interface FileHandleLike {
  readonly name: string;
  getFile(): Promise<{ text(): Promise<string> }>;
  createWritable(): Promise<WritableStreamLike>;
  requestPermission?(descriptor: { mode: 'readwrite' }): Promise<string>;
}

export interface FilePickerHost {
  showOpenFilePicker?(options: object): Promise<FileHandleLike[]>;
  showSaveFilePicker?(options: object): Promise<FileHandleLike>;
}

const PICKER_OPTIONS = {
  id: 'flowcharticus',
  types: [{ description: 'Flowchart JSON', accept: { 'application/json': ['.json'] } }],
};

function isCancel(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

/** Puts the browser's refusal of permission into the port's own terms. */
function translate(error: unknown): unknown {
  return error instanceof Error && error.name === 'NotAllowedError'
    ? new FilePermissionError({ cause: error })
    : error;
}

class HandleChartFile implements ChartFile {
  constructor(private readonly handle: FileHandleLike) {}

  get name(): string {
    return this.handle.name;
  }

  async read(): Promise<string> {
    try {
      return await (await this.handle.getFile()).text();
    } catch (error) {
      throw translate(error);
    }
  }

  /** Replaces the file contents. The browser only swaps the new file in once close() succeeds. */
  async write(content: string): Promise<void> {
    const stream = await this.handle.createWritable().catch((error: unknown) => {
      throw translate(error);
    });
    try {
      await stream.write(content);
      await stream.close();
    } catch (error) {
      await stream.abort?.().catch(() => undefined);
      throw translate(error);
    }
  }
}

/** ChartFilePort backed by the browser's file explorer dialogs (Chrome and Edge). */
export class FileSystemChartFiles implements ChartFilePort {
  constructor(private readonly host: FilePickerHost) {}

  isSupported(): boolean {
    return (
      typeof this.host.showOpenFilePicker === 'function' &&
      typeof this.host.showSaveFilePicker === 'function'
    );
  }

  async pickOpen(): Promise<ChartFile | null> {
    let handle: FileHandleLike | undefined;
    try {
      [handle] = (await this.host.showOpenFilePicker?.(PICKER_OPTIONS)) ?? [];
    } catch (error) {
      if (isCancel(error)) return null;
      throw translate(error);
    }
    if (!handle) return null;

    // Ask for write access up front; if that does not happen, the browser asks again on save
    try {
      await handle.requestPermission?.({ mode: 'readwrite' });
    } catch {
      // Reading still works, and saving reports its own error
    }
    return new HandleChartFile(handle);
  }

  async pickNew(suggestedName: string): Promise<ChartFile | null> {
    try {
      const handle = await this.host.showSaveFilePicker?.({ ...PICKER_OPTIONS, suggestedName });
      return handle ? new HandleChartFile(handle) : null;
    } catch (error) {
      if (isCancel(error)) return null;
      throw translate(error);
    }
  }
}
