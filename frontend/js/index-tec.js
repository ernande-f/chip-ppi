import { isUserEditingOrModalOpen } from './live-sync.js';
import {
    deleteProduto,
    getCategorias,
    getProduto,
    getProdutos,
    updateProduto
} from './api.js';
import { prepareProductPhoto } from './product-photo.js';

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
    const imageStatus = document.getElementById('editPhotoStatus');
    const archiveInput = document.getElementById('archiveItem');
    const submitEdit = form.querySelector('[type="submit"]');
    const fields = {
        nome: document.getElementById('editName'),
        descricao_produto: document.getElementById('editDescription'),
        estoque_total: document.getElementById('editStock'),
        cor: document.getElementById('editColor')
    };
    let categories = [];
    let activeCategories = [];
    let initialFields;
    let initialCategories;
    let originalPhoto;
    let selectedPhoto = null;
    let photoReadId = 0;
    let readingPhoto = false;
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
        readingPhoto = false;
        photoReadId += 1;
        delete imageStatus.dataset.error;
        imageStatus.textContent = '';
        submitEdit.disabled = false;
        categoryTags.replaceChildren();
        if (restoreFocus) {
            if (modalTrigger?.isConnected) modalTrigger.focus({ preventScroll: true });
            else searchInput?.focus({ preventScroll: true });
        }
    }

    function readFields() {
        return {
            nome: fields.nome.value.trim(),
            descricao_produto: fields.descricao_produto.value.trim(),
            estoque_total: fields.estoque_total.valueAsNumber,
            cor: fields.cor.value.trim(),
            archived: archiveInput.checked
        };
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
            for (const [name, input] of Object.entries(fields)) input.value = product[name] ?? '';
            archiveInput.checked = product.status_produto === 'Arquivado';
            initialFields = readFields();
            initialCategories = normalizeCategories(product.categorias);
            activeCategories = [...initialCategories];
            originalPhoto = product.foto_produto;
            selectedPhoto = null;
            delete imageStatus.dataset.error;
            imageStatus.textContent = '';
            setImagePreview(originalPhoto);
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

    categoryInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            addCategory(categoryInput.value);
        }
    });
    categoryInput.addEventListener('change', () => addCategory(categoryInput.value));

    imageInput.addEventListener('change', async () => {
        const currentReadId = ++photoReadId;
        const file = imageInput.files[0];
        selectedPhoto = null;
        readingPhoto = Boolean(file);
        submitEdit.disabled = readingPhoto;
        setImagePreview(originalPhoto);
        delete imageStatus.dataset.error;
        imageStatus.textContent = file ? 'Lendo a foto…' : '';
        if (!file) return;

        try {
            const source = await prepareProductPhoto(file);
            if (currentReadId === photoReadId) {
                selectedPhoto = source;
                setImagePreview(selectedPhoto);
                delete imageStatus.dataset.error;
                imageStatus.textContent = `Foto selecionada: ${file.name}.`;
            }
        } catch (error) {
            if (currentReadId === photoReadId) {
                imageInput.value = '';
                imageStatus.dataset.error = 'true';
                imageStatus.textContent = error.message;
            }
        } finally {
            if (currentReadId === photoReadId) {
                readingPhoto = false;
                submitEdit.disabled = false;
            }
        }
    });

    const deleteButton = document.getElementById('deleteItemButton');

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!initialFields || readingPhoto || submitEdit.disabled) return;
        if (activeCategories.length === 0) {
            alert('Informe ao menos uma categoria.');
            return;
        }

        const changes = Object.fromEntries(Object.entries(readFields()).filter(([name, value]) => value !== initialFields[name]));
        if (Object.hasOwn(changes, 'estoque_total')) changes.estoque_anterior = initialFields.estoque_total;
        if (activeCategories.length !== initialCategories.length || activeCategories.some(category => !initialCategories.includes(category))) {
            changes.categorias = activeCategories;
        }
        if (selectedPhoto) changes.foto_produto = selectedPhoto;
        if (Object.keys(changes).length === 0) return closeModal();

        const productId = document.getElementById('editProductId').value;
        submitEdit.disabled = true;
        deleteButton.disabled = true;
        imageInput.disabled = true;
        submitEdit.textContent = 'Salvando…';

        try {
            await updateProduto(productId, changes);
            closeModal({ restoreFocus: false });
            await loadProducts();
            restoreGridFocus(productId);
        } catch (error) {
            alert(error.message || 'Não foi possível atualizar o item.');
        } finally {
            submitEdit.disabled = false;
            deleteButton.disabled = false;
            imageInput.disabled = false;
            submitEdit.textContent = 'Salvar alterações';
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
        window.addEventListener('chip-live-catalog', () => {
            if (modal.hidden && !isUserEditingOrModalOpen()) void loadProducts();
        });
    } catch (error) {
        grid.replaceChildren(createElement('p', 'catalog-empty catalog-error', error.message || 'Não foi possível abrir o catálogo.'));
    }
});
