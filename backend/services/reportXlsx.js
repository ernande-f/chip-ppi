import { PassThrough } from 'node:stream';
import ExcelJS from 'exceljs';

const FONT_NAME = 'Arial';
const COLOR = {
    brown: 'FF54320F',
    amber: 'FFF2A933',
    amberText: 'FF302000',
    sectionBg: 'FFF4ECE0',
    zebraBg: 'FFFAF6F0',
    white: 'FFFFFFFF',
    border: 'FFE5DFD3',
    text: 'FF23180E',
    muted: 'FF6B5B4B'
};

const MAX_CELL_CHARS = 32767;
// eslint-disable-next-line no-control-regex
const XML_INVALID_CONTROL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x84\x86-\x9F\uD800-\uDFFF\uFFFE\uFFFF]/gu;

export function sanitizeExcelText(value) {
    if (value === null || value === undefined) return '';
    let text = String(value).replace(XML_INVALID_CONTROL_RE, '');
    if (/^\s*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) {
        text = `'${text}`;
    }
    if (text.length > MAX_CELL_CHARS) {
        text = text.slice(0, MAX_CELL_CHARS).replace(XML_INVALID_CONTROL_RE, '');
    }
    return text;
}

export function parseDateOnlyUtc(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const dt = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(dt.getTime()) && dt.toISOString().slice(0, 10) === value ? dt : null;
}

const BRASILIA_PARTS_FMT = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
});

export function parseTimestampBrasilia(value) {
    if (!value) return null;
    const raw = value instanceof Date ? value : new Date(value);
    if (!Number.isFinite(raw.getTime())) return null;
    const parts = Object.fromEntries(
        BRASILIA_PARTS_FMT.formatToParts(raw)
            .filter(p => p.type !== 'literal')
            .map(p => [p.type, Number(p.value)])
    );
    const date = new Date(0);
    date.setUTCFullYear(parts.year, parts.month - 1, parts.day);
    date.setUTCHours(parts.hour, parts.minute, parts.second);
    return date;
}

function solidFill(argb) {
    return { type: 'pattern', pattern: 'solid', fgColor: { argb } };
}

function thinBorder(argb = COLOR.border) {
    const side = { style: 'thin', color: { argb } };
    return { top: side, left: side, bottom: side, right: side };
}

