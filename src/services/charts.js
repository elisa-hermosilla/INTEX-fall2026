// Charts drawn as inline SVG on the server: no chart library and no script
// for visitors to download. Bar and line charts only (team decision).
// Every chart comes with a "View as table" toggle holding the same numbers,
// for people who cannot see or read the picture.
//
// Colors come from CSS classes (.chart-bar etc. in base.css), so the charts
// follow the tokens file like everything else.

const { escapeHtml, fmtNumber, fmtDate } = require('../view-helpers');

const WIDTH = 360;
const HEIGHT = 200;
const PAD = { top: 22, right: 8, bottom: 30, left: 8 };

function frame({ title, asOf, note, columns, rows, svg, summary }) {
  const asOfText = asOf ? `As of ${fmtDate(asOf)}.` : '';
  const table = `
    <details>
      <summary>View as table</summary>
      <table>
        <thead><tr>${columns.map((c) => `<th scope="col">${escapeHtml(c)}</th>`).join('')}</tr></thead>
        <tbody>${rows.map((r) => `<tr><th scope="row">${escapeHtml(r[0])}</th><td class="num">${escapeHtml(r[1])}</td></tr>`).join('')}</tbody>
      </table>
    </details>`;
  return `<figure class="chart">
    <figcaption>${escapeHtml(title)}</figcaption>
    ${svg ? `<svg viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="${escapeHtml(summary)}">${svg}</svg>` : '<p class="muted">No approved data yet.</p>'}
    <p class="chart-note">${escapeHtml([note, asOfText].filter(Boolean).join(' '))}</p>
    ${rows.length ? table : ''}
  </figure>`;
}

const plotWidth = WIDTH - PAD.left - PAD.right;
const plotHeight = HEIGHT - PAD.top - PAD.bottom;
const baseline = HEIGHT - PAD.bottom;

function xLabels(data, centers) {
  // With many points only the first and last labels fit.
  const everyLabel = data.length <= 6;
  return data
    .map((d, i) => {
      if (!everyLabel && i !== 0 && i !== data.length - 1) return '';
      // A centered label too close to an edge would be cut off, so the first
      // and last labels hug the edge instead.
      const nearLeft = !everyLabel ? i === 0 : centers[i] < 44;
      const nearRight = !everyLabel ? i !== 0 : centers[i] > WIDTH - 44;
      const anchor = nearLeft ? 'start' : nearRight ? 'end' : 'middle';
      const x = nearLeft ? PAD.left : nearRight ? WIDTH - PAD.right : centers[i];
      return `<text class="chart-label" x="${x.toFixed(1)}" y="${HEIGHT - 10}" text-anchor="${anchor}">${escapeHtml(d.label)}</text>`;
    })
    .join('');
}

/**
 * Bar chart with rounded bars.
 * data:    [{ label, value }]
 * variant: '' (teal), 'alt' (dark teal) or 'warm' (orange)
 * format:  optional function to format values (default: whole numbers)
 */
function barChart({ title, data, asOf = null, note = '', variant = '', valueLabel = 'Value', categoryLabel = 'Period', format = (v) => fmtNumber(v) }) {
  const points = (data || []).filter((d) => d.value !== null && d.value !== undefined).map((d) => ({ label: String(d.label), value: Number(d.value) }));
  const rows = points.map((d) => [d.label, format(d.value)]);
  if (points.length === 0) return frame({ title, asOf, note, columns: [categoryLabel, valueLabel], rows, svg: '', summary: title });

  const max = Math.max(...points.map((d) => d.value), 1);
  const step = plotWidth / points.length;
  const barWidth = Math.min(step * 0.62, 56);
  const centers = points.map((d, i) => PAD.left + step * i + step / 2);
  const cls = variant ? `chart-bar-${variant}` : 'chart-bar';

  const bars = points
    .map((d, i) => {
      const h = Math.max((d.value / max) * plotHeight, d.value > 0 ? 3 : 0);
      const x = centers[i] - barWidth / 2;
      const y = baseline - h;
      return `<rect class="${cls}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${h.toFixed(1)}" rx="5"/>
        <text class="chart-value" x="${centers[i].toFixed(1)}" y="${(y - 5).toFixed(1)}" text-anchor="middle">${escapeHtml(format(d.value))}</text>`;
    })
    .join('');
  const svg = `<line class="chart-axis" x1="${PAD.left}" y1="${baseline}" x2="${WIDTH - PAD.right}" y2="${baseline}"/>${bars}${xLabels(points, centers)}`;
  const summary = `${title}. ${points.map((d) => `${d.label}: ${format(d.value)}`).join(', ')}.`;
  return frame({ title, asOf, note, columns: [categoryLabel, valueLabel], rows, svg, summary });
}

/** Line chart for a trend over time (for example monthly revenue). Same options as barChart. */
function lineChart({ title, data, asOf = null, note = '', valueLabel = 'Value', categoryLabel = 'Period', format = (v) => fmtNumber(v) }) {
  const points = (data || []).filter((d) => d.value !== null && d.value !== undefined).map((d) => ({ label: String(d.label), value: Number(d.value) }));
  const rows = points.map((d) => [d.label, format(d.value)]);
  if (points.length === 0) return frame({ title, asOf, note, columns: [categoryLabel, valueLabel], rows, svg: '', summary: title });

  const max = Math.max(...points.map((d) => d.value), 1);
  const inner = plotWidth - 24;
  const xs = points.map((d, i) => PAD.left + 12 + (points.length === 1 ? inner / 2 : (inner * i) / (points.length - 1)));
  const ys = points.map((d) => baseline - (d.value / max) * plotHeight);
  const path = points.map((d, i) => `${i === 0 ? 'M' : 'L'}${xs[i].toFixed(1)} ${ys[i].toFixed(1)}`).join(' ');
  const dots = points.map((d, i) => `<circle class="chart-dot" cx="${xs[i].toFixed(1)}" cy="${ys[i].toFixed(1)}" r="4"/>`).join('');
  // Label the first and last points so the direction of the trend is readable.
  const ends = [0, points.length - 1]
    .filter((i, n, arr) => arr.indexOf(i) === n)
    .map((i) => `<text class="chart-value" x="${xs[i].toFixed(1)}" y="${(ys[i] - 9).toFixed(1)}" text-anchor="${i === 0 ? 'start' : 'end'}">${escapeHtml(format(points[i].value))}</text>`)
    .join('');
  const svg = `<line class="chart-axis" x1="${PAD.left}" y1="${baseline}" x2="${WIDTH - PAD.right}" y2="${baseline}"/><path class="chart-line" d="${path}"/>${dots}${ends}${xLabels(points, xs)}`;
  const summary = `${title}. ${points.map((d) => `${d.label}: ${format(d.value)}`).join(', ')}.`;
  return frame({ title, asOf, note, columns: [categoryLabel, valueLabel], rows, svg, summary });
}

/** "Q3 2026" from a quarter start date. */
function quarterLabel(date) {
  const d = new Date(date);
  return `Q${Math.floor(d.getMonth() / 3) + 1} ${d.getFullYear()}`;
}

/** "Nov 2026" from a month start date. */
function monthLabel(date) {
  return new Date(date).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
}

module.exports = { barChart, lineChart, quarterLabel, monthLabel };
