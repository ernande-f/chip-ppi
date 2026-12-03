import sql from '../db.js';
import { recordInventoryUsage } from './inventoryUsage.js';
import { decodeProductImage, legacyPhotoHref, webpVariant } from './productImages.js';

export class ProductValidationError extends Error {}
export class ProductConflictError extends Error {}
export class ProductNotFoundError extends Error {}

const STATUS = {
    AVAILABLE: 'Disponível',
    UNAVAILABLE: 'Indisponível',
    ARCHIVED: 'Arquivado'
};

let _statusCache = null;
const pendingLegacyPhotos = new Map();

function normalizeText(value) {
    return typeof value === 'string' ? value.trim() : '';
}

function normalizeId(value) {
    const id = Number(value);

    if (!Number.isSafeInteger(id) || id < 1) {
        throw new ProductValidationError('Item inválido.');
    }

    return id;
}

function normalizeQuantity(value) {
    const quantity = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;

    if (!Number.isInteger(quantity) || quantity < 0 || quantity > 2_147_483_647) {
        throw new ProductValidationError('Informe uma quantidade inteira igual ou maior que zero.');
    }

    return quantity;
}

function normalizeCategories(categories) {
    if (!Array.isArray(categories)) {
        return [];
    }

    const normalized = categories
        .map(normalizeText)
        .filter(Boolean)
        .map((category) => category.slice(0, 100));

    const unique = new Map();
    normalized.forEach((category) => {
        const key = category.toLocaleLowerCase('pt-BR');
        if (!unique.has(key)) {
            unique.set(key, category);
        }
    });

    return [...unique.values()];
}

async function prepareProductPhotos(upload) {
    if (!upload) return null;
    try {
        const [foto_webp, foto_miniatura] = await Promise.all([webpVariant(upload, 800), webpVariant(upload, 320)]);
        return { foto_webp, foto_miniatura };
    } catch {
        throw new ProductValidationError('Não foi possível ler a foto. Verifique o formato e selecione uma imagem válida.');
    }
}

function normalizeProductData(data, { partial = false } = {}) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ProductValidationError('Informe os dados do item.');
    const nome = normalizeText(data.nome);
    const descricaoProduto = normalizeText(data.descricao_produto);
    const cor = normalizeText(data.cor);
    const fotoProduto = normalizeText(data.foto_produto);
    const categorias = normalizeCategories(data.categorias);

    if (!partial || data.nome !== undefined) {
        if (nome.length < 2 || nome.length > 50) {
            throw new ProductValidationError('Informe um nome entre 2 e 50 caracteres.');
        }
    }

    if (!partial || data.descricao_produto !== undefined) {
        if (descricaoProduto.length < 3) {
            throw new ProductValidationError('Informe uma descrição do item.');
        }
    }

    if (!partial || data.cor !== undefined) {
        if (cor && cor.length > 20) {
            throw new ProductValidationError('A cor deve ter no máximo 20 caracteres.');
        }
    }

    const estoque = !partial || data.estoque_total !== undefined ? normalizeQuantity(data.estoque_total) : undefined;
    if (partial && estoque !== undefined && data.estoque_anterior === undefined) {
        throw new ProductValidationError('Reabra o item para conferir o saldo antes de ajustar o estoque.');
    }
    const estoqueAnterior = partial && estoque !== undefined ? normalizeQuantity(data.estoque_anterior) : undefined;
    let upload;

    if (!partial || data.foto_produto !== undefined) {
        if (!fotoProduto) {
            throw new ProductValidationError('Adicione uma foto do item.');
        }

        try {
            upload = decodeProductImage(fotoProduto);
        } catch (error) {
            throw new ProductValidationError(error.message);
        }
    }

    if (!partial || data.categorias !== undefined) {
        if (categorias.length === 0) {
            throw new ProductValidationError('Informe ao menos uma categoria.');
        }
    }

    return {
        nome,
        descricao_produto: descricaoProduto,
        estoque_total: estoque,
        estoque_anterior: estoqueAnterior,
        cor: cor || null,
        foto_produto: fotoProduto,
        upload,
        categorias
    };
}

export function validateProductPayload(data, options) {
    return normalizeProductData(data, options);
}

function withPhotoUrl({ tem_foto, ...product }, miniature = false) {
    const suffix = miniature ? '?size=thumb' : '';
    return { ...product, foto_produto: tem_foto ? `/api/produtos/${product.id_produto}/foto${suffix}` : null };
}

function handleProductWriteError(error) {
    if (error.code === '23505' && error.constraint_name === 'produto_nome_lower_key') {
        throw new ProductConflictError('Já existe um item cadastrado com esse nome.');
    }
    throw error;
}

