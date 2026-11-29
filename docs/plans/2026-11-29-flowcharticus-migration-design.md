# Flow~Charticus v5 — Hexagonal Migration Design

**Source:** `C:\Users\JakeT\Downloads\FlowCharticus_v4_11.html`
**Target:** `C:\Users\JakeT\source\flowcharticus` (strict TypeScript + Vite + Vitest + `vite-plugin-singlefile` → `dist/FlowCharticus.html`)

## Architecture
Strict hexagonal dependency direction: `adapters → application → domain`.

1. **Domain (`src/domain/`)**: 100% pure TypeScript with zero DOM or browser APIs.
   - `types.ts`: Readonly domain models (`FlowDocument`, `Layer`, `FlowNode`, `FlowEdge`, `LayerPath`, `Selection`, `Viewport`). Every `FlowNode` uniformly has `link: LayerPath | null`.
   - `node-registry.ts`: Open Strategy/Registry (`NodeTypeRegistry`) eliminating all 12 scattered shape switches.
   - `geometry.ts`: Pure math (`boundaryPoint`, `edgeGeometry`, `wrapText`, `hitTestNode`, `findDropSpot`, `fitViewport`, `screenToWorld`, `worldToScreen`, `snapToGrid`).
   - `tree.ts`: Pure recursive tree queries and link-path transforms (`getLayerAt`, `findNode`, `findEdge`, `countDeep`, `getLayerNames`, `collectLayers`, `remapLinks`, `prefixLinks`, `layerSignature`).
   - `codec.ts`: Anti-Corruption Layer for v2/v3/v4 normalization, workspace migration, seed, and blank factories.
   - `commands.ts`: Pure Command Pattern (`executeCommand`) covering all 16 document mutations deterministically.
   - `history.ts`: Pure Memento history manager (cap 60, text-edit coalescing).

2. **Application (`src/application/`)**:
   - `ports.ts`: Async-ready `StoragePort`, `ClipboardPort`, `FileTransferPort`, `DialogPort`, `IdGeneratorPort`, `ClockPort`, `MotionPreferencePort`.
   - `store.ts`: Single reactive `AppStore` managing document, history, navigation, selection, mode, viewport cache, tooltip state, and persistence via `dispatch()`.
   - `interaction.ts`: Pure Pointer Interaction Finite State Machine (`idle | dragging-node | connecting | panning`).

3. **Adapters (`src/adapters/`)**:
   - `storage/local-storage.ts`: `LocalStorageAdapter` with v4 → v3 → v2 fallback and unreadable-backup preservation.
   - `storage/memory-storage.ts`: `InMemoryStorageAdapter` for deterministic tests.
   - `browser/browser-ports.ts`: Concrete browser adapters (`CryptoIdGenerator`, clipboard, file transfer, clock, reduced-motion).
   - `ui/`: Pure DOM/SVG renderers with O(1) incremental SVG updates during drag, deduplicated CSS dark theme, and accessible in-app modals replacing native `prompt`/`alert`/`confirm`.
