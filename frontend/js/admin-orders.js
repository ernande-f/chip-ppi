import { formatDate, getPedidosGestao, transitionPedido, transitionPedidosEmLote, decidirRenovacao } from './api.js';
import { createListPager } from './list-pager.js';
import { filterHistoryPeriod } from './order-history.js';
import { isUserEditingOrModalOpen } from './live-sync.js';

const FALLBACK_IMAGE = '/assets/electronic_components_1_1774913851066.png';
const ACTIONS_BY_STATUS = {
    Pendente: [
        { action: 'approve', target: 'Aprovado', label: 'Aprovar pedido', className: 'btn-approve' },
        { action: 'deny', target: 'Negado', label: 'Negar pedido', className: 'btn-deny' }
    ],
    Aprovado: [
        { action: 'start_separation', target: 'Em separação', label: 'Iniciar separação', className: 'btn-approve' }
    ],
    'Em separação': [
        { action: 'mark_ready', target: 'Pronto para retirada', label: 'Marcar para retirada', className: 'btn-approve' }
    ],
    'Pronto para retirada': [
        { action: 'confirm_pickup', target: 'Retirado', label: 'Confirmar retirada', className: 'btn-approve' }
    ],
    Retirado: [
        { action: 'register_return', target: 'Devolvido', label: 'Registrar devolução', className: 'btn-approve' }
    ]
};

let orders = [];
let busy = false;
let draggedOrder = null;
const STATUSES = ['Pendente', 'Aprovado', 'Em separação', 'Pronto para retirada', 'Retirado'];
const TERMINAL_STATUSES = new Set(['Devolvido', 'Negado', 'Cancelado', 'Expirado']);
const BATCH_ACTIONS = new Set(['start_separation', 'mark_ready', 'confirm_pickup']);
const BATCH_SIZE = 100;
const KANBAN_PREVIEW_SIZE = 3;
const columns = new Map();
let historyPager;
let selectedOrder = null;
let previousFocus = null;

export function selectOrders(orders, search, historyPeriod, historyStatus, today = new Date()) {
    const query = search.trim().toLowerCase();
    const matching = query ? orders.filter((order) =>
        `${order.id_pedido} ${order.usuario_nome ?? ''} ${order.usuario_email ?? ''}`.toLowerCase().includes(query)
    ) : orders;
    const history = matching.filter(order => TERMINAL_STATUSES.has(order.status) &&
        (historyStatus === 'all' || order.status === historyStatus));
    return {
        activeOrders: matching.filter((order) => !TERMINAL_STATUSES.has(order.status)),
        historyOrders: filterHistoryPeriod(history, historyPeriod, today),
        historyTotal: orders.filter((order) => TERMINAL_STATUSES.has(order.status)).length
    };
}

function createElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

function getUserRole(email) {
    const normalizedEmail = String(email || '').toLowerCase();

    if (normalizedEmail.endsWith('@aluno.iffar.edu.br')) return 'Estudante';
    if (normalizedEmail.endsWith('@iffarroupilha.edu.br')) return 'Professor';
    return 'Usuário institucional';
}

function createAvatar(name) {
    const avatar = createElement('div', 'user-avatar');
    avatar.textContent = String(name || 'U')
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part[0])
        .join('')
        .toUpperCase();
    return avatar;
}

function getStatusBadge(status) {
    switch (status) {
        case 'Pendente':
            return { className: 'alert-badge status-pendente', symbol: '!' };
        case 'Aprovado':
            return { className: 'alert-badge status-aprovado', symbol: '✓' };
        case 'Em separação':
            return { className: 'alert-badge status-separando', symbol: '⟳' };
        case 'Pronto para retirada':
            return { className: 'alert-badge status-retirada', symbol: '✓' };
        case 'Retirado':
            return { className: 'alert-badge status-retirado', symbol: '⏱' };
        case 'Devolvido':
            return { className: 'alert-badge status-devolvido', symbol: '✓' };
        case 'Negado':
            return { className: 'alert-badge status-negado', symbol: '✕' };
        case 'Cancelado':
        case 'Expirado':
            return { className: 'alert-badge status-cancelado', symbol: '✕' };
        default:
            return { className: 'alert-badge status-pendente', symbol: '!' };
    }
}