function toNum(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

function styleBannerRow(row, colCount, text) {
    row.worksheet.mergeCells(row.number, 1, row.number, colCount);
    row.getCell(1).value = sanitizeExcelText(text);
    row.height = 28;
    for (let c = 1; c <= colCount; c++) {
        const cell = row.getCell(c);
        cell.fill = solidFill(COLOR.brown);
        cell.font = { name: FONT_NAME, size: 13, bold: true, color: { argb: COLOR.white } };
        cell.alignment = { vertical: 'middle', horizontal: 'left', indent: c === 1 ? 1 : 0 };
    }
    row.commit();
}

function styleAccentRow(row, colCount, text) {
    row.worksheet.mergeCells(row.number, 1, row.number, colCount);
    row.getCell(1).value = sanitizeExcelText(text);
    row.height = 20;
    for (let c = 1; c <= colCount; c++) {
        const cell = row.getCell(c);
        cell.fill = solidFill(COLOR.amber);
        cell.font = { name: FONT_NAME, size: 9.5, bold: true, color: { argb: COLOR.amberText } };
        cell.alignment = { vertical: 'middle', horizontal: 'left', indent: c === 1 ? 1 : 0 };
    }
    row.commit();
}

function styleSectionRow(row, colCount, text) {
    row.worksheet.mergeCells(row.number, 1, row.number, colCount);
    row.getCell(1).value = sanitizeExcelText(text);
    row.height = 22;
    for (let c = 1; c <= colCount; c++) {
        const cell = row.getCell(c);
        cell.fill = solidFill(COLOR.sectionBg);
        cell.font = { name: FONT_NAME, size: 10.5, bold: true, color: { argb: COLOR.brown } };
        cell.alignment = { vertical: 'middle', horizontal: 'left', indent: c === 1 ? 1 : 0 };
        cell.border = {
            top: { style: 'thin', color: { argb: COLOR.border } },
            bottom: { style: 'medium', color: { argb: COLOR.amber } }
        };
    }
    row.commit();
}

function styleTableHeader(row, headers, alignments = []) {
    row.height = 22;
    headers.forEach((label, idx) => {
        const cell = row.getCell(idx + 1);
        cell.value = sanitizeExcelText(label);
        cell.fill = solidFill(COLOR.brown);
        cell.font = { name: FONT_NAME, size: 10, bold: true, color: { argb: COLOR.white } };
        cell.alignment = { vertical: 'middle', horizontal: alignments[idx] || 'left', wrapText: true };
        cell.border = thinBorder(COLOR.brown);
    });
    row.commit();
}

function styleDataRow(row, values, options = {}) {
    const { zebra = false, formats = [], alignments = [], muted = false, wrapColumns = [] } = options;
    const lines = wrapColumns.map(index => {
        const width = row.worksheet.getColumn(index + 1).width ?? 18;
        return Math.min(4, Math.ceil(String(values[index]).length / (width - 3)));
    });
    row.height = 19 + (Math.max(1, ...lines) - 1) * 12;
    const bg = zebra ? COLOR.zebraBg : COLOR.white;
    values.forEach((val, idx) => {
        const cell = row.getCell(idx + 1);
        if (val instanceof Date || typeof val === 'number') {
            cell.value = val;
        } else if (val === null || val === undefined) {
            cell.value = '';
        } else {
            cell.value = sanitizeExcelText(val);
        }
        cell.fill = solidFill(bg);
        cell.font = { name: FONT_NAME, size: 10, color: { argb: muted ? COLOR.muted : COLOR.text }, italic: muted };
        cell.alignment = { vertical: 'middle', horizontal: alignments[idx] || 'left', wrapText: wrapColumns.includes(idx) };
        cell.border = thinBorder();
        if (formats[idx] && (val instanceof Date || typeof val === 'number')) {
            cell.numFmt = formats[idx];
        }
    });
    row.commit();
}

function commitBlankRow(sheet) {
    const row = sheet.addRow([]);
    row.height = 10;
    row.commit();
}

function addSummarySheet(workbook, report, meta) {
    const sheet = workbook.addWorksheet('Resumo Executivo', {
        properties: { defaultRowHeight: 19 }
    });
    sheet.columns = [
        { width: 46 },
        { width: 22 },
        { width: 22 },
        { width: 58 }
    ];

    styleBannerRow(sheet.addRow([]), 4, 'CHIP — Relatório Gerencial de Utilização e Pedidos');
    styleAccentRow(sheet.addRow([]), 4, 'Instituto Federal Farroupilha · Campus Frederico Westphalen');

    const emittedAt = parseTimestampBrasilia(meta.emittedAt || new Date());
    const uso = report.utilizacao || {};
    const usoResumo = uso.resumo || {};
    const resumo = report.resumo || {};
    const quantidades = report.quantidades || {};

    const metaRows = [
        ['Período inclusivo (início)', parseDateOnlyUtc(report.periodo?.inicio) || report.periodo?.inicio || '', 'dd/mm/yyyy'],
        ['Período inclusivo (fim)', parseDateOnlyUtc(report.periodo?.fim) || report.periodo?.fim || '', 'dd/mm/yyyy'],
        ['Filtro de situação', report.situacao || 'Todas', null],
        ['Acompanhamento do estoque desde', parseTimestampBrasilia(uso.acompanhamento_desde) || 'Sem registros', 'dd/mm/yyyy hh:mm'],
        ['Emitido em (Horário de Brasília)', emittedAt || '', 'dd/mm/yyyy hh:mm'],
        ['Emitido por', meta.emittedBy || 'Equipe técnica', null]
    ];
    metaRows.forEach(([label, val, fmt], i) => {
        styleDataRow(sheet.addRow([]), [label, val, '', ''], {
            zebra: i % 2 === 1,
            formats: [null, fmt, null, null],
            alignments: ['left', val instanceof Date ? 'right' : 'left', 'left', 'left']
        });
    });

    commitBlankRow(sheet);
    styleSectionRow(sheet.addRow([]), 4, 'Indicadores de Utilização do Acervo (independentes do filtro de situação)');
    styleTableHeader(sheet.addRow([]), ['Indicador', 'Valor', 'Referência', 'Observação'], ['left', 'right', 'right', 'left']);

    const itensAcervo = toNum(usoResumo.itens_acervo) ?? 0;
    const itensSemEmprestimo = toNum(usoResumo.itens_sem_emprestimo) ?? 0;
    const ativosComEmprestimo = Math.max(0, itensAcervo - itensSemEmprestimo);
    const cobertura = itensAcervo > 0 ? ativosComEmprestimo / itensAcervo : null;

    const usageKpis = [
        ['Empréstimos com retirada', toNum(usoResumo.emprestimos) ?? 0, '#,##0', '', 'Pedidos retirados ou devolvidos no período'],
        ['Unidades emprestadas', toNum(usoResumo.unidades_emprestadas) ?? 0, '#,##0', '', 'Soma das quantidades retiradas no período'],
        ['Itens distintos emprestados', toNum(usoResumo.itens_emprestados) ?? 0, '#,##0', '', 'Inclui itens arquivados posteriormente'],
        ['Itens ativos no acervo atual', itensAcervo, '#,##0', '', 'Produtos com situação diferente de Arquivado'],
        ['Cobertura do acervo ativo', cobertura ?? 'Sem dados', '0.0%', '', `${ativosComEmprestimo} de ${itensAcervo} itens ativos com retirada`],
        ['Itens do acervo sem empréstimo', itensSemEmprestimo, '#,##0', '', 'Itens ativos sem retirada no período'],
        ['Itens que chegaram a 100% emprestado', toNum(usoResumo.itens_totalmente_emprestados) ?? 0, '#,##0', '', 'Estado inicial não conta como chegada a 100%']
    ];
    usageKpis.forEach(([label, val, fmt, ref, note], i) => {
        styleDataRow(sheet.addRow([]), [label, val, ref, note], {
            zebra: i % 2 === 1,
            formats: [null, fmt, null, null],
            alignments: ['left', 'right', 'right', 'left'],
            wrapColumns: [0, 3]
        });
    });

    commitBlankRow(sheet);
    styleSectionRow(sheet.addRow([]), 4, 'Indicadores de Pedidos e Devoluções (por data da solicitação)');
    styleTableHeader(sheet.addRow([]), ['Indicador', 'Valor', 'Referência', 'Observação'], ['left', 'right', 'right', 'left']);

    const totalPedidos = toNum(resumo.total_pedidos) ?? 0;
    const concluidos = toNum(resumo.pedidos_concluidos) ?? 0;
    const taxaConclusao = totalPedidos > 0 ? concluidos / totalPedidos : null;
    const tempoMedio = toNum(resumo.tempo_medio_emprestimo_dias);
    const taxaDanos = toNum(quantidades.taxa_danos_percentual);

    const orderKpis = [
        ['Total de pedidos', totalPedidos, '#,##0', '', report.situacao ? `Filtrado por: ${report.situacao}` : 'Todas as situações'],
        ['Pedidos concluídos (Devolvido)', concluidos, '#,##0', taxaConclusao ?? '', 'Taxa de conclusão na coluna Referência'],
        ['Usuários ativos com pedidos', toNum(resumo.usuarios_ativos) ?? 0, '#,##0', '', 'Solicitantes distintos no período'],
        ['Tempo médio de empréstimo (dias)', tempoMedio ?? 'Sem dados', '0.00', '', 'Pedidos devolvidos com data válida'],
        ['Unidades solicitadas', toNum(quantidades.solicitadas) ?? 0, '#,##0', '', 'Total de unidades nos pedidos selecionados'],
        ['Unidades recebidas na devolução', toNum(quantidades.recebidas) ?? 0, '#,##0', '', 'Inclui unidades devolvidas com dano'],
        ['Unidades danificadas', toNum(quantidades.danificadas) ?? 0, '#,##0', '', 'Registradas no recebimento'],
        ['Taxa de danos (% das recebidas)', taxaDanos !== null ? taxaDanos / 100 : 'Sem dados', '0.00%', '', 'Danificadas / Recebidas']
    ];
    orderKpis.forEach(([label, val, fmt, ref, note], i) => {
        styleDataRow(sheet.addRow([]), [label, val, ref, note], {
            zebra: i % 2 === 1,
            formats: [null, fmt, typeof ref === 'number' ? '0.0%' : null, null],
            alignments: ['left', 'right', 'right', 'left'],
            wrapColumns: [0, 3]
        });
    });

    if (report.pontualidade) {
        const p = report.pontualidade;
        commitBlankRow(sheet);
        styleSectionRow(sheet.addRow([]), 4, 'Pontualidade e Renovações');
        styleTableHeader(sheet.addRow([]), ['Indicador', 'Valor', 'Referência', 'Observação'], ['left', 'right', 'right', 'left']);
        const taxaPont = toNum(p.taxa_pontualidade_percentual ?? p.taxa_pontualidade);
        const atrasoMedio = toNum(p.atraso_medio_dias);
        const pontRows = [
            ['Devoluções no prazo', toNum(p.no_prazo) ?? 0, '#,##0', ''],
            ['Devoluções com atraso', toNum(p.com_atraso) ?? 0, '#,##0', ''],
            ['Taxa de pontualidade', taxaPont !== null ? taxaPont / 100 : 'Sem dados', '0.0%', ''],
            ['Atraso médio (dias)', atrasoMedio ?? 'Sem dados', '0.00', ''],
            ['Empréstimos em atraso agora', toNum(p.em_atraso_agora) ?? 0, '#,##0', ''],
            ['Renovações solicitadas / aprovadas', toNum(p.renovacoes_solicitadas) ?? 0, '#,##0', toNum(p.renovacoes_aprovadas) ?? 0]
        ];
        pontRows.forEach(([label, val, fmt, ref], i) => {
            styleDataRow(sheet.addRow([]), [label, val, ref, ''], {
                zebra: i % 2 === 1,
                formats: [null, fmt, typeof ref === 'number' ? '#,##0' : null, null],
                alignments: ['left', 'right', 'right', 'left']
            });
        });
    }

    if (report.operacao) {
        const op = report.operacao;
        commitBlankRow(sheet);
        styleSectionRow(sheet.addRow([]), 4, 'Eficiência Operacional');
        styleTableHeader(sheet.addRow([]), ['Indicador', 'Valor', 'Referência', 'Observação'], ['left', 'right', 'right', 'left']);
        const opRows = [
            ['Taxa de uso do acervo', toNum(op.taxa_uso_acervo_percentual ?? op.taxa_uso_acervo) !== null ? toNum(op.taxa_uso_acervo_percentual ?? op.taxa_uso_acervo) / 100 : 'Sem dados', '0.0%'],
            ['Tempo médio de aprovação (dias)', toNum(op.tempo_medio_aprovacao_dias) ?? 'Sem dados', '0.00'],
            ['Tempo médio de retirada (dias)', toNum(op.tempo_medio_retirada_dias) ?? 'Sem dados', '0.00'],
            ['Taxa de conclusão', toNum(op.taxa_conclusao_percentual ?? op.taxa_conclusao) !== null ? toNum(op.taxa_conclusao_percentual ?? op.taxa_conclusao) / 100 : 'Sem dados', '0.0%'],
            ['Taxa de perda (negado/cancelado/expirado)', toNum(op.taxa_perda_percentual ?? op.taxa_perda) !== null ? toNum(op.taxa_perda_percentual ?? op.taxa_perda) / 100 : 'Sem dados', '0.0%']
        ];
        opRows.forEach(([label, val, fmt], i) => {
            styleDataRow(sheet.addRow([]), [label, val, '', ''], {
                zebra: i % 2 === 1,
                formats: [null, fmt, null, null],
                alignments: ['left', 'right', 'right', 'left']
            });
        });
    }

    commitBlankRow(sheet);
    styleSectionRow(sheet.addRow([]), 4, 'Distribuição de Pedidos por Situação');
    styleTableHeader(sheet.addRow([]), ['Situação atual', 'Pedidos', 'Participação (%)', ''], ['left', 'right', 'right', 'left']);
    const statuses = Array.isArray(report.status) ? report.status : [];
    const totalStatus = statuses.reduce((acc, s) => acc + (toNum(s.total) ?? 0), 0);
    if (statuses.length === 0) {
        styleDataRow(sheet.addRow([]), ['Nenhuma situação registrada.', '', '', ''], { muted: true });
    } else {
        statuses.forEach((s, i) => {
            const count = toNum(s.total) ?? 0;
            const share = totalStatus > 0 ? count / totalStatus : 0;
            styleDataRow(sheet.addRow([]), [s.status, count, share, ''], {
                zebra: i % 2 === 1,
                formats: [null, '#,##0', '0.0%', null],
                alignments: ['left', 'right', 'right', 'left']
            });
        });
    }

    if (report.comparativo) {
        const { periodo_anterior: previous } = report.comparativo;
        commitBlankRow(sheet);
        styleSectionRow(sheet.addRow([]), 4, 'Comparativo com o período anterior');
        styleAccentRow(sheet.addRow([]), 4, `Período anterior: ${previous.inicio} a ${previous.fim}`);
        styleTableHeader(sheet.addRow([]), ['Indicador', 'Atual', 'Anterior', 'Variação'], ['left', 'right', 'right', 'right']);
        const indicators = [
            ['Pedidos', 'pedidos', '#,##0'],
            ['Pedidos concluídos', 'concluidos', '#,##0'],
            ['Empréstimos', 'emprestimos', '#,##0'],
            ['Unidades retiradas', 'unidades_emprestadas', '#,##0'],
            ['Itens com chegada a 100% registrada', 'itens_totalmente_emprestados', '#,##0'],
            ['Taxa de danos', 'taxa_danos_percentual', '0.00%'],
            ['Tempo médio do empréstimo (dias)', 'tempo_medio_emprestimo_dias', '0.00']
        ];
        indicators.forEach(([label, key, format], index) => {
            const values = report.comparativo[key];
            const isDamage = key === 'taxa_danos_percentual';
            const scale = isDamage ? 100 : 1;
            const variation = isDamage ? values.delta_pontos : values.delta_percentual;
            styleDataRow(sheet.addRow([]), [label, values.atual == null ? 'Sem dados' : values.atual / scale,
                values.anterior == null ? 'Sem dados' : values.anterior / scale,
                variation == null ? 'Sem base de comparação' : isDamage ? variation : variation / 100], {
                zebra: index % 2 === 1,
                formats: [null, format, format, isDamage ? '0.00" p.p."' : '0.00%'],
                alignments: ['left', 'right', 'right', 'right']
            });
        });
    }

    sheet.commit();
}

function addUsageSheet(workbook, report) {
    const sheet = workbook.addWorksheet('Uso do Acervo', {
        properties: { defaultRowHeight: 19 }
    });
    sheet.columns = [
        { width: 44 },
        { width: 22 },
        { width: 22 },
        { width: 22 },
        { width: 22 }
    ];

    const uso = report.utilizacao || {};

    styleBannerRow(sheet.addRow([]), 5, 'CHIP — Uso do Acervo no Período');
    styleAccentRow(sheet.addRow([]), 5, `Período inclusivo: ${report.periodo?.inicio || ''} a ${report.periodo?.fim || ''} · Métricas por data de retirada e histórico de estoque`);

    // 1. 100% emprestado
    commitBlankRow(sheet);
    styleSectionRow(sheet.addRow([]), 5, 'Itens que chegaram a 100% emprestado no período');
    styleTableHeader(
        sheet.addRow([]),
        ['Item', 'Maior qtd. em 100%', 'Primeiro registro', 'Último registro', 'Entradas em 100%'],
        ['left', 'right', 'right', 'right', 'right']
    );
    const fullItems = Array.isArray(uso.totalmente_emprestados) ? uso.totalmente_emprestados : [];
    if (fullItems.length === 0) {
        styleDataRow(sheet.addRow([]), ['Nenhum item atingiu 100% emprestado neste período.', '', '', '', ''], { muted: true });
    } else {
        fullItems.forEach((item, i) => {
            styleDataRow(sheet.addRow([]), [
                item.nome,
                toNum(item.unidades) ?? 0,
                parseTimestampBrasilia(item.primeiro_registro) || '',
                parseTimestampBrasilia(item.ultimo_registro) || '',
                toNum(item.registros) ?? 0
            ], {
                zebra: i % 2 === 1,
                formats: [null, '#,##0', 'dd/mm/yyyy hh:mm', 'dd/mm/yyyy hh:mm', '#,##0'],
                alignments: ['left', 'right', 'right', 'right', 'right']
            });
        });
    }

    // 2. Mais emprestados
    commitBlankRow(sheet);
    styleSectionRow(sheet.addRow([]), 5, 'Itens mais emprestados no período (por data de retirada)');
    styleTableHeader(sheet.addRow([]), ['Item', 'Unidades emprestadas', 'Pedidos', '', ''], ['left', 'right', 'right', 'left', 'left']);
    const mostBorrowed = Array.isArray(uso.emprestados) ? uso.emprestados : [];
    if (mostBorrowed.length === 0) {
        styleDataRow(sheet.addRow([]), ['Nenhum item retirado neste período.', '', '', '', ''], { muted: true });
    } else {
        mostBorrowed.forEach((item, i) => {
            styleDataRow(sheet.addRow([]), [item.nome, toNum(item.quantidade) ?? 0, toNum(item.pedidos) ?? 0, '', ''], {
                zebra: i % 2 === 1,
                formats: [null, '#,##0', '#,##0', null, null],
                alignments: ['left', 'right', 'right', 'left', 'left']
            });
        });
    }

    // 3. Menos emprestados
    commitBlankRow(sheet);
    styleSectionRow(sheet.addRow([]), 5, 'Itens menos emprestados (entre os que tiveram retirada)');
    styleTableHeader(sheet.addRow([]), ['Item', 'Unidades emprestadas', 'Pedidos', '', ''], ['left', 'right', 'right', 'left', 'left']);
    const leastBorrowed = Array.isArray(uso.menos_emprestados) ? uso.menos_emprestados : [];
    if (leastBorrowed.length === 0) {
        styleDataRow(sheet.addRow([]), ['Nenhum item retirado neste período.', '', '', '', ''], { muted: true });
    } else {
        leastBorrowed.forEach((item, i) => {
            styleDataRow(sheet.addRow([]), [item.nome, toNum(item.quantidade) ?? 0, toNum(item.pedidos) ?? 0, '', ''], {
                zebra: i % 2 === 1,
                formats: [null, '#,##0', '#,##0', null, null],
                alignments: ['left', 'right', 'right', 'left', 'left']
            });
        });
    }

    // 4. Sem empréstimo
    commitBlankRow(sheet);
    styleSectionRow(sheet.addRow([]), 5, 'Itens do acervo atual sem empréstimo no período');
    styleTableHeader(sheet.addRow([]), ['Item', 'Disponíveis agora', '', '', ''], ['left', 'right', 'left', 'left', 'left']);
    const unborrowed = Array.isArray(uso.sem_emprestimo) ? uso.sem_emprestimo : [];
    if (unborrowed.length === 0) {
        styleDataRow(sheet.addRow([]), ['Todos os itens ativos do acervo tiveram retirada no período.', '', '', '', ''], { muted: true });
    } else {
        unborrowed.forEach((item, i) => {
            styleDataRow(sheet.addRow([]), [item.nome, toNum(item.disponiveis) ?? 0, '', '', ''], {
                zebra: i % 2 === 1,
                formats: [null, '#,##0', null, null, null],
                alignments: ['left', 'right', 'left', 'left', 'left']
            });
        });
    }

    if (Array.isArray(report.comparacao_itens)) {
        commitBlankRow(sheet);
        styleSectionRow(sheet.addRow([]), 5, 'Procura e uso por item');
        styleAccentRow(sheet.addRow([]), 5, 'Procura por solicitação e situação. Uso por retirada efetiva. Zero indica ausência de registro no recorte.');
        styleTableHeader(sheet.addRow([]), ['Item', 'Unidades pedidas', 'Unidades retiradas', 'Registros em 100%', 'Acervo'],
            ['left', 'right', 'right', 'right', 'left']);
        if (!report.comparacao_itens.length) {
            styleDataRow(sheet.addRow([]), ['Nenhum item neste recorte.', '', '', '', ''], { muted: true });
        }
        report.comparacao_itens.forEach((item, index) => {
            styleDataRow(sheet.addRow([]), [
                item.nome, item.unidades_solicitadas, item.unidades_emprestadas, item.ocorrencias_100_percentual,
                item.no_acervo_atual ? 'Atual' : 'Arquivado'
            ], {
                zebra: index % 2 === 1,
                formats: [null, '#,##0', '#,##0', '#,##0'],
                alignments: ['left', 'right', 'right', 'right', 'left'],
                wrapColumns: [0]
            });
        });
    }

    if (Array.isArray(report.categorias) && report.categorias.length > 0) {
        commitBlankRow(sheet);
        styleSectionRow(sheet.addRow([]), 5, 'Utilização por Categoria');
        styleTableHeader(
            sheet.addRow([]),
            ['Categoria', 'Unidades emprestadas', 'Empréstimos', 'Unidades solicitadas', 'Itens distintos'],
            ['left', 'right', 'right', 'right', 'right']
        );
        report.categorias.forEach((cat, i) => {
            styleDataRow(sheet.addRow([]), [
                cat.categoria || cat.nome || 'Sem categoria',
                toNum(cat.unidades_emprestadas) ?? 0,
                toNum(cat.emprestimos) ?? 0,
                toNum(cat.unidades_solicitadas) ?? 0,
                toNum(cat.itens_distintos) ?? 0
            ], {
                zebra: i % 2 === 1,
                formats: [null, '#,##0', '#,##0', '#,##0', '#,##0'],
                alignments: ['left', 'right', 'right', 'right', 'right']
            });
        });
    }

    sheet.commit();
}

function addOrdersSheet(workbook, report) {
    const sheet = workbook.addWorksheet('Pedidos', {
        properties: { defaultRowHeight: 19 },
        views: [{ state: 'frozen', ySplit: 1 }]
    });
    sheet.columns = [
        { width: 12 },
        { width: 15 },
        { width: 22 },
        { width: 32 },
        { width: 32 },
        { width: 13 },
        { width: 15 },
        { width: 15 }
    ];

    styleTableHeader(
        sheet.addRow([]),
        ['Pedido', 'Solicitado em', 'Situação', 'Usuário', 'E-mail', 'Unidades', 'Retirado em', 'Devolvido em'],
        ['right', 'center', 'left', 'left', 'left', 'right', 'center', 'center']
    );

    const pedidos = Array.isArray(report.pedidos) ? report.pedidos : [];
    sheet.autoFilter = `A1:H${Math.max(1, pedidos.length + 1)}`;

    pedidos.forEach((order, i) => {
        styleDataRow(sheet.addRow([]), [
            toNum(order.id_pedido) ?? order.id_pedido,
            parseDateOnlyUtc(order.data_pedido) || '',
            order.status || '',
            order.usuario_nome || '',
            order.usuario_email || '',
            toNum(order.quantidade) ?? 0,
            parseDateOnlyUtc(order.data_retirada) || '',
            parseDateOnlyUtc(order.data_devolucao) || ''
        ], {
            zebra: i % 2 === 1,
            formats: ['"#"0', 'dd/mm/yyyy', null, null, null, '#,##0', 'dd/mm/yyyy', 'dd/mm/yyyy'],
            alignments: ['right', 'center', 'left', 'left', 'left', 'right', 'center', 'center'],
            wrapColumns: [3, 4]
        });
    });

    sheet.commit();
}

function addItemsAndUsersSheet(workbook, report) {
    const sheet = workbook.addWorksheet('Itens e Usuários', {
        properties: { defaultRowHeight: 19 }
    });
    sheet.columns = [
        { width: 42 },
        { width: 32 },
        { width: 16 },
        { width: 16 },
        { width: 16 },
        { width: 16 }
    ];

    styleBannerRow(sheet.addRow([]), 6, 'CHIP — Itens Solicitados e Usuários');
    styleAccentRow(sheet.addRow([]), 6, `Período inclusivo: ${report.periodo?.inicio || ''} a ${report.periodo?.fim || ''} · Situação: ${report.situacao || 'Todas'}`);

    function writeDemandRanking(title, itens) {
        commitBlankRow(sheet);
        styleSectionRow(sheet.addRow([]), 6, title);
        styleTableHeader(sheet.addRow([]), ['Item', 'Unidades solicitadas', 'Pedidos', 'Recebidas', 'Danificadas', 'Taxa de danos'],
            ['left', 'right', 'right', 'right', 'right', 'right']);
        if (!itens.length) {
            styleDataRow(sheet.addRow([]), ['Nenhum item solicitado no filtro.', '', '', '', '', ''], { muted: true });
        }
        itens.forEach((item, i) => {
            const recebidas = toNum(item.recebidas) ?? 0;
            const danificadas = toNum(item.danificadas) ?? 0;
            const taxa = recebidas > 0 ? danificadas / recebidas : 'Sem dados';
            styleDataRow(sheet.addRow([]), [
                item.nome,
                toNum(item.quantidade) ?? 0,
                toNum(item.pedidos) ?? 0,
                recebidas,
                danificadas,
                taxa
            ], {
                zebra: i % 2 === 1,
                formats: [null, '#,##0', '#,##0', '#,##0', '#,##0', '0.0%'],
                alignments: ['left', 'right', 'right', 'right', 'right', 'right'],
                wrapColumns: [0]
            });
        });
    }
    styleAccentRow(sheet.addRow([]), 6, 'Ranking por unidades pedidas, filtrado por data da solicitação e situação atual.');
    writeDemandRanking('Itens mais solicitados (com pelo menos uma unidade pedida)', report.itens ?? []);
    if (report.procura) {
        writeDemandRanking('Itens menos solicitados (com pelo menos uma unidade pedida)', report.procura.menos_solicitados);
        commitBlankRow(sheet);
        styleSectionRow(sheet.addRow([]), 6, 'Itens do acervo atual sem pedidos no filtro');
        styleTableHeader(sheet.addRow([]), ['Item', 'Unidades solicitadas', '', '', '', ''], ['left', 'right', 'left', 'left', 'left', 'left']);
        if (!report.procura.sem_solicitacao.length) {
            styleDataRow(sheet.addRow([]), ['Nenhum item do acervo com zero pedidos neste recorte.', '', '', '', '', ''], { muted: true, wrapColumns: [0] });
        }
        report.procura.sem_solicitacao.forEach((item, index) => {
            styleDataRow(sheet.addRow([]), [item.nome, 0, '', '', '', ''], { zebra: index % 2 === 1, formats: [null, '#,##0', null, null, null, null],
                alignments: ['left', 'right', 'left', 'left', 'left', 'left'], wrapColumns: [0] });
        });
    }

    commitBlankRow(sheet);
    styleSectionRow(sheet.addRow([]), 6, 'Usuários com pedidos no período');
    styleTableHeader(sheet.addRow([]), ['Usuário', 'E-mail', 'Pedidos', '', '', ''], ['left', 'left', 'right', 'left', 'left', 'left']);
    const usuarios = Array.isArray(report.usuarios) ? report.usuarios : [];
    if (usuarios.length === 0) {
        styleDataRow(sheet.addRow([]), ['Nenhum usuário com pedidos neste período.', '', '', '', '', ''], { muted: true });
    } else {
        usuarios.forEach((user, i) => {
            styleDataRow(sheet.addRow([]), [user.nome, user.email, toNum(user.pedidos) ?? 0, '', '', ''], {
                zebra: i % 2 === 1,
                formats: [null, null, '#,##0', null, null, null],
                alignments: ['left', 'left', 'right', 'left', 'left', 'left']
            });
        });
    }

    sheet.commit();
}

export async function writeReportXlsx(report, stream, meta = {}) {
    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
        stream,
        useStyles: true,
        useSharedStrings: false
    });
    workbook.creator = 'CHIP — IFFar Campus Frederico Westphalen';
    workbook.created = new Date();

    addSummarySheet(workbook, report, meta);
    addUsageSheet(workbook, report);
    addOrdersSheet(workbook, report);
    addItemsAndUsersSheet(workbook, report);

    await workbook.commit();
}

export async function reportToXlsxBuffer(report, meta = {}) {
    const stream = new PassThrough();
    const chunks = [];
    const done = new Promise((resolve, reject) => {
        stream.on('data', chunk => chunks.push(chunk));
        stream.on('end', () => resolve(Buffer.concat(chunks)));
        stream.on('error', reject);
    });
    await writeReportXlsx(report, stream, meta);
    return done;
}
