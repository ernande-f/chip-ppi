import { readFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import PDFDocument from 'pdfkit';

const ASSETS_DIR = new URL('../assets/pdf/', import.meta.url);

// Cached in memory once at module load
const ASSETS = {
    logoChip: readFileSync(new URL('logo.png', ASSETS_DIR)),
    logoIffar: readFileSync(new URL('logo_iffar.png', ASSETS_DIR)),
    fontRegular: readFileSync(new URL('Inter-Regular.ttf', ASSETS_DIR)),
    fontMedium: readFileSync(new URL('Inter-Medium.ttf', ASSETS_DIR)),
    fontBold: readFileSync(new URL('Inter-Bold.ttf', ASSETS_DIR))
};

const COLOR = {
    brown: '#54320F',
    brownLight: '#7A4F22',
    amber: '#F2A933',
    amberText: '#302000',
    surface: '#FAF7F0',
    zebra: '#FAF6F0',
    white: '#FFFFFF',
    border: '#E5DFD3',
    text: '#23180E',
    muted: '#6B5B4B'
};

const STATUS_PALETTE = [
    '#54320F', // brown
    '#D98A1A', // deep amber
    '#2E6F40', // forest green
    '#2B5B84', // steel blue
    '#8B3A2B', // terracotta
    '#6B5B4B', // warm gray
    '#4A5568', // slate
    '#7B4B94', // plum
    '#23696A'
];

const PAGE = {
    width: 595.28,
    height: 841.89,
    marginX: 40,
    topFirst: 36,
    topRunning: 54,
    bottomLimit: 786
};
const CONTENT_W = PAGE.width - PAGE.marginX * 2;

const CAPS = {
    fullItems: 50,
    mostBorrowed: 25,
    leastBorrowed: 25,
    unborrowed: 40,
    requestedItems: 30,
    unrequested: 40,
    users: 25,
    orders: 100
};

const INT_FMT = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const DEC_FMT = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 2 });
const PCT_FMT = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const BRASILIA_DT_FMT = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
});

// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

function cleanText(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(CONTROL_RE, '').replace(/\s+/g, ' ').trim();
}

function fmtInt(value) {
    const n = Number(value);
    return Number.isFinite(n) ? INT_FMT.format(n) : '0';
}

function fmtDec(value, suffix = '') {
    if (value === null || value === undefined || value === '') return 'Sem dados';
    const n = Number(value);
    return Number.isFinite(n) ? `${DEC_FMT.format(n)}${suffix}` : 'Sem dados';
}

function fmtPct(value) {
    if (value === null || value === undefined || value === '') return 'Sem dados';
    const n = Number(value);
    return Number.isFinite(n) ? `${PCT_FMT.format(n)}%` : 'Sem dados';
}

function fmtDateBr(isoDate) {
    if (typeof isoDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return '—';
    const [y, m, d] = isoDate.split('-');
    return `${d}/${m}/${y}`;
}

function fmtTimestampBr(value) {
    if (!value) return 'Sem registros';
    const dt = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(dt.getTime())) return 'Sem registros';
    return BRASILIA_DT_FMT.format(dt).replace(',', '');
}

function truncateText(doc, text, maxWidth, fontName = 'Inter', fontSize = 8.5) {
    const clean = cleanText(text);
    doc.font(fontName).fontSize(fontSize);
    if (doc.widthOfString(clean) <= maxWidth) return clean;
    const ellipsis = '…';
    let lo = 0;
    let hi = clean.length;
    while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (doc.widthOfString(clean.slice(0, mid) + ellipsis) <= maxWidth) {
            lo = mid;
        } else {
            hi = mid - 1;
        }
    }
    return clean.slice(0, Math.max(1, lo)) + ellipsis;
}

function createCursor(doc) {
    return {
        y: PAGE.topFirst,
        ensureSpace(needed) {
            if (this.y + needed > PAGE.bottomLimit) {
                doc.addPage();
                this.y = PAGE.topRunning;
                return true;
            }
            return false;
        },
        newPage() {
            doc.addPage();
            this.y = PAGE.topRunning;
        }
    };
}

