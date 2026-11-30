# Flow~Charticus v5

A recursive, multi-layer flowchart editor and presenter that builds to a single offline-ready HTML file (`dist/FlowCharticus.html`) with zero runtime dependencies.

## Quick Start

You need [Node.js](https://nodejs.org/) installed: version 22.13 or newer within 22, version 24, or version 26 and later.

```bash
npm install            # Install dev/build/test tools (first time only)
npm run dev            # Live preview that refreshes as you save
npm test               # Run the unit & UI integration tests
npm run test:coverage  # Run tests with v8 coverage report
npm run build          # Typecheck + build standalone dist/FlowCharticus.html
```

## Architecture

Flow~Charticus v5 follows a strict **Hexagonal Architecture (Ports & Adapters)** with zero runtime framework dependencies:

- `src/domain/` — Pure TypeScript domain core (node type registry, geometry, recursive tree transforms, document codec, immutable commands, undo/redo history). Zero browser or DOM imports.
- `src/application/` — Ports (interfaces), reactive `AppStore`, and pure pointer interaction finite-state machine (`InteractionFSM`).
- `src/adapters/` — Concrete browser adapters (`LocalStorageAdapter`, `InMemoryStorageAdapter`, SVG canvas with incremental drag updates, outline, breadcrumbs, inspector, accessible in-app modals).
- `src/main.ts` — Thin composition root wiring adapters into `AppStore`.

## Where to Change Things

| What you want to change                                                           | File to open                            |
| --------------------------------------------------------------------------------- | --------------------------------------- |
| Colours, fonts, spacing, dark/light theme                                         | `src/adapters/ui/styles.css`            |
| Shapes (sizes, labels, icons, or adding a new shape)                              | `src/domain/node-registry.ts`           |
| Shape colours (a new shape needs its own `.t-<id>` rule, or it draws solid black) | `src/adapters/ui/styles.css`            |
| The built-in lab example chart or blank chart                                     | `src/domain/codec.ts`                   |
| How arrows curve, text wraps, or snapping works                                   | `src/domain/geometry.ts`                |
| How actions behave (add, move, nest, delete, link)                                | `src/domain/commands.ts`                |
| The right-hand Details / Inspector sidebar                                        | `src/adapters/ui/side-renderer.ts`      |
| The left-hand Flowchart Layers tree                                               | `src/adapters/ui/outline-renderer.ts`   |
| The top bar, keyboard shortcuts, or splash screen                                 | `src/adapters/ui/app-shell.ts`          |
| The canvas drawing and dragging                                                   | `src/adapters/ui/canvas-renderer.ts`    |
| Saving and loading from browser storage                                           | `src/adapters/storage/local-storage.ts` |

## Saving Changes to GitHub

Check that `npm test` and `npm run build` pass, then:

```bash
git add -A
git commit -m "Describe what you changed"
git push
```

On `main`, `git push` goes to the `github` remote.
