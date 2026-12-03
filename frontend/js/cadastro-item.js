import { createProduto, getCategorias } from './api.js';
import { prepareProductPhoto } from './product-photo.js';

function formatFileSize(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2).replace('.', ',')} MB`;
}

function createTag(category, onRemove) {
    const tag = document.createElement('span');
    tag.className = 'tag-item';
    tag.textContent = category;

    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '×';
    button.setAttribute('aria-label', `Remover categoria ${category}`);
    button.addEventListener('click', onRemove);
    tag.appendChild(button);
    return tag;
}

document.addEventListener('DOMContentLoaded', async () => {
    const form = document.getElementById('formCadastro');
    const saveButton = document.getElementById('btn-salvar');
    const categoryInput = document.getElementById('categoria-input');
    const tagContainer = document.getElementById('tag-container');
    const categoryList = document.getElementById('categorias-antigas');
    const photoInput = document.getElementById('foto');
    const photoStatus = document.getElementById('fotoStatus');
    const photoPreviewContainer = document.getElementById('fotoPreviewContainer');
    const photoPreview = document.getElementById('fotoPreview');
    const photoPreviewName = document.getElementById('fotoPreviewName');
    const removePhotoButton = document.getElementById('btnRemoverFoto');
    const cancelButton = document.getElementById('cancelProductRegistration');
    let categories = [];
    let photo = '';
    let isProcessingPhoto = false;
    let photoReadId = 0;

    cancelButton.addEventListener('click', () => window.history.back());

    function updateSaveState() {
        saveButton.disabled = isProcessingPhoto || !form.checkValidity() || categories.length === 0 || !photo;
    }

    function setPhotoStatus(message = '', isError = false) {
        if (!photoStatus) return;
        photoStatus.textContent = message;
        if (isError) photoStatus.dataset.error = 'true';
        else delete photoStatus.dataset.error;
    }

    function clearPhotoPreview(statusMessage = '', isError = false) {
        if (photoPreview) {
            photoPreview.removeAttribute('src');
        }
        if (photoPreviewName) {
            photoPreviewName.textContent = '';
        }
        if (photoPreviewContainer) {
            photoPreviewContainer.hidden = true;
        }
        setPhotoStatus(statusMessage, isError);
    }

    function showPhotoPreview(source, file) {
        if (photoPreview) photoPreview.src = source;
        const sizeLabel = formatFileSize(file.size);
        if (photoPreviewName) photoPreviewName.textContent = `${file.name} · ${sizeLabel}`;
        setPhotoStatus(`Foto selecionada: ${file.name} (${sizeLabel}).`);
        if (photoPreviewContainer) photoPreviewContainer.hidden = false;
    }

    function renderTags() {
        tagContainer.replaceChildren();
        categories.forEach((category, index) => {
            tagContainer.appendChild(createTag(category, () => {
                categories.splice(index, 1);
                renderTags();
            }));
        });
        updateSaveState();
    }

    function addCategory(value) {
        const category = value.trim();
        if (!category) return;

        if (!categories.some((item) => item.localeCompare(category, 'pt-BR', { sensitivity: 'accent' }) === 0)) {
            categories.push(category);
            renderTags();
        }
        categoryInput.value = '';
    }

    categoryInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            addCategory(categoryInput.value);
        }
    });
    categoryInput.addEventListener('change', () => addCategory(categoryInput.value));
    form.querySelectorAll('input, textarea').forEach((input) => input.addEventListener('input', updateSaveState));

    removePhotoButton?.addEventListener('click', () => {
        photoReadId += 1;
        isProcessingPhoto = false;
        photo = '';
        photoInput.value = '';
        clearPhotoPreview('Foto removida. Nenhuma foto selecionada.');
        updateSaveState();
        photoInput.focus();
    });

    photoPreview?.addEventListener('error', () => {
        if (!photoPreview.getAttribute('src')) return;
        photo = '';
        photoInput.value = '';
        clearPhotoPreview('Não foi possível exibir a pré-visualização da imagem.', true);
        updateSaveState();
    });

    photoInput.addEventListener('change', async () => {
        const currentReadId = ++photoReadId;
        const file = photoInput.files[0];

        if (!file) {
            isProcessingPhoto = false;
            photo = '';
            clearPhotoPreview('Nenhuma foto selecionada.');
            updateSaveState();
            return;
        }

        isProcessingPhoto = true;
        photo = '';
        updateSaveState();

        try {
            const prepared = await prepareProductPhoto(file);
            if (currentReadId !== photoReadId) return;

            isProcessingPhoto = false;
            photo = prepared;
            showPhotoPreview(prepared, file);
        } catch (error) {
            if (currentReadId !== photoReadId) return;
            isProcessingPhoto = false;
            photo = '';
            photoInput.value = '';
            clearPhotoPreview(error.message, true);
            alert(error.message);
        }
        updateSaveState();
    });

    form.addEventListener('reset', () => {
        photoReadId += 1;
        isProcessingPhoto = false;
        photo = '';
        clearPhotoPreview();
        updateSaveState();
    });

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        updateSaveState();
        if (saveButton.disabled) return;

        saveButton.disabled = true;
        saveButton.textContent = 'Cadastrando…';

        try {
            await createProduto({
                nome: document.getElementById('nome').value,
                descricao_produto: document.getElementById('descricao').value,
                estoque_total: document.getElementById('estoque').value,
                cor: document.getElementById('cor').value,
                foto_produto: photo,
                categorias: categories
            });
            window.location.href = '/';
        } catch (error) {
            alert(error.message || 'Não foi possível cadastrar o item.');
            saveButton.textContent = 'Concluir cadastro';
            updateSaveState();
        }
    });

    try {
        const existingCategories = await getCategorias();
        existingCategories.forEach((category) => {
            const option = document.createElement('option');
            option.value = category.nome_categoria;
            categoryList.appendChild(option);
        });
    } catch (error) {
        console.warn('Não foi possível carregar categorias existentes:', error);
    }
});