function drawBannerAndMeta(doc, cursor, report, meta, emittedLabel) {
    // Top amber bar across full page width
    doc.save();
    doc.rect(0, 0, PAGE.width, 8).fill(COLOR.amber);
    doc.restore();

    const headerY = 20;
    const logoH = 38;
    // CHIP logo left (360x202 aspect ~ 1.78 -> w ~ 68)
    doc.image(ASSETS.logoChip, PAGE.marginX, headerY, { fit: [82, logoH], align: 'left', valign: 'center' });
    // IFFar logo right
    doc.image(ASSETS.logoIffar, PAGE.width - PAGE.marginX - 88, headerY, { fit: [88, logoH], align: 'right', valign: 'center' });

    // Center title block
    const titleX = PAGE.marginX + 92;
    const titleW = CONTENT_W - 188;
    doc.font('Inter-Bold').fontSize(15).fillColor(COLOR.brown)
        .text('Relatório Gerencial — CHIP', titleX, headerY + 3, { width: titleW, align: 'center' });
    doc.font('Inter-Medium').fontSize(8.5).fillColor(COLOR.muted)
        .text('Instituto Federal Farroupilha · Campus Frederico Westphalen', titleX, headerY + 22, { width: titleW, align: 'center' });

    // Divider line
    const divY = headerY + logoH + 8;
    doc.moveTo(PAGE.marginX, divY).lineTo(PAGE.width - PAGE.marginX, divY)
        .lineWidth(1).strokeColor(COLOR.amber).stroke();

    // Metadata box
    const boxY = divY + 8;
    const boxH = 44;
    doc.save();
    doc.roundedRect(PAGE.marginX, boxY, CONTENT_W, boxH, 4)
        .fillAndStroke(COLOR.surface, COLOR.border);
    doc.restore();

    const col1X = PAGE.marginX + 10;
    const col2X = PAGE.marginX + CONTENT_W * 0.52;
    const colW = CONTENT_W * 0.46;
    const periodoStr = `${fmtDateBr(report.periodo?.inicio)} a ${fmtDateBr(report.periodo?.fim)}`;
    const situacaoStr = cleanText(report.situacao) || 'Todas';
    const emittedBy = cleanText(meta.emittedBy) || 'Equipe técnica';
    const modoLabel = meta.modo === 'resumo' ? 'Resumo executivo' : 'Relatório completo';

    const drawMetaPair = (x, y, label, value) => {
        doc.font('Inter-Bold').fontSize(7.5).fillColor(COLOR.muted).text(`${label}: `, x, y, { continued: true, width: colW });
        doc.font('Inter-Medium').fontSize(8).fillColor(COLOR.text).text(truncateText(doc, value, colW - 60, 'Inter-Medium', 8));
    };

    drawMetaPair(col1X, boxY + 8, 'Período', periodoStr);
    drawMetaPair(col1X, boxY + 24, 'Situação', `${situacaoStr} · ${modoLabel}`);
    drawMetaPair(col2X, boxY + 8, 'Emitido em', `${emittedLabel} (Brasília)`);
    drawMetaPair(col2X, boxY + 24, 'Emitido por', emittedBy);

    cursor.y = boxY + boxH + 14;
}

function drawSectionHeading(doc, cursor, title, subtitle = '', minBodyHeight = 56) {
    const headerH = subtitle ? 30 : 20;
    cursor.ensureSpace(headerH + minBodyHeight);

    doc.save();
    doc.rect(PAGE.marginX, cursor.y, 4, subtitle ? 24 : 15).fill(COLOR.amber);
    doc.restore();

    doc.font('Inter-Bold').fontSize(11).fillColor(COLOR.brown)
        .text(cleanText(title), PAGE.marginX + 10, cursor.y, { width: CONTENT_W - 10 });
    if (subtitle) {
        doc.font('Inter').fontSize(7.8).fillColor(COLOR.muted)
            .text(cleanText(subtitle), PAGE.marginX + 10, cursor.y + 14, { width: CONTENT_W - 10 });
        cursor.y += 28;
    } else {
        cursor.y += 18;
    }
}

