-- Índices para acelerar relatórios gerenciais (série temporal, comparativo e pontualidade).

CREATE INDEX IF NOT EXISTS idx_pedido_data_pedido
    ON public.pedido (data_pedido);

CREATE INDEX IF NOT EXISTS idx_pedido_data_retirada
    ON public.pedido (data_retirada)
    WHERE data_retirada IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_pedido_data_devolucao
    ON public.pedido (data_devolucao)
    WHERE data_devolucao IS NOT NULL;
