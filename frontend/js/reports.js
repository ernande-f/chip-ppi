import { apiRequest } from './api.js';
import { createListPager } from './list-pager.js';
import { renderHorizontalBarChart, renderProgressBar, renderStatusBarChart, renderTimeSeriesChart } from './report-charts.js';

const $ = id => document.getElementById(id);
const decimal = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });
const brasilia = 'America/Sao_Paulo';
const timestamp = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: brasilia });
const calendar = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: brasilia });
const DATE_MS = 86_400_000;
const ENDPOINT = '/api/gestao/relatorios';
const TABLE_PAGE_SIZE = 12;
const tables = new Map();

const num = value => value == null ? 'Sem dados' : decimal.format(value);
const pct = value => value == null ? 'Sem dados' : `${num(value)}%`;
const days = value => value == null ? 'Sem dados' : `${num(value)} dias`;
const date = value => value.split('-').reverse().join('/');
const period = value => `${date(value.inicio)} a ${date(value.fim)}`;
const normalize = text => text.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');

function renderRows(id, rows, emptyMessage) {
    const body = $(id);
    const fragment = document.createDocumentFragment();
    for (const values of rows) {
        const tr = document.createElement('tr');
        for (const value of values) {
            const td = document.createElement('td');
            td.textContent = value ?? 'Não registrado';
            tr.appendChild(td);
        }
        fragment.appendChild(tr);
    }
    if (!rows.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = body.closest('table').tHead.rows[0].cells.length;
        td.textContent = emptyMessage;
        tr.appendChild(td);
        fragment.appendChild(tr);
    }
    body.replaceChildren(fragment);
}

function setTable(id, key, rows, columns, emptyMessage = 'Nenhum registro no período e na situação selecionados.') {
    if (!tables.has(id)) {
        const search = $(`search${key}`);
        const count = $(`count${key}`);
        const label = $(id).closest('.report-table-wrap').getAttribute('aria-label');
        const table = { all: [], filtered: [], emptyMessage };
        const render = values => renderRows(id, values.map(row => row.cells), table.emptyMessage);
        const pager = createListPager(`Páginas de ${label}`, TABLE_PAGE_SIZE, render);
        $(`pager${key}`).replaceChildren(pager.controls);

        function searchRows() {
            const query = normalize(search?.value.trim() ?? '');
            table.filtered = query ? table.all.filter(row => row.text.includes(query)) : table.all;
            if (count) {
                const total = num(table.filtered.length);
                count.textContent = query ? `${total} de ${num(table.all.length)} registros`
                    : `${total} ${table.all.length === 1 ? 'registro' : 'registros'}`;
            }
            table.emptyMessage = query ? 'Nenhum resultado para esta busca.' : table.defaultEmpty;
            pager.setItems(table.filtered, 0);
        }

        search?.addEventListener('input', searchRows);
        table.update = (items, mapper, empty) => {
            table.defaultEmpty = empty;
            table.all = items.map(item => {
                const cells = mapper(item).map(value => value ?? 'Não registrado');
                return { cells, text: search ? normalize(cells.join(' ')) : '' };
            });
            searchRows();
        };
        table.print = () => render(table.filtered);
        table.restore = () => pager.setItems(table.filtered);
        tables.set(id, table);
    }
    tables.get(id).update(rows, columns, emptyMessage);
}

function renderMetrics(id, entries, kind = '') {
    const fragment = document.createDocumentFragment();
    for (const [label, value, detail, ...elements] of entries) {
        const item = document.createElement('div');
        item.className = kind === 'mini' ? 'report-mini-item' : `report-metric${kind === 'hero' ? ' report-hero-card' : ''}`;
        const title = document.createElement('dt');
        title.textContent = label;
        const content = document.createElement('dd');
        content.textContent = value;
        if (detail) {
            const description = document.createElement('small');
            description.textContent = detail;
            content.appendChild(description);
        }
        content.append(...elements.filter(Boolean));
        item.append(title, content);
        fragment.appendChild(item);
    }
    $(id).replaceChildren(fragment);
}

function badge(text, tone = 'neutral', className = 'kpi-badge') {
    const element = document.createElement('span');
    element.className = className;
    element.dataset.tone = tone;
    element.textContent = text;
    return element;
}

function variation(value, unit = '%') {
    if (value == null) return 'Sem base de comparação';
    if (value === 0) return 'Sem variação';
    const sign = value > 0 ? '▲ +' : '▼ −';
    return `${sign}${num(Math.abs(value))}${unit}`;
}

