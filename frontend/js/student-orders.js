import { isUserEditingOrModalOpen } from './live-sync.js';
import {
    cancelPedido,
    checkoutCarrinho,
    formatDate,
    getCarrinho,
    getPedidos,
    solicitarRenovacao,
    pedirNovamente,
    removeItemCarrinho,
    updateItemCarrinho
} from './api.js';
import { createListPager } from './list-pager.js';
import { filterHistoryPeriod } from './order-history.js';

const FALLBACK_IMAGE = '/assets/electronic_components_1_1774913851066.png';
const TERMINAL_STATUSES = new Set(['Devolvido', 'Negado', 'Cancelado', 'Expirado']);
let orders = [];
let selectedOrder = null;
let modalTrigger = null;
let orderBusy = false;
let cartBusy = false;
let cartPager, historyPager;

function showModal(modal) {
    if (modal.style.display !== 'flex') modalTrigger = document.activeElement;
    modal.style.display = 'flex';
    document.body.style.overflow = 'hidden';
    modal.querySelector('button').focus();
}

function hideModal(modal) {
    if (modal.style.display !== 'flex') return;
    modal.style.display = 'none';
    document.body.style.overflow = '';
    if (modalTrigger?.isConnected) modalTrigger.focus();
}

function createElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

function renderEmpty(container, message) {
    container.replaceChildren(createElement('p', 'empty-state', message));
}

async function loadCart(focus = document.activeElement) {
    const container = document.getElementById('cartItems');
    const checkoutButton = document.getElementById('checkoutButton');
    const focusedRow = container.contains(focus) ? focus.closest('[data-product-id]') : null;
    const focusedIndex = [...container.children].indexOf(focusedRow);
    const items = await getCarrinho();
    const cartTotal = items.reduce((sum, item) => sum + (Number(item.quantidade) || 1), 0);
    window.dispatchEvent(new CustomEvent('chip-cart-updated', { detail: { total: cartTotal } }));
    const restoreFocus = focusedRow && [focus, document.body].includes(document.activeElement);
    checkoutButton.disabled = items.length === 0;
    cartPager.setItems(items);
    if (restoreFocus) {
        const row = [...container.children].find(node => node.dataset.productId === focusedRow.dataset.productId)
            || container.children[Math.min(focusedIndex, container.children.length - 1)];
        const action = row.querySelector(`[data-cart-action="${focus.dataset.cartAction}"]:not(:disabled)`)
            || row.querySelector('button:not(:disabled)');
        if (action) action.focus();
        else if (!items.length) {
            row.tabIndex = -1;
            row.focus();
        }
    }
}

function renderCartItems(items) {
    const container = document.getElementById('cartItems');
    if (items.length === 0) {
        renderEmpty(container, 'Seu carrinho está vazio. Adicione itens pelo catálogo.');
        return;
    }

    container.replaceChildren();
    items.forEach((item) => {
        const row = createElement('div', 'table-row');
        row.dataset.productId = item.id_produto;
        const productInfo = createElement('div', 'product-info');
        const image = document.createElement('img');
        image.className = 'product-thumb';
        image.src = item.foto_produto || FALLBACK_IMAGE;
        image.alt = `Foto de ${item.nome}`;
        image.referrerPolicy = 'no-referrer';
        image.onerror = () => {
            image.onerror = null;
            image.src = FALLBACK_IMAGE;
        };

        const details = createElement('div', 'product-details');
        details.append(
            createElement('strong', null, item.nome),
            createElement('span', null, `Cor: ${item.cor || 'não informada'}`),
            createElement('span', null, `Disponível: ${item.estoque_total} un.`)
        );
        productInfo.append(image, details);

        const actions = createElement('div', 'product-actions');
        const quantity = createElement('div', 'quantity-control');
        const minus = createElement('button', null, '-');
        const value = createElement('span', 'qty-value', String(item.quantidade));
        const plus = createElement('button', null, '+');
        minus.type = 'button';
        plus.type = 'button';
        minus.dataset.cartAction = 'minus';
        plus.dataset.cartAction = 'plus';
        minus.setAttribute('aria-label', `Diminuir quantidade de ${item.nome}`);
        plus.setAttribute('aria-label', `Aumentar quantidade de ${item.nome}`);
        minus.disabled = item.quantidade <= 1;
        plus.disabled = item.quantidade >= item.estoque_total;

        minus.addEventListener('click', event => changeQuantity(item, item.quantidade - 1, event.currentTarget));
        plus.addEventListener('click', event => changeQuantity(item, item.quantidade + 1, event.currentTarget));
        quantity.append(minus, value, plus);

        const remove = createElement('button', 'delete-btn', 'Remover');
        remove.type = 'button';
        remove.dataset.cartAction = 'remove';
        remove.addEventListener('click', event => saveCartChange(event.currentTarget, () => removeItemCarrinho(item.id_produto)));

        actions.append(quantity, remove);
        row.append(productInfo, actions);
        container.appendChild(row);
    });
}

