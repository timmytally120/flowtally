# Architecture

The design on one page. The [project map](project-map.md) goes down to files and functions.

```
 src/renderer  (React)          the window: screens, charts, no file or network access
      │  window.lca, typed calls
 src/preload                    exposes the calls that src/shared/ipc.ts lists
      │  IPC
 src/main      (Electron, Node) database, files, downloads, undo history
      │  worker threads
 calc-worker, import-worker     long calculations and imports
      │
 src/core      (pure TypeScript) model, engine, importers, mapping, assistant core
```

**The rule that keeps this simple:** `src/core/` imports nothing from Electron, React or SQLite. That is why the same engine runs in the app, in the scripts and in the tests.

## The engine

`src/core/engine/`, in the order of a calculation:

| Step                                                 | Where                                                                  |
| ---------------------------------------------------- | ---------------------------------------------------------------------- |
| Run a setup, once per parameter set                  | `parameter-sets.ts`, `calculateSetup`                                  |
| One calculation: Analyze or Compare                  | `calculate.ts`                                                         |
| Evaluate parameters and expressions                  | `expressions/`                                                         |
| Turn product stages and waste scenarios into columns | `stages/`                                                              |
| Link inputs to providers                             | `link.ts`                                                              |
| Build the matrices `A` and `B`, check them           | `matrix/build.ts`                                                      |
| Solve                                                | `solver/`: sparse LU over the matrix's blocks, dense inside small ones |
| Characterise to single score                         | `lcia/`                                                                |
| Result tables, contributions                         | `results.ts`                                                           |
| Network and tree                                     | `network.ts`                                                           |
| Monte Carlo                                          | `montecarlo/`                                                          |

Input is an `LcaModel` (`model.ts`), a `CalculationSetup` and optionally a `Method`: plain objects without behaviour. Output is a `SetupResult`, which the tables and the network read.

`npm run bench:solver -- --n 20000` times the solver on a made-up matrix.

## From database to engine

`src/main/services/model-loader.ts` reads the chosen libraries from SQLite into an `LcaModel`. `src/core/mapping/apply.ts` then translates flows for the chosen method. `src/main/calc/` runs this in a worker thread and turns the result into messages for the window.

## The database

One SQLite file per database, opened by `src/main/services/database.ts`.

- The schema is built by the numbered files in `src/main/services/migrations/`. Never change a migration that has been released; add a new one. The app copies the file before it upgrades it.
- `src/main/services/repositories/` holds the queries, one file per kind of record.
- Only one connection writes at a time: `write-gate.ts` holds the main process's writes while an import runs.
- Edits go through `edit-history.ts`, which gives Undo and Redo.

## The window

- `src/renderer/routes/` has a folder per screen, `components/` the shared parts, `charts/` hand-written SVG charts.
- The window has no Node access and runs under a strict content security policy. `src/main/sender-trust.ts` accepts calls only from the app's own page.
- To add a call: declare it in `src/shared/ipc.ts`, handle it in `src/main/ipc/handlers/`, and use `window.lca` in the window. TypeScript points at whatever is missing.

## The assistant

Optional and off by default. `src/core/ai/` holds the provider-neutral loop, the tools and the checks; `src/main/ai/` the connection, the encrypted key and the read-only access to the data. It only proposes: nothing is stored until the user accepts it. Tests use a scripted stand-in for the API (`test/helpers/fake-anthropic.ts`).

## Tests

- Unit tests are next to the code as `*.test.ts`.
- Reference tests are named `*golden*`. They load `test/fixtures/golden-synthetic/`.
- `e2e/` drives the packaged app with Playwright, each test with its own temporary data folder.
