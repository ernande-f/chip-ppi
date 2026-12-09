import { getInitials, getSession, isUserTechnical, getNotificacoes } from './api.js';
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

function createProfileLink(name) {
    const link = navLink('/perfil', '', ['/perfil-tec.html', '/pages/perfil.html']);
    link.classList.add('chip-profile-link');
    link.setAttribute('aria-label', 'Meu perfil');
    link.title = 'Meu perfil';
    const picture = document.createElement('span');
    picture.className = 'profile-pic';
    picture.id = 'headerAvatar';
    picture.setAttribute('aria-hidden', 'true');
    picture.textContent = getInitials(name);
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
            nav.append(navLink(technical ? '/pedidos.html' : '/pedidos', 'Pedidos', ['/pages/pedidos.html', '/pages/seus-pedidos.html']));
            if (technical) {
                nav.append(
                    navLink('/usuarios.html', 'Usuários', ['/pages/usuarios.html']),
                    navLink('/relatorios.html', 'Relatórios', ['/pages/relatorios.html'])
                );
            }
            tools.append(
                createNotificationsLink(),
                createContrastButton(),
                createProfileLink(profile?.nome || user.user_metadata?.name || user.email)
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