function deltaBadge(value, unit = '%', lowerIsBetter = false) {
    const tone = !value ? 'neutral' : (value < 0) === lowerIsBetter ? 'positive' : 'warning';
    const detail = value == null ? '' : ' ante o período anterior';
    return badge(variation(value, unit) + detail, tone, 'kpi-delta');
}

function renderOverview(report, onSelectStatus) {
    const { utilizacao, quantidades, comparativo = {}, operacao = {}, pontualidade = {} } = report;
    const usage = utilizacao.resumo;
    const cobertura = operacao.taxa_uso_acervo_percentual;
    const ativosComUso = usage.itens_acervo - usage.itens_sem_emprestimo;
    const atrasos = pontualidade.em_atraso_agora;
    const danos = quantidades.taxa_danos_percentual;
    const progress = document.createElement('div');
    progress.className = 'kpi-progress';
    if (cobertura != null) progress.appendChild(renderProgressBar(cobertura, `Cobertura do acervo ${pct(cobertura)}`));

    renderMetrics('reportHeroMetrics', [
        ['Empréstimos realizados', num(usage.emprestimos), `${num(usage.unidades_emprestadas)} unidades retiradas`,
            deltaBadge(comparativo.emprestimos?.delta_percentual)],
        ['Cobertura do acervo', pct(cobertura), `${num(ativosComUso)} de ${num(usage.itens_acervo)} itens do acervo atual tiveram retirada.`,
            cobertura == null ? null : progress,
            badge(`${num(usage.itens_totalmente_emprestados)} com chegada a 100% registrada`, usage.itens_totalmente_emprestados ? 'warning' : 'neutral')],
        ['Pontualidade nas devoluções', pct(pontualidade.taxa_pontualidade_percentual),
            `${num(pontualidade.no_prazo)} no prazo entre ${num(pontualidade.total_avaliados)} devoluções avaliadas.`,
            atrasos == null ? null : badge(`${num(atrasos)} ${atrasos === 1 ? 'atraso ativo' : 'atrasos ativos'} hoje`, atrasos ? 'warning' : 'neutral')],
        ['Taxa de danos', pct(danos), `${num(quantidades.danificadas)} de ${num(quantidades.recebidas)} unidades recebidas.`,
            deltaBadge(comparativo.taxa_danos_percentual?.delta_pontos, ' p.p.', true)]
    ], 'hero');

    const items = report.comparacao_itens ?? [];
    const activity = items.filter(row => row.unidades_solicitadas || row.unidades_emprestadas);
    renderHorizontalBarChart($('chartItemComparison'), activity.slice(0, 6).map(row => ({
        label: row.nome, value: row.unidades_solicitadas, comparison: row.unidades_emprestadas
    })), {
        title: 'Seis itens com maior volume de procura ou uso, na mesma escala de unidades',
        unitLabel: 'Pedidas', comparisonLabel: 'Retiradas',
        emptyMessage: 'Nenhuma unidade pedida ou retirada no período para mostrar no gráfico.'
    });
    setTable('reportComparisonItems', 'Comparison', items, row => [
        row.nome, row.no_acervo_atual ? 'Atual' : 'Arquivado', num(row.pedidos_solicitados),
        num(row.unidades_solicitadas), num(row.unidades_emprestadas), num(row.ocorrencias_100_percentual)
    ]);

    const series = report.serie_temporal ?? { pontos: [] };
    const sampling = series.granularidade === 'semana' ? 'Dados semanais' : 'Dados diários';
    const extra = series.pontos.length > 45 ? ' O gráfico agrupa semanas em intervalos maiores. A tabela mantém cada semana.' : '';
    $('reportSeriesSubtitle').textContent = `${sampling}. Pedidos por solicitação e situação atual. Retiradas e devoluções completas pela data efetiva, em todas as situações com movimento.${extra}`;
    renderTimeSeriesChart($('chartTimeSeries'), series);
    setTable('reportTimeSeriesBody', 'Series', series.pontos, row => [
        row.inicio === row.fim ? date(row.inicio) : period(row),
        num(row.pedidos_solicitados), num(row.retiradas), num(row.devolucoes), num(row.unidades_retiradas)
    ]);

    renderStatusBarChart($('chartStatuses'), report.status, { activeStatus: report.situacao, onSelectStatus });
    renderRows('reportStatuses', report.status.map(row => [row.status, num(row.total)]), 'Nenhuma situação cadastrada.');

    renderMetrics('reportOperationalMetrics', [
        ['Tempo até a aprovação', days(operacao.tempo_medio_aprovacao_dias)],
        ['Tempo da aprovação à retirada', days(operacao.tempo_medio_retirada_dias)],
        ['Taxa de conclusão', pct(operacao.taxa_conclusao_percentual), 'Pedidos totalmente devolvidos.'],
        ['Taxa de perda', pct(operacao.taxa_perda_percentual), `${num(operacao.pedidos_perdidos)} negados, cancelados ou expirados.`]
    ], 'mini');

    const categories = report.categorias ?? [];
    renderHorizontalBarChart($('chartCategories'), categories.slice(0, 6).map(row => ({
        label: row.nome, value: row.unidades_solicitadas, comparison: row.unidades_emprestadas
    })), { title: 'Procura e uso por categoria', unitLabel: 'Pedidas', comparisonLabel: 'Retiradas' });
    setTable('reportCategories', 'Categories', categories, row => [
        row.nome, num(row.unidades_solicitadas), num(row.unidades_emprestadas), num(row.emprestimos), num(row.itens_distintos)
    ]);

    $('reportPreviousPeriod').textContent = comparativo.periodo_anterior
        ? `Período anterior de mesma duração: ${period(comparativo.periodo_anterior)}.` : 'Período anterior indisponível.';
    const comparisons = [
        ['Pedidos', comparativo.pedidos, num],
        ['Pedidos concluídos', comparativo.concluidos, num],
        ['Empréstimos', comparativo.emprestimos, num],
        ['Unidades retiradas', comparativo.unidades_emprestadas, num],
        ['Itens com chegada a 100% registrada', comparativo.itens_totalmente_emprestados, num],
        ['Taxa de danos', comparativo.taxa_danos_percentual, pct, ' p.p.'],
        ['Tempo médio de empréstimo', comparativo.tempo_medio_emprestimo_dias, days]
    ].filter(([, value]) => value);
    renderRows('reportComparisonBody', comparisons.map(([label, value, format, unit]) => [
        label, format(value.atual), format(value.anterior), variation(unit ? value.delta_pontos : value.delta_percentual, unit)
    ]), 'Comparativo indisponível.');
}

