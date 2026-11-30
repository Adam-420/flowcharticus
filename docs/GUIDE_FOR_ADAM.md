# Welcome to Flow~Charticus v5 — A Plain-English Guide for Adam

First, credit where it is due: **Flow~Charticus v4.11 was already a remarkably thoughtful tool.** Everything you built — the recursive layers, the lab sample lifecycle example, drag-to-nest, cross-layer links with Back navigation, pinnable notes cards, dark/light mode, and even the safety net that backs up unreadable browser data — is still here, working the way you designed it. (The one exception: importing old v2/v3 data has since been retired.)

What changed is **how the workshop is organised behind the scenes**, so you can keep growing Flow~Charticus without it getting harder to change or easier to accidentally break.

---

## 1. The Big Idea: Blueprints vs. Finished Product

In v4.11, **the file you edited and the file you shared were the same single `.html` file** — like writing a book, laying out the pages, and binding the cover all at the same time on one sheet of paper. That is wonderfully simple at the start, but by 1,300 lines it gets crowded: changing one thing means scrolling past everything else and hoping you did not bump something nearby.

In v5, there are two sides:

1. **The Workshop (`src/`):** Small, clearly labelled files — one per job (colours, shapes, drawing the canvas, the sidebar, saving, undo/redo, etc.). This is where changes are made.
2. **The Finished File (`dist/FlowCharticus.html`):** Whenever you run one command (`npm run build`), the computer neatly packs the whole workshop back into **one standalone HTML file** — just like v4.11. You can still double-click it, email it, or run it completely offline with no server needed.

Think of `src/` as the **kitchen** and `dist/FlowCharticus.html` as the **plated meal**.

---

## 2. What Actually Changed (and Why It Matters)

### Organised into Three Clear Rooms
Instead of everything living in one long script, the app is split into three separate layers:

- **The Rules (`src/domain/`):** Pure flowchart logic — what a step is, how arrows meet the edges of diamonds vs. boxes, how text wraps, how undo/redo works, and how chart files are checked when loaded. It knows *nothing* about web browsers or buttons.
- **The Coordinator (`src/application/`):** Keeps track of what you are looking at (which layer you are in, what is selected, whether you are dragging a box or drawing an arrow) and makes sure every edit automatically records an Undo step and saves your work.
- **The Face & Storage (`src/adapters/`):** Everything that touches the browser — drawing the SVG diagram, the sidebar, the layer tree, keyboard shortcuts, and saving to browser storage.

**Why this helps you:** If you ever want to save charts to a shared drive, SharePoint, or a database instead of browser `localStorage`, you only swap out the tiny storage plug-in. You never have to touch the flowchart logic or the drawing code.

### A Single Catalogue for Shapes
In v4.11, if you wanted to add a new shape (say, a "Wait / Delay" symbol or a "Document" shape), you had to hunt down **12 different places** across the HTML, CSS, and JavaScript.

In v5, all shapes live in one catalogue: [`src/domain/node-registry.ts`](../src/domain/node-registry.ts). Each shape lists its own name, size, icon, outline, badge positions, and default arrow labels in one place. Add one entry there, and the bottom toolbar, the sidebar dropdown, the canvas, and arrow snapping all pick it up automatically.

### A Few Everyday Upgrades You Will Notice
- **Smoother dragging:** In v4.11, dragging a box erased and redrew the entire canvas 60 times a second. Now it only moves the box you are holding and the arrows attached to it.
- **Cleaner pop-ups:** Browser `prompt()` / `alert()` / `confirm()` boxes (which freeze the tab and look different on every computer) have been replaced with matching in-app dialogs that support Escape, Enter, and dark mode.
- **Consistent colours:** Light and dark themes are now defined once instead of maintained in two duplicate blocks, so tweaking a colour updates cleanly everywhere.

### An Automated Quality-Control Checklist (129 Tests)
In v4.11, the only way to know if an edit broke something — like file import, undo after nesting a step, or arrow reversal — was to open the browser and click around by hand.

v5 comes with **129 automated checks** (`tests/`) that test the math, undo/redo, file imports, dragging, and buttons in about two seconds. If a future change accidentally breaks something, the checklist tells you immediately *which* behaviour broke and *where*.

---

## 3. Where Everything Lives (Plain-English Map)

If you want to tweak something, here is where to look:

| What you want to change | File to open |
|---|---|
| Colours, fonts, spacing, dark/light theme | `src/adapters/ui/styles.css` |
| Shapes (sizes, labels, icons, or adding a new shape) | `src/domain/node-registry.ts` |
| The built-in lab example chart or blank chart | `src/domain/codec.ts` |
| How arrows curve, text wraps, or snapping works | `src/domain/geometry.ts` |
| How actions behave (add, move, nest, delete, link) | `src/domain/commands.ts` |
| The right-hand Details / Inspector sidebar | `src/adapters/ui/side-renderer.ts` |
| The left-hand Flowchart Layers tree | `src/adapters/ui/outline-renderer.ts` |
| The top bar, keyboard shortcuts, or splash screen | `src/adapters/ui/app-shell.ts` |
| The canvas drawing & dragging | `src/adapters/ui/canvas-renderer.ts` |
| Saving / loading from browser storage | `src/adapters/storage/local-storage.ts` |

---

## 4. How to Work in This New World

You only need **Node.js** installed once on your computer, and then **three commands** cover 99% of day-to-day work. Open a terminal in the project folder:

### 1. First-time setup (run once)
```bash
npm install
```
This downloads the build and testing tools into a local `node_modules` folder.

### 2. Live preview while making changes
```bash
npm run dev
```
This opens a local preview link (usually `http://localhost:5173`). Whenever you save a file in `src/`, the browser refreshes automatically so you can see your change right away.

### 3. Run the safety checklist
```bash
npm test
```
Runs all 129 automated checks. Green across the board means nothing was accidentally broken. (You can also run `npm run test:coverage` to see how much of the app is covered by tests.)

### 4. Build the standalone `.html` file to share
```bash
npm run build
```
This checks for typos/mistakes, bundles everything together, and creates **`dist/FlowCharticus.html`** — a single, self-contained file you can share with anyone just like v4.11.

---

## 5. Working with AI Tools & Sharing Updates on GitLab

One of the biggest practical benefits of this new layout is how well it works with AI coding assistants (like Claude, ChatGPT, or Gemini):

- Instead of pasting a 1,300-line file and hoping it doesn't break something unrelated, you can ask for focused changes — for example: *"Add a 'Delay' shape to `node-registry.ts` and add a test for it"* — and then run `npm test` and `npm run build` to verify it actually works.
- Every change is tracked in **Git / GitLab**, which works like an unlimited "Save Version" history for the whole project. When you are happy with a change and `npm test` passes, you save a snapshot and upload it to GitLab with:

```bash
git add -A
git commit -m "Describe what you changed"
git push
```

If anything ever goes wrong, you can always look back at previous versions or roll back cleanly.

---

## Quick Cheat Sheet

| Goal | Command |
|---|---|
| Preview live while editing | `npm run dev` |
| Check that nothing is broken | `npm test` |
| Create standalone `dist/FlowCharticus.html` | `npm run build` |
| Save & upload changes to GitLab | `git add -A && git commit -m "..." && git push` |
