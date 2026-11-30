import './adapters/ui/styles.css';
import {
  BrowserClipboardAdapter,
  BrowserFileTransferAdapter,
  BrowserFullscreenAdapter,
  CryptoIdGenerator,
  MediaQueryMotionAdapter,
  SystemClock,
} from './adapters/browser/browser-ports.js';
import {
  FileSystemChartFiles,
  type FilePickerHost,
} from './adapters/browser/file-system-chart-files.js';
import { LocalPreferencesAdapter } from './adapters/storage/local-preferences.js';
import { AppShell } from './adapters/ui/app-shell.js';
import { AppStore } from './application/store.js';
import { defaultNodeRegistry } from './domain/node-registry.js';

/** Composition Root — wires concrete browser adapters into the hexagonal application core. */
const ids = new CryptoIdGenerator();
const clock = new SystemClock();
const preferences = new LocalPreferencesAdapter();
const files = new FileSystemChartFiles(window as FilePickerHost);
const clipboard = new BrowserClipboardAdapter();
const fileTransfer = new BrowserFileTransferAdapter();
const motion = new MediaQueryMotionAdapter();
const fullscreen = new BrowserFullscreenAdapter(document);

const store = new AppStore({
  files,
  ids,
  registry: defaultNodeRegistry,
});

const shell = new AppShell({
  doc: document,
  store,
  preferences,
  ids,
  clock,
  clipboard,
  fileTransfer,
  motion,
  fullscreen,
  registry: defaultNodeRegistry,
});

shell.start();