function renderUsageRanking(report) {
    const mostBorrowed = $('rankMostBtn').getAttribute('aria-pressed') === 'true';
    const borrowed = mostBorrowed ? report.utilizacao.emprestados : report.utilizacao.menos_emprestados;
    const label = mostBorrowed ? 'Itens mais emprestados' : 'Itens menos emprestados';
    renderHorizontalBarChart($('chartRankingItems'), borrowed.slice(0, 8).map(row => ({ label: row.nome, value: row.quantidade })),
        { title: label, unitLabel: 'Unidades retiradas', emptyMessage: 'Nenhum item retirado no período.' });
    setTable('reportRankingItems', 'Ranking', borrowed, row => [row.nome, num(row.quantidade), num(row.pedidos)],
        'Nenhum item retirado no período.');
}

function renderDemandRanking(report) {
    const demand = document.querySelector('[data-demand][aria-pressed="true"]').dataset.demand;
    const requested = demand === 'most' ? report.itens : demand === 'least' ? report.procura?.menos_solicitados ?? []
        : report.procura?.sem_solicitacao ?? [];
    $('chartDemandItems').hidden = demand === 'none';
    if (demand !== 'none') {
        renderHorizontalBarChart($('chartDemandItems'), requested.slice(0, 8).map(row => ({ label: row.nome, value: row.quantidade })),
            { title: demand === 'most' ? 'Itens mais pedidos' : 'Itens menos pedidos', unitLabel: 'Unidades pedidas', tone: 'secondary' });
    }
    setTable('reportItems', 'Items', requested, row => [
        row.nome, num(row.quantidade ?? 0), num(row.pedidos ?? 0), num(row.recebidas ?? 0), num(row.danificadas ?? 0)
    ], demand === 'none' ? 'Nenhum item do acervo atual com zero pedidos neste filtro.' : 'Nenhum item solicitado no filtro.');
}

