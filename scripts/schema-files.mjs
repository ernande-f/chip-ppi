import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

export const schemaPaths = ['database/schema.sql'];

export async function applySchema(connection, paths = schemaPaths, onApplied) {
    for (const path of paths) {
        await connection.unsafe(await readFile(resolve(root, path), 'utf8'));
        onApplied?.(path);
    }
}
