import type { IdGenerator } from '../domain/types.js';

export type { IdGenerator };

/** The user has not allowed the chart file to be used. */
export class FilePermissionError extends Error {
  constructor(options?: ErrorOptions) {
    super('Permission to use the file was not granted', options);
    this.name = 'FilePermissionError';
  }
}

/**
 * A chart file the user has chosen. read and write reject when the file cannot be used, with
 * FilePermissionError if that is for want of permission. The pickers do the same.
 */
export interface ChartFile {
  readonly name: string;
  read(): Promise<string>;
  write(content: string): Promise<void>;
}

/** Port for letting the user choose chart files. Both pickers resolve null when cancelled. */
export interface ChartFilePort {
  isSupported(): boolean;
  pickOpen(): Promise<ChartFile | null>;
  pickNew(suggestedName: string): Promise<ChartFile | null>;
}

/** Options accepted by ConfirmPort.confirm. */
export interface ConfirmDialogOptions {
  readonly title: string;
  readonly message: string;
  readonly confirmLabel?: string;
  readonly danger?: boolean;
}

/** Port for asking the user to agree to something. */
export interface ConfirmPort {
  confirm(options: ConfirmDialogOptions): Promise<boolean>;
}