async function saveCartChange(focus, save) {
    if (cartBusy) return;
    cartBusy = true;
    const container = document.getElementById('cartItems');
    const feedback = document.getElementById('cartFeedback');
    const checkoutButton = document.getElementById('checkoutButton');
    const checkoutDisabled = checkoutButton.disabled;
    const controls = [...container.querySelectorAll('button')];
    const disabled = controls.map(button => button.disabled);
    controls.forEach(button => { button.disabled = true; });
    checkoutButton.disabled = true;
    container.setAttribute('aria-busy', 'true');
    feedback.textContent = 'Atualizando carrinho…';
    try {
        await save();
        await loadCart(focus);
        feedback.textContent = 'Carrinho atualizado.';
    } catch (error) {
        feedback.textContent = error.message || 'Não foi possível atualizar o carrinho. Tente novamente.';
    } finally {
        cartBusy = false;
        container.setAttribute('aria-busy', 'false');
        controls.forEach((button, index) => {
            if (button.isConnected) button.disabled = disabled[index];
        });
        checkoutButton.disabled = checkoutDisabled || !container.querySelector('[data-product-id]');
        if (focus.isConnected && document.activeElement === document.body) focus.focus();
    }
}

async function changeQuantity(item, quantity, focus) {
    await saveCartChange(focus, () => updateItemCarrinho(item.id_produto, quantity));
}

function getStudentStatusBadge(status) {
    switch (status) {
        case 'Pendente':
            return { className: 'status-icon yellow', symbol: '!' };
        case 'Aprovado':
        case 'Pronto para retirada':
        case 'Devolvido':
            return { className: 'status-icon green', symbol: '✓' };
        case 'Em separação':
            return { className: 'status-icon blue', symbol: '⟳' };
        case 'Retirado':
            return { className: 'status-icon blue', symbol: '⏱' };
        case 'Negado':
            return { className: 'status-icon red', symbol: '✕' };
        case 'Cancelado':
        case 'Expirado':
            return { className: 'status-icon neutral', symbol: '—' };
        default:
            return { className: 'status-icon yellow', symbol: '!' };
    }
}

function createOrderCard(order, compact = false) {
    const card = createElement('button', compact ? 'card ongoing-card' : 'card history-card');
    card.type = 'button';
    card.dataset.orderId = order.id_pedido;
    const badgeInfo = getStudentStatusBadge(order.status);
    const badgeEl = createElement('div', badgeInfo.className, badgeInfo.symbol);
    badgeEl.setAttribute('aria-hidden', 'true');

    if (compact) {
        const info = createElement('div', 'ongoing-info');
        info.append(
            createElement('strong', null, `Pedido #${order.id_pedido}`),
            createElement('span', 'ongoing-status', order.status),
            createElement('span', 'devolution-date', order.data_prevista_devolucao
                ? `Devolução prevista: ${formatDate(order.data_prevista_devolucao)}`
                : order.data_limite_retirada
                    ? `Retirar até: ${formatDate(order.data_limite_retirada)}`
                    : `Solicitado em: ${formatDate(order.data_pedido)}`)
        );
        if (order.renovacoes?.some(renewal => renewal.status === 'Pendente')) {
            info.appendChild(createElement('span', 'renewal-badge', 'Renovação em análise'));
        }
        card.append(info, badgeEl);
    } else {
        const header = createElement('div', 'history-card-header');
        header.append(
            createElement('strong', null, `Pedido #${order.id_pedido}`),
            badgeEl
        );
        const meta = createElement('div', 'history-card-meta');
        meta.append(
            createElement('p', 'history-description', `${order.status} · ${order.itens.length} item(ns)`),
            createElement('span', 'history-date', `Solicitado em ${formatDate(order.data_pedido)}`)
        );
        card.append(header, meta);
    }

    card.addEventListener('click', () => openOrderModal(order));
    return card;
}

