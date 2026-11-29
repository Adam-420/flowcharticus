# Flow~Charticus v5

A recursive, multi-layer flowchart editor and presenter that builds to a single offline-ready HTML file (`dist/FlowCharticus.html`) with zero runtime dependencies.

> **New to this codebase or coming from `FlowCharticus_v4_11.html`?**
> Read the plain-English walkthrough: [**Guide for Adam**](docs/GUIDE_FOR_ADAM.md).

## Quick Start

```bash
npm install            # Install dev/build/test tools
npm run dev            # Live dev server
npm test               # Run all 135 unit & UI integration tests
npm run test:coverage  # Run tests with v8 coverage report
npm run build          # Typecheck + build standalone dist/FlowCharticus.html
```

## Architecture

Flow~Charticus v5 follows a strict **Hexagonal Architecture (Ports & Adapters)** with zero runtime framework dependencies:

- `src/domain/` — Pure TypeScript domain core (node type registry, geometry, recursive tree transforms, v2/v3/v4 codec, immutable commands, undo/redo history). Zero browser or DOM imports.
- `src/application/` — Ports (interfaces), reactive `AppStore`, and pure pointer interaction finite-state machine (`InteractionFSM`).
- `src/adapters/` — Concrete browser adapters (`LocalStorageAdapter`, `InMemoryStorageAdapter`, SVG canvas with incremental drag updates, outline, breadcrumbs, inspector, accessible in-app modals).
- `src/main.ts` — Thin composition root wiring adapters into `AppStore`.
- `docs/plans/` — Architecture design doc and migration tracker.
