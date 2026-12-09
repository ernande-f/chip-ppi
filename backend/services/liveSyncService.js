import sql from '../db.js';

export async function getLiveStatus(profile = null) {
    const [catalogRow] = await sql`
        SELECT
            count(*)::int AS total_produtos,
            COALESCE(max(id_produto), 0)::text AS max_produto,
            COALESCE(sum(estoque_total), 0)::text AS soma_estoque,
            COALESCE(sum(id_statusproduto), 0)::text AS soma_status,
            COALESCE(sum(length(nome) + COALESCE(length(descricao_produto), 0) + COALESCE(length(cor), 0) + COALESCE(octet_length(foto_webp), 0)), 0)::text AS soma_conteudo,
            (SELECT count(*)::int FROM categorizar) AS total_categorizar
        FROM produto
    `;
    const catalogVersion = [
        catalogRow.total_produtos,
        catalogRow.max_produto,
        catalogRow.soma_estoque,
        catalogRow.soma_status,
        catalogRow.soma_conteudo,
        catalogRow.total_categorizar
    ].join(':');

    if (!profile?.id_usuario) {
        return {
            catalogVersion,
            ordersVersion: null,
            unreadNotifications: 0,
            latestNotification: null
        };
    }

    const userId = profile.id_usuario;
    const technical = Number(profile.nivel_acesso) >= 1;

    const [[orderRow], [notifSummary], [latestNotif]] = await Promise.all([
        technical
            ? sql`
                SELECT
                    count(*)::int AS total_pedidos,
                    COALESCE(max(id_pedido), 0)::text AS max_pedido,
                    COALESCE(sum(id_status), 0)::text AS soma_status,
                    COALESCE((SELECT sum(qnt_devolvida + qnt_danificada) FROM contem_lista), 0)::text AS soma_devolucoes,
                    COALESCE((SELECT count(*)::int FROM renovacao), 0)::text AS total_renovacoes,
                    COALESCE((SELECT count(*)::int FROM renovacao WHERE status = 'Pendente'), 0)::text AS renovacoes_pendentes
                FROM pedido
            `
            : sql`
                SELECT
                    count(*)::int AS total_pedidos,
                    COALESCE(max(p.id_pedido), 0)::text AS max_pedido,
                    COALESCE(sum(p.id_status), 0)::text AS soma_status,
                    COALESCE((
                        SELECT sum(c.qnt_devolvida + c.qnt_danificada)
                        FROM contem_lista c
                        JOIN pedido p2 USING (id_pedido)
                        WHERE p2.id_usuario = ${userId}
                    ), 0)::text AS soma_devolucoes,
                    COALESCE((
                        SELECT count(*)::int
                        FROM renovacao_pedido rp
                        JOIN pedido p3 USING (id_pedido)
                        WHERE p3.id_usuario = ${userId}
                    ), 0)::text AS total_renovacoes,
                    COALESCE((
                        SELECT count(*)::int
                        FROM renovacao r
                        JOIN renovacao_pedido rp USING (id_renovacao)
                        JOIN pedido p4 USING (id_pedido)
                        WHERE p4.id_usuario = ${userId} AND r.status = 'Pendente'
                    ), 0)::text AS renovacoes_pendentes
                FROM pedido p
                WHERE p.id_usuario = ${userId}
            `,
        sql`
            SELECT count(*) FILTER (WHERE lida_em IS NULL)::int AS nao_lidas
            FROM notificar
            WHERE id_usuario = ${userId}
        `,
        sql`
            SELECT n.id_notificacao, n.mensagem, n.href, n.criada_em
            FROM notificar r
            JOIN notificacao n USING (id_notificacao)
            WHERE r.id_usuario = ${userId} AND r.lida_em IS NULL
            ORDER BY n.criada_em DESC, n.id_notificacao DESC
            LIMIT 1
        `
    ]);

    const ordersVersion = [
        orderRow.total_pedidos,
        orderRow.max_pedido,
        orderRow.soma_status,
        orderRow.soma_devolucoes,
        orderRow.total_renovacoes,
        orderRow.renovacoes_pendentes
    ].join(':');

    return {
        catalogVersion,
        ordersVersion,
        unreadNotifications: Number(notifSummary?.nao_lidas) || 0,
        latestNotification: latestNotif || null
    };
}