function renderOrders(resetHistory = false) {
    const activeContainer = document.getElementById('activeOrders');
    const activeOrders = orders.filter((order) => !TERMINAL_STATUSES.has(order.status));
    const filter = document.querySelector('#historyTabs .tab.active').dataset.filter;
    const period = document.getElementById('studentHistoryPeriod').value;
    const history = orders.filter((order) => TERMINAL_STATUSES.has(order.status));
    const filteredHistory = filter === 'all'
        ? history
        : history.filter((order) => order.status === filter);
    const visibleHistory = filterHistoryPeriod(filteredHistory, period);
    const historyCount = document.getElementById('studentHistoryCount');
    if (historyCount) {
        historyCount.textContent = `${visibleHistory.length.toLocaleString('pt-BR')} de ${history.length.toLocaleString('pt-BR')}`;
    }

    activeContainer.replaceChildren();

    if (activeOrders.length === 0) {
        renderEmpty(activeContainer, 'Você não possui pedidos em andamento.');
    } else {
        activeOrders.forEach((order) => activeContainer.appendChild(createOrderCard(order, true)));
    }

    historyPager.setItems(visibleHistory, resetHistory ? 0 : -1);
}

async function loadOrders() {
    orders = await getPedidos();
    renderOrders();
}

function closeOrderModal() {
    hideModal(document.getElementById('modalPedido'));
    selectedOrder = null;
}