function setupDropZone(zone, target) {
    function findAction() {
        if (busy || !draggedOrder || draggedOrder.status === 'Pendente') return null;
        return ACTIONS_BY_STATUS[draggedOrder.status]?.find(action => action.target === target);
    }

    zone.addEventListener('dragover', (event) => {
        if (!findAction()) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        zone.classList.add('drop-target');
    });
    zone.addEventListener('dragleave', event => {
        if (!zone.contains(event.relatedTarget)) zone.classList.remove('drop-target');
    });
    zone.addEventListener('drop', (event) => {
        const action = findAction();
        const order = draggedOrder;
        draggedOrder = null;
        zone.classList.remove('drop-target');
        if (!action) return;
        event.preventDefault();
        if (action.action === 'register_return') {
            openModal(order);
            openReturnForm(order);
        } else {
            void runAction(action.action, order);
        }
    });
}

function createKanbanList(status, cards) {
    const controls = createElement('div', 'list-pager');
    controls.setAttribute('role', 'group');
    controls.setAttribute('aria-label', `Pedidos da etapa ${status}`);
    controls.hidden = true;
    const range = document.createElement('span');
    range.setAttribute('role', 'status');
    const more = createElement('button', null, 'Mostrar mais');
    const less = createElement('button', null, 'Mostrar menos');
    more.type = less.type = 'button';
    controls.append(range, more, less);

    let items = [];
    let start = 0;
    let size = KANBAN_PREVIEW_SIZE;

    function updateControls() {
        const end = Math.min(start + size, items.length);
        controls.hidden = items.length <= KANBAN_PREVIEW_SIZE;
        range.textContent = controls.hidden ? '' : `${(start + 1).toLocaleString('pt-BR')}–${end.toLocaleString('pt-BR')} de ${items.length.toLocaleString('pt-BR')}`;
        more.disabled = end >= items.length;
        less.hidden = start === 0 && size === KANBAN_PREVIEW_SIZE;
        less.textContent = start > 0 ? 'Voltar ao início' : 'Mostrar menos';
    }

    function render() {
        cards.replaceChildren(...items.slice(start, start + size).map(createOrderCard));
        if (!items.length) cards.append(createElement('p', 'column-empty', 'Nenhum pedido nesta etapa.'));
        updateControls();
    }

    more.addEventListener('click', () => {
        const next = items.slice(start + size, start + size + KANBAN_PREVIEW_SIZE);
        cards.append(...next.map(createOrderCard));
        size += next.length;
        updateControls();
        if (more.disabled) less.focus();
    });
    less.addEventListener('click', () => {
        start = 0;
        size = KANBAN_PREVIEW_SIZE;
        render();
        more.focus();
    });

    return {
        controls,
        setItems(nextItems, revealIndex, reset) {
            items = nextItems;
            if (reset || start >= items.length) {
                start = 0;
                size = KANBAN_PREVIEW_SIZE;
            }
            if (revealIndex >= 0 && (revealIndex < start || revealIndex >= start + size)) {
                start = Math.floor(revealIndex / KANBAN_PREVIEW_SIZE) * KANBAN_PREVIEW_SIZE;
                size = KANBAN_PREVIEW_SIZE;
            }
            size = Math.max(KANBAN_PREVIEW_SIZE, Math.min(size, items.length - start));
            render();
        }
    };
}

