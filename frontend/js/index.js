import { isUserEditingOrModalOpen } from './live-sync.js';
import {
    addItemCarrinho,
    getCategorias,
    getInitials,
    getPedidos,
    getProdutos,
    getSession
} from './api.js';

let signedIn = false;

const FALLBACK_IMAGE = '/assets/electronic_components_1_1774913851066.png';

function createProductPhoto(product, source = product.foto_produto) {
    const imageElement = document.createElement('img');
    imageElement.alt = source ? `Foto de ${product.nome}` : '';
    imageElement.referrerPolicy = 'no-referrer';
    imageElement.addEventListener('error', () => {
        imageElement.alt = '';
        imageElement.src = FALLBACK_IMAGE;
    }, { once: true });
    imageElement.src = source || FALLBACK_IMAGE;
    return imageElement;
}

function createProductCard(product, showProductDetails) {
    const card = document.createElement('article');
    card.className = 'card item-card';

    const image = document.createElement('div');
    image.className = 'item-image';
    const imageElement = createProductPhoto(product);
    imageElement.loading = 'lazy';
    image.appendChild(imageElement);

    const info = document.createElement('div');
    info.className = 'item-info';

    const title = document.createElement('h3');
    title.textContent = product.nome;
    info.appendChild(title);

    const description = document.createElement('p');
    description.className = 'desc';
    description.textContent = product.descricao_produto;
    info.appendChild(description);

    const quantity = document.createElement('p');
    quantity.textContent = `Disponível: ${product.estoque_total} un.`;
    info.appendChild(quantity);

    const metadata = document.createElement('p');
    const categories = (Array.isArray(product.categorias) && product.categorias.join(', ')) || 'Sem categoria';
    metadata.textContent = `${categories}${product.cor ? ` · ${product.cor}` : ''}`;
    info.appendChild(metadata);

    const detailsButton = document.createElement('button');
    detailsButton.className = 'product-details-toggle';
    detailsButton.type = 'button';
    detailsButton.textContent = 'Ver detalhes';
    detailsButton.setAttribute('aria-label', `Ver detalhes de ${product.nome}`);
    detailsButton.setAttribute('aria-haspopup', 'dialog');
    detailsButton.setAttribute('aria-controls', 'productDetails');
    info.appendChild(detailsButton);

    const addButton = document.createElement('button');
    addButton.className = 'add-btn';
    addButton.type = 'button';
    addButton.title = `${signedIn ? 'Adicionar ao carrinho' : 'Entre para solicitar este item'}: ${product.nome}`;
    addButton.setAttribute('aria-label', addButton.title);
    const feedback = document.createElement('p');
    feedback.className = 'product-cart-feedback';
    feedback.setAttribute('role', 'status');
    feedback.setAttribute('aria-live', 'polite');
    feedback.setAttribute('aria-atomic', 'true');

    const detailAddButton = addButton.cloneNode();
    const detailFeedback = feedback.cloneNode();
    const detailAddLabel = signedIn ? 'Adicionar ao carrinho' : 'Entre para solicitar este item';
    const cartControls = [
        { button: addButton, status: feedback, label: '+', pendingLabel: '…' },
        { button: detailAddButton, status: detailFeedback, label: detailAddLabel, pendingLabel: 'Adicionando…' }
    ];

    function updateCartControls(message, { pending = false, added = false } = {}) {
        for (const { button, status, label, pendingLabel } of cartControls) {
            button.disabled = pending;
            button.setAttribute('aria-label', pending ? `Adicionando ao carrinho: ${product.nome}` : button.title);
            button.textContent = pending ? pendingLabel : label;
            status.textContent = message;
            if (added) {
                const cartLink = document.createElement('a');
                cartLink.href = '/pedidos';
                cartLink.textContent = 'Ver carrinho';
                status.append(' ', cartLink);
            }
        }
    }

    async function addToCart(event) {
        if (!signedIn) {
            window.location.href = '/login';
            return;
        }
        const button = event.currentTarget;
        const hadFocus = document.activeElement === button;
        updateCartControls(`Adicionando 1 unidade de ${product.nome}…`, { pending: true });

        try {
            await addItemCarrinho(product.id_produto, 1);
            window.dispatchEvent(new Event('chip-cart-updated'));
            updateCartControls(`1 unidade de ${product.nome} adicionada ao carrinho.`, { added: true });
        } catch (error) {
            updateCartControls(error.message || 'Não foi possível adicionar o item ao carrinho. Tente novamente.');
        }
        if (hadFocus && document.activeElement === document.body) button.focus();
    }

    for (const { button, label } of cartControls) {
        button.textContent = label;
        button.addEventListener('click', addToCart);
    }
    detailsButton.addEventListener('click', () => {
        showProductDetails(product, categories, detailsButton, [detailAddButton, detailFeedback]);
    });
    info.append(addButton, feedback);

    card.append(image, info);
    return card;
}

