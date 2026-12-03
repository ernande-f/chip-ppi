import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { applySchema, schemaPaths } from './schema-files.mjs';

const adminUrl = process.env.TEST_DATABASE_URL;
if (!adminUrl || !['localhost', '127.0.0.1'].includes(new URL(adminUrl).hostname)) {
    throw new Error('Defina TEST_DATABASE_URL para um PostgreSQL local de testes.');
}
const admin = postgres(adminUrl, { max: 1, onnotice() {} });
const name = `chip_retention_${randomUUID().replaceAll('-', '')}`;
const url = new URL(adminUrl);
url.pathname = `/${name}`;
const retentionPath = 'database/migrations/data_retention.sql';
let db, created = false, holder;
try {
    await admin`CREATE DATABASE ${admin(name)}`;
    created = true;
    process.env.DATABASE_URL = url.href;
    process.env.NOTIFICATION_EMAIL_ENABLED = 'false';
    db = (await import('../backend/db.js')).default;
    const setup = await db.reserve();
    try {
        await applySchema(setup, schemaPaths.filter(path => path !== retentionPath));
        await setup`INSERT INTO usuario (nome, email) VALUES ('Conta legada', 'legacy@example.test')`;
        await applySchema(setup, [retentionPath]);
        const [legacy] = await setup`SELECT ultima_atividade_em = current_date AS conservadora FROM usuario`;
        assert.ok(legacy.conservadora);
        await setup`UPDATE usuario SET ultima_atividade_em = current_date - 20`;
        await applySchema(setup, [retentionPath]);
        const [reapplied] = await setup`SELECT ultima_atividade_em = current_date - 20 AS preservada FROM usuario`;
        assert.ok(reapplied.preservada);
    } finally { setup.release(); }

    const { upsertGoogleUserProfile, getProfileByAuthUserId } = await import('../backend/services/userProfile.js');
    const { processDataRetention, recordUserActivity } = await import('../backend/services/dataRetention.js');
    const { getManagedUser, updateManagedUser } = await import('../backend/services/accountService.js');
    const { enqueueNotification } = await import('../backend/services/notificationService.js');
    async function user(key, name, days = 0) {
        const account = await upsertGoogleUserProfile({ sub: `retention-${key}`, email: `${key}@example.test`, name });
        await db`UPDATE usuario SET ultima_atividade_em = current_date - ${days}::int WHERE id_usuario = ${account.id_usuario}`;
        return account;
    }
    const active = await user('active', 'Pessoa Ativa', 10);
    const inactive = await user('old', 'Pessoa Histórica', 1000);
    const activeCheckout = await user('checkout', 'Pessoa Com Devolução Pendente', 1000);
    const liveAdministrator = await user('admin', 'Administrador Titular', 1000);
    const departedAdministrator = await user('pastadmin', 'Administrador Anterior', 1100);
    const loginInProgress = await user('login', 'Pessoa Em Retorno', 1000);
    const queued = await user('email', 'Pessoa Com E-mail Reservado', 1000);
    await db`UPDATE usuario SET nivel_acesso = 2 WHERE id_usuario IN (${liveAdministrator.id_usuario}, ${departedAdministrator.id_usuario})`;

    const oldProfile = await getProfileByAuthUserId(active.auth_user_id);
    assert.ok(oldProfile.registrar_atividade);
    await recordUserActivity(oldProfile);
    assert.equal((await getProfileByAuthUserId(active.auth_user_id)).registrar_atividade, false);
    await db`UPDATE usuario SET ultima_atividade_em = current_date - 3, session_version = session_version + 1
        WHERE id_usuario = ${active.id_usuario}`;
    await recordUserActivity(oldProfile);
    assert.ok((await getProfileByAuthUserId(active.auth_user_id)).registrar_atividade, 'Sessão antiga não prorroga atividade');
    await upsertGoogleUserProfile({ sub: active.google_sub, email: active.email, name: active.nome });
    assert.equal((await getProfileByAuthUserId(active.auth_user_id)).registrar_atividade, false);

    const [order] = await db`INSERT INTO pedido (id_usuario, id_status, justificativa, motivo_recusa)
        SELECT ${inactive.id_usuario}, id_status, ${inactive.email}, ${inactive.nome} FROM status_pedido
        WHERE descricao_status = 'Devolvido' RETURNING id_pedido`;
    await db`INSERT INTO pedido (id_usuario, id_status) SELECT ${activeCheckout.id_usuario}, id_status FROM status_pedido
        WHERE descricao_status = 'Retirado'`;
    const [renewal] = await db`INSERT INTO renovacao (justificativa_estendimento, motivo_recusa, id_decisor)
        VALUES (${inactive.email}, ${departedAdministrator.nome}, ${departedAdministrator.id_usuario}) RETURNING id_renovacao`;
    await db`INSERT INTO renovacao_pedido VALUES (${renewal.id_renovacao}, ${order.id_pedido})`;
    const movement = { id_pedido: order.id_pedido, status: 'Devolvido', observacao: inactive.email,
        devolucao: [{ id_produto: 1, quantidade: 2, danificada: 1, contato: inactive.email }] };
    const [oldLog] = await db`INSERT INTO log_auditoria ("timestamp", acao, tabela_afetada, dados_posteriores)
        VALUES (now() - interval '6 years', 'pedido:register_return', 'pedido', ${JSON.stringify(movement)}) RETURNING id_log`;
    const [recentLog] = await db`INSERT INTO log_auditoria (acao, tabela_afetada, ip, id_usuario, dados_posteriores)
        VALUES ('pedido:register_return', 'pedido', '127.0.0.1', ${departedAdministrator.id_usuario}, ${JSON.stringify(movement)}) RETURNING id_log`;
    const [rawLog] = await db`INSERT INTO log_auditoria (acao, tabela_afetada, dados_posteriores, ip)
        VALUES ('legado', 'usuario', ${`Contato: ${inactive.email}`}, '127.0.0.1') RETURNING id_log`;
    const [activeLog] = await db`INSERT INTO log_auditoria (acao, tabela_afetada, id_usuario, dados_posteriores)
        VALUES ('controle', 'usuario', ${active.id_usuario}, ${JSON.stringify({ nome: active.nome })}) RETURNING id_log`;

    const notify = (account, eventKey, message, href) => db.begin(tx => enqueueNotification(tx, {
        userId: account.id_usuario, eventKey, message, href
    }));
    const ownedNotice = await notify(inactive, 'own', inactive.email, '/pedidos');
    const sharedNotice = await notify(active, 'history', inactive.nome, `/pedidos.html?id_pedido=${order.id_pedido}`);
    const reservedNotice = await notify(queued, 'reserved', queued.email, '/perfil');
    await db`UPDATE notificacao_email SET estado = 'enviando', reservado_em = now() WHERE id_notificacao = ${reservedNotice}`;

    holder = await db.reserve();
    await holder`BEGIN`;
    await holder`UPDATE usuario SET ultima_atividade_em = current_date WHERE id_usuario = ${loginInProgress.id_usuario}`;
    const results = await Promise.all([processDataRetention(), processDataRetention()]);
    await holder`COMMIT`;
    holder.release();
    holder = null;
    assert.equal(results.reduce((sum, batch) => sum + batch.expurgados, 0), 1);
    assert.equal(results.reduce((sum, batch) => sum + batch.arquivados, 0), 1);
    assert.equal(results.reduce((sum, batch) => sum + batch.anonimizados, 0), 2);

    const [archived] = await db`SELECT id_pedido, itens FROM devolucao_historica WHERE id_log = ${oldLog.id_log}`;
    assert.deepEqual(archived, { id_pedido: order.id_pedido, itens: [{ id_produto: 1, quantidade: 2, danificada: 1 }] });
    assert.equal((await db`SELECT 1 FROM log_auditoria WHERE id_log = ${oldLog.id_log}`).length, 0);
    const [recent] = await db`SELECT id_usuario, ip, dados_posteriores::jsonb FROM log_auditoria WHERE id_log = ${recentLog.id_log}`;
    assert.deepEqual(recent, { id_usuario: null, ip: null, dados_posteriores: {
        id_pedido: order.id_pedido, status: 'Devolvido', devolucao: archived.itens
    } });
    const [raw] = await db`SELECT ip, dados_posteriores FROM log_auditoria WHERE id_log = ${rawLog.id_log}`;
    assert.deepEqual(raw, { ip: null, dados_posteriores: null });
    const [control] = await db`SELECT dados_posteriores::jsonb FROM log_auditoria WHERE id_log = ${activeLog.id_log}`;
    assert.deepEqual(control.dados_posteriores, { nome: active.nome });

    const [preservedOrder] = await db`SELECT id_usuario, justificativa, motivo_recusa FROM pedido WHERE id_pedido = ${order.id_pedido}`;
    assert.deepEqual(preservedOrder, { id_usuario: inactive.id_usuario, justificativa: null, motivo_recusa: null });
    const [preservedRenewal] = await db`SELECT id_decisor, justificativa_estendimento, motivo_recusa
        FROM renovacao WHERE id_renovacao = ${renewal.id_renovacao}`;
    assert.deepEqual(preservedRenewal, { id_decisor: departedAdministrator.id_usuario, justificativa_estendimento: null, motivo_recusa: null });
    assert.equal((await db`SELECT 1 FROM notificacao WHERE id_notificacao = ${ownedNotice}`).length, 0);
    const [shared] = await db`SELECT mensagem FROM notificacao WHERE id_notificacao = ${sharedNotice}`;
    assert.match(shared.mensagem, /conta anonimizada/);
    assert.equal(await getProfileByAuthUserId(inactive.auth_user_id), null);
    const [anon] = await db`SELECT auth_user_id, google_sub, email, session_version, status_conta, nome, anonimizado_em IS NOT NULL AS anonimo
        FROM usuario WHERE id_usuario = ${inactive.id_usuario}`;
    assert.deepEqual(anon, { auth_user_id: null, google_sub: null, email: null, session_version: inactive.session_version + 1,
        status_conta: false, nome: 'Conta anonimizada', anonimo: true });
    assert.ok((await getManagedUser(inactive.id_usuario)).anonimizado_em);
    await assert.rejects(updateManagedUser(liveAdministrator.id_usuario, inactive.id_usuario, {
        active: true, reason: 'Teste de reativação'
    }), /só pode ser consultada/);
    for (const kept of [active, activeCheckout, liveAdministrator, loginInProgress, queued]) {
        assert.ok(await getProfileByAuthUserId(kept.auth_user_id));
    }
    assert.deepEqual(await processDataRetention(), { expurgados: 0, arquivados: 0, anonimizados: 0 });
    await db`UPDATE notificacao_email SET estado = 'enviado' WHERE id_notificacao = ${reservedNotice}`;
    assert.equal((await processDataRetention()).anonimizados, 1);
    const recreated = await upsertGoogleUserProfile({ sub: inactive.google_sub, email: inactive.email, name: inactive.nome });
    assert.notEqual(recreated.id_usuario, inactive.id_usuario);
    assert.equal(recreated.nivel_acesso, 0);
    console.log('OK: marco conservador, atividade, anonimização, concorrência, retenção de auditoria e histórico de devoluções.');
} finally {
    if (holder) {
        await holder`ROLLBACK`;
        holder.release();
    }
    if (db) await db.end();
    if (created) await admin`DROP DATABASE ${admin(name)}`;
    await admin.end();
}
