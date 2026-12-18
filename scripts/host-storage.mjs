import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import http from 'node:http';
import { startBackupWorker } from './backup-worker.mjs';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { constants } from 'node:fs';
import { open, opendir, realpath, stat, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, parse, sep } from 'node:path';

import { homedir } from 'node:os';

const maxBytes = 20 * 1024 * 1024;
const secret = process.env.HOST_STORAGE_TOKEN || '';
if (secret.length < 32) throw new Error('请在 .env 中设置至少 32 位随机 HOST_STORAGE_TOKEN。');
const storageRoot = process.env.HOST_STORAGE_ROOT ? await realpath(process.env.HOST_STORAGE_ROOT) : '';
if (storageRoot && storageRoot === parse(storageRoot).root) throw new Error('合同存储根目录必须是一个具体的文件夹。');
const digest = value => createHash('sha256').update(value).digest();
const expected = digest('Bearer ' + secret);
const execute = promisify(execFile);
const uuid = /^\/files\/([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}(?:\.docx|\.pdf)?)$/i;

const server = http.createServer(async (req, res) => {
  function finish(status) { res.writeHead(status).end(); }
  try {
    if (!timingSafeEqual(expected, digest(req.headers.authorization || ''))) return finish(403);
    const isCheck = req.method === 'POST' && req.url === '/directory';
    const usage = req.method === 'GET' && req.url === '/usage';
    const browsing = req.method === 'GET' && req.url === '/directories';
    const id = uuid.exec(req.url)?.[1];
    if (!usage && !isCheck && !browsing && (!id || !['GET', 'PUT', 'DELETE'].includes(req.method))) return finish(404);
    const directory = Buffer.from(req.headers['x-contract-directory'] || '', 'base64url').toString() ||
      (browsing ? storageRoot || homedir() : '');
    if (!isAbsolute(directory) || /[\x00-\x1f\x7f]/.test(directory) || directory.split(/[\\/]/).some(part => part === '..')) return finish(400);
    const root = await realpath(directory);
    if (storageRoot && root !== storageRoot && !root.startsWith(storageRoot + sep)) return finish(400);
    if (!(await stat(root)).isDirectory()) return finish(400);
    if (browsing) {
      const items = [];
      let truncated = false;
      for await (const entry of await opendir(root)) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        if (items.length >= 500) { truncated = true; break; }
        items.push(entry.name);
      }
      items.sort((a,b) => a.localeCompare(b,'zh-CN'));
      res.writeHead(200, {'Content-Type':'application/json; charset=utf-8'}).end(
        JSON.stringify({ path:root, parent:root === storageRoot ? null : dirname(root), items, truncated, root:storageRoot || undefined }));
      return;
    }
    if (root === parse(root).root) return finish(400);
    if (usage) {
      const { stdout } = await execute('du', ['-sk', root], {timeout: 10000});
      const bytes = Number.parseInt(stdout, 10) * 1024;
      if (!Number.isSafeInteger(bytes)) return finish(503);
      res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify({bytes}));
      return;
    }
    if (isCheck) {
      const probe = join(root, '.moumou-check-' + randomUUID());
      const handle = await open(probe, 'wx', 0o600);
      try { await handle.close(); } finally { await unlink(probe); }
      return finish(204);
    }
    const file = join(root, id);
    if (req.method === 'GET') {
      const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const metadata = await handle.stat();
        if (!metadata.isFile() || metadata.size > maxBytes) return finish(400);
        const data = await handle.readFile();
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(data);
      } finally { await handle.close(); }
      return;
    }
    if (req.method === 'DELETE') { await unlink(file); return finish(204); }
    const limit = id.includes('.') ? 512 * 1024 * 1024 : maxBytes;
    if (Number(req.headers['content-length']) > limit) return finish(413);
    const output = await open(file, 'wx', 0o600);
    try {
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > limit) throw new Error('文件过大');
        await output.writeFile(chunk);
      }
      await output.sync();
      await output.close();
    } catch (error) {
      await output.close().catch(() => {});
      await unlink(file).catch(() => {});
      throw error;
    }
    finish(201);
  } catch (error) {
    finish(error.code === 'ENOENT' ? 404 : error.code === 'EEXIST' ? 409 : 422);
  }
});
server.requestTimeout = 30000;
server.listen(Number(process.env.HOST_STORAGE_PORT || 17863), process.env.HOST_STORAGE_BIND || '127.0.0.1', () => {
  console.log('某某合同存储服务已启动。');
  if (process.env.BACKUP_PROJECT_DIR) startBackupWorker(process.env.BACKUP_PROJECT_DIR);
});