function getStatusClass(status) {
    if (status === 'Pendente') return 'yellow';
    if (status === 'Negado' || status === 'Cancelado') return 'red';
    return 'green';
}

function renderRecentOrders(container, orders) {
    container.replaceChildren();

    if (!orders || orders.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'catalog-empty';
        empty.textContent = 'Você ainda não fez nenhum pedido.';
        container.appendChild(empty);
        return;
    }

    orders.slice(0, 3).forEach((order) => {
        const card = document.createElement('a');
        card.className = 'card order-card';
        card.href = '/pedidos';

        const identifier = document.createElement('span');
        identifier.className = 'order-id';
        identifier.textContent = `Pedido #${order.id_pedido}`;

        const status = document.createElement('span');
        status.className = `status ${getStatusClass(order.status)}`;
        status.textContent = order.status;
        card.append(identifier, status);
        container.appendChild(card);
    });
}

function setupBackToTop() {
    const backToTop = document.getElementById('backToTop');
    if (!backToTop) return;

    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const updateVisibility = () => {
        const shouldShow = window.scrollY >= 400;
        if (backToTop.hidden === shouldShow) {
            backToTop.hidden = !shouldShow;
        }
    };

    updateVisibility();
    window.addEventListener('scroll', updateVisibility, { passive: true });

    backToTop.addEventListener('click', () => {
        const topTarget = document.querySelector('h1') || document.querySelector('main');
        if (topTarget) {
            if (!topTarget.hasAttribute('tabindex')) {
                topTarget.setAttribute('tabindex', '-1');
            }
            topTarget.focus({ preventScroll: true });
        }
        window.scrollTo({
            top: 0,
            behavior: motionQuery.matches ? 'auto' : 'smooth'
        });
    });
}

