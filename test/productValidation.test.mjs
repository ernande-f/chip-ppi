import assert from 'node:assert/strict';
import test from 'node:test';
import { TEST_PRODUCT_PHOTO } from '../scripts/fixtures/product-photo.mjs';

// A validação de entrada não precisa de um banco nem de credenciais locais.
process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/test';
const { ProductValidationError, validateProductPayload } = await import('../backend/services/productService.js');

test('valida os campos obrigatórios do cadastro de item', () => {
    assert.throws(
        () => validateProductPayload({
            nome: 'Arduino Uno',
            descricao_produto: '',
            estoque_total: 2,
            cor: 'Azul',
            foto_produto: TEST_PRODUCT_PHOTO,
            categorias: ['Placas']
        }),
        ProductValidationError
    );
});

test('aceita estoque zero e categoriza entradas duplicadas apenas uma vez', () => {
    const product = validateProductPayload({
        nome: 'Arduino Uno',
        descricao_produto: 'Placa para prototipação.',
        estoque_total: 0,
        cor: 'Azul',
        foto_produto: TEST_PRODUCT_PHOTO,
        categorias: ['Placas', 'placas', 'Componentes']
    });

    assert.equal(product.estoque_total, 0);
    assert.deepEqual(product.categorias, ['Placas', 'Componentes']);
});

test('rejeita estoque negativo e foto ausente', () => {
    assert.throws(
        () => validateProductPayload({
            nome: 'Protoboard',
            descricao_produto: 'Base para montagem de circuitos.',
            estoque_total: -1,
            cor: 'Branca',
            foto_produto: '',
            categorias: ['Componentes']
        }),
        ProductValidationError
    );
});

test('rejeita foto com base64 corrompido', () => {
    assert.throws(
        () => validateProductPayload({
            nome: 'Protoboard',
            descricao_produto: 'Base para montagem de circuitos.',
            estoque_total: 1,
            cor: 'Branca',
            foto_produto: 'data:image/png;base64,abc',
            categorias: ['Componentes']
        }),
        ProductValidationError
    );
});

test('aceita produto sem informar cor e define cor como null', () => {
    const product = validateProductPayload({
        nome: 'Sensor de Temperatura',
        descricao_produto: 'Sensor analógico LM35.',
        estoque_total: 10,
        foto_produto: TEST_PRODUCT_PHOTO,
        categorias: ['Sensores']
    });

    assert.equal(product.cor, null);
    assert.equal(product.nome, 'Sensor de Temperatura');
});
