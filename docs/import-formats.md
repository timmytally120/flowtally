# Import formats

What Flowtally reads and how it maps each format onto its own model. The importers are in `src/core/io/`. They are pure: they read a file and emit records, and `src/main/services/import-service.ts` stores those in one transaction.

| Format                    | File             | Folder in `src/core/io/` |
| ------------------------- | ---------------- | ------------------------ |
| openLCA JSON-LD           | `.zip`           | `olca-jsonld/`           |
| ILCD                      | `.zip`           | `ilcd/`                  |
| EcoSpold 2                | `.spold`, `.zip` | `ecospold/`              |
| EcoSpold 1                | `.xml`, `.zip`   | `ecospold/`              |
| Process template          | `.xlsx`          | `excel-template/`        |
| Factor template           | `.xlsx`          | `excel-template/`        |
| JSON model (scripts only) | `.json`          | `json-model.ts`          |

Import a package with unit groups (JSON-LD or ILCD) first. EcoSpold files and templates define no units, so the database must know theirs already. A unit that neither the database nor the file defines gives a warning.

From the command line, with the same importers:

```sh
npm run import -- my-package.zip --db my.db
```

A calculation setup is made in the app. `npm run calc` then runs it on the same database, without flow mapping. To try that without data of your own, use the demo database:

```sh
npm run demo-db -- demo.db
npm run calc -- "Widget analysis" --db demo.db
```

## Rules for every format

