import { apiRequest, getSession, getNotificacoes, lerNotificacao, lerTodasNotificacoes } from './api.js';

let page = 1;
let unreadOnly = false;
let unreadCount = 0;
let markingAll = false;
let busy = false;
let pendingReload = null;

const el = id => document.getElementById(id);
const create = (tag, text) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
};

const SVG_NS = 'http://www.w3.org/2000/svg';
const TIME_ZONE = 'America/Sao_Paulo';

const spDayPartsFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
});
const spTimeFormatter = new Intl.DateTimeFormat('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: TIME_ZONE
});
const spWeekdayFormatter = new Intl.DateTimeFormat('pt-BR', {
    weekday: 'short',
    timeZone: TIME_ZONE
});
const spFullFormatter = new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: TIME_ZONE
});

function createSvgIcon(paths, { size = 16, viewBox = '0 0 20 20', className = '' } = {}) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', viewBox);
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    if (className) svg.setAttribute('class', className);
    for (const def of paths) {
        const shape = document.createElementNS(SVG_NS, def.tag || 'path');
        for (const [attr, value] of Object.entries(def)) {
            if (attr !== 'tag') shape.setAttribute(attr, String(value));
        }
        svg.append(shape);
    }
    return svg;
}

const CATEGORY_SPECS = {
    approved: {
        label: 'Aprovado',
        className: 'cat-approved',
        icon: [
            { tag: 'circle', cx: 10, cy: 10, r: 7.5 },
            { d: 'M6.8 10.2l2.1 2.2 4.4-4.6' }
        ]
    },
    ready: {
        label: 'Pronto para retirada',
        className: 'cat-ready',
        icon: [
            { d: 'M3.5 7.2L10 3.5l6.5 3.7v5.6L10 16.5l-6.5-3.7V7.2z' },
            { d: 'M3.5 7.2L10 11l6.5-3.8' },
            { d: 'M10 11v5.5' }
        ]
    },
    renewal: {
        label: 'Renovação',
        className: 'cat-renewal',
        icon: [
            { d: 'M16.2 9.5a6.2 6.2 0 0 1-10.7 4.3' },
            { d: 'M3.8 10.5a6.2 6.2 0 0 1 10.7-4.3' },
            { d: 'M14.5 3.6v2.8h-2.8' },
            { d: 'M5.5 16.4v-2.8h2.8' }
        ]
    },
    deadline: {
        label: 'Prazo',
        className: 'cat-deadline',
        icon: [
            { tag: 'circle', cx: 10, cy: 10, r: 7.5 },
            { d: 'M10 6v4.2l2.8 1.8' }
        ]
    },
    return: {
        label: 'Devolução',
        className: 'cat-return',
        icon: [
            { d: 'M7 6.5L3.5 10 7 13.5' },
            { d: 'M4 10h8.2a4.3 4.3 0 1 1 0 8.6H9.5' }
        ]
    },
    attention: {
        label: 'Atenção',
        className: 'cat-attention',
        icon: [
            { d: 'M10 3.2L17.2 16H2.8L10 3.2z' },
            { d: 'M10 8v3.6' },
            { d: 'M10 14h.01' }
        ]
    },
    account: {
        label: 'Conta e acesso',
        className: 'cat-account',
        icon: [
            { tag: 'circle', cx: 10, cy: 6.8, r: 3.1 },
            { d: 'M4.2 16.5a5.8 5.8 0 0 1 11.6 0' }
        ]
    },
    general: {
        label: 'Atualização',
        className: 'cat-general',
        icon: [
            { d: 'M10 3a4.5 4.5 0 0 1 4.5 4.5v2.8l1.5 2.2H4l1.5-2.2V7.5A4.5 4.5 0 0 1 10 3z' },
            { d: 'M8.3 15.2a2 2 0 0 0 3.4 0' }
        ]
    }
};

