import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import express from 'express';
import ExcelJS from 'exceljs';
import postgres from 'postgres';
import { chromium } from 'playwright';

const adminUrl = process.env.TEST_DATABASE_URL;
const artifacts = process.env.TEST_REPORT_ARTIFACT_DIR;
if (!adminUrl || !['localhost', '127.0.0.1'].includes(new URL(adminUrl).hostname)) {
    throw new Error('Defina TEST_DATABASE_URL para um PostgreSQL local de testes com permissão de criar bancos.');
}
const admin = postgres(adminUrl, { max: 1, onnotice() {} });
const name = `chip_reports_${randomUUID().replaceAll('-', '')}`;
const url = new URL(adminUrl);
url.pathname = `/${name}`;
let created = false, db, server, browser;
try {
    await admin`CREATE DATABASE ${admin(name)}`;
    created = true;
    process.env.DATABASE_URL = url.href;
    process.env.APP_SESSION_SECRET = 'report-regression-secret-at-least-32-characters';
    db = (await import('../backend/db.js')).default;
    const setup = await db.reserve();
    try {
        await setup.unsafe(await readFile(new URL('../database/schema.sql', import.meta.url), 'utf8'));
        const migrations = await readdir(new URL('../database/migrations/', import.meta.url));
        const established = ['google_login.sql', 'reservations.sql', 'google_only.sql', 'indexes.sql', 'session_version.sql', 'pickup_deadline.sql', 'return_conditions.sql'];
        for (const file of [...established, ...migrations.filter(file => file.endsWith('.sql') && !established.includes(file)).sort()]) {
            await setup.unsafe(await readFile(new URL(`../database/migrations/${file}`, import.meta.url), 'utf8'));
        }
    } finally { setup.release(); }
    const { getReport } = await import('../backend/services/reportService.js');
    const { createSessionToken } = await import('../backend/services/sessionAuth.js');
    const router = (await import('../backend/routes/reports.js')).default;
    async function user(level, nome, email) {
        const [row] = await db`INSERT INTO usuario (nome, email, nivel_acesso, google_sub, auth_user_id)
            VALUES (${nome}, ${email}, ${level}, ${randomUUID()}, ${randomUUID()}) RETURNING *`;
        return row;
    }
    const student = await user(0, '=2+2', 'student@aluno.iffar.edu.br');
    const other = await user(0, 'Usuário com nome extenso para verificar o relatório', 'other@aluno.iffar.edu.br');
    const tech = await user(1, 'Técnico', 'tech@iffarroupilha.edu.br');
    const manager = await user(2, 'Administrador', 'admin@iffarroupilha.edu.br');
    const [product] = await db`INSERT INTO produto (nome, estoque_total, id_statusproduto)
        SELECT '+SUM(1;1)', 20, id_statusproduto FROM status_produto LIMIT 1 RETURNING *`;
    async function order(owner, date, status, quantity, returned = 0, damaged = 0, pickup = null, completed = null, item = product) {
        const [row] = await db`INSERT INTO pedido (id_usuario, data_pedido, id_status, data_retirada, data_devolucao)
            SELECT ${owner.id_usuario}, ${date}, id_status, ${pickup}, ${completed} FROM status_pedido WHERE descricao_status = ${status} RETURNING *`;
        await db`INSERT INTO contem_lista (id_pedido, id_produto, qnt_solicitada, qnt_devolvida, qnt_danificada)
            VALUES (${row.id_pedido}, ${item.id_produto}, ${quantity}, ${returned}, ${damaged})`;
        return row;
    }
    await order(student, '2026-09-30', 'Devolvido', 2, 2, 0, '2026-10-01', '2026-10-02');
    const renewed = await order(student, '2026-10-01', 'Devolvido', 4, 4, 1, '2026-10-02', '2026-10-09');
    await order(student, '2026-10-15', 'Retirado', 3, 1, 1, '2026-10-16');
    const late = await order(other, '2026-10-31', 'Devolvido', 2, 2, 0, '2026-10-31', '2026-11-02');
    const cancelled = await order(student, '2026-10-20', 'Cancelado', 2);
    await order(other, '2026-11-01', 'Pendente', 10);
    await db`UPDATE pedido SET duracao_dias = 5, data_aprovacao = data_pedido WHERE id_pedido = ${renewed.id_pedido}`;
    await db`UPDATE pedido SET duracao_dias = 1, data_aprovacao = data_pedido WHERE id_pedido = ${late.id_pedido}`;
    for (const [orderId, date, requestedAt, status] of [
        [renewed.id_pedido, '2026-10-09', '2026-10-05', 'Aprovada'],
        [late.id_pedido, '2026-11-05', '2026-10-31', 'Negada']
    ]) {
        const [renewal] = await db`INSERT INTO renovacao (data_estendida, data_solicitacao, status)
            VALUES (${date}, ${requestedAt}, ${status}) RETURNING id_renovacao`;
        await db`INSERT INTO renovacao_pedido (id_renovacao, id_pedido) VALUES (${renewal.id_renovacao}, ${orderId})`;
    }
    const filters = { inicio: '2026-10-01', fim: '2026-10-31' };
    const report = await getReport(filters);
    assert.deepEqual(report.resumo, { total_pedidos: 4, pedidos_concluidos: 2, usuarios_ativos: 2, tempo_medio_emprestimo_dias: 4.5 });
    assert.deepEqual(report.quantidades, { solicitadas: 11, recebidas: 7, danificadas: 2, taxa_danos_percentual: 28.57 });
    assert.equal(report.status.reduce((n, row) => n + row.total, 0), report.pedidos.length);
    assert.equal(report.itens[0].quantidade, 11);
    assert.equal(report.usuarios[0].pedidos, 3);
    assert.deepEqual(report.comparativo.periodo_anterior, { inicio: '2026-08-31', fim: '2026-09-30', dias: 31 });
    assert.deepEqual(report.comparativo.pedidos, { atual: 4, anterior: 1, delta_percentual: 300 });
    assert.equal(report.comparativo.emprestimos.delta_percentual, null);
    assert.equal(report.comparativo.taxa_danos_percentual.delta_pontos, 28.57);
    assert.equal(report.serie_temporal.granularidade, 'dia');
    assert.equal(report.serie_temporal.pontos.length, 31);
    assert.deepEqual(report.serie_temporal.pontos[0], {
        inicio: '2026-10-01', fim: '2026-10-01', label: '01/10', pedidos_solicitados: 1, retiradas: 1, devolucoes: 0, unidades_retiradas: 2
    });
    assert.equal(report.serie_temporal.pontos[2].pedidos_solicitados, 0);
    assert.equal(report.serie_temporal.pontos[2].retiradas, 0);
    const weekly = (await getReport({ inicio: '2026-09-01', fim: '2026-10-31' })).serie_temporal;
    assert.equal(weekly.granularidade, 'semana');
    assert.equal(weekly.pontos.length, 9);
    assert.deepEqual(weekly.pontos.map(({ inicio, fim }) => [inicio, fim]), [
        ['2026-09-01', '2026-09-07'], ['2026-09-08', '2026-09-14'], ['2026-09-15', '2026-09-21'],
        ['2026-09-22', '2026-09-28'], ['2026-09-29', '2026-10-05'], ['2026-10-06', '2026-10-12'],
        ['2026-10-13', '2026-10-19'], ['2026-10-20', '2026-10-26'], ['2026-10-27', '2026-10-31']
    ]);
    assert.equal(weekly.pontos[4].retiradas, 2);
    const [active] = await db`SELECT current_date > '2026-10-31'::date AS overdue`;
    assert.deepEqual(report.pontualidade, {
        no_prazo: 1, com_atraso: 1, total_avaliados: 2, taxa_pontualidade_percentual: 50,
        atraso_medio_dias: 1, em_atraso_agora: Number(active.overdue),
        renovacoes_solicitadas: 2, renovacoes_aprovadas: 1, renovacoes_negadas: 1, renovacoes_pendentes: 0
    });
    assert.deepEqual(report.operacao, {
        taxa_uso_acervo_percentual: 100, tempo_medio_aprovacao_dias: 0, tempo_medio_retirada_dias: 0.5,
        taxa_conclusao_percentual: 50, taxa_perda_percentual: 25, pedidos_perdidos: 1
    });
    assert.equal((await getReport({ inicio: filters.inicio, fim: filters.inicio })).resumo.total_pedidos, 1);
    assert.equal((await getReport({ ...filters, status: 'Devolvido' })).resumo.total_pedidos, 2);
    const empty = await getReport({ inicio: '2030-01-01', fim: '2030-01-01' });
    assert.equal(empty.resumo.total_pedidos, 0);
    assert.equal(empty.resumo.tempo_medio_emprestimo_dias, null);
    assert.equal(empty.quantidades.taxa_danos_percentual, null);
    const [defaultPeriod] = await db`SELECT to_char(current_date - 29, 'YYYY-MM-DD') inicio, to_char(current_date, 'YYYY-MM-DD') fim`;
    assert.deepEqual((await getReport()).periodo, { inicio: defaultPeriod.inicio, fim: defaultPeriod.fim });

    async function item(nome, stock = 1, archived = false) {
        const [row] = await db`INSERT INTO produto (nome, estoque_total, id_statusproduto)
            SELECT ${nome}, ${stock}, id_statusproduto FROM status_produto
            WHERE status_produto = ${archived ? 'Arquivado' : 'Disponível'} RETURNING *`;
        return row;
    }
    const pickedInPeriod = await item('Retirado após a solicitação de setembro', 5);
    const neverRequested = await item('Nunca solicitado', 4);
    const reservedOnly = await item('Somente reservado', 0);
    const cancelledOnly = await item('Somente cancelado', 2);
    const pickedOutside = await item('Retirado fora do período', 9);
    const archived = await item('Arquivado sem empréstimo', 2, true);
    const archivedBorrowed = await item('Arquivado após o empréstimo', 0, true);
    const initialFull = await item('@100% na observação inicial', 0);
    const fullOutside = await item('100% alcançado fora do período', 0);
    const emptyStock = await item('Estoque vazio sem empréstimo', 0);
    await order(other, '2026-09-25', 'Devolvido', 5, 5, 0, '2026-10-10', '2026-10-11', pickedInPeriod);
    await order(student, '2026-09-25', 'Pendente', 4, 0, 0, null, null, reservedOnly);
    await order(student, '2026-09-25', 'Cancelado', 2, 0, 0, null, null, cancelledOnly);
    await order(other, '2026-09-20', 'Devolvido', 9, 9, 0, '2026-09-20', '2026-09-21', pickedOutside);
    await order(other, '2026-09-20', 'Devolvido', 4, 4, 0, '2026-10-20', '2026-10-21', archivedBorrowed);
    async function snapshot(item, at, available, reserved, loaned, origin = 'retirada') {
        await db`INSERT INTO historico_uso_estoque (id_produto, registrado_em, disponiveis, reservadas, emprestadas, origem)
            VALUES (${item.id_produto}, ${at}, ${available}, ${reserved}, ${loaned}, ${origin})`;
    }
    await snapshot(product, '2026-10-01T02:59:59.999Z', 20, 0, 0, 'inicio');
    await snapshot(product, '2026-10-01T03:00:00.000Z', 0, 0, 20);
    await snapshot(product, '2026-10-05T03:00:00.000Z', 0, 0, 20);
    await snapshot(product, '2026-10-20T03:00:00.000Z', 5, 0, 15, 'devolucao');
    await snapshot(product, '2026-11-01T02:59:59.999Z', 0, 0, 20);
    await snapshot(product, '2026-11-01T03:00:00.000Z', 0, 0, 20);
    await snapshot(initialFull, '2026-10-10T03:00:00.000Z', 0, 0, 3, 'inicio');
    await snapshot(initialFull, '2026-10-11T03:00:00.000Z', 0, 0, 3);
    await snapshot(initialFull, '2026-10-12T03:00:00.000Z', 1, 0, 2, 'devolucao');
    await snapshot(initialFull, '2026-10-13T03:00:00.000Z', 0, 0, 3);
    await snapshot(fullOutside, '2026-10-01T02:59:59.999Z', 0, 0, 4, 'inicio');
    await snapshot(fullOutside, '2026-10-02T03:00:00.000Z', 0, 0, 4);
    await snapshot(fullOutside, '2026-10-31T03:00:00.000Z', 1, 0, 3, 'devolucao');
    await snapshot(fullOutside, '2026-11-01T03:00:00.000Z', 0, 0, 4);
    await snapshot(reservedOnly, '2026-10-02T03:00:00.000Z', 0, 4, 0, 'reserva');
    await snapshot(reservedOnly, '2026-10-03T03:00:00.000Z', 0, 1, 3);
    await snapshot(emptyStock, '2026-10-02T03:00:00.000Z', 0, 0, 0, 'inicio');

    const usageReport = await getReport(filters);
    assert.deepEqual(usageReport.resumo, report.resumo, 'Retiradas de pedidos antigos não alteram as métricas por data da solicitação.');
    assert.deepEqual(usageReport.quantidades, report.quantidades);
    const usage = usageReport.utilizacao;
    assert.equal(new Date(usage.acompanhamento_desde).toISOString(), '2026-10-01T02:59:59.999Z');
    assert.deepEqual(usage.resumo, {
        emprestimos: 6, unidades_emprestadas: 20, itens_emprestados: 3,
        itens_acervo: 9, itens_sem_emprestimo: 7, itens_totalmente_emprestados: 2
    });
    const entry = (rows, item) => rows.find(row => String(row.id_produto) === String(item.id_produto));
    assert.equal(entry(usage.emprestados, product).quantidade, 11);
    assert.equal(entry(usage.emprestados, product).pedidos, 4);
    assert.equal(entry(usage.emprestados, pickedInPeriod).quantidade, 5);
    assert.equal(entry(usage.emprestados, archivedBorrowed).quantidade, 4, 'Arquivar o produto não apaga empréstimos anteriores.');
    assert.deepEqual(usage.menos_emprestados, [...usage.emprestados].reverse(), 'Menos emprestados usa as mesmas retiradas, em ordem crescente de unidades.');
    assert.deepEqual(usage.menos_emprestados.map(row => row.quantidade), [4, 5, 11]);
    assert.equal(entry(usage.menos_emprestados, neverRequested), undefined);
    assert.equal(entry(usage.menos_emprestados, reservedOnly), undefined);
    assert.ok(usage.menos_emprestados.every(row => row.quantidade > 0));
    assert.equal(entry(usage.sem_emprestimo, pickedInPeriod), undefined);
    assert.equal(entry(usage.sem_emprestimo, archived), undefined);
    assert.equal(entry(usage.sem_emprestimo, archivedBorrowed), undefined);
    for (const unused of [neverRequested, reservedOnly, cancelledOnly, pickedOutside, initialFull, fullOutside, emptyStock]) {
        assert.ok(entry(usage.sem_emprestimo, unused), `${unused.nome} precisa aparecer sem retirada no período.`);
    }
    assert.equal(entry(usage.sem_emprestimo, neverRequested).disponiveis, 4);
    const full = entry(usage.totalmente_emprestados, product);
    assert.equal(full.registros, 2, 'Snapshots repetidos não representam novas entradas em 100%.');
    assert.equal(full.unidades, 20);
    assert.equal(new Date(full.primeiro_registro).toISOString(), '2026-10-01T03:00:00.000Z');
    assert.equal(new Date(full.ultimo_registro).toISOString(), '2026-11-01T02:59:59.999Z');
    assert.equal(entry(usage.totalmente_emprestados, initialFull).registros, 1);
    assert.equal(new Date(entry(usage.totalmente_emprestados, initialFull).primeiro_registro).toISOString(), '2026-10-13T03:00:00.000Z');
    const baselineOnly = (await getReport({ inicio: '2026-10-10', fim: '2026-10-11' })).utilizacao;
    assert.equal(entry(baselineOnly.totalmente_emprestados, initialFull), undefined, 'Baseline e continuidade não comprovam chegada a 100% no período.');
    for (const excluded of [fullOutside, reservedOnly, emptyStock]) assert.equal(entry(usage.totalmente_emprestados, excluded), undefined);
    assert.deepEqual((await getReport({ ...filters, status: 'Pendente' })).utilizacao, usage, 'Situação atual filtra pedidos, não o uso físico do acervo.');
    const beforeTracking = (await getReport({ inicio: '2026-09-01', fim: '2026-09-30' })).utilizacao;
    assert.equal(beforeTracking.totalmente_emprestados.length, 0);
    const startDay = (await getReport({ inicio: filters.inicio, fim: filters.inicio })).utilizacao;
    assert.equal(entry(startDay.totalmente_emprestados, product).registros, 1);
    assert.equal(entry(startDay.totalmente_emprestados, fullOutside), undefined);
    const endDay = (await getReport({ inicio: filters.fim, fim: filters.fim })).utilizacao;
    assert.equal(entry(endDay.totalmente_emprestados, product).registros, 1);
    assert.equal(entry(endDay.totalmente_emprestados, fullOutside), undefined);
    const emptyUsage = (await getReport({ inicio: '2030-01-01', fim: '2030-01-01' })).utilizacao;
    assert.equal(emptyUsage.resumo.emprestimos, 0);
    assert.equal(emptyUsage.resumo.unidades_emprestadas, 0);
    assert.equal(emptyUsage.totalmente_emprestados.length, 0);
    assert.equal(emptyUsage.sem_emprestimo.length, 9);
    assert.deepEqual(emptyUsage.menos_emprestados, []);
    await db`UPDATE contem_lista SET qnt_solicitada = 5, qnt_devolvida = 5 WHERE id_produto = ${archivedBorrowed.id_produto}`;
    const tiedNames = (await getReport(filters)).utilizacao.menos_emprestados;
    assert.deepEqual(tiedNames.map(row => String(row.id_produto)), [archivedBorrowed, pickedInPeriod, product].map(row => String(row.id_produto)), 'Empate de quantidade usa nome crescente.');
    await db`UPDATE produto SET nome = ${pickedInPeriod.nome} WHERE id_produto = ${archivedBorrowed.id_produto}`;
    const tiedIds = (await getReport(filters)).utilizacao.menos_emprestados;
    assert.deepEqual(tiedIds.map(row => String(row.id_produto)), [pickedInPeriod, archivedBorrowed, product].map(row => String(row.id_produto)), 'Empate de quantidade e nome usa identificador crescente.');
    await db`UPDATE produto SET nome = ${archivedBorrowed.nome} WHERE id_produto = ${archivedBorrowed.id_produto}`;
    await db`UPDATE contem_lista SET qnt_solicitada = 4, qnt_devolvida = 4 WHERE id_produto = ${archivedBorrowed.id_produto}`;

    await db`INSERT INTO contem_lista (id_pedido, id_produto, qnt_solicitada) VALUES (${cancelled.id_pedido}, ${cancelledOnly.id_produto}, 2)`;
    const categories = await db`INSERT INTO categoria (nome_categoria) VALUES ('Instrumentos Ω'), ('Bancada') RETURNING id_categoria`;
    await db`INSERT INTO categorizar (id_produto, id_categoria) VALUES
        (${product.id_produto}, ${categories[0].id_categoria}), (${product.id_produto}, ${categories[1].id_categoria}),
        (${cancelledOnly.id_produto}, ${categories[1].id_categoria})`;
    const dashboard = await getReport(filters);
    assert.deepEqual(dashboard.itens.map(row => row.quantidade), [11, 2]);
    assert.deepEqual(dashboard.procura.menos_solicitados.map(row => row.quantidade), [2, 11]);
    assert.ok(entry(dashboard.procura.sem_solicitacao, neverRequested));
    assert.ok(entry(dashboard.procura.sem_solicitacao, pickedInPeriod));
    assert.equal(entry(dashboard.procura.sem_solicitacao, archived), undefined);
    assert.equal(entry(dashboard.procura.sem_solicitacao, cancelledOnly), undefined);
    assert.deepEqual([entry(dashboard.comparacao_itens, pickedInPeriod).unidades_solicitadas,
        entry(dashboard.comparacao_itens, pickedInPeriod).unidades_emprestadas], [0, 5]);
    assert.deepEqual([entry(dashboard.comparacao_itens, cancelledOnly).unidades_solicitadas,
        entry(dashboard.comparacao_itens, cancelledOnly).unidades_emprestadas], [2, 0]);
    assert.deepEqual(dashboard.categorias.map(row => [
        row.nome, row.unidades_emprestadas, row.emprestimos, row.unidades_solicitadas, row.itens_distintos
    ]), [['Bancada', 11, 4, 13, 2], ['Instrumentos Ω', 11, 4, 11, 1], ['Sem categoria', 9, 2, 0, 2]]);
    const pendingDashboard = await getReport({ ...filters, status: 'Pendente' });
    assert.deepEqual(pendingDashboard.comparacao_itens.map(row => row.unidades_solicitadas), dashboard.comparacao_itens.map(() => 0));
    assert.equal(pendingDashboard.serie_temporal.pontos.reduce((sum, row) => sum + row.retiradas, 0), 6);

    const app = express();
    app.use('/api/gestao/relatorios', router);
    app.get('/api/session', (_req, res) => res.json({ user: { email: tech.email }, profile: tech }));
    app.use(express.static('frontend'));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    const auth = profile => ({ Authorization: `Bearer ${createSessionToken({ id: profile.auth_user_id, email: profile.email, auth_provider: 'google', session_version: profile.session_version })}` });
    const endpoint = `${base}/api/gestao/relatorios`;
    for (const path of ['', '/exportar.csv', '/exportar.xlsx', '/exportar.pdf']) {
        const target = `${endpoint}${path}?${new URLSearchParams(filters)}`;
        assert.equal((await fetch(target)).status, 401);
        assert.equal((await fetch(target, { headers: auth(student) })).status, 403);
        assert.equal((await fetch(target, { headers: auth(tech) })).status, 200);
        assert.equal((await fetch(target, { headers: auth(manager) })).status, 200);
        const invalid = await fetch(`${endpoint}${path}?inicio=2026-02-30`, { headers: auth(tech) });
        assert.equal(invalid.status, 400);
        assert.match(invalid.headers.get('content-type'), /^application\/json/);
        assert.equal(invalid.headers.get('content-disposition'), null);
    }

    async function exported(format, params, type) {
        const response = await fetch(`${endpoint}/exportar.${format}?${new URLSearchParams(params)}`, { headers: auth(tech) });
        assert.equal(response.status, 200);
        assert.ok(response.headers.get('content-type').startsWith(type));
        assert.equal(response.headers.get('content-disposition'), `attachment; filename="CHIP-relatorio-${params.inicio}-${params.fim}.${format}"`);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        return Buffer.from(await response.arrayBuffer());
    }

    const csv = await exported('csv', filters, 'text/csv');
    assert.equal(csv.subarray(0, 3).toString('hex'), 'efbbbf');
    assert.match(csv.toString(), /"'=2\+2"/);
    assert.match(csv.toString(), /"'@100% na observação inicial"/);
    assert.match(csv.toString(), /Nunca solicitado/);
    assert.match(csv.toString(), /Retirado após a solicitação de setembro/);
    const leastCsv = csv.toString().split('"Itens menos emprestados no período"\r\n')[1]?.split('\r\n\r\n')[0];
    assert.ok(leastCsv);
    assert.ok(leastCsv.indexOf(archivedBorrowed.nome) < leastCsv.indexOf(pickedInPeriod.nome));
    assert.ok(leastCsv.indexOf(pickedInPeriod.nome) < leastCsv.indexOf(product.nome));
    assert.match(leastCsv, /"'\+SUM\(1;1\)";"11";"4"/);
    assert.doesNotMatch(leastCsv, /Nunca solicitado|Somente reservado/);

    const xlsxType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const workbook = new ExcelJS.Workbook();
    const xlsx = await exported('xlsx', filters, xlsxType);
    await workbook.xlsx.load(xlsx);
    assert.deepEqual(workbook.worksheets.map(sheet => sheet.name), ['Resumo Executivo', 'Uso do Acervo', 'Pedidos', 'Itens e Usuários']);
    const orders = workbook.getWorksheet('Pedidos');
    assert.equal(orders.getCell('A1').value, 'Pedido');
    assert.equal(orders.getCell('A1').fill.fgColor.argb, 'FF54320F');
    assert.equal(orders.getCell('A2').numFmt, '"#"0');
    assert.equal(typeof orders.getCell('A2').value, 'number');
    assert.equal(orders.getCell('B2').value.toISOString(), '2026-10-31T00:00:00.000Z');
    assert.equal(orders.getCell('D3').value, "'=2+2");
    assert.equal(orders.getCell('D3').type, ExcelJS.ValueType.String);
    assert.equal(orders.getCell('F3').value, 4);
    assert.equal(orders.views[0].state, 'frozen');
    assert.equal(orders.views[0].ySplit, 1);
    assert.equal(orders.autoFilter, 'A1:H5');
    const inventory = workbook.getWorksheet('Uso do Acervo');
    const requestItems = workbook.getWorksheet('Itens e Usuários');
    function afterTitle(sheet, title) {
        let index;
        sheet.eachRow(row => { if (row.getCell(1).value === title) index = row.number; });
        assert.ok(index, title);
        return index + 2;
    }
    const comparisonRow = afterTitle(inventory, 'Procura e uso por item') + 1;
    assert.deepEqual(inventory.getRow(comparisonRow + 1).values.slice(1, 4), [pickedInPeriod.nome, 0, 5]);
    assert.deepEqual(requestItems.getRow(afterTitle(requestItems, 'Itens menos solicitados (com pelo menos uma unidade pedida)')).values.slice(1, 4),
        [cancelledOnly.nome, 2, 1]);
    const zeroRequests = afterTitle(requestItems, 'Itens do acervo atual sem pedidos no filtro');
    assert.equal(requestItems.getRow(zeroRequests).getCell(2).value, 0);
    assert.equal(workbook.getWorksheet('Resumo Executivo').getCell('B8').value, tech.nome);
    const noRequestsFilters = { ...filters, status: 'Pendente' };
    const filteredBook = new ExcelJS.Workbook();
    await filteredBook.xlsx.load(await exported('xlsx', noRequestsFilters, xlsxType));
    assert.equal(filteredBook.getWorksheet('Pedidos').rowCount, 1);
    assert.equal(filteredBook.getWorksheet('Resumo Executivo').getCell('B5').value, 'Pendente');

    const invalidMode = await fetch(`${endpoint}/exportar.pdf?modo=curto`, { headers: auth(tech) });
    assert.equal(invalidMode.status, 400);
    assert.match(invalidMode.headers.get('content-type'), /^application\/json/);
    const pdf = await exported('pdf', filters, 'application/pdf');
    const summary = await exported('pdf', { ...filters, modo: 'resumo' }, 'application/pdf');
    const emptyPdf = await exported('pdf', { inicio: '2030-01-01', fim: '2030-01-01', modo: 'resumo' }, 'application/pdf');
    const pages = contents => {
        const raw = contents.toString('latin1');
        assert.ok(raw.startsWith('%PDF-'));
        assert.ok(raw.trimEnd().endsWith('%%EOF'));
        return [...raw.matchAll(/\/Type \/Page\b/g)].length;
    };
    assert.ok(pages(summary) >= 1 && pages(summary) <= 2);
    assert.ok(pages(emptyPdf) >= 1 && pages(emptyPdf) <= 2);
    assert.ok(pages(pdf) > pages(summary));
    const { reportToPdfBuffer } = await import('../backend/services/reportPdf.js');
    const largePdf = await reportToPdfBuffer({ ...dashboard, pedidos: Array.from({ length: 140 }, (_, index) => ({
        ...dashboard.pedidos[index % dashboard.pedidos.length], id_pedido: index + 1,
        usuario_nome: 'Usuária Ω com nome extenso e caracteres acentuados'
    })) }, { emittedBy: tech.nome, emittedAt: '2026-12-02T15:00:00Z' });
    assert.ok(pages(largePdf) > pages(pdf));
    if (artifacts) {
        await Promise.all([
            writeFile(join(artifacts, 'exec-summary.pdf'), summary),
            writeFile(join(artifacts, 'exec-full.pdf'), pdf),
            writeFile(join(artifacts, 'exec-large.pdf'), largePdf),
            writeFile(join(artifacts, 'exec-empty.pdf'), emptyPdf),
            writeFile(join(artifacts, 'exec.xlsx'), xlsx)
        ]);
    }

    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ extraHTTPHeaders: auth(tech), acceptDownloads: true, locale: 'pt-BR' });
    page.setDefaultTimeout(5000);
    await page.clock.setFixedTime(new Date(`${defaultPeriod.fim}T15:00:00Z`));
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const output = page.locator('#reportMessage');

    async function applyDates(start, end) {
        await page.locator('#reportStart').fill(start);
        await page.locator('#reportEnd').fill(end);
        const response = page.waitForResponse(result => result.url().startsWith(endpoint + '?') && result.ok());
        await page.locator('#reportApply').click();
        await response;
        await page.locator('#reportContent[aria-busy="false"]').waitFor({ state: 'visible' });
    }
    async function noOverflow(width) {
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `Relatórios transbordam em ${width}`);
    }
    const selectTab = name => page.getByRole('tab', { name, exact: true }).click();
    const table = id => page.locator(`#${id}`);
    for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`${base}/pages/relatorios.html`);
        await page.locator('#reportContent').waitFor({ state: 'visible' });
        assert.equal(await page.locator('#reportStart').inputValue(), defaultPeriod.inicio);
        assert.equal(await page.locator('[data-preset="30"]').getAttribute('aria-pressed'), 'true');
        await applyDates(filters.inicio, filters.fim);
        assert.equal(await output.textContent(), '4 pedidos no relatório.');
        assert.equal(await page.locator('[data-preset="custom"]').getAttribute('aria-pressed'), 'true');
        assert.ok(await page.locator('#chartTimeSeries svg[role="img"]').isVisible());
        assert.match(await page.locator('#chartItemComparison').innerText(), /Pedidas/);
        assert.match(await page.locator('#chartItemComparison').innerText(), /Retirado após a solicitação de setembro/);
        assert.match(await page.locator('#reportHeroMetrics').innerText(), /28,57%/);
        await noOverflow(width);
        if (artifacts) await page.screenshot({ path: join(artifacts, `report-${width}.png`), fullPage: true });

        await page.getByRole('link', { name: 'Ver ranking de uso' }).click();
        assert.equal(await page.evaluate(() => document.activeElement.id), 'reportRankingHeading');
        assert.equal(await page.locator('#reportUsageMetrics > div').count(), 6);
        assert.equal(await table('reportFullUsage').locator('tr').count(), 2);
        assert.equal(await table('reportUnusedItems').locator('tr').count(), 7);
        assert.deepEqual(await table('reportRankingItems').locator('tr td:first-child').allTextContents(), usage.emprestados.map(row => row.nome));
        await page.locator('#rankLeastBtn').click();
        assert.deepEqual(await table('reportRankingItems').locator('tr td:nth-child(2)').allTextContents(), ['4', '5', '11']);
        assert.match(await table('reportFullUsage').innerText(), /100% na observação inicial/);
        assert.match(await table('reportUnusedItems').innerText(), /Nunca solicitado/);
        assert.match(await page.locator('#reportTrackingCoverage').innerText(), /Histórico disponível desde/);
        await noOverflow(width);

        await selectTab('Pedidos e devoluções');
        assert.equal(await table('reportOrders').locator('tr').count(), 4);
        await page.getByRole('button', { name: 'Menos pedidos', exact: true }).click();
        assert.deepEqual(await table('reportItems').locator('tr td:nth-child(2)').allTextContents(), ['2', '11']);
        await page.getByRole('button', { name: 'Sem pedidos', exact: true }).click();
        assert.match(await table('reportItems').innerText(), /Nunca solicitado/);
        assert.equal(await page.locator('#chartDemandItems').isVisible(), false);
        await noOverflow(width);

        await selectTab('Usuários');
        assert.equal(await table('reportUsers').locator('tr').count(), 2);
        await noOverflow(width);
    }

    const firstTab = page.getByRole('tab', { name: 'Visão geral' });
    const lastTab = page.getByRole('tab', { name: 'Usuários' });
    await lastTab.focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await firstTab.evaluate(tab => tab === document.activeElement), true);
    await page.keyboard.press('End');
    assert.equal(await lastTab.getAttribute('aria-selected'), 'true');
    assert.match(page.url(), /#usuarios$/);
    await page.keyboard.press('Home');
    assert.equal(await firstTab.getAttribute('aria-selected'), 'true');
    await page.keyboard.press('ArrowRight');
    await page.goBack();
    await page.waitForFunction(() => document.querySelector('#tab-visao-geral').getAttribute('aria-selected') === 'true');
    await page.goto(`${base}/pages/relatorios.html#usuarios`);
    await page.locator('#reportContent').waitFor({ state: 'visible' });
    assert.equal(await lastTab.getAttribute('aria-selected'), 'true');

    for (const days of [7, 90, 180]) {
        const rendered = page.waitForResponse(r => r.url().startsWith(endpoint + '?') && r.ok());
        await page.locator(`[data-preset="${days}"]`).click();
        const filtered = (await (await rendered).json()).relatorio;
        assert.equal(filtered.periodo.fim, defaultPeriod.fim);
        assert.equal((Date.parse(filtered.periodo.fim) - Date.parse(filtered.periodo.inicio)) / 86_400_000 + 1, days);
        assert.equal(await page.locator(`[data-preset="${days}"]`).getAttribute('aria-pressed'), 'true');
    }

    await applyDates(filters.inicio, filters.fim);
    await selectTab('Visão geral');
    const chip = page.locator('.status-filter-chip[data-status="Devolvido"]');
    await chip.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('#reportMessage').textContent === '2 pedidos no relatório.');
    assert.equal(await page.locator('#reportStatus').inputValue(), 'Devolvido');
    assert.equal(await chip.evaluate(node => node === document.activeElement), true);
    assert.equal(await page.locator('#reportActiveFilter').isVisible(), true);
    await page.locator('#reportClearStatusFilter').click();
    await page.waitForFunction(() => document.querySelector('#reportMessage').textContent === '4 pedidos no relatório.');
    assert.equal(await page.locator('#reportStatus').evaluate(node => node === document.activeElement), true);
    await page.locator('#chartStatuses svg [data-status="Cancelado"]').click();
    await page.waitForFunction(() => document.querySelector('#reportMessage').textContent === '1 pedido no relatório.');
    assert.equal(await page.locator('#reportStatus').inputValue(), 'Cancelado');

    const trigger = page.getByRole('button', { name: 'Exportar', exact: true });
    await trigger.focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('End');
    assert.equal(await page.getByRole('menuitem', { name: 'CSV' }).evaluate(node => node === document.activeElement), true);
    await page.keyboard.press('Escape');
    assert.equal(await trigger.evaluate(node => node === document.activeElement), true);
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
    for (const [label, format, mode] of [
        ['Excel (.xlsx)', 'xlsx', null], ['PDF executivo completo', 'pdf', null], ['PDF executivo resumido', 'pdf', 'resumo'], ['CSV', 'csv', null]
    ]) {
        const request = page.waitForRequest(r => new URL(r.url()).pathname === `/api/gestao/relatorios/exportar.${format}`);
        const download = page.waitForEvent('download');
        await trigger.click();
        await page.getByRole('menuitem', { name: label, exact: true }).click();
        const query = new URL((await request).url()).searchParams;
        assert.equal(query.get('inicio'), filters.inicio);
        assert.equal(query.get('fim'), filters.fim);
        assert.equal(query.get('status'), 'Cancelado');
        assert.equal(query.get('modo'), mode);
        assert.equal((await download).suggestedFilename(), `CHIP-relatorio-2026-10-01-2026-10-31.${format}`);
        await page.locator('#reportExportMessage').filter({ hasText: 'Download iniciado' }).waitFor();
    }

    await page.locator('#reportStatus').selectOption('Pendente');
    await applyDates(filters.inicio, filters.fim);
    assert.match(await output.textContent(), /Nenhum pedido/);
    assert.equal(await table('reportFullUsage').locator('tr').count(), 2);
    assert.equal(await table('reportRankingItems').locator('tr').count(), 3);
    await page.locator('#reportStatus').selectOption('');
    await applyDates('2030-01-01', '2030-01-01');
    await selectTab('Pedidos e devoluções');
    assert.match(await page.locator('#reportMetrics').innerText(), /Sem dados/);
    await selectTab('Uso do acervo');
    assert.equal(await table('reportUnusedItems').locator('tr').count(), 9);
    assert.equal(await table('reportRankingItems').locator('td').getAttribute('colspan'), '3');
    await page.emulateMedia({ media: 'print' });
    assert.equal(await page.locator('.report-filters').isVisible(), false);
    assert.equal(await page.locator('#reportContent').isVisible(), true);
    assert.equal(await table('reportRankingItems').isVisible(), true);
    await page.emulateMedia({ media: 'screen', contrast: 'more', reducedMotion: 'reduce' });
    await page.waitForFunction(() => document.documentElement.dataset.contrast === 'high');
    await page.setViewportSize({ width: 320, height: 800 });
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    await noOverflow('320px / texto 200%');
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });

    await page.route(url => url.pathname === '/api/gestao/relatorios', async route => {
        const response = await route.fetch();
        const data = await response.json();
        data.relatorio.utilizacao.sem_emprestimo = Array.from({ length: 3000 }, (_, index) => ({
            nome: `Peça ${index + 1}`, disponiveis: 1
        }));
        await route.fulfill({ response, json: data });
    });
    await applyDates('2030-01-01', '2030-01-01');
    assert.equal(await page.locator('#countUnused').textContent(), '3.000 registros');
    const unusedRows = table('reportUnusedItems').locator('tr');
    assert.equal(await unusedRows.count(), 12);
    assert.equal(await unusedRows.first().locator('td').first().textContent(), 'Peça 1');
    await page.locator('#pagerUnused').getByRole('button', { name: 'Mostrar mais' }).click();
    assert.equal(await unusedRows.first().locator('td').first().textContent(), 'Peça 13');
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    assert.equal(await unusedRows.count(), 3000);
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    assert.equal(await unusedRows.count(), 12);
    assert.equal(await unusedRows.first().locator('td').first().textContent(), 'Peça 13');
    await page.locator('#searchUnused').fill('Peca 3000');
    assert.equal(await unusedRows.count(), 1);
    assert.match(await unusedRows.innerText(), /Peça 3000/);
    await page.locator('#searchUnused').fill('componente ausente');
    assert.match(await unusedRows.innerText(), /Nenhum resultado/);
    await page.locator('#searchUnused').fill('');
    assert.equal(await unusedRows.first().locator('td').first().textContent(), 'Peça 1');

    await page.unrouteAll({ behavior: 'wait' });
    await page.route(url => url.pathname === '/api/gestao/relatorios', route => route.fulfill({
        status: 500, json: { success: false, message: 'Indisponível para teste.' }
    }));
    await page.locator('#reportApply').click();
    await output.filter({ hasText: 'O painel exibe o último filtro aplicado' }).waitFor();
    assert.equal(await page.locator('#reportContent').isVisible(), true);
    assert.equal(await output.getAttribute('data-error'), 'true');
    assert.deepEqual(errors, []);
    console.log('OK: indicadores, procura e uso, renovação, séries, autorização, CSV, Excel aberto, PDF, filtros cruzados, teclado, paginação e relatório em 320/390/1280px.');
} finally {
    if (browser) await browser.close();
    if (server) await new Promise(resolve => server.close(resolve));
    if (db) await db.end({ timeout: 2 });
    if (created) await admin`DROP DATABASE ${admin(name)}`;
    await admin.end();
}