async function ensureStatuses(db) {
    if (_statusCache) return _statusCache;

    for (const status of Object.values(STATUS)) {
        const [existing] = await db`
            SELECT id_statusproduto
            FROM status_produto
            WHERE lower(status_produto) = lower(${status})
            LIMIT 1
        `;

        if (!existing) {
            await db`INSERT INTO status_produto (status_produto) VALUES (${status})`;
        }
    }

    const rows = await db`SELECT id_statusproduto, status_produto FROM status_produto`;
    _statusCache = new Map(rows.map((r) => [r.status_produto.toLowerCase(), r.id_statusproduto]));
    return _statusCache;
}

async function getStatusId(db, status) {
    if (!_statusCache) {
        await ensureStatuses(db);
    }

    const cachedId = _statusCache?.get(status.toLowerCase());
    if (cachedId) {
        return cachedId;
    }

    const [row] = await db`
        SELECT id_statusproduto
        FROM status_produto
        WHERE lower(status_produto) = lower(${status})
        LIMIT 1
    `;

    if (!row) {
        throw new Error(`Status de produto não encontrado: ${status}`);
    }

    _statusCache.set(status.toLowerCase(), row.id_statusproduto);
    return row.id_statusproduto;
}

async function replaceCategories(db, productId, categories) {
    await db`DELETE FROM categorizar WHERE id_produto = ${productId}`;

    if (!categories || categories.length === 0) {
        return;
    }

    for (const categoryName of categories) {
        let [category] = await db`
            SELECT id_categoria
            FROM categoria
            WHERE lower(nome_categoria) = lower(${categoryName})
            LIMIT 1
        `;

        if (!category) {
            [category] = await db`
                INSERT INTO categoria (nome_categoria)
                VALUES (${categoryName})
                RETURNING id_categoria
            `;
        }

        await db`
            INSERT INTO categorizar (id_categoria, id_produto)
            VALUES (${category.id_categoria}, ${productId})
            ON CONFLICT DO NOTHING
        `;
    }
}

function productQueryFilters(filters = {}) {
    const status = normalizeText(filters.status);
    if (status && !Object.values(STATUS).includes(status)) {
        throw new ProductValidationError('Situação de item inválida.');
    }
    return {
        status,
        search: normalizeText(filters.search || filters.q).slice(0, 100),
        category: normalizeText(filters.category || filters.categoria).slice(0, 100),
        color: normalizeText(filters.color || filters.cor).slice(0, 20),
        availableOnly: filters.availableOnly === true || filters.availableOnly === 'true',
        includeArchived: filters.includeArchived === true || filters.includeArchived === 'true'
    };
}

