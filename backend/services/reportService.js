import sql from '../db.js';
import { ORDER_STATUS } from './orderRules.js';

const MAX_REPORT_RANGE_DAYS = 3660;
const DAY_MS = 86_400_000;

export class ReportValidationError extends Error {}

export function validateReportFilters(filters, defaults) {
    const inicio = filters.inicio ?? defaults.inicio;
    const fim = filters.fim ?? defaults.fim;
    const status = filters.status ?? '';
    for (const value of [inicio, fim]) {
        if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)
            || value.startsWith('0000') || !Number.isFinite(Date.parse(`${value}T00:00:00Z`))
            || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) {
            throw new ReportValidationError('Informe datas válidas no formato AAAA-MM-DD.');
        }
    }
    if (inicio > fim) throw new ReportValidationError('A data inicial deve ser anterior ou igual à data final.');
    const rangeDays = (Date.parse(`${fim}T00:00:00Z`) - Date.parse(`${inicio}T00:00:00Z`)) / DAY_MS + 1;
    if (rangeDays > MAX_REPORT_RANGE_DAYS) {
        throw new ReportValidationError('Selecione um intervalo de até 10 anos.');
    }
    if (typeof status !== 'string' || (status && !Object.values(ORDER_STATUS).includes(status))) {
        throw new ReportValidationError('Selecione uma situação de pedido válida.');
    }
    return { inicio, fim, status };
}

