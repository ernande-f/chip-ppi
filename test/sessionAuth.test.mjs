import assert from 'node:assert/strict';
import test from 'node:test';
import jwt from 'jsonwebtoken';
import {
    clearBlockedLoginCookie,
    clearSessionCookie,
    consumeBlockedLoginCookie,
    createSessionToken,
    setBlockedLoginCookie,
    setSessionCookie,
    verifySessionToken
} from '../backend/services/sessionAuth.js';

const secret = 'session-test-secret-with-at-least-32-characters';
const user = {
    id: '00000000-0000-4000-8000-000000000001',
    email: 'aluno@aluno.iffar.edu.br',
    user_metadata: { name: 'Aluno' },
    auth_provider: 'google',
    session_version: 0
};

function configureSession(t, environment = 'test') {
    const previousSecret = process.env.APP_SESSION_SECRET;
    const previousEnvironment = process.env.NODE_ENV;
    process.env.APP_SESSION_SECRET = secret;
    process.env.NODE_ENV = environment;
    t.after(() => {
        if (previousSecret === undefined) delete process.env.APP_SESSION_SECRET;
        else process.env.APP_SESSION_SECRET = previousSecret;
        if (previousEnvironment === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = previousEnvironment;
    });
}

test('a sessão local identifica a conta Google autenticada', (t) => {
    configureSession(t);
    assert.deepEqual(verifySessionToken(createSessionToken(user)), user);
    assert.throws(() => createSessionToken({ ...user, auth_provider: 'ldap' }));
    assert.throws(() => createSessionToken({ ...user, id: null }));
    for (const session_version of [undefined, null, -1, 0.5, '0', Number.MAX_SAFE_INTEGER + 1]) {
        assert.throws(() => createSessionToken({ ...user, session_version }));
    }
    assert.equal(verifySessionToken(createSessionToken({ ...user, session_version: 2 })).session_version, 2);
});

test('recusa sessões antigas, adulteradas, vencidas ou destinadas a outra aplicação', (t) => {
    configureSession(t);
    const claims = { email: user.email, auth_provider: 'google', session_version: 0 };
    const options = { subject: user.id, issuer: 'chip-ppi', audience: 'chip-ppi', expiresIn: 60 };
    for (const [payload, signingOptions, signingSecret] of [
        [{ ...claims, auth_provider: undefined }, options, secret],
        [{ ...claims, auth_provider: 'ldap' }, options, secret],
        [{ ...claims, session_version: undefined }, options, secret],
        [{ ...claims, session_version: -1 }, options, secret],
        [{ ...claims, session_version: 1.5 }, options, secret],
        [{ ...claims, session_version: '0' }, options, secret],
        [claims, { ...options, subject: '' }, secret],
        [claims, { ...options, issuer: 'another-app' }, secret],
        [claims, { ...options, audience: 'another-app' }, secret],
        [claims, { ...options, expiresIn: -1 }, secret],
        [claims, { ...options, notBefore: 60 }, secret],
        [claims, { ...options, algorithm: 'HS384' }, secret],
        [claims, options, 'another-session-secret-with-at-least-32-characters']
    ]) {
        const token = jwt.sign(payload, signingSecret, signingOptions);
        assert.throws(() => verifySessionToken(token));
    }
});

test('o cookie da sessão protege contra acesso por script e é removido com as mesmas opções', (t) => {
    configureSession(t, 'production');
    let sessionCookie;
    let removedCookie;
    const res = {
        cookie(name, value, options) { sessionCookie = { name, value, options }; },
        clearCookie(name, options) { removedCookie = { name, options }; }
    };
    setSessionCookie(res, user);
    assert.equal(sessionCookie.name, 'authcookie');
    assert.deepEqual(verifySessionToken(sessionCookie.value), user);
    assert.deepEqual(sessionCookie.options, {
        httpOnly: true,
        secure: true,
        sameSite: 'Lax',
        path: '/',
        maxAge: 172800000
    });
    clearSessionCookie(res);
    const { maxAge, ...options } = sessionCookie.options;
    assert.deepEqual(removedCookie, { name: 'authcookie', options });
});

function createCookieResponseMock() {
    const setCookies = [];
    const clearedCookies = [];
    return {
        setCookies,
        clearedCookies,
        cookie(name, value, options) { setCookies.push({ name, value, options }); },
        clearCookie(name, options) { clearedCookies.push({ name, options }); }
    };
}

test('o cookie blocked_login usa SameSite Strict, opções seguras em produção e limpeza idêntica', (t) => {
    configureSession(t, 'production');
    const res = createCookieResponseMock();

    setBlockedLoginCookie(res, user.id);
    assert.equal(res.setCookies.length, 1);
    const [blockedCookie] = res.setCookies;
    assert.equal(blockedCookie.name, 'blocked_login');
    assert.deepEqual(blockedCookie.options, {
        httpOnly: true,
        secure: true,
        sameSite: 'Strict',
        path: '/api/auth/blocked-login',
        maxAge: 120000
    });

    const decoded = jwt.decode(blockedCookie.value);
    assert.equal(decoded.sub, user.id);
    assert.equal(decoded.iss, 'chip-ppi');
    assert.equal(decoded.aud, 'chip-blocked-login');
    assert.equal(typeof decoded.jti, 'string');
    assert.ok(decoded.jti.length > 0);

    clearBlockedLoginCookie(res);
    const { maxAge, ...expectedClearOptions } = blockedCookie.options;
    assert.deepEqual(res.clearedCookies, [{ name: 'blocked_login', options: expectedClearOptions }]);

    for (const invalidId of ['', null, undefined, 123]) {
        assert.throws(() => setBlockedLoginCookie(res, invalidId));
    }
});

test('consumeBlockedLoginCookie garante uso único via jti e limpa o cookie no consumo', (t) => {
    configureSession(t, 'production');
    const issueRes = createCookieResponseMock();
    setBlockedLoginCookie(issueRes, user.id);
    setBlockedLoginCookie(issueRes, user.id);

    const [firstCookie, secondCookie] = issueRes.setCookies;
    assert.notEqual(jwt.decode(firstCookie.value).jti, jwt.decode(secondCookie.value).jti);

    const consumeRes1 = createCookieResponseMock();
    const firstResult = consumeBlockedLoginCookie({ cookies: { blocked_login: firstCookie.value } }, consumeRes1);
    assert.equal(firstResult, user.id);
    assert.deepEqual(consumeRes1.clearedCookies, [{
        name: 'blocked_login',
        options: {
            httpOnly: true,
            secure: true,
            sameSite: 'Strict',
            path: '/api/auth/blocked-login'
        }
    }]);

    // Replay do mesmo token dentro da janela de 120s deve ser recusado no servidor
    const replayRes = createCookieResponseMock();
    assert.equal(consumeBlockedLoginCookie({ cookies: { blocked_login: firstCookie.value } }, replayRes), null);
    assert.equal(replayRes.clearedCookies.length, 1);

    // Segundo token emitido independentemente ainda pode ser consumido uma vez
    const consumeRes2 = createCookieResponseMock();
    assert.equal(consumeBlockedLoginCookie({ cookies: { blocked_login: secondCookie.value } }, consumeRes2), user.id);
    assert.equal(consumeBlockedLoginCookie({ cookies: { blocked_login: secondCookie.value } }, createCookieResponseMock()), null);

    // Sem cookie não chama clearCookie
    const emptyRes = createCookieResponseMock();
    assert.equal(consumeBlockedLoginCookie({ cookies: {} }, emptyRes), null);
    assert.equal(emptyRes.clearedCookies.length, 0);
});

test('consumeBlockedLoginCookie rejeita sub inválido, ausência de jti, jti desconhecido ou audience incorreta', (t) => {
    configureSession(t);

    // Emite um cookie legítimo para obter um jti ativo e testar rejeição explícita de sub inválido mesmo com jti conhecido
    const validRes = createCookieResponseMock();
    setBlockedLoginCookie(validRes, user.id);
    const activeJti = jwt.decode(validRes.setCookies[0].value).jti;

    const baseOptions = {
        algorithm: 'HS256',
        issuer: 'chip-ppi',
        audience: 'chip-blocked-login',
        expiresIn: 120
    };

    const invalidTokens = [
        // sub vazio / ausente / não-string (com jti ativo)
        jwt.sign({}, secret, { ...baseOptions, subject: '', jwtid: activeJti }),
        jwt.sign({}, secret, { ...baseOptions, jwtid: activeJti }),
        jwt.sign({ sub: 12345 }, secret, { ...baseOptions, jwtid: activeJti }),
        jwt.sign({ sub: ['abc'] }, secret, { ...baseOptions, jwtid: activeJti }),
        // sem jti ou jti não-string ou jti nunca emitido pelo servidor
        jwt.sign({}, secret, { ...baseOptions, subject: user.id }),
        jwt.sign({ jti: 12345 }, secret, { ...baseOptions, subject: user.id }),
        jwt.sign({}, secret, { ...baseOptions, subject: user.id, jwtid: 'jti-nao-registrado' }),
        // audience / issuer / algoritmo / segredo / expiração inválidos
        jwt.sign({}, secret, { ...baseOptions, audience: 'chip-ppi', subject: user.id, jwtid: activeJti }),
        jwt.sign({}, secret, { ...baseOptions, audience: 'other-app', subject: user.id, jwtid: activeJti }),
        jwt.sign({}, secret, { ...baseOptions, issuer: 'other-issuer', subject: user.id, jwtid: activeJti }),
        jwt.sign({}, secret, { ...baseOptions, algorithm: 'HS384', subject: user.id, jwtid: activeJti }),
        jwt.sign({}, 'another-session-secret-with-at-least-32-characters', { ...baseOptions, subject: user.id, jwtid: activeJti }),
        jwt.sign({}, secret, { ...baseOptions, expiresIn: -1, subject: user.id, jwtid: activeJti }),
        'token-malformado'
    ];

    for (const token of invalidTokens) {
        const res = createCookieResponseMock();
        assert.equal(consumeBlockedLoginCookie({ cookies: { blocked_login: token } }, res), null);
        assert.equal(res.clearedCookies.length, 1);
    }

    // Consome o token legítimo ao final para não deixar pendente
    assert.equal(consumeBlockedLoginCookie({ cookies: { blocked_login: validRes.setCookies[0].value } }, createCookieResponseMock()), user.id);
});

test('consumeBlockedLoginCookie expira e limpa jti após a janela de 120 segundos', (t) => {
    configureSession(t);
    t.mock.timers.enable({ apis: ['Date'] });

    const issueRes = createCookieResponseMock();
    setBlockedLoginCookie(issueRes, user.id);
    const token = issueRes.setCookies[0].value;

    t.mock.timers.tick(121_000);
    assert.equal(consumeBlockedLoginCookie({ cookies: { blocked_login: token } }, createCookieResponseMock()), null);
});
