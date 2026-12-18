import { mkdir, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpError } from './errors.js';

async function hostRequest(directory, id, method, content, endpoint) {
  const token = process.env.HOST_STORAGE_TOKEN;
  if (!token) throw new HttpError(503, '请先在部署主机启动附件存储服务。');
  const base = process.env.HOST_STORAGE_URL || 'http://127.0.0.1:17863';
  const browsing = method === 'GET' && !id;
  const url = new URL(endpoint || (browsing ? '/directories' : id ? '/files/' + id : '/directory'), base);
  let response;
  try {
    response = await fetch(url, {
      method, body: content,
      headers: { Authorization: 'Bearer ' + token, 'X-Contract-Directory': Buffer.from(directory).toString('base64url') },
      redirect: 'error', signal: AbortSignal.timeout(30000)
    });
    if (response.ok && browsing) return await response.json();
    if (response.ok && method === 'GET') return Buffer.from(await response.arrayBuffer());
  } catch {
    throw new HttpError(503, '无法连接部署主机上的附件存储服务，请检查服务和挂载盘。');
  }
  if (!response.ok) {
    if (response.status === 403) throw new HttpError(503, '附件存储服务认证失败，请核对部署配置。');
    throw new HttpError(response.status === 400 ? 400 : 503, '部署主机无法访问指定目录或原件，请检查路径、挂载状态和读写权限。');
  }
}

export const listHostDirectories = (directory = '') => hostRequest(directory, null, 'GET');
export const checkHostDirectory = directory => hostRequest(directory, null, 'POST');
export const writeHostContract = (directory, id, buffer) => hostRequest(directory, id, 'PUT', buffer);
export const readHostContract = (directory, id) => hostRequest(directory, id, 'GET');
export const removeHostContract = (directory, id) => hostRequest(directory, id, 'DELETE');

export const hostDirectoryBytes = async directory => (await hostRequest(directory, null, 'GET', undefined, '/usage')).bytes;

export async function storeTenderFiles(directory, attachmentDir, document, pdf, key) {
  const local = join(attachmentDir, 'tenders');
  if (!directory) await mkdir(local, {recursive:true, mode:0o700});
  const written = [];
  try {
    for (const [suffix, data] of [['.docx',document],['.pdf',pdf]]) {
      const name = key + suffix;
      if (directory) {
        await writeHostContract(directory, name, data);
        written.push(name);
      } else {
        const file = await open(join(local,name), 'wx', 0o600);
        written.push(name);
        try { await file.writeFile(data); await file.sync(); } finally { await file.close(); }
      }
    }
  } catch (error) {
    await Promise.allSettled(written.map(name => directory ? removeHostContract(directory,name) : unlink(join(local,name))));
    throw new HttpError(503, '标书保存失败，请检查标书存储目录、可用空间及写入权限。');
  }
}
