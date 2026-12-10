import sql from '../db.js';
import { randomUUID } from 'crypto';
import sharp from 'sharp';
import { decodeProductImage } from './productImages.js';

const PROFILE_PHOTO_SIZE = 320;

export class ProfileValidationError extends Error {
    constructor(message) {
        super(message);
        this.name = 'ProfileValidationError';
    }
}

export async function processProfilePhoto(photoInput, removePhoto = false) {
    if (removePhoto === true || photoInput === null) {
        return { action: 'remove' };
    }
    if (photoInput === undefined) {
        return { action: 'keep' };
    }
    if (typeof photoInput !== 'string' || !photoInput.trim()) {
        throw new ProfileValidationError('Envie uma imagem válida em JPG, PNG ou WebP.');
    }

    let upload;
    try {
        upload = decodeProductImage(photoInput.trim());
    } catch (error) {
        throw new ProfileValidationError(error.message || 'Envie uma imagem válida em JPG, PNG ou WebP.');
    }

    try {
        const image = sharp(upload.bytes, { limitInputPixels: 64_000_000 });
        const info = await image.metadata();
        if (info.format !== upload.format) {
            throw new ProfileValidationError('Formato da imagem inválido.');
        }
        const bytes = await image
            .autoOrient()
            .resize(PROFILE_PHOTO_SIZE, PROFILE_PHOTO_SIZE, { fit: 'cover', position: 'centre' })
            .webp({ quality: 84 })
            .toBuffer();
        return { action: 'set', bytes };
    } catch (error) {
        if (error instanceof ProfileValidationError) throw error;
        throw new ProfileValidationError('A foto está corrompida. Selecione outra imagem.');
    }
}

export async function upsertGoogleUserProfile({ sub, email, name }) {
    return sql.begin(async (db) => {
        // Serializa primeiros logins da mesma conta; preserva perfil e permissões existentes.
        await db`SELECT pg_advisory_xact_lock(hashtext(${sub}))`;
        const [existing] = await db`
            SELECT * FROM usuario WHERE anonimizado_em IS NULL AND (google_sub = ${sub} OR lower(email) = ${email})
            ORDER BY (google_sub = ${sub}) DESC NULLS LAST FOR UPDATE
        `;
        if (existing) {
            if (existing.google_sub && existing.google_sub !== sub) throw new Error('Conta Google já vinculada.');
            const [profile] = await db`
                UPDATE usuario SET google_sub = ${sub}, auth_provider = 'google',
                    auth_user_id = COALESCE(auth_user_id, ${randomUUID()}), email = ${email},
                    ultima_atividade_em = current_date
                WHERE id_usuario = ${existing.id_usuario} RETURNING *,
                    COALESCE(bloqueio_automatico_ate > current_date, false) AS bloqueio_automatico_ativo
            `;
            return profile;
        }
        const [profile] = await db`
            INSERT INTO usuario (google_sub, auth_user_id, auth_provider, nome, email, nivel_acesso, status_conta)
            VALUES (${sub}, ${randomUUID()}, 'google', ${name || 'Usuário'}, ${email}, 0, true)
            RETURNING *, false AS bloqueio_automatico_ativo
        `;
        return profile;
    });
}