function drawKpiGrid(doc, cursor, cards, cols) {
    const gap = 8;
    const cardW = (CONTENT_W - gap * (cols - 1)) / cols;
    const cardH = 44;
    const rows = Math.ceil(cards.length / cols);
    const totalH = rows * cardH + (rows - 1) * gap;
    cursor.ensureSpace(totalH + 6);

    cards.forEach((card, idx) => {
        const r = Math.floor(idx / cols);
        const c = idx % cols;
        const x = PAGE.marginX + c * (cardW + gap);
        const y = cursor.y + r * (cardH + gap);

        doc.save();
        doc.roundedRect(x, y, cardW, cardH, 4).fillAndStroke(COLOR.surface, COLOR.border);
        doc.rect(x, y + 6, 3, cardH - 12).fill(card.accent || COLOR.brown);
        doc.restore();

        doc.font('Inter-Medium').fontSize(7).fillColor(COLOR.muted)
            .text(truncateText(doc, card.label.toUpperCase(), cardW - 14, 'Inter-Medium', 7), x + 9, y + 7, { width: cardW - 14 });
        doc.font('Inter-Bold').fontSize(13).fillColor(COLOR.brown)
            .text(truncateText(doc, String(card.value), cardW - 14, 'Inter-Bold', 13), x + 9, y + 20, { width: cardW - 14 });
    });

    cursor.y += totalH + 10;
}

function drawNoteBox(doc, cursor, text) {
    const clean = cleanText(text);
    doc.font('Inter').fontSize(7.8);
    const textH = doc.heightOfString(clean, { width: CONTENT_W - 18 });
    const boxH = Math.max(22, textH + 10);
    cursor.ensureSpace(boxH + 6);

    doc.save();
    doc.roundedRect(PAGE.marginX, cursor.y, CONTENT_W, boxH, 3).fillAndStroke(COLOR.surface, COLOR.border);
    doc.restore();
    doc.font('Inter').fontSize(7.8).fillColor(COLOR.muted)
        .text(clean, PAGE.marginX + 9, cursor.y + 5, { width: CONTENT_W - 18 });
    cursor.y += boxH + 10;
}

function drawItemComparisonChart(doc, cursor, rows) {
    const items = (rows ?? []).filter(row => row.unidades_solicitadas || row.unidades_emprestadas).slice(0, 8);
    const rowH = 19;
    drawSectionHeading(doc, cursor, 'Procura e uso por item',
        'Até 8 itens de maior volume. Procura pela solicitação e situação. Uso pela retirada efetiva.',
        Math.max(38, 20 + items.length * rowH));

    if (!items.length) {
        drawNoteBox(doc, cursor, 'Nenhuma unidade pedida ou retirada no período para mostrar no gráfico.');
        return;
    }

    const highest = Math.max(...items.map(row => Math.max(row.unidades_solicitadas, row.unidades_emprestadas)));
    const labelW = 168;
    const barW = 132;
    const barX = PAGE.marginX + labelW;
    const gap = 42;

    const measures = [
        { key: 'unidades_solicitadas', label: 'Unidades pedidas', x: barX, color: COLOR.amber },
        { key: 'unidades_emprestadas', label: 'Unidades retiradas', x: barX + barW + gap, color: COLOR.brown }
    ];
    for (const measure of measures) {
        doc.font('Inter-Bold').fontSize(8).fillColor(COLOR.brown)
            .text(measure.label, measure.x, cursor.y, { width: barW, lineBreak: false });
    }
    cursor.y += 15;

    items.forEach((item, index) => {
        const y = cursor.y + index * rowH;
        const label = truncateText(doc, item.nome, labelW - 8, 'Inter', 8);
        doc.font('Inter').fontSize(8).fillColor(COLOR.text)
            .text(label, PAGE.marginX, y + 2, { width: labelW - 8, lineBreak: false });
        for (const measure of measures) {
            const value = item[measure.key];
            doc.roundedRect(measure.x, y + 2, barW, 10, 2).fill(COLOR.zebra);
            if (value > 0) doc.rect(measure.x, y + 2, barW * value / highest, 10).fill(measure.color);
            doc.font('Inter-Medium').fontSize(8).fillColor(COLOR.text)
                .text(fmtInt(value), measure.x + barW + 3, y + 2, { width: gap - 8, align: 'right', lineBreak: false });
        }
    });
    cursor.y += items.length * rowH + 8;
}

