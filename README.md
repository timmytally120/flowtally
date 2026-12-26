# Flowtally

A desktop application for life cycle assessment (LCA), with a calculation engine in plain TypeScript that also runs on its own.

- **The engine** turns processes, product stages and an impact assessment method into inventories, impact results, contributions and process networks. It has no dependencies, no database and no user interface.
- **The app** (Electron, React, SQLite) imports data, edits projects and shows results for Windows and macOS.

Licence: [MIT](LICENSE). No LCA database or impact assessment method is included; you import your own.

New here? The [user guide](docs/user-guide.md) shows the app in ten minutes, and the [project map](docs/project-map.md) shows where everything is in the code.

## Quick start

You need [Node.js](https://nodejs.org) 22.13 or later. No compiler is needed.

```sh
npm ci
npm run engine -- examples/bracket.json --product Bracket --method examples/method.json
```

This calculates a made-up steel bracket and prints its result tables. The numbers are small enough to check by hand:

| For one bracket          | Amount                                                     | kg CO2 eq |
| ------------------------ | ---------------------------------------------------------- | --------- |
| Steel, 0.5 kg            | 0.5 × 1.5 kg CO2 of its own + 0.5 × 2 kWh × 0.4 kg CO2/kWh | 1.15      |
| Electricity, 1 kWh       | 1 × 0.4 kg CO2                                             | 0.40      |
| Bracket, its own methane | 0.01 kg × 28                                               | 0.28      |
| **Climate change**       |                                                            | **1.83**  |

With 0.002 kg SO2 for acidification, the made-up weights give a single score of 1.83 × 0.1 × 60 + 0.002 × 10 × 40 = **11.78 Pt**.

## Use the engine

### From the command line

```sh
npm run engine -- <model.json> --product <name> [options]
```

| Option                                                                     | Meaning                                                                                                      |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `--product <name>`                                                         | What to calculate. Repeat it to compare several products. Leave it out to list what the model has            |
| `--amount <n>`, `--unit <u>`                                               | The amount, 1 by default, in the product's own unit by default                                               |
| `--method <method.json>`                                                   | An impact assessment method. Without one you get the inventory only                                          |
| `--nw-set <name>`                                                          | The normalisation and weighting set; the method's first one by default                                       |
| `--table <name>`                                                           | `inventory`, `characterization`, `damage`, `normalization`, `weighting`, `contribution` or `all`. Repeatable |
| `--exclude-long-term`, `--exclude-infrastructure`, `--per-sub-compartment` | The switches of a calculation setup                                                                          |
| `--limit <n>`                                                              | Rows per printed table, 25 by default                                                                        |
| `--json`                                                                   | Prints the tables as JSON                                                                                    |

The JSON format is described in [docs/import-formats.md](docs/import-formats.md#json-models-for-the-engine). The models in [test/fixtures/golden-synthetic/](test/fixtures/golden-synthetic/README.md) use it too, so you can run each of them:

```sh
npm run engine -- test/fixtures/golden-synthetic/b17/model.json --product XL-P
```

### From TypeScript

[examples/calculate.ts](examples/calculate.ts) calculates the bracket with three steel masses side by side:

```sh
npx tsx examples/calculate.ts
```

The main entry points, all exported by `src/core/engine`:

| Function                               | What it does                                                     |
| -------------------------------------- | ---------------------------------------------------------------- |
| `calculateSetup(model, setup, method)` | Runs one calculation setup, with or without parameter sets       |
| `resultTables(result)`                 | Inventory, characterisation, damage, normalisation and weighting |
| `processContributionTable(result)`     | What each process contributes                                    |
| `buildNetwork(...)`, `expandTree(...)` | The process network and the contribution tree                    |
| `runMonteCarlo(...)`                   | Uncertainty analysis, optionally on worker threads               |

[docs/calculation.md](docs/calculation.md) explains the rules behind the numbers.

## Run the app

```sh
npm start
```

The app starts with an empty database. A good first round:

1. **Data → Import**: choose a file. A package with unit groups (openLCA JSON-LD or ILCD) goes first, because it brings the units everything else needs. The Excel templates can follow; blank ones are under **Data → Libraries**.
2. **Calculations → New setup**: pick a product and, if you imported one, a method.
3. Press Ctrl+Enter to calculate and look at the result tabs.

To look around without data of your own, make the demo database and open it from the top bar:

```sh
npm run demo-db -- demo.db
```

Its setup "Widget analysis" has a single score of 0.259336 Pt.

Supported files: openLCA JSON-LD, ILCD, EcoSpold 1 and 2, and two Excel templates. See [docs/import-formats.md](docs/import-formats.md).

### Build installers

`npm run package` builds the app for your system in `out/`. `npm run make` builds an installer (Windows Squirrel or macOS DMG). The builds are not signed, so Windows and macOS warn when you open them for the first time.

### Where your data is

|                       | Windows                             | macOS                                      |
| --------------------- | ----------------------------------- | ------------------------------------------ |
| Database and settings | `%APPDATA%\flowtally\`              | `~/Library/Application Support/flowtally/` |
| Log                   | `%APPDATA%\flowtally\logs\main.log` | `~/Library/Logs/Flowtally/main.log`        |

Set `FLOWTALLY_USER_DATA` to a folder to use another place, for example for tests. This works only in builds you run from the source.

### Privacy

There is no telemetry and no account. The app uses the network only when you download an open database from the catalog, or when you use the optional AI assistant. The assistant is off until you enter an API key of your own; it then sends your question and the names it searches to Anthropic. The key is stored encrypted by the operating system.

## Tests

| Command             | What it runs                                           |
| ------------------- | ------------------------------------------------------ |
| `npm test`          | All unit tests                                         |
| `npm run golden`    | The reference tests: this engine against known results |
| `npm run typecheck` | TypeScript                                             |
| `npm run lint`      | ESLint and Prettier                                    |
| `npm run e2e`       | Packages the app and drives it with Playwright         |
| `npm run verify`    | All of the above, as the CI does                       |

The reference tests calculate fully made-up models and compare every cell with reference results from an independent LCA program. They agree to a relative 1e-9 plus the rounding of the reference values, which have 8 significant digits. [Their README](test/fixtures/golden-synthetic/README.md) says what each model pins.

If you change `src/core/engine/`, add the test with the expected numbers first.

## Where things are

| Folder          | Content                                                                                                                                                                                                                            |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/`     | Pure TypeScript: `model/`, `engine/`, `io/` (importers), `mapping/`, `ai/`                                                                                                                                                         |
| `src/main/`     | The Electron main process: database, workers, IPC                                                                                                                                                                                  |
| `src/preload/`  | The typed bridge between the two                                                                                                                                                                                                   |
| `src/renderer/` | The React user interface                                                                                                                                                                                                           |
| `src/shared/`   | The IPC contract                                                                                                                                                                                                                   |
| `scripts/`      | Command-line tools (`engine`, `calc`, `import`, `mapping`, `demo-db`, …)                                                                                                                                                           |
| `examples/`     | The example above                                                                                                                                                                                                                  |
| `test/`, `e2e/` | Fixtures, test helpers and end-to-end tests                                                                                                                                                                                        |
| `docs/`         | [User guide](docs/user-guide.md), [project map](docs/project-map.md), [calculation](docs/calculation.md), [impact methods](docs/impact-methods.md), [import formats](docs/import-formats.md), [architecture](docs/architecture.md) |

## Known limits

- Monte Carlo works in the engine, but the app has no screen for it.
- Regionalised characterisation factors are stored but not used; only global ones count.
- There is no export of processes or methods, only of results (CSV, XLSX) and charts (PNG, SVG).
- For a method that weights but has no addition step, as in openLCA packages, the "Total" row of the weighting table shows 0. The weighted categories are right.
- The macOS build has had little testing.
- The AI assistant has been tested with a scripted stand-in for the API, not with the real one.
- `.zolca` files are openLCA databases. Export them from openLCA as JSON-LD first.
