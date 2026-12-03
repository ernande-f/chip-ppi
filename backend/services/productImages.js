import sharp from 'sharp';

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const MAX_ENCODED_LENGTH = 4 * Math.ceil(MAX_PHOTO_BYTES / 3);

export function decodeProductImage(source, { legacy = false } = {}) {
    const separator = source.indexOf(',');
    const header = source.slice(0, separator).toLowerCase();
    const data = source.slice(separator + 1);
    const format = /^data:image\/(png|jpe?g|webp|gif);base64$/.exec(header)?.[1];
    if (separator < 0 || !format || (!legacy && format === 'gif')) {
        throw new Error('Envie uma imagem válida em JPG, PNG ou WebP.');
    }
    if (data.length > MAX_ENCODED_LENGTH) {
        throw new Error('A foto é muito grande. Envie uma imagem de até 5 MB.');
    }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 !== 0) {
        throw new Error('A foto está corrompida. Selecione outra imagem.');
    }

    const bytes = Buffer.from(data, 'base64');
    if (bytes.length > MAX_PHOTO_BYTES) {
        throw new Error('A foto é muito grande. Envie uma imagem de até 5 MB.');
    }
    return { bytes, format: format === 'jpg' ? 'jpeg' : format };
}

export async function webpVariant(upload, size) {
    const image = sharp(upload.bytes, { limitInputPixels: 64_000_000 });
    const info = await image.metadata();
    if (info.format !== upload.format) throw new Error('Formato da imagem inválido.');
    return image.autoOrient()
        .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .webp()
        .toBuffer();
}

export function legacyPhotoHref(source) {
    if (/^\/assets\/[a-z0-9][a-z0-9_.-]*\.(?:jpe?g|png|webp|gif)$/i.test(source)) return source;
    if (URL.canParse(source)) {
        const url = new URL(source);
        if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
    }
    return null;
}
