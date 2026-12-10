import express from 'express';
import { verifySessionAuth, optionalSessionAuth } from '../middleware/authSession.js';
import {
    ProfileValidationError,
    getProfileByAuthUserId,
    getProfilePhotoByUserId,
    getProfileSummaryByAuthUserId,
    revokeUserSessions,
    updateProfileByAuthUserId,
    upsertGoogleUserProfile
} from '../services/userProfile.js';
import {
    ProductConflictError,
    ProductNotFoundError,
    ProductValidationError,
    createProduct,
    deleteProduct,
    getAllCategories,
    getProductById,
    getProductPhoto,
    listProducts,
    updateProduct
} from '../services/productService.js';
import { startGoogleLogin, completeGoogleLogin } from '../services/googleAuth.js';
import { clearSessionCookie, consumeBlockedLoginCookie, setBlockedLoginCookie, setSessionCookie, verifySessionToken } from '../services/sessionAuth.js';
import {
    assertAccountIsActive,
    AccountAccessError
} from '../services/accountValidation.js';
import {
    OrderConflictError,
    OrderNotFoundError,
    addCartItem,
    cancelUserOrder,
    checkoutCart,
    getCart,
    listManagedOrders,
    listUserOrders,
    removeCartItem,
    transitionOrder,
    transitionOrdersInBatch,
    updateCartItem
} from '../services/orderService.js';
import { OrderValidationError } from '../services/orderRules.js';
import { getLiveStatus } from '../services/liveSyncService.js';

const router = express.Router();

function hasCatalogManagementAccess(level) {
    return level === 1 || level === 2 || level === 'tecnico' || level === 'adm' || level === 'administrador';
}

async function getCatalogManagerProfile(req) {
    if (!hasCatalogManagementAccess(req.profile?.nivel_acesso)) {
        return null;
    }

    return req.profile;
}

function sendProductError(res, error) {
    if (error instanceof ProductValidationError) {
        return res.status(400).json({ success: false, message: error.message });
    }

    if (error instanceof ProductNotFoundError) {
        return res.status(404).json({ success: false, message: error.message });
    }

    if (error instanceof ProductConflictError) {
        return res.status(409).json({ success: false, message: error.message });
    }

    console.error('Erro no catálogo:', error);
    return res.status(500).json({ success: false, message: 'Não foi possível concluir a operação no catálogo.' });
}

function sendOrderError(res, error) {
    if (error instanceof AccountAccessError) return res.status(403).json({ success: false, message: error.message });
    if (error instanceof OrderValidationError) {
        return res.status(400).json({ success: false, message: error.message });
    }

    if (error instanceof OrderNotFoundError) {
        return res.status(404).json({ success: false, message: error.message });
    }

    if (error instanceof OrderConflictError) {
        return res.status(409).json({ success: false, message: error.message });
    }

    console.error('Erro no fluxo de pedidos:', error);
    return res.status(500).json({ success: false, message: 'Não foi possível concluir a operação do pedido.' });
}

router.get('/auth/google', (req, res) => {
    try {
        startGoogleLogin(res);
    } catch {
        res.status(503).send('Login Google não configurado. Consulte a administração.');
    }
});

router.get('/auth/google/callback', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const started = Date.now();
    let stage = 'oauth';
    let profile;
    try {
        const identity = await completeGoogleLogin(req, res);
        stage = 'perfil';
        profile = await upsertGoogleUserProfile(identity);
        assertAccountIsActive(profile);
        stage = 'sessao';
        setSessionCookie(res, {
            id: profile.auth_user_id,
            email: profile.email,
            user_metadata: { name: profile.nome },
            auth_provider: 'google',
            session_version: profile.session_version
        });
        return res.redirect('/');
    } catch (error) {
        console.error('Falha no login Google:', {
            etapa: error.googleStage || stage,
            tipo: error.name,
            codigo: error.cause?.code || error.code,
            duracao_ms: Date.now() - started
        });
        if (error instanceof AccountAccessError) {
            clearSessionCookie(res);
            if (profile) setBlockedLoginCookie(res, profile.auth_user_id);
            return res.redirect('/login?error=blocked');
        }
        const networkError = error.name === 'TimeoutError' || (error.googleStage && error.name === 'TypeError');
        return res.redirect(networkError ? '/login?error=network' : '/login?error=google');
    }
});

