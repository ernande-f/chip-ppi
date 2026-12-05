import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { chromium } from 'playwright';

function luminance(color) {
    const channels = color.match(/[\d.]+/g).slice(0, 3).map(Number).map(value => {
        const channel = value / 255;
        return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    });
    return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
}

const app = express();
app.get('/api/session', (_req, res) => res.json({ user: { email: 'test@example.invalid' }, profile: { nome: 'Pessoa Teste', nivel_acesso: 0 } }));
app.get('/api/categorias', (_req, res) => res.json({ categorias: [] }));
app.get('/api/notificacoes', (_req, res) => res.json({ notificacoes: [], nao_lidas: 0 }));
app.get('/api/pedidos', (_req, res) => res.json({ pedidos: [] }));
app.get('/api/carrinho', (_req, res) => res.json({ itens: [{ id_produto: 1, nome: 'Arduino', cor: 'Azul', quantidade: 1, estoque_total: 5 }] }));
app.get('/api/produtos', (_req, res) => res.json({ produtos: [{ id_produto: 1, nome: 'Arduino', descricao_produto: 'Placa para teste de contraste.', estoque_total: 5, categorias: ['Componentes'] }], hasMore: false }));
app.use(express.static('frontend'));
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
let browser;
try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    const errors = [];
    const measured = [];
    page.on('pageerror', error => errors.push(error.message));
    for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        for (const [file, selector] of [['login', '.btn-entrar'], ['pagina-inicial', '.add-btn']]) {
            await page.goto(`http://127.0.0.1:${server.address().port}/pages/${file}.html`);
            const button = page.locator(selector);
            await button.waitFor();
            await page.locator('#contrastToggle').waitFor({ state: 'attached' });
            const toggleContrast = () => page.locator('#contrastToggle').click();
            await button.evaluate(node => node.addEventListener('click', event => {
                event.preventDefault();
                event.stopImmediatePropagation();
            }, { capture: true }));
            for (const state of ['normal', 'hover', 'active', 'high', 'high-hover']) {
                if (state === 'normal') await page.mouse.move(1, 1);
                if (state === 'hover') await button.hover();
                if (state === 'active') await page.mouse.down();
                if (state === 'high') {
                    await page.mouse.up();
                    await toggleContrast();
                    assert.equal(await page.locator('html').getAttribute('data-contrast'), 'high');
                }
                if (state === 'high-hover') await button.hover();
                const colors = await button.evaluate(node => {
                    const style = getComputedStyle(node);
                    return { foreground: style.color, background: style.backgroundColor };
                });
                const values = [luminance(colors.foreground), luminance(colors.background)].sort((a, b) => a - b);
                const ratio = (values[1] + .05) / (values[0] + .05);
                assert.ok(ratio >= 4.5, `${file}/${width}px/${state}: contraste ${ratio}:1`);
                measured.push({ file, width, state, ratio: Number(ratio.toFixed(2)) });
            }
            const contrast = page.locator('#contrastToggle');
            await contrast.hover();
            const activeThemeColors = await contrast.evaluate(node => {
                const style = getComputedStyle(node);
                return [style.color, style.backgroundColor];
            });
            const [dark, light] = activeThemeColors.map(luminance).sort((a, b) => a - b);
            assert.ok((light + .05) / (dark + .05) >= 4.5, `${file}/${width}px: botão de contraste ativo`);
            await toggleContrast();
        }

        await page.goto(`http://127.0.0.1:${server.address().port}/pages/seus-pedidos.html`);
        const cartTexts = page.locator('#cartItems .product-details span, .checkout-card .disclaimer');
        const historyControls = page.locator('#historyTabs .tab, #studentHistoryCount, #orderHistory .empty-state');
        await cartTexts.filter({ hasText: 'Disponível:' }).waitFor();
        await page.locator('#orderHistory .empty-state').waitFor();
        for (const theme of ['normal', 'high']) {
            assert.equal(await page.locator('html').getAttribute('data-contrast'), theme);
            const colors = await cartTexts.evaluateAll(nodes => nodes.map(node => {
                const { color } = getComputedStyle(node);
                let target = node;
                while (target && getComputedStyle(target).backgroundColor === 'rgba(0, 0, 0, 0)') {
                    target = target.parentElement;
                }
                return [color, target ? getComputedStyle(target).backgroundColor : 'rgb(255, 255, 255)'];
            }));
            assert.equal(colors.length, 3);
            for (const pair of colors) {
                const [dark, light] = pair.map(luminance).sort((a, b) => a - b);
                const ratio = (light + .05) / (dark + .05);
                assert.ok(ratio >= 4.5, `Carrinho/${width}px/${theme}: contraste ${ratio}:1`);
                measured.push({ file: 'seus-pedidos', width, state: theme, ratio: Number(ratio.toFixed(2)) });
            }
            const historyPairs = await historyControls.evaluateAll(nodes => nodes.map(node => {
                const { color } = getComputedStyle(node);
                let target = node;
                while (target && getComputedStyle(target).backgroundColor === 'rgba(0, 0, 0, 0)') {
                    target = target.parentElement;
                }
                return [color, target ? getComputedStyle(target).backgroundColor : 'rgb(255, 255, 255)'];
            }));
            assert.equal(historyPairs.length, 7);
            for (const pair of historyPairs) {
                const [dark, light] = pair.map(luminance).sort((a, b) => a - b);
                const ratio = (light + .05) / (dark + .05);
                assert.ok(ratio >= 4.5, `Historico/${width}px/${theme}: contraste ${ratio}:1`);
                measured.push({ file: 'seus-pedidos-historico', width, state: theme, ratio: Number(ratio.toFixed(2)) });
            }
            const contrast = page.getByRole('button', { name: 'Alto contraste' });
            await contrast.focus();
            await page.keyboard.press('Enter');
        }
    }
    assert.deepEqual(errors, []);
    console.log(`OK: contraste ≥4,5:1 nos CTAs Google/catálogo e nos textos do carrinho, com tema padrão e alto contraste em 320/390/1280px. Menor razão: ${Math.min(...measured.map(row => row.ratio))}:1.`);
} finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
}
