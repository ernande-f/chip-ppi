import assert from 'node:assert/strict';
import { once } from 'node:events';
import { deflateSync } from 'node:zlib';
import express from 'express';
import { chromium } from 'playwright';

const image = { name: 'componente.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL1sAAAAASUVORK5CYII=', 'base64') };
const product = { id_produto: 1, nome: 'Arduino', descricao_produto: 'Placa para projetos', estoque_total: 5, categorias: ['Componentes'], status_produto: 'Disponível', cor: 'Azul' };
const writes = [];

function crc32(buffer) {
    let crc = 0xffffffff;
    for (let i = 0; i < buffer.length; i += 1) {
        crc ^= buffer[i];
        for (let bit = 0; bit < 8; bit += 1) {
            crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
        }
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const typeBuffer = Buffer.from(type, 'ascii');
    const lengthBuffer = Buffer.alloc(4);
    lengthBuffer.writeUInt32BE(data.length, 0);
    const crcBuffer = Buffer.alloc(4);
    crcBuffer.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
    return Buffer.concat([lengthBuffer, typeBuffer, data, crcBuffer]);
}

function createLargeValidPng(width = 1000, height = 800) {
    const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 2; // RGB
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const rowBytes = 1 + width * 3;
    const raw = Buffer.alloc(rowBytes * height);
    for (let y = 0; y < height; y += 1) {
        const rowStart = y * rowBytes;
        raw[rowStart] = 0; // filter: none
        for (let x = 0; x < width; x += 1) {
            const offset = rowStart + 1 + x * 3;
            raw[offset] = (x + y) & 255;
            raw[offset + 1] = (x * 2 + 40) & 255;
            raw[offset + 2] = (y * 2 + 80) & 255;
        }
    }

    const idat = deflateSync(raw, { level: 0 });
    return Buffer.concat([
        signature,
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', idat),
        pngChunk('IEND', Buffer.alloc(0))
    ]);
}

const largeValidImage = {
    name: 'foto-alta-resolucao.png',
    mimeType: 'image/png',
    buffer: createLargeValidPng(1000, 800)
};
assert.ok(largeValidImage.buffer.length > 2 * 1024 * 1024, 'Imagem de teste deve exceder 2 MB');

const app = express();
const parseProductJson = express.json({ limit: '8mb' });
app.get('/api/session', (_req, res) => res.json({ user: { email: 'admin@example.test' }, profile: { nome: 'Equipe CHIP', nivel_acesso: 2 } }));
app.get('/api/notificacoes', (_req, res) => res.json({ notificacoes: [], nao_lidas: 0 }));
app.get('/api/categorias', (_req, res) => res.json({ categorias: [{ nome_categoria: 'Componentes' }] }));
app.get('/api/produtos', (_req, res) => res.json({ produtos: [product], hasMore: false, isCatalogManager: true }));
app.get('/api/produtos/1', (_req, res) => res.json({ produto: product }));
app.post('/api/produtos', parseProductJson, (req, res) => { writes.push(req.body); res.json({ produto: product }); });
app.patch('/api/produtos/1', parseProductJson, (req, res) => { writes.push(req.body); res.json({ produto: product }); });
app.use(express.json({ limit: '3mb' }));
app.get('/', (_req, res) => res.send('<!doctype html><title>Cadastro concluído</title>'));
app.use(express.static('frontend'));
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
let browser;

async function choosePhotoWithKeyboard(page, id) {
    assert.equal(await page.locator(`#${id}`).evaluate(node => node === document.activeElement), true, 'Tab deve alcançar o seletor nativo de foto');
    assert.ok(await page.locator(`#${id}`).evaluate(node => {
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height >= 44 && getComputedStyle(node).outlineStyle !== 'none';
    }), 'Seletor deve estar visível, com foco e alvo de toque adequado');
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Enter');
    await (await chooser).setFiles(image);
}

async function assertPreviewHiddenAndCleared(page) {
    const state = await page.evaluate(() => {
        const container = document.getElementById('fotoPreviewContainer');
        const img = document.getElementById('fotoPreview');
        return {
            hidden: container.hidden,
            display: getComputedStyle(container).display,
            srcAttr: img.getAttribute('src')
        };
    });
    assert.equal(state.hidden, true, 'Container de prévia deve ficar oculto');
    assert.equal(state.display, 'none', 'Container oculto não deve renderizar');
    assert.equal(state.srcAttr, null, 'src da prévia deve ser limpo sem imagem obsoleta');
}

async function assertPreviewVisible(page, { mimePattern, filename }) {
    await page.waitForFunction(() => {
        const container = document.getElementById('fotoPreviewContainer');
        const img = document.getElementById('fotoPreview');
        return !container.hidden && img.complete && img.naturalWidth > 0;
    });
    const state = await page.evaluate(() => {
        const container = document.getElementById('fotoPreviewContainer');
        const img = document.getElementById('fotoPreview');
        const status = document.getElementById('fotoStatus');
        const name = document.getElementById('fotoPreviewName');
        const removeBtn = document.getElementById('btnRemoverFoto');
        const rect = container.getBoundingClientRect();
        const btnRect = removeBtn.getBoundingClientRect();
        return {
            hidden: container.hidden,
            src: img.getAttribute('src') || '',
            alt: img.alt,
            statusRole: status.getAttribute('role'),
            statusLive: status.getAttribute('aria-live'),
            statusText: status.textContent || '',
            statusError: status.dataset.error || '',
            nameText: name.textContent || '',
            fitsViewport: rect.left >= 0 && rect.right <= window.innerWidth + 1,
            btnHeight: btnRect.height
        };
    });
    assert.equal(state.hidden, false);
    assert.match(state.src, mimePattern);
    assert.equal(state.alt, 'Pré-visualização da foto do item');
    assert.equal(state.statusRole, 'status');
    assert.equal(state.statusLive, 'polite');
    assert.equal(state.statusError, '');
    assert.ok(state.nameText.includes(filename), `Nome da foto deve aparecer na prévia: ${state.nameText}`);
    assert.equal(state.fitsViewport, true, 'Cartão de prévia deve caber na viewport');
    assert.ok(state.btnHeight >= 44, 'Botão de remover foto deve ter alvo de toque >= 44px');
    return state;
}

try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    const errors = [];
    const alerts = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => { alerts.push(dialog.message()); void dialog.dismiss(); });

    for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        await page.goto(`${base}/pages/cadastro-item.html`);
        await page.locator('.chip-header-ready').waitFor();
        await assertPreviewHiddenAndCleared(page);

        await page.locator('#nome').fill('Arduino');
        await page.locator('#descricao').fill('Placa para projetos');
        await page.locator('#estoque').fill('5');
        await page.locator('#categoria-input').fill('Componentes');
        await page.keyboard.press('Enter');
        assert.equal(await page.locator('#btn-salvar').isDisabled(), true, 'Foto continua obrigatória');

        await page.locator('#cor').focus();
        await page.keyboard.press('Tab');
        await choosePhotoWithKeyboard(page, 'foto');
        await page.waitForFunction(() => !document.getElementById('btn-salvar').disabled);
        await assertPreviewVisible(page, { mimePattern: /^data:image\/png;base64,/, filename: 'componente.png' });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Cadastro deve caber em ${width}px`);

        if (width === 320) {
            const invalidCases = [
                {
                    file: { name: 'documento.txt', mimeType: 'text/plain', buffer: Buffer.from('texto invalido') },
                    messagePattern: /JPG, PNG ou WebP|arquivo de imagem/i
                },
                {
                    file: {
                        name: 'animada.gif',
                        mimeType: 'image/gif',
                        buffer: Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
                    },
                    messagePattern: /JPG, PNG ou WebP/i
                },
                {
                    file: { name: 'corrompida.png', mimeType: 'image/png', buffer: Buffer.from('not-a-valid-png') },
                    messagePattern: /válida|corrompido/i
                },
                {
                    file: { name: 'muito-grande.png', mimeType: 'image/png', buffer: Buffer.alloc(5 * 1024 * 1024 + 1, 1) },
                    messagePattern: /5 MB/i
                }
            ];

            for (const { file, messagePattern } of invalidCases) {
                const alertsBefore = alerts.length;
                await page.locator('#foto').setInputFiles(file);
                await page.waitForFunction(() => document.getElementById('foto').files.length === 0);
                assert.equal(await page.locator('#btn-salvar').isDisabled(), true);
                await assertPreviewHiddenAndCleared(page);
                assert.equal(alerts.length, alertsBefore + 1);
                assert.match(alerts.at(-1), messagePattern);
                assert.equal(await page.locator('#fotoStatus').getAttribute('data-error'), 'true');
            }

            const alertsBeforeLarge = alerts.length;
            await page.locator('#foto').setInputFiles(largeValidImage);
            await page.waitForFunction(() => !document.getElementById('btn-salvar').disabled);
            assert.equal(alerts.length, alertsBeforeLarge, 'Imagem <= 5 MB válida deve ser aceita sem alerta de erro');
            const preservedPreview = await assertPreviewVisible(page, {
                mimePattern: /^data:image\/png;base64,/,
                filename: 'foto-alta-resolucao.png'
            });
            assert.match(preservedPreview.statusText, /^Foto selecionada: foto-alta-resolucao\.png/i);
            assert.ok(preservedPreview.src.length <= 7_200_000, 'Data URL deve respeitar o limite de 5 MB do arquivo');
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Prévia deve caber em 320px');

            await page.locator('#btnRemoverFoto').click();
            await assertPreviewHiddenAndCleared(page);
            assert.equal(await page.locator('#btn-salvar').isDisabled(), true);
            assert.equal(await page.locator('#foto').evaluate(node => node === document.activeElement), true, 'Remover foto deve devolver foco ao input de foto');

            await page.locator('#foto').setInputFiles(largeValidImage);
            await page.waitForFunction(() => !document.getElementById('btn-salvar').disabled);

            await page.locator('#foto').setInputFiles([]);
            await assertPreviewHiddenAndCleared(page);
            assert.equal(await page.locator('#btn-salvar').isDisabled(), true);

            await page.locator('#foto').setInputFiles(largeValidImage);
            await page.waitForFunction(() => !document.getElementById('btn-salvar').disabled);
        }

        if (width === 1280) {
            await page.evaluate(() => { document.documentElement.dataset.contrast = 'high'; });
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Alto contraste deve caber em 1280px');
            await page.setViewportSize({ width: 640, height: 422 });
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Prévia deve caber em zoom 200% (640px)');
            await page.setViewportSize({ width: 1280, height: 844 });
            await page.evaluate(() => { delete document.documentElement.dataset.contrast; });
        }

        await page.locator('#btn-salvar').focus();
        const create = page.waitForResponse(response => response.url().endsWith('/api/produtos') && response.request().method() === 'POST');
        await page.keyboard.press('Enter');
        await create;
        await page.waitForURL(`${base}/`);
        assert.match(writes.at(-1).foto_produto, /^data:image\/png;base64,/i);
        assert.ok(writes.at(-1).foto_produto.length <= 7_200_000, 'Payload de foto enviado deve respeitar o limite do servidor');

        await page.goto(`${base}/pages/index-tec.html`);
        await page.locator('.btn-edit-item').first().click();
        await page.locator('#modalAlterar').waitFor({ state: 'visible' });
        if (width === 320) {
            await page.locator('#fileInput').setInputFiles({
                name: 'animada.gif',
                mimeType: 'image/gif',
                buffer: Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
            });
            await page.waitForFunction(() => document.getElementById('editPhotoStatus').dataset.error === 'true');
            assert.equal(await page.locator('#editPhotoStatus').getAttribute('data-error'), 'true');
            assert.match(await page.locator('#editPhotoStatus').textContent(), /JPG, PNG ou WebP/i);
        }
        await page.locator('#editColor').focus();
        await page.keyboard.press('Tab');
        await choosePhotoWithKeyboard(page, 'fileInput');
        await page.waitForFunction(() => document.getElementById('itemImagePreview').src.startsWith('data:image/png;base64,'));
        assert.equal(await page.locator('#editPhotoStatus').getAttribute('data-error'), null);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Editor deve caber em ${width}px`);
        const update = page.waitForResponse(response => response.url().endsWith('/api/produtos/1') && response.request().method() === 'PATCH');
        await page.locator('.btn-concluir').focus();
        await page.keyboard.press('Enter');
        await update;
        assert.match(writes.at(-1).foto_produto, /^data:image\/png;base64,/);
    }
    assert.deepEqual(errors, []);
    assert.equal(writes.length, 6);
    console.log('OK: prévia acessível, envio direto até 5 MB em JPG/PNG/WebP, limpeza em erro/remoção, alto contraste, zoom 200%, #editPhotoStatus e persistência no cadastro/editor em 320/390/1280px.');
} finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
}