function drawStatusStackedBar(doc, cursor, statusRows) {
    const rows = (Array.isArray(statusRows) ? statusRows : []).filter(r => (Number(r.total) || 0) > 0);
    const total = rows.reduce((sum, r) => sum + (Number(r.total) || 0), 0);
    const legendCols = 2;
    const legendRows = Math.ceil(rows.length / legendCols);
    const needed = total > 0 ? 44 + legendRows * 15 : 44;
    cursor.ensureSpace(needed + 8);

    doc.font('Inter-Bold').fontSize(9).fillColor(COLOR.brown)
        .text('Distribuição de pedidos por situação (100%)', PAGE.marginX, cursor.y);
    cursor.y += 15;

    if (total === 0) {
        drawNoteBox(doc, cursor, 'Nenhum pedido registrado no período para o filtro selecionado.');
        return;
    }

    const barH = 16;
    const barY = cursor.y;
    let curX = PAGE.marginX;

    rows.forEach((row, idx) => {
        const count = Number(row.total) || 0;
        const share = count / total;
        const segW = idx === rows.length - 1
            ? Math.max(0, PAGE.marginX + CONTENT_W - curX)
            : share * CONTENT_W;
        const fill = STATUS_PALETTE[idx % STATUS_PALETTE.length];
        if (segW > 0) {
            doc.save();
            doc.rect(curX, barY, segW, barH).fill(fill);
            doc.restore();
            if (segW >= 32) {
                const pctStr = `${Math.round(share * 100)}%`;
                const onAmber = fill === '#D98A1A' || fill === COLOR.amber;
                doc.font('Inter-Bold').fontSize(7.5).fillColor(onAmber ? COLOR.amberText : COLOR.white)
                    .text(pctStr, curX + 2, barY + 3.5, { width: segW - 4, align: 'center', lineBreak: false });
            }
            curX += segW;
        }
    });

    cursor.y = barY + barH + 8;

    // Legend (communicating state by text as well as color)
    const colW = CONTENT_W / legendCols;
    rows.forEach((row, idx) => {
        const r = Math.floor(idx / legendCols);
        const c = idx % legendCols;
        const x = PAGE.marginX + c * colW;
        const y = cursor.y + r * 15;
        const count = Number(row.total) || 0;
        const pct = fmtPct((count / total) * 100);
        const fill = STATUS_PALETTE[idx % STATUS_PALETTE.length];

        doc.save();
        doc.roundedRect(x, y + 2, 8, 8, 1.5).fill(fill);
        doc.restore();
        doc.font('Inter-Medium').fontSize(8).fillColor(COLOR.text)
            .text(`${cleanText(row.status)}: ${fmtInt(count)} (${pct})`, x + 13, y + 1, { width: colW - 18, lineBreak: false });
    });

    cursor.y += legendRows * 15 + 10;
}

function drawOptionalInsights(doc, cursor, report) {
    const parts = [];
    if (report.pontualidade) {
        const p = report.pontualidade;
        const taxa = p.taxa_pontualidade_percentual ?? p.taxa_pontualidade;
        parts.push(`Pontualidade: ${fmtPct(taxa)} no prazo (${fmtInt(p.no_prazo)} no prazo e ${fmtInt(p.com_atraso)} com atraso). Empréstimos em atraso hoje, em todo o acervo: ${fmtInt(p.em_atraso_agora)}.`);
    }
    if (report.operacao) {
        const op = report.operacao;
        const taxaConc = op.taxa_conclusao_percentual ?? op.taxa_conclusao;
        const taxaPerda = op.taxa_perda_percentual ?? op.taxa_perda;
        parts.push(`Operação: taxa de conclusão ${fmtPct(taxaConc)}, taxa de perda ${fmtPct(taxaPerda)}.`);
    }
    if (report.comparativo?.emprestimos?.delta_percentual != null) {
        const variation = report.comparativo.emprestimos.delta_percentual;
        const { inicio, fim } = report.comparativo.periodo_anterior;
        parts.push(`Empréstimos: ${variation > 0 ? '+' : ''}${fmtPct(variation)} ante ${fmtDateBr(inicio)} a ${fmtDateBr(fim)}.`);
    }
    if (parts.length) {
        drawNoteBox(doc, cursor, parts.join(' '));
    }
}