function setupOrderLists() {
    const grid = document.getElementById('ordersGrid');
    for (const status of STATUSES) {
        const column = createElement('section', 'kanban-column');
        column.setAttribute('aria-label', status);
        const count = createElement('span', 'order-count', 0);
        const heading = createElement('h3', 'kanban-heading', status);
        if (status === 'Retirado') {
            column.id = 'pickedUpOrders';
            heading.tabIndex = -1;
            document.getElementById('showPickedUpOrders').addEventListener('click', () => {
                heading.focus({ preventScroll: true });
                heading.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            });
        }
        heading.append(count);
        const cards = document.createElement('div');
        const list = createKanbanList(status, cards);
        column.append(heading, list.controls, cards);
        const state = { count, list, orders: [] };
        const batchAction = ACTIONS_BY_STATUS[status].find(item => BATCH_ACTIONS.has(item.action));
        if (batchAction) {
            const button = createElement('button', 'board-toggle batch-orders', 'Avançar todos');
            button.type = 'button';
            button.hidden = true;
            button.addEventListener('click', () => runOrderBatch(batchAction, state.orders, button));
            list.controls.before(button);
            state.batchButton = button;
            state.target = batchAction.target;
        }
        setupDropZone(column, status);
        grid.append(column);
        columns.set(status, state);
    }

    setupDropZone(document.getElementById('ordersHistory'), 'Devolvido');
    const historyGrid = document.getElementById('historyGrid');
    historyPager = createListPager('Páginas do histórico de pedidos', 12, page => {
        historyGrid.replaceChildren(...page.map(createOrderCard));
        if (!page.length) historyGrid.append(createElement('p', 'empty-state', 'Nenhum pedido encontrado no histórico. Ajuste a busca ou os filtros para consultar outros pedidos.'));
    }, 24);
    historyGrid.before(historyPager.controls);
}

function setBoardExpanded(expanded) {
    const button = document.getElementById('toggleOrdersBoard');
    button.setAttribute('aria-expanded', String(expanded));
    button.textContent = expanded ? 'Recolher quadro' : 'Expandir quadro';
    document.getElementById('ordersBoard').hidden = !expanded;
}

function renderOrders({ resetActive = false, resetHistory = false, revealId } = {}) {
    document.querySelectorAll('#ordersGrid > .orders-load-error, #ordersGrid > p.empty-state').forEach(node => node.remove());
    const search = document.querySelector('.search-bar input').value.trim();
    const { activeOrders, historyOrders, historyTotal } = selectOrders(
        orders, search, document.getElementById('historyPeriod').value, document.getElementById('historyStatus').value
    );
    document.getElementById('activeOrderCount').textContent = activeOrders.length.toLocaleString('pt-BR');
    document.getElementById('historyOrderCount').textContent = `${historyOrders.length.toLocaleString('pt-BR')} de ${historyTotal.toLocaleString('pt-BR')}`;
    document.getElementById('ordersSummary').textContent = `${activeOrders.length.toLocaleString('pt-BR')} pedido(s) em andamento${search ? ' nesta busca' : ''}.`;
    const revealIndex = list => revealId === undefined ? -1 : list.findIndex(order => order.id_pedido === revealId);
    for (const [status, state] of columns) {
        const statusOrders = activeOrders.filter(order => order.status === status);
        state.orders = statusOrders;
        state.count.textContent = statusOrders.length.toLocaleString('pt-BR');
        state.list.setItems(statusOrders, revealIndex(statusOrders), resetActive);
        if (state.batchButton) {
            state.batchButton.hidden = statusOrders.length === 0;
            state.batchButton.disabled = busy;
            state.batchButton.setAttribute('aria-label', `Avançar todos os pedidos de ${status} para ${state.target}`);
        }
    }
    document.getElementById('historySummary').textContent = `${historyOrders.length.toLocaleString('pt-BR')} pedido(s) neste filtro.`;
    historyPager.setItems(historyOrders, resetHistory ? 0 : revealIndex(historyOrders));
}

function findOrderCard(order) {
    return document.querySelector(`[data-order-id="${order.id_pedido}"]`);
}

