import assert from 'node:assert/strict';
import test from 'node:test';
process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/test';
const { isNotificationHref } = await import('../backend/services/notificationService.js');

test('links internos de notificações aceitam apenas rotas permitidas do sistema', () => {
    for (const valid of ['/pedidos', '/pedidos.html', '/pedidos?id_pedido=42', '/perfil', '/usuarios.html?id_usuario=7']) {
        assert.equal(isNotificationHref(valid), true, valid);
    }
    for (const invalid of ['', 'https://evil.example', '//evil.example/pedidos', '/pedidos?id_pedido=0', '/admin', null]) {
        assert.equal(isNotificationHref(invalid), false, String(invalid));
    }
});
