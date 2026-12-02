import assert from 'node:assert/strict';
import test from 'node:test';

import {
    ORDER_ACTION,
    ORDER_STATUS,
    OrderValidationError,
    getNextOrderStatus,
    normalizeBatchOrderIds,
    normalizeCartQuantity,
    normalizeLoanDuration,
    validatePickupDeadline,
    normalizeOrderJustification,
    validateTransitionReason
} from '../backend/services/orderRules.js';

test('aceita empréstimos de um a quinze dias', () => {
    assert.equal(normalizeLoanDuration('1'), 1);
    assert.equal(normalizeLoanDuration(15), 15);
    assert.throws(() => normalizeLoanDuration(0), /entre 1 e 15 dias/);
    assert.throws(() => normalizeLoanDuration(16), /entre 1 e 15 dias/);
    assert.throws(() => normalizeLoanDuration('abc'), /entre 1 e 15 dias/);
});

test('mantém as transições do fluxo de pedidos explícitas', () => {
    assert.equal(getNextOrderStatus(ORDER_STATUS.PENDING, ORDER_ACTION.APPROVE), ORDER_STATUS.APPROVED);
    assert.equal(getNextOrderStatus(ORDER_STATUS.APPROVED, ORDER_ACTION.START_SEPARATION), ORDER_STATUS.SEPARATING);
    assert.equal(getNextOrderStatus(ORDER_STATUS.SEPARATING, ORDER_ACTION.MARK_READY), ORDER_STATUS.READY);
    assert.equal(getNextOrderStatus(ORDER_STATUS.READY, ORDER_ACTION.CONFIRM_PICKUP), ORDER_STATUS.PICKED_UP);
    assert.equal(getNextOrderStatus(ORDER_STATUS.PICKED_UP, ORDER_ACTION.REGISTER_RETURN), ORDER_STATUS.RETURNED);
});

test('nega transições fora de ordem', () => {
    assert.throws(
        () => getNextOrderStatus(ORDER_STATUS.PENDING, ORDER_ACTION.MARK_READY),
        /não permitida/
    );
    assert.throws(
        () => getNextOrderStatus(ORDER_STATUS.RETURNED, ORDER_ACTION.APPROVE),
        /não permitida/
    );
});

test('permite negar pendente e cancelar antes da retirada', () => {
    assert.equal(getNextOrderStatus(ORDER_STATUS.PENDING, ORDER_ACTION.DENY), ORDER_STATUS.DENIED);
    assert.equal(getNextOrderStatus(ORDER_STATUS.PENDING, ORDER_ACTION.CANCEL), ORDER_STATUS.CANCELLED);
    assert.throws(
        () => getNextOrderStatus(ORDER_STATUS.PICKED_UP, ORDER_ACTION.CANCEL),
        /não permitida/
    );
});

test('valida a quantidade do carrinho contra o estoque disponível', () => {
    assert.equal(normalizeCartQuantity('2', 5), 2);
    assert.throws(() => normalizeCartQuantity(0, 5), /quantidade válida/);
    assert.throws(() => normalizeCartQuantity(-1, 5), /quantidade válida/);
    assert.throws(() => normalizeCartQuantity(6, 5), /estoque disponível/);
});

test('exige justificativa ao negar um pedido', () => {
    assert.equal(validateTransitionReason(ORDER_ACTION.DENY, 'Item indisponível'), 'Item indisponível');
    assert.equal(validateTransitionReason(ORDER_ACTION.APPROVE, ''), null);
    assert.throws(() => validateTransitionReason(ORDER_ACTION.DENY, '  '), /justificativa/);
});

test('normaliza o motivo opcional do pedido', () => {
    assert.equal(normalizeOrderJustification(null), null);
    assert.equal(normalizeOrderJustification(undefined), null);
    assert.equal(normalizeOrderJustification('   '), null);
    assert.equal(normalizeOrderJustification('  Projeto de robótica  '), 'Projeto de robótica');
    assert.throws(() => normalizeOrderJustification(123), /texto válido/);
    assert.throws(() => normalizeOrderJustification('a'.repeat(501)), /máximo 500 caracteres/);
});