function createOrderCard(order) {
    const card = createElement('article', 'order-card');
    card.dataset.orderId = order.id_pedido;
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', `Pedido #${order.id_pedido}, ${order.status}. Abrir detalhes e ações`);
    card.draggable = !busy && order.status !== 'Pendente' && Boolean(ACTIONS_BY_STATUS[order.status]?.length);
    card.addEventListener('dragstart', (event) => {
        if (!card.draggable || busy) {
            event.preventDefault();
            return;
        }
        draggedOrder = order;
        event.dataTransfer.setData('text/plain', String(order.id_pedido));
        event.dataTransfer.effectAllowed = 'move';
    });
    card.addEventListener('dragend', () => {
        draggedOrder = null;
        document.querySelectorAll('.drop-target').forEach(column => column.classList.remove('drop-target'));
    });
    const top = createElement('div', 'order-top');
    const heading = document.createElement('div');
    heading.append(
        createElement('h3', 'order-title', `Pedido #${order.id_pedido}`),
        createElement('p', 'order-date', `${order.status} · ${formatDate(order.data_pedido)}`)
    );
    const badgeInfo = getStatusBadge(order.status);
    top.append(heading, createElement('div', badgeInfo.className, badgeInfo.symbol));

    const user = createElement('div', 'order-user');
    const userText = document.createElement('div');
    userText.append(
        createElement('p', 'user-name', order.usuario_nome),
        createElement('p', 'user-email', order.usuario_email || 'E-mail não informado')
    );
    user.append(createAvatar(order.usuario_nome), userText);
    card.append(top, document.createElement('hr'), user);
    if (order.renovacoes?.some(renewal => renewal.status === 'Pendente')) {
        card.appendChild(createElement('p', 'renewal-badge', 'Renovação aguardando análise'));
        card.setAttribute('aria-label', `Pedido #${order.id_pedido}, ${order.status}, renovação aguardando análise. Abrir detalhes e ações`);
    }
    if (order.data_devolucao) card.appendChild(createElement('p', 'order-date', `Devolvido em: ${formatDate(order.data_devolucao)}`));
    else if (order.data_retirada) card.appendChild(createElement('p', 'order-date', `Devolução até: ${formatDate(order.data_prevista_devolucao)}`));
    else if (order.data_limite_retirada) card.appendChild(createElement('p', 'order-date', `Retirar até: ${formatDate(order.data_limite_retirada)}`));
    card.querySelector('hr').className = 'card-divider';
    card.addEventListener('click', () => openModal(order));
    card.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            openModal(order);
        }
    });
    return card;
}

function closeModal({ force = false } = {}) {
    if (busy && !force) return;
    document.getElementById('orderModal').style.display = 'none';
    document.body.style.overflow = '';
    document.querySelector('.page-wrap').inert = false;
    document.getElementById('returnSection').hidden = true;
    const renewalFeedback = document.getElementById('renewalDecisionFeedback');
    if (renewalFeedback) renewalFeedback.textContent = '';
    selectedOrder = null;
    if (previousFocus?.isConnected && previousFocus.getClientRects().length) previousFocus.focus();
    else document.getElementById('toggleOrdersBoard').focus();
}

