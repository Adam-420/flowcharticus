# Flow~Charticus Migration Tracker

| # | Task | Status | Notes |
|---|---|---|---|
| 1 | Scaffold repo, toolchain, and docs | done | Vite, Vitest, strict TS, singlefile build |
| 2 | Domain: types, node-registry, geometry, tree (TDD) | done | 45 tests passing, 0 TS errors |
| 3 | Domain: codec, history, commands (TDD) | done | 71 domain tests passing, 0 TS errors |
| 4 | Application: ports, store, interaction FSM (TDD) | done | 18 application tests passing (89 total), 0 TS errors |
| 5 | Adapters: storage & browser ports (TDD) | done | 124 tests passing, 94.4% coverage |
| 6 | Adapters: UI styles, renderers, dialogs, shell, main.ts | done | 135 tests passing, 95.64% lines, 99.07% funcs |
| 7 | Verification: coverage, typecheck, standalone build | done | 135/135 tests, 95.64% lines, 0 TS errors, 103 KB single-file HTML |