export async function listProducts(filters = {}) {
    const { search, category, color, status, availableOnly, includeArchived } = productQueryFilters(filters);
    const limit = Math.min(Math.max(Number.parseInt(filters.limit, 10) || 20, 1), 100);
    const page = Math.max(Number.parseInt(filters.page, 10) || 1, 1);
    const offset = (page - 1) * limit;

    const [countRow] = await sql`
        SELECT count(DISTINCT p.id_produto)::int AS total
        FROM produto p
        INNER JOIN status_produto sp ON sp.id_statusproduto = p.id_statusproduto
        WHERE
            (${includeArchived} OR lower(sp.status_produto) <> lower(${STATUS.ARCHIVED}))
            AND (${status} = '' OR sp.status_produto = ${status})
            AND (NOT ${availableOnly} OR (lower(sp.status_produto) = lower(${STATUS.AVAILABLE}) AND p.estoque_total > 0))
            AND (
                ${search} = ''
                OR p.nome ILIKE ${`%${search}%`}
                OR p.cor ILIKE ${`%${search}%`}
                OR EXISTS (
                    SELECT 1
                    FROM categorizar search_cz
                    INNER JOIN categoria search_c ON search_c.id_categoria = search_cz.id_categoria
                    WHERE search_cz.id_produto = p.id_produto
                      AND search_c.nome_categoria ILIKE ${`%${search}%`}
                )
            )
            AND (
                ${category} = ''
                OR EXISTS (
                    SELECT 1
                    FROM categorizar category_cz
                    INNER JOIN categoria category_c ON category_c.id_categoria = category_cz.id_categoria
                    WHERE category_cz.id_produto = p.id_produto
                      AND category_c.nome_categoria ILIKE ${`%${category}%`}
                )
            )
            AND (${color} = '' OR p.cor ILIKE ${`%${color}%`})
    `;

    const total = countRow?.total || 0;
    const totalPages = Math.ceil(total / limit) || 1;
    const hasMore = page < totalPages;

    const produtos = await sql`
        SELECT
            p.id_produto,
            p.nome,
            p.descricao_produto,
            p.estoque_total,
            p.cor,
            p.foto_produto IS NOT NULL AS tem_foto,
            sp.status_produto,
            COALESCE(categories.categorias, '[]'::json) AS categorias
        FROM produto p
        INNER JOIN status_produto sp ON sp.id_statusproduto = p.id_statusproduto
        LEFT JOIN LATERAL (
            SELECT json_agg(category_row.nome_categoria ORDER BY category_row.nome_categoria) AS categorias
            FROM (
                SELECT DISTINCT c.nome_categoria
                FROM categorizar cz
                INNER JOIN categoria c ON c.id_categoria = cz.id_categoria
                WHERE cz.id_produto = p.id_produto
            ) AS category_row
        ) AS categories ON true
        WHERE
            (${includeArchived} OR lower(sp.status_produto) <> lower(${STATUS.ARCHIVED}))
            AND (${status} = '' OR sp.status_produto = ${status})
            AND (NOT ${availableOnly} OR (lower(sp.status_produto) = lower(${STATUS.AVAILABLE}) AND p.estoque_total > 0))
            AND (
                ${search} = ''
                OR p.nome ILIKE ${`%${search}%`}
                OR p.cor ILIKE ${`%${search}%`}
                OR EXISTS (
                    SELECT 1
                    FROM categorizar search_cz
                    INNER JOIN categoria search_c ON search_c.id_categoria = search_cz.id_categoria
                    WHERE search_cz.id_produto = p.id_produto
                      AND search_c.nome_categoria ILIKE ${`%${search}%`}
                )
            )
            AND (
                ${category} = ''
                OR EXISTS (
                    SELECT 1
                    FROM categorizar category_cz
                    INNER JOIN categoria category_c ON category_c.id_categoria = category_cz.id_categoria
                    WHERE category_cz.id_produto = p.id_produto
                      AND category_c.nome_categoria ILIKE ${`%${category}%`}
                )
            )
            AND (${color} = '' OR p.cor ILIKE ${`%${color}%`})
        ORDER BY lower(p.nome), p.id_produto
        LIMIT ${limit} OFFSET ${offset}
    `;

    return {
        produtos: produtos.map(product => withPhotoUrl(product, true)),
        total,
        page,
        limit,
        totalPages,
        hasMore
    };
}

export async function getProductById(id) {
    const productId = normalizeId(id);
    const products = await sql`
        SELECT
            p.id_produto,
            p.nome,
            p.descricao_produto,
            p.estoque_total,
            p.cor,
            p.foto_produto IS NOT NULL AS tem_foto,
            sp.status_produto,
            COALESCE(categories.categorias, '[]'::json) AS categorias
        FROM produto p
        INNER JOIN status_produto sp ON sp.id_statusproduto = p.id_statusproduto
        LEFT JOIN LATERAL (
            SELECT json_agg(category_row.nome_categoria ORDER BY category_row.nome_categoria) AS categorias
            FROM (
                SELECT DISTINCT c.nome_categoria
                FROM categorizar cz
                INNER JOIN categoria c ON c.id_categoria = cz.id_categoria
                WHERE cz.id_produto = p.id_produto
            ) AS category_row
        ) AS categories ON true
        WHERE p.id_produto = ${productId}
        LIMIT 1
    `;

    return products[0] ? withPhotoUrl(products[0]) : null;
}

export async function getProductPhoto(id, { miniature = false, manager = false, userId = null } = {}) {
    const productId = normalizeId(id);
    const columnName = miniature ? 'foto_miniatura' : 'foto_webp';
    const column = sql(columnName);
    const [image] = await sql`
        SELECT ${column} AS bytes, CASE WHEN ${column} IS NULL THEN p.foto_produto END AS original
        FROM produto p JOIN status_produto sp USING (id_statusproduto)
        WHERE p.id_produto = ${productId}
          AND (
              ${manager} OR (sp.status_produto = ${STATUS.AVAILABLE} AND p.estoque_total > 0)
              OR EXISTS (SELECT 1 FROM lista_de_desejos c WHERE c.id_produto = p.id_produto AND c.id_usuario = ${userId})
              OR EXISTS (SELECT 1 FROM contem_lista i JOIN pedido USING (id_pedido)
                  WHERE i.id_produto = p.id_produto AND pedido.id_usuario = ${userId})
          )
    `;
    if (image?.bytes) return { bytes: image.bytes };
    if (!image?.original) return null;
    const href = legacyPhotoHref(image.original);
    if (href) return { href };

    // Preserva a foto histórica e divide a conversão pendente entre requisições do mesmo processo.
    const key = `${productId}:${columnName}`;
    const current = pendingLegacyPhotos.get(key);
    if (current?.original === image.original) return current.result;
    const result = (async () => {
        let bytes;
        try {
            bytes = await webpVariant(decodeProductImage(image.original, { legacy: true }), miniature ? 320 : 800);
        } catch {
            return null;
        }
        await sql`UPDATE produto SET ${column} = ${bytes}
            WHERE id_produto = ${productId} AND ${column} IS NULL AND foto_produto = ${image.original}`;
        return { bytes };
    })();
    pendingLegacyPhotos.set(key, { original: image.original, result });
    try {
        return await result;
    } finally {
        if (pendingLegacyPhotos.get(key)?.result === result) pendingLegacyPhotos.delete(key);
    }
}