function inferCategory(notification) {
    const text = String(notification?.mensagem || '').toLowerCase();
    const href = String(notification?.href || '');
    if (href.startsWith('/perfil') || href.startsWith('/usuarios.html') || /atualizou sua conta|nível:/i.test(text)) {
        return CATEGORY_SPECS.account;
    }
    if (/negad[oa]|expirou|bloquead[oa]|atraso|penalidade|recusad[oa]/i.test(text)) {
        return CATEGORY_SPECS.attention;
    }
    if (/renovaç[ãa]o|renovar/i.test(text)) {
        return CATEGORY_SPECS.renewal;
    }
    if (/pronto para retirada/i.test(text)) {
        return CATEGORY_SPECS.ready;
    }
    if (/prazo de (?:devolu[çc][ãa]o|retirada)|termina em/i.test(text)) {
        return CATEGORY_SPECS.deadline;
    }
    if (/devolu[çc][ãa]o|devolvido/i.test(text)) {
        return CATEGORY_SPECS.return;
    }
    if (/aprovad[oa]/i.test(text)) {
        return CATEGORY_SPECS.approved;
    }
    return CATEGORY_SPECS.general;
}

function getSpDayNumber(date) {
    const parts = Object.fromEntries(spDayPartsFormatter.formatToParts(date).map(part => [part.type, part.value]));
    return Math.floor(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) / 86400000);
}

function getTemporalGroupKey(date, todayDay, weekStart) {
    if (Number.isNaN(date.getTime())) return 'anteriores';
    const dateDay = getSpDayNumber(date);
    if (dateDay >= todayDay) return 'hoje';
    if (dateDay >= weekStart) return 'semana';
    return 'anteriores';
}

function formatFriendlyTime(date, now, todayDay) {
    if (Number.isNaN(date.getTime())) return { label: '', title: '' };
    const full = spFullFormatter.format(date);
    const diffMs = now.getTime() - date.getTime();
    const diffDays = todayDay - getSpDayNumber(date);

    if (diffDays === 0) {
        if (diffMs >= 0 && diffMs < 60000) return { label: 'Agora mesmo', title: full };
        if (diffMs >= 60000 && diffMs < 3600000) {
            return { label: `Há ${Math.floor(diffMs / 60000)} min`, title: full };
        }
        return { label: `Hoje às ${spTimeFormatter.format(date)}`, title: full };
    }
    if (diffDays === 1) {
        return { label: `Ontem às ${spTimeFormatter.format(date)}`, title: full };
    }
    if (diffDays >= 2 && diffDays <= 6) {
        const rawWeekday = spWeekdayFormatter.format(date).replace(/\.$/, '');
        const weekday = rawWeekday.charAt(0).toUpperCase() + rawWeekday.slice(1);
        return { label: `${weekday} às ${spTimeFormatter.format(date)}`, title: full };
    }
    return { label: full, title: full };
}

function syncFilterButtons() {
    el('filterAll').setAttribute('aria-pressed', String(!unreadOnly));
    el('unreadOnly').setAttribute('aria-pressed', String(unreadOnly));
}

function showStatus(text, isError = false) {
    const status = el('notificationStatus');
    status.dataset.error = String(isError);
    status.textContent = text;
}

function createEmptyState() {
    const wrapper = document.createElement('div');
    wrapper.className = 'notification-empty-state';

    const illustration = createSvgIcon([
        { d: 'M12 3a6 6 0 0 1 6 6v3.6l1.8 2.8H4.2L6 12.6V9a6 6 0 0 1 6-6z' },
        { d: 'M9.8 18.2a2.4 2.4 0 0 0 4.4 0' },
        { d: 'M9.2 10.6l1.9 1.9 3.8-4' }
    ], { size: 64, viewBox: '0 0 24 24', className: 'empty-state-illustration' });

    const title = create('p', unreadOnly ? 'Tudo em dia por aqui' : 'Nenhuma notificação por enquanto');
    title.className = 'empty-state-title';

    const desc = create('p', unreadOnly
        ? 'Você não tem notificações não lidas neste momento.'
        : 'Quando houver atualizações nos seus pedidos, prazos ou conta, elas aparecerão aqui.');
    desc.className = 'empty-state-desc';

    wrapper.append(illustration, title, desc);

    if (unreadOnly) {
        const showAll = create('button', 'Ver todas');
        showAll.type = 'button';
        showAll.className = 'btn-empty-action';
        showAll.addEventListener('click', () => {
            void loadNotifications(el('filterAll'), 1, false);
        });
        wrapper.append(showAll);
    }

    return wrapper;
}

