const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export async function prepareProductPhoto(file) {
    if (!PHOTO_TYPES.has(file.type)) throw new Error('Selecione um arquivo de imagem JPG, PNG ou WebP.');
    if (file.size > MAX_PHOTO_BYTES) throw new Error('A foto deve ter no máximo 5 MB.');

    const source = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('Não foi possível ler a foto. Tente selecioná-la novamente.'));
        reader.readAsDataURL(file);
    });
    const preview = new Image();
    preview.src = source;
    try {
        await preview.decode();
    } catch {
        throw new Error('O arquivo selecionado não é uma imagem válida ou está corrompido.');
    }
    return source;
}