function drawPaginatedTable(doc, cursor, config) {
    const { title, subtitle, columns, rows, cap, emptyMessage } = config;
    const allRows = Array.isArray(rows) ? rows : [];
    const totalCount = allRows.length;
    const shownRows = cap ? allRows.slice(0, cap) : allRows;

    const headerRowH = 20;
    const minRowH = 17;
    // Orphan title protection: heading + table header + at least 2 rows
    drawSectionHeading(doc, cursor, title, subtitle, headerRowH + minRowH * 2 + 6);

    if (shownRows.length === 0) {
        drawNoteBox(doc, cursor, emptyMessage || 'Nenhum registro encontrado neste período.');
        return;
    }

    const drawHeader = () => {
        doc.save();
        doc.rect(PAGE.marginX, cursor.y, CONTENT_W, headerRowH).fill(COLOR.brown);
        doc.restore();
        let x = PAGE.marginX;
        columns.forEach((col) => {
            doc.font('Inter-Bold').fontSize(7.8).fillColor(COLOR.white)
                .text(col.label, x + 5, cursor.y + 5.5, {
                    width: col.width - 10,
                    align: col.align || 'left',
                    lineBreak: false
                });
            x += col.width;
        });
        cursor.y += headerRowH;
    };

    drawHeader();

    shownRows.forEach((row, rowIdx) => {
        const cells = columns.map(col => cleanText(col.format ? col.format(row) : row[col.key]));
        // Calculate required row height
        doc.font('Inter').fontSize(7.8);
        let rowH = minRowH;
        columns.forEach((col, cIdx) => {
            if (col.wrap) {
                const h = doc.heightOfString(cells[cIdx], { width: col.width - 10 }) + 7;
                if (h > rowH) rowH = Math.min(h, 42);
            }
        });

        // Page break with repeated header
        if (cursor.y + rowH > PAGE.bottomLimit) {
            cursor.newPage();
            drawSectionHeading(doc, cursor, `${title} (continuação)`, '', headerRowH + rowH);
            drawHeader();
        }

        const bg = rowIdx % 2 === 1 ? COLOR.zebra : COLOR.white;
        doc.save();
        doc.rect(PAGE.marginX, cursor.y, CONTENT_W, rowH).fill(bg);
        doc.moveTo(PAGE.marginX, cursor.y + rowH).lineTo(PAGE.marginX + CONTENT_W, cursor.y + rowH)
            .lineWidth(0.5).strokeColor(COLOR.border).stroke();
        doc.restore();

        let x = PAGE.marginX;
        columns.forEach((col, cIdx) => {
            const text = col.wrap
                ? cells[cIdx]
                : truncateText(doc, cells[cIdx], col.width - 10, 'Inter', 7.8);
            doc.font('Inter').fontSize(7.8).fillColor(COLOR.text)
                .text(text, x + 5, cursor.y + 4.5, {
                    width: col.width - 10,
                    align: col.align || 'left',
                    height: rowH - 5,
                    ellipsis: true
                });
            x += col.width;
        });

        cursor.y += rowH;
    });

    cursor.y += 6;

    if (cap && totalCount > cap) {
        drawNoteBox(
            doc,
            cursor,
            `Exibindo ${fmtInt(cap)} de ${fmtInt(totalCount)} registros. Utilize a exportação Excel (.xlsx) para a listagem completa.`
        );
    } else {
        cursor.y += 6;
    }
}

function addRunningHeadersAndFooters(doc, report, emittedLabel) {
    const range = doc.bufferedPageRange();
    const totalPages = range.count;
    const periodoStr = `${fmtDateBr(report.periodo?.inicio)} a ${fmtDateBr(report.periodo?.fim)}`;

    for (let i = range.start; i < range.start + totalPages; i++) {
        doc.switchToPage(i);
        const savedTop = doc.page.margins.top;
        const savedBottom = doc.page.margins.bottom;
        doc.page.margins.top = 0;
        doc.page.margins.bottom = 0;

        // Running header on pages 2+
        if (i > 0) {
            doc.save();
            doc.rect(0, 0, PAGE.width, 4).fill(COLOR.amber);
            doc.restore();
            doc.font('Inter-Bold').fontSize(8).fillColor(COLOR.brown)
                .text('CHIP · Relatório Gerencial', PAGE.marginX, 18, { width: CONTENT_W * 0.55, lineBreak: false });
            doc.font('Inter').fontSize(7.8).fillColor(COLOR.muted)
                .text(`Período: ${periodoStr}`, PAGE.marginX + CONTENT_W * 0.55, 18, { width: CONTENT_W * 0.45, align: 'right', lineBreak: false });
            doc.moveTo(PAGE.marginX, 34).lineTo(PAGE.width - PAGE.marginX, 34)
                .lineWidth(0.75).strokeColor(COLOR.border).stroke();
        }

        // Running footer on all pages
        const footerRuleY = PAGE.height - 36;
        doc.moveTo(PAGE.marginX, footerRuleY).lineTo(PAGE.width - PAGE.marginX, footerRuleY)
            .lineWidth(0.75).strokeColor(COLOR.border).stroke();
        doc.font('Inter').fontSize(7.5).fillColor(COLOR.muted)
            .text(
                `IFFar Campus Frederico Westphalen · Gerado em ${emittedLabel}`,
                PAGE.marginX,
                footerRuleY + 7,
                { width: CONTENT_W * 0.72, lineBreak: false }
            );
        doc.font('Inter-Medium').fontSize(7.5).fillColor(COLOR.brown)
            .text(
                `Página ${i + 1} de ${totalPages}`,
                PAGE.marginX + CONTENT_W * 0.72,
                footerRuleY + 7,
                { width: CONTENT_W * 0.28, align: 'right', lineBreak: false }
            );

        doc.page.margins.top = savedTop;
        doc.page.margins.bottom = savedBottom;
    }
}