const DISPLAY_NAME_PATTERN = /^\p{L}+(?:(?: |['’-])\p{L}+)*$/u;

export function normalizeDisplayName(name) {
    if (typeof name !== 'string') {
        throw new ProfileValidationError('Informe um nome válido entre 3 e 60 caracteres.');
    }
    if (/[\r\n\t\0-\x1F\x7F]/.test(name)) {
        throw new ProfileValidationError('Informe um nome válido contendo apenas letras e espaços.');
    }
    const normalized = name.normalize('NFC').trim().replace(/ {2,}/g, ' ');
    if (normalized.length < 3 || normalized.length > 60) {
        throw new ProfileValidationError('Informe um nome válido entre 3 e 60 caracteres.');
    }
    if (!DISPLAY_NAME_PATTERN.test(normalized)) {
        throw new ProfileValidationError('Informe um nome válido contendo apenas letras e espaços.');
    }
    return normalized;
}

export function getAccessLevelLabel(level, email) {
    if (level === 1 || level === 'tecnico' || level === 'técnico') {
        return 'Técnico';
    }

    if (level === 2 || level === 'adm' || level === 'administrador') {
        return 'Administrador';
    }

    return level === 0 && typeof email === 'string' && email.toLowerCase().endsWith('@iffarroupilha.edu.br')
        ? 'Professor'
        : 'Estudante';
}

export async function getProfileByAuthUserId(authUserId) {
    const [profile] = await sql`
        SELECT id_usuario, auth_user_id, google_sub, auth_provider, session_version, nome, email, nivel_acesso, status_conta,
            motivo_bloqueio, bloqueio_automatico_ate::text, ultima_atividade_em < current_date AS registrar_atividade,
            COALESCE(bloqueio_automatico_ate > current_date, false) AS bloqueio_automatico_ativo,
            (foto_webp IS NOT NULL) AS tem_foto,
            (EXTRACT(EPOCH FROM foto_atualizada_em) * 1000)::bigint::text AS foto_versao
        FROM usuario
        WHERE auth_user_id = ${authUserId}
        LIMIT 1
    `;

    return profile ?? null;
}

export async function getProfilePhotoByUserId(userId) {
    const [row] = await sql`
        SELECT foto_webp
        FROM usuario
        WHERE id_usuario = ${userId} AND anonimizado_em IS NULL
        LIMIT 1
    `;
    return row?.foto_webp ?? null;
}

export function getPublicProfile(profile) {
    const hasPhoto = profile.tem_foto === true;
    const versionSuffix = profile.foto_versao ? `?v=${encodeURIComponent(profile.foto_versao)}` : '';
    return {
        id_usuario: profile.id_usuario,
        nome: profile.nome,
        email: profile.email,
        nivel_acesso: profile.nivel_acesso,
        status_conta: profile.status_conta,
        motivo_bloqueio: profile.motivo_bloqueio || null,
        bloqueio_automatico_ate: profile.bloqueio_automatico_ate || null,
        bloqueio_automatico_ativo: profile.bloqueio_automatico_ativo === true,
        foto_url: hasPhoto ? `/api/profile/foto${versionSuffix}` : null
    };
}

export async function revokeUserSessions(authUserId, sessionVersion) {
    await sql`
        UPDATE usuario SET session_version = session_version + 1
        WHERE auth_user_id = ${authUserId} AND session_version = ${sessionVersion}
    `;
}

export async function getProfileSummaryByAuthUserId(authUserId, existingProfile = null) {
    const profile = existingProfile || await getProfileByAuthUserId(authUserId);

    if (!profile) {
        return null;
    }

    const isTechnical = profile.nivel_acesso === 1 || profile.nivel_acesso === 2 ||
                        profile.nivel_acesso === 'tecnico' || profile.nivel_acesso === 'adm' ||
                        profile.nivel_acesso === 'administrador';

    const recentOrders = isTechnical ? [] : await sql`
        SELECT
            p.id_pedido,
            p.data_pedido,
            p.data_retirada,
            p.data_devolucao,
            p.motivo_recusa,
            COALESCE(sp.descricao_status, 'Pendente') AS status
        FROM pedido p
        LEFT JOIN status_pedido sp ON sp.id_status = p.id_status
        WHERE p.id_usuario = ${profile.id_usuario}
        ORDER BY p.data_pedido DESC, p.id_pedido DESC
        LIMIT 5
    `;

    return {
        ...getPublicProfile(profile),
        nivel_acesso_label: getAccessLevelLabel(profile.nivel_acesso, profile.email),
        recentOrders
    };
}

export async function updateProfileByAuthUserId(authUserId, { name, photo, removePhoto } = {}) {
    const normalizedName = normalizeDisplayName(name);
    const photoUpdate = await processProfilePhoto(photo, removePhoto);

    if (!authUserId) {
        throw new ProfileValidationError('authUserId é obrigatório para atualizar o perfil.');
    }

    let updatedProfile;
    if (photoUpdate.action === 'set') {
        [updatedProfile] = await sql`
            UPDATE usuario
            SET nome = ${normalizedName},
                foto_webp = ${photoUpdate.bytes},
                foto_atualizada_em = now()
            WHERE auth_user_id = ${authUserId}
            RETURNING id_usuario, auth_user_id, nome, email, nivel_acesso, status_conta,
                motivo_bloqueio, bloqueio_automatico_ate::text,
                COALESCE(bloqueio_automatico_ate > current_date, false) AS bloqueio_automatico_ativo,
                (foto_webp IS NOT NULL) AS tem_foto,
                (EXTRACT(EPOCH FROM foto_atualizada_em) * 1000)::bigint::text AS foto_versao
        `;
    } else if (photoUpdate.action === 'remove') {
        [updatedProfile] = await sql`
            UPDATE usuario
            SET nome = ${normalizedName},
                foto_webp = NULL,
                foto_atualizada_em = NULL
            WHERE auth_user_id = ${authUserId}
            RETURNING id_usuario, auth_user_id, nome, email, nivel_acesso, status_conta,
                motivo_bloqueio, bloqueio_automatico_ate::text,
                COALESCE(bloqueio_automatico_ate > current_date, false) AS bloqueio_automatico_ativo,
                (foto_webp IS NOT NULL) AS tem_foto,
                (EXTRACT(EPOCH FROM foto_atualizada_em) * 1000)::bigint::text AS foto_versao
        `;
    } else {
        [updatedProfile] = await sql`
            UPDATE usuario
            SET nome = ${normalizedName}
            WHERE auth_user_id = ${authUserId}
            RETURNING id_usuario, auth_user_id, nome, email, nivel_acesso, status_conta,
                motivo_bloqueio, bloqueio_automatico_ate::text,
                COALESCE(bloqueio_automatico_ate > current_date, false) AS bloqueio_automatico_ativo,
                (foto_webp IS NOT NULL) AS tem_foto,
                (EXTRACT(EPOCH FROM foto_atualizada_em) * 1000)::bigint::text AS foto_versao
        `;
    }

    return updatedProfile ? getPublicProfile(updatedProfile) : null;
}
