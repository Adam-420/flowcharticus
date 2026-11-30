import type { ChartFile, ChartFilePort } from '../../application/ports.js';

/** A chart file held in memory, with a switch for simulating write failures. */
export class InMemoryChartFile implements ChartFile {
  readonly writes: string[] = [];
  failWrite: Error | null = null;

  constructor(
    readonly name: string,
    public content = '',
  ) {}

  async read(): Promise<string> {
    return this.content;
  }

  async write(content: string): Promise<void> {
    if (this.failWrite) {
      throw this.failWrite;
    }
    this.writes.push(content);
    this.content = content;
  }
}

/** ChartFilePort for tests. Set nextOpen / nextNew to choose what the "user" picks. */
export class InMemoryChartFiles implements ChartFilePort {
  supported = true;
  nextOpen: ChartFile | null = null;
  nextNew: ChartFile | null = null;
  readonly suggestedNames: string[] = [];

  isSupported(): boolean {
    return this.supported;
  }

  async pickOpen(): Promise<ChartFile | null> {
    return this.nextOpen;
  }

  async pickNew(suggestedName: string): Promise<ChartFile | null> {
    this.suggestedNames.push(suggestedName);
    return this.nextNew;
  }
}