export async function getReport(filters = {}) {
    const [defaults] = await sql`SELECT to_char(current_date - 29, 'YYYY-MM-DD') AS inicio, to_char(current_date, 'YYYY-MM-DD') AS fim`;
    const { inicio, fim, status } = validateReportFilters(filters, defaults);
    const [result] = await sql`
        WITH janela AS (
            SELECT
                ${inicio}::date AS inicio,
                ${fim}::date AS fim,
                ((${fim}::date - ${inicio}::date) + 1) AS dias,
                (${inicio}::date - ((${fim}::date - ${inicio}::date) + 1))::date AS anterior_inicio,
                (${inicio}::date - 1)::date AS anterior_fim,
                CASE WHEN ((${fim}::date - ${inicio}::date) + 1) <= 45 THEN 'dia' ELSE 'semana' END AS granularidade
        ), selecionados AS (
            SELECT pedido.*, status_pedido.descricao_status AS status,
                usuario.nome AS usuario_nome, usuario.email AS usuario_email
            FROM pedido JOIN status_pedido USING (id_status) JOIN usuario USING (id_usuario), janela
            WHERE pedido.data_pedido BETWEEN janela.inicio AND janela.fim
                AND (${status} = '' OR status_pedido.descricao_status = ${status})
        ), selecionados_anterior AS (
            SELECT pedido.*, status_pedido.descricao_status AS status
            FROM pedido JOIN status_pedido USING (id_status), janela
            WHERE pedido.data_pedido BETWEEN janela.anterior_inicio AND janela.anterior_fim
                AND (${status} = '' OR status_pedido.descricao_status = ${status})
        ), itens AS (
            SELECT contem_lista.*, produto.nome
            FROM contem_lista JOIN selecionados USING (id_pedido) JOIN produto USING (id_produto)
        ), itens_anterior AS (
            SELECT contem_lista.*
            FROM contem_lista JOIN selecionados_anterior USING (id_pedido)
        ), produtos_solicitados AS (
            SELECT id_produto, nome, sum(qnt_solicitada) AS quantidade, count(*) AS pedidos,
                sum(qnt_devolvida) AS recebidas, sum(qnt_danificada) AS danificadas
            FROM itens GROUP BY id_produto, nome
        ), unidades_por_pedido AS (
            SELECT id_pedido, sum(qnt_solicitada) AS quantidade FROM itens GROUP BY id_pedido
        ), quantidades AS (
            SELECT COALESCE(sum(qnt_solicitada), 0) AS solicitadas,
                COALESCE(sum(qnt_devolvida), 0) AS recebidas,
                COALESCE(sum(qnt_danificada), 0) AS danificadas
            FROM itens
        ), quantidades_anterior AS (
            SELECT COALESCE(sum(qnt_devolvida), 0) AS recebidas,
                COALESCE(sum(qnt_danificada), 0) AS danificadas
            FROM itens_anterior
        ), acervo AS (
            SELECT produto.id_produto, produto.nome, produto.estoque_total AS disponiveis
            FROM produto JOIN status_produto USING (id_statusproduto)
            WHERE status_produto.status_produto <> 'Arquivado'
        ), retiradas AS (
            SELECT pedido.id_pedido, pedido.data_retirada, contem_lista.id_produto, contem_lista.qnt_solicitada
            FROM pedido JOIN status_pedido USING (id_status) JOIN contem_lista USING (id_pedido), janela
            WHERE pedido.data_retirada BETWEEN janela.inicio AND janela.fim
                AND status_pedido.descricao_status IN ('Retirado', 'Devolvido')
        ), retiradas_anterior AS (
            SELECT pedido.id_pedido, contem_lista.qnt_solicitada
            FROM pedido JOIN status_pedido USING (id_status) JOIN contem_lista USING (id_pedido), janela
            WHERE pedido.data_retirada BETWEEN janela.anterior_inicio AND janela.anterior_fim
                AND status_pedido.descricao_status IN ('Retirado', 'Devolvido')
        ), devolucoes_periodo AS (
            SELECT pedido.id_pedido, pedido.data_devolucao
            FROM pedido JOIN status_pedido USING (id_status), janela
            WHERE pedido.data_devolucao BETWEEN janela.inicio AND janela.fim
                AND status_pedido.descricao_status = 'Devolvido'
        ), emprestados AS (
            SELECT produto.id_produto, produto.nome, sum(retiradas.qnt_solicitada) AS quantidade,
                count(DISTINCT retiradas.id_pedido) AS pedidos
            FROM retiradas JOIN produto USING (id_produto)
            GROUP BY produto.id_produto, produto.nome
        ), sem_emprestimo AS (
            SELECT acervo.* FROM acervo
            WHERE NOT EXISTS (SELECT 1 FROM retiradas WHERE retiradas.id_produto = acervo.id_produto)
        ), leituras AS (
            SELECT historico_uso_estoque.*,
                disponiveis = 0 AND reservadas = 0 AND emprestadas > 0 AS completo,
                lag(disponiveis = 0 AND reservadas = 0 AND emprestadas > 0, 1, false)
                    OVER (PARTITION BY id_produto ORDER BY registrado_em, id_registro) AS anterior_completo
            FROM historico_uso_estoque
        ), entradas_completas AS (
            SELECT leituras.* FROM leituras, janela
            WHERE completo AND NOT anterior_completo AND origem <> 'inicio'
                AND registrado_em >= janela.inicio::timestamptz
                AND registrado_em < (janela.fim + 1)::timestamptz
        ), entradas_completas_anterior AS (
            SELECT DISTINCT leituras.id_produto FROM leituras, janela
            WHERE completo AND NOT anterior_completo AND origem <> 'inicio'
                AND registrado_em >= janela.anterior_inicio::timestamptz
                AND registrado_em < (janela.anterior_fim + 1)::timestamptz
        ), totalmente_emprestados AS (
            SELECT produto.id_produto, produto.nome, min(registrado_em) AS primeiro_registro,
                max(registrado_em) AS ultimo_registro, max(emprestadas) AS unidades,
                count(*) AS registros
            FROM entradas_completas JOIN produto USING (id_produto)
            GROUP BY produto.id_produto, produto.nome
        ), sem_solicitacao AS (
            SELECT acervo.id_produto, acervo.nome
            FROM acervo LEFT JOIN produtos_solicitados USING (id_produto)
            WHERE produtos_solicitados.id_produto IS NULL
        ), comparacao_itens AS (
            SELECT produto.id_produto, produto.nome, acervo.id_produto IS NOT NULL AS no_acervo_atual,
                COALESCE(produtos_solicitados.quantidade, 0) AS unidades_solicitadas,
                COALESCE(produtos_solicitados.pedidos, 0) AS pedidos_solicitados,
                COALESCE(emprestados.quantidade, 0) AS unidades_emprestadas,
                COALESCE(emprestados.pedidos, 0) AS emprestimos,
                COALESCE(totalmente_emprestados.registros, 0) AS ocorrencias_100_percentual
            FROM produto
            LEFT JOIN acervo USING (id_produto)
            LEFT JOIN produtos_solicitados USING (id_produto)
            LEFT JOIN emprestados USING (id_produto)
            LEFT JOIN totalmente_emprestados USING (id_produto)
            WHERE acervo.id_produto IS NOT NULL OR produtos_solicitados.id_produto IS NOT NULL
                OR emprestados.id_produto IS NOT NULL OR totalmente_emprestados.id_produto IS NOT NULL
        ), renovacao_aprovada_max AS (
            SELECT renovacao_pedido.id_pedido, max(renovacao.data_estendida) AS max_data_estendida
            FROM renovacao
            JOIN renovacao_pedido USING (id_renovacao)
            WHERE renovacao.status = 'Aprovada'
            GROUP BY renovacao_pedido.id_pedido
        ), pontualidade_devolvidos AS (
            SELECT
                selecionados.id_pedido,
                selecionados.data_devolucao,
                GREATEST(
                    selecionados.data_retirada + selecionados.duracao_dias,
                    renovacao_aprovada_max.max_data_estendida
                ) AS prazo_efetivo
            FROM selecionados
            LEFT JOIN renovacao_aprovada_max USING (id_pedido)
            WHERE selecionados.status = 'Devolvido'
                AND selecionados.data_retirada IS NOT NULL
                AND selecionados.data_devolucao >= selecionados.data_retirada
        ), em_atraso_agora_cte AS (
            SELECT count(*) AS total
            FROM pedido
            JOIN status_pedido USING (id_status)
            LEFT JOIN renovacao_aprovada_max USING (id_pedido)
            WHERE status_pedido.descricao_status = 'Retirado'
                AND pedido.data_retirada IS NOT NULL
                AND GREATEST(
                    pedido.data_retirada + pedido.duracao_dias,
                    renovacao_aprovada_max.max_data_estendida
                ) < current_date
        ), renovacoes_periodo AS (
            SELECT
                count(*) AS solicitadas,
                count(*) FILTER (WHERE renovacao.status = 'Aprovada') AS aprovadas,
                count(*) FILTER (WHERE renovacao.status = 'Negada') AS negadas,
                count(*) FILTER (WHERE renovacao.status = 'Pendente') AS pendentes
            FROM renovacao, janela
            WHERE renovacao.data_solicitacao BETWEEN janela.inicio AND janela.fim
        ), buckets AS (
            SELECT
                gs::date AS inicio,
                CASE
                    WHEN janela.granularidade = 'dia' THEN gs::date
                    ELSE LEAST((gs + interval '6 days')::date, janela.fim)
                END AS fim,
                to_char(gs::date, 'DD/MM') AS label
            FROM janela,
            LATERAL generate_series(
                janela.inicio,
                janela.fim,
                CASE WHEN janela.granularidade = 'dia' THEN interval '1 day' ELSE interval '7 days' END
            ) AS gs
        ), movimentos AS (
            SELECT data_pedido AS data, count(*) AS pedidos, 0 AS retiradas, 0 AS devolucoes, 0 AS unidades
            FROM selecionados GROUP BY data_pedido
            UNION ALL
            SELECT data_retirada, 0, count(DISTINCT id_pedido), 0, sum(qnt_solicitada)
            FROM retiradas GROUP BY data_retirada
            UNION ALL
            SELECT data_devolucao, 0, 0, count(*), 0
            FROM devolucoes_periodo GROUP BY data_devolucao
        ), movimentos_por_bucket AS (
            SELECT janela.inicio + CASE WHEN janela.granularidade = 'dia' THEN movimentos.data - janela.inicio
                ELSE ((movimentos.data - janela.inicio) / 7) * 7 END AS inicio,
                sum(pedidos) AS pedidos, sum(retiradas) AS retiradas, sum(devolucoes) AS devolucoes, sum(unidades) AS unidades
            FROM movimentos CROSS JOIN janela GROUP BY 1
        ), serie_pontos AS (
            SELECT
                to_char(buckets.inicio, 'YYYY-MM-DD') AS inicio,
                to_char(buckets.fim, 'YYYY-MM-DD') AS fim,
                buckets.label,
                COALESCE(m.pedidos, 0) AS pedidos_solicitados,
                COALESCE(m.retiradas, 0) AS retiradas,
                COALESCE(m.devolucoes, 0) AS devolucoes,
                COALESCE(m.unidades, 0) AS unidades_retiradas
            FROM buckets LEFT JOIN movimentos_por_bucket m USING (inicio)
        ), atividade_produtos AS (
            SELECT id_produto, id_pedido, qnt_solicitada AS emprestadas, 0 AS solicitadas FROM retiradas
            UNION ALL
            SELECT id_produto, NULL, 0, quantidade FROM produtos_solicitados
        ), categorias_agregadas AS (
            SELECT categoria.id_categoria, COALESCE(categoria.nome_categoria, 'Sem categoria') AS nome,
                sum(atividade_produtos.emprestadas) AS unidades_emprestadas,
                count(DISTINCT atividade_produtos.id_pedido) AS emprestimos,
                sum(atividade_produtos.solicitadas) AS unidades_solicitadas,
                count(DISTINCT atividade_produtos.id_produto) AS itens_distintos
            FROM atividade_produtos
            LEFT JOIN categorizar USING (id_produto)
            LEFT JOIN categoria USING (id_categoria)
            GROUP BY categoria.id_categoria, categoria.nome_categoria
        ), resumo_atual AS (
            SELECT
                count(*) AS total_pedidos,
                count(*) FILTER (WHERE status = 'Devolvido') AS pedidos_concluidos,
                count(DISTINCT id_usuario) AS usuarios_ativos,
                round(avg(data_devolucao - data_retirada)
                    FILTER (WHERE status = 'Devolvido' AND data_devolucao >= data_retirada), 2) AS tempo_medio_emprestimo_dias,
                round(avg(data_aprovacao - data_pedido)
                    FILTER (WHERE data_aprovacao IS NOT NULL AND data_aprovacao >= data_pedido), 2) AS tempo_medio_aprovacao_dias,
                round(avg(data_retirada - data_aprovacao)
                    FILTER (WHERE data_retirada IS NOT NULL AND data_aprovacao IS NOT NULL AND data_retirada >= data_aprovacao), 2) AS tempo_medio_retirada_dias,
                count(*) FILTER (WHERE status IN ('Negado', 'Cancelado', 'Expirado')) AS pedidos_perdidos
            FROM selecionados
        ), resumo_anterior AS (
            SELECT
                count(*) AS total_pedidos,
                count(*) FILTER (WHERE status = 'Devolvido') AS pedidos_concluidos,
                round(avg(data_devolucao - data_retirada)
                    FILTER (WHERE status = 'Devolvido' AND data_devolucao >= data_retirada), 2) AS tempo_medio_emprestimo_dias
            FROM selecionados_anterior
        ), metricas_comp AS (
            SELECT
                ra.total_pedidos AS pedidos_atual,
                rp.total_pedidos AS pedidos_anterior,
                ra.pedidos_concluidos AS concluidos_atual,
                rp.pedidos_concluidos AS concluidos_anterior,
                (SELECT count(DISTINCT id_pedido) FROM retiradas) AS emprestimos_atual,
                (SELECT count(DISTINCT id_pedido) FROM retiradas_anterior) AS emprestimos_anterior,
                (SELECT COALESCE(sum(qnt_solicitada), 0) FROM retiradas) AS unidades_atual,
                (SELECT COALESCE(sum(qnt_solicitada), 0) FROM retiradas_anterior) AS unidades_anterior,
                (SELECT count(*) FROM totalmente_emprestados) AS cem_atual,
                (SELECT count(*) FROM entradas_completas_anterior) AS cem_anterior,
                round(qa.danificadas * 100.0 / NULLIF(qa.recebidas, 0), 2) AS danos_atual,
                round(qp.danificadas * 100.0 / NULLIF(qp.recebidas, 0), 2) AS danos_anterior,
                ra.tempo_medio_emprestimo_dias AS tempo_atual,
                rp.tempo_medio_emprestimo_dias AS tempo_anterior
            FROM resumo_atual ra, resumo_anterior rp, quantidades qa, quantidades_anterior qp
        )
        SELECT json_build_object(
            'periodo', json_build_object('inicio', ${inicio}::text, 'fim', ${fim}::text),
            'situacao', ${status}::text,
            'utilizacao', json_build_object(
                'acompanhamento_desde', (SELECT min(registrado_em) FROM historico_uso_estoque),
                'resumo', json_build_object(
                    'emprestimos', (SELECT count(DISTINCT id_pedido) FROM retiradas),
                    'unidades_emprestadas', (SELECT COALESCE(sum(qnt_solicitada), 0) FROM retiradas),
                    'itens_emprestados', (SELECT count(*) FROM emprestados),
                    'itens_acervo', (SELECT count(*) FROM acervo),
                    'itens_sem_emprestimo', (SELECT count(*) FROM sem_emprestimo),
                    'itens_totalmente_emprestados', (SELECT count(*) FROM totalmente_emprestados)
                ),
                'totalmente_emprestados', COALESCE((SELECT json_agg(linha ORDER BY linha.ultimo_registro DESC, linha.nome, linha.id_produto)
                    FROM totalmente_emprestados linha), '[]'::json),
                'sem_emprestimo', COALESCE((SELECT json_agg(linha ORDER BY linha.nome, linha.id_produto)
                    FROM sem_emprestimo linha), '[]'::json),
                'emprestados', COALESCE((SELECT json_agg(linha ORDER BY linha.quantidade DESC, linha.nome, linha.id_produto)
                    FROM emprestados linha), '[]'::json),
                'menos_emprestados', COALESCE((SELECT json_agg(linha ORDER BY linha.quantidade, linha.nome, linha.id_produto)
                    FROM emprestados linha), '[]'::json)
            ),
            'resumo', (SELECT json_build_object(
                'total_pedidos', total_pedidos,
                'pedidos_concluidos', pedidos_concluidos,
                'usuarios_ativos', usuarios_ativos,
                'tempo_medio_emprestimo_dias', tempo_medio_emprestimo_dias
            ) FROM resumo_atual),
            'quantidades', (SELECT json_build_object(
                'solicitadas', solicitadas, 'recebidas', recebidas, 'danificadas', danificadas,
                'taxa_danos_percentual', round(danificadas * 100.0 / NULLIF(recebidas, 0), 2)
            ) FROM quantidades),
            'comparativo', (SELECT json_build_object(
                'periodo_anterior', json_build_object(
                    'inicio', to_char(janela.anterior_inicio, 'YYYY-MM-DD'),
                    'fim', to_char(janela.anterior_fim, 'YYYY-MM-DD'),
                    'dias', janela.dias
                ),
                'pedidos', json_build_object(
                    'atual', mc.pedidos_atual, 'anterior', mc.pedidos_anterior,
                    'delta_percentual', CASE WHEN mc.pedidos_anterior > 0 THEN round((mc.pedidos_atual - mc.pedidos_anterior) * 100.0 / mc.pedidos_anterior, 2) ELSE NULL END
                ),
                'concluidos', json_build_object(
                    'atual', mc.concluidos_atual, 'anterior', mc.concluidos_anterior,
                    'delta_percentual', CASE WHEN mc.concluidos_anterior > 0 THEN round((mc.concluidos_atual - mc.concluidos_anterior) * 100.0 / mc.concluidos_anterior, 2) ELSE NULL END
                ),
                'emprestimos', json_build_object(
                    'atual', mc.emprestimos_atual, 'anterior', mc.emprestimos_anterior,
                    'delta_percentual', CASE WHEN mc.emprestimos_anterior > 0 THEN round((mc.emprestimos_atual - mc.emprestimos_anterior) * 100.0 / mc.emprestimos_anterior, 2) ELSE NULL END
                ),
                'unidades_emprestadas', json_build_object(
                    'atual', mc.unidades_atual, 'anterior', mc.unidades_anterior,
                    'delta_percentual', CASE WHEN mc.unidades_anterior > 0 THEN round((mc.unidades_atual - mc.unidades_anterior) * 100.0 / mc.unidades_anterior, 2) ELSE NULL END
                ),
                'itens_totalmente_emprestados', json_build_object(
                    'atual', mc.cem_atual, 'anterior', mc.cem_anterior,
                    'delta_percentual', CASE WHEN mc.cem_anterior > 0 THEN round((mc.cem_atual - mc.cem_anterior) * 100.0 / mc.cem_anterior, 2) ELSE NULL END
                ),
                'taxa_danos_percentual', json_build_object(
                    'atual', mc.danos_atual, 'anterior', mc.danos_anterior,
                    'delta_percentual', CASE WHEN mc.danos_atual IS NOT NULL AND mc.danos_anterior IS NOT NULL AND mc.danos_anterior > 0
                        THEN round((mc.danos_atual - mc.danos_anterior) * 100.0 / mc.danos_anterior, 2) ELSE NULL END,
                    'delta_pontos', CASE WHEN mc.danos_atual IS NOT NULL AND mc.danos_anterior IS NOT NULL
                        THEN round(mc.danos_atual - mc.danos_anterior, 2) ELSE NULL END
                ),
                'tempo_medio_emprestimo_dias', json_build_object(
                    'atual', mc.tempo_atual, 'anterior', mc.tempo_anterior,
                    'delta_percentual', CASE WHEN mc.tempo_atual IS NOT NULL AND mc.tempo_anterior IS NOT NULL AND mc.tempo_anterior > 0
                        THEN round((mc.tempo_atual - mc.tempo_anterior) * 100.0 / mc.tempo_anterior, 2) ELSE NULL END
                )
            ) FROM metricas_comp mc, janela),
            'serie_temporal', json_build_object(
                'granularidade', (SELECT granularidade FROM janela),
                'pontos', COALESCE((SELECT json_agg(linha ORDER BY linha.inicio) FROM serie_pontos linha), '[]'::json)
            ),
            'categorias', COALESCE((SELECT json_agg(linha ORDER BY linha.unidades_emprestadas DESC, linha.unidades_solicitadas DESC, linha.nome)
                FROM categorias_agregadas linha), '[]'::json),
            'pontualidade', (SELECT json_build_object(
                'no_prazo', count(*) FILTER (WHERE data_devolucao <= prazo_efetivo),
                'com_atraso', count(*) FILTER (WHERE data_devolucao > prazo_efetivo),
                'total_avaliados', count(*),
                'taxa_pontualidade_percentual', round(count(*) FILTER (WHERE data_devolucao <= prazo_efetivo) * 100.0 / NULLIF(count(*), 0), 2),
                'atraso_medio_dias', round(avg(data_devolucao - prazo_efetivo) FILTER (WHERE data_devolucao > prazo_efetivo), 2),
                'em_atraso_agora', (SELECT total FROM em_atraso_agora_cte),
                'renovacoes_solicitadas', (SELECT solicitadas FROM renovacoes_periodo),
                'renovacoes_aprovadas', (SELECT aprovadas FROM renovacoes_periodo),
                'renovacoes_negadas', (SELECT negadas FROM renovacoes_periodo),
                'renovacoes_pendentes', (SELECT pendentes FROM renovacoes_periodo)
            ) FROM pontualidade_devolvidos),
            'operacao', (SELECT json_build_object(
                'taxa_uso_acervo_percentual', round(
                    ((SELECT count(*) FROM acervo) - (SELECT count(*) FROM sem_emprestimo)) * 100.0
                    / NULLIF((SELECT count(*) FROM acervo), 0), 2),
                'tempo_medio_aprovacao_dias', ra.tempo_medio_aprovacao_dias,
                'tempo_medio_retirada_dias', ra.tempo_medio_retirada_dias,
                'taxa_conclusao_percentual', round(ra.pedidos_concluidos * 100.0 / NULLIF(ra.total_pedidos, 0), 2),
                'taxa_perda_percentual', round(ra.pedidos_perdidos * 100.0 / NULLIF(ra.total_pedidos, 0), 2),
                'pedidos_perdidos', ra.pedidos_perdidos
            ) FROM resumo_atual ra),
            'status', COALESCE((SELECT json_agg(linha ORDER BY linha.id_status) FROM (
                SELECT status_pedido.id_status, status_pedido.descricao_status AS status, count(selecionados.id_pedido) AS total
                FROM status_pedido LEFT JOIN selecionados USING (id_status)
                GROUP BY status_pedido.id_status, status_pedido.descricao_status
            ) linha), '[]'::json),
            'itens', COALESCE((SELECT json_agg(linha ORDER BY linha.quantidade DESC, linha.nome, linha.id_produto)
                FROM produtos_solicitados linha), '[]'::json),
            'procura', json_build_object(
                'menos_solicitados', COALESCE((SELECT json_agg(linha ORDER BY linha.quantidade, linha.nome, linha.id_produto)
                    FROM produtos_solicitados linha), '[]'::json),
                'sem_solicitacao', COALESCE((SELECT json_agg(linha ORDER BY linha.nome, linha.id_produto)
                    FROM sem_solicitacao linha), '[]'::json)
            ),
            'comparacao_itens', COALESCE((SELECT json_agg(linha ORDER BY
                greatest(linha.unidades_solicitadas, linha.unidades_emprestadas) DESC,
                linha.unidades_solicitadas DESC, linha.nome, linha.id_produto)
                FROM comparacao_itens linha), '[]'::json),
            'usuarios', COALESCE((SELECT json_agg(linha ORDER BY linha.pedidos DESC, linha.nome, linha.id_usuario) FROM (
                SELECT id_usuario, usuario_nome AS nome, usuario_email AS email, count(*) AS pedidos
                FROM selecionados GROUP BY id_usuario, usuario_nome, usuario_email
            ) linha), '[]'::json),
            'pedidos', COALESCE((SELECT json_agg(linha ORDER BY linha.data_pedido DESC, linha.id_pedido DESC) FROM (
                SELECT id_pedido, to_char(data_pedido, 'YYYY-MM-DD') AS data_pedido, status,
                    usuario_nome, usuario_email, to_char(data_retirada, 'YYYY-MM-DD') AS data_retirada,
                    to_char(data_devolucao, 'YYYY-MM-DD') AS data_devolucao,
                    COALESCE(unidades_por_pedido.quantidade, 0) AS quantidade
                FROM selecionados LEFT JOIN unidades_por_pedido USING (id_pedido)
            ) linha), '[]'::json)
        ) AS relatorio`;
    return result.relatorio;
}

