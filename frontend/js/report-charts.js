const SVG_NS = 'http://www.w3.org/2000/svg';
const fmtNumber = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });
const fmtPercent = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });

let patternSeq = 0;
function nextId(prefix) {
    patternSeq += 1;
    return `${prefix}-${patternSeq}`;
}

function svgEl(tag, attrs = {}, text = null) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) {
        if (value !== undefined && value !== null) node.setAttribute(key, String(value));
    }
    if (text !== null) node.textContent = text;
    return node;
}

function addPattern(defs, id, kind, color) {
    const pattern = svgEl('pattern', {
        id,
        width: 8,
        height: 8,
        patternUnits: 'userSpaceOnUse'
    });
    pattern.appendChild(svgEl('rect', { width: 8, height: 8, fill: color }));
    if (kind === 'diag') {
        pattern.appendChild(svgEl('path', {
            d: 'M-2,2 l4,-4 M0,8 l8,-8 M6,10 l4,-4',
            stroke: 'var(--chart-pattern-ink)',
            'stroke-width': 1.5
        }));
    } else if (kind === 'dots') {
        pattern.appendChild(svgEl('circle', {
            cx: 4, cy: 4, r: 1.5,
            fill: 'var(--chart-pattern-ink)'
        }));
    } else if (kind === 'vert') {
        pattern.appendChild(svgEl('line', {
            x1: 4, y1: 0, x2: 4, y2: 8,
            stroke: 'var(--chart-pattern-ink)',
            'stroke-width': 1.6
        }));
    } else if (kind === 'cross') {
        pattern.appendChild(svgEl('path', {
            d: 'M0,4 H8 M4,0 V8',
            stroke: 'var(--chart-pattern-ink)',
            'stroke-width': 1.2
        }));
    } else if (kind === 'horiz') {
        pattern.appendChild(svgEl('line', {
            x1: 0, y1: 4, x2: 8, y2: 4,
            stroke: 'var(--chart-pattern-ink)',
            'stroke-width': 1.6
        }));
    }
    defs.appendChild(pattern);
}

function renderEmpty(container, message) {
    const p = document.createElement('p');
    p.className = 'chart-empty';
    p.textContent = message;
    container.replaceChildren(p);
}

export function renderProgressBar(percent, label) {
    const clamped = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
    const svg = svgEl('svg', {
        class: 'chart-progress-svg',
        viewBox: '0 0 200 12',
        role: 'img',
        'aria-label': label
    });
    const defs = svgEl('defs');
    const patId = nextId('prog-pat');
    addPattern(defs, patId, 'diag', 'var(--chart-primary)');
    svg.appendChild(defs);
    svg.appendChild(svgEl('rect', {
        x: 0.5, y: 1, width: 199, height: 10, rx: 5,
        fill: 'var(--chart-track)',
        stroke: 'var(--chart-grid)',
        'stroke-width': 1
    }));
    if (clamped > 0) {
        const w = (clamped / 100) * 199;
        svg.appendChild(svgEl('rect', {
            x: 0.5, y: 1, width: Math.min(199, w), height: 10, rx: 5,
            fill: `url(#${patId})`
        }));
    }
    return svg;
}

