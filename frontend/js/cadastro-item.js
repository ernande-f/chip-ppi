import { createProduto, getCategorias } from './api.js';

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_DATA_URL_LENGTH = 2_800_000;
const SUPPORTED_DIRECT_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const SUPPORTED_DATA_URL_RE = /^data:image\/(png|jpe?g|webp|gif);base64,/i;
const COMPRESSION_DIMENSIONS = [1920, 1600, 1280, 1024, 800, 640];
const COMPRESSION_QUALITIES = [0.86, 0.76, 0.65, 0.52];
const COMPRESSION_FORMATS = ['image/webp', 'image/jpeg'];

function formatFileSize(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2).replace('.', ',')} MB`;
}

function formatMimeLabel(mimeType) {
    if (mimeType === 'image/webp') return 'WebP';
    if (mimeType === 'image/jpeg') return 'JPEG';
    if (mimeType === 'image/png') return 'PNG';
    if (mimeType === 'image/gif') return 'GIF';
    return 'imagem';
}

function readBlobAsDataURL(blob) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Não foi possível ler a imagem.'));
        reader.readAsDataURL(blob);
    });
}

function canvasToBlob(canvas, mimeType, quality) {
    return new Promise((resolve) => {
        canvas.toBlob((blob) => resolve(blob), mimeType, quality);
    });
}

async function decodeImageFile(file) {
    if (typeof createImageBitmap === 'function') {
        try {
            const bitmap = await createImageBitmap(file);
            if (bitmap.width > 0 && bitmap.height > 0) {
                return {
                    source: bitmap,
                    width: bitmap.width,
                    height: bitmap.height,
                    release: () => bitmap.close()
                };
            }
            bitmap.close();
        } catch {
            // Continua para o fallback via HTMLImageElement.
        }
    }

    const objectUrl = URL.createObjectURL(file);
    try {
        const img = new Image();
        img.decoding = 'async';
        await new Promise((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = () => reject(new Error('O arquivo selecionado não é uma imagem válida ou está corrompido.'));
            img.src = objectUrl;
        });

        if (!img.naturalWidth || !img.naturalHeight) {
            throw new Error('O arquivo selecionado não é uma imagem válida ou está corrompido.');
        }

        return {
            source: img,
            width: img.naturalWidth,
            height: img.naturalHeight,
            release: () => URL.revokeObjectURL(objectUrl)
        };
    } catch (error) {
        URL.revokeObjectURL(objectUrl);
        throw error;
    }
}

async function compressDecodedImage(decoded) {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) {
        throw new Error('Não foi possível processar a imagem neste navegador.');
    }

    const maxSourceDim = Math.max(decoded.width, decoded.height);
    const seenSizes = new Set();
    const targetSizes = [];

    for (const maxDim of COMPRESSION_DIMENSIONS) {
        const scale = maxSourceDim > maxDim ? maxDim / maxSourceDim : 1;
        const width = Math.max(1, Math.round(decoded.width * scale));
        const height = Math.max(1, Math.round(decoded.height * scale));
        const key = `${width}x${height}`;
        if (!seenSizes.has(key)) {
            seenSizes.add(key);
            targetSizes.push({ width, height });
        }
    }

    try {
        for (const { width, height } of targetSizes) {
            canvas.width = width;
            canvas.height = height;

            for (const mimeType of COMPRESSION_FORMATS) {
                context.clearRect(0, 0, width, height);
                if (mimeType === 'image/jpeg') {
                    context.fillStyle = '#ffffff';
                    context.fillRect(0, 0, width, height);
                }
                context.drawImage(decoded.source, 0, 0, width, height);

                for (const quality of COMPRESSION_QUALITIES) {
                    const blob = await canvasToBlob(canvas, mimeType, quality);
                    if (!blob || blob.type !== mimeType || blob.size > MAX_IMAGE_BYTES) {
                        continue;
                    }

                    const dataUrl = await readBlobAsDataURL(blob);
                    if (dataUrl.length <= MAX_DATA_URL_LENGTH && SUPPORTED_DATA_URL_RE.test(dataUrl)) {
                        return {
                            dataUrl,
                            size: blob.size,
                            mimeType: blob.type,
                            optimized: true
                        };
                    }
                }
            }
        }
    } finally {
        canvas.width = 0;
        canvas.height = 0;
    }

    throw new Error('Não foi possível otimizar a imagem para até 2 MB. Tente outra foto.');
}

async function prepareImage(file, { onOptimizing } = {}) {
    if (!file) return null;
    if (!file.type || !file.type.startsWith('image/')) {
        throw new Error('Selecione um arquivo de imagem válido (PNG, JPEG, WebP ou GIF).');
    }
    if (file.type === 'image/svg+xml') {
        throw new Error('Selecione uma foto em PNG, JPEG, WebP ou GIF.');
    }

    const decoded = await decodeImageFile(file);
    try {
        const canUseOriginal = SUPPORTED_DIRECT_TYPES.has(file.type) && file.size <= MAX_IMAGE_BYTES;
        if (canUseOriginal) {
            const dataUrl = await readBlobAsDataURL(file);
            if (dataUrl.length <= MAX_DATA_URL_LENGTH && SUPPORTED_DATA_URL_RE.test(dataUrl)) {
                return {
                    dataUrl,
                    size: file.size,
                    mimeType: file.type,
                    optimized: false
                };
            }
        }

        if (typeof onOptimizing === 'function') {
            onOptimizing();
            await new Promise((resolve) => setTimeout(resolve, 0));
        }

        return await compressDecodedImage(decoded);
    } finally {
        decoded.release();
    }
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

    function showPhotoPreview(result, file) {
        if (photoPreview) {
            photoPreview.src = result.dataUrl;
            photoPreview.alt = 'Pré-visualização da foto do item';
        }
        const fileName = file?.name || 'Imagem selecionada';
        const formatLabel = formatMimeLabel(result.mimeType);
        if (result.optimized) {
            const summary = `${formatFileSize(file.size)} → ${formatFileSize(result.size)}, ${formatLabel}`;
            if (photoPreviewName) photoPreviewName.textContent = `${fileName} · ${summary}`;
            setPhotoStatus(`Imagem otimizada automaticamente (${summary}).`);
        } else {
            const sizeLabel = formatFileSize(result.size);
            if (photoPreviewName) photoPreviewName.textContent = sizeLabel ? `${fileName} · ${sizeLabel}` : fileName;
            setPhotoStatus(sizeLabel ? `Foto selecionada: ${fileName} (${sizeLabel}).` : `Foto selecionada: ${fileName}.`);
        }
        if (photoPreviewContainer) {
            photoPreviewContainer.hidden = false;
        }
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
            const result = await prepareImage(file, {
                onOptimizing: () => {
                    if (currentReadId !== photoReadId) return;
                    clearPhotoPreview('Otimizando imagem para ficar abaixo de 2 MB…');
                }
            });
            if (currentReadId !== photoReadId) return;

            isProcessingPhoto = false;
            photo = result.dataUrl;
            showPhotoPreview(result, file);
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
