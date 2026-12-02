import {
    deleteProduto,
    getCategorias,
    getProduto,
    getProdutos,
    updateProduto
} from './api.js';

const FALLBACK_IMAGE = '/assets/electronic_components_1_1774913851066.png';

function createElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

function normalizeCategories(categories) {
    return Array.isArray(categories) ? categories : [];
}

function createItemCard(product, onEdit) {
    const card = createElement('article', 'item-card');
    const visual = createElement('div', 'item-visual');
    const image = document.createElement('img');
    image.src = product.foto_produto || FALLBACK_IMAGE;
    image.alt = product.nome;
    image.loading = 'lazy';
    image.referrerPolicy = 'no-referrer';
    image.onerror = () => {
        image.onerror = null;
        image.src = FALLBACK_IMAGE;
    };
    visual.appendChild(image);

    const details = createElement('div', 'item-data');
    details.append(
        createElement('h3', null, product.nome),
        createElement('p', 'qty-label', `Estoque: ${product.estoque_total} un.`),
        createElement('p', 'info-label', `${normalizeCategories(product.categorias).join(', ') || 'Sem categoria'} · ${product.cor || 'Sem cor'}`),
        createElement('span', `status-badge status-${String(product.status_produto).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')}`, product.status_produto)
    );

    const editButton = createElement('button', 'btn-edit-item', 'Alterar');
    editButton.type = 'button';
    editButton.dataset.productId = product.id_produto;
    editButton.addEventListener('click', () => onEdit(product.id_produto, editButton));
    details.appendChild(editButton);
    card.append(visual, details);
    return card;
}