document.addEventListener('DOMContentLoaded', async () => {
    setupBackToTop();
    const searchInput = document.getElementById('catalogSearch');
    const categorySelect = document.getElementById('catalogCategory');
    const grid = document.getElementById('catalogGrid');
    const recentOrders = document.getElementById('recentOrders');
    const headerAvatar = document.getElementById('headerAvatar');
    const detailsDialog = document.getElementById('productDetails');
    const detailPhoto = document.getElementById('productDetailPhoto');
    const detailActions = document.getElementById('productDetailActions');
    let debounce;
    let detailsTrigger;

    detailsDialog.querySelector('.product-detail-close').addEventListener('click', () => detailsDialog.close());
    detailsDialog.addEventListener('close', () => {
        if (detailsDialog.open) return;
        detailActions.replaceChildren();
        detailPhoto.replaceChildren();
        if (!detailsTrigger.isConnected) searchInput.focus({ preventScroll: true });
    });

    function showProductDetails(product, categories, trigger, cartControls) {
        const photo = product.foto_produto?.endsWith('/foto?size=thumb')
            ? product.foto_produto.split('?')[0] : product.foto_produto;
        document.getElementById('productDetailTitle').textContent = product.nome;
        document.getElementById('productDetailDescription').textContent = product.descricao_produto || 'Sem descrição.';
        document.getElementById('productDetailStock').textContent = `${product.estoque_total} ${Number(product.estoque_total) === 1 ? 'unidade' : 'unidades'}`;
        document.getElementById('productDetailCategories').textContent = categories;
        document.getElementById('productDetailColor').textContent = product.cor || 'Não informada';
        detailPhoto.replaceChildren(createProductPhoto(product, photo));
        detailActions.replaceChildren(...cartControls);

        detailsTrigger = trigger;
        trigger.focus({ preventScroll: true });
        detailsDialog.showModal();
        detailsDialog.scrollTop = 0;
    }

    let currentPage = 1;
    let hasMore = true;
    let isLoading = false;
    let reloadRequested = false;
    const PAGE_LIMIT = 20;

    const sentinel = document.createElement('div');
    sentinel.id = 'catalogSentinel';
    sentinel.style.gridColumn = '1 / -1';
    sentinel.style.height = '40px';
    sentinel.style.display = 'flex';
    sentinel.style.alignItems = 'center';
    sentinel.style.justifyContent = 'center';

    const observer = new IntersectionObserver((entries) => {
        if (entries[0].isIntersecting && hasMore && !isLoading) {
            loadCatalog(false);
        }
    }, { rootMargin: '200px' });

    async function loadCatalog(reset = true) {
        if (isLoading) {
            if (reset) reloadRequested = true;
            return;
        }
        if (!reset && !hasMore) return;

        isLoading = true;
        reloadRequested = false;
        observer.unobserve(sentinel);
        const search = searchInput.value.trim();
        const category = categorySelect.value;
        const changed = () => reloadRequested || search !== searchInput.value.trim() || category !== categorySelect.value;

        if (reset) {
            currentPage = 1;
            hasMore = true;
            grid.replaceChildren();
        }

        sentinel.textContent = 'Carregando itens...';
        grid.appendChild(sentinel);

        try {
            const products = await getProdutos({
                search,
                category,
                availableOnly: true,
                page: currentPage,
                limit: PAGE_LIMIT
            });
            if (changed()) return;

            sentinel.remove();

            if (reset && products.length === 0) {
                const empty = document.createElement('p');
                empty.className = 'catalog-empty';
                empty.textContent = 'Nenhum item disponível corresponde à sua pesquisa.';
                grid.appendChild(empty);
                hasMore = false;
                return;
            }

            products.forEach((product) => grid.appendChild(createProductCard(product, showProductDetails)));

            hasMore = products.hasMore ?? (products.length === PAGE_LIMIT);
            currentPage++;

            if (hasMore) {
                grid.appendChild(sentinel);
            }
        } catch (error) {
            if (changed()) return;
            console.error('Erro ao carregar catálogo:', error);
            sentinel.remove();
            if (reset) {
                grid.replaceChildren();
                const message = document.createElement('p');
                message.className = 'catalog-empty catalog-error';
                message.textContent = error.message || 'Não foi possível carregar o catálogo.';
                grid.appendChild(message);
            }
        } finally {
            isLoading = false;
            if (changed()) {
                clearTimeout(debounce);
                void loadCatalog(true);
            } else if (hasMore && sentinel.isConnected) {
                observer.observe(sentinel);
            }
        }
    }

    async function loadRecentOrders(profile) {
        try {
            if (profile?.recentOrders) {
                renderRecentOrders(recentOrders, profile.recentOrders);
            } else {
                renderRecentOrders(recentOrders, await getPedidos());
            }
        } catch (error) {
            console.error('Erro ao carregar pedidos recentes:', error);
            recentOrders.replaceChildren();
            const message = document.createElement('p');
            message.className = 'catalog-empty catalog-error';
            message.textContent = 'Não foi possível carregar os pedidos recentes.';
            recentOrders.appendChild(message);
        }
    }

    searchInput.addEventListener('input', () => {
        clearTimeout(debounce);
        debounce = setTimeout(() => loadCatalog(true), 250);
    });
    categorySelect.addEventListener('change', () => loadCatalog(true));

    try {
        const [{ profile, user }, categories] = await Promise.all([getSession(), getCategorias()]);
        signedIn = Boolean(user);
        if (!signedIn) {
            document.querySelector('.orders-section').hidden = true;
            const profileLink = headerAvatar.closest('a');
            profileLink.href = '/login';
            profileLink.textContent = 'Entrar';
        }
        headerAvatar.textContent = getInitials(profile?.nome || user?.user_metadata?.name || user?.email);

        categories.forEach((category) => {
            const option = document.createElement('option');
            option.value = category.nome_categoria;
            option.textContent = category.nome_categoria;
            categorySelect.appendChild(option);
        });

        await Promise.all([loadCatalog(true), signedIn ? loadRecentOrders(profile) : Promise.resolve()]);
        window.addEventListener('chip-live-catalog', () => {
            if (!isUserEditingOrModalOpen()) void loadCatalog(true);
        });
        window.addEventListener('chip-live-orders', () => {
            if (signedIn && !isUserEditingOrModalOpen()) void loadRecentOrders(profile);
        });
    } catch (error) {
        console.error('Erro ao preparar catálogo:', error);
        grid.textContent = 'Não foi possível carregar o catálogo. Tente novamente.';
        return;
    }
});
