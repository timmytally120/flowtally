/**
 * Uses the engine as a library: the climate impact of the bracket for several steel masses.
 *
 *   npx tsx examples/calculate.ts
 */
import fs from 'node:fs';
import { calculateSetup, resultTables } from '../src/core/engine';
import { readJsonMethod, readJsonModel } from '../src/core/io/json-model';
import type { CalculationSetup } from '../src/core/model';

const read = (name: string): unknown =>
  JSON.parse(fs.readFileSync(new URL(name, import.meta.url), 'utf8'));

const model = readJsonModel(read('bracket.json'));
const method = readJsonMethod(read('method.json'));

const setup: CalculationSetup = {
  name: 'Bracket',
  calculation: 'analyze',
  products: [{ amount: 1, unit: 'p', product: 'Bracket', project: 'Example' }],
  method: { method: method.name, nwSet: 'Example weights' },
  perSubCompartment: false,
  excludeInfrastructure: false,
  excludeLongTerm: false,
  chartOptions: {},
  // One calculation per set of parameter values; each set is a column of the result.
  parameterSets: {
    parameters: [{ level: 'project', library: 'Example', name: 'steel_mass' }],
    sets: [
      { name: '0.4 kg steel', values: [0.4] },
      { name: '0.5 kg steel', values: [0.5] },
      { name: '0.6 kg steel', values: [0.6] },
    ],
  },
};

const { characterization } = resultTables(calculateSetup(model, setup, method));
const climate = characterization!.rows.find((r) => r.key[0] === 'Climate change')!;
characterization!.valueColumns.forEach((column, i) => {
  console.log(`${column}: ${climate.values[i]!.toFixed(3)} ${climate.unit}`);
});
