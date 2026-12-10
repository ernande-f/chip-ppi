import sql from '../db.js';

let photoColumnsEnsured = false;

async function ensureUserPhotoColumns() {
    if (photoColumnsEnsured) return;
    const [{ ready }] = await sql`
        SELECT count(*)::int = 2 AS ready
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'usuario'
          AND column_name IN ('foto_webp', 'foto_atualizada_em')
    `;
    if (ready) {
        photoColumnsEnsured = true;
        return;
    }
    const [{ has_table }] = await sql`
        SELECT to_regclass('public.usuario') IS NOT NULL AS has_table
    `;
    if (has_table) {
        await sql`
            ALTER TABLE public.usuario
            ADD COLUMN IF NOT EXISTS foto_webp bytea,
            ADD COLUMN IF NOT EXISTS foto_atualizada_em timestamptz
        `;
    }
}

export async function checkDatabase() {
    await ensureUserPhotoColumns();
    const [status] = await sql`
        WITH required(table_name, column_name) AS (VALUES
            ('usuario', 'google_sub'), ('usuario', 'auth_provider'), ('usuario', 'auth_user_id'), ('usuario', 'session_version'),
            ('usuario', 'foto_webp'), ('usuario', 'foto_atualizada_em'),
            ('pedido', 'data_aprovacao'), ('pedido', 'justificativa'),
            ('produto', 'foto_produto'), ('produto', 'foto_webp'), ('produto', 'foto_miniatura'), ('lista_de_desejos', 'quantidade'),
            ('contem_lista', 'qnt_danificada'), ('usuario', 'bloqueio_automatico_ate'),
            ('renovacao', 'status'), ('renovacao', 'id_decisor'),
            ('notificacao', 'chave_evento'), ('notificar', 'lida_em'),
            ('penalidade_atraso', 'id_pedido'), ('historico_uso_estoque', 'emprestadas'),
            ('usuario', 'ultima_atividade_em'), ('usuario', 'anonimizado_em'), ('devolucao_historica', 'id_pedido')
        )
        SELECT current_setting('TimeZone') AS timezone,
            NOT EXISTS (
                SELECT 1 FROM required LEFT JOIN information_schema.columns actual
                ON actual.table_schema = 'public' AND actual.table_name = required.table_name AND actual.column_name = required.column_name
                WHERE actual.column_name IS NULL
            ) AND NOT EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = 'usuario' AND column_name = 'cpf'
            ) AND EXISTS (
                SELECT 1 FROM pg_index
                WHERE indexrelid = to_regclass('public.produto_nome_lower_key') AND indisunique AND indisvalid
            ) AS schema_ready
    `;
    if (!status.schema_ready) throw new Error('Schema incompleto. Execute npm run db:setup antes de iniciar o CHIP.');
    photoColumnsEnsured = true;
    return status;
}
