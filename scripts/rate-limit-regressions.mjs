import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import postgres from 'postgres';
import sharp from 'sharp';
import { applySchema } from './schema-files.mjs';

const adminUrl = process.env.TEST_DATABASE_URL;
if (!adminUrl || !['localhost', '127.0.0.1'].includes(new URL(adminUrl).hostname)) {
    throw new Error('Defina TEST_DATABASE_URL para um PostgreSQL local de testes com permissão de criar bancos.');
}

const admin = postgres(adminUrl, { max: 1, onnotice() {} });
const name = `chip_rate_limit_${randomUUID().replaceAll('-', '')}`;
const url = new URL(adminUrl);
url.pathname = `/${name}`;
const appUrl = 'http://localhost:3000';

let db, child, created = false;

async function startServer(env) {
    const proc = spawn(process.execPath, ['backend/server.js'], {
        env: { ...process.env, ...env },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    let stderr = '';
    const base = await new Promise((resolve, reject) => {
        const onExit = code => reject(new Error(`Servidor terminou prematuramente (${code}): ${stderr}`));
        proc.once('error', reject);
        proc.once('exit', onExit);
        proc.stderr.on('data', data => { stderr += String(data); });
        proc.stdout.on('data', data => {
            const match = String(data).match(/http:\/\/localhost:\d+/);
            if (match) {
                proc.off('exit', onExit);
                resolve(match[0]);
            }
        });
    });
    return { proc, base };
}

try {
    await admin`CREATE DATABASE ${admin(name)}`;
    created = true;

    const env = {
        DATABASE_URL: url.href,
        APP_URL: appUrl,
        NODE_ENV: 'test',
        HOST: '127.0.0.1',
        PORT: '0',
        TRUST_PROXY: 'false',
        APP_SESSION_SECRET: 'rate-limit-regression-secret-at-least-32-chars',
        GOOGLE_CLIENT_ID: 'rate-limit-test-client',
        GOOGLE_CLIENT_SECRET: 'rate-limit-test-secret',
        GOOGLE_ALLOWED_DOMAINS: 'example.test',
        NOTIFICATION_EMAIL_ENABLED: 'false',
        DATA_RETENTION_ENABLED: 'false',
        GLOBAL_RATE_LIMIT_MAX: '4',
        ACCOUNT_RATE_LIMIT_MAX: '4',
        IMAGE_RATE_LIMIT_MAX: '8',
        AUTH_RATE_LIMIT_MAX: '3'
    };
    Object.assign(process.env, env);

    db = (await import('../backend/db.js')).default;
    const setup = await db.reserve();
    try {
        await applySchema(setup);
    } finally {
        setup.release();
    }

    const { upsertGoogleUserProfile } = await import('../backend/services/userProfile.js');
    const { createSessionToken } = await import('../backend/services/sessionAuth.js');
    const { createProduct } = await import('../backend/services/productService.js');

    const userA = await upsertGoogleUserProfile({
        sub: 'rate-limit-sub-a',
        email: 'ratelimita@example.test',
        name: 'Usuário Limite A'
    });
    const userB = await upsertGoogleUserProfile({
        sub: 'rate-limit-sub-b',
        email: 'ratelimitb@example.test',
        name: 'Usuário Limite B'
    });

    const pngBuffer = await sharp({
        create: { width: 2, height: 2, channels: 4, background: { r: 10, g: 120, b: 220, alpha: 1 } }
    }).png().toBuffer();

    const product = await createProduct({
        nome: 'Multímetro Teste',
        descricao_produto: 'Item criado para validar limites de taxa.',
        estoque_total: 3,
        cor: 'Amarelo',
        foto_produto: `data:image/png;base64,${pngBuffer.toString('base64')}`,
        categorias: ['Instrumentos']
    });

    const makeToken = user => createSessionToken({
        id: user.auth_user_id,
        email: user.email,
        auth_provider: 'google',
        session_version: user.session_version
    });
    const tokenA = makeToken(userA);
    const tokenB = makeToken(userB);

    const started = await startServer(env);
    child = started.proc;
    const base = started.base;
    const photoUrl = `${base}/api/produtos/${product.id_produto}/foto?size=thumb`;

    // 1. Visitante: cota de fotos (8) separada da cota global da API (4).
    for (let i = 0; i < 8; i++) {
        const res = await fetch(photoUrl);
        assert.equal(res.status, 200, `Foto anônima ${i + 1}/8 deve retornar 200`);
    }
    assert.equal((await fetch(photoUrl)).status, 429, '9ª foto anônima deve atingir IMAGE_RATE_LIMIT_MAX');

    for (let i = 0; i < 4; i++) {
        const res = await fetch(`${base}/api/produtos`);
        assert.equal(res.status, 200, `Consulta anônima ${i + 1}/4 deve retornar 200 mesmo após esgotar cota de fotos`);
    }
    assert.equal((await fetch(`${base}/api/produtos`)).status, 429, '5ª consulta anônima deve atingir GLOBAL_RATE_LIMIT_MAX');

    // 2. Usuário autenticado A no mesmo IP mantém cotas próprias de fotos (8) e API (4), além de validar POST sem Content-Type -> 400.
    const authHeadersA = { Authorization: `Bearer ${tokenA}` };
    for (let i = 0; i < 8; i++) {
        const res = await fetch(photoUrl, { headers: authHeadersA });
        assert.equal(res.status, 200, `Foto autenticada A ${i + 1}/8 deve retornar 200`);
    }
    assert.equal((await fetch(photoUrl, { headers: authHeadersA })).status, 429, '9ª foto autenticada A deve atingir IMAGE_RATE_LIMIT_MAX');

    const cartWithoutContentType = await fetch(`${base}/api/carrinho/itens`, {
        method: 'POST',
        headers: { ...authHeadersA, Origin: appUrl }
    });
    assert.equal(cartWithoutContentType.status, 400, 'POST /api/carrinho/itens sem Content-Type deve retornar 400');

    for (let i = 0; i < 3; i++) {
        const res = await fetch(`${base}/api/produtos`, { headers: authHeadersA });
        assert.equal(res.status, 200, `Requisição autenticada A ${i + 2}/4 deve retornar 200`);
    }
    assert.equal((await fetch(`${base}/api/produtos`, { headers: authHeadersA })).status, 429, '5ª requisição autenticada A deve atingir ACCOUNT_RATE_LIMIT_MAX');

    // 3. Usuário autenticado B no mesmo IP possui cotas independentes por id_usuario, e valida PATCH sem Content-Type e JSON malformado -> 400.
    const authHeadersB = { Authorization: `Bearer ${tokenB}` };
    for (let i = 0; i < 8; i++) {
        const res = await fetch(photoUrl, { headers: authHeadersB });
        assert.equal(res.status, 200, `Foto autenticada B ${i + 1}/8 deve retornar 200`);
    }
    assert.equal((await fetch(photoUrl, { headers: authHeadersB })).status, 429, '9ª foto autenticada B deve atingir IMAGE_RATE_LIMIT_MAX');

    const profileWithoutContentType = await fetch(`${base}/api/profile`, {
        method: 'PATCH',
        headers: { ...authHeadersB, Origin: appUrl }
    });
    assert.equal(profileWithoutContentType.status, 400, 'PATCH /api/profile sem Content-Type deve retornar 400');

    const profileMalformedJson = await fetch(`${base}/api/profile`, {
        method: 'PATCH',
        headers: { ...authHeadersB, Origin: appUrl, 'Content-Type': 'application/json' },
        body: '{invalid-json'
    });
    assert.equal(profileMalformedJson.status, 400, 'PATCH /api/profile com JSON malformado deve retornar 400');

    for (let i = 0; i < 2; i++) {
        const res = await fetch(`${base}/api/produtos`, { headers: authHeadersB });
        assert.equal(res.status, 200, `Requisição autenticada B ${i + 3}/4 deve retornar 200`);
    }
    assert.equal((await fetch(`${base}/api/produtos`, { headers: authHeadersB })).status, 429, '5ª requisição autenticada B deve atingir ACCOUNT_RATE_LIMIT_MAX');

    console.log('OK: rate limit por visitante/usuário/foto e proteção contra req.body ausente ou JSON malformado.');
} finally {
    if (child && child.exitCode === null) {
        child.kill('SIGTERM');
        await once(child, 'exit');
    }
    if (db) await db.end({ timeout: 2 });
    if (created) await admin`DROP DATABASE ${admin(name)}`;
    await admin.end();
}
