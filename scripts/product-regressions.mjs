import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { createServer } from 'node:net';
import postgres from 'postgres';
import sharp from 'sharp';
import { applySchema } from './schema-files.mjs';

const adminUrl = process.env.TEST_DATABASE_URL;
if (!adminUrl || !['localhost', '127.0.0.1'].includes(new URL(adminUrl).hostname)) {
    throw new Error('Defina TEST_DATABASE_URL para um PostgreSQL local de testes com permissão de criar bancos.');
}

const admin = postgres(adminUrl, { max: 1, onnotice() {} });
const name = `chip_products_${randomUUID().replaceAll('-', '')}`;
const url = new URL(adminUrl);
url.pathname = `/${name}`;
let created = false;
let db;
let child;

async function makeDataUrl(format, width, height, color) {
    const pipeline = sharp({
        create: {
            width,
            height,
            channels: format === 'jpeg' ? 3 : 4,
            background: color
        }
    });
    const buffer = format === 'png'
        ? await pipeline.png().toBuffer()
        : format === 'jpeg'
            ? await pipeline.jpeg().toBuffer()
            : await pipeline.webp().toBuffer();
    return `data:image/${format};base64,${buffer.toString('base64')}`;
}

try {
    await admin`CREATE DATABASE ${admin(name)}`;
    created = true;
    Object.assign(process.env, {
        DATABASE_URL: url.href,
        APP_SESSION_SECRET: 'product-test-secret-at-least-32-characters',
        GOOGLE_CLIENT_ID: 'test-client',
        GOOGLE_CLIENT_SECRET: 'test-secret',
        GOOGLE_ALLOWED_DOMAINS: 'aluno.iffar.edu.br,iffarroupilha.edu.br',
        NOTIFICATION_EMAIL_ENABLED: 'false'
    });

    db = (await import('../backend/db.js')).default;
    const setup = await db.reserve();
    try {
        await applySchema(setup);
    } finally {
        setup.release();
    }

    const { upsertGoogleUserProfile } = await import('../backend/services/userProfile.js');
    const { createSessionToken } = await import('../backend/services/sessionAuth.js');
    const {
        ProductConflictError,
        ProductValidationError,
        createProduct,
        updateProduct
    } = await import('../backend/services/productService.js');
    const { addCartItem, checkoutCart } = await import('../backend/services/orderService.js');
    const { CURRENT_TERMS_VERSION } = await import('../backend/services/orderRules.js');

    const student = await upsertGoogleUserProfile({ sub: 'prod-student', email: 'prod.student@aluno.iffar.edu.br', name: 'Estudante Produto' });
    const otherStudent = await upsertGoogleUserProfile({ sub: 'prod-other', email: 'prod.other@aluno.iffar.edu.br', name: 'Outro Estudante' });
    const tech = await upsertGoogleUserProfile({ sub: 'prod-tech', email: 'prod.tech@iffarroupilha.edu.br', name: 'Técnico Produto' });
    const adminUser = await upsertGoogleUserProfile({ sub: 'prod-admin', email: 'prod.admin@iffarroupilha.edu.br', name: 'Admin Produto' });
    await db`UPDATE usuario SET nivel_acesso = 1 WHERE id_usuario = ${tech.id_usuario}`;
    await db`UPDATE usuario SET nivel_acesso = 2 WHERE id_usuario = ${adminUser.id_usuario}`;

    const probe = createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const port = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    const base = `http://localhost:${port}`;

    child = spawn(process.execPath, ['backend/server.js'], {
        env: { ...process.env, NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(port), APP_URL: base },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    let output = '';
    child.stderr.on('data', data => { output += data; });
    await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', code => reject(new Error(`Servidor encerrou (${code}): ${output}`)));
        child.stdout.on('data', data => {
            if (String(data).includes('Servidor rodando')) resolve();
        });
    });

    const tokenFor = user => createSessionToken({
        id: user.auth_user_id,
        email: user.email,
        auth_provider: 'google',
        session_version: user.session_version
    });

    const request = (path, user, method = 'GET', body, extraHeaders = {}) => fetch(base + path, {
        method,
        headers: {
            Origin: base,
            ...(user ? { Authorization: `Bearer ${tokenFor(user)}` } : {}),
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            ...extraHeaders
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'manual'
    });

    const pngPhoto = await makeDataUrl('png', 1200, 900, { r: 20, g: 110, b: 220, alpha: 1 });
    const jpegPhoto = await makeDataUrl('jpeg', 1000, 600, { r: 220, g: 70, b: 30 });
    const webpPhoto = await makeDataUrl('webp', 900, 1100, { r: 30, g: 180, b: 90, alpha: 1 });

    // 1. Cadastro e atualização com PNG, JPEG e WebP gerando foto_webp (<= 800x800) e foto_miniatura (<= 320x320).
    const assertStoredVariants = async (productId) => {
        const [row] = await db`SELECT foto_webp, foto_miniatura FROM produto WHERE id_produto = ${productId}`;
        assert.ok(Buffer.isBuffer(row?.foto_webp), 'foto_webp deve ser gravada');
        assert.ok(Buffer.isBuffer(row?.foto_miniatura), 'foto_miniatura deve ser gravada');
        const fullMeta = await sharp(row.foto_webp).metadata();
        const thumbMeta = await sharp(row.foto_miniatura).metadata();
        assert.equal(fullMeta.format, 'webp');
        assert.equal(thumbMeta.format, 'webp');
        assert.ok(fullMeta.width <= 800 && fullMeta.height <= 800, `foto_webp excedeu 800x800: ${fullMeta.width}x${fullMeta.height}`);
        assert.ok(thumbMeta.width <= 320 && thumbMeta.height <= 320, `foto_miniatura excedeu 320x320: ${thumbMeta.width}x${thumbMeta.height}`);
        return row;
    };

    const createPngRes = await request('/api/produtos', tech, 'POST', {
        nome: 'Multímetro Digital',
        descricao_produto: 'Equipamento de medição com imagem PNG',
        estoque_total: 4,
        cor: 'Amarelo',
        foto_produto: pngPhoto,
        categorias: ['Instrumentos']
    });
    assert.equal(createPngRes.status, 201);
    const createdPng = (await createPngRes.json()).produto;
    assert.equal(createdPng.foto_produto, `/api/produtos/${createdPng.id_produto}/foto`);
    const initialVariants = await assertStoredVariants(createdPng.id_produto);

    const updateJpegRes = await request(`/api/produtos/${createdPng.id_produto}`, tech, 'PATCH', {
        foto_produto: jpegPhoto
    });
    assert.equal(updateJpegRes.status, 200);
    const afterJpegVariants = await assertStoredVariants(createdPng.id_produto);
    assert.equal(Buffer.compare(initialVariants.foto_webp, afterJpegVariants.foto_webp) !== 0, true);

    const updateWebpRes = await request(`/api/produtos/${createdPng.id_produto}`, adminUser, 'PATCH', {
        foto_produto: webpPhoto
    });
    assert.equal(updateWebpRes.status, 200);
    const afterWebpVariants = await assertStoredVariants(createdPng.id_produto);
    assert.equal(Buffer.compare(afterJpegVariants.foto_webp, afterWebpVariants.foto_webp) !== 0, true);

    const createJpegRes = await request('/api/produtos', tech, 'POST', {
        nome: 'Fonte de Bancada',
        descricao_produto: 'Fonte regulável com imagem JPEG',
        estoque_total: 3,
        foto_produto: jpegPhoto,
        categorias: ['Fontes']
    });
    assert.equal(createJpegRes.status, 201);
    const createdJpeg = (await createJpegRes.json()).produto;
    await assertStoredVariants(createdJpeg.id_produto);

    const createWebpRes = await request('/api/produtos', adminUser, 'POST', {
        nome: 'Osciloscópio Portátil',
        descricao_produto: 'Equipamento com imagem WebP',
        estoque_total: 2,
        foto_produto: webpPhoto,
        categorias: ['Instrumentos']
    });
    assert.equal(createWebpRes.status, 201);
    const createdWebp = (await createWebpRes.json()).produto;
    await assertStoredVariants(createdWebp.id_produto);

    // 2. Rota GET /api/produtos/:id/foto e ?size=thumb com image/webp, Cache-Control, ETag e 304 Not Modified.
    for (const [path, maxSize] of [
        [`/api/produtos/${createdPng.id_produto}/foto`, 800],
        [`/api/produtos/${createdPng.id_produto}/foto?size=thumb`, 320]
    ]) {
        const photoRes = await request(path);
        assert.equal(photoRes.status, 200);
        assert.match(photoRes.headers.get('content-type') || '', /^image\/webp\b/);
        assert.equal(photoRes.headers.get('cache-control'), 'private, no-cache');
        const etag = photoRes.headers.get('etag');
        assert.ok(etag, `ETag ausente para ${path}`);
        const photoBytes = Buffer.from(await photoRes.arrayBuffer());
        const meta = await sharp(photoBytes).metadata();
        assert.equal(meta.format, 'webp');
        assert.ok(meta.width <= maxSize && meta.height <= maxSize);

        const cachedStatus = await new Promise((resolve, reject) => {
            const req = http.get(base + path, { headers: { Origin: base, 'If-None-Match': etag } }, response => {
                response.resume();
                resolve(response.statusCode);
            });
            req.on('error', reject);
        });
        assert.equal(cachedStatus, 304);
    }

    // 3. Unicidade case-insensitive de nome (produto_nome_lower_key -> 409 / ProductConflictError).
    await assert.rejects(
        createProduct({
            nome: 'multímetro digital',
            descricao_produto: 'Duplicado case-insensitive',
            estoque_total: 1,
            foto_produto: pngPhoto,
            categorias: ['Instrumentos']
        }),
        ProductConflictError
    );
    const conflictCreateRes = await request('/api/produtos', tech, 'POST', {
        nome: 'MULTÍMETRO DIGITAL',
        descricao_produto: 'Duplicado via HTTP',
        estoque_total: 1,
        foto_produto: pngPhoto,
        categorias: ['Instrumentos']
    });
    assert.equal(conflictCreateRes.status, 409);

    await assert.rejects(
        updateProduct(createdJpeg.id_produto, { nome: 'multímetro digital' }),
        ProductConflictError
    );
    const conflictUpdateRes = await request(`/api/produtos/${createdJpeg.id_produto}`, tech, 'PATCH', {
        nome: 'Multímetro DIGITAL'
    });
    assert.equal(conflictUpdateRes.status, 409);

    // 4. Concorrência otimista com estoque_anterior.
    await assert.rejects(
        updateProduct(createdJpeg.id_produto, { estoque_total: 5 }),
        ProductValidationError
    );
    const missingPrevRes = await request(`/api/produtos/${createdJpeg.id_produto}`, tech, 'PATCH', {
        estoque_total: 5
    });
    assert.equal(missingPrevRes.status, 400);

    await assert.rejects(
        updateProduct(createdJpeg.id_produto, { estoque_total: 5, estoque_anterior: 99 }),
        ProductConflictError
    );
    const stalePrevRes = await request(`/api/produtos/${createdJpeg.id_produto}`, tech, 'PATCH', {
        estoque_total: 5,
        estoque_anterior: 99
    });
    assert.equal(stalePrevRes.status, 409);

    const validStockRes = await request(`/api/produtos/${createdJpeg.id_produto}`, tech, 'PATCH', {
        estoque_total: 5,
        estoque_anterior: 3
    });
    assert.equal(validStockRes.status, 200);
    assert.equal((await validStockRes.json()).produto.estoque_total, 5);

    // 5. Regras de visibilidade da foto.
    const visibilityItem = await createProduct({
        nome: 'Kit Visibilidade',
        descricao_produto: 'Teste de visibilidade de foto',
        estoque_total: 1,
        foto_produto: pngPhoto,
        categorias: ['Teste']
    });

    assert.equal((await request(`/api/produtos/${visibilityItem.id_produto}/foto`)).status, 200);
    await addCartItem(student.id_usuario, visibilityItem.id_produto, 1);
    await updateProduct(visibilityItem.id_produto, { estoque_total: 0, estoque_anterior: 1 });

    // Estoque 0: visitante e outro estudante recebem 404; estudante com item no carrinho e equipe veem 200.
    assert.equal((await request(`/api/produtos/${visibilityItem.id_produto}/foto`)).status, 404);
    assert.equal((await request(`/api/produtos/${visibilityItem.id_produto}/foto?size=thumb`)).status, 404);
    assert.equal((await request(`/api/produtos/${visibilityItem.id_produto}/foto`, otherStudent)).status, 404);
    assert.equal((await request(`/api/produtos/${visibilityItem.id_produto}/foto`, student)).status, 200);
    assert.equal((await request(`/api/produtos/${visibilityItem.id_produto}/foto?size=thumb`, student)).status, 200);
    assert.equal((await request(`/api/produtos/${visibilityItem.id_produto}/foto`, tech)).status, 200);
    assert.equal((await request(`/api/produtos/${visibilityItem.id_produto}/foto`, adminUser)).status, 200);

    // Restaura estoque para finalizar o pedido e então arquiva o item: estudante com pedido e equipe continuam vendo.
    await updateProduct(visibilityItem.id_produto, { estoque_total: 1, estoque_anterior: 0 });
    await checkoutCart(student.id_usuario, { durationDays: 7, acceptedTerms: true, termsVersion: CURRENT_TERMS_VERSION });
    await updateProduct(visibilityItem.id_produto, { archived: true });

    assert.equal((await request(`/api/produtos/${visibilityItem.id_produto}/foto`)).status, 404);
    assert.equal((await request(`/api/produtos/${visibilityItem.id_produto}/foto`, otherStudent)).status, 404);
    assert.equal((await request(`/api/produtos/${visibilityItem.id_produto}/foto`, student)).status, 200);
    assert.equal((await request(`/api/produtos/${visibilityItem.id_produto}/foto`, tech)).status, 200);
    assert.equal((await request(`/api/produtos/${visibilityItem.id_produto}/foto`, adminUser)).status, 200);

    // Item arquivado com estoque > 0 sem carrinho/pedido: visitante e estudante recebem 404; técnico e admin veem 200.
    await updateProduct(createdWebp.id_produto, { archived: true });
    assert.equal((await request(`/api/produtos/${createdWebp.id_produto}/foto`)).status, 404);
    assert.equal((await request(`/api/produtos/${createdWebp.id_produto}/foto`, student)).status, 404);
    assert.equal((await request(`/api/produtos/${createdWebp.id_produto}/foto`, tech)).status, 200);
    assert.equal((await request(`/api/produtos/${createdWebp.id_produto}/foto`, adminUser)).status, 200);

    // 6. Conversão preguiçosa sob demanda de foto legada em /assets/logo.png.
    const logoBytes = await readFile(new URL('../frontend/assets/logo.png', import.meta.url));
    const logoDataUrl = `data:image/png;base64,${logoBytes.toString('base64')}`;
    const [legacyDataRow] = await db`
        INSERT INTO produto (nome, descricao_produto, estoque_total, foto_produto, id_statusproduto)
        SELECT 'Legado Data URL Logo', 'Foto legada sem variantes WebP', 2, ${logoDataUrl}, id_statusproduto
        FROM status_produto WHERE status_produto = 'Disponível'
        RETURNING id_produto, foto_webp, foto_miniatura
    `;
    assert.equal(legacyDataRow.foto_webp, null);
    assert.equal(legacyDataRow.foto_miniatura, null);

    const lazyFullRes = await request(`/api/produtos/${legacyDataRow.id_produto}/foto`);
    assert.equal(lazyFullRes.status, 200);
    assert.match(lazyFullRes.headers.get('content-type') || '', /^image\/webp\b/);
    const lazyThumbRes = await request(`/api/produtos/${legacyDataRow.id_produto}/foto?size=thumb`);
    assert.equal(lazyThumbRes.status, 200);
    assert.match(lazyThumbRes.headers.get('content-type') || '', /^image\/webp\b/);
    await assertStoredVariants(legacyDataRow.id_produto);

    const [legacyHrefRow] = await db`
        INSERT INTO produto (nome, descricao_produto, estoque_total, foto_produto, id_statusproduto)
        SELECT 'Legado Caminho Logo', 'Foto legada por caminho estático', 2, '/assets/logo.png', id_statusproduto
        FROM status_produto WHERE status_produto = 'Disponível'
        RETURNING id_produto
    `;
    const legacyHrefRes = await request(`/api/produtos/${legacyHrefRow.id_produto}/foto`);
    assert.equal(legacyHrefRes.status, 302);
    assert.equal(legacyHrefRes.headers.get('location'), '/assets/logo.png');
    assert.equal((await request('/assets/logo.png')).status, 200);

    console.log('OK: conversão WebP/miniatura para PNG/JPEG/WebP, cache privado/ETag/304, unicidade case-insensitive, concorrência otimista, visibilidade da foto e conversão preguiçosa legada.');
} finally {
    if (child && child.exitCode === null) {
        child.kill();
        await once(child, 'exit');
    }
    if (db) await db.end({ timeout: 2 });
    if (created) await admin`DROP DATABASE ${admin(name)}`;
    await admin.end();
}
