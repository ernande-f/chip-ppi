BEGIN;

ALTER TABLE public.produto
    ADD COLUMN IF NOT EXISTS foto_webp bytea,
    ADD COLUMN IF NOT EXISTS foto_miniatura bytea;

COMMIT;
