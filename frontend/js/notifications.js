import { apiRequest, getSession, getNotificacoes, lerNotificacao, lerTodasNotificacoes } from './api.js';

let page = 1;
let busy = false;
let pendingReload = null;
const el = id => document.getElementById(id);
const create = (tag, text) => { const node = document.createElement(tag); node.textContent = text; return node; };

async function loadNotifications(focus = document.activeElement, targetPage = null) {
    if (busy) {
        pendingReload = {
            focus,
            targetPage: targetPage ?? pendingReload?.targetPage ?? null,
            cardId: focus?.closest?.('[data-notification-id]')?.dataset.notificationId || null
        };
        return;
    }
    busy = true;
    const list = el('notificationsList');
    const focusedCard = focus && list.contains(focus) ? focus.closest('[data-notification-id]') : null;
    const focusedIndex = [...list.children].indexOf(focusedCard);
    const prevDisabled = {
        readAll: el('readAll').disabled,
        previousPage: el('previousPage').disabled,
        nextPage: el('nextPage').disabled
    };
    el('notificationsList').setAttribute('aria-busy', 'true');
    el('readAll').disabled = true;
    el('unreadOnly').disabled = true;
    el('previousPage').disabled = true;
    el('nextPage').disabled = true;
    try {
        let nextPage = targetPage ?? page;
        let data = await getNotificacoes({ page: nextPage, unreadOnly: el('unreadOnly').checked });
        if (nextPage > 1 && !data.notificacoes.length) {
            nextPage = Math.max(1, data.totalPages);
            data = await getNotificacoes({ page: nextPage, unreadOnly: el('unreadOnly').checked });
        }
        page = nextPage;
        el('notificationsList').replaceChildren();
        for (const notification of data.notificacoes) {
            const card = document.createElement('article');
            card.className = `notification-card${notification.lida_em ? '' : ' unread'}`;
            card.dataset.notificationId = notification.id_notificacao;
            card.append(create('strong', notification.lida_em ? 'Lida' : 'Não lida'));
            const time = create('time', new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(notification.criada_em)));
            time.dateTime = notification.criada_em;
            card.append(create('p', notification.mensagem), time);
            const actions = document.createElement('div');
            actions.className = 'notification-controls';
            const link = create('a', 'Ver detalhes');
            const href = notification.href;
            const valid = typeof href === 'string' && /^\/(?:pedidos(?:\.html)?(?:\?id_pedido=[1-9]\d*)?|perfil|usuarios\.html(?:\?id_usuario=[1-9]\d*)?)$/.test(href)
                && (!href.includes('=') || Number.isSafeInteger(Number(href.split('=')[1])));
            link.href = valid ? href : '/pedidos';
            actions.append(link);
            if (!notification.lida_em) {
                const read = create('button', 'Marcar como lida');
                read.type = 'button';
                read.addEventListener('click', async () => {
                    const focus = document.activeElement;
                    read.disabled = true;
                    try { await lerNotificacao(notification.id_notificacao); await loadNotifications(focus); }
                    catch (error) { el('notificationStatus').textContent = error.message; read.disabled = false; }
                });
                actions.append(read);
            }
            card.append(actions);
            el('notificationsList').append(card);
        }
        el('notificationStatus').textContent = data.total ? `${data.nao_lidas} notificação(ões) não lida(s).` : 'Nenhuma notificação neste filtro.';
        el('notificationPage').textContent = `Página ${page} de ${Math.max(1, data.totalPages)}`;
        el('previousPage').disabled = page <= 1;
        el('nextPage').disabled = page >= data.totalPages;
        el('readAll').disabled = data.nao_lidas === 0;
        window.dispatchEvent(new Event('chip-notifications-updated'));
    } catch (error) {
        el('notificationStatus').textContent = error.message || 'Não foi possível consultar as notificações.';
        el('readAll').disabled = prevDisabled.readAll;
        el('previousPage').disabled = prevDisabled.previousPage;
        el('nextPage').disabled = prevDisabled.nextPage;
    } finally {
        busy = false;
        el('notificationsList').setAttribute('aria-busy', 'false');
        el('unreadOnly').disabled = false;
        if (pendingReload) {
            const next = pendingReload;
            pendingReload = null;
            const nextCard = next.cardId
                ? [...list.children].find(node => node.dataset.notificationId === next.cardId)
                : null;
            const nextFocus = next.focus?.isConnected
                ? next.focus
                : nextCard?.querySelector('button:not(:disabled), a') || document.activeElement;
            void loadNotifications(nextFocus, next.targetPage);
        } else if ([focus, document.body].includes(document.activeElement)) {
            if (focusedCard) {
                const card = [...list.children].find(node => node.dataset.notificationId === focusedCard.dataset.notificationId)
                    || list.children[Math.min(focusedIndex, list.children.length - 1)];
                const target = card?.querySelector(focus?.tagName === 'BUTTON' ? 'button:not(:disabled)' : 'a')
                    || card?.querySelector('a');
                if (target) target.focus();
                else {
                    el('notificationStatus').tabIndex = -1;
                    el('notificationStatus').focus();
                }
            } else if (['readAll', 'unreadOnly', 'previousPage', 'nextPage'].includes(focus?.id)) {
                if (!focus.disabled) focus.focus();
                else {
                    el('notificationStatus').tabIndex = -1;
                    el('notificationStatus').focus();
                }
            }
        }
    }
}

document.addEventListener('DOMContentLoaded', async () => {
    el('unreadOnly').addEventListener('change', () => loadNotifications(document.activeElement, 1));
    el('previousPage').addEventListener('click', () => { if (page > 1) loadNotifications(document.activeElement, page - 1); });
    el('nextPage').addEventListener('click', () => loadNotifications(document.activeElement, page + 1));
    el('readAll').addEventListener('click', async () => {
        const focus = document.activeElement;
        el('readAll').disabled = true;
        try { await lerTodasNotificacoes(); await loadNotifications(focus); } catch (error) { el('notificationStatus').textContent = error.message; el('readAll').disabled = false; }
    });
    await loadNotifications();
    const { profile } = await getSession().catch(() => ({ profile: null }));
    if (profile?.nivel_acesso === 2) {
        const delivery = await apiRequest('/api/notificacoes/envios').catch(() => null);
        if (delivery) {
            el('emailStatus').hidden = false;
            el('emailDelivery').append(create('p', delivery.habilitado
                ? 'Envio habilitado. As tentativas são processadas em segundo plano.'
                : 'Envio desativado nesta instalação. As notificações continuam disponíveis aqui; configure o remetente e o serviço para habilitar novos e-mails.'));
            const labels = { pendente: 'Aguardando envio', enviando: 'Em processamento', enviado: 'Enviados', falha: 'Falhas', desativado: 'Sem envio por e-mail' };
            for (const row of delivery.fila) el('emailDelivery').append(create('p', `${labels[row.estado]}: ${row.total}`));
        }
    }
});