function renderDetails(report) {
    const { resumo, quantidades, utilizacao: usage, pontualidade = {} } = report;
    const usageSummary = usage.resumo;
    renderMetrics('reportUsageMetrics', [
        ['Empréstimos realizados', num(usageSummary.emprestimos)],
        ['Unidades emprestadas', num(usageSummary.unidades_emprestadas)],
        ['Itens diferentes emprestados', num(usageSummary.itens_emprestados), 'Inclui itens arquivados após a retirada.'],
        ['Itens no acervo atual', num(usageSummary.itens_acervo)],
        ['Itens sem empréstimos', num(usageSummary.itens_sem_emprestimo)],
        ['Itens que chegaram a 100%', num(usageSummary.itens_totalmente_emprestados)]
    ]);
    const tracking = usage.acompanhamento_desde
        ? `Histórico disponível desde ${timestamp.format(new Date(usage.acompanhamento_desde))}. A contagem começa na primeira mudança registrada após o estado inicial.`
        : 'Ainda não há registros no histórico de utilização do estoque.';
    $('reportTrackingCoverage').textContent = tracking;
    $('reportComparisonTracking').textContent = tracking;
    setTable('reportFullUsage', 'FullUsage', usage.totalmente_emprestados, row => [
        row.nome, num(row.unidades), timestamp.format(new Date(row.primeiro_registro)),
        timestamp.format(new Date(row.ultimo_registro)), num(row.registros)
    ], 'Nenhuma chegada a 100% do estoque emprestado foi registrada no período.');
    setTable('reportUnusedItems', 'Unused', usage.sem_emprestimo, row => [row.nome, num(row.disponiveis)],
        'Nenhum item do acervo atual ficou sem empréstimo no período.');

    renderMetrics('reportMetrics', [
        ['Pedidos no período', num(resumo.total_pedidos)],
        ['Pedidos concluídos', num(resumo.pedidos_concluidos)],
        ['Usuários com pedidos', num(resumo.usuarios_ativos)],
        ['Unidades solicitadas', num(quantidades.solicitadas)],
        ['Unidades recebidas', num(quantidades.recebidas), 'Inclui unidades danificadas e devoluções parciais.'],
        ['Unidades danificadas', num(quantidades.danificadas)],
        ['Taxa de danos', pct(quantidades.taxa_danos_percentual), 'Unidades danificadas sobre unidades recebidas.'],
        ['Tempo médio de empréstimo', days(resumo.tempo_medio_emprestimo_dias), 'Da retirada à devolução completa.']
    ]);
    renderMetrics('reportPunctualityMetrics', [
        ['Devoluções no prazo', num(pontualidade.no_prazo)],
        ['Devoluções com atraso', num(pontualidade.com_atraso)],
        ['Taxa de pontualidade', pct(pontualidade.taxa_pontualidade_percentual)],
        ['Atraso médio das devoluções atrasadas', days(pontualidade.atraso_medio_dias)],
        ['Em atraso hoje', num(pontualidade.em_atraso_agora), 'Todos os empréstimos em aberto.'],
        ['Renovações solicitadas', num(pontualidade.renovacoes_solicitadas), 'Pela data da solicitação da renovação, em todas as situações.'],
        ['Renovações aprovadas', num(pontualidade.renovacoes_aprovadas)],
        ['Renovações pendentes', num(pontualidade.renovacoes_pendentes)],
        ['Renovações negadas', num(pontualidade.renovacoes_negadas)]
    ], 'mini');
    setTable('reportOrders', 'Orders', report.pedidos, row => [
        `#${row.id_pedido}`, date(row.data_pedido), row.usuario_nome, row.status, num(row.quantidade),
        row.data_retirada ? date(row.data_retirada) : 'Não realizada',
        row.data_devolucao ? date(row.data_devolucao) : 'Não concluída'
    ]);
    setTable('reportUsers', 'Users', report.usuarios, row => [row.nome, row.email, num(row.pedidos)]);
    renderHorizontalBarChart($('chartTopUsers'), report.usuarios.slice(0, 8).map(row => ({ label: row.nome, value: row.pedidos })),
        { title: 'Usuários com mais pedidos', unitLabel: 'Pedidos' });
}

