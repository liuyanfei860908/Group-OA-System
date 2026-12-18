import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import multer from 'multer';
import { HttpError } from './errors.js';

const downloadPage = fileURLToPath(new URL('../public/android.html', import.meta.url));
const identity = JSON.parse(await readFile(new URL('./android-app.json', import.meta.url), 'utf8'));
const run = promisify(execFile);
const maxPackageSize = 20 * 1024 * 1024;
const upload = multer({ limits: { fileSize: maxPackageSize, files: 1, fields: 1, parts: 3 } }).single('file');
const releaseFields = `version_code AS "versionCode", version_name AS "versionName", notes, sha256, size,
  published_at AS "publishedAt"`;

const releaseDir = attachmentDir => join(attachmentDir, 'android-releases');

async function latestRelease(db) {
  const { rows: [release] } = await db.query(`SELECT ${releaseFields}, stored_name AS "storedName"
    FROM android_releases ORDER BY version_code DESC LIMIT 1`);
  return release;
}

async function apkMetadata(bytes, filename) {
  if (!/\.apk$/i.test(filename) || bytes.length > maxPackageSize || bytes.length < 4 ||
      bytes.readUInt32LE(0) !== 0x04034b50) throw new HttpError(400, '请选择 20 MB 以内的 APK 文件');
  const dir = await mkdtemp(join(tmpdir(), 'moumou-apk-'));
  const path = join(dir, 'release.apk');
  try {
    await writeFile(path, bytes, { mode: 0o600 });
    const options = { timeout: 15000, maxBuffer: 1024 * 1024 };
    const { stdout: signing } = await run('apksigner', ['verify', '--print-certs', path], options);
    const certificates = [...signing.matchAll(/^Signer #\d+ certificate SHA-256 digest: ([a-f\d]{64})\s*$/gmi)];
    if (certificates.length !== 1 || certificates[0][1].toLowerCase() !== identity.certificateSha256) {
      throw new HttpError(400, 'APK 的签名与某某集团OA办公管理平台 App 的发布证书不一致');
    }
    const { stdout } = await run('aapt', ['dump', 'badging', path], options);
    const match = stdout.match(/^package: name='([^']+)' versionCode='(\d+)' versionName='([^']*)'/m);
    if (match?.[1] !== identity.packageName) throw new HttpError(400, 'APK 的应用包名与发布配置不一致');
    const versionCode = Number(match[2]);
    const versionName = match[3];
    if (versionCode < 1 || versionCode > 2147483647 || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(versionName)) {
      throw new HttpError(400, 'APK 的版本信息无效');
    }
    return { versionCode, versionName };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error.code === 'ENOENT') throw new HttpError(503, 'APK 校验工具暂不可用');
    throw new HttpError(400, '无法验证 APK，请上传完整的正式签名安装包');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function publishAndroidRelease({ pool, transaction, audit, attachmentDir, user, bytes, filename, notes }) {
  if (typeof notes !== 'string' || !notes.trim() || notes.length > 1000 || notes.includes('\0')) {
    throw new HttpError(400, '请输入 1–1000 字的发布说明');
  }
  const { versionCode, versionName } = await apkMetadata(bytes, filename);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const storedName = randomUUID() + '.apk';
  const directory = releaseDir(attachmentDir);
  const path = join(directory, storedName);
  let stored = false;
  let readyToCommit = false;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    return await transaction(pool, async db => {
      await db.query('SELECT pg_advisory_xact_lock(68104003)');
      const latest = await latestRelease(db);
      if (latest && versionCode <= latest.versionCode) throw new HttpError(409, 'APK 的版本编号必须高于当前发布版本');
      const file = await open(path, 'wx', 0o600);
      stored = true;
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
      const { rows: [release] } = await db.query(`INSERT INTO android_releases
        (version_code, version_name, notes, sha256, size, stored_name) VALUES ($1,$2,$3,$4,$5,$6)
        RETURNING ${releaseFields}`, [versionCode, versionName, notes.trim().toWellFormed(), sha256, bytes.length, storedName]);
      await audit(db, user, 'android-release.publish', 'android_releases', versionCode, { versionName, sha256 });
      readyToCommit = true;
      return release;
    });
  } catch (error) {
    if (stored && !readyToCommit) await rm(path, { force: true }).catch(() => {});
    throw error;
  }
}

export function mountAndroidDownloads(app, { pool, attachmentDir }) {
  app.get('/android', (_req, res) => res.set('Cache-Control', 'no-cache').sendFile(downloadPage));
  app.get('/api/android-release', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    const { storedName, ...release } = await latestRelease(pool) ?? {};
    res.json({ release: storedName ? release : null });
  });
  app.get('/android/download', async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    const release = await latestRelease(pool);
    if (!release) throw new HttpError(404, '安卓 App 暂未发布');
    res.type('application/vnd.android.package-archive');
    res.download(join(releaseDir(attachmentDir), release.storedName), `moumou-${release.versionName}.apk`, { cacheControl: false });
  });
}

export function mountAndroidPublishing(app, services) {
  app.get('/api/admin/android-releases', async (_req, res) => {
    const { rows: items } = await services.pool.query(`SELECT ${releaseFields} FROM android_releases ORDER BY version_code DESC`);
    res.json({ items });
  });
  app.post('/api/admin/android-releases', upload, async (req, res) => {
    if (!req.file?.size) throw new HttpError(400, '请选择 APK 安装包');
    const release = await publishAndroidRelease({ ...services, user: req.user, bytes: req.file.buffer,
      filename: req.file.originalname, notes: req.body?.notes });
    res.status(201).json(release);
  });
}
