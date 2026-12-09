import sql from '../db.js';

export class NotificationValidationError extends Error {}

function positiveId(value) {
    const id = Number(value);
    if (!Number.isSafeInteger(id) || id < 1) throw new NotificationValidationError('Identificador de notificação inválido.');
    return id;
}

export function isNotificationHref(href) {
    if (typeof href !== 'string' || !/^\/(?:pedidos(?:\.html)?(?:\?id_pedido=[1-9]\d*)?|perfil|usuarios\.html(?:\?id_usuario=[1-9]\d*)?)$/.test(href)) return false;
    const id = href.split('=')[1];
    return !id || Number.isSafeInteger(Number(id));
}

export async function enqueueNotification(db, { userId, eventKey, message, href = '/pedidos' }) {
    const id = positiveId(userId);
    if (typeof eventKey !== 'string' || !eventKey || eventKey.length > 220
        || typeof message !== 'string' || !message.trim() || message.length > 2000
        || !isNotificationHref(href)) {
        throw new NotificationValidationError('Notificação inválida.');
    }
    const [notification] = await db`INSERT INTO notificacao (mensagem,href,chave_evento)
        VALUES (${message.trim()},${href},${`${id}:${eventKey}`}) ON CONFLICT (chave_evento) DO NOTHING RETURNING id_notificacao`;
    if (!notification) return null;
    await db`INSERT INTO notificar (id_usuario,id_notificacao) VALUES (${id},${notification.id_notificacao})`;
    return notification.id_notificacao;
}

export async function enqueueStaffNotification(db, { eventKey, message, href = '/pedidos.html' }) {
    const staff = await db`SELECT id_usuario FROM usuario WHERE nivel_acesso IN (1,2) AND status_conta`;
    for (const user of staff) await enqueueNotification(db, { userId: user.id_usuario, eventKey, message, href });
}

export async function listNotifications(userId, { page = 1, unreadOnly = false } = {}) {
    const id = positiveId(userId);
    const pageNumber = positiveId(page);
    if (pageNumber > 1_000_000) throw new NotificationValidationError('Página inválida.');
    const onlyUnread = unreadOnly === true || unreadOnly === 'true';
    const [count] = await sql`SELECT count(*)::int AS total, count(*) FILTER (WHERE lida_em IS NULL)::int AS nao_lidas
        FROM notificar WHERE id_usuario = ${id}`;
    const notifications = await sql`SELECT n.id_notificacao,n.mensagem,n.href,n.criada_em,r.lida_em
        FROM notificar r JOIN notificacao n USING (id_notificacao)
        WHERE r.id_usuario = ${id} AND (${!onlyUnread} OR r.lida_em IS NULL)
        ORDER BY n.criada_em DESC,n.id_notificacao DESC LIMIT 20 OFFSET ${(pageNumber - 1) * 20}`;
    const total = onlyUnread ? count.nao_lidas : count.total;
    return { notificacoes: notifications, nao_lidas: count.nao_lidas, total, page: pageNumber, totalPages: Math.ceil(total / 20) };
}

export async function markNotificationRead(userId, notificationId) {
    const id = positiveId(userId);
    const notification = positiveId(notificationId);
    const [row] = await sql`UPDATE notificar SET lida_em = COALESCE(lida_em,now())
        WHERE id_usuario = ${id} AND id_notificacao = ${notification} RETURNING id_notificacao`;
    return Boolean(row);
}

export async function markAllNotificationsRead(userId) {
    await sql`UPDATE notificar SET lida_em = now() WHERE id_usuario = ${positiveId(userId)} AND lida_em IS NULL`;
}

export async function enqueueDueReminders() {
    const orders = await sql`SELECT p.id_pedido FROM pedido p JOIN status_pedido s USING (id_status) WHERE s.descricao_status = 'Retirado'`;
    for (const order of orders) {
        await sql.begin(async db => {
            // A mesma trava das decisões impede avisos de um prazo que acabou de mudar.
            const [current] = await db`SELECT p.id_usuario,p.data_retirada::text,p.duracao_dias,s.descricao_status
                FROM pedido p JOIN status_pedido s USING (id_status) WHERE p.id_pedido = ${order.id_pedido} FOR UPDATE OF p`;
            if (current?.descricao_status !== 'Retirado') return;
            const [date] = await db`WITH prazo AS (SELECT GREATEST(
                (SELECT max(r.data_estendida) FROM renovacao r JOIN renovacao_pedido rp USING (id_renovacao)
                    WHERE rp.id_pedido = ${order.id_pedido} AND r.status = 'Aprovada'),
                ${current.data_retirada}::date + ${current.duracao_dias}::int) AS valor)
                SELECT valor::text AS prazo,valor - current_date AS dias FROM prazo`;
            if (![1, 2].includes(date.dias)) return;
            await enqueueNotification(db, {
                userId: current.id_usuario, eventKey: `lembrete:${order.id_pedido}:${date.prazo}:${date.dias}`,
                message: `O prazo de devolução do pedido #${order.id_pedido} termina em ${date.dias} dia(s), em ${date.prazo.split('-').reverse().join('/')}.`, href: `/pedidos?id_pedido=${order.id_pedido}`
            });
        });
    }
}