export async function createProduct(data) {
    const product = normalizeProductData(data);
    const photos = await prepareProductPhotos(product.upload);

    return sql.begin(async (db) => {
        await ensureStatuses(db);

        const status = product.estoque_total > 0 ? STATUS.AVAILABLE : STATUS.UNAVAILABLE;
        const statusId = await getStatusId(db, status);
        const [createdProduct] = await db`
            INSERT INTO produto (nome, descricao_produto, estoque_total, cor, foto_produto, foto_webp, foto_miniatura, id_statusproduto)
            VALUES (
                ${product.nome},
                ${product.descricao_produto},
                ${product.estoque_total},
                ${product.cor},
                ${product.foto_produto},
                ${photos.foto_webp},
                ${photos.foto_miniatura},
                ${statusId}
            )
            RETURNING id_produto, nome, descricao_produto, estoque_total, cor, foto_produto IS NOT NULL AS tem_foto
        `;

        await replaceCategories(db, createdProduct.id_produto, product.categorias);
        await recordInventoryUsage(db, [createdProduct.id_produto], 'cadastro');
        return withPhotoUrl(createdProduct);
    }).catch(handleProductWriteError);
}

export async function updateProduct(id, data) {
    const productId = normalizeId(id);
    const updates = normalizeProductData(data, { partial: true });
    const photos = await prepareProductPhotos(updates.upload);
    const archived = data.archived === true;

    return sql.begin(async (db) => {
        await ensureStatuses(db);

        const [existing] = await db`
            SELECT p.id_produto, p.nome, p.descricao_produto, p.estoque_total, p.cor, sp.status_produto
            FROM produto p
            INNER JOIN status_produto sp ON sp.id_statusproduto = p.id_statusproduto
            WHERE p.id_produto = ${productId}
            FOR UPDATE OF p
        `;

        if (!existing) {
            throw new ProductNotFoundError('Item não encontrado.');
        }
        if (updates.estoque_total !== undefined && updates.estoque_anterior !== existing.estoque_total) {
            throw new ProductConflictError('O saldo de estoque mudou. Reabra o item e confira o saldo antes de ajustar.');
        }

        const next = {
            nome: data.nome === undefined ? existing.nome : updates.nome,
            descricao_produto: data.descricao_produto === undefined ? existing.descricao_produto : updates.descricao_produto,
            estoque_total: data.estoque_total === undefined ? existing.estoque_total : updates.estoque_total,
            cor: data.cor === undefined ? existing.cor : updates.cor
        };

        const status = (data.archived === undefined ? existing.status_produto === STATUS.ARCHIVED : archived)
            ? STATUS.ARCHIVED
            : (next.estoque_total > 0 ? STATUS.AVAILABLE : STATUS.UNAVAILABLE);
        const statusId = await getStatusId(db, status);

        const [updatedProduct] = await db`
            UPDATE produto
            SET
                nome = ${next.nome},
                descricao_produto = ${next.descricao_produto},
                estoque_total = ${next.estoque_total},
                cor = ${next.cor},
                foto_produto = COALESCE(${photos ? updates.foto_produto : null}, foto_produto),
                foto_webp = COALESCE(${photos?.foto_webp ?? null}, foto_webp),
                foto_miniatura = COALESCE(${photos?.foto_miniatura ?? null}, foto_miniatura),
                id_statusproduto = ${statusId}
            WHERE id_produto = ${productId}
            RETURNING id_produto, nome, descricao_produto, estoque_total, cor, foto_produto IS NOT NULL AS tem_foto
        `;

        if (data.categorias !== undefined) {
            await replaceCategories(db, productId, updates.categorias);
        }

        await recordInventoryUsage(db, [productId], 'edicao');
        return withPhotoUrl(updatedProduct);
    }).catch(handleProductWriteError);
}

export async function deleteProduct(id) {
    return updateProduct(id, { archived: true });
}

export async function getAllCategories() {
    return sql`
        SELECT id_categoria, nome_categoria
        FROM categoria
        ORDER BY lower(nome_categoria)
    `;
}
