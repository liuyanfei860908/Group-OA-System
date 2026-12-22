import express from 'express';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';
import { mountAndroidDownloads } from './android-release.js';
import { HttpError } from './errors.js';
import { mountExcel } from './excel.js';
import { checkHostDirectory, listHostDirectories } from './host-storage.js';
import { ledgerReviewNotices, mountLedger } from './ledger.js';
import { tenderProposalReviewNotice } from './tender-library.js';
import { tenderReviewNotice } from './tender-projects.js';
import { audit, bootstrapAdmin, initializeDatabase, mountPlatform, permit, transaction } from './platform.js';
import { initializeDesktopRelease, mountSoftwareVersion } from './settings.js';
import { cleanWorkflowUploads, processWorkflowTimeouts, workflowReviewNotices } from './workflows.js';
import { deliverWorkflowNotices } from './workflow-delivery.js';
import { connectorPackage, macConnector } from './connector-package.js';
import { mountReviewInbox } from './review-inbox.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const indexFile = fileURLToPath(new URL('../public/index.html', import.meta.url));
const helpDir = fileURLToPath(new URL('./help/', import.meta.url));
const uploadRoute = /^\/(?:ledger\/(?:projects|contracts|changes|invoices|payments)\/\d+\/attachments|excel\/(?:projects|contracts|changes|invoices|payments)\/precheck|contract-import\/confirm|invoice-import\/(?:preview|confirm)|input-invoices|receipts|admin\/android-releases|chat\/(?:group|branch|project|direct)\/\d+\/messages|tenders\/(?:drafts\/\d+\/bid\/(?:files|office|price\/import)|archives\/\d+\/signed|patterns|drafts\/\d+\/studio\/import|drafts\/\d+\/sources(?:\/preview)?|lots\/\d+\/files|library(?:\/certificate-preview|\/\d+\/versions\/\d+\/files|\/proposals\/\d+\/decision)?|drafts\/\d+\/materials\/[a-f0-9]{64}\/files))\/?$/i;

function requestOrigin(req) {
  const origin = req.get('Origin');
  if (origin) return origin;
  const referer = req.get('Referer');
  if (!referer) return null;
  try {
    return new URL(referer).origin;
  } catch {
    return 'invalid';
  }
}

export function createPool() {
  return new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
}

export async function workNotices(pool, user) {
  const [ledger,tender,proposals,workflows] = await Promise.all([
    ledgerReviewNotices(pool,user), tenderReviewNotice(pool,user),
    tenderProposalReviewNotice(pool,user), workflowReviewNotices(pool,user),
  ]);
  return [...ledger,...[tender,proposals].filter(Boolean),...workflows];
}

