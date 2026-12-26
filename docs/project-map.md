# Project map

Where everything is, for someone who wants to read the code, take it apart or change it. [Architecture](architecture.md) explains the design in one page, [How Flowtally calculates](calculation.md) the rules behind the numbers, and the [user guide](user-guide.md) the app itself.

- [Where to begin](#where-to-begin)
- [The project in one picture](#the-project-in-one-picture)
- [The path of one calculation](#the-path-of-one-calculation)
- [The engine, file by file](#the-engine-file-by-file)
- [The data the engine works on](#the-data-the-engine-works-on)
- [The other parts of the core](#the-other-parts-of-the-core)
- [The main process](#the-main-process)
- [The window](#the-window)
- [I want to change …](#i-want-to-change-)
- [Take it apart](#take-it-apart)
- [Tests](#tests)

## Where to begin

Four stops, in this order:

1. Run the example from the [README](../README.md) and check a number by hand: `npm run engine -- examples/bracket.json --product Bracket --method examples/method.json`.
2. Read [examples/calculate.ts](../examples/calculate.ts). It uses the engine in about 40 lines, without the app.
3. Run the small script under [Take it apart](#take-it-apart). It prints the matrices behind that number.
4. Read `calculate()` in [calculate.ts](../src/core/engine/calculate.ts) from top to bottom. Everything else in the engine is something it calls.

If you came only for the engine, you can ignore `src/main/`, `src/preload/` and `src/renderer/`.

## The project in one picture

```
src/renderer/   the window (React)           uses shared, the data shapes and the formulas of core
src/preload/    the bridge between the two   uses shared
src/main/       database, files, workers     uses core and shared
src/shared/     the messages between them    uses types of core
src/core/       everything that calculates   uses none of the above
  model/        the shapes of the data
  engine/       the calculation
  io/           file importers
  mapping/      matching substance names between data and methods
  ai/           the optional assistant
scripts/        command-line tools on top of core and main
examples/       a model, a method and a script to start from
test/, e2e/     fixtures, helpers, tests that drive the app
```

Names in the code: `A` is the technology matrix, `B` the matrix of elementary flows, an _activity_ is one column (a process with one of its products), `Csc` is a sparse matrix. Labels such as (B17) in comments name a folder in [test/fixtures/golden-synthetic/](../test/fixtures/golden-synthetic/README.md).

## The path of one calculation

What happens when someone presses **Calculate**:

| #   | Step                                                     | Where                                                                                                                                                               |
| --- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | The setup editor sends the setup                         | [SetupEditor.tsx](../src/renderer/routes/calculate/SetupEditor.tsx), `runCalc` in [app-state.tsx](../src/renderer/lib/app-state.tsx)                                |
| 2   | Message `calc:run` arrives in the main process           | [ipc/handlers/calc.ts](../src/main/ipc/handlers/calc.ts), checked by [calc/validate.ts](../src/main/calc/validate.ts)                                               |
| 3   | A worker thread starts                                   | `CalcService` in [calc/service.ts](../src/main/calc/service.ts), [calc/worker.ts](../src/main/calc/worker.ts)                                                       |
| 4   | The model is read from the database                      | `CalcJob.run` in [calc/job.ts](../src/main/calc/job.ts), `loadModel` in [model-loader.ts](../src/main/services/model-loader.ts)                                     |
| 5   | Names of substances are matched to the method, if needed | `applyMapping` in [mapping/apply.ts](../src/core/mapping/apply.ts)                                                                                                  |
| 6   | **The engine calculates**                                | `calculateSetup` in [parameter-sets.ts](../src/core/engine/parameter-sets.ts)                                                                                       |
| 7   | The worker keeps the result and announces a summary      | [calc/job.ts](../src/main/calc/job.ts), event `calc:done`                                                                                                           |
| 8   | The result page asks for one table or network at a time  | [ResultView.tsx](../src/renderer/routes/results/ResultView.tsx), messages `results:table`, `results:network`, `results:tree`; answered by the worker of that result |

The scripts skip steps 1 to 3: `npm run calc` starts at the database, `npm run engine` goes straight to step 6 with a JSON file.

### Inside the engine

`calculateSetup` calls `calculate` once, or once per parameter set. `calculate(model, setup, method, options)` then does this:

1. **Prepare the method.** `compileMethod` checks it and turns it into numbered lists.
2. **Build the system.** `buildSystem` in [matrix/build.ts](../src/core/engine/matrix/build.ts):
   1. evaluates the parameters, from database to project to process;
   2. gives every pair of process and product a column;
   3. lets `compileStages` turn product stages and waste scenarios into more columns;
   4. links each input to its provider with `ProductIndex`;
   5. fills `A` and `B`.
3. **Find the demand.** Each product of the setup is looked up and converted to its reference unit.
4. **Cut to what is needed.** `reachable` follows the links from there. Errors in these columns stop the calculation; errors elsewhere become warnings.
5. **Factorise `A`.** `factorPart` does it for the needed columns only.
6. **Check the loops.** `divergentLoops`, `balancedLoops` and `selfConsumers`.
7. **Solve.** Compare solves once per product. Analyze solves for the total and for each direct input.
8. **Multiply by `B`** for the inventory of each column, and drop long-term flows if the setup says so.
9. **Assess.** `characterizationMatrix` links the flows to the method's factors, and the compiled method's `assess` goes from characterisation to the single score.

The result holds a `ResultColumn` for each column of the table: its name, scaling factors, inventory and impacts. Nothing is formatted yet. `resultTables`, `processContributionTable` and `buildNetwork` do that later, on request.

## The engine, file by file

All in [src/core/engine/](../src/core/engine/). The files at the top level:

| File                                                      | What it does                                                    | Main names                                                                                                |
| --------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| [index.ts](../src/core/engine/index.ts)                   | Exports everything below                                        |                                                                                                           |
| [parameter-sets.ts](../src/core/engine/parameter-sets.ts) | Runs a setup, once per parameter set, and joins the results     | `calculateSetup`, `SetupResult`                                                                           |
| [calculate.ts](../src/core/engine/calculate.ts)           | One calculation, from model to numbers                          | `calculate`, `CalculationResult`, `ResultColumn`, `isLongTerm`                                            |
| [model.ts](../src/core/engine/model.ts)                   | The engine's input                                              | `LcaModel`, `LibraryData`, `modelFromRecords`                                                             |
| [matrix/build.ts](../src/core/engine/matrix/build.ts)     | Columns, links, allocation, units, `A` and `B`                  | `buildSystem`, `LcaSystem`, `reachable`                                                                   |
| [link.ts](../src/core/engine/link.ts)                     | Which process supplies a product name                           | `ProductIndex`                                                                                            |
| [results.ts](../src/core/engine/results.ts)               | Turns numbers into tables                                       | `resultTables`, `inventoryTable`, `processContributionTable`, `substanceContributionTable`, `checksTable` |
| [network.ts](../src/core/engine/network.ts)               | The network and the tree                                        | `buildNetwork`, `expandTree`                                                                              |
| [parameter-scan.ts](../src/core/engine/parameter-scan.ts) | Which input parameters a setup depends on                       | `usedParameters`                                                                                          |
| [labels.ts](../src/core/engine/labels.ts)                 | Tells columns with the same name apart                          | `activityLabels`                                                                                          |
| [types.ts](../src/core/engine/types.ts)                   | Shared types, and every error code with a line that explains it | `EngineError`, `EngineDiagnostic`, `EngineDiagnosticCode`, `Activity`, `flowId`                           |

And its folders:

| Folder and file                                                                                                            | What it does                                                           | Main names                                                    |
| -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------- |
| **expressions/**                                                                                                           | **Formulas and parameters**                                            |                                                               |
| [parse.ts](../src/core/engine/expressions/parse.ts)                                                                        | Text to a syntax tree; the operators and functions                     | `parseExpression`, `FUNCTIONS`                                |
| [evaluate.ts](../src/core/engine/expressions/evaluate.ts)                                                                  | Syntax tree to a number                                                | `evaluateExpression`                                          |
| [scope.ts](../src/core/engine/expressions/scope.ts), [database-scope.ts](../src/core/engine/expressions/database-scope.ts) | Which definition of a name counts                                      | `createScope`, `createDatabaseScope`                          |
| **stages/**                                                                                                                | **Product stages and waste**                                           |                                                               |
| [compile.ts](../src/core/engine/stages/compile.ts)                                                                         | A stage becomes a column that demands other columns                    | `compileStages`                                               |
| [composition.ts](../src/core/engine/stages/composition.ts)                                                                 | Which materials an assembly consists of, by mass                       | `CompositionCache`                                            |
| [waste-scenario.ts](../src/core/engine/stages/waste-scenario.ts)                                                           | Sends each material to its treatment                                   | `applyWasteScenario`                                          |
| [disposal.ts](../src/core/engine/stages/disposal.ts)                                                                       | End of life, disposal scenarios, disassembly, reuse                    | `applyEndOfLife`, `applyDisposalScenario`, `applyDisassembly` |
| [context.ts](../src/core/engine/stages/context.ts)                                                                         | What the functions above share: lookup, amounts, collected demands     | `StageContext`, `DemandSet`                                   |
| **solver/**                                                                                                                | **Linear algebra, knows nothing about LCA**                            |                                                               |
| [csc.ts](../src/core/engine/solver/csc.ts)                                                                                 | Building, reading and multiplying sparse matrices                      | `TripletBuilder`, `cscMulVec`, `cscColumn`                    |
| [sparse-lu.ts](../src/core/engine/solver/sparse-lu.ts)                                                                     | Splits the matrix into blocks and factorises each one                  | `createSparseSolver`, `blockStructure`                        |
| [gilbert-peierls.ts](../src/core/engine/solver/gilbert-peierls.ts), [ordering.ts](../src/core/engine/solver/ordering.ts)   | The factorisation of large blocks, and the order that keeps it sparse  | `gilbertPeierlsFactor`, `minimumDegreeOrder`                  |
| [dense.ts](../src/core/engine/solver/dense.ts)                                                                             | Plain LU for small blocks                                              | `denseSolver`                                                 |
| [loops.ts](../src/core/engine/solver/loops.ts)                                                                             | Finds loops that can't work                                            | `divergentLoops`, `balancedLoops`, `selfConsumers`            |
| [part.ts](../src/core/engine/solver/part.ts)                                                                               | Factorises only the columns a calculation needs                        | `factorPart`                                                  |
| [synthetic.ts](../src/core/engine/solver/synthetic.ts)                                                                     | Made-up matrices of any size, for `npm run bench:solver`               | `generateLcaMatrix`                                           |
| **lcia/**                                                                                                                  | **Impact assessment**                                                  |                                                               |
| [compile.ts](../src/core/engine/lcia/compile.ts)                                                                           | Characterisation, damage, normalisation, weighting, single score       | `compileMethod`                                               |
| [matrix.ts](../src/core/engine/lcia/matrix.ts)                                                                             | Which factor belongs to which flow                                     | `characterizationMatrix`                                      |
| [indicators.ts](../src/core/engine/lcia/indicators.ts)                                                                     | One number for one step and category, for the contribution and network | `resolveIndicator`, `INDICATOR_STEPS`                         |
| **montecarlo/**                                                                                                            | **Uncertainty; not used by the app yet**                               |                                                               |
| [run.ts](../src/core/engine/montecarlo/run.ts), [simulate.ts](../src/core/engine/montecarlo/simulate.ts)                   | Many runs, on worker threads if asked                                  | `runMonteCarlo`, `simulateRun`                                |
| [random.ts](../src/core/engine/montecarlo/random.ts), [sample.ts](../src/core/engine/montecarlo/sample.ts)                 | Repeatable random numbers and the distributions                        | `createRng`, `createSampler`                                  |

## The data the engine works on

Plain objects without methods. The types are the best documentation, so read them next to [examples/bracket.json](../examples/bracket.json), which has the same shape.

| Type                               | What it is                                                              | Defined in                                                                                                 |
| ---------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `LcaModel`                         | Units plus libraries, in order of preference                            | [engine/model.ts](../src/core/engine/model.ts)                                                             |
| `Process`, `ProductStage`          | Products, inputs, elementary flows and parameters; the lines of a stage | [model/process.ts](../src/core/model/process.ts)                                                           |
| `Method`                           | Categories with factors, damage categories, sets for normalisation      | [model/method.ts](../src/core/model/method.ts)                                                             |
| `CalculationSetup`                 | What to calculate, and the switches                                     | [model/setup.ts](../src/core/model/setup.ts)                                                               |
| `LcaSystem`                        | Activities, flows, `A`, `B`, links and problems, before solving         | [matrix/build.ts](../src/core/engine/matrix/build.ts)                                                      |
| `CalculationResult`, `SetupResult` | The numbers after solving, for one run and for a whole setup            | [calculate.ts](../src/core/engine/calculate.ts), [parameter-sets.ts](../src/core/engine/parameter-sets.ts) |
| `ResultTable`                      | A finished table: key columns, value columns, rows                      | [model/results.ts](../src/core/model/results.ts)                                                           |

Unit conversion is `toReference` in [model/units.ts](../src/core/model/units.ts). An amount is a number, or a text with a formula.

## The other parts of the core

**Importers, [src/core/io/](../src/core/io/).** An importer reads a file and gives _records_ ([records.ts](../src/core/io/records.ts)): units, flows, processes, methods. It knows nothing about the database.

| Path                                                                                    | Reads                                                                |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| [registry.ts](../src/core/io/registry.ts), [importer.ts](../src/core/io/importer.ts)    | The list of importers, how a file is recognised, and their interface |
| [json-model.ts](../src/core/io/json-model.ts)                                           | The engine's own JSON, for scripts and tests only                    |
| [olca-jsonld/](../src/core/io/olca-jsonld/)                                             | openLCA JSON-LD                                                      |
| [ilcd/](../src/core/io/ilcd/)                                                           | ILCD                                                                 |
| [ecospold/](../src/core/io/ecospold/)                                                   | EcoSpold 1 and 2                                                     |
| [excel-template/](../src/core/io/excel-template/)                                       | The two Excel templates; the columns are in `definitions.ts`         |
| [xlsx/](../src/core/io/xlsx/), [xml/](../src/core/io/xml/), [zip/](../src/core/io/zip/) | The file formats underneath                                          |

**Mapping, [src/core/mapping/](../src/core/mapping/).** Data and methods from different sources name the same substance differently. [match.ts](../src/core/mapping/match.ts) proposes pairs, [rules.ts](../src/core/mapping/rules.ts) decides which stored rule wins, [contexts.ts](../src/core/mapping/contexts.ts) compares compartments, [apply.ts](../src/core/mapping/apply.ts) rewrites a model before it is calculated and [review.ts](../src/core/mapping/review.ts) feeds the import wizard's mapping step.

**Assistant, [src/core/ai/](../src/core/ai/).** [loop.ts](../src/core/ai/loop.ts) runs the conversation, [tools.ts](../src/core/ai/tools.ts) lists what the assistant may look up and [validate.ts](../src/core/ai/validate.ts) checks its proposals.

## The main process

[src/main/main.ts](../src/main/main.ts) starts the app and connects the parts.

| Path                                                                                                                       | What it does                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [session.ts](../src/main/session.ts)                                                                                       | The open database and what belongs to it                                                                   |
| [ipc/handlers/](../src/main/ipc/handlers/)                                                                                 | One file per group of messages. They check the input and call a service                                    |
| [services/data-api.ts](../src/main/services/data-api.ts)                                                                   | Reading and saving processes, stages, methods, setups, parameters. A long file, but a flat list            |
| [services/repositories/](../src/main/services/repositories/)                                                               | The SQL, one file per kind of record                                                                       |
| [services/migrations/](../src/main/services/migrations/)                                                                   | The database schema, as numbered steps. The main tables are in `0002_core_model.ts`                        |
| [services/model-loader.ts](../src/main/services/model-loader.ts)                                                           | Database to `LcaModel`                                                                                     |
| [services/import-service.ts](../src/main/services/import-service.ts)                                                       | Records from an importer to database                                                                       |
| [services/edit-history.ts](../src/main/services/edit-history.ts)                                                           | Undo and redo of saved changes                                                                             |
| [services/results-export.ts](../src/main/services/results-export.ts)                                                       | Tables to XLSX and CSV                                                                                     |
| [services/downloads/](../src/main/services/downloads/)                                                                     | The catalog's downloads. The list itself is [catalog.json](../resources/catalog/catalog.json)              |
| [calc/](../src/main/calc/), [import/](../src/main/import/)                                                                 | The worker threads: `service.ts` runs in the main thread, `job.ts` in the worker, `protocol.ts` is between |
| [ai/](../src/main/ai/)                                                                                                     | The connection to the assistant and the encrypted key                                                      |
| [support/](../src/main/support/)                                                                                           | Log, issue report and self-test                                                                            |
| [window.ts](../src/main/window.ts), [security.ts](../src/main/security.ts), [sender-trust.ts](../src/main/sender-trust.ts) | The window, and what it is allowed to do                                                                   |

To look inside a database, open the `.db` file with any SQLite tool while the app is closed. Good tables to start with are `libraries`, `processes`, `process_products`, `exchanges`, `methods`, `impact_categories` and `cfs` (the characterisation factors).

## The window

[App.tsx](../src/renderer/App.tsx) lists every screen with its address. Each has a folder in [src/renderer/routes/](../src/renderer/routes/):

| Screen                        | Folder                    | Main files                                                                                                                                                                                                    |
| ----------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Explorer                      | `explorer/`               | [ExplorerPage.tsx](../src/renderer/routes/explorer/ExplorerPage.tsx), [explorer-nodes.ts](../src/renderer/routes/explorer/explorer-nodes.ts) (the tree)                                                       |
| Process and parameter editors | `process/`                | [ProcessEditor.tsx](../src/renderer/routes/process/ProcessEditor.tsx), [rows.tsx](../src/renderer/routes/process/rows.tsx), [validate.ts](../src/renderer/routes/process/validate.ts)                         |
| Product stage editor          | `stages/`                 | [StageEditor.tsx](../src/renderer/routes/stages/StageEditor.tsx), [schema.ts](../src/renderer/routes/stages/schema.ts) (which sections a stage has)                                                           |
| A project's own pages         | `project/`                | [GoalScopeEditor.tsx](../src/renderer/routes/project/GoalScopeEditor.tsx), [ProjectLibrariesEditor.tsx](../src/renderer/routes/project/ProjectLibrariesEditor.tsx)                                            |
| Calculations                  | `calculate/`              | [SetupEditor.tsx](../src/renderer/routes/calculate/SetupEditor.tsx), [ParameterSetsEditor.tsx](../src/renderer/routes/calculate/ParameterSetsEditor.tsx)                                                      |
| Results                       | `results/`                | [ResultView.tsx](../src/renderer/routes/results/ResultView.tsx), [ResultTabs.tsx](../src/renderer/routes/results/ResultTabs.tsx), [NetworkGraph.tsx](../src/renderer/routes/results/network/NetworkGraph.tsx) |
| Methods                       | `methods/`                | [MethodDetail.tsx](../src/renderer/routes/methods/MethodDetail.tsx), [MethodEditing.tsx](../src/renderer/routes/methods/MethodEditing.tsx)                                                                    |
| Data                          | `data/`                   | [ImportWizard.tsx](../src/renderer/routes/data/import/ImportWizard.tsx), [CatalogPage.tsx](../src/renderer/routes/data/catalog/CatalogPage.tsx)                                                               |
| Assistant, Settings           | `assistant/`, `settings/` | [AssistantPage.tsx](../src/renderer/routes/assistant/AssistantPage.tsx), [SettingsPage.tsx](../src/renderer/routes/settings/SettingsPage.tsx)                                                                 |

Shared by all of them:

- [lib/hooks.ts](../src/renderer/lib/hooks.ts): `useInvoke` loads data through a message and reloads it when the data changes. Most screens begin with it.
- [lib/app-state.tsx](../src/renderer/lib/app-state.tsx): the open database, running calculations, undo.
- [lib/draft.ts](../src/renderer/lib/draft.ts): unsaved changes of an editor, with their own undo.
- [charts/](../src/renderer/charts/): the charts, plain SVG without a library.
- [shared/ipc.ts](../src/shared/ipc.ts): every message with its input and output. [shared/dto.ts](../src/shared/dto.ts): the shapes they carry.

To find the code behind something on the screen, search `src/renderer/` for its text. It is written in the components, not in a separate file.

## I want to change …

| I want to …                                   | Start here                                                                                                                            | Then                                                                                                                                                                      |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Add a function to formulas, such as `round`   | `FUNCTIONS` in [parse.ts](../src/core/engine/expressions/parse.ts)                                                                    | [evaluate.ts](../src/core/engine/expressions/evaluate.ts) and its tests                                                                                                   |
| Change how a product finds its supplier       | `ProductIndex` in [link.ts](../src/core/engine/link.ts)                                                                               | Many reference tests depend on it                                                                                                                                         |
| Try another solver                            | `SparseSolver` in [solver/types.ts](../src/core/engine/solver/types.ts)                                                               | Pass it to `calculateSetup` as the option `solver`. Compare with `npm run bench:solver`                                                                                   |
| Add a step or a rule to the impact assessment | `compileMethod` in [lcia/compile.ts](../src/core/engine/lcia/compile.ts)                                                              | [indicators.ts](../src/core/engine/lcia/indicators.ts), [results.ts](../src/core/engine/results.ts)                                                                       |
| Add a result table                            | [results.ts](../src/core/engine/results.ts)                                                                                           | [calc/job.ts](../src/main/calc/job.ts), [shared/dto.ts](../src/shared/dto.ts), [ResultTabs.tsx](../src/renderer/routes/results/ResultTabs.tsx)                            |
| Change how waste is treated                   | [stages/waste-scenario.ts](../src/core/engine/stages/waste-scenario.ts), [stages/disposal.ts](../src/core/engine/stages/disposal.ts)  | Reference tests b6-b13 and b10-b11                                                                                                                                        |
| Read another file format                      | Write an `Importer` ([importer.ts](../src/core/io/importer.ts)), with [excel-template/](../src/core/io/excel-template/) as an example | Add its name to `IMPORT_FORMATS` in [model/diagnostics.ts](../src/core/model/diagnostics.ts) and the importer to `IMPORTERS` in [registry.ts](../src/core/io/registry.ts) |
| Store something new                           | A new file in [migrations/](../src/main/services/migrations/); never change an old one                                                | [repositories/](../src/main/services/repositories/), then [data-api.ts](../src/main/services/data-api.ts)                                                                 |
| Add a message between the window and main     | [shared/ipc.ts](../src/shared/ipc.ts)                                                                                                 | [ipc/handlers/](../src/main/ipc/handlers/); the type checker shows what is missing                                                                                        |
| Add a screen                                  | [App.tsx](../src/renderer/App.tsx)                                                                                                    | `ROUTES` in [shared/testids.ts](../src/shared/testids.ts) for the left menu                                                                                               |
| Give Monte Carlo a screen                     | `runMonteCarlo` in [montecarlo/run.ts](../src/core/engine/montecarlo/run.ts)                                                          | It works and is tested. Missing are the message, the worker's part and the screen                                                                                         |

## Take it apart

**Look at the matrices.** Save this as `examples/inside.ts` and run `npx tsx examples/inside.ts` in the project folder:

```ts
import fs from 'node:fs';
import { buildSystem, compileStages, cscColumn, cscMulVec, solveOnce } from '../src/core/engine';
import { readJsonModel } from '../src/core/io/json-model';

const model = readJsonModel(JSON.parse(fs.readFileSync('examples/bracket.json', 'utf8')));
const system = buildSystem(model, { compileStages });

system.activities.forEach((activity, j) => {
  console.log(`${activity.product} (per ${activity.unit})`);
  console.log('  A', [...cscColumn(system.a, j)]);
  console.log('  B', [...cscColumn(system.b, j)]);
});
console.log(
  'flows',
  system.flows.map((f) => `${f.substance} [${f.unit}]`),
);

const demand = new Float64Array(system.activities.length);
demand[system.activities.findIndex((a) => a.product === 'Bracket')] = 1;
const scaling = solveOnce(system.a, demand);
console.log('scaling', [...scaling]);
console.log('inventory', [...cscMulVec(system.b, scaling)]);
```

For the steel column it prints `A [ -7.2, 1, 0 ]`: 1 kg of steel takes 7.2 MJ, which is the 2 kWh of the model in the reference unit. The last line, `[ 1.55, 0.002, 0.01 ]`, is the inventory of one bracket: 1.55 kg CO2, 0.002 kg SO2 and 0.01 kg methane.

**Other ways in:**

- **Step through it.** Run `npx tsx --inspect-brk examples/calculate.ts` and attach a debugger, for example from `chrome://inspect`. That is much easier than debugging the engine inside the app, where it runs in a worker thread.
- **Change the example.** Edit a copy of `examples/bracket.json` and run `npm run engine` on it. Make a mistake on purpose, such as a wrong product name, to see how problems are reported.
- **Try the difficult cases.** The [reference models](../test/fixtures/golden-synthetic/README.md) are small and each shows one thing: loops (`b17`), co-products (`b16`), waste and reuse (`b6-b13`). `npm run engine -- <model.json>` without a product lists what is in a model.
- **Use the engine elsewhere.** Copy `src/core/engine/` and `src/core/model/`. Apart from these the engine needs only the types in [io/records.ts](../src/core/io/records.ts). It uses no packages, and Node.js itself only for Monte Carlo on worker threads. Take [json-model.ts](../src/core/io/json-model.ts) along to read JSON models.
- **Watch the app work.** After `npm start`, the View menu has the developer tools. In the console, `await window.lca.invoke('library:list')` sends a message by hand.

## Tests

Tests are next to the code they test, as `*.test.ts`. They are also the best examples of how to call a function.

| Command                             | Runs                                                              |
| ----------------------------------- | ----------------------------------------------------------------- |
| `npx vitest run src/core/engine`    | The whole engine, in seconds                                      |
| `npx vitest run src/core/io`        | The importers                                                     |
| `npx vitest run src/main`           | Database, services and workers                                    |
| `npx vitest run src/renderer`       | The logic of the window, without opening it                       |
| `npx vitest src/core/engine/solver` | One folder, again after every change                              |
| `npx vitest run -t "fixture B17"`   | Only tests with this in their name                                |
| `npm run golden`                    | The reference tests: results compared with an independent program |
| `npm run e2e`                       | Builds the app and clicks through it. This takes minutes          |

[golden-synthetic.test.ts](../src/core/engine/golden-synthetic.test.ts) is the safety net for changes to the engine. If one of its numbers changes, the engine's rules have changed. That can be what you want, but it should never be a surprise.
