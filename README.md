# Flow~Charticus v5

A recursive, multi-layer flowchart editor and presenter that builds to a single offline-ready HTML file (`dist/FlowCharticus.html`) with zero runtime dependencies.

## Quick Start

You need [Node.js](https://nodejs.org/) installed: version 22.13 or newer within 22, version 24, or version 26 and later.

```bash
npm install            # Install dev/build/test tools (first time only)
npm run dev            # Live preview that refreshes as you save
npm test               # Run the unit & UI integration tests
npm run test:coverage  # Run tests with v8 coverage report
npm run lint           # Check the code for common mistakes
npm run format         # Tidy the formatting of all files
npm run check          # Everything GitHub checks: format, lint, core typecheck, tests, build
npm run build          # Typecheck + build standalone dist/FlowCharticus.html
```

## Charts and Saving

The app opens on a start screen where you choose **Open chart file** or **New chart file**. Your chart lives in that JSON file.

- Nothing is written until you press **Save** or **Ctrl+S**. The top bar shows whether there are unsaved changes, and the **Save** button pulses while there are, in a colour chosen for each theme. **New**, **Open file**, **Save** and **Save as** are in the **File** menu at the top left, beside **Undo** and **Redo**; theme and background settings are in the **View** menu; rename the chart with the pencil on the top layer in the Layers panel.
- **Present mode works from the keyboard:** arrows move between steps, **Enter** opens a sub-flow, **Backspace** goes up, **Space** opens or closes a step's notes (several can stay open), **L** follows a link (**Alt+Left** returns), **F** fits the chart and **Esc** goes up. In edit mode, **Ctrl+C**, **Ctrl+X** and **Ctrl+V** copy, cut and paste a step with everything under it, also into another chart opened afterwards.
- **Save as** (**Alt+Shift+S**) writes a copy under another name and carries on in the copy. **New** creates a blank chart file and **Open file** switches to an existing one.
- A step's notes are either **Information only** (one box) or **Process model** (Inputs, Outputs, Resources and Controls), chosen in the details panel.
- In edit mode, **Sym** (beside **Fit**) arranges the current layer symmetrically around its start step: **Top down**, **Left to right** or **Radial**. Sliders adjust the spacing (or ring size and turn), and **Flip branches** mirrors the order. Changes apply straight away; one **Undo** reverses everything done while the panel was open. Each layer’s settings are saved in the chart file; a layer not yet arranged starts from the last settings you used.
- The **?** button at the top right lists the controls, and the button beside it shows the app full screen.
- Only theme, panel visibility and Sym settings are kept in browser storage.
- Saving to a file needs **Chrome or Edge** on a computer. Other browsers show a message on the start screen.

## Architecture

Flow~Charticus v5 follows a **Hexagonal Architecture (Ports & Adapters)** with zero runtime framework dependencies.

- `src/domain/` — Pure TypeScript domain core (node type registry, geometry, recursive tree transforms, document codec, immutable commands, undo/redo history). Zero browser or DOM imports.
- `src/application/` — The reactive `AppStore`, the pure pointer interaction state machine, and the core's ports: `inbound-ports.ts` (what the store offers, grouped into queries, editing, navigation, viewport, notes, files, notifications and subscription) and `ports.ts` (what the store needs: chart files, ids and a confirmation question).
- `src/adapters/ui-ports.ts` — Ports that only the user interface calls (dialogs, timers, reduced motion, full screen, preferences).
- `src/adapters/ui/`, `storage/`, `browser/` — The SVG canvas, panels and dialogs; preferences and in-memory test doubles; file access and other browser APIs.
- `src/main.ts` — The composition root, which creates the adapters and the node registry and hands them to the store and the app shell.

Lint enforces that the domain and application layers do not import outwards, that the three adapter folders do not import one another, and that the only application modules adapters import are the ports and the interaction state machine, never the store. A separate typecheck keeps browser APIs out of the domain and application layers.

The UI is not sealed off from the core behind ports alone. It also calls these directly: the interaction state machine, and pure domain helpers for drawing (geometry, note card placement, note fields, layer path keys, default Sym settings and the node registry it is given). The storage adapter uses the domain's parser for saved Sym settings.

## Where to Change Things

| What you want to change                                                           | File to open                                      |
| --------------------------------------------------------------------------------- | ------------------------------------------------- |
| Colours, fonts, spacing, colour themes                                            | `src/adapters/ui/styles.css`                      |
| Shapes (sizes, labels, icons, or adding a new shape)                              | `src/domain/node-registry.ts`                     |
| Shape colours (a new shape needs its own `.t-<id>` rule, or it draws solid black) | `src/adapters/ui/styles.css`                      |
| The blank chart (and the sample chart used by tests)                              | `src/domain/codec.ts`                             |
| How arrows curve, text wraps, or snapping works                                   | `src/domain/geometry.ts`                          |
| How the Sym button arranges steps                                                 | `src/domain/symmetric-layout.ts`                  |
| How actions behave (add, move, nest, delete, link)                                | `src/domain/commands.ts`                          |
| The right-hand Details / Inspector sidebar                                        | `src/adapters/ui/side-renderer.ts`                |
| The left-hand Flowchart Layers tree                                               | `src/adapters/ui/outline-renderer.ts`             |
| The top bar, keyboard shortcuts, or splash screen                                 | `src/adapters/ui/app-shell.ts`                    |
| The canvas drawing and dragging                                                   | `src/adapters/ui/canvas-renderer.ts`              |
| Opening and saving chart files                                                    | `src/adapters/browser/file-system-chart-files.ts` |
| The start screen                                                                  | `src/adapters/ui/start-screen.ts`                 |
| Theme and panel preferences                                                       | `src/adapters/storage/local-preferences.ts`       |

## Saving Changes to GitHub

Run `npm run format`, check that `npm run check` passes, then:

```bash
git add -A
git commit -m "Describe what you changed"
git push
```

On `main`, `git push` goes to the `github` remote. GitHub then runs `npm run check` again (see `.github/workflows/ci.yml`); the result appears under the **Actions** tab.
