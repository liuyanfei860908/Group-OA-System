import { readFile } from 'node:fs/promises';
import { sendAvatar } from './avatar.js';
import { HttpError } from './errors.js';

export function readOrganizationAvatarChoice(body) {
  if (body?.avatarData != null) throw new HttpError(400, '组织头像只可选用系统内置建筑头像。');
  const choice = body?.avatarPreset;
  if (choice === undefined) return body?.avatarData === null ? null : undefined;
  if (choice !== null && (!Number.isInteger(choice) || choice < 1 || choice > 10)) {
    throw new HttpError(400, '请选择系统内置的建筑头像。');
  }
  return choice;
}

export async function sendOrganizationAvatar(res, choice) {
  const file = choice == null ? null : new URL('../public/avatars/building-' + String(choice).padStart(2, '0') + '.jpg', import.meta.url);
  return sendAvatar(res, file ? await readFile(file) : null);
}
