import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { link, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HttpError } from './errors.js';

const providers = new Map([
  ['deepseek', { label: 'DeepSeek', example: 'deepseek-flash', url: 'https://api.deepseek.com/chat/completions', options: { thinking: { type: 'disabled' } } }],
  ['qwen', { label: '千问（阿里云百炼）', example: 'qwen-plus', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions' }],
  ['doubao', { label: '豆包', example: '控制台中的模型 ID 或 ep- 接入点 ID', url: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions' }],
  ['glm', { label: '智谱 GLM', example: 'glm-5.4', url: 'https://open.bigmodel.cn/api/paas/v4/chat/completions' }],
]);
const platforms = [
  { id: 'doubao', label: '火山方舟' }, { id: 'glm', label: '智谱官方' },
  { id: 'qwen', label: '阿里云百炼' }, { id: 'deepseek', label: 'DeepSeek 官方' },
].map(item => ({ ...item, url: providers.get(item.id).url }));
const platformLabel = id => platforms.find(item => item.id === id)?.label;
const modelLabel = (id, platform) => provider(id).label + ' · ' + platformLabel(platform);

// Reserved attachment-volume name. The existing backup format accepts UUID file names.
const vaultFilename = '9f12b347-baf1-4ee6-b8f4-2fd22694c4bd';

function provider(id) {
  if (!providers.has(id)) throw new HttpError(400, '请选择支持的模型服务商。');
  return providers.get(id);
}

async function vaultKey(directory, create = false) {
  const path = join(directory, vaultFilename);
  try {
    return await readFile(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (!create) throw new HttpError(503, '模型密钥暂时无法解封，请联系管理员。');
  }
  const temporary = join(directory, randomUUID());
  await writeFile(temporary, randomBytes(32), { mode: 0o600, flag: 'wx' });
  try {
    await link(temporary, path).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    return await readFile(path);
  } finally {
    await unlink(temporary);
  }
}

export async function seal(directory, id, value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', await vaultKey(directory, true), iv);
  cipher.setAAD(Buffer.from(id));
  const bytes = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), bytes]);
}

export async function unseal(directory, id, bytes) {
  try {
    const decipher = createDecipheriv('aes-256-gcm', await vaultKey(directory), bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(id));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    throw new HttpError(503, '模型密钥暂时无法解封，请联系管理员。');
  }
}

function modelError(label, status, code) {
  const reason = String(code ?? '').toLowerCase();
  let message;
  if (status === 402 || ['accountoverdueerror','arrearage','insufficient_balance','1113'].includes(reason))
    message = '账户欠费或余额不足，请到该平台费用中心核查。';
  else if (['modelnotfound','model_not_found','1211'].includes(reason))
    message = '未找到模型，请核对该平台的模型 ID。';
  else if (reason === 'operationdenied.servicenotopen')
    message = '未开通模型服务，请在该平台开通后重试。';
  else if (status === 401 || ['authenticationerror','invalidapikey','invalid_api_key'].includes(reason))
    message = '鉴权失败，请检查 API 密钥是否有效且属于所选平台。';
  else if (status === 403)
    message = '访问受限，请检查模型授权、项目范围及 IP 白名单。';
  else if (status === 404)
    message = '未找到资源或无权访问，请检查模型 ID、接入点及授权。';
  else if (status === 429)
    message = '请求受限，请检查调用频率和模型额度。';
  else message = '调用失败，请检查请求参数和平台服务状态。';
  return new HttpError(status === 429 ? 503 : 502, label + '（HTTP ' + status + '）' + message);
}

export async function callModel(pool, directory, id, messages, { test = false, signal, vision = false } = {}) {
  provider(id);
  const { rows: [config] } = await pool.query('SELECT platform, model, credential, enabled FROM tender_models WHERE provider = $1', [id]);
  if (!config || (!test && !config.enabled)) throw new HttpError(409, '请由管理员配置并启用该模型。');
  const platform = config.platform ?? id;
  const { url, options } = provider(platform);
  const label = modelLabel(id, platform);
  const key = await unseal(directory, id, config.credential);
  const timeout = AbortSignal.timeout(test || vision ? 25000 : 115000);
  const model = vision && id === 'deepseek' && platform === 'deepseek' ? 'deepseek-flash' : config.model;
  let status, code;
  let completion;
  try {
    const response = await fetch(url, {
      method: 'POST', redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({ model, messages, stream: false, max_tokens: test || vision ? 512 : 8192, ...options }),
    });
    status = response.status;
    if (response.ok) completion = (await response.json()).choices?.[0];
    else {
      const body = await response.json().catch(() => null);
      code = body?.error?.code ?? body?.code;
    }
  } catch {
    throw new HttpError(timeout.aborted ? 504 : 502, label + (timeout.aborted ? '响应超时，请稍后重试。' : '暂时无法连接，请检查模型服务状态。'));
  }
  if (status >= 400) throw modelError(label, status, code);
  const content = typeof completion?.message?.content === 'string' ? completion.message.content.trim() : '';
  if (!content && !(test && completion?.finish_reason === 'length')) throw new HttpError(502, label + '未返回正文，请检查模型配置。');
  return { content, truncated: completion.finish_reason === 'length' };
}

export async function enabledTenderModels(pool) {
  const { rows } = await pool.query('SELECT provider, platform, model FROM tender_models WHERE enabled ORDER BY provider');
  return rows.filter(row => providers.has(row.provider)).map(row => ({ id: row.provider, model: row.model, label: modelLabel(row.provider, row.platform ?? row.provider) }));
}

export function mountTenderModels(app, { pool, transaction, audit, attachmentDir }) {
  app.get('/api/admin/tender-models', async (_req, res) => {
    const { rows } = await pool.query('SELECT provider, platform, model, enabled FROM tender_models');
    const saved = new Map(rows.map(row => [row.provider, row]));
    res.json({ platforms, items: [...providers].map(([id, { label, example }]) => ({
      id, label, example, platform: saved.get(id)?.platform ?? id, hasKey: saved.has(id), model: saved.get(id)?.model ?? '', enabled: saved.get(id)?.enabled ?? false,
    })) });
  });

  app.put('/api/admin/tender-models/:provider', async (req, res) => {
    const id = req.params.provider;
    provider(id);
    const { model, enabled, key, platform = id } = req.body ?? {};
    provider(platform);
    if (typeof model !== 'string' || !/^[a-z\d][a-z\d._:/-]{0,159}$/i.test(model) ||
        typeof enabled !== 'boolean' || (key !== undefined && (typeof key !== 'string' || !/^[!-~]{1,512}$/.test(key)))) {
      throw new HttpError(400, '请填写有效的模型 ID、启用状态和 API 密钥。');
    }
    const credential = key === undefined ? null : await seal(attachmentDir, id, key);
    await transaction(pool, async db => {
      const { rows: [previous] } = await db.query('SELECT COALESCE(platform, provider) AS platform FROM tender_models WHERE provider=$1 FOR UPDATE', [id]);
      if (previous && previous.platform !== platform && (!credential || !req.body.platform))
        throw new HttpError(400, '切换接入平台须选择目标平台并填写其 API 密钥。');
      if (credential) {
        await db.query(`INSERT INTO tender_models (provider, model, enabled, credential, platform) VALUES ($1, $2, $3, $4, $5)
          ON CONFLICT (provider) DO UPDATE SET model = EXCLUDED.model, enabled = EXCLUDED.enabled,
          credential = EXCLUDED.credential, platform = EXCLUDED.platform, updated_at = now()`, [id, model, enabled, credential, platform]);
      } else {
        const result = await db.query('UPDATE tender_models SET model = $2, enabled = $3, updated_at = now() WHERE provider = $1', [id, model, enabled]);
        if (!result.rowCount) throw new HttpError(400, '首次配置时请填写 API 密钥。');
      }
      await audit(db, req.user, 'tender-model.configure', 'tender-models', id, { model, platform, enabled, credentialChanged: Boolean(credential) });
    });
    res.json({ model, platform, enabled, hasKey: true });
  });

  app.post('/api/admin/tender-models/:provider/test', async (req, res) => {
    await callModel(pool, attachmentDir, req.params.provider, [{ role: 'user', content: '请仅回复 OK。' }], { test: true });
    res.json({ ok: true });
  });
}

