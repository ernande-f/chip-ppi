BEGIN;

-- A instalação da política é a primeira data conhecida para contas legadas.
ALTER TABLE public.usuario
    ADD COLUMN IF NOT EXISTS ultima_atividade_em date NOT NULL DEFAULT current_date,
    ADD COLUMN IF NOT EXISTS anonimizado_em timestamptz;

CREATE INDEX IF NOT EXISTS idx_usuario_retencao
    ON public.usuario (ultima_atividade_em, id_usuario) WHERE anonimizado_em IS NULL;
CREATE INDEX IF NOT EXISTS idx_log_auditoria_retencao
    ON public.log_auditoria ("timestamp", id_log);

-- Movimentos de estoque continuam no histórico de empréstimo após o expurgo da auditoria.
CREATE TABLE IF NOT EXISTS public.devolucao_historica (
    id_log bigint PRIMARY KEY,
    id_pedido bigint NOT NULL REFERENCES public.pedido(id_pedido),
    registrada_em timestamptz NOT NULL,
    itens jsonb NOT NULL CHECK (jsonb_typeof(itens) = 'array')
);
CREATE INDEX IF NOT EXISTS idx_devolucao_historica_pedido
    ON public.devolucao_historica (id_pedido, id_log);
ALTER TABLE public.devolucao_historica ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.devolucao_historica FROM PUBLIC;

-- Conserva fatos operacionais estruturados. Campos livres e identificadores de conta são descartados.
CREATE OR REPLACE FUNCTION public.snapshot_auditoria_anonimo(payload jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
BEGIN
    CASE jsonb_typeof(payload)
        WHEN 'array' THEN
            RETURN (SELECT COALESCE(jsonb_agg(public.snapshot_auditoria_anonimo(value) ORDER BY position), '[]'::jsonb)
                FROM jsonb_array_elements(payload) WITH ORDINALITY AS item(value, position)
                WHERE jsonb_typeof(value) = 'object');
        WHEN 'object' THEN
            RETURN (SELECT COALESCE(jsonb_object_agg(key,
                    CASE WHEN key IN ('itens', 'devolucao', 'renovacao')
                         THEN public.snapshot_auditoria_anonimo(value) ELSE value END), '{}'::jsonb)
                FROM jsonb_each(payload) WHERE
                    (key IN ('itens', 'devolucao') AND jsonb_typeof(value) = 'array')
                    OR (key = 'renovacao' AND jsonb_typeof(value) = 'object')
                    OR (key IN ('id_pedido', 'id_produto', 'id_renovacao', 'quantidade', 'quantidade_anterior',
                               'qnt_solicitada', 'qnt_devolvida', 'qnt_danificada', 'danificada', 'dias_bloqueio', 'nivel_acesso')
                        AND value #>> '{}' ~ '^[0-9]{1,19}$')
                    OR (key IN ('data_prevista', 'data_estendida', 'bloqueio_automatico_ate', 'fim_bloqueio')
                        AND value #>> '{}' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
                    OR (key = 'status_conta' AND jsonb_typeof(value) = 'boolean')
                    OR (key = 'status' AND value #>> '{}' IN ('Pendente', 'Aprovado', 'Em separação',
                        'Pronto para retirada', 'Retirado', 'Devolvido', 'Negado', 'Cancelado', 'Expirado',
                        'Aprovada', 'Negada', 'Cancelada')));
        ELSE RETURN NULL;
    END CASE;
END $$;

COMMIT;
