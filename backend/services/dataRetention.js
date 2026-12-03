import sql from '../db.js';
import { ACCOUNT_ADMINISTRATION_LOCK } from './accountService.js';
import { ORDER_STATUS } from './orderRules.js';

const AUDIT_BATCH_SIZE = 1000;
const ACCOUNT_BATCH_SIZE = 25;
const terminalStatuses = [ORDER_STATUS.RETURNED, ORDER_STATUS.DENIED, ORDER_STATUS.CANCELLED, ORDER_STATUS.EXPIRED];

export async function recordUserActivity(profile) {
    if (!profile?.registrar_atividade) return;
    await sql`UPDATE usuario SET ultima_atividade_em = current_date
        WHERE auth_user_id = ${profile.auth_user_id} AND session_version = ${profile.session_version}
          AND auth_provider = 'google' AND google_sub IS NOT NULL
          AND status_conta AND COALESCE(bloqueio_automatico_ate <= current_date, true)
          AND anonimizado_em IS NULL AND ultima_atividade_em < current_date`;
}

async function purgeAuditBatch() {
    const [result] = await sql`
        WITH vencidos AS (
            SELECT id_log, "timestamp", CASE WHEN acao = 'pedido:register_return' AND dados_posteriores IS JSON OBJECT
                THEN dados_posteriores::jsonb END AS devolucao
            FROM log_auditoria
            WHERE "timestamp" <= now() - interval '5 years'
            ORDER BY "timestamp", id_log LIMIT ${AUDIT_BATCH_SIZE} FOR UPDATE SKIP LOCKED
        ), historico AS (
            INSERT INTO devolucao_historica (id_log, id_pedido, registrada_em, itens)
            SELECT v.id_log, p.id_pedido, v."timestamp", public.snapshot_auditoria_anonimo(v.devolucao->'devolucao')
            FROM vencidos v JOIN pedido p ON p.id_pedido = CASE
                WHEN pg_input_is_valid(v.devolucao->>'id_pedido', 'bigint') THEN (v.devolucao->>'id_pedido')::bigint END
            WHERE jsonb_typeof(v.devolucao->'devolucao') = 'array'
            ON CONFLICT (id_log) DO NOTHING RETURNING id_log
        ), expurgados AS (
            DELETE FROM log_auditoria l USING vencidos v WHERE l.id_log = v.id_log RETURNING l.id_log
        )
        SELECT count(*)::int AS expurgados, (SELECT count(*)::int FROM historico) AS arquivados FROM expurgados`;
    return result;
}

async function anonymizeAccount(db, account) {
    const id = account.id_usuario;
    // Reconsulta pedidos após adquirir a trava, pois um checkout pode ter acabado de concluir.
    const [openOrders] = await db`SELECT EXISTS (
        SELECT 1 FROM pedido p JOIN status_pedido s USING (id_status)
        WHERE p.id_usuario = ${id} AND s.descricao_status NOT IN ${db(terminalStatuses)}
    ) AS present`;
    if (openOrders.present) return false;

    const orders = (await db`SELECT id_pedido FROM pedido WHERE id_usuario = ${id}`).map(row => row.id_pedido);
    const displayName = account.nome.trim();
    const identifiers = [account.email, account.auth_user_id, account.google_sub].filter(value => value?.length >= 8);
    if (displayName.length >= 7 && /\s/.test(displayName)) identifiers.push(displayName);

    const notices = (await db`
        SELECT n.id_notificacao FROM notificacao n
        WHERE EXISTS (SELECT 1 FROM notificar WHERE id_usuario = ${id} AND id_notificacao = n.id_notificacao)
          OR n.href = ${`/usuarios.html?id_usuario=${id}`}
          OR split_part(n.href, 'id_pedido=', 2) = ANY(${db.array(orders)}::text[])
          OR EXISTS (SELECT 1 FROM unnest(${db.array(identifiers)}::text[]) AS marker(value)
                WHERE strpos(lower(n.mensagem), lower(marker.value)) > 0)
    `).map(row => row.id_notificacao);
    if (notices.length > 0) {
        // O worker de e-mail reserva esta mesma linha antes de enviar.
        const deliveries = await db`SELECT estado = 'enviando' AND reservado_em >= now() - interval '5 minutes' AS reservado
            FROM notificacao_email WHERE id_notificacao = ANY(${db.array(notices)}::bigint[])
            ORDER BY id_notificacao, id_usuario FOR UPDATE`;
        if (deliveries.some(row => row.reservado)) return false;
        await db`DELETE FROM notificacao_email WHERE id_usuario = ${id}`;
        await db`DELETE FROM notificar WHERE id_usuario = ${id}`;
        await db`DELETE FROM notificacao n WHERE n.id_notificacao = ANY(${db.array(notices)}::bigint[])
            AND NOT EXISTS (SELECT 1 FROM notificar r WHERE r.id_notificacao = n.id_notificacao)`;
        await db`UPDATE notificacao SET mensagem = 'Atualização do laboratório relacionada a uma conta anonimizada.',
            href = CASE WHEN href = ${`/usuarios.html?id_usuario=${id}`} THEN '/perfil' ELSE href END
            WHERE id_notificacao = ANY(${db.array(notices)}::bigint[])`;
    }
    await db`DELETE FROM lista_de_desejos WHERE id_usuario = ${id}`;
    await db`UPDATE pedido SET justificativa = NULL, motivo_recusa = NULL
        WHERE id_usuario = ${id} AND (justificativa IS NOT NULL OR motivo_recusa IS NOT NULL)`;
    await db`UPDATE renovacao SET
        justificativa_estendimento = CASE
            WHEN id_renovacao IN (SELECT id_renovacao FROM renovacao_pedido WHERE id_pedido = ANY(${db.array(orders)}::bigint[]))
            THEN NULL ELSE justificativa_estendimento END,
        motivo_recusa = CASE
            WHEN id_decisor = ${id} OR id_renovacao IN (SELECT id_renovacao FROM renovacao_pedido WHERE id_pedido = ANY(${db.array(orders)}::bigint[]))
            THEN NULL ELSE motivo_recusa END
        WHERE id_decisor = ${id} OR id_renovacao IN (
            SELECT id_renovacao FROM renovacao_pedido WHERE id_pedido = ANY(${db.array(orders)}::bigint[])
        )`;

    await db`WITH snapshots AS (
        SELECT id_log, id_usuario, tabela_afetada,
            CASE WHEN dados_anteriores IS JSON OBJECT THEN dados_anteriores::jsonb END AS anterior,
            CASE WHEN dados_posteriores IS JSON OBJECT THEN dados_posteriores::jsonb END AS posterior,
            lower(concat_ws(' ', dados_anteriores, dados_posteriores)) AS texto
        FROM log_auditoria
    )
    UPDATE log_auditoria l SET
        id_usuario = CASE WHEN s.id_usuario = ${id} THEN NULL ELSE s.id_usuario END,
        ip = CASE WHEN s.id_usuario = ${id} OR s.id_usuario IS NULL THEN NULL ELSE l.ip END,
        dados_anteriores = public.snapshot_auditoria_anonimo(s.anterior)::text,
        dados_posteriores = public.snapshot_auditoria_anonimo(s.posterior)::text
    FROM snapshots s WHERE l.id_log = s.id_log AND (
        s.id_usuario = ${id}
        OR (s.tabela_afetada = 'usuario' AND ${id}::text IN (s.anterior->>'id_usuario', s.posterior->>'id_usuario'))
        OR (s.tabela_afetada = 'pedido' AND (
            s.anterior->>'id_pedido' = ANY(${db.array(orders)}::text[])
            OR s.posterior->>'id_pedido' = ANY(${db.array(orders)}::text[])
        ))
        OR EXISTS (SELECT 1 FROM unnest(${db.array(identifiers)}::text[]) AS marker(value)
            WHERE strpos(s.texto, lower(marker.value)) > 0)
    )`;
    await db`UPDATE usuario SET nome = 'Conta anonimizada', email = NULL,
        google_sub = NULL, auth_user_id = NULL, auth_provider = 'anonimizado',
        session_version = session_version + 1, status_conta = false, nivel_acesso = 0,
        institutional_auth_type = NULL, senha = NULL, tmp_senha = NULL, motivo_bloqueio = NULL,
        data_bloqueio = NULL, bloqueio_automatico_ate = NULL, dias_bloqueio = 0,
        ultima_atividade_em = current_date, anonimizado_em = now()
        WHERE id_usuario = ${id}`;
    return true;
}

