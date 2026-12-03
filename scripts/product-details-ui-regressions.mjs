import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { chromium } from 'playwright';

const product = { id_produto: 7, nome: 'Placa de desenvolvimento com conexões adicionais',
    descricao_produto: 'Placa para projetos de automação. '.repeat(18) + '\n<b>Características completas.</b>',
    estoque_total: 5, categorias: ['Componentes', 'Prototipagem'], cor: 'Azul', foto_produto: '/api/produtos/7/foto?size=thumb' };
const otherProduct = { id_produto: 8, nome: 'Kit de resistores', descricao_produto: 'Resistores de diferentes valores para prototipagem e testes em protoboard.', estoque_total: 1 };
const products = [product, otherProduct, { ...otherProduct, id_produto: 9, nome: 'Multímetro digital' }];
assert.ok(product.nome.length <= 50);
const app = express();
let mutations = 0;
app.get('/api/session', (_req, res) => res.json({ user: { email: 'test@example.invalid' }, profile: { nome: 'Pessoa Teste', nivel_acesso: 0, recentOrders: [] } }));
app.get('/api/categorias', (_req, res) => res.json({ categorias: [] }));
app.get('/api/notificacoes', (_req, res) => res.json({ notificacoes: [], nao_lidas: 0 }));
app.get('/api/produtos', (_req, res) => res.json({ produtos: products, hasMore: false }));
app.get('/api/produtos/7/foto', (_req, res) => res.sendFile('frontend/assets/processador.png', { root: process.cwd() }));
app.use('/api', (req, res) => { if (req.method !== 'GET') mutations++; res.status(404).json({ message: 'Operação inesperada.' }); });
app.use(express.static('frontend'));
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const catalogUrl = `http://127.0.0.1:${server.address().port}/pages/pagina-inicial.html`;
let browser;
try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const cards = page.locator('#catalogGrid .item-card');
    const card = cards.first();
    const toggle = card.locator('.product-details-toggle');
    const dialog = page.getByRole('dialog', { name: product.nome });
    const close = dialog.getByRole('button', { name: 'Fechar detalhes' });
    const add = dialog.getByRole('button', { name: `Adicionar ao carrinho: ${product.nome}` });
    const catalogLayout = () => cards.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
    const fullyVisible = () => dialog.locator('h2, .product-detail-description').evaluateAll(nodes => nodes.every(node => {
        const dialog = node.closest('dialog');
        const rect = node.getBoundingClientRect();
        const bounds = dialog.getBoundingClientRect();
        return ['none', ''].includes(getComputedStyle(node).webkitLineClamp) && node.scrollHeight <= node.clientHeight + 1
            && rect.left >= bounds.left && rect.right <= bounds.right && dialog.scrollWidth <= dialog.clientWidth + 1;
    }));
    const focused = locator => locator.evaluate(node => node === document.activeElement);
    for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
        await page.goto(catalogUrl);
        await toggle.waitFor();
        await page.locator('.navbar.chip-header-ready').waitFor();
        assert.equal(await toggle.getAttribute('aria-haspopup'), 'dialog');
        assert.equal(await toggle.getAttribute('aria-controls'), 'productDetails');
        assert.equal(await card.locator('.desc').evaluate(node => getComputedStyle(node).webkitLineClamp), '2');
        assert.ok(await toggle.evaluate(node => node.getBoundingClientRect().height >= 44));

        await toggle.focus();
        await toggle.scrollIntoViewIfNeeded();
        const before = await catalogLayout();
        const scrollBefore = await page.evaluate(() => scrollY);
        await page.keyboard.press('Enter');
        await dialog.waitFor();
        assert.equal(await focused(close), true);
        assert.ok(await close.evaluate(node => node.getBoundingClientRect().height >= 44));
        assert.deepEqual(await catalogLayout(), before, `${width}px: os cartões devem conservar suas posições e tamanhos`);
        assert.equal(await card.locator('img').getAttribute('src'), product.foto_produto);
        assert.equal(await dialog.locator('img').getAttribute('src'), '/api/produtos/7/foto');
        assert.equal(await dialog.locator('img').evaluate(node => getComputedStyle(node).objectFit), 'contain');
        assert.equal(await dialog.locator('#productDetailDescription').textContent(), product.descricao_produto);
        assert.equal(await dialog.locator('#productDetailDescription b').count(), 0);
        assert.equal(await dialog.locator('#productDetailStock').textContent(), '5 unidades');
        assert.equal(await dialog.locator('#productDetailCategories').textContent(), 'Componentes, Prototipagem');
        assert.equal(await dialog.locator('#productDetailColor').textContent(), 'Azul');
        assert.equal(await fullyVisible(), true, `${width}px: texto íntegro`);
        await page.keyboard.press('Tab');
        assert.equal(await focused(add), true);
        assert.equal(await page.evaluate(() => scrollY), scrollBefore);
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        assert.equal(await focused(toggle), true);

        await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        await page.keyboard.press('Space');
        await dialog.waitFor();
        assert.equal(await fullyVisible(), true, `${width}px: texto ampliado 200% sem cortes`);
        await add.scrollIntoViewIfNeeded();
        assert.ok(await add.evaluate(node => node.getBoundingClientRect().bottom <= innerHeight));
        await close.click();
        assert.equal(await focused(toggle), true);

        await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
        await cards.nth(1).locator('.product-details-toggle').click();
        const secondDialog = page.getByRole('dialog', { name: otherProduct.nome });
        assert.equal(await secondDialog.locator('#productDetailStock').textContent(), '1 unidade');
        assert.equal(await secondDialog.locator('#productDetailCategories').textContent(), 'Sem categoria');
        assert.equal(await secondDialog.locator('#productDetailColor').textContent(), 'Não informada');
        assert.equal(await secondDialog.locator('img').getAttribute('alt'), '');
        if (width !== 320) await page.screenshot({ path: `/tmp/chip-product-details-${width}.png` });
        await secondDialog.getByRole('button', { name: 'Fechar detalhes' }).click();
    }

    const phone = await browser.newPage({ viewport: { width: 390, height: 720 }, isMobile: true, hasTouch: true });
    phone.on('pageerror', error => errors.push(error.message));
    await phone.goto(catalogUrl);
    await phone.locator('#contrastToggle').tap();
    assert.equal(await phone.locator('html').getAttribute('data-contrast'), 'high');
    const touchToggle = phone.getByRole('button', { name: `Ver detalhes de ${otherProduct.nome}` });
    const touchDialog = phone.getByRole('dialog', { name: otherProduct.nome });
    assert.equal(await touchToggle.evaluate(node => getComputedStyle(node).webkitTapHighlightColor), 'rgba(0, 0, 0, 0)');
    await touchToggle.tap();
    await touchDialog.waitFor();
    await phone.screenshot({ path: '/tmp/chip-product-details-390-contrast.png' });
    await touchDialog.getByRole('button', { name: 'Fechar detalhes' }).tap();
    await touchDialog.waitFor({ state: 'hidden' });
    assert.equal(await focused(touchToggle), true);

    assert.equal(mutations, 0, 'Consultar detalhes não altera o carrinho');
    assert.deepEqual(errors, []);
    console.log('OK: janela de detalhes sem deslocar o catálogo, foto inteira, teclado, foco, toque, alto contraste e ampliação 200% em 320/390/1280px.');
} finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
}
