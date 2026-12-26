# Impact assessment methods

How Flowtally stores and applies a method. The code is in `src/core/engine/lcia/`, the types are in `src/core/model/method.ts`. The app contains no methods; import one or use a JSON file ([import-formats.md](import-formats.md)).

## The steps

| Step                 | Calculation                                                | Used when                        |
| -------------------- | ---------------------------------------------------------- | -------------------------------- |
| 1. Characterisation  | `h = Σ factor × flow` per impact category                  | always                           |
| 2. Damage assessment | `d = Σ factor × h` per damage category                     | the method has damage categories |
| 3. Normalisation     | `n = d × N` (or `h × N` without step 2)                    | a set is chosen                  |
| 4. Weighting         | `w = n × W` (or without normalisation, `d × W` or `h × W`) | a set is chosen                  |
| 5. Single score      | `S = Σ w`, in the method's weighting unit                  | weighting is used                |

**Normalisation values are multipliers**, the inverse of the reference: a reference of 20 kg per person is stored as 0.05. Importers of formats that publish the reference itself invert it.

A method can have several **normalisation and weighting sets**. The setup names one. Values are per damage category when the method uses damage assessment, otherwise per impact category. A missing value counts as 0.

## Finding the factor of a flow

A flow is a substance in a compartment and a sub-compartment. Names are compared without regard to capitals.

1. A factor for exactly this substance, compartment and sub-compartment.
2. Otherwise, the factor of the substance for `(unspecified)` in the same compartment.
3. Otherwise there is no factor. The flow counts as nothing and is listed under Checks.

Consequences:

- An explicit factor of 0 stops the fallback. Methods use that, for example, for long-term emissions.
- There is no fallback the other way: a flow with an unspecified sub-compartment doesn't pick up a factor that exists only for a specific one.
- Regional variants are substances of their own, such as `Water, FR`. Factors with a location other than `GLO` are stored but not used.
- Factors are converted to the reference unit of the substance's quantity. A factor of 1 per g is 1000 per kg.

CAS numbers are for information only.

## Damage categories

A damage category lists impact categories with a factor each. **An impact category counts in one damage category only: the last one that lists it** (reference model b27). The app warns about the others, in the diagnostics and on the method's page.

An impact category that belongs to no damage category doesn't reach normalisation or weighting when the method uses damage assessment.

## Example

`examples/method.json`, applied to the bracket of `examples/bracket.json`:

| Category         | Characterised   | × normalisation | × weight     |
| ---------------- | --------------- | --------------- | ------------ |
| Climate change   | 1.83 kg CO2 eq  | × 0.1 = 0.183   | × 60 = 10.98 |
| Acidification    | 0.002 kg SO2 eq | × 10 = 0.02     | × 40 = 0.8   |
| **Single score** |                 |                 | **11.78 Pt** |

## Contributions

- **By process** (`processContributionTable`): what each process adds, summed over all places where it occurs, at any step (reference model b25).
- **By substance** (`substanceContributionTable`): the inventory expressed as an impact, with a cut-off that groups small rows into "Remaining substances" (reference model b22).
- **Network and tree** (`buildNetwork`, `expandTree`): each box holds the result of a process with everything upstream. A process above the cut-off stays linked to the product, also when the processes between them are below it (reference model b26).

## Flows of another list

Databases and methods often name the same flow differently. Before a calculation, `applyMapping` in `src/core/mapping/` translates each flow into one the method knows:

1. the method has a factor for the flow as it is written: nothing changes;
2. the method has a factor with the same flow UUID;
3. a mapping rule leads to one of the method's flows, directly or through the Federal Elementary Flow List (FEDEFL).

Rules have the 14 columns of a FEDEFL mapping file, plus a status: proposed, accepted or rejected. Only accepted rules count, unless you ask for the proposed ones too. The engine itself never changes a flow, and `npm run engine` applies no mapping.

## Choosing a method

A setup stores the method's name and library. When only the name is known, it must match exactly one method, otherwise the calculation stops and lists the libraries that have it.

In the app, methods can be edited only in a project. **Copy to project…** gives an editable copy of any method.
