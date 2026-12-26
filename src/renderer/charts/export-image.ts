/**
 * Turns a chart on screen into a picture that stands on its own: an SVG with its colours
 * and fonts written into it, always in the light theme, and a PNG of the same.
 *
 * The page's styles come from classes and CSS variables, which mean nothing outside the app. So a
 * copy of the chart is placed off screen in a light-theme element, and the styles the browser
 * works out for it are written onto each element.
 */
import {
  layoutPicture,
  pngScale,
  xmlSafe,
  type PictureContent,
  type TextClass,
} from './export-layout';
import './charts.css';

const NS = 'http://www.w3.org/2000/svg';
const SHAPE_STYLES = ['fill', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray'];
const TEXT_STYLES = ['fill', 'font-size', 'font-weight'];
/** SVG's own defaults, which need no attribute. */
const DEFAULTS: Record<string, string> = {
  stroke: 'none',
  'stroke-opacity': '1',
  'stroke-dasharray': 'none',
  'font-weight': '400',
};
const SCREEN_ONLY = ['class', 'data-testid', 'tabindex', 'role', 'aria-label'];

export interface ChartPicture {
  svg: string;
  png: Uint8Array;
  /** The PNG is smaller than on screen, because the chart is very large. */
  reduced: boolean;
}

function element(name: string, attributes: Record<string, string | number>): SVGElement {
  const el = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, String(v));
  return el;
}

function textElement(text: string, className: TextClass, x = 0, y = 0): SVGTextElement {
  const el = element('text', { class: className, x, y }) as SVGTextElement;
  el.textContent = text;
  return el;
}

/** Writes the styles in effect onto the element, and drops what only the screen needs. */
function writeStyles(el: Element): void {
  const isText = el.tagName === 'text';
  if (isText || ['rect', 'line', 'path'].includes(el.tagName)) {
    const css = getComputedStyle(el);
    const stroked = css.stroke !== 'none';
    for (const name of isText ? TEXT_STYLES : SHAPE_STYLES) {
      const value = css.getPropertyValue(name);
      if (value === '' || value === DEFAULTS[name]) continue;
      if (name.startsWith('stroke-') && !stroked) continue;
      el.setAttribute(name, value);
    }
  }
}

function toSvgText(chart: SVGSVGElement, content: Omit<PictureContent, 'width' | 'height'>) {
  const host = document.createElement('div');
  host.className = 'chart-export-host theme-light';
  host.setAttribute('aria-hidden', 'true');
  const root = document.createElementNS(NS, 'svg');
  host.append(root);
  document.body.append(host);
  try {
    const measure = (text: string, className: TextClass) => {
      const el = textElement(text, className);
      root.append(el);
      const width = el.getComputedTextLength();
      el.remove();
      return width;
    };
    const size = { width: chart.width.baseVal.value, height: chart.height.baseVal.value };
    const layout = layoutPicture({ ...content, ...size }, measure);
    const { width, height } = layout;
    for (const [k, v] of Object.entries({ width, height, viewBox: `0 0 ${width} ${height}` })) {
      root.setAttribute(k, String(v));
    }
    root.append(element('rect', { class: 'chart-export-bg', width, height }));
    const { x, y } = layout.chart;
    // What the page cuts off at the chart's edge (a network's loop line) must not cross the text.
    const clipped = getComputedStyle(chart).overflowX !== 'visible';
    const drawing = clipped
      ? element('svg', { x, y, ...size, overflow: 'hidden' })
      : element('g', { transform: `translate(${x} ${y})` });
    drawing.append(...chart.cloneNode(true).childNodes);
    // Tooltips: they belong to the screen, and would hide more text in the file than it shows.
    for (const title of drawing.querySelectorAll('title')) title.remove();
    root.append(
      drawing,
      ...layout.boxes.map(({ className, ...box }) =>
        element('rect', { class: className, ...box, ...(box.width === box.height && { rx: 2 }) }),
      ),
      ...layout.texts.map((t) => textElement(t.text, t.className, t.x, t.y)),
    );
    const all = [...root.querySelectorAll('*')];
    for (const el of all) writeStyles(el);
    root.setAttribute('font-family', getComputedStyle(root).fontFamily);
    // Afterwards, because the styles depend on the classes of the elements around each one.
    for (const el of all) for (const name of SCREEN_ONLY) el.removeAttribute(name);
    return { svg: xmlSafe(new XMLSerializer().serializeToString(root)), width, height };
  } finally {
    host.remove();
  }
}

async function toPng(svg: string, width: number, height: number, scale: number) {
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('The picture could not be made'));
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(width * scale));
  canvas.height = Math.max(1, Math.floor(height * scale));
  canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('The picture could not be made');
  return new Uint8Array(await blob.arrayBuffer());
}

export async function chartPicture(
  chart: SVGSVGElement,
  content: Omit<PictureContent, 'width' | 'height'>,
): Promise<ChartPicture> {
  const { svg, width, height } = toSvgText(chart, content);
  const scale = pngScale(width, height);
  return { svg, png: await toPng(svg, width, height, scale), reduced: scale < 1 };
}