- **Names identify things.** Processes link by product name, and methods are stored by name. A method name that a file repeats gets a number after it, with a warning.
- **Flows stay as published**, with their UUID and context. They are translated to the method's flows at calculation time ([impact-methods.md](impact-methods.md#flows-of-another-list)).
- **Waste treatment.** A process whose reference flow is a waste input becomes a waste treatment. Its by-products, such as recovered heat, become avoided products.
- **Units with two meanings.** When a package defines a unit differently from the database, amounts in it are converted with the package's own factor, so they keep their meaning. When it isn't clear which definition is off, nothing is converted and a warning names the unit.
- **Parameters.** Global parameters become database parameters. If one exists with another value, the app asks whether to skip or replace it.
- **Uncertainty** is converted to the forms in [calculation.md](calculation.md#uncertainty). Distributions the model doesn't have (beta, gamma, binomial) are dropped with a note.

## openLCA JSON-LD

The [olca-schema](https://greendelta.github.io/olca-schema/) package, version 2.

- `defaultProvider` names the supplying process and is tried before the product name.
- `isAvoidedProduct` becomes an avoided product.
- Allocation factors become percentages.
- Impact methods come with their normalisation and weighting sets. openLCA publishes normalisation references, which are stored as their inverse.
- Parameters with the scope `IMPACT` are not supported and are reported.

## ILCD

- `resultingAmount` is used when it is there, otherwise `meanAmount`.
- Each impact category is a data set of its own; they are grouped into a method by the methodology name. The files carry no normalisation or weighting values.
- A provider is known only when openLCA wrote the file. Otherwise links go by product name.

## EcoSpold 1 and 2

- An input with a negative amount is either waste sent to treatment or a by-product credit. Its supplier decides: when that is a waste treatment it becomes waste to treatment, when it is an ordinary process an avoided product. When the supplier isn't in the import it becomes waste to treatment, with a warning.
- `activityLinkId` (EcoSpold 2) names the supplier.
- When an EcoSpold 1 file repeats a process name, the later ones get their data set number after the name.

## Excel templates

Blank templates are in `resources/templates/` and can be saved from the app. Row 1 holds the headers, each further row one record. A cell may hold a number, a formula or an expression with parameters, written as text.

**`process-template.xlsx`.** The first column, `Process`, ties the rows of all sheets together.

| Sheet          | Columns                                                                                                                                                               |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Processes`    | Process, Category type, Type, Geography, Infrastructure, Status, Comment                                                                                              |
| `Products`     | Process, Product name, Amount, Unit, Allocation %, Waste type, Category, Comment                                                                                      |
| `Technosphere` | Process, Section (Materials/fuels, Electricity/heat, Avoided products, Waste to treatment), Provider product name, Amount, Unit, Distribution, SD², Min, Max, Comment |
| `Elementary`   | Process, Compartment, Sub-compartment, Substance, CAS, Amount, Unit, Distribution, SD², Min, Max, Comment                                                             |
| `Parameters`   | Scope, Process, Kind, Name, Value or expression, Distribution, SD², Min, Max, Hidden, Comment                                                                         |

A blank allocation is 100 % when there is one product. A waste treatment takes its first `Products` row as the waste it treats.

**`cf-table-template.xlsx`.** One impact assessment method.

| Sheet               | Columns                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------- |
| `Method`            | Name, Version, Comment, Use damage assessment, Use normalization, Use weighting, Use addition, Weighting unit |
| `Impact categories` | Impact category, Unit                                                                                         |
| `Factors`           | Impact category, Compartment, Sub-compartment, Substance, CAS, Factor, Unit (per)                             |
| `Damage categories` | Damage category, Unit, Impact category, Factor                                                                |
| `NW sets`           | Set name, Level (Damage or Impact), Category, Normalization multiplier (1 / reference), Weighting factor      |

## JSON models for the engine

`npm run engine` and `readJsonModel` read this format; the app doesn't. [examples/bracket.json](../examples/bracket.json) and [examples/method.json](../examples/method.json) are complete examples. The full set of fields is in `src/core/model/process.ts` and `method.ts`.

```json
{
  "units": [
    { "name": "kg", "factor": 1, "referenceUnit": "kg", "quantity": "Mass" },
    { "name": "g", "factor": 0.001, "referenceUnit": "kg", "quantity": "Mass" }
  ],
  "libraries": [
    {
      "name": "My library",
      "parameters": [
        { "name": "coating", "value": 0.02 },
        { "name": "coating_g", "expression": "coating * 1000" }
      ],
      "processes": [
        {
          "name": "Coated part",
          "products": [{ "name": "Coated part", "amount": 1, "unit": "kg" }],
          "technosphere": [
            { "section": "materialsFuels", "name": "Paint", "amount": "coating_g", "unit": "g" }
          ],
          "elementary": [
            { "section": "emissionsToAir", "substance": "Solvent", "amount": 5, "unit": "g" }
          ]
        }
      ]
    }
  ]
}
```

- **Required** for a process: `name`, and for each exchange its section, name, amount and unit. The rest has defaults: allocation 100, sub-compartment `(unspecified)`, no infrastructure.
- **An amount** is a number or an expression in quotes.
- **`technosphere` sections:** `materialsFuels`, `electricityHeat`, `avoidedProducts`, `wasteToTreatment`.
- **`elementary` sections:** `resources`, `emissionsToAir`, `emissionsToWater`, `emissionsToSoil`, `finalWasteFlows`, `nonMaterialEmissions`, `socialIssues`, `economicIssues`.
- **A waste treatment** has a `wasteOutput` instead of `products`: `{ "kind": "treatment", "name": …, "amount": …, "unit": … }`.
- **Product stages** go under `stages` of a library. The reference models `b10-b11` and `b6-b13` show every type.
- **`databaseParameters`**, next to `libraries`, count in all of them.
- **A waste scenario** has `"kind": "scenario"` there, and `wasteFractions` that say where the waste goes.
- An unknown field, a wrong choice or a text where a number belongs is an error that names its place, so that a typing mistake can't silently change a result.

A **method** has `impactCategories` with their `factors`, and optionally `damageCategories` and `nwSets`. The compartment of a factor is `raw`, `air`, `water`, `soil`, `waste`, `non-material`, `social` or `economic`. A step is used when the method has data for it, unless `useDamage`, `useNormalization`, `useWeighting` or `useAddition` says otherwise.

## Adding a format

Write an `Importer` (`src/core/io/importer.ts`): `detect` recognises the file, `import` emits records. Register it in `registry.ts`; the wizard and the command line then offer it. Add a test that imports a small made-up file and calculates it. The reference model `b21` is written in three formats this way.