function setupTabs() {
    const tabs = [...document.querySelectorAll('[data-tab]')];
    function select(tab, updateHash = false) {
        for (const button of tabs) {
            const active = button === tab;
            button.setAttribute('aria-selected', String(active));
            button.tabIndex = active ? 0 : -1;
            $(button.getAttribute('aria-controls')).hidden = !active;
        }
        const hash = `#${tab.dataset.tab}`;
        if (updateHash && location.hash !== hash) history.pushState(null, '', hash);
    }
    function selectFromHash() {
        const active = tabs.find(tab => `#${tab.dataset.tab}` === location.hash) ?? tabs[0];
        const focused = document.activeElement;
        const previousPanel = focused?.closest('.report-panel');
        select(active);
        if (previousPanel?.hidden || (tabs.includes(focused) && focused !== active)) active.focus();
    }
    tabs.forEach((tab, index) => {
        tab.addEventListener('click', () => select(tab, true));
        tab.addEventListener('keydown', event => {
            const next = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length,
                Home: 0, End: tabs.length - 1 }[event.key];
            if (next === undefined) return;
            event.preventDefault();
            select(tabs[next], true);
            tabs[next].focus();
        });
    });
    for (const link of document.querySelectorAll('[data-tab-link]')) {
        link.addEventListener('click', event => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            select(tabs.find(tab => tab.dataset.tab === link.dataset.tabLink), true);
            $(link.dataset.focus).focus();
        });
    }
    window.addEventListener('hashchange', selectFromHash);
    selectFromHash();
}

function setupExportMenu(getAppliedFilters) {
    const menu = $('reportExportMenu');
    const trigger = $('reportExportTrigger');
    const list = $('reportExportList');
    const message = $('reportExportMessage');
    const items = [...list.querySelectorAll('[data-export-format]')];
    let exporting = false;

    function open(index = 0) {
        if (exporting) return;
        list.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        items[index].focus();
    }
    function close(refocus = false) {
        list.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
        if (refocus) trigger.focus();
    }
    trigger.addEventListener('click', () => list.hidden ? open() : close(true));
    trigger.addEventListener('keydown', event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        open(event.key === 'ArrowDown' ? 0 : items.length - 1);
    });
    list.addEventListener('keydown', event => {
        const index = items.indexOf(document.activeElement);
        const next = { ArrowDown: (index + 1) % items.length, ArrowUp: (index + items.length - 1) % items.length,
            Home: 0, End: items.length - 1 }[event.key];
        if (next !== undefined) {
            event.preventDefault();
            items[next].focus();
        } else if (event.key === 'Escape') {
            event.preventDefault();
            close(true);
        }
    });
    menu.addEventListener('focusout', event => {
        if (!menu.contains(event.relatedTarget)) close();
    });
    document.addEventListener('pointerdown', event => {
        if (!menu.contains(event.target)) close();
    });

    for (const item of items) {
        item.addEventListener('click', async () => {
            const applied = getAppliedFilters();
            close(true);
            if (!applied || exporting) return;
            exporting = true;
            trigger.setAttribute('aria-disabled', 'true');
            message.hidden = false;
            message.dataset.error = 'false';
            message.textContent = 'Preparando exportação…';
            const { exportFormat: format, exportMode } = item.dataset;
            const query = new URLSearchParams(applied);
            if (exportMode) query.set('modo', exportMode);
            try {
                const response = await fetch(`${ENDPOINT}/exportar.${format}?${query}`, { credentials: 'same-origin' });
                if (!response.ok) {
                    const data = await response.json().catch(() => ({}));
                    throw new Error(data.message || 'Não foi possível exportar o relatório. Tente novamente.');
                }
                const file = URL.createObjectURL(await response.blob());
                const link = document.createElement('a');
                link.href = file;
                link.download = response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1]
                    ?? `CHIP-relatorio-${applied.inicio}-${applied.fim}.${format}`;
                document.body.appendChild(link);
                link.click();
                link.remove();
                setTimeout(() => URL.revokeObjectURL(file), 30000);
                message.textContent = `Download iniciado. ${item.textContent} · ${period(applied)}.`;
            } catch (error) {
                message.dataset.error = 'true';
                message.textContent = error.message;
            } finally {
                exporting = false;
                trigger.removeAttribute('aria-disabled');
            }
        });
    }
}

