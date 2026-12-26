import { sparseSolver } from './sparse-lu';
import type { Csc, Factorization, SparseSolver } from './types';

export { denseSolver } from './dense';
export { sparseSolver, createSparseSolver, blockStructure } from './sparse-lu';
export type { SparseSolverOptions } from './sparse-lu';
export { factorPart } from './part';
export { generateLcaMatrix } from './synthetic';
export type { SyntheticOptions } from './synthetic';

/**
 * The built-in TypeScript solver: block-triangular sparse LU at every size. Outside loops it solves
 * by substitution, so what a demand doesn't use is exactly 0; dense LU over a whole small system
 * left residues such as -1.1E-16 there.
 */
export const tsSolver: SparseSolver = {
  name: 'ts',
  factor: (a: Csc): Factorization => sparseSolver.factor(a),
};

/** Factorises `a` and solves a single right-hand side. */
export function solveOnce(a: Csc, b: Float64Array): Float64Array {
  return tsSolver.factor(a).solve(b);
}
