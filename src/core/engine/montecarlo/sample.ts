import type { Uncertainty } from '../../model';
import type { Sampler } from '../types';
import type { Rng } from './random';

/**
 * A sampler for `calculate`'s matrix build. The build draws in a fixed order, so a seeded `rng`
 * makes a run reproducible. `value` is the amount's (or parameter's) deterministic value; a
 * distribution with unusable parameters returns it unchanged.
 */
export function createSampler(rng: Rng): Sampler {
  return (value: number, u: Uncertainty): number => {
    switch (u.distribution) {
      case 'lognormal': {
        // sd2 is the squared geometric SD (>= 1): sigma = ln(sqrt(sd2)); the median stays `value`.
        if (u.sd2 === undefined || !(u.sd2 > 1)) return value;
        const sigma = Math.log(Math.sqrt(u.sd2));
        return value * Math.exp(sigma * rng.normal());
      }
      case 'normal': {
        // The stored slot is 2 x SD, so SD = sd2 / 2.
        if (u.sd2 === undefined || !(u.sd2 > 0)) return value;
        return value + (u.sd2 / 2) * rng.normal();
      }
      case 'triangle': {
        const { min, max } = u;
        if (min === undefined || max === undefined || !(max > min)) return value;
        const mode = Math.min(Math.max(value, min), max);
        const f = (mode - min) / (max - min);
        const p = rng.uniform();
        return p < f
          ? min + Math.sqrt(p * (max - min) * (mode - min))
          : max - Math.sqrt((1 - p) * (max - min) * (max - mode));
      }
      case 'uniform': {
        const { min, max } = u;
        if (min === undefined || max === undefined || !(max > min)) return value;
        return min + (max - min) * rng.uniform();
      }
      default:
        return value;
    }
  };
}