router.get('/auth/blocked-login', async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    try {
        const authUserId = consumeBlockedLoginCookie(req, res);
        const profile = authUserId ? await getProfileByAuthUserId(authUserId) : null;
        if (!profile) return res.json({ bloqueio: null });

        const manual = !profile.status_conta;
        const ate = profile.bloqueio_automatico_ativo ? profile.bloqueio_automatico_ate : null;
        const bloqueio = manual || ate ? { manual, motivo: manual ? profile.motivo_bloqueio : null, ate } : null;
        return res.json({ bloqueio });
    } catch (error) {
        next(error);
    }
});

// Endpoints antigos não podem contornar a restrição institucional do Google.
router.post(['/login', '/institutional-login', '/register', '/forgot-password', '/update-password'], (req, res) => {
    res.status(410).json({ success: false, message: 'Use Entrar com Google com sua conta institucional.' });
});

router.get('/status', (req, res) => {
    res.json({ message: 'API do CHIP-PPI está funcionando!' });
});

router.get('/live/status', optionalSessionAuth, async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    try {
        const status = await getLiveStatus(req.profile || null);
        res.json({ success: true, ...status });
    } catch (error) {
        next(error);
    }
});

router.get('/session', optionalSessionAuth, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!req.user) return res.json({ success: true, user: null, profile: null });
    try {
        const profile = await getProfileSummaryByAuthUserId(req.user.id, req.profile);

        if (!profile) {
            return res.status(404).json({ success: false, message: 'Perfil não encontrado.' });
        }

        res.json({
            success: true,
            user: req.user,
            profile
        });
    } catch (error) {
        console.error('Erro ao consultar sessão:', error);
        res.status(500).json({ success: false, message: 'Erro ao consultar sessão' });
    }
});

router.get('/profile', verifySessionAuth, async (req, res) => {
    try {
        const profile = await getProfileSummaryByAuthUserId(req.user.id, req.profile);

        if (!profile) {
            return res.status(404).json({ success: false, message: 'Perfil não encontrado.' });
        }

        res.json({
            success: true,
            profile
        });
    } catch (error) {
        console.error('Erro ao consultar perfil:', error);
        res.status(500).json({ success: false, message: 'Erro ao consultar perfil.' });
    }
});

router.get('/profile/foto', verifySessionAuth, async (req, res) => {
    try {
        const bytes = await getProfilePhotoByUserId(req.profile.id_usuario);
        if (!bytes) return res.sendStatus(404);
        res.set('Cache-Control', 'private, no-cache');
        res.set('Content-Disposition', 'inline; filename="perfil.webp"');
        return res.type('image/webp').send(bytes);
    } catch (error) {
        console.error('Erro ao carregar foto de perfil:', error);
        return res.sendStatus(500);
    }
});

router.patch('/profile', verifySessionAuth, async (req, res) => {
    const { name, photo, removePhoto } = req.body ?? {};

    try {
        const profile = await updateProfileByAuthUserId(req.user.id, { name, photo, removePhoto });

        if (!profile) {
            return res.status(404).json({ success: false, message: 'Perfil não encontrado.' });
        }

        res.json({
            success: true,
            message: 'Perfil atualizado com sucesso.',
            profile
        });
    } catch (error) {
        console.error('Erro ao atualizar perfil:', error);

        const isValidationError = error instanceof ProfileValidationError
            || error.message?.includes('nome válido')
            || error.message?.includes('obrigatório');
        const status = isValidationError ? 400 : 500;

        res.status(status).json({
            success: false,
            message: isValidationError ? error.message : 'Erro ao atualizar perfil.'
        });
    }
});

router.post('/logout', async (req, res) => {
    try {
        const token = req.cookies?.authcookie || req.headers.authorization?.split(' ')[1];
        let user;
        if (token) {
            try {
                user = verifySessionToken(token);
            } catch (error) {
                if (!['TokenExpiredError', 'JsonWebTokenError', 'NotBeforeError'].includes(error.name)) throw error;
            }
        }
        // O logout revoga também contas bloqueadas, antes de um eventual desbloqueio.
        if (user) await revokeUserSessions(user.id, user.session_version);
        clearSessionCookie(res);
        res.json({ success: true, message: 'Desconectado com sucesso' });
    } catch (error) {
        console.error('Erro ao fazer logout:', error);
        res.status(500).json({ error: 'Erro interno do servidor' });
    }
});

