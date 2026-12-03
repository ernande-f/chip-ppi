import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { chromium } from 'playwright';

let cart = [];
let notifications = [];
let roleLevel = 0;
let failUnread = false;
let emailDelivery = { habilitado: true, fila: [{ estado: 'enviado', total: 12 }, { estado: 'pendente', total: 1 }] };
const products = () => [1, 2, 3].map(id => ({ id_produto: id, nome: `Componente ${id}`, quantidade: 1, estoque_total: 3 }));
const notices = () => [1, 2, 3].map(id => ({ id_notificacao: id, mensagem: `O pedido #${id} foi aprovado.`, href: `/pedidos?id_pedido=${id}`, criada_em: new Date().toISOString(), lida_em: null }));
const app = express();
app.use(express.json());
app.get('/api/session', (_req, res) => res.json({ user: { email: 'teste@example.invalid' }, profile: { nome: 'Teste de Foco', nivel_acesso: roleLevel } }));
app.get('/api/notificacoes/envios', (_req, res) => res.json(emailDelivery));
app.get('/api/pedidos', (_req, res) => res.json({ pedidos: [] }));
app.get('/api/carrinho', (_req, res) => setTimeout(() => res.json({ itens: cart }), 40));
app.patch('/api/carrinho/itens/:id', (req, res) => {
    cart.find(item => item.id_produto === Number(req.params.id)).quantidade = req.body.quantity;
    setTimeout(() => res.json({}), 40);
});
app.delete('/api/carrinho/itens/:id', (req, res) => {
    cart = cart.filter(item => item.id_produto !== Number(req.params.id));
    setTimeout(() => res.json({}), 40);
});
app.get('/api/notificacoes', (req, res) => {
    if (failUnread && req.query.page && req.query.unreadOnly === 'true') {
        return res.status(500).json({ message: 'Falha ao carregar notificações.' });
    }
    const unread = notifications.filter(item => !item.lida_em);
    const items = req.query.unreadOnly === 'true' ? unread : notifications;
    const start = (Number(req.query.page || 1) - 1) * 20;
    setTimeout(() => res.json({ notificacoes: items.slice(start, start + 20), nao_lidas: unread.length, total: items.length, totalPages: Math.ceil(items.length / 20) }), 40);
});
app.patch('/api/notificacoes/:id/lida', (req, res) => {
    notifications.find(item => item.id_notificacao === Number(req.params.id)).lida_em = '2026-11-05T13:00:00Z';
    setTimeout(() => res.json({}), 40);
});
app.patch('/api/notificacoes/lidas', (_req, res) => {
    notifications.forEach(item => { item.lida_em = '2026-11-05T13:00:00Z'; });
    setTimeout(() => res.json({}), 40);
});
app.use(express.static('frontend'));
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const waitFocus = selector => page.waitForFunction(selector => document.activeElement?.matches(selector), selector);
    for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        cart = products();
        await page.goto(`${base}/pages/seus-pedidos.html`);
        await page.locator('#cartItems [data-product-id="3"]').waitFor();
        assert.equal(await page.evaluate(() => document.activeElement.tagName), 'BODY', 'Carregamento inicial não deve roubar o foco');
        const plus = '#cartItems [data-product-id="1"] [data-cart-action="plus"]';
        await page.locator(plus).focus();
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('[data-product-id="1"] .qty-value')?.textContent === '2');
        await waitFocus(plus);
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('[data-product-id="1"] .qty-value')?.textContent === '3');
        await waitFocus('[data-product-id="1"] [data-cart-action="minus"]');

        await page.locator('[data-product-id="1"] [data-cart-action="remove"]').focus();
        await page.keyboard.press('Enter');
        await waitFocus('[data-product-id="2"] [data-cart-action="remove"]');
        await page.locator('[data-product-id="3"] [data-cart-action="remove"]').focus();
        await page.keyboard.press('Enter');
        await waitFocus('[data-product-id="2"] [data-cart-action="remove"]');
        await page.keyboard.press('Enter');
        await waitFocus('#cartItems .empty-state');

        cart = products();
        await page.reload();
        await page.locator(plus).focus();
        await page.keyboard.press('Enter');
        await page.locator('#orderJustification').focus();
        await page.waitForFunction(() => document.querySelector('[data-product-id="1"] .qty-value')?.textContent === '2');
        await waitFocus('#orderJustification');

        notifications = notices();
        await page.goto(`${base}/pages/notificacoes.html`);
        await page.locator('[data-notification-id="3"]').waitFor();
        assert.equal(await page.locator('#filterAll').getAttribute('aria-pressed'), 'true');
        assert.equal(await page.locator('#unreadOnly').getAttribute('aria-pressed'), 'false');
        assert.equal(await page.locator('#unreadCountBadge').innerText(), '3');
        assert.ok(await page.locator('.notification-card.unread').first().evaluate(node => {
            const style = getComputedStyle(node);
            return ['Top', 'Right', 'Bottom', 'Left'].every(side =>
                style[`border${side}Width`] === '2px' && style[`border${side}Color`] === 'rgb(242, 169, 51)')
                && node.querySelector('.notification-state')?.textContent === 'Não lida';
        }));
        assert.ok(await page.evaluate(() => {
            const targets = [...document.querySelectorAll('#filterAll, #unreadOnly, #readAll, #previousPage, #nextPage, #notificationsList a, #notificationsList button')];
            return targets.every(node => node.getBoundingClientRect().height >= 44);
        }), `Alvos de toque menores que 44px em ${width}px`);
        assert.equal(await page.evaluate(() => document.activeElement.tagName), 'BODY');
        await page.locator('#unreadOnly').focus();
        await page.keyboard.press('Space');
        await page.waitForFunction(() => document.querySelector('#unreadOnly')?.disabled === false);
        assert.equal(await page.locator('#unreadOnly').getAttribute('aria-pressed'), 'true');
        assert.equal(await page.locator('#filterAll').getAttribute('aria-pressed'), 'false');
        await waitFocus('#unreadOnly');
        await page.locator('[data-notification-id="1"] button').focus();
        await page.keyboard.press('Enter');
        await waitFocus('[data-notification-id="2"] button');
        await page.locator('[data-notification-id="3"] button').focus();
        await page.keyboard.press('Enter');
        await waitFocus('[data-notification-id="2"] button');
        await page.keyboard.press('Enter');
        await waitFocus('#notificationStatus');
        assert.equal(await page.locator('#notificationsList article').count(), 0);
        await page.locator('.notification-empty-state .btn-empty-action').click();
        await page.locator('[data-notification-id="1"]').waitFor();
        assert.equal(await page.locator('#filterAll').getAttribute('aria-pressed'), 'true');
        await waitFocus('#filterAll');

        notifications = notices();
        await page.reload();
        await page.locator('[data-notification-id="1"] button').focus();
        await page.keyboard.press('Enter');
        await waitFocus('[data-notification-id="1"] a');
        await page.locator('#readAll').focus();
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelectorAll('#notificationsList button').length === 0);
        await waitFocus('#notificationStatus');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Transbordamento em ${width}px`);
    }
    const [notice] = notices();
    notifications = Array.from({ length: 300 }, (_, index) => ({ ...notice, id_notificacao: index + 1 }));
    await page.setViewportSize({ width: 320, height: 800 });
    await page.reload();
    await page.locator('[data-notification-id="1"]').waitFor();
    const cards = page.locator('#notificationsList article');
    assert.equal(await cards.count(), 20);
    assert.ok(await page.locator('#nextPage').evaluate(node => node.getBoundingClientRect().bottom < document.querySelector('#notificationsList').getBoundingClientRect().top));
    await page.locator('#nextPage').focus();
    await page.keyboard.press('Enter');
    await page.locator('[data-notification-id="21"]').waitFor();
    assert.equal(await cards.count(), 20);
    await waitFocus('#nextPage');

    const now = Date.parse('2026-12-03T02:30:00Z');
    await page.clock.setFixedTime(new Date(now));
    const daysAgo = days => new Date(now - days * 86400000).toISOString();
    roleLevel = 2;
    notifications = [
        { id_notificacao: 101, mensagem: 'O pedido #10 foi aprovado. Você tem 10 dias corridos para retirar.', href: '/pedidos?id_pedido=10', criada_em: daysAgo(0), lida_em: null },
        { id_notificacao: 102, mensagem: 'O pedido #11 está pronto para retirada. Confira a data limite.', href: '/pedidos?id_pedido=11', criada_em: daysAgo(0), lida_em: null },
        { id_notificacao: 103, mensagem: 'A renovação do pedido #12 foi aprovada.', href: '/pedidos?id_pedido=12', criada_em: daysAgo(2), lida_em: daysAgo(1) },
        { id_notificacao: 104, mensagem: 'O prazo de devolução do pedido #13 termina em 2 dia(s).', href: '/pedidos?id_pedido=13', criada_em: daysAgo(3), lida_em: null },
        { id_notificacao: 105, mensagem: 'A devolução do pedido #14 foi concluída.', href: '/pedidos?id_pedido=14', criada_em: daysAgo(3), lida_em: daysAgo(2) },
        { id_notificacao: 106, mensagem: 'O pedido #15 foi negado. Motivo: estoque.', href: '/pedidos?id_pedido=15', criada_em: daysAgo(12), lida_em: null },
        { id_notificacao: 107, mensagem: 'A administração atualizou sua conta. Nível: solicitante.', href: '/perfil', criada_em: daysAgo(14), lida_em: daysAgo(13) }
    ];
    await page.reload();
    await page.locator('[data-notification-id="107"]').waitFor();
    assert.deepEqual(
        await page.locator('.notification-group-heading').allInnerTexts(),
        ['HOJE', 'ESTA SEMANA', 'ANTERIORES'].map(text => text)
    );
    assert.deepEqual(
        await page.locator('.notification-category').allInnerTexts(),
        ['Aprovado', 'Pronto para retirada', 'Renovação', 'Prazo', 'Devolução', 'Atenção', 'Conta e acesso']
    );
    assert.equal(await page.locator('[data-notification-id="104"]').locator('xpath=ancestor::section[1]').getAttribute('aria-labelledby'),
        'notification-group-anteriores');
    assert.equal(await page.locator('[data-notification-id="101"] time').getAttribute('datetime'), daysAgo(0));
    failUnread = true;
    await page.locator('#unreadOnly').click();
    await page.locator('#notificationStatus[data-error="true"]').waitFor();
    await waitFocus('#unreadOnly');
    assert.equal(await page.locator('#filterAll').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#notificationsList article').count(), 7);
    failUnread = false;
    await page.locator('#emailStatus > summary').click();
    await page.locator('#emailDelivery > p').first().waitFor();
    assert.equal(await page.locator('#emailStatusPill').innerText(), 'Ativo');
    assert.equal(await page.locator('#emailDelivery .email-kpi').count(), 2);

    await page.evaluate(() => {
        document.documentElement.dataset.contrast = 'high';
        document.documentElement.style.fontSize = '200%';
    });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Transbordamento em 320px @ 200% font com alto contraste');
    assert.deepEqual(errors, []);
    console.log('OK: carrinho e notificações preservam foco, escolhem vizinho/resumo e não roubam foco inicial ou movido durante a resposta em 320/390/1280px.');
} finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
}
