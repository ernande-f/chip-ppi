import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

export const schemaPaths = [
    'database/schema.sql',
    ...[
        'google_login', 'reservations', 'google_only', 'indexes', 'session_version',
        'pickup_deadline', 'return_conditions', 'loan_renewals', 'user_management',
        'notifications', 'inventory_usage', 'remove_cpf', 'report_indexes',
        'product_names', 'product_images', 'data_retention'
    ].map(name => `database/migrations/${name}.sql`)
];

export async function applySchema(connection, paths = schemaPaths, onApplied) {
    for (const path of paths) {
        await connection.unsafe(await readFile(resolve(root, path), 'utf8'));
        onApplied?.(path);
    }
}