function createNotificationCard(notification, now, todayDay) {
    const card = document.createElement('article');
    const isUnread = !notification.lida_em;
    card.className = `notification-card${isUnread ? ' unread' : ''}`;
    card.dataset.notificationId = notification.id_notificacao;

    const header = document.createElement('div');
    header.className = 'notification-card-header';

    const category = inferCategory(notification);
    const categoryPill = document.createElement('span');
    categoryPill.className = `notification-category ${category.className}`;
    categoryPill.append(createSvgIcon(category.icon, { size: 15 }), create('span', category.label));

    const meta = document.createElement('div');
    meta.className = 'notification-meta';

    const state = create('strong', isUnread ? 'Não lida' : 'Lida');
    state.className = `notification-state ${isUnread ? 'is-unread' : 'is-read'}`;

    const createdDate = new Date(notification.criada_em);
    const { label, title } = formatFriendlyTime(createdDate, now, todayDay);
    const time = create('time', label);
    time.dateTime = notification.criada_em;
    if (title) time.title = title;

    meta.append(state, time);
    header.append(categoryPill, meta);

    const message = create('p', notification.mensagem);
    message.className = 'notification-message';

    const actions = document.createElement('div');
    actions.className = 'notification-controls';

    const link = create('a', 'Ver detalhes');
    const href = notification.href;
    const valid = typeof href === 'string' && /^\/(?:pedidos(?:\.html)?(?:\?id_pedido=[1-9]\d*)?|perfil|usuarios\.html(?:\?id_usuario=[1-9]\d*)?)$/.test(href)
        && (!href.includes('=') || Number.isSafeInteger(Number(href.split('=')[1])));
    link.href = valid ? href : '/pedidos';
    actions.append(link);

    if (isUnread) {
        const read = create('button', 'Marcar como lida');
        read.type = 'button';
        read.className = 'notification-mark-read';
        read.addEventListener('click', async () => {
            const active = document.activeElement;
            read.disabled = true;
            try {
                await lerNotificacao(notification.id_notificacao);
                await loadNotifications(active);
            } catch (error) {
                showStatus(error.message, true);
                if (document.activeElement === document.body && active === read) {
                    read.disabled = false;
                    read.focus();
                }
            } finally {
                if (read.isConnected) read.disabled = false;
            }
        });
        actions.append(read);
    }

    card.append(header, message, actions);
    return card;
}

const GROUP_ORDER = [
    { key: 'hoje', label: 'Hoje' },
    { key: 'semana', label: 'Esta semana' },
    { key: 'anteriores', label: 'Anteriores' }
];

const TOOLBAR_CONTROL_IDS = ['filterAll', 'unreadOnly', 'readAll', 'previousPage', 'nextPage'];