test('permite cancelamento pelo solicitante em todas as etapas anteriores à retirada', () => {
    for (const status of [ORDER_STATUS.APPROVED, ORDER_STATUS.SEPARATING, ORDER_STATUS.READY]) {
        assert.equal(getNextOrderStatus(status, ORDER_ACTION.CANCEL), ORDER_STATUS.CANCELLED);
    }
    assert.throws(() => getNextOrderStatus(ORDER_STATUS.EXPIRED, ORDER_ACTION.CANCEL), /não permitida/);
    assert.throws(() => getNextOrderStatus(ORDER_STATUS.READY, 'expire'), /não permitida/);
});

test('retirada tem dez dias corridos desde a aprovação, incluindo a data limite', () => {
    for (const [approved, deadline] of [
        ['2026-10-21', '2026-10-31'],
        ['2026-12-25', '2027-01-04'],
        ['2028-02-20', '2028-03-01']
    ]) {
        assert.doesNotThrow(() => validatePickupDeadline(approved, approved));
        assert.doesNotThrow(() => validatePickupDeadline(approved, deadline));
        const nextDay = new Date(Date.parse(deadline) + 86_400_000).toISOString().slice(0, 10);
        assert.throws(() => validatePickupDeadline(approved, nextDay), /expirou/);
    }
    assert.throws(() => validatePickupDeadline(null, '2026-10-21'), error => error instanceof OrderValidationError && /data de aprovação/.test(error.message));
    assert.throws(() => validatePickupDeadline(undefined, '2026-10-21'), error => error instanceof OrderValidationError && /data de aprovação/.test(error.message));
    assert.throws(() => validatePickupDeadline('', '2026-10-21'), error => error instanceof OrderValidationError && /data de aprovação/.test(error.message));
});

test('normaliza e deduplica IDs válidos de pedidos em lote até o limite de 100', () => {
    assert.deepEqual(normalizeBatchOrderIds([1, '1', 2, '3', 2]), [1, 2, 3]);
    const hundred = Array.from({ length: 100 }, (_, index) => index + 1);
    assert.deepEqual(normalizeBatchOrderIds(hundred), hundred);
});

test('rejeita listas vazias, acima de 100 itens ou não-arrays no lote', () => {
    const invalidLists = [
        [],
        Array.from({ length: 101 }, (_, index) => index + 1),
        new Array(101).fill(1),
        null,
        undefined,
        '1',
        1,
        {},
        { 0: 1, length: 1 },
        new Set([1])
    ];
    for (const orderIds of invalidLists) {
        assert.throws(
            () => normalizeBatchOrderIds(orderIds),
            error => error instanceof OrderValidationError && /1 a 100 pedidos/.test(error.message)
        );
    }
});

test('rejeita IDs inválidos e arrays esparsos no lote', () => {
    for (const invalid of [
        ['abc'],
        [null],
        [undefined],
        [' 1 '],
        ['+1'],
        ['-1'],
        [''],
        [{}],
        [true]
    ]) {
        assert.throws(
            () => normalizeBatchOrderIds(invalid),
            error => error instanceof OrderValidationError && error.message === 'Pedido inválido no lote.'
        );
    }
    for (const invalidNumeric of [
        [-1],
        [0],
        ['0'],
        [1.5],
        [NaN],
        [Infinity],
        ['9007199254740992']
    ]) {
        assert.throws(
            () => normalizeBatchOrderIds(invalidNumeric),
            error => error instanceof OrderValidationError && error.message === 'Pedido inválido.'
        );
    }

    // eslint-disable-next-line no-sparse-arrays
    const sparseWithHole = [1, , 2];
    const deletedSlot = [1, 2];
    delete deletedSlot[0];
    for (const sparse of [new Array(2), sparseWithHole, deletedSlot]) {
        assert.throws(
            () => normalizeBatchOrderIds(sparse),
            error => error instanceof OrderValidationError && error.message === 'Pedido inválido no lote.'
        );
    }
});