async function anonymizeBatch() {
    return sql.begin(async db => {
        const [lock] = await db`SELECT pg_try_advisory_xact_lock(${ACCOUNT_ADMINISTRATION_LOCK}::bigint) AS acquired`;
        if (!lock.acquired) return { candidatos: 0, anonimizados: 0 };
        const accounts = await db`WITH ultimo_admin AS (
            SELECT id_usuario FROM usuario WHERE nivel_acesso = 2 AND status_conta AND anonimizado_em IS NULL
            ORDER BY (auth_provider = 'google' AND auth_user_id IS NOT NULL AND google_sub IS NOT NULL) DESC,
                COALESCE(bloqueio_automatico_ate <= current_date, true) DESC,
                ultima_atividade_em DESC, id_usuario LIMIT 1
        )
        SELECT u.id_usuario, u.nome, u.email, u.auth_user_id, u.google_sub FROM usuario u
        WHERE u.anonimizado_em IS NULL AND u.ultima_atividade_em <= current_date - interval '2 years'
          AND u.id_usuario NOT IN (SELECT id_usuario FROM ultimo_admin)
          AND NOT EXISTS (
              SELECT 1 FROM pedido p JOIN status_pedido s USING (id_status)
              WHERE p.id_usuario = u.id_usuario AND s.descricao_status NOT IN ${db(terminalStatuses)}
          )
          AND NOT EXISTS (SELECT 1 FROM notificacao_email q WHERE q.id_usuario = u.id_usuario
              AND q.estado = 'enviando' AND q.reservado_em >= now() - interval '5 minutes')
        ORDER BY u.ultima_atividade_em, u.id_usuario LIMIT ${ACCOUNT_BATCH_SIZE} FOR UPDATE OF u SKIP LOCKED`;
        let anonymized = 0;
        for (const account of accounts) {
            if (await anonymizeAccount(db, account)) anonymized++;
        }
        return { candidatos: accounts.length, anonimizados: anonymized };
    });
}

export async function processDataRetention() {
    const result = { expurgados: 0, arquivados: 0, anonimizados: 0 };
    for (;;) {
        const batch = await purgeAuditBatch();
        result.expurgados += batch.expurgados;
        result.arquivados += batch.arquivados;
        if (batch.expurgados < AUDIT_BATCH_SIZE) break;
    }
    for (;;) {
        const batch = await anonymizeBatch();
        result.anonimizados += batch.anonimizados;
        if (batch.candidatos < ACCOUNT_BATCH_SIZE || batch.anonimizados < batch.candidatos) break;
    }
    return result;
}
