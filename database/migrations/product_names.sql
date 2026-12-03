BEGIN;

LOCK TABLE public.produto IN SHARE MODE;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM public.produto GROUP BY lower(nome) HAVING count(*) > 1) THEN
        RAISE EXCEPTION 'Há produtos com nomes duplicados.'
            USING ERRCODE = '23505', CONSTRAINT = 'produto_nome_lower_key';
    END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS produto_nome_lower_key ON public.produto (lower(nome));
DROP INDEX IF EXISTS public.idx_produto_nome_lower;

COMMIT;
