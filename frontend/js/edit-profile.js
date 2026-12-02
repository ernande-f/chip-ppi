import {
    getInitials,
    getProfile,
    isUserTechnical,
    updateProfile
} from './api.js';

function redirectToLogin() {
    window.location.href = '/login';
}

function applyAvatar(name) {
    const initials = getInitials(name);
    const profileAvatar = document.getElementById('profileAvatar');
    const headerAvatar = document.getElementById('headerAvatar');

    if (profileAvatar) {
        profileAvatar.textContent = initials;
    }
    if (headerAvatar) {
        headerAvatar.textContent = initials;
    }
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

    applyAvatar(profile.nome);
    return (profile.nome || '').trim();
}

document.addEventListener('DOMContentLoaded', async () => {
    const profileForm = document.getElementById('profileForm');
    const cancelEdit = document.getElementById('cancelEdit');
    const saveButton = profileForm?.querySelector('[type="submit"]');
    const nameInput = document.getElementById('profileNameInput');
    const message = document.getElementById('profileMessage');
    let savedName = null;
    let saving = false;

    function updateSaveButton() {
        saveButton.disabled = saving || savedName === null || nameInput.value.trim() === savedName;
    }

    if (cancelEdit) {
        cancelEdit.addEventListener('click', () => {
            window.location.href = '/perfil';
        });
    }

    if (profileForm) {
        nameInput.addEventListener('input', updateSaveButton);
        profileForm.addEventListener('submit', async (event) => {
            event.preventDefault();
            const name = nameInput.value.trim();
            if (saving || savedName === null || name === savedName) return;

            if (!name || name.length < 3 || name.length > 60) {
                message.textContent = 'Informe um nome válido entre 3 e 60 caracteres.';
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
                await updateProfile({ name });
                savedName = name;
                applyAvatar(name);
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
        savedName = await loadProfile();
        updateSaveButton();
    } catch (error) {
        console.error('Erro ao carregar perfil para edição:', error);
        redirectToLogin();
    }
});
