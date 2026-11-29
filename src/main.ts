import './adapters/ui/styles.css';
import {
  BrowserClipboardAdapter,
  BrowserFileTransferAdapter,
  CryptoIdGenerator,
  MediaQueryMotionAdapter,
  SystemClock,
} from './adapters/browser/browser-ports.js';
import { LocalStorageAdapter } from './adapters/storage/local-storage.js';
import { AppShell } from './adapters/ui/app-shell.js';
import { AppStore } from './application/store.js';
import { defaultNodeRegistry } from './domain/node-registry.js';

/** Composition Root — wires concrete browser adapters into the hexagonal application core. */
const ids = new CryptoIdGenerator();
const clock = new SystemClock();
const storage = new LocalStorageAdapter(window.localStorage);
const clipboard = new BrowserClipboardAdapter();
const fileTransfer = new BrowserFileTransferAdapter();
const motion = new MediaQueryMotionAdapter();

const store = new AppStore({
  storage,
  ids,
  clock,
  registry: defaultNodeRegistry,
});

const shell = new AppShell({
  doc: document,
  store,
  storage,
  ids,
  clock,
  clipboard,
  fileTransfer,
  motion,
  registry: defaultNodeRegistry,
});

void shell.start();