router.get('/carrinho', verifySessionAuth, async (req, res) => {
    try {
        const itens = await getCart(req.profile.id_usuario);
        return res.json({ success: true, itens });
    } catch (error) {
        return sendOrderError(res, error);
    }
});

router.post('/carrinho/itens', verifySessionAuth, async (req, res) => {
    try {
        if (hasCatalogManagementAccess(req.profile?.nivel_acesso)) {
            return res.status(403).json({ success: false, message: 'Administradores e técnicos não utilizam carrinho de compras.' });
        }

        const item = await addCartItem(req.profile.id_usuario, req.body?.productId, req.body?.quantity ?? 1);
        return res.status(201).json({ success: true, message: 'Item adicionado ao carrinho.', item });
    } catch (error) {
        return sendOrderError(res, error);
    }
});

router.patch('/carrinho/itens/:productId', verifySessionAuth, async (req, res) => {
    try {
        const item = await updateCartItem(req.profile.id_usuario, req.params.productId, req.body?.quantity);
        return res.json({ success: true, message: 'Quantidade atualizada.', item });
    } catch (error) {
        return sendOrderError(res, error);
    }
});

router.delete('/carrinho/itens/:productId', verifySessionAuth, async (req, res) => {
    try {
        const item = await removeCartItem(req.profile.id_usuario, req.params.productId);
        return res.json({ success: true, message: 'Item removido do carrinho.', item });
    } catch (error) {
        return sendOrderError(res, error);
    }
});

router.get('/pedidos', verifySessionAuth, async (req, res) => {
    try {
        const pedidos = await listUserOrders(req.profile.id_usuario);
        return res.json({ success: true, pedidos });
    } catch (error) {
        return sendOrderError(res, error);
    }
});

router.post('/pedidos', verifySessionAuth, async (req, res) => {
    try {
        if (hasCatalogManagementAccess(req.profile?.nivel_acesso)) {
            return res.status(403).json({ success: false, message: 'Administradores e técnicos não realizam pedidos.' });
        }

        const body = req.body ?? {};
        const pedido = await checkoutCart(req.profile.id_usuario, {
            durationDays: body.durationDays,
            acceptedTerms: body.acceptedTerms,
            termsVersion: body.termsVersion,
            justification: body.justification ?? body.justificativa,
            reservationStart: body.reservationStart,
            reservationEnd: body.reservationEnd
        });
        return res.status(201).json({ success: true, message: 'Pedido enviado para aprovação.', pedido });
    } catch (error) {
        return sendOrderError(res, error);
    }
});

router.post('/pedidos/:id/cancelar', verifySessionAuth, async (req, res) => {
    try {
        const pedido = await cancelUserOrder(req.profile.id_usuario, req.params.id, { ip: req.ip });
        return res.json({ success: true, message: 'Pedido cancelado.', pedido });
    } catch (error) {
        return sendOrderError(res, error);
    }
});

router.get('/gestao/pedidos', verifySessionAuth, async (req, res) => {
    if (!hasCatalogManagementAccess(req.profile.nivel_acesso)) {
        return res.status(403).json({ success: false, message: 'Acesso negado.' });
    }

    try {
        const pedidos = await listManagedOrders(req.query.status);
        return res.json({ success: true, pedidos });
    } catch (error) {
        return sendOrderError(res, error);
    }
});

router.patch('/gestao/pedidos/lote', verifySessionAuth, async (req, res) => {
    if (!hasCatalogManagementAccess(req.profile.nivel_acesso)) {
        return res.status(403).json({ success: false, message: 'Acesso negado.' });
    }
    try {
        const outcome = await transitionOrdersInBatch(req.profile.id_usuario, req.body?.orderIds, req.body?.action, { ip: req.ip });
        return res.json({ success: true, ...outcome });
    } catch (error) {
        return sendOrderError(res, error);
    }
});

router.patch('/gestao/pedidos/:id', verifySessionAuth, async (req, res) => {
    if (!hasCatalogManagementAccess(req.profile.nivel_acesso)) {
        return res.status(403).json({ success: false, message: 'Acesso negado.' });
    }

    try {
        const body = req.body ?? {};
        const pedido = await transitionOrder(
            req.profile.id_usuario,
            req.params.id,
            body.action,
            { reason: body.reason, ip: req.ip, returnItems: body.returnItems, returnNotes: body.returnNotes }
        );
        return res.json({ success: true, message: 'Status do pedido atualizado.', pedido });
    } catch (error) {
        return sendOrderError(res, error);
    }
});


