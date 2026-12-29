// Trend charts, drawn as plain SVG — no chart library, matching the rest of the
// front end and needing no external request.
//
// Ported from public/assets/charts.js unchanged. It builds detached DOM nodes
// rather than JSX on purpose: it is a self-contained renderer, not application
// logic, and the components mount its output through a ref. Rewriting several
// hundred lines of hand-tuned geometry as markup would risk visual drift for no
// behavioural gain.
//
// Every colour here was checked with the dataviz palette validator rather than
// picked by eye. Three results drove the choices below, and all three are worth
// knowing before changing them:
//
//   - A mark has to sit in the OKLCH lightness band 0.43–0.77 and clear 3:1
//     against the surface it is drawn on. Neither brand colour this app has
//     had could be used as the mark directly, and they failed at opposite ends:
//     the old brand purple #3a104a was too dark (L 0.27), and the brand lime
//     #c2ff85 that replaced the interim violet is far too light (L 0.95, and
//     1.06:1 on the card — a line you cannot see at all). So SERIES is the
//     lime's readable-on-light step, the same value --gold carries in
//     theme.css: L 0.50, and 4.6:1 on the --sunken the charts sit on.
//   - The obvious "red = new, green = fixed" pairing collapses under
//     deuteranopia: ΔE 3.8, where 8 is the target and 6 the floor. So "fixed"
//     is the validated cool hue below, giving ΔE 24.5. Position (above vs below
//     the baseline) carries the meaning anyway; colour only reinforces it.
//     Please don't "correct" FIXED back to green.
//   - ADDED and FIXED are therefore left at the exact values that pair was
//     validated at, even though the palette around them moved: they are a
//     matched pair, and the ΔE above is a claim about the two of them together.
//     Both happen to land within a shade of the new rose and blue anyway.
//
// SERIES never shares a chart with the pair — it draws the line and sparkline
// charts, they draw the bars — so the lime against red needed no check of its
// own.

const CHART = {
  series: '#4d7c0f', // lime-700 = --gold — in band and 4.6:1 on the card
  added: '#b81e38', // new issues — above the baseline
  fixed: '#2a78d6', // fixed issues — below the baseline
  grid: '#e5e5e5', // --line, one step off the surface
  muted: '#737373', // --muted, for axis and label text
  // The colour the 2px gaps and rings are painted in, so it has to be whatever
  // is actually behind the chart: the charts open inside an expanded table row,
  // which is --sunken, not the page background.
  surface: '#f5f5f5',
  faint: '#d4d4d4', // de-emphasis, for the sparkline's body
};

const NS = 'http://www.w3.org/2000/svg';

const el = (name: string, attrs: Record<string, string | number> = {}): SVGElement => {
  const node = document.createElementNS(NS, name) as SVGElement;
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
};

// Series names and versions come from the tested site and the database, so they
// are inserted as text nodes and never as markup.
const textNode = (s: unknown) => document.createTextNode(String(s ?? ''));

