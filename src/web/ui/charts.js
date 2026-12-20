// src/web/ui/charts.js: Lightweight native interactive SVG analytics charts (zero external chart libs).
import { escapeHtml } from '../core/dom.js';
import { state } from '../core/state.js';

const THEME_PALETTES = {
  dark: {
    grid: 'rgba(148, 163, 184, 0.14)',
    axisText: '#94a3b8',
    tooltipBg: '#131b2b',
    tooltipBorder: '#2a3750',
    tooltipTitle: '#f1f5f9',
    tooltipLabel: '#94a3b8',
    crosshair: 'rgba(148, 163, 184, 0.38)',
    msgStroke: '#38bdf8',
    editStroke: '#f59e0b',
    delStroke: '#ef4444',
    newBar: '#a78bfa',
    storageStroke: '#10b981',
    vaultBar: '#0ea5e9',
  },
  light: {
    grid: 'rgba(15, 23, 42, 0.08)',
    axisText: '#475569',
    tooltipBg: '#ffffff',
    tooltipBorder: '#cbd5e1',
    tooltipTitle: '#0f172a',
    tooltipLabel: '#475569',
    crosshair: 'rgba(71, 85, 105, 0.35)',
    msgStroke: '#0284c7',
    editStroke: '#d97706',
    delStroke: '#dc2626',
    newBar: '#7c3aed',
    storageStroke: '#059669',
    vaultBar: '#0369a1',
  },
};

const SVG_NS = 'http://www.w3.org/2000/svg';
let activeRange = 'd7';
let chartState = { trends: null, lang: 'fa', theme: 'dark' };

function getSeriesForRange(trends, range) {
  if (!trends) return [];
  if (Array.isArray(trends[range])) return trends[range];
  const base = Array.isArray(trends.d30) ? trends.d30 : [];
  if (!base.length) return [];
  if (range === 'd7') return base.slice(-7);
  if (range === 'd14') return base.slice(-14);
  return base;
}

function niceMaxValue(rawMax, isInteger = true) {
  const safe = Math.max(0, Number(rawMax) || 0);
  if (safe === 0) return isInteger ? 4 : 1;
  const step = Math.pow(10, Math.floor(Math.log10(safe)));
  const scaled = safe / step;
  let niceScaled = 10;
  if (scaled <= 1) niceScaled = 1;
  else if (scaled <= 2) niceScaled = 2;
  else if (scaled <= 5) niceScaled = 5;
  const res = niceScaled * step;
  return isInteger ? Math.max(4, Math.ceil(res)) : res;
}