export function createApp({ pool, attachmentDir, secureCookies = false, appOrigin, trustProxy = false }) {
  const configuredOrigin = appOrigin && new URL(appOrigin).origin;
  if (secureCookies && !configuredOrigin?.startsWith('https://')) {
    throw new Error('启用安全会话 Cookie 时，请将 APP_ORIGIN 设为完整的 HTTPS 地址。');
  }

  const app = express();
  app.disable('x-powered-by');
  if (trustProxy) app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
      'Referrer-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
    });
    if (req.path === '/bid-office/frame.html') res.set({
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
      'X-Frame-Options': 'SAMEORIGIN',
    });
    if (secureCookies) res.set('Strict-Transport-Security', 'max-age=31536000');
    if (secureCookies && !req.secure && req.path !== '/api/health') throw new HttpError(403, '请通过 HTTPS 访问。');
    next();
  });

  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.path !== '/mcp' && ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();

    const origin = requestOrigin(req);
    const effectiveOrigin = configuredOrigin || `${req.protocol}://${req.get('Host')}`;
    const fetchSite = req.get('Sec-Fetch-Site');
    if ((origin && origin !== effectiveOrigin) || ['cross-site', 'same-site'].includes(fetchSite)) {
      throw new HttpError(403, '仅允许同源请求。');
    }
    if (req.method === 'POST' && (uploadRoute.test(req.path) || ['/personal-mail/send','/personal-space/files','/workflows/files','/organization/people/import'].includes(req.path)) &&
      req.is('multipart/form-data')) return next();
    const hasBody = Number(req.get('Content-Length')) > 0 || req.get('Transfer-Encoding');
    if (hasBody && !req.is('application/json')) throw new HttpError(415, '请使用 application/json 提交请求。');
    next();
  });

  app.use('/api/tenders', express.json({ limit: '12mb' }));
  const json = express.json({limit:'256kb'});
  app.use('/api', (req,res,next)=>req.path==='/mcp' ? next() : json(req,res,next));
  mountSoftwareVersion(app, pool);
  mountAndroidDownloads(app, { pool, attachmentDir });
  const auth = mountPlatform(app, { pool, workNotices, secureCookies, checkHostDirectory, listHostDirectories, attachmentDir });
  mountLedger(app, { pool, auth, permit, audit, attachmentDir });
  mountReviewInbox(app, { pool, transaction, audit });
  app.get('/api/notifications', async (req,res) => {
    res.json({ muted:req.user.notificationsMuted, reviews:await workNotices(pool,req.user) });
  });
  app.put('/api/notifications/settings', async (req,res) => {
    const muted=req.body?.muted;
    if (typeof muted!=='boolean') throw new HttpError(400,'请选择是否开启免打扰。');
    await pool.query('UPDATE users SET notifications_muted=$2 WHERE id=$1',[req.user.id,muted]);
    res.json({muted});
  });
  mountExcel(app, { pool, permit, audit });
  app.use('/api', (_req, _res, next) => next(new HttpError(404, '接口不存在。')));
  app.get('/jsqr-1.4.0.js', (_req, res) => res.sendFile(fileURLToPath(import.meta.resolve('jsqr'))));
  app.use('/help', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  }, auth, (req, _res, next) => {
    if (req.user.mustChangePassword) throw new HttpError(403, '请先修改初始密码。');
    next();
  });
  app.get('/help/oa-connector-macos.json',async (_req,res)=>{
    const {sha256,version}=await macConnector();
    res.json({sha256,version});
  });
  app.get('/help/oa-connector-macos.pkg',async (_req,res)=>{
    const {data}=await macConnector();
    if (!data) throw new HttpError(404,'暂无可下载的正式安装包。');
    res.attachment('oa-connector-macos.pkg').type('application/octet-stream').send(data);
  });
  for (const platform of ['macos','windows']) {
    const filename='oa-connector-'+platform+'.zip';
    app.get('/help/'+filename,async (_req,res)=>{
      res.attachment(filename).type('application/zip').send(await connectorPackage(platform));
    });
  }
  app.use('/help',express.static(helpDir, { index: false, dotfiles: 'deny', fallthrough: false }));
  app.use(express.static(publicDir, { index: false, dotfiles: 'deny' }));
  app.get(/.*/, (req, res, next) => {
    if (!req.accepts('html')) return next(new HttpError(404, '资源不存在。'));
    res.set('Cache-Control', 'no-cache').sendFile(indexFile);
  });
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof HttpError) return res.status(error.status).json({ error: error.message });
    if (error.code === '23505') return res.status(409).json({ error: '编号、编码或用户名已存在。' });
    if (error.code === '23503') return res.status(409).json({ error: '关联记录不存在或仍被使用。' });
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON 格式无效。' });
    if (error.status === 400) return res.status(400).json({ error: '请求格式无效。' });
    if (error.status === 413) return res.status(413).json({ error: '请求超过上传大小限制。' });
    if (error.status === 415) return res.status(415).json({ error: '请求的媒体类型或编码不受支持。' });
    if (error.status === 404) return res.status(404).json({ error: '资源不存在。' });
    console.error(error);
    res.status(500).json({ error: '服务器暂时无法完成此操作。' });
  });
  return app;
}

async function start() {
  const pool = createPool();
  pool.on('error', (error) => console.error('PostgreSQL', error.message));
  try {
    const secureCookies = process.env.COOKIE_SECURE === '1';
    const appOrigin = process.env.APP_ORIGIN;
    const trustProxy = process.env.TRUST_PROXY === '1';
    const attachmentDir = resolve(process.env.ATTACHMENT_DIR || './data/attachments');
    const port = Number(process.env.PORT || 3000);
    const host = process.env.HOST || '127.0.0.1';
    const app = createApp({ pool, attachmentDir, secureCookies, appOrigin, trustProxy });
    await mkdir(attachmentDir, { recursive: true, mode: 0o700 });
    await initializeDatabase(pool);
    await bootstrapAdmin(pool, {
      username: process.env.BOOTSTRAP_ADMIN_USERNAME,
      password: process.env.BOOTSTRAP_ADMIN_PASSWORD,
    });
    await initializeDesktopRelease(pool);
    const server = app.listen(port, host, () => console.log(`某某集团OA办公管理平台监听 ${host}:${port}`));
    let nextCleanup = Date.now() + 3600000;
    let checkingTimeouts = false;
    const timer = setInterval(async () => {
      if (checkingTimeouts) return;
      checkingTimeouts = true;
      try {
        await processWorkflowTimeouts(pool, transaction, audit);
        await deliverWorkflowNotices(pool);
        if (Date.now() >= nextCleanup) {
          await cleanWorkflowUploads(pool);
          nextCleanup = Date.now() + 3600000;
        }
      }
      catch (error) { console.error('工作流超时处理', error.message); }
      finally { checkingTimeouts = false; }
    },60000);
    timer.unref();
    server.on('error', async (error) => {
      console.error(error.message);
      process.exitCode = 1;
      await pool.end();
    });
    for (const signal of ['SIGTERM', 'SIGINT']) {
      process.once(signal, () => {
        clearInterval(timer);
        server.close(() => { void pool.end(); });
        app.emit('shutdown');
      });
    }
  } catch (error) {
    await pool.end();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
