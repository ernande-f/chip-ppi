import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import express from 'express';
import { chromium } from 'playwright';

const profile = { nome: 'Estudante com nome extenso para validar o layout', email: 'estudante.nome.extenso@aluno.iffar.edu.br', nivel_acesso: 0, recentOrders: [
    { id_pedido: 1, status: 'Devolvido', data_pedido: '2026-10-20', data_devolucao: '2026-10-22' },
    { id_pedido: 2, status: 'Retirado', data_pedido: '2026-10-20', data_retirada: '2026-10-21' },
    { id_pedido: 3, status: 'Pendente', data_pedido: '2026-10-20' }
] };
const item = { id_produto: 1, nome: 'Placa de desenvolvimento para projetos acadêmicos', cor: 'Azul', quantidade: 1, estoque_total: 2, qnt_solicitada: 3, qnt_devolvida: 2, qnt_danificada: 1 };
const order = { id_pedido: 12, status: 'Retirado', data_pedido: '2026-10-20', data_retirada: '2026-10-21', data_prevista_devolucao: '2026-10-28', itens: [item], devolucoes: [{ data: '2026-10-22', observacao: '<b>Conector danificado</b>', itens: [{ id_produto: '1', quantidade: 2, danificada: 1 }] }] };
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
let managedOrders = ['Pendente', 'Aprovado', 'Em separação', 'Pronto para retirada', 'Retirado'].map((status, index) => ({
    id_pedido: 501 + index, status, data_pedido: '2020-01-01', usuario_nome: `Pessoa ${index + 1}`, usuario_email: `pessoa${index + 1}@aluno.iffar.edu.br`,
    data_retirada: status === 'Retirado' ? today : null, data_prevista_devolucao: today,
    itens: [{ id_produto: 8, nome: 'Arduino', cor: 'Azul', qnt_solicitada: 5, qnt_devolvida: status === 'Retirado' ? 1 : 0, qnt_danificada: status === 'Retirado' ? 1 : 0 }], devolucoes: []
}));
managedOrders.push(...Array.from({ length: 28 }, (_, index) => ({
    id_pedido: 100 + index, status: ['Devolvido', 'Negado', 'Cancelado', 'Expirado'][index % 4], data_pedido: index < 8 ? today : '2020-01-01',
    usuario_nome: index === 27 ? 'Carlos Antigo' : `Histórico ${index}`, usuario_email: `historico${index}@aluno.iffar.edu.br`, itens: []
})));
const returnRequests = [];
const batchRequests = [];
let studentCart = [item];
let studentOrders = [order];
const app = express();
app.use(express.json());
app.get('/api/session', (_req, res) => res.json({ user: { email: profile.email }, profile }));
app.get('/api/profile', (_req, res) => res.json({ profile }));
app.get('/api/carrinho', (_req, res) => res.json({ itens: studentCart }));
app.get('/api/pedidos', (_req, res) => res.json({ pedidos: studentOrders }));
app.get('/api/gestao/pedidos', (_req, res) => res.json({ pedidos: managedOrders }));
app.patch('/api/gestao/pedidos/lote', (req, res) => {
    batchRequests.push(req.body);
    for (const order of managedOrders) {
        if (req.body.orderIds.includes(order.id_pedido)) order.status = 'Em separação';
    }
    res.json({ atualizados: req.body.orderIds.length, ignorados: 0, motivo: '' });
});
app.patch('/api/gestao/pedidos/505', (req, res) => {
    returnRequests.push(req.body);
    const order = managedOrders.find(order => order.id_pedido === 505);
    const input = req.body.returnItems[0];
    const item = order.itens[0];
    if (input.expectedReturned !== item.qnt_devolvida) return res.status(409).json({ message: 'O recebimento foi alterado. Atualize a página.' });
    item.qnt_devolvida += input.quantity;
    item.qnt_danificada += input.damagedQuantity;
    order.devolucoes.push({ data: today, observacao: req.body.returnNotes, itens: [{ id_produto: '8', quantidade: input.quantity, danificada: input.damagedQuantity }] });
    if (item.qnt_devolvida === item.qnt_solicitada) {
        order.status = 'Devolvido';
        order.data_devolucao = today;
        managedOrders = [...managedOrders.filter(order => order.id_pedido !== 505), order];
    }
    res.json({ pedido: order });
});
app.use(express.static('frontend'));
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
let browser;

