# How Flowtally calculates

This page states the rules behind the numbers. The code is in `src/core/engine/`. Names such as (b17) refer to the folder in `test/fixtures/golden-synthetic/` whose reference results pin the rule. A rule marked _own choice_ has no reference result behind it.

## The model

- A **process** has one or more products and lists what it uses and emits: avoided products, materials and fuels, electricity and heat, elementary flows (resources, emissions to air, water and soil, final waste, and so on), waste to treatment, and parameters.
- **Linking goes by product name.** An input names the product it needs, not the process. When the file names the supplying process as well, that one is tried first. With several providers of that name, the one in the process's own library is used, otherwise the one in the earliest library of the model. Two in the same library stop the calculation, which names both.
- A **system process** is already aggregated: it has elementary flows but no inputs.
- **Product stages** (assembly, life cycle, disposal scenario, disassembly, reuse) reference processes and other stages. They have no elementary flows of their own.

`LcaModel` in `src/core/engine/model.ts` holds all this as plain data. It is the engine's only input besides the setup and the method.

## From processes to matrices

Each pair of process and product is one column, an _activity_.

- **Technology matrix `A`** (products × activities): `+1` for the column's own product, `−x` for each input, `+y` for each avoided product, `−w` for each waste sent to treatment.
- **Intervention matrix `B`** (elementary flows × activities): the amounts of the elementary flows, with emissions and resources both positive. A flow is identified by substance, compartment and sub-compartment; a sub-compartment that isn't given is `(unspecified)`.
- **Demand `f`**: the amounts the setup asks for.

The engine solves `A·s = f` for the scaling factors `s`; the inventory is `g = B·s`. It solves directly, with a sparse LU factorisation over the blocks of the matrix, not by iteration.

Details that matter:

- **Units.** Every amount is converted to the reference unit of its quantity first: kWh to MJ with 3.6, g to kg with 0.001. An input must have the same quantity as the product it links to.
- **Only what the demand reaches is solved.** A mistake elsewhere in the model is a warning, "Not used by this setup: …", and doesn't stop the calculation.
- **Zeros are exact.** What a result column doesn't use is exactly 0 in it, not a rounding residue. Where a credit cancels a burden inside one cell, a small residue can stay.

### Loops

Processes may use each other's products, or their own.

- A loop is accepted when it converges: the spectral radius of `O·D⁻¹` must be below 1, where `D` holds the net outputs of the loop's columns and `O` the uses between them. Otherwise the calculation stops and names the products in the loop (b17).
- A process that uses its own product is calculated with its net output. When it uses more than it makes, the result is negative and comes with a warning.

## Allocation and avoided products

For product `i` with amount `a` and allocation share `p`:

- its own output becomes `1`; the co-products don't appear in the column;
- every other exchange `x` becomes `p · x / a`. That includes avoided products and waste to treatment (b16, b21).

The percentages of one process must add up to 100, also when there is only one product. Up to 0.000001 percentage points off counts as 100 (b29). A product at 0 % carries nothing: its result is 0.

An avoided product is credited wherever it stands, also inside a waste treatment (b21).

## The switches of a setup

- **Exclude long-term emissions** leaves out elementary flows whose sub-compartment name contains "long-term", from the inventory and the impacts.
- **Exclude infrastructure processes** removes every link to a process marked as infrastructure, with everything upstream of it.
- **Per sub-compartment** only changes how the inventory is grouped. Characterisation always uses the full detail.

Cut-offs in networks, trees and tables only hide rows. The calculation always includes everything.

## Analyze and Compare

- **Analyze** calculates all products of the setup together. For one product it adds a column for the product's own emissions and one for each direct input, including everything upstream of it (b10-b11). Two lines from the same provider are two columns; an input with the amount 0 has none (b32). A product inside a loop has only the total (b17).
- **Compare** calculates each product on its own and puts the results side by side. It isn't a difference.
- **Parameter sets** run the same setup once per set of parameter values. Analyze shows the total of each set, Compare each product with every set (b32). Stored values don't change.

## Product stages and waste

**Assembly.** `n` assemblies are `n` times the sum of their material and process lines. Sub-assemblies are expanded. The materials by mass, with their waste types, form the assembly's _composition_. A part in pieces or m² keeps its production, but isn't in the composition; a warning says so (b28).

**Life cycle.** The sum of the assembly, the use processes, the end of life of the assembly's composition, and any additional life cycles. The end of life always takes the whole assembly, whatever amount its line has (b10-b11).

**Waste scenario.** Applied to a composition, in this order (b6-b13):

1. rows that name the material take their percentage of its mass;
2. rows that name its waste type take theirs of what is left;
3. "All waste types" rows take theirs of what is still left;
4. the rest is split over the "remaining waste" rows, which must add up to 100 %.

Each part goes to a waste treatment or to another waste scenario. The scenario's own inputs scale with the waste mass.

**Disposal scenario.** Splits discarded products over waste scenarios, disassemblies and reuse. A reuse of 25 % is a credit of 25 % of the assembly's production, plus the reuse processes (b6-b13).

**Disassembly.** Sends a percentage of each sub-assembly to a disposal scenario of its own. Everything that isn't separated goes to the remaining waste scenarios (b6-b13).

Example: 2 kg of plastic, of which 50 % is incinerated and the rest landfilled, sends 1 kg to incineration and 1 kg to landfill.

Stages are compiled into ordinary columns of `A` before solving, so they follow the same mathematics as processes.

## Parameters and expressions

Any amount, allocation percentage or waste percentage can be an expression.

- **Scopes:** process or product stage, then project (library), then database. The nearest definition wins. A stage's parameters count only in its own lines, not in the assembly it uses (b23).
- **Kinds:** input parameters have a value; calculated parameters have an expression that may use others. A cycle is an error.
- **Names** are case-insensitive. They start with a letter or `_`, followed by letters, digits or `_`.

From weakest to strongest binding:

| Operators        | Notes                         |
| ---------------- | ----------------------------- |
| `or`             |                               |
| `and`            |                               |
| `not`            |                               |
| `= <> < <= > >=` | 1 for true, 0 for false       |
| `+ -`            |                               |
| `* /`            |                               |
| sign `-` and `+` | `-2^2` is −4                  |
| `^`              | right to left: `2^3^2` is 512 |

Functions: `if(condition, then, else)`, `min`, `max`, `abs`, `sqrt`, `exp`, `ln` (natural) and `log` (base 10).

Except for the comparisons, `and` and the four basic operations (b14, b32), the list and the binding order are an own choice.

## Uncertainty

An amount can carry a distribution:

| Distribution | Stored as                                     |
| ------------ | --------------------------------------------- |
| Lognormal    | The squared geometric standard deviation, ≥ 1 |
| Normal       | Twice the standard deviation                  |
| Triangle     | Minimum and maximum; the amount is the mode   |
| Uniform      | Minimum and maximum                           |

Normal calculations don't use them. `runMonteCarlo` in `src/core/engine/montecarlo/` draws the values with a seeded generator, so a run can be repeated exactly.

## Impact assessment

The steps after the inventory are described in [impact-methods.md](impact-methods.md).

## Errors and warnings

Every result has a list of diagnostics with a severity, a code and a readable message. An error in something the setup uses stops the calculation with an `EngineError`, which holds all problems found, not just the first. Nothing is left out silently.
