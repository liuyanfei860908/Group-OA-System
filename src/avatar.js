import { HttpError } from './errors.js';

const maxAvatarBytes = 128 * 1024;
const prefix = 'data:image/jpeg;base64,';

function avatarDimensions(image) {
  if (image.length < 4 || image.readUInt16BE(0) !== 0xffd8 || image.readUInt16BE(image.length - 2) !== 0xffd9) return false;
  let offset = 2;
  while (offset + 4 <= image.length && image[offset] === 0xff) {
    const marker = image[offset + 1];
    const length = image.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > image.length || marker === 0xda) return false;
    if (marker === 0xc0 || marker === 0xc2) {
      return length >= 8 && image.readUInt16BE(offset + 5) === 256 && image.readUInt16BE(offset + 7) === 256;
    }
    offset += 2 + length;
  }
  return false;
}

export function decodeAvatar(value) {
  if (value === undefined || value === null) return value;
  if (typeof value !== 'string' || value.length > prefix.length + 4 * Math.ceil(maxAvatarBytes / 3) ||
      !value.startsWith(prefix)) throw new HttpError(400, '请选择有效的头像图片。');
  const encoded = value.slice(prefix.length);
  const image = Buffer.from(encoded, 'base64');
  if (image.length > maxAvatarBytes || image.toString('base64') !== encoded || !avatarDimensions(image)) {
    throw new HttpError(400, '头像图片格式不正确，请重新选择。');
  }
  return image;
}

export function sendAvatar(res, image) {
  if (!image) throw new HttpError(404, '暂无头像。');
  res.set('Cache-Control', 'private, no-cache').type('image/jpeg').send(image);
}