try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ timezoneId: 'America/Sao_Paulo' });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const base = `http://127.0.0.1:${server.address().port}`;
    const publicTerms = await readFile('frontend/pages/termo_responsabilidade.html', 'utf8');
    const cart = await readFile('frontend/pages/seus-pedidos.html', 'utf8');
    const paragraphs = (source) => [...source.matchAll(/<p class="term-text">([\s\S]*?)<\/p>/g)].map((match) => match[1].replace(/\s+/g, ' ').trim());
    assert.equal(paragraphs(publicTerms).length, 7);
    assert.deepEqual(paragraphs(publicTerms), paragraphs(cart));
    assert.match(publicTerms, /data-terms-version="3"/);
    assert.match(cart, /data-terms-version="3"/);

    for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        for (const file of ['termo_responsabilidade', 'perfil', 'editar-perfil', 'seus-pedidos']) {
            await page.goto(`${base}/pages/${file}.html`);
            await page.locator('.navbar.chip-header-ready').waitFor();
            assert.equal(await page.locator('.navbar').getByRole('link', { name: 'Catálogo do CHIP' }).getAttribute('href'), '/');
            assert.equal(await page.getByText('Explorar catálogo', { exact: true }).count(), 0);
            assert.equal(await page.locator('.icon-notification').count(), 0);
            if (file === 'termo_responsabilidade' && width === 320) {
                assert.equal(await page.locator('.terms-list > li').count(), 7);
                assert.ok(await page.evaluate(() => {
                    const root = document.documentElement;
                    root.style.fontSize = '200%';
                    const fits = root.scrollWidth <= innerWidth;
                    root.style.fontSize = '';
                    return fits;
                }));
            }
            if (file === 'perfil') {
                const profileLink = page.getByRole('link', { name: 'Meu perfil' });
                assert.equal(await profileLink.getAttribute('aria-current'), 'page');
                assert.equal(await profileLink.evaluate(node => getComputedStyle(node).boxShadow), 'none');
                assert.equal(await page.locator('#headerAvatar').evaluate(node => getComputedStyle(node).borderTopWidth), '0px');
                await page.locator('#contrastToggle').focus();
                await page.keyboard.press('Tab');
                assert.ok(await profileLink.evaluate(node => node === document.activeElement && getComputedStyle(node).outlineStyle === 'solid'));
                await page.locator('#ordersPreview').getByText('Devolvido em: 22/10/2026', { exact: true }).waitFor();
                assert.match(await page.locator('#ordersPreview').innerText(), /Retirado em: 21\/10\/2026/);
                assert.match(await page.locator('#ordersPreview').innerText(), /Retirada ainda não realizada/);
            }
            const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth ? [] : [...document.querySelectorAll('body *')].filter((node) => node.getBoundingClientRect().right > innerWidth + 1).map((node) => `${node.tagName}.${node.className}`));
            assert.deepEqual(overflow, [], `${file} transborda em ${width}px`);
        }
        await page.locator('.ongoing-status').filter({ hasText: 'Retirado' }).waitFor();
        assert.equal(await page.locator('#pickupDeadlineNote').isVisible(), false);
        await page.locator('#durationInfoToggle').click();
        assert.equal(await page.locator('#durationInfoToggle').getAttribute('aria-expanded'), 'true');
        assert.equal(await page.locator('#pickupDeadlineNote').isVisible(), true);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('#pickupDeadlineNote').isVisible(), false);
        assert.equal(await page.locator('#durationInfoToggle').evaluate((node) => node === document.activeElement), true);
        await page.getByRole('link', { name: 'termo de responsabilidade', exact: true }).click();
        assert.equal(await page.locator('#modalTermos').getByText('Versão 3', { exact: false }).count(), 0);
        assert.equal(await page.locator('#closeTermsModal').evaluate((node) => node === document.activeElement), true);
        await page.keyboard.press('Shift+Tab');
        assert.equal(await page.locator('#btnCloseTermsModal').evaluate((node) => node === document.activeElement), true);
        await page.keyboard.press('Tab');
        assert.equal(await page.locator('#closeTermsModal').evaluate((node) => node === document.activeElement), true);
        assert.ok(await page.locator('.modal-terms-content').evaluate((node) => { const r = node.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; }));
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('#openTermsModal').evaluate((node) => node === document.activeElement), true);
        await page.locator('#openTermsModal').click();
        await page.locator('#btnAcceptTermsModal').click();
        assert.equal(await page.locator('#acceptTerms').isChecked(), true);
        assert.equal(await page.evaluate(() => document.body.style.overflow), '');
        await page.locator('.ongoing-card').click();
        assert.match(await page.locator('#modalOrderItems').innerText(), /Recebidas: 2 · Danificadas: 1 · Pendentes: 1/);
        assert.match(await page.locator('#studentOrderReturns').innerText(), /<b>Conector danificado<\/b>/);
        assert.match(await page.locator('#studentOrderReturns').innerText(), /Placa de desenvolvimento para projetos acadêmicos: 2 recebida/);
        assert.equal(await page.locator('#studentOrderReturns b').count(), 0);
        assert.ok(await page.locator('#modalPedido .modal-content').evaluate((node) => { const r = node.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; }));
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('.ongoing-card').evaluate((node) => node === document.activeElement), true);
    }

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${base}/pages/pedidos.html`);
    await page.getByRole('button', { name: /Pedido #505, Retirado/ }).waitFor();
    assert.equal(await page.locator('.kanban-column').count(), 5);
    assert.equal(await page.locator('#ordersGrid .order-card').count(), 5);
    assert.equal(await page.locator('#ordersHistory').evaluate(node => node.open), false);
    assert.equal(await page.locator('#historyPeriod').inputValue(), '30');
    assert.equal(await page.locator('#historyGrid .order-card').count(), 8);
    assert.equal(await page.locator('.sino-img').count(), 0);
    await page.locator('#ordersHistory summary').focus();
    await page.keyboard.press('Enter');
    await page.locator('#historyPeriod').selectOption('all');
    const historyPager = page.getByRole('navigation', { name: 'Páginas do histórico de pedidos' });
    await historyPager.getByRole('button', { name: 'Exibir mais' }).click();
    assert.equal(await page.locator('#historyGrid .order-card').count(), 24);
    await historyPager.getByRole('button', { name: 'Exibir menos' }).click();
    assert.equal(await page.locator('#historyGrid .order-card').count(), 12);
    const moreHistory = historyPager.getByRole('button', { name: 'Próxima' });
    await moreHistory.click();
    assert.equal(await page.locator('#historyGrid .order-card').count(), 12);
    assert.equal(await page.locator('#historyGrid .order-card').first().getAttribute('data-order-id'), '112');
    await moreHistory.click();
    assert.equal(await page.locator('#historyGrid .order-card').count(), 4);
    assert.equal(await moreHistory.isDisabled(), true);
    const previousHistory = historyPager.getByRole('button', { name: 'Anterior' });
    assert.ok(await previousHistory.evaluate(node => node === document.activeElement));
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('#historyGrid .order-card').first().getAttribute('data-order-id'), '112');
    await page.locator('#historyStatus').selectOption('Expirado');
    assert.equal(await page.locator('#historyGrid .order-card').count(), 7);
    await page.locator('#historyPeriod').selectOption('1');
    assert.equal(await page.locator('#historyGrid .order-card').count(), 2);
    assert.equal(await page.locator('#ordersGrid .order-card').count(), 5, 'Filtros do histórico devem preservar todos os pedidos ativos');
    await page.locator('#historyStatus').selectOption('all');
    await page.locator('#historyPeriod').selectOption('all');
    await page.locator('#ordersHistory summary').click();
    await page.getByRole('searchbox').fill('Carlos');
    await page.getByRole('button', { name: /Pedido #127, Expirado/ }).waitFor();
    assert.equal(await page.locator('#ordersHistory').evaluate(node => node.open), true);
    assert.equal(await page.locator('#ordersGrid .order-card').count(), 0);
    await page.getByRole('searchbox').fill('');

    const pickedUpShortcut = page.getByRole('button', { name: 'Ver pedidos retirados' });
    const pickedUpHeading = page.locator('#pickedUpOrders > h3');
    await page.setViewportSize({ width: 320, height: 844 });
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.ok(await pickedUpShortcut.evaluate(button => button.getBoundingClientRect().right <= innerWidth));
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => { document.querySelector('#ordersGrid').scrollLeft = 0; });
    await pickedUpShortcut.press('Enter');
    assert.ok(await pickedUpHeading.evaluate(heading => {
        const rect = heading.getBoundingClientRect();
        const board = heading.closest('#ordersGrid').getBoundingClientRect();
        return document.activeElement === heading && rect.left >= board.left && rect.right <= board.right;
    }));
    await page.locator('#contrastToggle').click();
    assert.equal(await page.locator('#pickedUpOrders').evaluate(node => getComputedStyle(node).borderColor), 'rgb(255, 206, 121)');
    await page.locator('#contrastToggle').click();
    await page.getByRole('button', { name: /Pedido #505, Retirado/ }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Registrar devolução', exact: true }).click();
    const quantity = page.getByRole('spinbutton', { name: 'Recebidas agora: Arduino', exact: true });
    const damaged = page.getByRole('spinbutton', { name: 'Danificadas dentre as recebidas: Arduino', exact: true });
    const confirmReturn = page.getByRole('button', { name: 'Confirmar devolução', exact: true });
    assert.equal(await confirmReturn.isDisabled(), true);
    await quantity.fill('2');
    await damaged.fill('3');
    assert.equal(await confirmReturn.isDisabled(), true);
    await quantity.fill('5');
    await damaged.fill('1');
    assert.equal(await confirmReturn.isDisabled(), true);
    await quantity.fill('1.5');
    assert.equal(await confirmReturn.isDisabled(), true);
    await quantity.fill('-1');
    assert.equal(await confirmReturn.isDisabled(), true);
    await quantity.fill('2');
    assert.equal(await confirmReturn.isDisabled(), false);
    assert.equal(returnRequests.length, 0, 'Abrir ou preencher o formulário não deve registrar recebimentos');
    await page.locator('#returnNotes').fill('<b data-injected="yes">Carcaça quebrada</b>');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await page.evaluate(() => document.body.style.overflow), 'hidden');
    const scrollBefore = await page.evaluate(() => scrollY);
    await page.mouse.move(2, 400);
    await page.mouse.wheel(0, 500);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(() => scrollY), scrollBefore, 'O fundo deve permanecer parado enquanto o modal está aberto');
    await confirmReturn.focus();
    assert.ok(await confirmReturn.evaluate(node => { const box = node.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight; }));
    await page.locator('#modalClose').focus();
    assert.ok(await page.locator('#modalClose').evaluate(node => { const box = node.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight; }));
    await page.keyboard.press('Shift+Tab');
    assert.equal(await confirmReturn.evaluate(node => node === document.activeElement), true);
    await page.keyboard.press('Tab');
    assert.equal(await page.locator('#modalClose').evaluate(node => node === document.activeElement), true);
    await confirmReturn.click();
    await page.locator('#orderModal').waitFor({ state: 'hidden' });
    assert.deepEqual(returnRequests[0], { action: 'register_return', reason: null, returnItems: [{ productId: 8, expectedReturned: 1, quantity: 2, damagedQuantity: 1 }], returnNotes: '<b data-injected="yes">Carcaça quebrada</b>' });
    assert.equal(await page.evaluate(() => document.body.style.overflow), '');
    await page.getByRole('button', { name: /Pedido #505, Retirado/ }).click();
    assert.match(await page.locator('#modalItems').innerText(), /Recebidos: 3 · Danificados: 2 · Faltam: 2/);
    assert.match(await page.locator('#returnLog').innerText(), /Arduino: 2 recebida/);
    assert.equal(await page.locator('#returnLog [data-injected]').count(), 0);
    assert.match(await page.locator('#returnLog').innerText(), /Carcaça quebrada/);
    await page.getByRole('button', { name: 'Registrar devolução', exact: true }).click();
    await quantity.fill('2');
    await confirmReturn.click();
    await page.getByRole('button', { name: /Pedido #505, Devolvido/ }).waitFor();
    assert.equal(returnRequests[1].returnItems[0].expectedReturned, 3);
    assert.equal(await page.locator('#ordersHistory').evaluate(node => node.open), true);
    assert.equal(await page.locator('#historyGrid .order-card').count(), 5, 'O histórico deve abrir na página do pedido concluído');
    assert.ok(await page.locator('#historyGrid [data-order-id="505"]').evaluate(node => node === document.activeElement));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.getByRole('button', { name: /Pedido #505, Devolvido/ }).click();
    assert.match(await page.locator('#modalSubtitle').innerText(), /Devolvido em:/);
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.body.style.overflow), '');

    managedOrders.push(...Array.from({ length: 600 }, (_, index) => ({
        ...managedOrders[0], id_pedido: 16000 + index, usuario_nome: `Pessoa de volume ${index}`
    })));
    managedOrders.push(...Array.from({ length: 7 }, (_, index) => ({
        ...order, id_pedido: 18000 + index, usuario_nome: 'Pessoa com pedido retirado', usuario_email: profile.email
    })));
    await page.reload();
    const pending = page.getByRole('region', { name: 'Pendente', exact: true });
    const pendingCards = pending.locator('.order-card');
    await pendingCards.first().waitFor();
    assert.equal(await pendingCards.count(), 3);
    assert.equal(await pending.locator('.order-count').textContent(), '601');
    const collapse = page.getByRole('button', { name: 'Recolher quadro' });
    await collapse.focus();
    await page.keyboard.press('Space');
    assert.equal(await page.locator('#ordersGrid').isVisible(), false);
    assert.ok(await page.locator('#ordersHistory summary').evaluate(node => node.getBoundingClientRect().bottom <= innerHeight));
    await page.keyboard.press('Space');
    const initialCards = await pendingCards.evaluateAll(cards => cards.map(card => card.dataset.orderId));
    const firstCard = await pendingCards.first().elementHandle();
    const showMore = pending.getByRole('button', { name: 'Mostrar mais', exact: true });
    await showMore.click();
    assert.deepEqual(await pendingCards.evaluateAll(cards => cards.map(card => card.dataset.orderId)), [
        ...initialCards, '16002', '16003', '16004'
    ]);
    assert.ok(await firstCard.evaluate(card => card.isConnected));
    assert.equal(await pending.getByRole('status').textContent(), '1–6 de 601');
    await showMore.press('Enter');
    assert.equal(await pendingCards.count(), 9);
    await pending.getByRole('button', { name: 'Mostrar menos', exact: true }).press('Enter');
    assert.deepEqual(await pendingCards.evaluateAll(cards => cards.map(card => card.dataset.orderId)), initialCards);
    assert.ok(await showMore.evaluate(button => button === document.activeElement));
    await page.getByRole('searchbox').fill('Pessoa de volume 599');
    await pending.getByRole('button', { name: /Pedido #16599/ }).click();
    assert.equal(await page.locator('#modalTitle').textContent(), 'Pedido #16599');
    await page.keyboard.press('Escape');
    await page.goto(`${base}/pages/pedidos.html?id_pedido=16599`);
    await page.locator('#orderModal').waitFor();
    assert.equal(await page.locator('#modalTitle').textContent(), 'Pedido #16599');
    await page.keyboard.press('Escape');
    assert.equal(await pendingCards.count(), 1);
    assert.ok(await pendingCards.first().evaluate(node => node === document.activeElement));
    await pending.getByRole('button', { name: 'Voltar ao início', exact: true }).click();
    assert.deepEqual(await pendingCards.evaluateAll(cards => cards.map(card => card.dataset.orderId)), initialCards);

    const pickedUp = page.getByRole('region', { name: 'Retirado', exact: true });
    const pickedUpCards = pickedUp.locator('.order-card');
    const showMorePickedUp = pickedUp.getByRole('button', { name: 'Mostrar mais', exact: true });
    assert.equal(await pickedUpCards.count(), 3);
    await showMorePickedUp.click();
    assert.deepEqual(await pickedUpCards.evaluateAll(cards => cards.map(card => card.dataset.orderId)), [
        '18000', '18001', '18002', '18003', '18004', '18005'
    ]);
    await showMorePickedUp.press('Enter');
    assert.equal(await pickedUp.getByRole('status').textContent(), '1–7 de 7');
    const showLessPickedUp = pickedUp.getByRole('button', { name: 'Mostrar menos', exact: true });
    assert.ok(await showLessPickedUp.evaluate(button => button === document.activeElement));
    await page.keyboard.press('Enter');
    assert.equal(await pickedUpCards.count(), 3);
    assert.ok(await showMorePickedUp.evaluate(button => button === document.activeElement));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

    const batchIds = Array.from({ length: 105 }, (_, index) => 17000 + index);
    managedOrders.push(...batchIds.map(id => ({ ...managedOrders[1], id_pedido: id, usuario_nome: 'Pessoa de lote' })));
    await page.goto(`${base}/pages/pedidos.html`);
    await page.getByRole('searchbox').fill('Pessoa de lote');
    const approved = page.getByRole('region', { name: 'Aprovado', exact: true });
    const advance = approved.getByRole('button', { name: /Avançar todos os pedidos/ });
    page.once('dialog', dialog => dialog.accept());
    await advance.click();
    await page.locator('#orderBatchFeedback').filter({ hasText: '105 pedido(s) atualizado(s).' }).waitFor();
    assert.deepEqual(batchRequests.map(body => body.orderIds.length), [100, 5]);
    assert.deepEqual(batchRequests.flatMap(body => body.orderIds), batchIds);
    assert.ok(batchRequests.every(body => body.action === 'start_separation'));
    assert.equal(managedOrders.find(order => order.id_pedido === 502).status, 'Aprovado');

    studentCart = Array.from({ length: 30 }, (_, index) => ({ ...item, id_produto: index + 1 }));
    studentOrders = [order, ...Array.from({ length: 30 }, (_, index) => ({
        ...order, id_pedido: index + 100, status: index === 29 ? 'Negado' : 'Devolvido',
        data_pedido: index < 25 ? today : '2020-01-01'
    }))];
    await page.goto(`${base}/pages/seus-pedidos.html`);
    const cartRows = page.locator('#cartItems .table-row');
    await cartRows.first().waitFor();
    assert.equal(await cartRows.count(), 6);
    await page.getByRole('navigation', { name: 'Páginas do carrinho' }).getByRole('button', { name: 'Mostrar mais' }).click();
    assert.equal(await cartRows.first().getAttribute('data-product-id'), '7');
    assert.equal(await cartRows.count(), 6);
    const studentHistory = page.locator('#orderHistory .history-card');
    assert.equal(await page.locator('#studentHistoryCount').textContent(), '25 de 30');
    assert.equal(await studentHistory.count(), 12);
    assert.equal(await page.locator('#studentHistoryPeriod').inputValue(), '30');
    await historyPager.getByRole('button', { name: 'Exibir mais' }).click();
    assert.equal(await studentHistory.count(), 24);
    await historyPager.getByRole('button', { name: 'Exibir menos' }).click();
    assert.equal(await studentHistory.count(), 12);
    await historyPager.getByRole('button', { name: 'Próxima' }).click();
    assert.match(await studentHistory.first().innerText(), /#112/);
    await page.locator('#historyTabs [data-filter="Negado"]').click();
    assert.equal(await studentHistory.count(), 0);
    assert.equal(await page.locator('#studentHistoryCount').textContent(), '0 de 30');
    await page.locator('#studentHistoryPeriod').selectOption('all');
    assert.equal(await studentHistory.count(), 1);
    assert.equal(await page.locator('#studentHistoryCount').textContent(), '1 de 30');
    await studentHistory.first().click();
    assert.equal(await page.locator('#modalNumPedido').textContent(), 'Pedido #129');
    await page.keyboard.press('Escape');
    assert.deepEqual(errors, []);
    console.log('OK: Kanban recolhível, paginação do quadro, históricos e carrinho, busca, modais por teclado e devoluções parciais com danos.');
} finally {
    await browser?.close();
    server.close();
    await once(server, 'close');
}
