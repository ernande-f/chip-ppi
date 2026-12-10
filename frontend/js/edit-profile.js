import {
    getInitials,
    getProfile,
    isUserTechnical,
    updateProfile
} from './api.js';

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const ALLOWED_PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const DISPLAY_NAME_PATTERN = /^\p{L}+(?:(?: |['’-])\p{L}+)*$/u;

function sanitizeNameLive(rawValue) {
    return rawValue
        .replace(/[^\p{L}\p{M} '’-]/gu, '')
        .replace(/ {2,}/g, ' ')
        .replace(/^ +/, '');
}

function normalizeNameValue(rawValue) {
    return String(rawValue || '')
        .normalize('NFC')
        .trim()
        .replace(/ {2,}/g, ' ');
}

function redirectToLogin() {
    window.location.href = '/login';
}

function renderHeaderAvatar(name, photoUrl) {
    const headerAvatar = document.getElementById('headerAvatar');
    if (!headerAvatar) return;
    if (photoUrl) {
        const img = document.createElement('img');
        img.src = photoUrl;
        img.alt = '';
        img.className = 'chip-avatar-img';
        img.addEventListener('error', () => {
            headerAvatar.textContent = getInitials(name);
        }, { once: true });
        headerAvatar.replaceChildren(img);
        return;
    }
    headerAvatar.textContent = getInitials(name);
}

function renderEditAvatar(name, photoSrc) {
    const initials = getInitials(name);
    const profileAvatar = document.getElementById('profileAvatar');
    const profileAvatarImg = document.getElementById('profileAvatarImg');
    const removePhotoBtn = document.getElementById('removePhotoBtn');

    if (profileAvatar) {
        profileAvatar.textContent = initials;
    }

    if (profileAvatarImg && photoSrc) {
        profileAvatarImg.onload = () => {
            profileAvatarImg.hidden = false;
            if (profileAvatar) profileAvatar.hidden = true;
            if (removePhotoBtn) removePhotoBtn.hidden = false;
        };
        profileAvatarImg.onerror = () => {
            profileAvatarImg.removeAttribute('src');
            profileAvatarImg.hidden = true;
            if (profileAvatar) profileAvatar.hidden = false;
            if (removePhotoBtn) removePhotoBtn.hidden = true;
        };
        profileAvatarImg.hidden = false;
        if (profileAvatar) profileAvatar.hidden = true;
        profileAvatarImg.src = photoSrc;
        if (removePhotoBtn) removePhotoBtn.hidden = false;
    } else {
        if (profileAvatarImg) {
            profileAvatarImg.onload = null;
            profileAvatarImg.onerror = null;
            profileAvatarImg.removeAttribute('src');
            profileAvatarImg.hidden = true;
        }
        if (profileAvatar) profileAvatar.hidden = false;
        if (removePhotoBtn) removePhotoBtn.hidden = true;
    }
}

function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            if (typeof reader.result === 'string' && reader.result.startsWith('data:image/')) {
                resolve(reader.result);
                return;
            }
            reject(new Error('Envie uma imagem válida em JPG, PNG ou WebP.'));
        };
        reader.onerror = () => reject(new Error('Não foi possível ler a imagem selecionada.'));
        reader.readAsDataURL(file);
    });
}

async function loadProfile() {
    const { profile } = await getProfile();
    const isTechnical = isUserTechnical(profile);

    const roleLabel = isTechnical
        ? (profile.nivel_acesso === 2 || String(profile.nivel_acesso).toLowerCase().includes('adm') ? 'Administrador' : (profile.nivel_acesso_label || 'Técnico'))
        : (profile.nivel_acesso_label || 'Usuário');

    const nameInput = document.getElementById('profileNameInput');
    const emailInput = document.getElementById('profileEmailInput');
    const roleSpan = document.getElementById('profileRole');

    if (nameInput) nameInput.value = profile.nome || '';
    if (emailInput) emailInput.value = profile.email || '';
    if (roleSpan) roleSpan.textContent = roleLabel;

    const fotoUrl = profile.foto_url || null;
    renderEditAvatar(profile.nome, fotoUrl);
    renderHeaderAvatar(profile.nome, fotoUrl);

    return {
        name: (profile.nome || '').trim(),
        fotoUrl
    };
}

document.addEventListener('DOMContentLoaded', async () => {
    const profileForm = document.getElementById('profileForm');
    const cancelEdit = document.getElementById('cancelEdit');
    const saveButton = profileForm?.querySelector('[type="submit"]');
    const nameInput = document.getElementById('profileNameInput');
    const message = document.getElementById('profileMessage');
    const editPhotoBtn = document.getElementById('editPhotoBtn');
    const photoInput = document.getElementById('profilePhotoInput');
    const removePhotoBtn = document.getElementById('removePhotoBtn');

    let savedName = null;
    let savedFotoUrl = null;
    let pendingPhotoDataUrl = null;
    let pendingPhotoRemoval = false;
    let saving = false;

    function currentDisplayPhoto() {
        if (pendingPhotoDataUrl) return pendingPhotoDataUrl;
        if (pendingPhotoRemoval) return null;
        return savedFotoUrl;
    }

    function hasPendingChanges() {
        if (savedName === null) return false;
        const nameChanged = normalizeNameValue(nameInput.value) !== savedName;
        const photoChanged = Boolean(pendingPhotoDataUrl) || (pendingPhotoRemoval && Boolean(savedFotoUrl));
        return nameChanged || photoChanged;
    }

    function updateSaveButton() {
        if (!saveButton) return;
        saveButton.disabled = saving || !hasPendingChanges();
    }

    if (cancelEdit) {
        cancelEdit.addEventListener('click', () => {
            window.location.href = '/perfil';
        });
    }

    if (editPhotoBtn && photoInput) {
        editPhotoBtn.addEventListener('click', () => {
            if (!saving) photoInput.click();
        });

        photoInput.addEventListener('change', async () => {
            const file = photoInput.files?.[0];
            photoInput.value = '';
            if (!file) return;

            if (!ALLOWED_PHOTO_TYPES.has(file.type)) {
                message.textContent = 'Envie uma imagem válida em JPG, PNG ou WebP.';
                editPhotoBtn.focus();
                return;
            }

            if (file.size > MAX_PHOTO_BYTES) {
                message.textContent = 'A foto é muito grande. Envie uma imagem de até 5 MB.';
                editPhotoBtn.focus();
                return;
            }

            try {
                const dataUrl = await readFileAsDataUrl(file);
                pendingPhotoDataUrl = dataUrl;
                pendingPhotoRemoval = false;
                renderEditAvatar(nameInput.value.trim() || savedName, pendingPhotoDataUrl);
                updateSaveButton();
                message.textContent = 'Foto selecionada. Clique em Salvar alterações para aplicar.';
            } catch (error) {
                message.textContent = error.message || 'Não foi possível carregar a foto selecionada.';
                editPhotoBtn.focus();
            }
        });
    }

    if (removePhotoBtn) {
        removePhotoBtn.addEventListener('click', () => {
            if (saving) return;
            const hadSavedPhoto = Boolean(savedFotoUrl);
            pendingPhotoDataUrl = null;
            pendingPhotoRemoval = hadSavedPhoto;
            renderEditAvatar(nameInput.value.trim() || savedName, null);
            updateSaveButton();
            message.textContent = hadSavedPhoto
                ? 'A foto será removida ao salvar as alterações.'
                : 'Seleção de foto descartada.';
            editPhotoBtn?.focus();
        });
    }

    if (profileForm) {
        function handleNameInput(event) {
            if (event?.isComposing) return;
            const raw = nameInput.value;
            const cleaned = sanitizeNameLive(raw);
            if (cleaned !== raw) {
                const cursor = nameInput.selectionStart ?? raw.length;
                const removedBefore = raw.slice(0, cursor).length - sanitizeNameLive(raw.slice(0, cursor)).length;
                nameInput.value = cleaned;
                const nextPos = Math.max(0, cursor - removedBefore);
                nameInput.setSelectionRange(nextPos, nextPos);
                message.textContent = 'Use apenas letras e espaços no nome.';
            } else if (message.textContent === 'Use apenas letras e espaços no nome.') {
                message.textContent = '';
            }
            if (!currentDisplayPhoto()) {
                const profileAvatar = document.getElementById('profileAvatar');
                if (profileAvatar) profileAvatar.textContent = getInitials(normalizeNameValue(nameInput.value) || savedName);
            }
            updateSaveButton();
        }

        nameInput.addEventListener('input', handleNameInput);
        nameInput.addEventListener('compositionend', handleNameInput);

        profileForm.addEventListener('submit', async (event) => {
            event.preventDefault();
            const name = normalizeNameValue(nameInput.value);
            if (saving || !hasPendingChanges()) return;

            if (!name || name.length < 3 || name.length > 60) {
                message.textContent = 'Informe um nome válido entre 3 e 60 caracteres.';
                nameInput.focus();
                return;
            }

            if (!DISPLAY_NAME_PATTERN.test(name)) {
                message.textContent = 'Informe um nome válido contendo apenas letras e espaços.';
                nameInput.focus();
                return;
            }

            saving = true;
            const focus = document.activeElement;
            saveButton.disabled = true;
            saveButton.textContent = 'Salvando…';
            profileForm.setAttribute('aria-busy', 'true');
            message.textContent = 'Salvando alterações…';
            try {
                const payload = { name };
                if (pendingPhotoDataUrl) {
                    payload.photo = pendingPhotoDataUrl;
                } else if (pendingPhotoRemoval) {
                    payload.removePhoto = true;
                }
                const response = await updateProfile(payload);
                savedName = name;
                savedFotoUrl = response?.profile?.foto_url || null;
                pendingPhotoDataUrl = null;
                pendingPhotoRemoval = false;
                renderEditAvatar(name, savedFotoUrl);
                renderHeaderAvatar(name, savedFotoUrl);
                message.textContent = 'Perfil atualizado com sucesso.';
                window.location.href = '/perfil';
            } catch (error) {
                console.error('Erro ao atualizar perfil:', error);
                message.textContent = error.message || 'Não foi possível salvar as alterações. Tente novamente.';
            } finally {
                saving = false;
                updateSaveButton();
                saveButton.textContent = 'Salvar alterações';
                profileForm.setAttribute('aria-busy', 'false');
                if (focus === saveButton && document.activeElement === document.body) saveButton.focus();
            }
        });
    }

    try {
        const loaded = await loadProfile();
        savedName = loaded.name;
        savedFotoUrl = loaded.fotoUrl;
        updateSaveButton();
    } catch (error) {
        console.error('Erro ao carregar perfil para edição:', error);
        redirectToLogin();
    }
});
