import { createContext } from 'react';

/** What a chart's picture says about the result it was drawn from. */
export interface ChartSource {
  /** Starts the suggested file name: the setup's name. */
  readonly name: string;
  /** The picture's last line: what was calculated, with which method. */
  readonly details: string;
}

/** Set by the result view for every chart in it. */
export const ChartSourceContext = createContext<ChartSource>({ name: '', details: '' });