function openOrderModal(order) {
    selectedOrder = order;
    document.getElementById('renewalForm').hidden = true;
    document.getElementById('renewalFeedback').textContent = '';
    document.getElementById('modalNumPedido').textContent = `Pedido #${order.id_pedido}`;
    document.getElementById('modalStatus').textContent = order.status;
    document.getElementById('modalData').textContent = formatDate(order.data_pedido);
    document.getElementById('modalReservation').textContent = order.data_retirada
        ? `Retirado em: ${formatDate(order.data_retirada)} · Devolução até: ${formatDate(order.data_prevista_devolucao)}`
        : order.data_limite_retirada ? `Prazo para retirada: ${formatDate(order.data_limite_retirada)} (10 dias após a aprovação)` : '';
    
    const justificationEl = document.getElementById('modalJustification');
    if (justificationEl) {
        if (order.justificativa) {
            justificationEl.textContent = `Motivo informado: ${order.justificativa}`;
            justificationEl.style.display = 'block';
        } else {
            justificationEl.textContent = '';
            justificationEl.style.display = 'none';
        }
    }

    document.getElementById('modalReason').textContent = order.motivo_recusa
        ? `Justificativa de recusa: ${order.motivo_recusa}`
        : '';

    const itemsContainer = document.getElementById('modalOrderItems');
    itemsContainer.replaceChildren();
    order.itens.forEach((item) => {
        const row = createElement('div', 'modal-item-row');
        const info = createElement('div', 'modal-prod-info');
        const image = document.createElement('img');
        image.src = item.foto_produto || FALLBACK_IMAGE;
        image.alt = `Foto de ${item.nome}`;
        image.onerror = () => {
            image.onerror = null;
            image.src = FALLBACK_IMAGE;
        };
        const details = createElement('div', 'modal-prod-details');
        details.append(
            createElement('strong', null, item.nome),
            createElement('span', null, `Cor: ${item.cor || 'não informada'}`)
        );
        if (order.data_retirada) {
            const returned = item.qnt_devolvida || 0;
            details.append(createElement('span', 'return-summary', `Recebidas: ${returned} · Danificadas: ${item.qnt_danificada || 0} · Pendentes: ${item.qnt_solicitada - returned}`));
        }
        info.append(image, details);
        row.append(info, createElement('div', 'modal-qty-badge', `${item.qnt_solicitada} un.`));
        itemsContainer.appendChild(row);
    });

    const returnsContainer = document.getElementById('studentOrderReturns');
    returnsContainer.replaceChildren();
    if (order.devolucoes?.length) {
        returnsContainer.appendChild(createElement('h3', 'modal-subtitle', 'Registro de devoluções'));
        order.devolucoes.forEach((entry) => {
            const record = createElement('div', 'return-record');
            record.appendChild(createElement('strong', null, formatDate(entry.data)));
            entry.itens.forEach((item) => {
                const product = order.itens.find((product) => String(product.id_produto) === String(item.id_produto));
                record.appendChild(createElement('p', null, `${product?.nome || `Item #${item.id_produto}`}: ${item.quantidade} recebida(s), ${item.danificada} danificada(s).`));
            });
            if (entry.observacao) record.appendChild(createElement('p', null, `Ocorrência: ${entry.observacao}`));
            returnsContainer.appendChild(record);
        });
    }

    const actions = document.getElementById('studentOrderActions');
    actions.replaceChildren();
    const renewals = document.getElementById('studentRenewals');
    renewals.replaceChildren();
    if (order.renovacoes?.length) {
        renewals.appendChild(createElement('h3', 'modal-subtitle', 'Renovações'));
        order.renovacoes.forEach(renewal => {
            const record = createElement('div', 'return-record');
            record.append(createElement('strong', null, `${renewal.status} · Prazo solicitado: ${formatDate(renewal.data_estendida)}`));
            if (renewal.justificativa_estendimento) {
                record.append(createElement('p', null, `Justificativa: ${renewal.justificativa_estendimento}`));
            }
            if (renewal.motivo_recusa) record.appendChild(createElement('p', null, `Motivo: ${renewal.motivo_recusa}`));
            renewals.appendChild(record);
        });
    }
    const approvedRenewals = (order.renovacoes || []).filter(renewal => renewal.status === 'Aprovada').length;
    if (order.status === 'Retirado' && approvedRenewals < 2 && !order.renovacoes?.some(renewal => renewal.status === 'Pendente')) {
        const renew = createElement('button', 'action-btn', 'Solicitar renovação');
        renew.type = 'button';
        renew.addEventListener('click', () => {
            const date = document.getElementById('renewalDate');
            const due = String(order.data_prevista_devolucao).slice(0, 10);
            const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
            date.min = new Date(Date.parse(due > today ? due : today) + 86_400_000).toISOString().slice(0, 10);
            date.max = new Date(Date.parse(due) + 15 * 86_400_000).toISOString().slice(0, 10);
            date.value = date.min <= date.max ? date.min : '';
            document.getElementById('renewalJustification').value = '';
            document.getElementById('renewalFeedback').textContent = '';
            document.getElementById('renewalForm').hidden = false;
            date.focus();
        });
        actions.appendChild(renew);
    }
    const repeat = createElement('button', 'action-btn', 'Pedir novamente');
    repeat.type = 'button';
    repeat.addEventListener('click', async () => {
        if (orderBusy) return;
        orderBusy = true;
        const buttons = [...document.querySelectorAll('#studentOrderActions button')];
        buttons.forEach(button => { button.disabled = true; });
        try {
            const result = await pedirNovamente(order.id_pedido);
            await loadCart();
            closeOrderModal();
            document.getElementById('cartItems').scrollIntoView({ block: 'start' });
            const feedback = document.getElementById('cartFeedback');
            feedback.textContent = `${result.addedQuantity} unidade(s) adicionada(s) ao carrinho. Confira os itens e aceite o termo para enviar um novo pedido.${result.warnings.length ? ` ${result.warnings.join(' ')}` : ''}`;
            feedback.focus();
        } catch (error) {
            document.getElementById('renewalFeedback').textContent = error.message || 'Não foi possível copiar o pedido.';
        } finally {
            orderBusy = false;
            buttons.forEach(button => { if (button.isConnected) button.disabled = false; });
        }
    });
    actions.appendChild(repeat);
    if (['Pendente', 'Aprovado', 'Em separação', 'Pronto para retirada'].includes(order.status)) {
        const cancel = createElement('button', 'action-btn', 'Cancelar solicitação');
        cancel.type = 'button';
        cancel.addEventListener('click', cancelSelectedOrder);
        actions.appendChild(cancel);
    }

    showModal(document.getElementById('modalPedido'));
}

async function cancelSelectedOrder() {
    if (!selectedOrder || orderBusy || !confirm('Deseja cancelar esta solicitação?')) return;

    orderBusy = true;
    const buttons = [...document.querySelectorAll('#studentOrderActions button')];
    buttons.forEach(button => { button.disabled = true; });
    try {
        await cancelPedido(selectedOrder.id_pedido);
        closeOrderModal();
        await loadOrders();
    } catch (error) {
        alert(error.message || 'Não foi possível cancelar o pedido.');
    } finally {
        orderBusy = false;
        buttons.forEach(button => { if (button.isConnected) button.disabled = false; });
    }
}

function openTermsModal() {
    const modal = document.getElementById('modalTermos');
    if (modal) showModal(modal);
}

function closeTermsModal() {
    const modal = document.getElementById('modalTermos');
    if (modal) hideModal(modal);
}

document.addEventListener('DOMContentLoaded', async () => {
    const cart = document.getElementById('cartItems');
    const history = document.getElementById('orderHistory');
    cartPager = createListPager('Páginas do carrinho', 6, renderCartItems);
    historyPager = createListPager('Páginas do histórico de pedidos', 12, page => {
        if (!page.length) renderEmpty(history, 'Nenhum pedido encontrado neste histórico.');
        else history.replaceChildren(...page.map(order => createOrderCard(order)));
    }, 24);
    cart.before(cartPager.controls);
    history.before(historyPager.controls);
    const checkoutButton = document.getElementById('checkoutButton');
    const durationInfoToggle = document.getElementById('durationInfoToggle');
    const pickupDeadlineNote = document.getElementById('pickupDeadlineNote');
    const modal = document.getElementById('modalPedido');
    const termsModal = document.getElementById('modalTermos');
    const openTermsLink = document.getElementById('openTermsModal');
    const closeTermsModalBtn = document.getElementById('closeTermsModal');
    const btnCloseTermsModal = document.getElementById('btnCloseTermsModal');
    const btnAcceptTermsModal = document.getElementById('btnAcceptTermsModal');

    const setDurationInfoOpen = (open) => {
        if (!durationInfoToggle || !pickupDeadlineNote) return;
        pickupDeadlineNote.hidden = !open;
        durationInfoToggle.setAttribute('aria-expanded', String(open));
    };

    if (durationInfoToggle && pickupDeadlineNote) {
        durationInfoToggle.addEventListener('click', () => {
            setDurationInfoOpen(pickupDeadlineNote.hidden);
        });
        document.addEventListener('click', (event) => {
            if (!pickupDeadlineNote.hidden && !durationInfoToggle.contains(event.target) && !pickupDeadlineNote.contains(event.target)) {
                setDurationInfoOpen(false);
            }
        });
    }

    if (openTermsLink) {
        openTermsLink.addEventListener('click', (e) => {
            e.preventDefault();
            openTermsModal();
        });
    }

    if (closeTermsModalBtn) {
        closeTermsModalBtn.addEventListener('click', closeTermsModal);
    }

    if (btnCloseTermsModal) {
        btnCloseTermsModal.addEventListener('click', closeTermsModal);
    }

    if (btnAcceptTermsModal) {
        btnAcceptTermsModal.addEventListener('click', () => {
            const checkbox = document.getElementById('acceptTerms');
            if (checkbox) checkbox.checked = true;
            closeTermsModal();
        });
    }

    if (termsModal) {
        termsModal.addEventListener('click', (event) => {
            if (event.target === termsModal) closeTermsModal();
        });
    }

    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            const activeModal = [termsModal, modal].find((dialog) => dialog?.style.display === 'flex');
            if (!activeModal && pickupDeadlineNote && !pickupDeadlineNote.hidden) {
                setDurationInfoOpen(false);
                durationInfoToggle?.focus();
                return;
            }
            closeTermsModal();
            closeOrderModal();
        }
        if (event.key === 'Tab') {
            const activeModal = [termsModal, modal].find((dialog) => dialog.style.display === 'flex');
            if (!activeModal) return;
            const focusable = [...activeModal.querySelectorAll('button:not([disabled]), a[href], input, textarea, [tabindex="0"]')]
                .filter(element => element.getClientRects().length);
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }
    });

    checkoutButton.addEventListener('click', async () => {
        if (cartBusy) return;
        cartBusy = true;
        const controls = [...cart.querySelectorAll('button')];
        const disabled = controls.map(button => button.disabled);
        controls.forEach(button => { button.disabled = true; });
        checkoutButton.disabled = true;
        cart.setAttribute('aria-busy', 'true');

        try {
            const justification = document.getElementById('orderJustification')?.value || null;

            await checkoutCarrinho(
                document.getElementById('loanDuration').value,
                document.getElementById('acceptTerms').checked,
                justification,
                Number(termsModal?.dataset.termsVersion)
            );
            window.dispatchEvent(new Event('chip-notifications-updated'));
            document.getElementById('acceptTerms').checked = false;
            const justificationInput = document.getElementById('orderJustification');
            if (justificationInput) justificationInput.value = '';

            await Promise.all([loadCart(), loadOrders()]);
            alert('Pedido enviado para aprovação.');
        } catch (error) {
            alert(error.message || 'Não foi possível concluir o pedido.');
        } finally {
            cartBusy = false;
            cart.setAttribute('aria-busy', 'false');
            controls.forEach((button, index) => {
                if (button.isConnected) button.disabled = disabled[index];
            });
            checkoutButton.disabled = !cart.querySelector('[data-product-id]');
        }
    });

    document.getElementById('closeOrderModal').addEventListener('click', closeOrderModal);
    document.getElementById('cancelRenewal').addEventListener('click', () => {
        document.getElementById('renewalForm').hidden = true;
        document.getElementById('renewalFeedback').textContent = '';
        document.querySelector('#studentOrderActions button')?.focus();
    });
    document.getElementById('renewalForm').addEventListener('submit', async event => {
        event.preventDefault();
        if (!selectedOrder || orderBusy) return;
        const button = document.getElementById('submitRenewal');
        orderBusy = true;
        button.disabled = true;
        try {
            const updated = await solicitarRenovacao(selectedOrder.id_pedido,
                document.getElementById('renewalDate').value, document.getElementById('renewalJustification').value);
            await loadOrders();
            openOrderModal(updated);
            if (!modalTrigger?.isConnected) {
                modalTrigger = document.querySelector(`[data-order-id="${updated.id_pedido}"]`) || modalTrigger;
            }
            document.getElementById('renewalFeedback').textContent = 'Renovação enviada para análise. O prazo atual continua valendo até a aprovação.';
        } catch (error) {
            document.getElementById('renewalFeedback').textContent = error.message || 'Não foi possível solicitar a renovação.';
        } finally { orderBusy = false; button.disabled = false; }
    });
    modal.addEventListener('click', (event) => {
        if (event.target === modal) closeOrderModal();
    });

    document.getElementById('historyTabs').addEventListener('click', (event) => {
        const tab = event.target.closest('.tab');
        if (!tab) return;
        document.querySelectorAll('#historyTabs .tab').forEach((item) => {
            item.classList.remove('active');
            item.setAttribute('aria-pressed', 'false');
        });
        tab.classList.add('active');
        tab.setAttribute('aria-pressed', 'true');
        renderOrders(true);
    });
    document.getElementById('studentHistoryPeriod').addEventListener('change', () => renderOrders(true));

    try {
        await Promise.all([loadCart(), loadOrders()]);
        window.addEventListener('chip-live-orders', () => {
            if (!isUserEditingOrModalOpen()) void loadOrders();
        });
        const id = new URLSearchParams(location.search).get('id_pedido');
        if (id) {
            const order = /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id))
                ? orders.find(order => String(order.id_pedido) === id) : null;
            if (order) openOrderModal(order);
            else document.getElementById('cartFeedback').textContent = 'O pedido desta notificação não está disponível para sua conta.';
        }
    } catch (error) {
        console.error('Erro ao carregar pedidos:', error);
        alert(error.message || 'Não foi possível carregar seus pedidos.');
    }
});