async function loadNotifications(focus = document.activeElement, targetPage = null, targetFilter = null) {
    if (busy) {
        const pendingCard = focus?.closest?.('[data-notification-id]') || null;
        const pendingCards = pendingCard ? [...el('notificationsList').querySelectorAll('[data-notification-id]')] : [];
        pendingReload = {
            focus,
            targetPage: targetPage ?? pendingReload?.targetPage ?? null,
            targetFilter: targetFilter ?? pendingReload?.targetFilter ?? null,
            cardId: pendingCard?.dataset.notificationId || null,
            cardIndex: pendingCard ? pendingCards.indexOf(pendingCard) : -1
        };
        return;
    }
    busy = true;
    const list = el('notificationsList');
    const getCards = () => [...list.querySelectorAll('[data-notification-id]')];
    if (TOOLBAR_CONTROL_IDS.includes(document.activeElement?.id)) {
        focus = document.activeElement;
    }
    let focusedCard = focus && list.contains(focus) ? focus.closest('[data-notification-id]') : null;
    let focusedIndex = focusedCard ? getCards().indexOf(focusedCard) : -1;
    const prevDisabled = {
        previousPage: el('previousPage').disabled,
        nextPage: el('nextPage').disabled
    };
    list.setAttribute('aria-busy', 'true');
    el('readAll').disabled = true;
    el('filterAll').disabled = true;
    el('unreadOnly').disabled = true;
    el('previousPage').disabled = true;
    el('nextPage').disabled = true;
    try {
        const onlyUnread = targetFilter ?? unreadOnly;
        let nextPage = targetPage ?? page;
        let data = await getNotificacoes({ page: nextPage, unreadOnly: onlyUnread });
        if (nextPage > 1 && !data.notificacoes.length) {
            nextPage = Math.max(1, data.totalPages);
            data = await getNotificacoes({ page: nextPage, unreadOnly: onlyUnread });
        }
        const movedFocus = document.activeElement.closest('[data-notification-id]');
        if (movedFocus && list.contains(movedFocus)) {
            focus = document.activeElement;
            focusedCard = movedFocus;
            focusedIndex = getCards().indexOf(focusedCard);
        }
        unreadOnly = onlyUnread;
        syncFilterButtons();
        page = nextPage;
        list.replaceChildren();

        if (!data.notificacoes.length) {
            list.append(createEmptyState());
        } else {
            const now = new Date();
            const todayDay = getSpDayNumber(now);
            const weekday = new Date(todayDay * 86_400_000).getUTCDay();
            const weekStart = todayDay - (weekday + 6) % 7;
            const grouped = { hoje: [], semana: [], anteriores: [] };
            for (const notification of data.notificacoes) {
                const key = getTemporalGroupKey(new Date(notification.criada_em), todayDay, weekStart);
                grouped[key].push(notification);
            }
            for (const { key, label } of GROUP_ORDER) {
                if (!grouped[key].length) continue;
                const groupSection = document.createElement('section');
                groupSection.className = 'notification-group';
                const headingId = `notification-group-${key}`;
                groupSection.setAttribute('aria-labelledby', headingId);

                const heading = create('h2', label);
                heading.id = headingId;
                heading.className = 'notification-group-heading';
                groupSection.append(heading);

                for (const notification of grouped[key]) {
                    groupSection.append(createNotificationCard(notification, now, todayDay));
                }
                list.append(groupSection);
            }
        }

        unreadCount = Number(data.nao_lidas || 0);
        el('unreadCountBadge').textContent = String(unreadCount);
        if (!data.total) {
            showStatus('Nenhuma notificação neste filtro.');
        } else if (unreadCount === 0) {
            showStatus('Todas as notificações foram lidas.');
        } else {
            showStatus(unreadCount === 1
                ? '1 notificação não lida.'
                : `${unreadCount} notificações não lidas.`);
        }
        el('notificationPage').textContent = `Página ${page} de ${Math.max(1, data.totalPages)}`;
        el('previousPage').disabled = page <= 1;
        el('nextPage').disabled = page >= data.totalPages;
        window.dispatchEvent(new Event('chip-notifications-updated'));
    } catch (error) {
        showStatus(error.message || 'Não foi possível consultar as notificações.', true);
        if (focus?.isConnected && focus.classList.contains('notification-mark-read')) focus.disabled = false;
        el('previousPage').disabled = prevDisabled.previousPage;
        el('nextPage').disabled = prevDisabled.nextPage;
    } finally {
        busy = false;
        list.setAttribute('aria-busy', 'false');
        el('readAll').disabled = markingAll || unreadCount === 0;
        el('filterAll').disabled = false;
        el('unreadOnly').disabled = false;
        const cards = getCards();
        if (pendingReload) {
            const next = pendingReload;
            pendingReload = null;
            const nextCard = (next.cardId
                ? cards.find(node => node.dataset.notificationId === next.cardId)
                : null)
                || (next.cardIndex >= 0 && cards.length ? cards[Math.min(next.cardIndex, cards.length - 1)] : null);
            const fallbackStatus = () => {
                const status = el('notificationStatus');
                status.tabIndex = -1;
                return status;
            };
            const nextFocus = document.activeElement && document.activeElement !== document.body
                ? document.activeElement
                : next.focus?.isConnected ? next.focus
                : nextCard?.querySelector(next.focus?.tagName === 'BUTTON' ? 'button:not(:disabled)' : 'a')
                    || nextCard?.querySelector('a')
                    || (focus?.isConnected ? focus : fallbackStatus());
            void loadNotifications(nextFocus, next.targetPage, next.targetFilter);
        } else if ([focus, document.body].includes(document.activeElement)) {
            if (focusedCard) {
                const card = cards.find(node => node.dataset.notificationId === focusedCard.dataset.notificationId)
                    || cards[Math.min(focusedIndex, cards.length - 1)];
                const target = card?.querySelector(focus?.tagName === 'BUTTON' ? 'button:not(:disabled)' : 'a')
                    || card?.querySelector('a');
                if (target) target.focus();
                else {
                    el('notificationStatus').tabIndex = -1;
                    el('notificationStatus').focus();
                }
            } else if ([...TOOLBAR_CONTROL_IDS, 'notificationStatus'].includes(focus?.id)) {
                if (!focus.disabled) focus.focus();
                else {
                    el('notificationStatus').tabIndex = -1;
                    el('notificationStatus').focus();
                }
            }
        }
    }
}

