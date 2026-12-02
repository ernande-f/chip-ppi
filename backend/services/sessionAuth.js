import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import '../config.js';

const SESSION_COOKIE = 'authcookie';
const SESSION_DURATION_SECONDS = 2 * 24 * 60 * 60;
const BLOCKED_LOGIN_COOKIE = 'blocked_login';
const BLOCKED_LOGIN_PATH = '/api/auth/blocked-login';
const BLOCKED_LOGIN_AUDIENCE = 'chip-blocked-login';
const BLOCKED_LOGIN_DURATION_SECONDS = 120;
const MAX_PENDING_BLOCKED_LOGIN_JTIS = 10_000;
const pendingBlockedLoginJtis = new Map();

function pruneExpiredBlockedLoginJtis(now = Date.now()) {
    for (const [jti, expiresAt] of pendingBlockedLoginJtis) {
        if (expiresAt <= now) {
            pendingBlockedLoginJtis.delete(jti);
        }
    }
}

export function getSessionSecret() {
    const secret = process.env.APP_SESSION_SECRET;

    if (!secret || secret.length < 32 || /USE_UMA_|CHANGE_ME|YOUR_/.test(secret)) {
        throw new Error('Defina APP_SESSION_SECRET com pelo menos 32 caracteres para assinar as sessões do CHIP.');
    }

    return secret;
}

function cookieOptions(path, sameSite = 'Lax') {
    return {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite,
        path
    };
}

export function createSessionToken(user) {
    if (user.auth_provider !== 'google' || typeof user.id !== 'string' || !user.id ||
        !Number.isSafeInteger(user.session_version) || user.session_version < 0) {
        throw new Error('A sessão exige uma conta autenticada com Google.');
    }

    return jwt.sign(
        {
            email: user.email || null,
            user_metadata: user.user_metadata || {},
            auth_provider: user.auth_provider,
            session_version: user.session_version
        },
        getSessionSecret(),
        {
            subject: user.id,
            expiresIn: SESSION_DURATION_SECONDS,
            issuer: 'chip-ppi',
            audience: 'chip-ppi'
        }
    );
}

export function setSessionCookie(res, user) {
    res.cookie(SESSION_COOKIE, createSessionToken(user), { ...cookieOptions('/'), maxAge: SESSION_DURATION_SECONDS * 1000 });
}

export function clearSessionCookie(res) {
    res.clearCookie(SESSION_COOKIE, cookieOptions('/'));
}

export function setBlockedLoginCookie(res, authUserId) {
    if (typeof authUserId !== 'string' || !authUserId) {
        throw new Error('Identificador de usuário inválido para o aviso de bloqueio.');
    }
    const now = Date.now();
    pruneExpiredBlockedLoginJtis(now);
    while (pendingBlockedLoginJtis.size >= MAX_PENDING_BLOCKED_LOGIN_JTIS) {
        const oldestJti = pendingBlockedLoginJtis.keys().next().value;
        pendingBlockedLoginJtis.delete(oldestJti);
    }
    const jti = randomUUID();
    const token = jwt.sign({}, getSessionSecret(), {
        algorithm: 'HS256',
        issuer: 'chip-ppi',
        audience: BLOCKED_LOGIN_AUDIENCE,
        subject: authUserId,
        jwtid: jti,
        expiresIn: BLOCKED_LOGIN_DURATION_SECONDS
    });
    pendingBlockedLoginJtis.set(jti, now + BLOCKED_LOGIN_DURATION_SECONDS * 1000);
    res.cookie(BLOCKED_LOGIN_COOKIE, token, {
        ...cookieOptions(BLOCKED_LOGIN_PATH, 'Strict'),
        maxAge: BLOCKED_LOGIN_DURATION_SECONDS * 1000
    });
}

export function clearBlockedLoginCookie(res) {
    res.clearCookie(BLOCKED_LOGIN_COOKIE, cookieOptions(BLOCKED_LOGIN_PATH, 'Strict'));
}

export function consumeBlockedLoginCookie(req, res) {
    const token = req.cookies?.[BLOCKED_LOGIN_COOKIE];
    if (!token) return null;
    clearBlockedLoginCookie(res);
    const now = Date.now();
    pruneExpiredBlockedLoginJtis(now);
    try {
        const payload = jwt.verify(token, getSessionSecret(), {
            algorithms: ['HS256'],
            issuer: 'chip-ppi',
            audience: BLOCKED_LOGIN_AUDIENCE
        });
        if (!payload || typeof payload !== 'object') return null;
        if (typeof payload.sub !== 'string' || !payload.sub) return null;
        if (typeof payload.jti !== 'string' || !payload.jti) return null;
        const expiresAt = pendingBlockedLoginJtis.get(payload.jti);
        if (!expiresAt || expiresAt <= now) return null;
        pendingBlockedLoginJtis.delete(payload.jti);
        return payload.sub;
    } catch (error) {
        if (error instanceof jwt.JsonWebTokenError) return null;
        throw error;
    }
}

export function verifySessionToken(token) {
    const payload = jwt.verify(token, getSessionSecret(), {
        issuer: 'chip-ppi',
        audience: 'chip-ppi',
        algorithms: ['HS256']
    });

    if (typeof payload.sub !== 'string' || !payload.sub || payload.auth_provider !== 'google' ||
        !Number.isSafeInteger(payload.session_version) || payload.session_version < 0) {
        throw new jwt.JsonWebTokenError('Entre novamente com Google.');
    }

    return {
        id: payload.sub,
        email: payload.email || null,
        user_metadata: payload.user_metadata || {},
        auth_provider: 'google',
        session_version: payload.session_version
    };
}