export function reportToCsv(report) {
    const uso = report.utilizacao;
    const rows = [
        ['CHIP — Relatório de utilização e pedidos'],
        ['Período inclusivo', report.periodo.inicio, report.periodo.fim],
        ['Utilização: retiradas e entradas em 100% no período; independente do filtro de situação'],
        ['Acompanhamento do estoque desde', uso.acompanhamento_desde ?? 'Sem registros'],
        ['O estoque anterior ao acompanhamento não pode ser reconstruído. O estado inicial não conta como chegada a 100%.'],
        ['Métrica de utilização', 'Valor'],
        ['Empréstimos com retirada', uso.resumo.emprestimos],
        ['Unidades emprestadas', uso.resumo.unidades_emprestadas],
        ['Itens distintos emprestados, incluindo arquivados', uso.resumo.itens_emprestados],
        ['Itens no acervo atual', uso.resumo.itens_acervo],
        ['Itens do acervo atual sem retirada no período', uso.resumo.itens_sem_emprestimo],
        ['Itens que chegaram a 100% emprestado no período', uso.resumo.itens_totalmente_emprestados],
        [], ['Itens que chegaram a 100% emprestado no período'],
        ['Item', 'Maior quantidade ao atingir 100%', 'Primeiro registro', 'Último registro', 'Registros de entrada em 100%'],
        ...uso.totalmente_emprestados.map(row => [row.nome, row.unidades, row.primeiro_registro, row.ultimo_registro, row.registros]),
        [], ['Itens do acervo atual sem empréstimos no período (sem retirada)'],
        ['Item', 'Disponíveis agora'], ...uso.sem_emprestimo.map(row => [row.nome, row.disponiveis]),
        [], ['Empréstimos realizados por item, pela data de retirada'],
        ['Item', 'Unidades emprestadas', 'Pedidos'], ...uso.emprestados.map(row => [row.nome, row.quantidade, row.pedidos]),
        [], ['Itens menos emprestados no período'],
        ['Item', 'Unidades emprestadas', 'Pedidos'], ...uso.menos_emprestados.map(row => [row.nome, row.quantidade, row.pedidos]),
        [], ['Detalhes das solicitações'],
        ['Data da solicitação (inclusiva)', report.periodo.inicio, report.periodo.fim],
        ['Situação atual', report.situacao || 'Todas'],
        ['Métrica', 'Valor'],
        ['Pedidos', report.resumo.total_pedidos],
        ['Pedidos concluídos', report.resumo.pedidos_concluidos],
        ['Usuários com pedidos', report.resumo.usuarios_ativos],
        ['Tempo médio de empréstimo dos concluídos (dias)', report.resumo.tempo_medio_emprestimo_dias ?? 'Sem dados'],
        ['Unidades solicitadas', report.quantidades.solicitadas],
        ['Unidades recebidas, incluindo danificadas', report.quantidades.recebidas],
        ['Unidades danificadas', report.quantidades.danificadas],
        ['Taxa de danos (% das unidades recebidas)', report.quantidades.taxa_danos_percentual ?? 'Sem dados'],
        [], ['Situação atual', 'Pedidos'], ...report.status.map(row => [row.status, row.total]),
        [], ['Item', 'Unidades solicitadas', 'Pedidos', 'Recebidas', 'Danificadas'],
        ...report.itens.map(row => [row.nome, row.quantidade, row.pedidos, row.recebidas, row.danificadas]),
        [], ['Usuário', 'E-mail', 'Pedidos'], ...report.usuarios.map(row => [row.nome, row.email, row.pedidos]),
        [], ['Pedido', 'Solicitado em', 'Situação atual', 'Usuário', 'E-mail', 'Unidades', 'Retirado em', 'Devolvido em'],
        ...report.pedidos.map(row => [row.id_pedido, row.data_pedido, row.status, row.usuario_nome, row.usuario_email, row.quantidade, row.data_retirada, row.data_devolucao])
    ];
    return '\uFEFF' + rows.map(row => row.map(value => {
        let text = String(value ?? '').replaceAll('\0', '');
        if (typeof value === 'string' && (/^\s*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text))) text = `'${text}`;
        return `"${text.replaceAll('"', '""')}"`;
    }).join(';')).join('\r\n');
}
