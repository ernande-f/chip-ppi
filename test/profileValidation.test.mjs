import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { isUserTechnical } from '../frontend/js/api.js';

process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/test';
const {
    getAccessLevelLabel,
    normalizeDisplayName,
    processProfilePhoto,
    updateProfileByAuthUserId
} = await import('../backend/services/userProfile.js');

test('perfil identifica professor pelo domínio sem conceder acesso técnico', () => {
    const email = 'professor@IFFARROUPILHA.EDU.BR';
    const label = getAccessLevelLabel(0, email);
    assert.equal(label, 'Professor');
    assert.equal(isUserTechnical({ nivel_acesso: 0, nivel_acesso_label: label }), false);
    for (const otherEmail of [undefined, null, 'aluno@aluno.iffar.edu.br', 'usuario@example.test', 'usuario@sub.iffarroupilha.edu.br', 'usuario@iffarroupilha.edu.br.example.test']) {
        assert.equal(getAccessLevelLabel(0, otherEmail), 'Estudante');
    }
});

test('níveis técnico e administrador prevalecem sobre o domínio do perfil', () => {
    const email = 'professor@iffarroupilha.edu.br';
    for (const level of [1, 'tecnico', 'técnico']) assert.equal(getAccessLevelLabel(level, email), 'Técnico');
    for (const level of [2, 'adm', 'administrador']) assert.equal(getAccessLevelLabel(level, email), 'Administrador');
});

test('nome do perfil aceita de 3 a 60 caracteres com letras e acentos e remove espaços extras', () => {
    assert.equal(normalizeDisplayName(' Ana '), 'Ana');
    assert.equal(normalizeDisplayName('Ernande   Facco'), 'Ernande Facco');
    assert.equal(normalizeDisplayName('Ariany Maísa Barros Kovalckoski'), 'Ariany Maísa Barros Kovalckoski');
    assert.equal(normalizeDisplayName("Maria D'Ávila Silva-Santos"), "Maria D'Ávila Silva-Santos");
    assert.equal(normalizeDisplayName('a'.repeat(60)), 'a'.repeat(60));
});

test('nome inválido, com números, pipes, emojis ou símbolos é recusado antes de consultar o banco', async () => {
    for (const name of [undefined, null, {}, [], 123, '', '  ', 'ab', 'a'.repeat(61)]) {
        await assert.rejects(updateProfileByAuthUserId('profile-id', { name }), /nome válido entre 3 e 60 caracteres/);
    }
    for (const badCharsName of [
        'Ernande | Facco',
        '|||',
        'Ernande 123',
        '123456',
        'Ernande 🔥',
        '😀😀😀',
        '<script>alert</script>',
        'Ana@iffar',
        'Ana\nSilva',
        '---',
        '-Ana',
        'Ana-'
    ]) {
        await assert.rejects(
            updateProfileByAuthUserId('profile-id', { name: badCharsName }),
            /nome válido contendo apenas letras e espaços/
        );
    }
});

test('foto de perfil é convertida em WebP 320x320 e formatos inválidos são recusados', async () => {
    assert.deepEqual(await processProfilePhoto(undefined, false), { action: 'keep' });
    assert.deepEqual(await processProfilePhoto(null, false), { action: 'remove' });
    assert.deepEqual(await processProfilePhoto(undefined, true), { action: 'remove' });

    const pngBuffer = await sharp({
        create: { width: 640, height: 480, channels: 3, background: { r: 242, g: 169, b: 59 } }
    }).png().toBuffer();
    const dataUrl = `data:image/png;base64,${pngBuffer.toString('base64')}`;
    const processed = await processProfilePhoto(dataUrl, false);
    assert.equal(processed.action, 'set');
    const meta = await sharp(processed.bytes).metadata();
    assert.equal(meta.format, 'webp');
    assert.equal(meta.width, 320);
    assert.equal(meta.height, 320);

    for (const badPhoto of ['', '   ', 123, 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', 'data:text/plain;base64,YWJjZA==']) {
        await assert.rejects(
            updateProfileByAuthUserId('profile-id', { name: 'Ernande Facco', photo: badPhoto }),
            /imagem válida em JPG, PNG ou WebP/
        );
    }
    await assert.rejects(
        updateProfileByAuthUserId('profile-id', { name: 'Ernande Facco', photo: 'data:image/png;base64,YWJjZGVmZ2g=' }),
        /corrompida|Formato da imagem inválido/
    );
});