function buildSmoothPath(points, minY, maxY) {
  if (!points.length) return '';
  if (points.length === 1) return `M${points[0].x.toFixed(1)},${points[0].y.toFixed(1)}`;
  const clampY = (y) => Math.max(minY, Math.min(maxY, y));
  let d = `M${points[0].x.toFixed(1)},${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = clampY(p1.y + (p2.y - p0.y) / 6);
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = clampY(p2.y - (p3.y - p1.y) / 6);
    d += ` C${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`;
  }
  return d;
}

function buildAreaPath(points, minY, baseY) {
  if (!points.length) return '';
  const line = buildSmoothPath(points, minY, baseY);
  const last = points[points.length - 1];
  const first = points[0];
  return `${line} L${last.x.toFixed(1)},${baseY.toFixed(1)} L${first.x.toFixed(1)},${baseY.toFixed(1)} Z`;
}

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) el.setAttribute(k, String(v));
  }
  return el;
}

function renderInteractiveSvgChart({ wrapEl, data, palette, isFa, mode, gradId, lines, bars }) {
  wrapEl.innerHTML = '';
  wrapEl.style.position = 'relative';

  const W = 560;
  const H = 224;
  const pad = { top: 12, right: mode === 'storage' ? 38 : 14, bottom: 26, left: 38 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;
  const baseY = pad.top + plotH;

  const leftSeriesKeys = [...lines.filter(l => l.axis !== 'right').map(l => l.key), ...bars.filter(b => b.axis !== 'right').map(b => b.key)];
  const rightSeriesKeys = [...lines.filter(l => l.axis === 'right').map(l => l.key), ...bars.filter(b => b.axis === 'right').map(b => b.key)];

  let maxLeftRaw = 0;
  let maxRightRaw = 0;
  for (const row of data) {
    for (const k of leftSeriesKeys) maxLeftRaw = Math.max(maxLeftRaw, Number(row[k]) || 0);
    for (const k of rightSeriesKeys) maxRightRaw = Math.max(maxRightRaw, Number(row[k]) || 0);
  }
  const maxLeft = niceMaxValue(maxLeftRaw, mode === 'messages');
  const maxRight = niceMaxValue(maxRightRaw, true);

  const svg = svgEl('svg', {
    viewBox: `0 0 ${W} ${H}`,
    width: '100%',
    height: '230',
    preserveAspectRatio: 'none',
    style: 'display:block;width:100%;height:230px;overflow:visible;touch-action:pan-y;',
  });

  const primaryLine = lines[0];
  if (primaryLine) {
    const defs = svgEl('defs');
    const grad = svgEl('linearGradient', { id: gradId, x1: '0', y1: '0', x2: '0', y2: '1' });
    grad.appendChild(svgEl('stop', { offset: '5%', 'stop-color': primaryLine.color, 'stop-opacity': '0.32' }));
    grad.appendChild(svgEl('stop', { offset: '95%', 'stop-color': primaryLine.color, 'stop-opacity': '0.02' }));
    defs.appendChild(grad);
    svg.appendChild(defs);
  }

  const ticks = 4;
  for (let i = 0; i <= ticks; i++) {
    const frac = i / ticks;
    const y = baseY - frac * plotH;
    svg.appendChild(svgEl('line', {
      x1: pad.left,
      y1: y.toFixed(1),
      x2: pad.left + plotW,
      y2: y.toFixed(1),
      stroke: palette.grid,
      'stroke-dasharray': i === 0 ? undefined : '3 3',
    }));

    const leftVal = mode === 'storage'
      ? Number((maxLeft * frac).toFixed(maxLeft < 10 ? 1 : 0))
      : Math.round(maxLeft * frac);
    const tL = svgEl('text', { x: pad.left - 6, y: (y + 3.5).toFixed(1), fill: palette.axisText, 'font-size': '10.5', 'text-anchor': 'end' });
    tL.textContent = leftVal.toLocaleString('en-US');
    svg.appendChild(tL);

    if (mode === 'storage') {
      const rightVal = Math.round(maxRight * frac);
      const tR = svgEl('text', { x: pad.left + plotW + 6, y: (y + 3.5).toFixed(1), fill: palette.axisText, 'font-size': '10.5', 'text-anchor': 'start' });
      tR.textContent = rightVal.toLocaleString('en-US');
      svg.appendChild(tR);
    }
  }

  const count = data.length;
  const xFor = (idx) => (count <= 1 ? pad.left + plotW / 2 : pad.left + (idx / (count - 1)) * plotW);
  const yLeft = (val) => baseY - (Math.max(0, Number(val) || 0) / maxLeft) * plotH;
  const yRight = (val) => baseY - (Math.max(0, Number(val) || 0) / maxRight) * plotH;

  const stepX = Math.max(1, Math.ceil(count / 7));
  data.forEach((row, idx) => {
    if (idx % stepX !== 0 && idx !== count - 1) return;
    if (count > 8 && idx === count - 2) return;
    const tX = svgEl('text', { x: xFor(idx).toFixed(1), y: H - 6, fill: palette.axisText, 'font-size': '10.5', 'text-anchor': 'middle' });
    tX.textContent = row.label || '';
    svg.appendChild(tX);
  });

  for (const bar of bars) {
    const barW = Math.min(bar.barWidth || 12, Math.max(4, (plotW / Math.max(1, count)) * 0.45));
    const yFn = bar.axis === 'right' ? yRight : yLeft;
    data.forEach((row, idx) => {
      const val = Math.max(0, Number(row[bar.key]) || 0);
      if (val <= 0) return;
      const yTop = yFn(val);
      const h = Math.max(1.5, baseY - yTop);
      svg.appendChild(svgEl('rect', {
        x: (xFor(idx) - barW / 2).toFixed(1),
        y: yTop.toFixed(1),
        width: barW.toFixed(1),
        height: h.toFixed(1),
        rx: '3',
        fill: bar.color,
        opacity: String(bar.opacity ?? 0.8),
      }));
    });
  }

  const linePointsByKey = new Map();
  for (let li = lines.length - 1; li >= 0; li--) {
    const lineSpec = lines[li];
    const yFn = lineSpec.axis === 'right' ? yRight : yLeft;
    const pts = data.map((row, idx) => ({ x: xFor(idx), y: yFn(row[lineSpec.key]), val: Number(row[lineSpec.key]) || 0 }));
    linePointsByKey.set(lineSpec.key, pts);
    if (li === 0) {
      svg.appendChild(svgEl('path', { d: buildAreaPath(pts, pad.top, baseY), fill: `url(#${gradId})` }));
    }
    svg.appendChild(svgEl('path', {
      d: buildSmoothPath(pts, pad.top, baseY),
      fill: 'none',
      stroke: lineSpec.color,
      'stroke-width': String(lineSpec.width || 2),
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }));
  }

  const crosshair = svgEl('line', {
    x1: '0', y1: pad.top, x2: '0', y2: baseY,
    stroke: palette.crosshair, 'stroke-dasharray': '3 3',
    style: 'display:none;pointer-events:none;',
  });
  svg.appendChild(crosshair);

  const hoverDots = lines.map((lineSpec) => {
    const dot = svgEl('circle', {
      cx: '0', cy: '0', r: '4', fill: lineSpec.color, stroke: palette.tooltipBg, 'stroke-width': '1.8',
      style: 'display:none;pointer-events:none;',
    });
    svg.appendChild(dot);
    return { key: lineSpec.key, dot };
  });

  const tooltip = document.createElement('div');
  tooltip.style.cssText =
    `display:none;position:absolute;top:10px;z-index:20;pointer-events:none;` +
    `background:${palette.tooltipBg};border:1px solid ${palette.tooltipBorder};` +
    `border-radius:8px;padding:9px 11px;font-size:12px;color:${palette.tooltipTitle};` +
    `direction:${isFa ? 'rtl' : 'ltr'};min-width:155px;box-shadow:0 8px 24px rgba(0,0,0,0.22);`;

  const allSeries = [...lines, ...bars];
  const showAtIndex = (idx) => {
    if (idx < 0 || idx >= count) return;
    const row = data[idx];
    const cx = xFor(idx);
    crosshair.setAttribute('x1', cx.toFixed(1));
    crosshair.setAttribute('x2', cx.toFixed(1));
    crosshair.style.display = '';
    hoverDots.forEach(({ key, dot }) => {
      const pt = linePointsByKey.get(key)?.[idx];
      if (!pt) return;
      dot.setAttribute('cx', pt.x.toFixed(1));
      dot.setAttribute('cy', pt.y.toFixed(1));
      dot.style.display = '';
    });
    tooltip.innerHTML =
      `<div style="font-weight:700;margin-bottom:5px;color:${palette.tooltipTitle};">${escapeHtml(row.label)}</div>` +
      allSeries.map((s) => {
        const raw = Number(row[s.key]) || 0;
        const unit = mode === 'storage' && s.key === 'storageMB'
          ? ' MB'
          : (mode === 'storage' && s.key === 'vaultedFiles' ? (isFa ? ' فایل' : ' files') : '');
        return `<div style="display:flex;align-items:center;justify-content:space-between;gap:14px;margin-top:3px;">
          <span style="color:${palette.tooltipLabel};display:inline-flex;align-items:center;gap:6px;">
            <span style="width:8px;height:8px;border-radius:2px;background:${s.color};display:inline-block;"></span>
            ${escapeHtml(s.name)}
          </span>
          <strong class="mono" dir="ltr" style="color:${palette.tooltipTitle};">${raw.toLocaleString('en-US')}${unit}</strong>
        </div>`;
      }).join('');
    const pct = cx / W;
    tooltip.style.display = 'block';
    tooltip.style.left = pct > 0.55 ? '8px' : 'auto';
    tooltip.style.right = pct > 0.55 ? 'auto' : '8px';
  };

  const hideTooltip = () => {
    crosshair.style.display = 'none';
    hoverDots.forEach(({ dot }) => { dot.style.display = 'none'; });
    tooltip.style.display = 'none';
  };

  const handlePointer = (clientX) => {
    const rect = svg.getBoundingClientRect();
    if (!rect.width || count === 0) return;
    const svgX = ((clientX - rect.left) / rect.width) * W;
    const clamped = Math.max(pad.left, Math.min(pad.left + plotW, svgX));
    const idx = count === 1 ? 0 : Math.round(((clamped - pad.left) / plotW) * (count - 1));
    showAtIndex(idx);
  };

  svg.addEventListener('mousemove', (e) => handlePointer(e.clientX));
  svg.addEventListener('touchstart', (e) => { if (e.touches?.[0]) handlePointer(e.touches[0].clientX); }, { passive: true });
  svg.addEventListener('touchmove', (e) => { if (e.touches?.[0]) handlePointer(e.touches[0].clientX); }, { passive: true });
  svg.addEventListener('mouseleave', hideTooltip);

  wrapEl.appendChild(svg);
  wrapEl.appendChild(tooltip);
}

