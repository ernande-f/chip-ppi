import { getCarrinho, getInitials, getSession, isUserTechnical, getNotificacoes } from './api.js';
import { createContrastButton } from './accessibility.js';
import { startLiveSync } from './live-sync.js';

const globalStyle = document.createElement('link');
globalStyle.rel = 'stylesheet';
globalStyle.href = '/css/global-ui.css';
document.head.append(globalStyle);

function navLink(href, label, aliases = []) {
    const link = document.createElement('a');
    link.href = href;
    link.className = 'nav-link-item';
    link.textContent = label;
    if ([href, ...aliases].includes(location.pathname)) link.setAttribute('aria-current', 'page');
    return link;
}

function createCartOrdersLink() {
    const link = navLink('/pedidos', '', ['/pages/seus-pedidos.html', '/pages/pedidos.html']);
    link.id = 'cartOrdersLink';
    link.classList.add('chip-cart-link');

    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('fill', 'none');
    icon.setAttribute('stroke', 'currentColor');
    icon.setAttribute('stroke-width', '2');
    icon.setAttribute('stroke-linecap', 'round');
    icon.setAttribute('stroke-linejoin', 'round');
    icon.setAttribute('aria-hidden', 'true');
    icon.classList.add('chip-cart-icon');
    for (const [tag, attrs] of [
        ['circle', { cx: '9', cy: '20', r: '1.5', fill: 'currentColor', stroke: 'none' }],
        ['circle', { cx: '18', cy: '20', r: '1.5', fill: 'currentColor', stroke: 'none' }],
        ['path', { d: 'M2.5 4h2.8l2.2 10.6a1.5 1.5 0 0 0 1.5 1.2h8.8a1.5 1.5 0 0 0 1.46-1.16L21 7.5H6.2' }]
    ]) {
        const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
        for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
        icon.append(node);
    }

    const label = document.createElement('span');
    label.className = 'chip-cart-label';
    label.textContent = 'Carrinho e Pedidos';

    const badge = document.createElement('span');
    badge.className = 'chip-cart-count';
    badge.hidden = true;

    link.append(icon, label, badge);

    function applyCartCount(total) {
        const value = Math.max(0, Number(total) || 0);
        badge.textContent = value > 99 ? '99+' : String(value);
        badge.hidden = value === 0;
        link.setAttribute(
            'aria-label',
            value > 0 ? `Carrinho e Pedidos: ${value} item(ns) no carrinho` : 'Carrinho e Pedidos'
        );
    }

    async function refreshCartCount() {
        const items = await getCarrinho().catch(() => null);
        if (!Array.isArray(items)) return;
        const total = items.reduce((sum, item) => sum + (Number(item.quantidade) || 1), 0);
        applyCartCount(total);
    }

    void refreshCartCount();
    window.addEventListener('chip-cart-updated', event => {
        if (event.detail && typeof event.detail.total === 'number') {
            applyCartCount(event.detail.total);
            return;
        }
        void refreshCartCount();
    });
    window.addEventListener('chip-live-orders', () => void refreshCartCount());
    return link;
}

function createNotificationsLink() {
    const notifications = navLink('/notificacoes.html', '');
    notifications.id = 'notificationsLink';
    notifications.classList.add('chip-notification-link');
    notifications.setAttribute('aria-label', 'Notificações');
    notifications.title = 'Notificações';
    const bell = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    bell.setAttribute('viewBox', '0 0 24 24');
    bell.setAttribute('fill', 'currentColor');
    bell.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M12 2a2 2 0 0 0-2 2v.35A6 6 0 0 0 6 10v5l-2 2v1h16v-1l-2-2v-5a6 6 0 0 0-4-5.65V4a2 2 0 0 0-2-2Zm0 20a3 3 0 0 0 2.83-2H9.17A3 3 0 0 0 12 22Z');
    bell.append(path);
    const count = document.createElement('span');
    count.className = 'chip-notification-count';
    count.hidden = true;
    notifications.append(bell, count);

    function applyUnreadCount(unread) {
        const value = Number(unread) || 0;
        count.textContent = value > 99 ? '99+' : String(value);
        count.hidden = value === 0;
        notifications.setAttribute('aria-label', `Notificações: ${value} não lida(s)`);
    }

    async function refreshCount() {
        const data = await getNotificacoes({ unreadOnly: 'true' }).catch(() => null);
        if (!data) return;
        applyUnreadCount(data.nao_lidas);
    }
    void refreshCount();
    window.addEventListener('chip-notifications-updated', refreshCount);
    window.addEventListener('chip-live-notifications', event => {
        if (event.detail && typeof event.detail.unread === 'number') {
            applyUnreadCount(event.detail.unread);
        }
    });
    return notifications;
}

function createProfileLink(name, photoUrl = null) {
    const link = navLink('/perfil', '', ['/perfil-tec.html', '/pages/perfil.html']);
    link.classList.add('chip-profile-link');
    link.setAttribute('aria-label', 'Meu perfil');
    link.title = 'Meu perfil';
    const picture = document.createElement('span');
    picture.className = 'profile-pic';
    picture.id = 'headerAvatar';
    picture.setAttribute('aria-hidden', 'true');
    if (photoUrl) {
        const img = document.createElement('img');
        img.src = photoUrl;
        img.alt = '';
        img.className = 'chip-avatar-img';
        img.addEventListener('error', () => {
            picture.textContent = getInitials(name);
        }, { once: true });
        picture.append(img);
    } else {
        picture.textContent = getInitials(name);
    }
    link.append(picture);
    return link;
}

document.addEventListener('DOMContentLoaded', async () => {
    const navbar = document.querySelector('.navbar');
    const nav = navbar?.querySelector('.nav-links');
    if (!nav) return;

    navbar.querySelector('.search-bar input[readonly]')?.closest('.search-bar').remove();
    navbar.querySelector('.logo-img')?.closest('a').setAttribute('aria-label', 'Catálogo do CHIP');
    nav.setAttribute('role', 'navigation');
    nav.setAttribute('aria-label', 'Navegação principal');

    try {
        const { profile, user } = await getSession();
        const tools = document.createElement('div');
        tools.className = 'chip-tools';
        tools.setAttribute('role', 'group');
        tools.setAttribute('aria-label', 'Conta e acessibilidade');
        nav.replaceChildren();
        nav.hidden = !user;
        if (user) {
            const technical = isUserTechnical(profile);
            nav.append(technical
                ? navLink('/pedidos.html', 'Pedidos', ['/pages/pedidos.html', '/pages/seus-pedidos.html'])
                : createCartOrdersLink());
            if (technical) {
                nav.append(
                    navLink('/usuarios.html', 'Usuários', ['/pages/usuarios.html']),
                    navLink('/relatorios.html', 'Relatórios', ['/pages/relatorios.html'])
                );
            }
            tools.append(
                createNotificationsLink(),
                createContrastButton(),
                createProfileLink(profile?.nome || user.user_metadata?.name || user.email, profile?.foto_url || null)
            );
        } else {
            tools.append(createContrastButton(), navLink('/login', 'Entrar', ['/pages/login.html']));
        }
        navbar.append(tools);
        navbar.classList.add('chip-header-ready');
        startLiveSync();
    } catch (error) {
        console.error('Erro ao validar sessão:', error);
        window.location.href = '/login';
    }
});
