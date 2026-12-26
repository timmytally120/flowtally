# Reference fixtures

Fully made-up models with the results an independent LCA program gives for them. The golden tests calculate each model with this engine and compare every cell. No third-party library, method or database data is used.

Each folder holds:

- `model.json`: the model in the engine's own shape (`LcaModel`, with the units as an array). A few folders have more than one.
- `expected.json`: the reference inventories, one case per product. `columns` are the columns of an Analyze result.
- `method.json`, in some folders: a made-up impact assessment method.

Amounts must agree to a relative 1e-9 plus the rounding of the reference value, which has 8 significant digits. A value that is 0 in the reference must be exactly 0.

Comments in the code name a fixture by its number, for example "(B17)".

| Folder     | What it pins                                                                                                                                                                                                                           |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `b6-b13/`  | An additional life cycle is the last column; a disposal scenario as end of life is one column under its name; separated waste rows apply in turn; a disposal scenario's waste share, disassembly and reuse. Cases B6-XP, B7-XP and B13 |
| `b10-b11/` | A life cycle's end of life ignores any amount and is one column named after the waste scenario; a product stage has no column of its own; two lines from the same provider are two columns                                             |
| `b14/`     | A process parameter used in an emission amount (`co2_share*2`)                                                                                                                                                                         |
| `b16/`     | A process with two co-products, 60 % and 40 %. The single products at 60 % and 0 % in the model are refused (`engine.test.ts`)                                                                                                         |
| `b17/`     | A converging loop of two processes and a process that uses its own product: one column named after the product. The diverging loops in the model are refused (`engine.test.ts`)                                                        |
| `b21/`     | An avoided product inside a waste treatment is credited in the treatment's column. The importer tests read the same model as JSON-LD, ILCD and EcoSpold packages                                                                       |
| `b22/`     | The inventory by impact: characterised per substance, with sub-compartments and a cut-off, at every indicator step                                                                                                                     |
| `b23/`     | A life cycle's own parameter wins over the project parameter of the same name and doesn't reach into the assembly it uses                                                                                                              |
| `b24/`     | A database parameter that a second import (`model-2.json`) brings again: 2 kg when skipped, 5 kg when replaced                                                                                                                         |
| `b25/`     | Process contribution at every indicator step. The expected numbers are in the tests                                                                                                                                                    |
| `b26/`     | The network: a process above the cut-off stays linked to the product through one below it, and the boxes of a loop leave out its feedback. The expected boxes are in `src/main/calc/convert.test.ts`                                   |
| `b27/`     | An impact category listed under two damage categories counts in the last one only                                                                                                                                                      |
| `b28/`     | A part measured in pieces keeps its production, isn't treated at the end of life, and gives a warning                                                                                                                                  |
| `b29/`     | Allocations that add up to 99.9999999 % are calculated; 99.9999 % and 99.99 % are refused                                                                                                                                              |
| `b30/`     | A process keeps its link after the process it uses is copied                                                                                                                                                                           |
| `b32/`     | A life cycle with three sets of parameter values, comparisons and `and` in calculated parameters; an input with the amount 0 has no column                                                                                             |
