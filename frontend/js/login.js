import { createContrastButton } from './accessibility.js';
import { apiRequest, formatDate } from './api.js';

document.getElementById('loginAccessibility').append(createContrastButton());

const error = new URLSearchParams(location.search).get('error');
const notice = document.getElementById('loginError');
notice.hidden = error === null;
if (error === 'network') {
    notice.textContent = 'Não foi possível conectar ao Google a tempo. Tente entrar novamente em instantes.';
}
if (error === 'blocked') {
    notice.textContent = 'Esta conta está bloqueada.';
    void showBlockNotice();
}

async function showBlockNotice() {
    const { bloqueio } = await apiRequest('/api/auth/blocked-login').catch(() => ({ bloqueio: null }));
    const lines = ['Esta conta está bloqueada.'];
    if (!bloqueio) {
        lines.push('Consulte a administração do laboratório para saber o motivo e o prazo de liberação.');
    } else {
        if (bloqueio.manual) {
            const motivo = bloqueio.motivo?.trim();
            lines.push(motivo
                ? `Motivo do bloqueio administrativo\n${motivo}`
                : 'Bloqueio administrativo. Consulte o laboratório para saber o motivo.');
        }
        if (bloqueio.ate) {
            lines.push(`Bloqueio por atraso na devolução. A penalidade termina em ${formatDate(bloqueio.ate)}.`);
        }
    }
    notice.textContent = lines.join('\n\n');
}
