import postgres from 'postgres';
import { getDatabaseConfig } from '../backend/config.js';
import { applySchema, schemaPaths } from './schema-files.mjs';

const args = process.argv.slice(2);
const migrationPaths = args.length === 1 && args[0] === '--all' ? schemaPaths : args;

if (!migrationPaths.length) {
    throw new Error('Informe o caminho do arquivo SQL da migração.');
}

const { url, options } = getDatabaseConfig();
const sql = postgres(url, { ...options, max: 1, onnotice() {} });

try {
    await applySchema(sql, migrationPaths, path => console.log(`Migração aplicada com sucesso: ${path}`));
} catch (error) {
    if (error.code === '23505' && error.constraint_name === 'produto_nome_lower_key') {
        console.error('Há nomes de itens duplicados. Consulte a seção de atualização no guia de instalação antes de reaplicar o setup.');
    } else {
        console.error(`Falha ao aplicar schema/migração (${error.code || error.name}). Confira a conexão, permissões e dados existentes.`);
    }
    process.exitCode = 1;
} finally {
    await sql.end();
}