// Consulta pública; itens arquivados continuam restritos à gestão.
router.get('/produtos', optionalSessionAuth, async (req, res) => {
    try {
        const managerProfile = await getCatalogManagerProfile(req);
        const result = await listProducts({
            ...req.query,
            availableOnly: managerProfile ? req.query.availableOnly : true,
            includeArchived: managerProfile && req.query.includeArchived === 'true'
        });

        return res.json({
            success: true,
            produtos: result.produtos,
            total: result.total,
            page: result.page,
            limit: result.limit,
            totalPages: result.totalPages,
            hasMore: result.hasMore,
            isCatalogManager: Boolean(managerProfile)
        });
    } catch (error) {
        if (error instanceof ProductValidationError) return sendProductError(res, error);
        console.error('Erro na rota /produtos:', error);
        res.status(500).json({ success: false, message: 'Erro interno ao buscar produtos.' });
    }
});

router.post('/produtos', verifySessionAuth, async (req, res) => {
    try {
        const profile = await getCatalogManagerProfile(req);

        if (!profile) {
            return res.status(403).json({ success: false, message: 'Acesso negado. Apenas técnicos podem cadastrar itens.' });
        }

        const produto = await createProduct(req.body ?? null);

        return res.status(201).json({ success: true, message: 'Item cadastrado com sucesso!', produto });
    } catch (error) {
        return sendProductError(res, error);
    }
});

router.get('/produtos/:id', optionalSessionAuth, async (req, res) => {
    try {
        const produto = await getProductById(req.params.id);

        if (!produto) {
            return res.status(404).json({ success: false, message: 'Item não encontrado.' });
        }

        const managerProfile = await getCatalogManagerProfile(req);
        if (!managerProfile && (produto.status_produto !== 'Disponível' || produto.estoque_total < 1)) {
            return res.status(404).json({ success: false, message: 'Item não encontrado.' });
        }

        return res.json({ success: true, produto });
    } catch (error) {
        return sendProductError(res, error);
    }
});

router.get('/produtos/:id/foto', optionalSessionAuth, async (req, res) => {
    try {
        const miniature = req.query.size === 'thumb';
        const photo = await getProductPhoto(req.params.id, {
            miniature,
            manager: hasCatalogManagementAccess(req.profile?.nivel_acesso),
            userId: req.profile?.id_usuario ?? null
        });
        if (!photo) return res.sendStatus(404);
        if (photo.href) return res.redirect(photo.href);

        res.set('Cache-Control', 'private, no-cache');
        res.set('Content-Disposition', `inline; filename="item-${Number(req.params.id)}${miniature ? '-miniatura' : ''}.webp"`);
        return res.type('image/webp').send(photo.bytes);
    } catch (error) {
        return sendProductError(res, error);
    }
});

router.patch('/produtos/:id', verifySessionAuth, async (req, res) => {
    try {
        const profile = await getCatalogManagerProfile(req);

        if (!profile) {
            return res.status(403).json({ success: false, message: 'Acesso negado. Apenas técnicos e administradores podem alterar itens.' });
        }

        const produto = await updateProduct(req.params.id, req.body ?? null);
        return res.json({ success: true, message: 'Item atualizado com sucesso!', produto });
    } catch (error) {
        return sendProductError(res, error);
    }
});

router.delete('/produtos/:id', verifySessionAuth, async (req, res) => {
    try {
        const profile = await getCatalogManagerProfile(req);

        if (!profile) {
            return res.status(403).json({ success: false, message: 'Acesso negado. Apenas técnicos e administradores podem remover itens.' });
        }

        const produto = await deleteProduct(req.params.id);
        return res.json({ success: true, message: 'Item arquivado e oculto no catálogo.', produto });
    } catch (error) {
        return sendProductError(res, error);
    }
});

router.get('/categorias', optionalSessionAuth, async (req, res) => {
    try {
        const categorias = await getAllCategories();
        return res.json({ success: true, categorias });
    } catch (error) {
        console.error('Erro ao listar categorias:', error);
        return res.status(500).json({ success: false, message: 'Não foi possível listar as categorias.' });
    }
});


// ÚLTIMA LINHA ABAIXO!!!
export default router;