function setImagePreview(source) {
    const preview = document.getElementById('itemImagePreview');
    preview.src = source || FALLBACK_IMAGE;
    preview.onerror = () => {
        preview.onerror = null;
        preview.src = FALLBACK_IMAGE;
    };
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
    const grid = document.getElementById('itemsGrid');
    const modal = document.getElementById('modalAlterar');
    const form = document.getElementById('editProductForm');
    const searchInput = document.getElementById('managementSearch');
    const statusFilter = document.getElementById('managementStatus');
    const categoryInput = document.getElementById('editCategoryInput');
    const categoryTags = document.getElementById('editCategoryTags');
    const categoryList = document.getElementById('editCategoryList');
    const imageInput = document.getElementById('fileInput');
    const archiveInput = document.getElementById('archiveItem');
    let categories = [];
    let activeCategories = [];
    let selectedPhoto = null;
    let debounce;
    let modalTrigger = null;
    let previousOverflow = '';

    let currentPage = 1;
    let hasMore = true;
    let isLoading = false;
    let reloadRequested = false;
    const PAGE_LIMIT = 20;

    const sentinel = document.createElement('div');
    sentinel.id = 'itemsSentinel';
    sentinel.style.gridColumn = '1 / -1';
    sentinel.style.height = '40px';
    sentinel.style.display = 'flex';
    sentinel.style.alignItems = 'center';
    sentinel.style.justifyContent = 'center';

    const observer = new IntersectionObserver((entries) => {
        if (entries[0].isIntersecting && hasMore && !isLoading) {
            loadProducts(false);
        }
    }, { rootMargin: '200px' });

    function closeModal({ restoreFocus = true } = {}) {
        modal.style.display = 'none';
        document.body.style.overflow = previousOverflow;
        form.reset();
        activeCategories = [];
        selectedPhoto = null;
        categoryTags.replaceChildren();
        if (restoreFocus) {
            if (modalTrigger?.isConnected) modalTrigger.focus({ preventScroll: true });
            else searchInput?.focus({ preventScroll: true });
        }
    }

    function restoreGridFocus(productId) {
        const target = [...grid.querySelectorAll('.btn-edit-item')]
            .find((button) => button.dataset.productId === String(productId))
            || (modalTrigger?.isConnected ? modalTrigger : null)
            || searchInput;
        target?.focus({ preventScroll: true });
    }

    function renderCategoryTags() {
        categoryTags.replaceChildren();
        activeCategories.forEach((category, index) => {
            const tag = createElement('span', 'tag-item', category);
            const remove = createElement('button', null, '×');
            remove.type = 'button';
            remove.setAttribute('aria-label', `Remover categoria ${category}`);
            remove.addEventListener('click', () => {
                activeCategories.splice(index, 1);
                renderCategoryTags();
            });
            tag.appendChild(remove);
            categoryTags.appendChild(tag);
        });
    }

    function addCategory(value) {
        const category = value.trim();
        if (!category) return;
        if (!activeCategories.some((item) => item.localeCompare(category, 'pt-BR', { sensitivity: 'accent' }) === 0)) {
            activeCategories.push(category);
            renderCategoryTags();
        }
        categoryInput.value = '';
    }

    async function loadProducts(reset = true) {
        if (isLoading) {
            if (reset) reloadRequested = true;
            return;
        }
        if (!reset && !hasMore) return;

        isLoading = true;
        reloadRequested = false;
        observer.unobserve(sentinel);
        const search = searchInput.value.trim();
        const status = statusFilter.value;
        const changed = () => reloadRequested || search !== searchInput.value.trim() || status !== statusFilter.value;

        if (reset) {
            currentPage = 1;
            hasMore = true;
            grid.replaceChildren();
        }

        sentinel.textContent = 'Carregando itens...';
        grid.appendChild(sentinel);

        try {
            const newProducts = await getProdutos({
                search,
                status,
                includeArchived: true,
                page: currentPage,
                limit: PAGE_LIMIT
            });
            if (changed()) return;

            sentinel.remove();

            hasMore = newProducts.hasMore ?? (newProducts.length === PAGE_LIMIT);
            currentPage++;

            const visible = status ? newProducts.filter(product => product.status_produto === status) : newProducts;
            grid.append(...visible.map(product => createItemCard(product, openEditModal)));
            if (hasMore) grid.append(sentinel);
            else if (!grid.childElementCount) grid.append(createElement('p', 'catalog-empty', 'Nenhum item encontrado.'));
        } catch (error) {
            if (changed()) return;
            console.error('Erro ao carregar itens:', error);
            sentinel.remove();
            if (reset) {
                grid.replaceChildren(createElement('p', 'catalog-empty catalog-error', error.message || 'Não foi possível carregar os itens.'));
            }
        } finally {
            isLoading = false;
            if (changed()) {
                clearTimeout(debounce);
                void loadProducts(true);
            } else if (hasMore && sentinel.isConnected) {
                observer.observe(sentinel);
            }
        }
    }

    async function openEditModal(id, trigger) {
        try {
            const product = await getProduto(id);
            document.getElementById('editProductId').value = product.id_produto;
            document.getElementById('editName').value = product.nome || '';
            document.getElementById('editDescription').value = product.descricao_produto || '';
            document.getElementById('editStock').value = product.estoque_total ?? 0;
            document.getElementById('editColor').value = product.cor || '';
            archiveInput.checked = product.status_produto === 'Arquivado';
            activeCategories = normalizeCategories(product.categorias);
            selectedPhoto = null;
            setImagePreview(product.foto_produto);
            renderCategoryTags();
            modalTrigger = trigger;
            previousOverflow = document.body.style.overflow;
            modal.style.display = 'flex';
            document.body.style.overflow = 'hidden';
            modal.querySelector('.modal-content').scrollTop = 0;
            document.getElementById('closeEditModal').focus({ preventScroll: true });
        } catch (error) {
            alert(error.message || 'Não foi possível abrir o item.');
        }
    }

    async function readImage(file) {
        if (!file) return null;
        if (!file.type.startsWith('image/')) throw new Error('Selecione um arquivo de imagem.');
        if (file.size > 2 * 1024 * 1024) throw new Error('A imagem deve ter no máximo 2 MB.');

        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(new Error('Não foi possível ler a imagem.'));
            reader.readAsDataURL(file);
        });
    }

    categoryInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            addCategory(categoryInput.value);
        }
    });
    categoryInput.addEventListener('change', () => addCategory(categoryInput.value));

    imageInput.addEventListener('change', async () => {
        try {
            selectedPhoto = await readImage(imageInput.files[0]);
            setImagePreview(selectedPhoto);
        } catch (error) {
            imageInput.value = '';
            alert(error.message);
        }
    });

    const deleteButton = document.getElementById('deleteItemButton');

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (activeCategories.length === 0) {
            alert('Informe ao menos uma categoria.');
            return;
        }

        const productId = document.getElementById('editProductId').value;
        const submit = form.querySelector('[type="submit"]');
        submit.disabled = true;
        deleteButton.disabled = true;
        submit.textContent = 'Salvando…';

        try {
            await updateProduto(productId, {
                nome: document.getElementById('editName').value,
                descricao_produto: document.getElementById('editDescription').value,
                estoque_total: document.getElementById('editStock').value,
                cor: document.getElementById('editColor').value,
                categorias: activeCategories,
                archived: archiveInput.checked,
                ...(selectedPhoto ? { foto_produto: selectedPhoto } : {})
            });
            closeModal({ restoreFocus: false });
            await loadProducts();
            restoreGridFocus(productId);
        } catch (error) {
            alert(error.message || 'Não foi possível atualizar o item.');
        } finally {
            submit.disabled = false;
            deleteButton.disabled = false;
            submit.textContent = 'Salvar alterações';
        }
    });

    deleteButton.addEventListener('click', async () => {
        const id = document.getElementById('editProductId').value;
        if (!window.confirm('Arquivar este item? Ele ficará oculto no catálogo público e seu histórico será preservado.')) return;

        const submit = form.querySelector('[type="submit"]');
        deleteButton.disabled = true;
        submit.disabled = true;
        try {
            await deleteProduto(id);
            closeModal({ restoreFocus: false });
            await loadProducts();
            restoreGridFocus(id);
        } catch (error) {
            alert(error.message || 'Não foi possível arquivar o item.');
        } finally {
            deleteButton.disabled = false;
            submit.disabled = false;
        }
    });

    document.getElementById('closeEditModal').addEventListener('click', () => closeModal());
    modal.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            closeModal();
        } else if (event.key === 'Tab') {
            const focusable = [...modal.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), a[href]')]
                .filter((element) => element.getClientRects().length);
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }
    });
    modal.addEventListener('click', (event) => {
        if (event.target === modal) closeModal();
    });
    searchInput.addEventListener('input', () => {
        clearTimeout(debounce);
        debounce = setTimeout(loadProducts, 250);
    });
    statusFilter.addEventListener('change', () => loadProducts());

    try {
        categories = await getCategorias();
        categories.forEach((category) => {
            const option = document.createElement('option');
            option.value = category.nome_categoria;
            categoryList.appendChild(option);
        });
        await loadProducts();
    } catch (error) {
        grid.replaceChildren(createElement('p', 'catalog-empty catalog-error', error.message || 'Não foi possível abrir o catálogo.'));
    }
});