export function writeReportPdf(report, stream, meta = {}) {
    return new Promise((resolve, reject) => {
        const modo = meta.modo === 'resumo' ? 'resumo' : 'completo';
        const emittedLabel = fmtTimestampBr(meta.emittedAt || new Date());

        const doc = new PDFDocument({
            size: 'A4',
            margin: PAGE.marginX,
            bufferPages: true,
            info: {
                Title: `CHIP — Relatório Gerencial (${report.periodo?.inicio || ''} a ${report.periodo?.fim || ''})`,
                Author: cleanText(meta.emittedBy) || 'CHIP — IFFar Campus Frederico Westphalen',
                Subject: 'Relatório de utilização do acervo e pedidos de empréstimo',
                Creator: 'CHIP — Sistema de Gestão de Empréstimos'
            }
        });

        doc.on('error', reject);
        stream.on('error', reject);
        stream.on('finish', resolve);

        doc.pipe(stream);

        doc.registerFont('Inter', ASSETS.fontRegular);
        doc.registerFont('Inter-Medium', ASSETS.fontMedium);
        doc.registerFont('Inter-Bold', ASSETS.fontBold);
        doc.font('Inter');

        const cursor = createCursor(doc);

        // Page 1 banner + metadata
        drawBannerAndMeta(doc, cursor, report, { ...meta, modo }, emittedLabel);

        // Section 1: Utilização do Acervo
        const uso = report.utilizacao || {};
        const usoResumo = uso.resumo || {};
        const itensAcervo = Number(usoResumo.itens_acervo) || 0;
        const itensSemEmprestimo = Number(usoResumo.itens_sem_emprestimo) || 0;
        const ativosComEmprestimo = Math.max(0, itensAcervo - itensSemEmprestimo);
        const coberturaPct = itensAcervo > 0 ? fmtPct((ativosComEmprestimo / itensAcervo) * 100) : 'Sem dados';
        const tracking = uso.acompanhamento_desde
            ? `Histórico de estoque desde ${fmtTimestampBr(uso.acompanhamento_desde)}. A contagem começa na primeira mudança registrada após o estado inicial.`
            : 'Histórico de estoque sem registros.';

        drawSectionHeading(
            doc,
            cursor,
            'Utilização do Acervo',
            'Retiradas e entradas em 100% emprestado no período (independentes do filtro de situação)',
            110
        );
        drawKpiGrid(doc, cursor, [
            { label: 'Empréstimos', value: fmtInt(usoResumo.emprestimos), accent: COLOR.brown },
            { label: 'Unid. emprestadas', value: fmtInt(usoResumo.unidades_emprestadas), accent: COLOR.amber },
            { label: 'Itens emprestados', value: fmtInt(usoResumo.itens_emprestados), accent: COLOR.brown },
            { label: 'Itens no acervo', value: fmtInt(usoResumo.itens_acervo), accent: COLOR.brownLight },
            { label: 'Sem empréstimo', value: fmtInt(usoResumo.itens_sem_emprestimo), accent: COLOR.muted },
            { label: 'Chegaram a 100%', value: fmtInt(usoResumo.itens_totalmente_emprestados), accent: COLOR.amber }
        ], 3);

        drawNoteBox(
            doc,
            cursor,
            `Cobertura do acervo ativo: ${coberturaPct} (${fmtInt(ativosComEmprestimo)} de ${fmtInt(itensAcervo)} itens). ${tracking}`
        );

        drawItemComparisonChart(doc, cursor, report.comparacao_itens);

        if (report.procura) {
            drawNoteBox(doc, cursor,
                `Itens do acervo atual com zero pedidos no filtro: ${fmtInt(report.procura.sem_solicitacao.length)}. Com zero retiradas no período: ${fmtInt(itensSemEmprestimo)}.`);
        }

        // Section 2: Pedidos e Devoluções
        const resumo = report.resumo || {};
        const quantidades = report.quantidades || {};
        drawSectionHeading(
            doc,
            cursor,
            'Pedidos e Devoluções',
            `Solicitações registradas no período · Situação: ${cleanText(report.situacao) || 'Todas'}`,
            110
        );
        drawKpiGrid(doc, cursor, [
            { label: 'Total de pedidos', value: fmtInt(resumo.total_pedidos), accent: COLOR.brown },
            { label: 'Concluídos', value: fmtInt(resumo.pedidos_concluidos), accent: '#2E6F40' },
            { label: 'Usuários ativos', value: fmtInt(resumo.usuarios_ativos), accent: COLOR.brownLight },
            { label: 'Tempo médio', value: fmtDec(resumo.tempo_medio_emprestimo_dias, ' d'), accent: COLOR.amber },
            { label: 'Unid. solicitadas', value: fmtInt(quantidades.solicitadas), accent: COLOR.brown },
            { label: 'Unid. recebidas', value: fmtInt(quantidades.recebidas), accent: '#2E6F40' },
            { label: 'Unid. danificadas', value: fmtInt(quantidades.danificadas), accent: '#8B3A2B' },
            { label: 'Taxa de danos', value: fmtPct(quantidades.taxa_danos_percentual), accent: '#8B3A2B' }
        ], 4);

        drawOptionalInsights(doc, cursor, report);
        drawStatusStackedBar(doc, cursor, report.status);

        if (modo === 'resumo') {
            drawNoteBox(
                doc,
                cursor,
                'Modo resumo executivo. Para tabelas detalhadas de itens, usuários e pedidos, exporte o PDF completo ou a planilha Excel (.xlsx).'
            );
        } else {
            // Detailed paginated tables
            drawPaginatedTable(doc, cursor, {
                title: 'Itens que chegaram a 100% emprestado',
                subtitle: 'Itens cujo estoque disponível e reservado chegou a zero com unidades emprestadas',
                cap: CAPS.fullItems,
                rows: uso.totalmente_emprestados,
                emptyMessage: 'Nenhum item atingiu 100% emprestado neste período.',
                columns: [
                    { label: 'Item', key: 'nome', width: 200, wrap: true },
                    { label: 'Qtd. máx.', width: 65, align: 'right', format: r => fmtInt(r.unidades) },
                    { label: 'Primeiro registro', width: 95, align: 'right', format: r => fmtTimestampBr(r.primeiro_registro) },
                    { label: 'Último registro', width: 95, align: 'right', format: r => fmtTimestampBr(r.ultimo_registro) },
                    { label: 'Entradas', width: 60.28, align: 'right', format: r => fmtInt(r.registros) }
                ]
            });

            const emprestados = Array.isArray(uso.emprestados) ? uso.emprestados : [];
            drawPaginatedTable(doc, cursor, {
                title: 'Itens mais emprestados no período',
                subtitle: emprestados.length <= CAPS.mostBorrowed
                    ? 'Ordem decrescente de unidades. Os itens com menor volume ficam no fim desta tabela.'
                    : 'Ordem decrescente de unidades retiradas no período.',
                cap: CAPS.mostBorrowed,
                rows: emprestados,
                emptyMessage: 'Nenhum item retirado neste período.',
                columns: [
                    { label: 'Item', key: 'nome', width: 355.28, wrap: true },
                    { label: 'Unidades', width: 85, align: 'right', format: r => fmtInt(r.quantidade) },
                    { label: 'Pedidos', width: 75, align: 'right', format: r => fmtInt(r.pedidos) }
                ]
            });

            // Omit least-borrowed inverse list if total borrowed items <= 25
            if (emprestados.length > CAPS.mostBorrowed) {
                drawPaginatedTable(doc, cursor, {
                    title: 'Itens menos emprestados no período',
                    subtitle: 'Itens com menor volume de retirada entre os emprestados no período',
                    cap: CAPS.leastBorrowed,
                    rows: uso.menos_emprestados,
                    emptyMessage: 'Nenhum item retirado neste período.',
                    columns: [
                        { label: 'Item', key: 'nome', width: 355.28, wrap: true },
                        { label: 'Unidades', width: 85, align: 'right', format: r => fmtInt(r.quantidade) },
                        { label: 'Pedidos', width: 75, align: 'right', format: r => fmtInt(r.pedidos) }
                    ]
                });
            }

            drawPaginatedTable(doc, cursor, {
                title: 'Itens do acervo sem empréstimo no período',
                subtitle: 'Itens ativos que não tiveram retiradas no período selecionado',
                cap: CAPS.unborrowed,
                rows: uso.sem_emprestimo,
                emptyMessage: 'Nenhum item do acervo atual sem retirada no período.',
                columns: [
                    { label: 'Item', key: 'nome', width: 415.28, wrap: true },
                    { label: 'Disponíveis agora', width: 100, align: 'right', format: r => fmtInt(r.disponiveis) }
                ]
            });

            const demandColumns = [
                { label: 'Item', key: 'nome', width: 255.28, wrap: true },
                { label: 'Solicitadas', width: 65, align: 'right', format: r => fmtInt(r.quantidade) },
                { label: 'Pedidos', width: 60, align: 'right', format: r => fmtInt(r.pedidos) },
                { label: 'Recebidas', width: 65, align: 'right', format: r => fmtInt(r.recebidas) },
                { label: 'Danificadas', width: 70, align: 'right', format: r => fmtInt(r.danificadas) }
            ];
            for (const [title, subtitle, rows] of [
                ['Itens mais solicitados no período', 'Ordem decrescente de unidades pedidas no filtro.', report.itens],
                ['Itens menos solicitados no período', 'Ordem crescente entre os itens com pelo menos uma unidade pedida no filtro.', report.procura?.menos_solicitados]
            ]) {
                drawPaginatedTable(doc, cursor, { title, subtitle, cap: CAPS.requestedItems, rows,
                    emptyMessage: 'Nenhum item solicitado no filtro.', columns: demandColumns });
            }
            if (report.procura) {
                drawPaginatedTable(doc, cursor, {
                    title: 'Itens do acervo atual sem pedidos no filtro',
                    subtitle: 'Itens ativos com zero solicitações no recorte de datas e situação.',
                    cap: CAPS.unrequested,
                    rows: report.procura.sem_solicitacao,
                    emptyMessage: 'Nenhum item do acervo atual com zero pedidos neste filtro.',
                    columns: [
                        { label: 'Item', key: 'nome', width: 415.28, wrap: true },
                        { label: 'Unidades pedidas', width: 100, align: 'right', format: () => '0' }
                    ]
                });
            }

            drawPaginatedTable(doc, cursor, {
                title: 'Usuários com pedidos no período',
                subtitle: 'Solicitantes com maior número de pedidos no período',
                cap: CAPS.users,
                rows: report.usuarios,
                emptyMessage: 'Nenhum usuário com pedidos neste período.',
                columns: [
                    { label: 'Usuário', key: 'nome', width: 220, wrap: true },
                    { label: 'E-mail institucional', key: 'email', width: 225.28 },
                    { label: 'Pedidos', width: 70, align: 'right', format: r => fmtInt(r.pedidos) }
                ]
            });

            drawPaginatedTable(doc, cursor, {
                title: 'Pedidos do período',
                subtitle: 'Listagem ordenada pelos pedidos mais recentes',
                cap: CAPS.orders,
                rows: report.pedidos,
                emptyMessage: 'Nenhum pedido registrado neste período.',
                columns: [
                    { label: 'Pedido', width: 48, align: 'right', format: r => `#${r.id_pedido}` },
                    { label: 'Solicitado', width: 64, align: 'center', format: r => fmtDateBr(r.data_pedido) },
                    { label: 'Situação', key: 'status', width: 88 },
                    { label: 'Usuário', key: 'usuario_nome', width: 145.28 },
                    { label: 'Unid.', width: 42, align: 'right', format: r => fmtInt(r.quantidade) },
                    { label: 'Retirado', width: 64, align: 'center', format: r => fmtDateBr(r.data_retirada) },
                    { label: 'Devolvido', width: 64, align: 'center', format: r => fmtDateBr(r.data_devolucao) }
                ]
            });
        }

        addRunningHeadersAndFooters(doc, report, emittedLabel);
        doc.end();
    });
}

export async function reportToPdfBuffer(report, meta = {}) {
    const stream = new PassThrough();
    const chunks = [];
    const done = new Promise((resolve, reject) => {
        stream.on('data', chunk => chunks.push(chunk));
        stream.on('end', () => resolve(Buffer.concat(chunks)));
        stream.on('error', reject);
    });
    try {
        const [, buffer] = await Promise.all([writeReportPdf(report, stream, meta), done]);
        return buffer;
    } finally {
        stream.destroy();
    }
}