function openModal(order) {
    if (busy) return;
    previousFocus = document.activeElement;
    selectedOrder = order;
    document.getElementById('returnSection').hidden = true;
    const renewalFeedback = document.getElementById('renewalDecisionFeedback');
    if (renewalFeedback) renewalFeedback.textContent = '';
    document.getElementById('modalTitle').textContent = `Pedido #${order.id_pedido}`;
    document.getElementById('modalSubtitle').textContent = `${order.status} · solicitação em ${formatDate(order.data_pedido)}` + (order.data_devolucao
        ? ` · Devolvido em: ${formatDate(order.data_devolucao)}`
        : order.data_retirada ? ` · Devolução até: ${formatDate(order.data_prevista_devolucao)}`
        : order.data_limite_retirada ? ` · Retirar até: ${formatDate(order.data_limite_retirada)}` : '');
    document.getElementById('modalUserName').textContent = order.usuario_nome;
    document.getElementById('modalUserEmail').textContent = order.usuario_email || 'E-mail não informado';
    document.getElementById('modalUserRole').textContent = getUserRole(order.usuario_email);

    const justificationBox = document.getElementById('modalJustificationBox');
    const justificationText = document.getElementById('modalJustificationText');
    if (justificationBox && justificationText) {
        if (order.justificativa) {
            justificationText.textContent = order.justificativa;
            justificationBox.style.display = 'block';
        } else {
            justificationText.textContent = '';
            justificationBox.style.display = 'none';
        }
    }
    const refusalReason = document.getElementById('modalRefusalReason');
    refusalReason.textContent = order.motivo_recusa ? `Justificativa da recusa: ${order.motivo_recusa}` : '';
    refusalReason.hidden = !order.motivo_recusa;

    const itemsContainer = document.getElementById('modalItems');
    itemsContainer.replaceChildren();
    order.itens.forEach((item) => {
        const row = createElement('div', 'item-row');
        const info = createElement('div', 'item-info');
        const image = document.createElement('img');
        image.src = item.foto_produto || FALLBACK_IMAGE;
        image.alt = `Foto de ${item.nome}`;
        image.className = 'item-thumb';
        image.referrerPolicy = 'no-referrer';
        image.onerror = () => {
            image.onerror = null;
            image.src = FALLBACK_IMAGE;
        };
        const details = document.createElement('div');
        details.append(
            createElement('p', 'item-name', item.nome),
            createElement('p', 'item-meta', `Cor: ${item.cor || 'não informada'}`)
        );
        if (order.data_retirada) details.appendChild(createElement('p', 'item-meta',
            `Recebidos: ${item.qnt_devolvida || 0} · Danificados: ${item.qnt_danificada || 0} · Faltam: ${item.qnt_solicitada - (item.qnt_devolvida || 0)}`
        ));
        info.append(image, details);
        row.append(info, createElement('span', 'qty-pill', `${item.qnt_solicitada} un.`));
        itemsContainer.appendChild(row);
    });

    const actions = document.getElementById('modalActions');
    actions.replaceChildren();
    (ACTIONS_BY_STATUS[order.status] || []).forEach((config) => {
        const button = createElement('button', `modal-btn ${config.className}`, config.label);
        button.type = 'button';
        button.addEventListener('click', () => config.action === 'register_return' ? openReturnForm(order) : runAction(config.action));
        actions.appendChild(button);
    });
    actions.hidden = false;
    const log = document.getElementById('returnLogEntries');
    log.replaceChildren();
    (order.devolucoes || []).forEach((entry) => {
        const occurrence = createElement('article', 'return-occurrence');
        occurrence.appendChild(createElement('h4', null, `Recebido em ${formatDate(entry.data)}`));
        const items = createElement('ul');
        entry.itens.forEach(item => {
            const product = order.itens.find(product => String(product.id_produto) === String(item.id_produto));
            items.appendChild(createElement('li', null, `${product?.nome || `Item #${item.id_produto}`}: ${item.quantidade} recebida(s), ${item.danificada} danificada(s).`));
        });
        occurrence.appendChild(items);
        if (entry.observacao) occurrence.appendChild(createElement('p', 'return-observation', entry.observacao));
        log.appendChild(occurrence);
    });
    document.getElementById('returnLog').hidden = !order.devolucoes?.length;
    renderRenewals(order);
    document.body.style.overflow = 'hidden';
    document.querySelector('.page-wrap').inert = true;
    document.getElementById('orderModal').style.display = 'flex';
    document.getElementById('modalClose').focus();
}

function renderRenewals(order) {
    const container = document.getElementById('managedRenewals');
    container.replaceChildren();
    if (!order.renovacoes?.length) return;
    container.appendChild(createElement('h3', null, 'Renovações'));
    order.renovacoes.forEach(renewal => {
        const record = createElement('article', 'renewal-record');
        record.append(createElement('strong', null, `${renewal.status} · Prazo solicitado: ${formatDate(renewal.data_estendida)}`),
            createElement('p', null, renewal.justificativa_estendimento
                ? `Solicitada em ${formatDate(renewal.data_solicitacao)} · ${renewal.justificativa_estendimento}`
                : `Solicitada em ${formatDate(renewal.data_solicitacao)}`));
        if (renewal.motivo_recusa) record.appendChild(createElement('p', null, `Motivo: ${renewal.motivo_recusa}`));
        if (renewal.status === 'Pendente' && order.status === 'Retirado') {
            const form = document.createElement('form');
            const label = createElement('label', null, 'Motivo da negativa (obrigatório ao negar)');
            const reason = document.createElement('textarea');
            reason.maxLength = 1000;
            reason.rows = 2;
            reason.required = true;
            label.appendChild(reason);
            const actions = createElement('div', 'modal-actions');
            const approve = createElement('button', 'modal-btn btn-approve', 'Aprovar renovação');
            approve.type = 'button';
            const deny = createElement('button', 'modal-btn btn-deny', 'Negar renovação');
            deny.type = 'submit';
            approve.addEventListener('click', () => runRenewalDecision(order, renewal, true));
            form.addEventListener('submit', event => {
                event.preventDefault();
                runRenewalDecision(order, renewal, false, reason.value);
            });
            actions.append(approve, deny);
            form.append(label, actions);
            record.appendChild(form);
        }
        container.appendChild(record);
    });
}

async function runRenewalDecision(order, renewal, approved, reason) {
    if (busy) return;
    busy = true;
    document.querySelectorAll('#managedRenewals button').forEach(button => { button.disabled = true; });
    const feedback = document.getElementById('renewalDecisionFeedback');
    feedback.textContent = '';
    try {
        const updated = await decidirRenovacao(order.id_pedido, renewal.id_renovacao, approved, reason);
        await loadOrders();
        busy = false;
        renderOrders({ revealId: order.id_pedido });
        openModal(updated);
        previousFocus = findOrderCard(order);
        feedback.textContent = approved ? 'Renovação aprovada. O novo prazo já está em vigor.' : 'Renovação negada. O prazo anterior foi mantido.';
    } catch (error) {
        feedback.textContent = error.message || 'Não foi possível analisar a renovação.';
    } finally {
        busy = false;
        document.querySelectorAll('#managedRenewals button').forEach(button => { button.disabled = false; });
    }
}

function openReturnForm(order) {
    if (busy) return;
    const container = document.getElementById('returnItems');
    container.replaceChildren();
    order.itens.forEach(item => {
        const pending = item.qnt_solicitada - (item.qnt_devolvida || 0);
        if (pending <= 0) return;
        const row = createElement('div', 'return-item');
        row.dataset.productId = item.id_produto;
        row.dataset.expectedReturned = item.qnt_devolvida || 0;
        row.append(
            createElement('h4', null, item.nome),
            createElement('p', 'return-help', `${pending} unidade(s) a receber. Já recebidas: ${item.qnt_devolvida || 0}; danificadas: ${item.qnt_danificada || 0}.`)
        );
        const fields = createElement('div', 'return-fields');
        [['quantity', 'Recebidas agora', pending], ['damagedQuantity', 'Danificadas dentre as recebidas', 0]].forEach(([name, text, max]) => {
            const label = createElement('label', null, text);
            const input = createElement('input');
            input.type = 'number';
            input.name = name;
            input.min = '0';
            input.max = String(max);
            input.step = '1';
            input.value = '0';
            input.inputMode = 'numeric';
            input.required = true;
            input.setAttribute('aria-label', `${text}: ${item.nome}`);
            label.appendChild(input);
            fields.appendChild(label);
        });
        row.appendChild(fields);
        container.appendChild(row);
    });
    document.getElementById('returnNotes').value = '';
    document.getElementById('returnSection').hidden = false;
    document.getElementById('modalActions').hidden = true;
    updateReturnForm();
    container.querySelector('input')?.focus();
    document.getElementById('returnSection').scrollIntoView({ block: 'start' });
}

function getReturnItems() {
    return [...document.querySelectorAll('#returnItems .return-item')].map(row => ({
        productId: Number(row.dataset.productId),
        expectedReturned: Number(row.dataset.expectedReturned),
        quantity: Number(row.querySelector('[name="quantity"]').value),
        damagedQuantity: Number(row.querySelector('[name="damagedQuantity"]').value)
    }));
}

function updateReturnForm() {
    document.querySelectorAll('#returnItems .return-item').forEach(row => {
        row.querySelector('[name="damagedQuantity"]').max = row.querySelector('[name="quantity"]').value || '0';
    });
    const items = getReturnItems();
    const received = items.reduce((total, item) => total + item.quantity, 0);
    const damaged = items.reduce((total, item) => total + item.damagedQuantity, 0);
    const valid = document.getElementById('returnForm').checkValidity();
    document.getElementById('confirmReturn').disabled = busy || received <= 0 || !valid;
    document.getElementById('returnSummary').textContent = !valid
        ? 'Confira as quantidades: use números inteiros dentro dos limites informados; as danificadas devem fazer parte das recebidas.'
        : received > 0 ? `${received} unidade(s) recebida(s), ${damaged} danificada(s). ${received - damaged} voltará(ão) ao estoque disponível. O pedido permanece em Retirado enquanto houver itens faltantes.`
            : 'Informe ao menos uma unidade recebida para confirmar a devolução.';
}

async function runAction(action, order = selectedOrder) {
    if (!order || busy) return;

    let reason = null;
    if (action === 'deny') {
        reason = prompt('Informe a justificativa obrigatória para negar o pedido:');
        if (reason === null) return;
        reason = reason.trim();
        if (!reason) {
            alert('Informe uma justificativa para negar o pedido.');
            return;
        }
    } else if (action !== 'register_return' && !confirm('Confirma esta mudança de status?')) {
        return;
    }

    busy = true;
    let updated = false;
    document.getElementById('ordersGrid').setAttribute('aria-busy', 'true');
    document.getElementById('historyGrid').setAttribute('aria-busy', 'true');
    document.querySelectorAll('#modalActions button').forEach(button => { button.disabled = true; });
    const cancelReturn = document.getElementById('cancelReturn');
    if (cancelReturn) cancelReturn.disabled = true;
    if (action === 'register_return') document.getElementById('confirmReturn').disabled = true;
    try {
        await transitionPedido(order.id_pedido, action, reason,
            action === 'register_return' ? getReturnItems().filter(item => item.quantity > 0) : undefined,
            action === 'register_return' ? document.getElementById('returnNotes').value.trim() : undefined
        );
        closeModal({ force: true });
        await loadOrders();
        updated = true;
        if (TERMINAL_STATUSES.has(orders.find(item => item.id_pedido === order.id_pedido)?.status)) {
            document.getElementById('ordersHistory').open = true;
            document.getElementById('historyPeriod').value = 'all';
            document.getElementById('historyStatus').value = 'all';
        }
    } catch (error) {
        alert(error.message || 'Não foi possível atualizar o pedido.');
    } finally {
        busy = false;
        document.getElementById('ordersGrid').setAttribute('aria-busy', 'false');
        document.getElementById('historyGrid').setAttribute('aria-busy', 'false');
        document.querySelectorAll('#modalActions button').forEach(button => { button.disabled = false; });
        if (cancelReturn) cancelReturn.disabled = false;
        if (!document.getElementById('returnSection').hidden) updateReturnForm();
        renderOrders({ revealId: updated ? order.id_pedido : undefined });
        if (updated) findOrderCard(order)?.focus();
    }
}

async function runOrderBatch(transition, matchingOrders, trigger) {
    if (busy || !matchingOrders.length) return;
    const ids = matchingOrders.map(order => order.id_pedido);
    const confirmation = [`Avançar ${ids.length} pedido(s) desta etapa para “${transition.target}”?`];
    if (document.querySelector('.search-bar input').value.trim()) {
        confirmation.push('O lote inclui todos os pedidos desta etapa que correspondem à busca.');
    }
    if (transition.action === 'confirm_pickup') confirmation.push('Confirme que todos esses pedidos foram entregues aos solicitantes.');
    if (!confirm(confirmation.join('\n\n'))) return;

    const grid = document.getElementById('ordersGrid');
    const feedback = document.getElementById('orderBatchFeedback');
    busy = true;
    grid.setAttribute('aria-busy', 'true');
    grid.querySelectorAll('.batch-orders').forEach(button => { button.disabled = true; });
    feedback.textContent = `Atualizando ${ids.length} pedido(s)…`;

    let updated = 0, skipped = 0, reason = '', failure = '';
    try {
        for (let offset = 0; offset < ids.length; offset += BATCH_SIZE) {
            const result = await transitionPedidosEmLote(ids.slice(offset, offset + BATCH_SIZE), transition.action);
            updated += result.atualizados;
            skipped += result.ignorados;
            reason ||= result.motivo;
        }
    } catch (error) {
        failure = error.message || 'O processamento do lote foi interrompido.';
    }
    try {
        await loadOrders();
    } catch {
        failure += ' Recarregue a página para consultar as etapas atualizadas.';
    } finally {
        busy = false;
        renderOrders();
        grid.setAttribute('aria-busy', 'false');
    }

    feedback.textContent = [
        `${updated} pedido(s) atualizado(s).`,
        skipped ? `${skipped} pedido(s) permaneceu(ram) na situação atual. ${reason}` : '',
        failure
    ].filter(Boolean).join(' ').trim();
    if ([document.body, trigger].includes(document.activeElement)) feedback.focus();
}

async function loadOrders() {
    orders = await getPedidosGestao();
}

document.addEventListener('DOMContentLoaded', async () => {
    setupOrderLists();
    document.getElementById('toggleOrdersBoard').addEventListener('click', () => {
        setBoardExpanded(document.getElementById('ordersBoard').hidden);
    });
    document.getElementById('orderModal').addEventListener('keydown', (event) => {
        if (event.key === 'Escape') closeModal();
        if (event.key === 'Tab') {
            const buttons = [...document.querySelectorAll('#orderModal button:not(:disabled), #orderModal input, #orderModal textarea')].filter(element => element.getClientRects().length);
            const first = buttons[0], last = buttons.at(-1);
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }
    });
    document.querySelector('.search-bar input').addEventListener('input', (event) => {
        if (event.target.value.trim()) {
            setBoardExpanded(true);
            document.getElementById('ordersHistory').open = true;
        }
        renderOrders({ resetActive: true, resetHistory: true });
    });
    ['historyPeriod', 'historyStatus'].forEach(id => document.getElementById(id).addEventListener('change', () => {
        renderOrders({ resetHistory: true });
    }));
    document.getElementById('returnForm').addEventListener('input', updateReturnForm);
    document.getElementById('returnForm').addEventListener('submit', (event) => {
        event.preventDefault();
        updateReturnForm();
        if (!document.getElementById('confirmReturn').disabled) runAction('register_return');
    });
    document.getElementById('cancelReturn').addEventListener('click', () => {
        if (busy) return;
        document.getElementById('returnSection').hidden = true;
        document.getElementById('modalActions').hidden = false;
        document.querySelector('#modalActions button')?.focus();
    });
    document.getElementById('modalClose').addEventListener('click', () => closeModal());
    document.getElementById('orderModal').addEventListener('click', (event) => {
        if (event.target.id === 'orderModal') closeModal();
    });

    try {
        await loadOrders();
        window.addEventListener('chip-live-orders', () => {
            if (!busy && !isUserEditingOrModalOpen()) {
                void loadOrders().then(() => renderOrders()).catch(() => {});
            }
        });
        const id = new URLSearchParams(location.search).get('id_pedido');
        const order = id && /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id))
            ? orders.find(order => String(order.id_pedido) === id) : null;
        if (TERMINAL_STATUSES.has(order?.status)) {
            document.getElementById('ordersHistory').open = true;
            const period = document.getElementById('historyPeriod');
            if (!filterHistoryPeriod([order], period.value).length) period.value = 'all';
        }
        renderOrders({ revealId: order?.id_pedido });
        if (order) {
            openModal(order);
            previousFocus = findOrderCard(order);
        } else if (id) document.getElementById('ordersSummary').textContent = 'O pedido desta notificação não está disponível para sua conta.';
    } catch (error) {
        console.error('Erro ao carregar gestão de pedidos:', error);
        document.getElementById('ordersSummary').textContent = 'Não foi possível carregar os pedidos.';
        document.getElementById('ordersGrid').appendChild(
            createElement('p', 'empty-state orders-load-error', error.message || 'Não foi possível carregar os pedidos.')
        );
    }
});