function renderEmailDelivery(delivery) {
    el('emailStatus').hidden = false;
    const pill = el('emailStatusPill');
    pill.textContent = delivery.habilitado ? 'Ativo' : 'Desativado';
    pill.className = `email-pill ${delivery.habilitado ? 'is-active' : 'is-disabled'}`;

    const container = el('emailDelivery');
    container.replaceChildren();
    container.append(create('p', delivery.habilitado
        ? 'Envio habilitado. As tentativas são processadas em segundo plano.'
        : 'Envio desativado nesta instalação. As notificações continuam disponíveis aqui; configure o remetente e o serviço para habilitar novos e-mails.'));

    const labels = {
        pendente: 'Aguardando envio',
        enviando: 'Em processamento',
        enviado: 'Enviados',
        falha: 'Falhas',
        desativado: 'Sem envio por e-mail'
    };
    const rows = Array.isArray(delivery.fila) ? delivery.fila : [];
    if (rows.length) {
        const grid = document.createElement('dl');
        grid.className = 'email-kpi-grid';
        for (const row of rows) {
            const item = document.createElement('div');
            item.className = 'email-kpi';
            item.append(
                create('dt', labels[row.estado] || String(row.estado)),
                create('dd', String(row.total))
            );
            grid.append(item);
        }
        container.append(grid);
    }
}

document.addEventListener('DOMContentLoaded', async () => {
    syncFilterButtons();
    el('filterAll').addEventListener('click', () => {
        if (!unreadOnly) return;
        void loadNotifications(document.activeElement, 1, false);
    });
    el('unreadOnly').addEventListener('click', () => {
        if (unreadOnly) return;
        void loadNotifications(document.activeElement, 1, true);
    });
    el('previousPage').addEventListener('click', () => {
        if (page > 1) loadNotifications(document.activeElement, page - 1);
    });
    el('nextPage').addEventListener('click', () => {
        loadNotifications(document.activeElement, page + 1);
    });
    el('readAll').addEventListener('click', async () => {
        const button = el('readAll');
        const focus = document.activeElement;
        markingAll = true;
        button.disabled = true;
        try {
            await lerTodasNotificacoes();
            markingAll = false;
            await loadNotifications(focus);
        } catch (error) {
            markingAll = false;
            showStatus(error.message, true);
            if (!busy) {
                button.disabled = unreadCount === 0;
                if (!button.disabled && focus === button && document.activeElement === document.body) button.focus();
            }
        }
    });
    await loadNotifications();
    const { profile } = await getSession().catch(() => ({ profile: null }));
    if (profile?.nivel_acesso === 2) {
        const delivery = await apiRequest('/api/notificacoes/envios').catch(() => null);
        if (delivery) renderEmailDelivery(delivery);
    }
});
