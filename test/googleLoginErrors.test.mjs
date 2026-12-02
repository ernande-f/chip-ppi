import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import express from 'express';
import cookieParser from 'cookie-parser';
import { generateKeyPairSync } from 'node:crypto';
import jwt from 'jsonwebtoken';

// A falha acontece antes do acesso a perfis; nenhum banco é usado neste teste.
test('callback distingue falhas de conexão sem expor credenciais no log', async (t) => {
    const previousEnv = { ...process.env };
    t.after(() => { process.env = previousEnv; });
    Object.assign(process.env, {
        DATABASE_URL: 'postgresql://test:test@127.0.0.1:1/test', APP_URL: 'http://localhost:3000',
        GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', GOOGLE_ALLOWED_DOMAINS: 'aluno.iffar.edu.br',
        APP_SESSION_SECRET: 'test-secret-with-at-least-32-characters'
    });
    const { default: routes } = await import('../backend/routes/api.js');
    const app = express().use(cookieParser()).use('/api', routes);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}`;
    const request = globalThis.fetch;
    const logs = [];
    t.mock.method(console, 'error', (...args) => logs.push(args));
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    let failureStage, failure, nonce;
    t.mock.method(globalThis, 'fetch', async (url) => {
        const stage = url.endsWith('/token') ? 'token' : 'certs';
        if (stage === failureStage) throw failure;
        return Response.json({ id_token: jwt.sign({ nonce }, privateKey, { algorithm: 'RS256', keyid: 'test-key' }) });
    });
    for (const [stage, name, code] of [['token', 'TimeoutError'], ['certs', 'TimeoutError'], ['token', 'TypeError', 'ENOTFOUND']]) {
        failureStage = stage;
        failure = Object.assign(new Error('sensitive-auth-code'), { name, cause: { code } });
        const start = await request(`${base}/api/auth/google`, { redirect: 'manual' });
        const authUrl = new URL(start.headers.get('location'));
        nonce = authUrl.searchParams.get('nonce');
        const callback = await request(`${base}/api/auth/google/callback?state=${authUrl.searchParams.get('state')}&code=sensitive-auth-code`, {
            redirect: 'manual', headers: { Cookie: start.headers.get('set-cookie').split(';')[0] }
        });
        assert.equal(callback.headers.get('location'), '/login?error=network');
        assert.doesNotMatch(callback.headers.get('set-cookie'), /authcookie=/);
        const details = logs.at(-1)[1];
        assert.equal(details.etapa, stage);
        assert.equal(details.tipo, name);
        assert.equal(details.codigo, code);
        assert.equal(typeof details.duracao_ms, 'number');
    }
    assert.doesNotMatch(JSON.stringify(logs), /sensitive-auth-code|test-secret|client_secret|id_token/);
});

test('início do login Google e callback com conta bloqueada limpam authcookie anterior', async (t) => {
    const previousEnv = { ...process.env };
    t.after(() => { process.env = previousEnv; });
    Object.assign(process.env, {
        DATABASE_URL: 'postgresql://test:test@127.0.0.1:1/test', APP_URL: 'http://localhost:3000',
        GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', GOOGLE_ALLOWED_DOMAINS: 'aluno.iffar.edu.br',
        APP_SESSION_SECRET: 'test-secret-with-at-least-32-characters'
    });
    const [{ default: routes }, { default: sql }, { createSessionToken }] = await Promise.all([
        import('../backend/routes/api.js'),
        import('../backend/db.js'),
        import('../backend/services/sessionAuth.js')
    ]);
    const app = express().use(cookieParser()).use('/api', routes);
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = `http://127.0.0.1:${server.address().port}`;
    const request = globalThis.fetch;
    t.mock.method(console, 'error', () => {});

    const previousSession = createSessionToken({
        id: 'previous-user-id',
        email: 'anterior@aluno.iffar.edu.br',
        user_metadata: { name: 'Usuário Anterior' },
        auth_provider: 'google',
        session_version: 0
    });

    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'blocked-test-key', use: 'sig' };
    let nonce;
    t.mock.method(globalThis, 'fetch', async (url) => {
        if (url.endsWith('/token')) {
            const id_token = jwt.sign({
                sub: 'google-blocked-123',
                email: 'bloqueado@aluno.iffar.edu.br',
                hd: 'aluno.iffar.edu.br',
                email_verified: true,
                nonce,
                name: 'Conta Bloqueada'
            }, privateKey, { algorithm: 'RS256', keyid: jwk.kid, issuer: 'https://accounts.google.com', audience: 'client', expiresIn: 60 });
            return Response.json({ id_token });
        }
        return Response.json({ keys: [jwk] });
    });

    let blockedProfile = {
        id_usuario: 42,
        auth_user_id: 'blocked-user-id',
        nome: 'Conta Bloqueada',
        email: 'bloqueado@aluno.iffar.edu.br',
        status_conta: false,
        motivo_bloqueio: 'Conta suspensa',
        bloqueio_automatico_ativo: false,
        session_version: 0
    };
    t.mock.method(sql, 'begin', async () => blockedProfile);

    for (const scenario of [
        blockedProfile,
        { ...blockedProfile, status_conta: true, bloqueio_automatico_ativo: true, bloqueio_automatico_ate: '2099-01-01' }
    ]) {
        blockedProfile = scenario;

        const start = await request(`${base}/api/auth/google`, {
            redirect: 'manual',
            headers: { Cookie: `authcookie=${previousSession}` }
        });
        assert.equal(start.status, 302);
        const startCookies = start.headers.getSetCookie();
        const clearedStartAuth = startCookies.find(cookie => cookie.startsWith('authcookie=;'));
        assert.ok(clearedStartAuth, 'startGoogleLogin deve emitir remoção de authcookie');
        assert.match(clearedStartAuth, /Path=\//);
        assert.match(clearedStartAuth, /Expires=Thu, 01 Jan 1970 00:00:00 GMT/);
        assert.ok(startCookies.some(cookie => cookie.startsWith('blocked_login=;')));
        assert.ok(!startCookies.some(cookie => /^authcookie=[^;]/.test(cookie)));

        const authUrl = new URL(start.headers.get('location'));
        nonce = authUrl.searchParams.get('nonce');
        const googleLoginCookie = startCookies.find(cookie => cookie.startsWith('google_login=')).split(';')[0];

        const callback = await request(`${base}/api/auth/google/callback?state=${authUrl.searchParams.get('state')}&code=auth-code`, {
            redirect: 'manual',
            headers: { Cookie: `${googleLoginCookie}; authcookie=${previousSession}` }
        });
        assert.equal(callback.status, 302);
        assert.equal(callback.headers.get('location'), '/login?error=blocked');

        const callbackCookies = callback.headers.getSetCookie();
        const clearAuthIndex = callbackCookies.findIndex(cookie => cookie.startsWith('authcookie=;'));
        const blockedCookieIndex = callbackCookies.findIndex(cookie => /^blocked_login=[^;]/.test(cookie));
        assert.notEqual(clearAuthIndex, -1, 'callback com AccountAccessError deve emitir remoção de authcookie');
        assert.notEqual(blockedCookieIndex, -1, 'callback com AccountAccessError deve emitir blocked_login');
        assert.ok(clearAuthIndex < blockedCookieIndex, 'authcookie deve ser limpo antes de setBlockedLoginCookie');
        assert.match(callbackCookies[clearAuthIndex], /Path=\//);
        assert.match(callbackCookies[clearAuthIndex], /Expires=Thu, 01 Jan 1970 00:00:00 GMT/);
        assert.ok(!callbackCookies.some(cookie => /^authcookie=[^;]/.test(cookie)));
    }
});

test('login mostra erro de rede sem refletir texto da URL', async () => {
    const source = (await readFile(new URL('../frontend/js/login.js', import.meta.url), 'utf8')).replace(/^import .*;\n/gm, '');
    for (const [search, hidden] of [['', true], ['?error=network', false], ['?error=google', false], ['?error=<img onerror=alert(1)>', false]]) {
        const notice = { textContent: 'Erro genérico' };
        runInNewContext(source, {
            URLSearchParams, location: { search }, createContrastButton: () => ({}),
            document: { getElementById: id => id === 'loginAccessibility' ? { append() {} } : notice }
        });
        assert.equal(notice.hidden, hidden);
        assert.equal(notice.textContent, search === '?error=network'
            ? 'Não foi possível conectar ao Google a tempo. Tente entrar novamente em instantes.' : 'Erro genérico');
    }
});