document.addEventListener('DOMContentLoaded', () => {
    const form = $('reportFilters');
    const start = $('reportStart');
    const end = $('reportEnd');
    const status = $('reportStatus');
    const message = $('reportMessage');
    const content = $('reportContent');
    const clear = $('reportClearStatusFilter');
    const presets = [...form.querySelectorAll('[data-preset]')];
    let report;
    let request;

    setupTabs();
    setupExportMenu(() => report && { ...report.periodo, status: report.situacao });

    function setPreset(name) {
        for (const button of presets) button.setAttribute('aria-pressed', String(button.dataset.preset === name));
    }
    function fillDates(length) {
        const today = Date.parse(`${calendar.format(new Date())}T00:00:00Z`);
        start.value = new Date(today - (length - 1) * DATE_MS).toISOString().slice(0, 10);
        end.value = new Date(today).toISOString().slice(0, 10);
    }

    function filterFromChart(value) {
        if (!report) return;
        const selected = value === report.situacao ? '' : value;
        start.value = report.periodo.inicio;
        end.value = report.periodo.fim;
        status.value = selected;
        setPreset(report.preset);
        void loadReport(new URLSearchParams(new FormData(form)), report.preset);
    }

    async function loadReport(filters, preset) {
        request?.abort();
        const controller = new AbortController();
        request = controller;
        content.setAttribute('aria-busy', 'true');
        message.dataset.error = 'false';
        message.textContent = 'Gerando relatório…';
        try {
            const { relatorio } = await apiRequest(`${ENDPOINT}${filters ? `?${filters}` : ''}`, { signal: controller.signal });
            if (controller.signal.aborted) return;
            const focused = document.activeElement;
            const refreshChartFocus = $('chartStatuses').contains(focused);
            const refreshClearFocus = focused === clear && !relatorio.situacao;
            renderOverview(relatorio, filterFromChart);
            renderDetails(relatorio);
            renderUsageRanking(relatorio);
            renderDemandRanking(relatorio);
            report = { ...relatorio, preset };
            if (!filters && presets.find(button => button.dataset.preset === preset)?.getAttribute('aria-pressed') === 'true') {
                start.value = report.periodo.inicio;
                end.value = report.periodo.fim;
            }
            $('reportPeriod').textContent = `Período de ${period(report.periodo)} · ${report.situacao || 'Todas as situações'}`;
            $('reportActiveFilterLabel').textContent = `Situação selecionada: ${report.situacao}`;
            $('reportActiveFilter').hidden = !report.situacao;
            content.hidden = false;
            $('reportExportTrigger').disabled = false;
            if (refreshClearFocus) status.focus();
            if (refreshChartFocus) {
                (document.querySelector('.status-filter-chip[aria-pressed="true"]') ?? $('reportStatusHeading')).focus({ preventScroll: true });
            }
            const total = report.resumo.total_pedidos;
            message.textContent = total ? `${num(total)} ${total === 1 ? 'pedido' : 'pedidos'} no relatório.`
                : 'Nenhum pedido no período e na situação selecionados.';
        } catch (error) {
            if (controller.signal.aborted) return;
            message.dataset.error = 'true';
            message.textContent = report ? `${error.message} O painel exibe o último filtro aplicado.` : error.message;
        } finally {
            if (request === controller) content.setAttribute('aria-busy', 'false');
        }
    }

    for (const button of presets) {
        button.addEventListener('click', () => {
            const name = button.dataset.preset;
            setPreset(name);
            if (name === 'custom') start.focus();
            else {
                fillDates(Number(name));
                form.requestSubmit();
            }
        });
    }
    for (const field of [start, end]) {
        field.addEventListener('input', () => setPreset('custom'));
    }
    form.addEventListener('submit', event => {
        event.preventDefault();
        if (start.value > end.value) {
            message.dataset.error = 'true';
            message.textContent = 'A data inicial deve ser anterior ou igual à data final.';
            start.focus();
            return;
        }
        const preset = presets.find(button => button.getAttribute('aria-pressed') === 'true').dataset.preset;
        void loadReport(new URLSearchParams(new FormData(form)), preset);
    });
    clear.addEventListener('click', () => filterFromChart(''));
    for (const [attribute, renderRanking] of [['data-rank', renderUsageRanking], ['data-demand', renderDemandRanking]]) {
        const buttons = [...document.querySelectorAll(`[${attribute}]`)];
        for (const button of buttons) {
            button.addEventListener('click', () => {
                for (const candidate of buttons) candidate.setAttribute('aria-pressed', String(candidate === button));
                if (report) renderRanking(report);
            });
        }
    }

    let printDetails;
    window.addEventListener('beforeprint', () => {
        if (!report || printDetails) return;
        printDetails = [...content.querySelectorAll('.report-data-details:not([open])')];
        for (const details of printDetails) details.open = true;
        for (const table of tables.values()) table.print();
    });
    window.addEventListener('afterprint', () => {
        if (!printDetails) return;
        for (const details of printDetails) details.open = false;
        for (const table of tables.values()) table.restore();
        printDetails = null;
    });

    fillDates(30);
    void loadReport(null, '30');
});