const niceTicks = (max: number): number[] => {
  if (max <= 0) return [0, 1];
  const pow = Math.pow(10, Math.floor(Math.log10(max)));
  const step = max / pow > 5 ? 2 * pow : max / pow > 2 ? pow : pow / 2;
  const top = Math.ceil(max / step) * step;
  const out: number[] = [];
  for (let v = 0; v <= top + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
};

const fmt = (n: number | null | undefined): string =>
  n == null ? '—' : Math.abs(n) >= 10000 ? Math.round(n / 1000) + 'k' : String(+(+n).toFixed(2));

export type Series = (number | null)[];

/* ---------------- Sparkline ---------------- */

// The trend element of a stat tile: body in the de-emphasis hue, the current
// value in the accent so the eye lands on "where it is now". No axes, no
// labels — the number beside it carries the value.
/**
 * `stroke` and `dot` are additive and default to the values every existing
 * caller already got, so nothing that does not pass them changes. They exist for
 * the SEO tab's issue cards, where the line is read next to a severity heading
 * and a neutral grey one reads as a different, unrelated thing.
 *
 * Both are still marks under the rule at the top of this file — they have to sit
 * in the OKLCH lightness band and clear 3:1 on the surface behind them. The two
 * passed in practice are --err and --warn, which this app already uses as text
 * on the same backgrounds, so they clear it by construction. Please don't hand
 * this a brand tint that has not been checked.
 */
export function sparkline(
  values: Series,
  {
    width = 74,
    height = 22,
    stroke = CHART.faint,
    dot = CHART.series,
  }: { width?: number; height?: number; stroke?: string; dot?: string } = {}
): SVGElement {
  const svg = el('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img' });
  const points = values.filter((v): v is number => v != null);
  if (points.length < 2) return svg;

  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const pad = 3;
  const x = (i: number) => pad + (i * (width - pad * 2)) / (values.length - 1);
  const y = (v: number) => height - pad - ((v - min) / span) * (height - pad * 2);

  // Break the path wherever a value is missing, so a category that was switched
  // off for a run reads as a gap rather than a plunge to zero.
  let d = '';
  let open = false;
  values.forEach((v, i) => {
    if (v == null) {
      open = false;
      return;
    }
    d += `${open ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
    open = true;
  });
  svg.appendChild(
    el('path', {
      d,
      fill: 'none',
      stroke,
      'stroke-width': 2,
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
    })
  );

  const lastIndex = values.reduce((acc: number, v, i) => (v != null ? i : acc), -1);
  if (lastIndex >= 0) {
    // 2px surface ring so the dot stays legible where it sits on the line.
    svg.appendChild(
      el('circle', {
        cx: x(lastIndex),
        cy: y(values[lastIndex] as number),
        r: 4,
        fill: dot,
        stroke: CHART.surface,
        'stroke-width': 2,
      })
    );
  }
  const label = el('title');
  label.appendChild(textNode(`${values.length} runs, latest ${fmt(values[lastIndex])}`));
  svg.appendChild(label);
  return svg;
}

/* ---------------- Shared plot furniture ---------------- */

const PLOT = { w: 520, h: 150, left: 44, right: 14, top: 12, bottom: 26 };

function plotFrame(title: string, { w = PLOT.w, h = PLOT.h }: { w?: number; h?: number } = {}) {
  const figure = document.createElement('figure');
  figure.className = 'chart';
  const caption = document.createElement('figcaption');
  caption.appendChild(textNode(title));
  figure.appendChild(caption);
  const svg = el('svg', {
    viewBox: `0 0 ${w} ${h}`,
    preserveAspectRatio: 'none',
    class: 'chart-svg',
    role: 'img',
  });
  figure.appendChild(svg);
  return { figure, svg };
}

function yAxis(
  svg: SVGElement,
  ticks: number[],
  scaleY: (v: number) => number,
  { left = PLOT.left, w = PLOT.w, right = PLOT.right }
) {
  for (const t of ticks) {
    const y = scaleY(t);
    // Hairline, solid, one step off the surface — recessive by construction.
    svg.appendChild(
      el('line', { x1: left, y1: y, x2: w - right, y2: y, stroke: CHART.grid, 'stroke-width': 1 })
    );
    const label = el('text', { x: left - 6, y: y + 3.5, 'text-anchor': 'end', class: 'chart-tick' });
    label.appendChild(textNode(fmt(t)));
    svg.appendChild(label);
  }
}

interface CrosshairOpts {
  xs: number[];
  rows: { name: string; color: string; values: Series }[];
  labels: string[];
  left: number;
  right: number;
  w: number;
  top: number;
  h: number;
  bottom: number;
}

// Crosshair + one tooltip listing every series at that X, so the pointer never
// has to land on a 2px line. Keyboard focus gets the same readout.
function attachCrosshair(figure: HTMLElement, svg: SVGElement, opts: CrosshairOpts) {
  const { xs, rows, labels, w, top, h, bottom } = opts;
  const tip = document.createElement('div');
  tip.className = 'chart-tip';
  tip.hidden = true;
  figure.appendChild(tip);

  const hair = el('line', {
    y1: top,
    y2: h - bottom,
    stroke: CHART.muted,
    'stroke-width': 1,
    'stroke-opacity': 0.5,
    visibility: 'hidden',
  });
  svg.appendChild(hair);

  const show = (index: number, clientX: number | null) => {
    hair.setAttribute('x1', String(xs[index]));
    hair.setAttribute('x2', String(xs[index]));
    hair.setAttribute('visibility', 'visible');
    tip.replaceChildren();
    const head = document.createElement('div');
    head.className = 'chart-tip-head';
    head.appendChild(textNode(labels[index]));
    tip.appendChild(head);
    for (const r of rows) {
      const line = document.createElement('div');
      line.className = 'chart-tip-row';
      // A short stroke of the series colour keys the row; the value leads and
      // the series name follows, because the reader already knows the series.
      const key = document.createElement('span');
      key.className = 'chart-tip-key';
      key.style.background = r.color;
      const val = document.createElement('b');
      val.appendChild(textNode(r.values[index] == null ? 'not checked' : fmt(r.values[index])));
      const name = document.createElement('span');
      name.className = 'chart-tip-name';
      name.appendChild(textNode(r.name));
      line.append(key, val, name);
      tip.appendChild(line);
    }
    tip.hidden = false;
    const box = figure.getBoundingClientRect();
    const px = clientX == null ? box.left + box.width / 2 : clientX;
    tip.style.left = Math.max(4, Math.min(px - box.left + 10, box.width - 150)) + 'px';
  };
  const hide = () => {
    tip.hidden = true;
    hair.setAttribute('visibility', 'hidden');
  };

  const nearest = (clientX: number) => {
    const box = svg.getBoundingClientRect();
    // viewBox units, so the maths holds however the SVG is scaled.
    const vx = ((clientX - box.left) / box.width) * w;
    let best = 0;
    for (let i = 1; i < xs.length; i++) {
      if (Math.abs(xs[i] - vx) < Math.abs(xs[best] - vx)) best = i;
    }
    return best;
  };

  svg.addEventListener('pointermove', (e) => show(nearest((e as PointerEvent).clientX), (e as PointerEvent).clientX));
  svg.addEventListener('pointerleave', hide);
  svg.setAttribute('tabindex', '0');
  let focusIndex = xs.length - 1;
  svg.addEventListener('focus', () => show(focusIndex, null));
  svg.addEventListener('blur', hide);
  svg.addEventListener('keydown', (e) => {
    const key = (e as KeyboardEvent).key;
    if (key !== 'ArrowLeft' && key !== 'ArrowRight') return;
    e.preventDefault();
    focusIndex = Math.max(0, Math.min(xs.length - 1, focusIndex + (key === 'ArrowRight' ? 1 : -1)));
    show(focusIndex, null);
  });
}

/* ---------------- Single-series line ---------------- */

// One metric, one axis, one hue. Several of these side by side is deliberately
// how two different measures are shown — never two y-scales on one plot, which
// invents a correlation the data does not contain.
export function lineChart(
  title: string,
  labels: string[],
  values: Series,
  { unit = '' }: { unit?: string } = {}
): HTMLElement {
  const { figure, svg } = plotFrame(title);
  const present = values.filter((v): v is number => v != null);
  if (present.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'chart-empty';
    empty.appendChild(textNode('Not measured in these runs.'));
    figure.appendChild(empty);
    return figure;
  }

  const { w, h, left, right, top, bottom } = PLOT;
  const ticks = niceTicks(Math.max(...present));
  const maxTick = ticks[ticks.length - 1];
  const scaleY = (v: number) => h - bottom - (v / maxTick) * (h - bottom - top);
  const xs = values.map((_, i) =>
    values.length === 1 ? (left + w - right) / 2 : left + (i * (w - left - right)) / (values.length - 1)
  );

  yAxis(svg, ticks, scaleY, PLOT);

  // Area wash at ~10% so the line stays the loudest thing in the plot.
  let d = '';
  let open = false;
  values.forEach((v, i) => {
    if (v == null) {
      open = false;
      return;
    }
    d += `${open ? 'L' : 'M'}${xs[i].toFixed(1)} ${scaleY(v).toFixed(1)}`;
    open = true;
  });
  const firstIndex = values.findIndex((v) => v != null);
  const lastIndex = values.reduce((acc: number, v, i) => (v != null ? i : acc), -1);
  if (firstIndex !== lastIndex) {
    svg.appendChild(
      el('path', {
        d: `${d}L${xs[lastIndex]} ${h - bottom}L${xs[firstIndex]} ${h - bottom}Z`,
        fill: CHART.series,
        'fill-opacity': 0.1,
        stroke: 'none',
      })
    );
  }
  svg.appendChild(
    el('path', {
      d,
      fill: 'none',
      stroke: CHART.series,
      'stroke-width': 2,
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
    })
  );

  values.forEach((v, i) => {
    if (v == null) return;
    svg.appendChild(
      el('circle', {
        cx: xs[i],
        cy: scaleY(v),
        r: 4,
        fill: CHART.series,
        stroke: CHART.surface,
        'stroke-width': 2,
      })
    );
  });

  // Label the endpoint only. A number on every point is noise, and the axis
  // plus the tooltip already carry the rest.
  const endLabel = el('text', {
    x: Math.min(xs[lastIndex] + 8, w - 2),
    y: scaleY(values[lastIndex] as number) - 8,
    'text-anchor': xs[lastIndex] > w - 60 ? 'end' : 'start',
    class: 'chart-endlabel',
  });
  endLabel.appendChild(textNode(fmt(values[lastIndex]) + unit));
  svg.appendChild(endLabel);

  xTicks(svg, labels, xs, h - bottom + 16);
  attachCrosshair(figure, svg, {
    xs,
    labels,
    rows: [{ name: title, color: CHART.series, values }],
    ...PLOT,
  });
  return figure;
}

// First, last and middle only — a tick under every version overlaps as soon as
// there are more than a handful of runs.
function xTicks(svg: SVGElement, labels: string[], xs: number[], y: number) {
  const picks = new Set([0, Math.floor((labels.length - 1) / 2), labels.length - 1]);
  for (const i of picks) {
    if (i < 0 || i >= labels.length) continue;
    const t = el('text', {
      x: xs[i],
      y,
      'text-anchor': i === 0 ? 'start' : i === labels.length - 1 ? 'end' : 'middle',
      class: 'chart-tick',
    });
    t.appendChild(textNode(labels[i]));
    svg.appendChild(t);
  }
}

/* ---------------- Diverging bars: new vs fixed ---------------- */

// Above/below a baseline is the job here, so position is the primary encoding
// and colour reinforces it. Two series, so a legend is mandatory.
export function divergingBars(
  title: string,
  labels: string[],
  added: Series,
  fixed: Series
): HTMLElement {
  const { figure, svg } = plotFrame(title, { h: 168 });
  const w = PLOT.w;
  const h = 168;
  const left = PLOT.left;
  const right = PLOT.right;
  const top = 14;
  const bottom = 30;
  const maxUp = Math.max(1, ...added.map((v) => v || 0));
  const maxDown = Math.max(1, ...fixed.map((v) => v || 0));
  const mid = top + ((h - top - bottom) * maxUp) / (maxUp + maxDown);
  const upScale = (v: number) => (v / maxUp) * (mid - top);
  const downScale = (v: number) => (v / maxDown) * (h - bottom - mid);

  // Baseline is the reference, so it is the one line drawn a little stronger.
  svg.appendChild(
    el('line', {
      x1: left,
      y1: mid,
      x2: w - right,
      y2: mid,
      stroke: CHART.muted,
      'stroke-width': 1,
      'stroke-opacity': 0.45,
    })
  );

  const band = (w - left - right) / Math.max(labels.length, 1);
  // Cap the bar and let the band's leftover be air; the 2px surface gap between
  // neighbours is what separates them.
  const barW = Math.max(3, Math.min(24, band - 6));
  const xs = labels.map((_, i) => left + band * i + band / 2);

  labels.forEach((label, i) => {
    const a = added[i] || 0;
    const f = fixed[i] || 0;
    if (a > 0) {
      const barH = Math.max(2, upScale(a));
      svg.appendChild(roundedTop(xs[i] - barW / 2, mid - barH, barW, barH, CHART.added, 'up'));
    }
    if (f > 0) {
      const barH = Math.max(2, downScale(f));
      svg.appendChild(roundedTop(xs[i] - barW / 2, mid, barW, barH, CHART.fixed, 'down'));
    }
    // The mark is the hit target on a bar chart, and it is deliberately wider
    // than the painted bar so it is easy to hit.
    const hit = el('rect', {
      x: xs[i] - band / 2,
      y: top,
      width: band,
      height: h - top - bottom,
      fill: 'transparent',
    });
    svg.appendChild(hit);
  });

  xTicks(svg, labels, xs, h - bottom + 18);

  const legend = document.createElement('div');
  legend.className = 'chart-legend';
  for (const [name, color] of [
    ['New', CHART.added],
    ['Fixed', CHART.fixed],
  ]) {
    const item = document.createElement('span');
    const swatch = document.createElement('i');
    swatch.style.background = color;
    item.append(swatch, textNode(name));
    legend.appendChild(item);
  }
  figure.appendChild(legend);

  attachCrosshair(figure, svg, {
    xs,
    labels,
    rows: [
      { name: 'New', color: CHART.added, values: added },
      { name: 'Fixed', color: CHART.fixed, values: fixed },
    ],
    left,
    right,
    w,
    top,
    h,
    bottom,
  });
  return figure;
}

// 4px rounded data-end, square where it meets the baseline.
function roundedTop(
  x: number,
  y: number,
  width: number,
  height: number,
  fill: string,
  direction: 'up' | 'down'
): SVGElement {
  const r = Math.min(4, width / 2, height);
  const d =
    direction === 'up'
      ? `M${x} ${y + height}L${x} ${y + r}Q${x} ${y} ${x + r} ${y}L${x + width - r} ${y}Q${x + width} ${y} ${x + width} ${y + r}L${x + width} ${y + height}Z`
      : `M${x} ${y}L${x} ${y + height - r}Q${x} ${y + height} ${x + r} ${y + height}L${x + width - r} ${y + height}Q${x + width} ${y + height} ${x + width} ${y + height - r}L${x + width} ${y}Z`;
  return el('path', { d, fill, stroke: CHART.surface, 'stroke-width': 2 });
}

/* ---------------- Table view ---------------- */

// Everything the charts show, reachable without hovering. Tooltips enhance;
// they never gate.
export function trendTable(
  labels: string[],
  columns: { name: string; values: Series }[]
): HTMLElement {
  const table = document.createElement('table');
  table.className = 'chart-table';
  const thead = document.createElement('thead');
  const hr = document.createElement('tr');
  for (const heading of ['Version', ...columns.map((c) => c.name)]) {
    const th = document.createElement('th');
    th.appendChild(textNode(heading));
    hr.appendChild(th);
  }
  thead.appendChild(hr);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  labels.forEach((label, i) => {
    const tr = document.createElement('tr');
    const th = document.createElement('th');
    th.appendChild(textNode(label));
    tr.appendChild(th);
    for (const c of columns) {
      const td = document.createElement('td');
      td.appendChild(textNode(c.values[i] == null ? '—' : fmt(c.values[i])));
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  return table;
}
