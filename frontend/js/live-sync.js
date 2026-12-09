const DEFAULT_INTERVAL_MS = 10_000;
const TOAST_DURATION_MS = 8_000;

let started = false;
let inFlight = false;
let initialized = false;
let lastCatalogVersion = null;
let lastOrdersVersion = null;
let lastUnreadCount = null;
let lastNotifId = 0;
let toastTimer = null;

function isSafeInternalHref(href) {
    return typeof href === 'string' && /^\/(?!\/)/.test(href);
}

export function isUserEditingOrModalOpen() {
    if (document.querySelector('[role="dialog"]:not([hidden]), dialog[open], .modal.show, .modal-overlay.show, .modal-overlay.active, #editModal:not([hidden]), #modalTermos[style*="flex"]')) {
        return true;
    }
    const active = document.activeElement;
    if (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) {
        return !active.readOnly && !active.disabled;
    }
    return false;
}

function getToastRegion() {
    let region = document.getElementById('chipLiveToastRegion');
    if (!region) {
        region = document.createElement('div');
        region.id = 'chipLiveToastRegion';
        region.className = 'chip-live-toast-region';
        region.setAttribute('role', 'status');
        region.setAttribute('aria-live', 'polite');
        region.setAttribute('aria-atomic', 'true');
        document.body.append(region);
    }
    return region;
}

function dismissToast() {
    if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = null;
    }
    const region = document.getElementById('chipLiveToastRegion');
    if (region) region.replaceChildren();
}

function showLiveNotificationToast(notification) {
    if (!notification?.mensagem) return;
    const region = getToastRegion();
    dismissToast();

    const card = document.createElement('div');
    card.className = 'chip-live-toast';

    const body = document.createElement('div');
    body.className = 'chip-live-toast-body';

    const title = document.createElement('strong');
    title.className = 'chip-live-toast-title';
    title.textContent = 'Nova notificação';

    const text = document.createElement('p');
    text.className = 'chip-live-toast-text';
    text.textContent = notification.mensagem;

    body.append(title, text);

    const actions = document.createElement('div');
    actions.className = 'chip-live-toast-actions';

    if (isSafeInternalHref(notification.href)) {
        const link = document.createElement('a');
        link.className = 'chip-live-toast-link';
        link.href = notification.href;
        link.textContent = 'Abrir';
        actions.append(link);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'chip-live-toast-close';
    closeBtn.setAttribute('aria-label', 'Fechar notificação');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', dismissToast);
    actions.append(closeBtn);

    card.append(body, actions);

    const scheduleDismiss = () => {
        if (toastTimer) clearTimeout(toastTimer);
        toastTimer = setTimeout(dismissToast, TOAST_DURATION_MS);
    };
    card.addEventListener('mouseenter', () => { if (toastTimer) clearTimeout(toastTimer); });
    card.addEventListener('mouseleave', scheduleDismiss);
    card.addEventListener('focusin', () => { if (toastTimer) clearTimeout(toastTimer); });
    card.addEventListener('focusout', scheduleDismiss);

    region.append(card);
    scheduleDismiss();
}

async function pollLiveStatus() {
    if (inFlight || document.hidden) return;
    inFlight = true;
    try {
        const response = await fetch('/api/live/status', {
            credentials: 'same-origin',
            cache: 'no-store'
        });
        if (!response.ok) return;
        const data = await response.json();
        if (!data || data.success !== true) return;

        const catalogVersion = data.catalogVersion ?? null;
        const ordersVersion = data.ordersVersion ?? null;
        const unread = Number(data.unreadNotifications) || 0;
        const latest = data.latestNotification || null;
        const latestId = Number(latest?.id_notificacao) || 0;

        if (!initialized) {
            initialized = true;
            lastCatalogVersion = catalogVersion;
            lastOrdersVersion = ordersVersion;
            lastUnreadCount = unread;
            lastNotifId = latestId;
            window.dispatchEvent(new CustomEvent('chip-live-notifications', {
                detail: { unread, latest, isNew: false }
            }));
            return;
        }

        if (catalogVersion !== null && catalogVersion !== lastCatalogVersion) {
            lastCatalogVersion = catalogVersion;
            window.dispatchEvent(new CustomEvent('chip-live-catalog', { detail: data }));
        }

        if (ordersVersion !== null && ordersVersion !== lastOrdersVersion) {
            lastOrdersVersion = ordersVersion;
            window.dispatchEvent(new CustomEvent('chip-live-orders', { detail: data }));
        }

        const isNewNotification = latestId > lastNotifId && unread > 0;
        if (unread !== lastUnreadCount || latestId !== lastNotifId) {
            lastUnreadCount = unread;
            if (latestId > lastNotifId) lastNotifId = latestId;
            window.dispatchEvent(new CustomEvent('chip-live-notifications', {
                detail: { unread, latest, isNew: isNewNotification }
            }));
            if (isNewNotification && !location.pathname.endsWith('/notificacoes.html')) {
                showLiveNotificationToast(latest);
            }
        }
    } catch {
        // Falhas pontuais de rede não interrompem a navegação; a próxima checagem tenta novamente.
    } finally {
        inFlight = false;
    }
}

export function startLiveSync({ intervalMs = DEFAULT_INTERVAL_MS } = {}) {
    if (started) return;
    started = true;
    void pollLiveStatus();
    setInterval(() => {
        if (!document.hidden) void pollLiveStatus();
    }, intervalMs);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) void pollLiveStatus();
    });
    window.addEventListener('focus', () => {
        if (!document.hidden) void pollLiveStatus();
    });
}