export function renderTimeSeriesChart(container, series) {
    const interval = Math.max(1, Math.ceil(series.pontos.length / 45));
    const pontos = [];
    for (let index = 0; index < series.pontos.length; index += interval) {
        const group = series.pontos.slice(index, index + interval);
        pontos.push({
            label: group[0].label,
            pedidos_solicitados: group.reduce((total, point) => total + point.pedidos_solicitados, 0),
            retiradas: group.reduce((total, point) => total + point.retiradas, 0),
            devolucoes: group.reduce((total, point) => total + point.devolucoes, 0)
        });
    }
    if (!pontos.length) {
        renderEmpty(container, 'Sem registros temporais no período selecionado.');
        return;
    }

    const totalPedidos = pontos.reduce((sum, p) => sum + Number(p.pedidos_solicitados || 0), 0);
    const totalRetiradas = pontos.reduce((sum, p) => sum + Number(p.retiradas || 0), 0);
    const totalDevolucoes = pontos.reduce((sum, p) => sum + Number(p.devolucoes || 0), 0);

    if (totalPedidos === 0 && totalRetiradas === 0 && totalDevolucoes === 0) {
        renderEmpty(container, 'Nenhuma movimentação registrada no período selecionado.');
        return;
    }

    const width = 760;
    const height = 250;
    const pad = { top: 22, right: 18, bottom: 38, left: 42 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    const maxVal = Math.max(
        1,
        ...pontos.map(p => Math.max(Number(p.pedidos_solicitados || 0), Number(p.retiradas || 0), Number(p.devolucoes || 0)))
    );
    const niceMax = maxVal <= 4 ? 4 : Math.ceil(maxVal / 4) * 4;
    const ticks = 4;

    const granularidadeLabel = interval > 1 ? 'por grupos de semanas' : series.granularidade === 'semana' ? 'semanal' : 'diária';
    const ariaLabel = `Evolução ${granularidadeLabel} no período: ${fmtNumber.format(totalPedidos)} pedidos solicitados, ${fmtNumber.format(totalRetiradas)} retiradas e ${fmtNumber.format(totalDevolucoes)} devoluções.`;

    const svg = svgEl('svg', {
        class: 'chart-svg chart-timeseries-svg',
        viewBox: `0 0 ${width} ${height}`,
        role: 'img',
        'aria-label': ariaLabel
    });

    const defs = svgEl('defs');
    const barPatId = nextId('ts-bar');
    addPattern(defs, barPatId, 'diag', 'var(--chart-bar)');
    svg.appendChild(defs);

    // Horizontal gridlines & Y ticks
    for (let i = 0; i <= ticks; i += 1) {
        const val = (niceMax / ticks) * i;
        const y = pad.top + plotH - (val / niceMax) * plotH;
        svg.appendChild(svgEl('line', {
            x1: pad.left, y1: y, x2: width - pad.right, y2: y,
            stroke: 'var(--chart-grid)',
            'stroke-width': i === 0 ? 1.5 : 1,
            'stroke-dasharray': i === 0 ? null : '3 3'
        }));
        svg.appendChild(svgEl('text', {
            x: pad.left - 8, y: y + 4,
            'text-anchor': 'end',
            fill: 'var(--chart-muted)',
            'font-size': 11
        }, fmtNumber.format(Math.round(val))));
    }

    const step = plotW / pontos.length;
    const barW = Math.max(4, Math.min(28, step * 0.56));
    const maxLabels = 10;
    const labelStride = Math.max(1, Math.ceil(pontos.length / maxLabels));

    const retiradasPts = [];
    const devolucoesPts = [];

    pontos.forEach((pt, index) => {
        const cx = pad.left + step * index + step / 2;
        const ped = Number(pt.pedidos_solicitados || 0);
        const ret = Number(pt.retiradas || 0);
        const dev = Number(pt.devolucoes || 0);

        const barH = (ped / niceMax) * plotH;
        const barY = pad.top + plotH - barH;
        if (ped > 0) {
            const rect = svgEl('rect', {
                x: cx - barW / 2,
                y: barY,
                width: barW,
                height: Math.max(2, barH),
                rx: 2,
                fill: `url(#${barPatId})`,
                stroke: 'var(--chart-bar-stroke)',
                'stroke-width': 1
            });
            rect.appendChild(svgEl('title', {}, `${pt.label}: ${fmtNumber.format(ped)} pedido(s) solicitado(s)`));
            svg.appendChild(rect);

            if (pontos.length <= 16) {
                svg.appendChild(svgEl('text', {
                    x: cx, y: Math.max(12, barY - 4),
                    'text-anchor': 'middle',
                    fill: 'var(--chart-text)',
                    'font-size': 10,
                    'font-weight': 600
                }, fmtNumber.format(ped)));
            }
        }

        const retY = pad.top + plotH - (ret / niceMax) * plotH;
        const devY = pad.top + plotH - (dev / niceMax) * plotH;
        retiradasPts.push({ x: cx, y: retY, val: ret, label: pt.label });
        devolucoesPts.push({ x: cx, y: devY, val: dev, label: pt.label });

        const lastIndex = pontos.length - 1;
        const minGap = labelStride === 1 ? 0 : Math.floor(labelStride / 2);
        if (index === lastIndex || (index % labelStride === 0 && lastIndex - index > minGap)) {
            svg.appendChild(svgEl('text', {
                x: cx, y: height - 12,
                'text-anchor': 'middle',
                fill: 'var(--chart-muted)',
                'font-size': 11
            }, pt.label));
        }
    });

    if (retiradasPts.length > 1) {
        svg.appendChild(svgEl('path', {
            d: retiradasPts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '),
            fill: 'none',
            stroke: 'var(--chart-line-primary)',
            'stroke-width': 2.5,
            'stroke-linejoin': 'round',
            'stroke-linecap': 'round'
        }));
    }
    if (devolucoesPts.length > 1) {
        svg.appendChild(svgEl('path', {
            d: devolucoesPts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '),
            fill: 'none',
            stroke: 'var(--chart-line-secondary)',
            'stroke-width': 2.2,
            'stroke-dasharray': '6 4',
            'stroke-linejoin': 'round',
            'stroke-linecap': 'round'
        }));
    }

    for (const pt of retiradasPts) {
        if (pt.val === 0 && pontos.length > 15) continue;
        const dot = svgEl('circle', {
            cx: pt.x, cy: pt.y, r: 3.5,
            fill: 'var(--chart-line-primary)',
            stroke: 'var(--chart-surface)',
            'stroke-width': 1.5
        });
        dot.appendChild(svgEl('title', {}, `${pt.label}: ${fmtNumber.format(pt.val)} retirada(s)`));
        svg.appendChild(dot);
    }

    for (const pt of devolucoesPts) {
        if (pt.val === 0 && pontos.length > 15) continue;
        const sq = svgEl('rect', {
            x: pt.x - 3.2, y: pt.y - 3.2, width: 6.4, height: 6.4,
            fill: 'var(--chart-line-secondary)',
            stroke: 'var(--chart-surface)',
            'stroke-width': 1.3
        });
        sq.appendChild(svgEl('title', {}, `${pt.label}: ${fmtNumber.format(pt.val)} devolução(ões)`));
        svg.appendChild(sq);
    }

    const legend = document.createElement('ul');
    legend.className = 'chart-legend';
    const entries = [
        { cls: 'swatch-bar', label: `Pedidos solicitados (${fmtNumber.format(totalPedidos)})` },
        { cls: 'swatch-line-solid', label: `Retiradas (${fmtNumber.format(totalRetiradas)})` },
        { cls: 'swatch-line-dashed', label: `Devoluções (${fmtNumber.format(totalDevolucoes)})` }
    ];
    for (const item of entries) {
        const li = document.createElement('li');
        const swatch = document.createElement('span');
        swatch.className = `chart-swatch ${item.cls}`;
        swatch.setAttribute('aria-hidden', 'true');
        li.append(swatch, document.createTextNode(item.label));
        legend.appendChild(li);
    }

    const scrollRegion = document.createElement('div');
    scrollRegion.className = 'chart-time-scroll';
    scrollRegion.tabIndex = 0;
    scrollRegion.setAttribute('role', 'region');
    scrollRegion.setAttribute('aria-label', 'Gráfico de evolução no período');
    scrollRegion.appendChild(svg);
    const hint = document.createElement('p');
    hint.className = 'report-note chart-scroll-hint';
    hint.textContent = 'Em telas estreitas, deslize o gráfico para percorrer as datas.';
    container.replaceChildren(legend, scrollRegion, hint);
}

export function renderHorizontalBarChart(container, items, options = {}) {
    const rows = (items ?? []).slice(0, options.maxItems ?? 8);
    if (!rows.length) {
        renderEmpty(container, options.emptyMessage || 'Sem registros no recorte selecionado.');
        return;
    }

    const comparing = Boolean(options.comparisonLabel);
    const maxValue = Math.max(1, ...rows.map(row => Math.max(row.value, row.comparison ?? 0)));
    const list = document.createElement('ol');
    list.className = comparing ? 'chart-bar-list chart-paired-bars' : 'chart-bar-list';
    list.setAttribute('aria-label', options.title || 'Ranking');

    for (const row of rows) {
        const item = document.createElement('li');
        item.className = 'chart-bar-row';
        const label = document.createElement('span');
        label.className = 'chart-bar-label';
        label.textContent = row.label;
        item.appendChild(label);

        const values = comparing
            ? [[options.unitLabel, row.value, true], [options.comparisonLabel, row.comparison, false]]
            : [[options.unitLabel, row.value, options.tone === 'secondary']];
        for (const [text, value, amber] of values) {
            const series = document.createElement('div');
            series.className = 'chart-bar-series';
            const caption = document.createElement('span');
            caption.className = comparing ? 'chart-bar-caption' : 'chip-sr-only';
            caption.textContent = text;
            const amount = document.createElement('strong');
            amount.textContent = fmtNumber.format(value);
            const bar = svgEl('svg', {
                viewBox: '0 0 100 8',
                preserveAspectRatio: 'none',
                'aria-hidden': 'true',
                class: 'chart-bar-track'
            });
            bar.append(svgEl('rect', { x: 0, y: 0, width: 100, height: 8, fill: 'var(--chart-track)' }));
            if (value > 0) {
                bar.append(svgEl('rect', {
                    x: 0, y: 0, width: value * 100 / maxValue, height: 8,
                    fill: amber ? 'var(--chart-secondary)' : 'var(--chart-primary)'
                }));
            }
            series.append(caption, bar, amount);
            item.appendChild(series);
        }
        list.appendChild(item);
    }
    container.replaceChildren(list);
}

const STATUS_STYLE = {
    'Pendente': { color: 'var(--chart-st-pendente)', pattern: 'diag' },
    'Aprovado': { color: 'var(--chart-st-aprovado)', pattern: 'dots' },
    'Em separação': { color: 'var(--chart-st-separacao)', pattern: 'vert' },
    'Pronto para retirada': { color: 'var(--chart-st-pronto)', pattern: 'horiz' },
    'Retirado': { color: 'var(--chart-st-retirado)', pattern: 'solid' },
    'Devolvido': { color: 'var(--chart-st-devolvido)', pattern: 'cross' },
    'Negado': { color: 'var(--chart-st-negado)', pattern: 'diag' },
    'Cancelado': { color: 'var(--chart-st-cancelado)', pattern: 'dots' },
    'Expirado': { color: 'var(--chart-st-expirado)', pattern: 'vert' }
};

export function renderStatusBarChart(container, statuses, options = {}) {
    const activeStatus = options.activeStatus || '';
    const onSelectStatus = options.onSelectStatus;
    const rows = (statuses ?? []).map(s => ({ status: s.status, total: Number(s.total || 0) }));
    const nonZero = rows.filter(r => r.total > 0);
    const total = nonZero.reduce((sum, r) => sum + r.total, 0);

    if (total === 0) {
        renderEmpty(container, options.emptyMessage || 'Nenhum pedido no período para distribuir por situação.');
        return;
    }

    const width = 560;
    const height = 40;
    const summaryParts = nonZero.map(r => `${r.status}: ${fmtNumber.format(r.total)} (${fmtPercent.format((r.total * 100) / total)}%)`);

    const svg = svgEl('svg', {
        class: 'chart-svg chart-status-svg',
        viewBox: `0 0 ${width} ${height}`,
        role: 'img',
        'aria-label': `Distribuição percentual de ${fmtNumber.format(total)} pedidos por situação: ${summaryParts.join(', ')}.`
    });

    const defs = svgEl('defs');
    svg.appendChild(defs);

    let cursor = 0;
    nonZero.forEach((row, index) => {
        const style = STATUS_STYLE[row.status] || { color: 'var(--chart-muted)', pattern: 'solid' };
        const pct = (row.total * 100) / total;
        const segW = index === nonZero.length - 1 ? width - cursor : (row.total / total) * width;
        const patId = nextId('st-pat');
        let fill = style.color;
        if (style.pattern !== 'solid') {
            addPattern(defs, patId, style.pattern, style.color);
            fill = `url(#${patId})`;
        }

        const isSelected = activeStatus === row.status;
        const g = svgEl('g', {
            class: `chart-status-seg${isSelected ? ' is-selected' : ''}`,
            'data-status': row.status
        });
        g.appendChild(svgEl('title', {}, `${row.status}: ${fmtNumber.format(row.total)} (${fmtPercent.format(pct)}%)`));
        g.appendChild(svgEl('rect', {
            x: cursor,
            y: 4,
            width: Math.max(2, segW),
            height: 32,
            fill,
            stroke: 'var(--chart-surface)',
            'stroke-width': 1.5
        }));

        if (segW >= 54) {
            g.appendChild(svgEl('text', {
                x: cursor + segW / 2,
                y: 24,
                'text-anchor': 'middle',
                fill: 'var(--chart-seg-ink)',
                'font-size': 11,
                'font-weight': 700
            }, `${Math.round(pct)}%`));
        }

        if (typeof onSelectStatus === 'function') {
            g.style.cursor = 'pointer';
            g.addEventListener('click', () => onSelectStatus(row.status));
        }
        svg.appendChild(g);
        cursor += segW;
    });

    const chips = document.createElement('div');
    chips.className = 'chart-status-chips';
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', 'Filtrar relatório por situação do pedido');

    for (const row of nonZero) {
        const style = STATUS_STYLE[row.status] || { color: 'var(--chart-muted)', pattern: 'solid' };
        const pct = (row.total * 100) / total;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'status-filter-chip';
        btn.dataset.status = row.status;
        btn.setAttribute('aria-pressed', String(activeStatus === row.status));

        const dot = document.createElement('span');
        dot.className = 'status-chip-swatch';
        dot.style.backgroundColor = style.color;
        dot.setAttribute('aria-hidden', 'true');

        const label = document.createElement('span');
        label.className = 'status-chip-label';
        label.textContent = row.status;

        const count = document.createElement('strong');
        count.className = 'status-chip-value';
        count.textContent = `${fmtNumber.format(row.total)} (${fmtPercent.format(pct)}%)`;

        btn.append(dot, label, count);
        if (typeof onSelectStatus === 'function') {
            btn.addEventListener('click', () => onSelectStatus(row.status));
        }
        chips.appendChild(btn);
    }

    container.replaceChildren(svg, chips);
}
