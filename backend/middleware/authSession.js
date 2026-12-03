import {
    clearSessionCookie,
    verifySessionToken
} from '../services/sessionAuth.js';
import { getProfileByAuthUserId } from '../services/userProfile.js';
import { AccountAccessError, assertAccountIsActive } from '../services/accountValidation.js';
import { recordUserActivity } from '../services/dataRetention.js';

const sessionCheck = Symbol('sessionCheck');

function handleUnauthorized(req, res, message) {
    const acceptsHtml = ['GET', 'HEAD'].includes(req.method) && !req.originalUrl.startsWith('/api/');

    if (acceptsHtml) {
        return res.redirect('/login');
    }

    return res.status(401).json({ success: false, message });
}

function handleForbidden(req, res, message) {
    clearSessionCookie(res);
    const acceptsHtml = ['GET', 'HEAD'].includes(req.method) && !req.originalUrl.startsWith('/api/');

    if (acceptsHtml) {
        return res.redirect('/login');
    }

    return res.status(403).json({ success: false, message });
}

async function loadActiveSession(req) {
    const bearer = req.headers.authorization?.match(/^Bearer ([^\s]+)$/i)?.[1];
    const token = req.cookies?.authcookie || bearer;
    if (!token) return null;

    const user = verifySessionToken(token);
    const profile = await getProfileByAuthUserId(user.id);
    assertAccountIsActive(profile);
    if (profile.auth_provider !== 'google' || !profile.google_sub) throw new AccountAccessError('Entre novamente com Google.');
    if (user.session_version !== profile.session_version) throw new AccountAccessError('Sua sessão foi encerrada. Entre novamente.');
    if (profile.registrar_atividade) {
        await recordUserActivity(profile).catch(err => console.error('Erro ao registrar atividade:', err));
    }
    req.user = user;
    req.profile = profile;
    return profile;
}

export function getActiveSession(req) {
    return req[sessionCheck] ??= loadActiveSession(req);
}

export async function optionalSessionAuth(req, res, next) {
    try {
        await getActiveSession(req);
    } catch (error) {
        if (error instanceof AccountAccessError || ['TokenExpiredError', 'JsonWebTokenError', 'NotBeforeError'].includes(error.name)) {
            clearSessionCookie(res);
            req.user = null;
            req.profile = null;
            return next();
        }
        return next(error);
    }
    return next();
}

export async function verifySessionAuth(req, res, next) {
    try {
        if (!await getActiveSession(req)) {
            return handleUnauthorized(req, res, 'Sessão não fornecida.');
        }
    } catch (error) {
        if (error instanceof AccountAccessError) {
            return handleForbidden(req, res, error.message);
        }

        if (['TokenExpiredError', 'JsonWebTokenError', 'NotBeforeError'].includes(error.name)) {
            clearSessionCookie(res);
            return handleUnauthorized(req, res, 'Sua sessão expirou. Entre novamente.');
        }

        console.error('Erro ao verificar sessão:', error);
        return res.status(500).json({ error: 'Erro interno do servidor' });
    }
    return next();
}
