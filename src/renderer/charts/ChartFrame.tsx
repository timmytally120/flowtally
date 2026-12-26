/**
 * The frame every result chart shares: its title, **Copy chart** and **Save chart…**, a
 * note, the drawing (the first `<svg>` in `children`) and the legend.
 */
import { useContext, useRef, useState, type ReactNode } from 'react';
import { TEST_IDS } from '../../shared/testids';
import { useToasts } from '../components/Toasts';
import { invoke } from '../lib/ipc';
import './charts.css';
import { ChartSourceContext } from './chart-source';
import { chartPicture } from './export-image';
import type { LegendItem } from './export-layout';
import { Legend } from './Legend';

export interface ChartFrameProps {
  /** Short id used in `data-testid="chart-<id>"`, e.g. `damage`. */
  id: string;
  title: string;
  /** Ends the suggested file name (default: the title). */
  fileLabel?: string;
  /** Shown above the chart, and in its picture. */
  note?: string;
  /** Only in the picture: what the page says around the chart, such as its cut-off. */
  pictureNote?: string;
  legend?: LegendItem[];
  /** New data is on its way, so the drawing may not match its title yet. */
  busy?: boolean;
  children: ReactNode;
}

export function ChartFrame(p: ChartFrameProps) {
  const source = useContext(ChartSourceContext);
  const toasts = useToasts();
  const body = useRef<HTMLDivElement>(null);
  const [working, setWorking] = useState(false);
  const legend = p.legend ?? [];

  const run = async (action: 'Copy chart' | 'Save chart') => {
    const svg = body.current?.querySelector('svg');
    if (!svg) return;
    setWorking(true);
    try {
      const { reduced, ...picture } = await chartPicture(svg, {
        title: p.title,
        notes: [p.note, p.pictureNote].filter((n) => n !== undefined),
        legend,
        details: source.details,
      });
      const hint = reduced
        ? '. This chart is very large, so the picture is reduced; save it as SVG to keep it sharp'
        : '';
      if (action === 'Copy chart') {
        await invoke('chart:copy', { png: picture.png });
        toasts.info(`Copied the chart${hint}`);
      } else {
        const name = `${source.name} ${p.fileLabel ?? p.title}`.trim();
        const { path } = await invoke('chart:save', { name, ...picture });
        if (path) toasts.info(`Saved ${path}${/\.svg$/i.test(path) ? '' : hint}`);
      }
    } catch (e) {
      toasts.error(e, action);
    } finally {
      setWorking(false);
    }
  };
  const disabled = working || p.busy === true;

  return (
    <figure className="chart" data-testid={TEST_IDS.chart(p.id)}>
      <figcaption>
        <span className="chart-title">{p.title}</span>
        <button
          type="button"
          className="btn btn-small"
          data-testid={TEST_IDS.chartCopy}
          title="Copy the chart as a picture"
          disabled={disabled}
          onClick={() => void run('Copy chart')}
        >
          Copy chart
        </button>
        <button
          type="button"
          className="btn btn-small"
          data-testid={TEST_IDS.chartSave}
          title="Save the chart as a PNG or SVG file"
          disabled={disabled}
          onClick={() => void run('Save chart')}
        >
          Save chart…
        </button>
      </figcaption>
      {p.note !== undefined && <p className="chart-note">{p.note}</p>}
      <div ref={body}>{p.children}</div>
      {legend.length > 0 && <Legend items={legend} />}
    </figure>
  );
}