export function renderOpsCharts() {
  const host = document.getElementById('ops-charts-mount');
  if (!host) return;

  const lang = chartState.lang || state.currentLanguage || 'fa';
  const theme = chartState.theme || state.currentTheme || 'dark';
  const isFa = lang === 'fa';
  const palette = THEME_PALETTES[theme === 'light' ? 'light' : 'dark'];

  const rawSeries = getSeriesForRange(chartState.trends, activeRange);
  const data = rawSeries.map((pt) => ({ ...pt, label: isFa ? pt.labelFa : pt.labelEn }));

  const totalRangeMsgs = data.reduce((sum, p) => sum + (Number(p.messages) || 0), 0);
  const totalRangeDels = data.reduce((sum, p) => sum + (Number(p.deleted) || 0), 0);
  const latestStorage = data.length ? data[data.length - 1].storageMB : 0;

  const ranges = [
    { key: 'd7', fa: '۷ روزه', en: '7D' },
    { key: 'd14', fa: '۱۴ روزه', en: '14D' },
    { key: 'd30', fa: '۳۰ روزه', en: '30D' },
  ];

  host.innerHTML = `
    <div class="surface-panel" data-testid="recharts-analytics-panel">
      <div class="panel-header">
        <div>
          <h2 class="panel-title">${isFa ? 'تحلیل روند پیام‌ها و فضای آرشیو' : 'Message Activity & Archive Storage Trends'}</h2>
          <p class="panel-sub">
            ${isFa
              ? `مجموع بازه: ${totalRangeMsgs.toLocaleString('en-US')} پیام · ${totalRangeDels} حذف · فضای فعلی ${latestStorage} MB`
              : `Period total: ${totalRangeMsgs.toLocaleString('en-US')} messages · ${totalRangeDels} deleted · ${latestStorage} MB archived`}
          </p>
        </div>
        <div class="segmented-bar chart-range-bar" role="group" aria-label="${isFa ? 'بازه زمانی نمودار' : 'Chart timeframe'}">
          ${ranges.map((opt) => `<button type="button" class="seg-btn ${activeRange === opt.key ? 'active' : ''}" data-chart-range="${opt.key}">${isFa ? opt.fa : opt.en}</button>`).join('')}
        </div>
      </div>
      ${data.length === 0
        ? `<div class="empty-inline">${isFa ? 'در حال بارگذاری داده‌های نمودار...' : 'Loading trend analytics...'}</div>`
        : `<div class="charts-grid">
            <div class="chart-cell">
              <div class="chart-cell-head">
                <span class="chart-cell-title">${isFa ? 'حجم روزانه پیام‌ها، ویرایش‌ها و حذف‌ها' : 'Daily Messages, Edits & Deletions'}</span>
                <span class="chart-legend-inline">
                  <span class="legend-item"><span class="legend-swatch" style="background:${palette.msgStroke}"></span>${isFa ? 'پیام' : 'Messages'}</span>
                  <span class="legend-item"><span class="legend-swatch" style="background:${palette.editStroke}"></span>${isFa ? 'ویرایش' : 'Edits'}</span>
                  <span class="legend-item"><span class="legend-swatch" style="background:${palette.delStroke}"></span>${isFa ? 'حذف' : 'Deleted'}</span>
                  <span class="legend-item"><span class="legend-swatch" style="background:${palette.newBar}"></span>${isFa ? 'مخاطب جدید' : 'New Customers'}</span>
                </span>
              </div>
              <div class="chart-canvas-wrap" id="ops-chart-wrap-msgs" dir="ltr"></div>
            </div>
            <div class="chart-cell">
              <div class="chart-cell-head">
                <span class="chart-cell-title">${isFa ? 'رشد فضای آرشیو (MB) و فایل‌های گاوصندوق' : 'Archive Storage Growth (MB) & Vaulted Files'}</span>
                <span class="chart-legend-inline">
                  <span class="legend-item"><span class="legend-swatch" style="background:${palette.storageStroke}"></span>${isFa ? 'فضای آرشیو (MB)' : 'Storage (MB)'}</span>
                  <span class="legend-item"><span class="legend-swatch" style="background:${palette.vaultBar}"></span>${isFa ? 'فایل گاوصندوق' : 'Vaulted'}</span>
                </span>
              </div>
              <div class="chart-canvas-wrap" id="ops-chart-wrap-storage" dir="ltr"></div>
            </div>
          </div>`}
    </div>
  `;

  host.querySelectorAll('[data-chart-range]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeRange = btn.getAttribute('data-chart-range') || 'd7';
      renderOpsCharts();
    });
  });

  if (data.length > 0) {
    const msgWrap = document.getElementById('ops-chart-wrap-msgs');
    if (msgWrap) {
      renderInteractiveSvgChart({
        wrapEl: msgWrap, data, palette, isFa, mode: 'messages', gradId: 'opsMsgGrad',
        lines: [
          { key: 'messages', name: isFa ? 'پیام‌های بایگانی' : 'Archived Messages', color: palette.msgStroke, width: 2.2 },
          { key: 'edits', name: isFa ? 'ویرایش‌ها' : 'Edits', color: palette.editStroke, width: 1.8 },
          { key: 'deleted', name: isFa ? 'حذف‌شده‌ها' : 'Deleted', color: palette.delStroke, width: 1.8 },
        ],
        bars: [{ key: 'newCustomers', name: isFa ? 'مخاطب جدید' : 'New Customers', color: palette.newBar, barWidth: 10, opacity: 0.85 }],
      });
    }
    const storageWrap = document.getElementById('ops-chart-wrap-storage');
    if (storageWrap) {
      renderInteractiveSvgChart({
        wrapEl: storageWrap, data, palette, isFa, mode: 'storage', gradId: 'opsStorageGrad',
        lines: [{ key: 'storageMB', name: isFa ? 'فضای آرشیو' : 'Archive Storage', color: palette.storageStroke, width: 2.2, axis: 'left' }],
        bars: [{ key: 'vaultedFiles', name: isFa ? 'فایل‌های گاوصندوق' : 'Vaulted Files', color: palette.vaultBar, barWidth: 14, opacity: 0.75, axis: 'right' }],
      });
    }
  }
}

export function updateOpsCharts(detail) {
  chartState = { ...chartState, ...detail };
  renderOpsCharts();
}
