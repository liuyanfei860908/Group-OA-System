import multer from 'multer';
import { decodeAvatar } from './avatar.js';
import { HttpError } from './errors.js';
import { validatePersonContacts } from './organization-people.js';

const pageSize = 30;
const maxFileBytes = 20 * 1024 * 1024;
const singleFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxFileBytes + 1, files: 1, fields: 0 },
}).single('file');

function upload(req, res, next) {
  singleFile(req, res, error => {
    if (error?.code === 'LIMIT_FILE_SIZE') return next(new HttpError(413, '单份文件最大 20 MB。'));
    next(error ? new HttpError(400, '请选择一份文件。') : undefined);
  });
}

function readText(value, maxLength, message, required = false) {
  const text = typeof value === 'string' ? value.trim().toWellFormed() : '';
  if ((required && !text) || text.length > maxLength || text.includes('\0')) throw new HttpError(400, message);
  return text;
}

function entryText(data) {
  const title = readText(data?.title, 120, '请填写 120 字以内的标题。', true);
  const body = readText(data?.body, 20000, '正文最多可填写 20,000 个字符。');
  return [title, body];
}

export async function savePersonalFile(pool, owner, name, content) {
  if (!content.length) throw new HttpError(400, '无法转存空文件。');
  if (content.length > maxFileBytes) throw new HttpError(413, '单份文件最大 20 MB。');
  const title = name.replace(/[\p{Cc}/\\]/gu, '').trim().slice(0, 180).toWellFormed() || '文件';
  const { rows: [saved] } = await pool.query(`INSERT INTO personal_space_items (owner_id, kind, title, document, size)
    VALUES ($1, 'files', $2, $3, $4) RETURNING id`, [owner, title, content, content.length]);
  return saved;
}

export function mountPersonalSpace(app, { pool, transaction, audit, text }) {
  const root = '/api/personal-space';
  const profile = root + '/profile';
  const profileFields = 'id, name, phone, email, avatar_jpeg IS NOT NULL AS "hasAvatar"';
  const item = root + '/:kind/:id';
  const kinds = ['files', 'notes', 'tasks'];
  const scope = 'owner_id = $1 AND kind = $2 AND id = $3';
  const notFound = () => new HttpError(404, '该条目不存在。');

  app.get(profile, async (req, res) => {
    const { rows: [person] } = await pool.query(`SELECT ${profileFields} FROM users
      WHERE id=$1 AND active AND deleted_at IS NULL`, [req.user.id]);
    if (!person) throw new HttpError(401, '账号状态已变更，请重新登录。');
    res.json(person);
  });

  app.patch(profile, async (req, res) => {
    const body = req.body ?? {};
    const fields = Object.keys(body);
    if (!fields.length || fields.some(key => !['phone', 'email', 'avatarData'].includes(key))) {
      throw new HttpError(400, '请选择需要修改的头像、手机号或邮箱。');
    }
    const { phone, email } = validatePersonContacts(body, text);
    const avatar = decodeAvatar(body.avatarData);
    const saved = await transaction(pool, async db => {
      const { rows: [person] } = await db.query(`UPDATE users SET phone=COALESCE($2, phone), email=COALESCE($3, email),
        avatar_jpeg=CASE WHEN $4 THEN $5 ELSE avatar_jpeg END
        WHERE id=$1 AND active AND deleted_at IS NULL RETURNING ${profileFields}`,
      [req.user.id, Object.hasOwn(body, 'phone') ? phone ?? '' : null,
        Object.hasOwn(body, 'email') ? email ?? '' : null, avatar !== undefined, avatar ?? null]);
      if (!person) throw new HttpError(401, '账号状态已变更，请重新登录。');
      await audit(db, req.user, 'profile.update', 'users', person.id,
        { fields: fields.map(field => field === 'avatarData' ? 'avatar' : field) });
      return person;
    });
    res.json(saved);
  });

  app.use(root + '/:kind', (req, _res, next) => {
    if (!kinds.includes(req.params.kind)) return next(new HttpError(404, '该分类不存在。'));
    next();
  });
  const key = req => {
    const { id, kind } = req.params;
    if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647) throw notFound();
    return [req.user.id, kind, Number(id)];
  };

  app.get(root + '/:kind', async (req, res) => {
    const rawPage = Number(req.query.page);
    const page = Number.isSafeInteger(rawPage) && rawPage >= 1 && rawPage <= 100000 ? rawPage : 1;
    const { rows } = await pool.query(`SELECT id, title, left(body, 160) AS excerpt, size, completed, updated_at AS "updatedAt"
      FROM personal_space_items WHERE owner_id = $1 AND kind = $2
      ORDER BY completed, updated_at DESC, id DESC LIMIT $3 OFFSET $4`,
    [req.user.id, req.params.kind, pageSize + 1, (page - 1) * pageSize]);
    res.json({ items: rows.slice(0, pageSize), page, hasMore: rows.length > pageSize });
  });

  app.post(root + '/files', upload, async (req, res) => {
    const file = req.file;
    if (!file?.size) throw new HttpError(400, '请选择一份非空文件。');
    const raw = file.originalname;
    const decoded = Buffer.from(raw, 'latin1').toString('utf8');
    const name = /^[\x00-\xff]+$/.test(raw) && !decoded.includes('\ufffd') ? decoded : raw;
    const saved = await savePersonalFile(pool, req.user.id, name, file.buffer);
    res.status(201).json(saved);
  });

  app.post(root + '/:kind', async (req, res) => {
    const [title, body] = entryText(req.body);
    const { rows: [saved] } = await pool.query(`INSERT INTO personal_space_items (owner_id, kind, title, body)
      VALUES ($1, $2, $3, $4) RETURNING id`, [req.user.id, req.params.kind, title, body]);
    res.status(201).json(saved);
  });

  app.get(root + '/:kind/:id/download', async (req, res) => {
    if (req.params.kind !== 'files') throw notFound();
    const { rows: [file] } = await pool.query(`SELECT title, document FROM personal_space_items WHERE ${scope}`, key(req));
    if (!file) throw notFound();
    res.attachment(file.title).type('application/octet-stream').send(file.document);
  });

  app.get(item, async (req, res) => {
    const { rows: [entry] } = await pool.query(`SELECT id, title, body FROM personal_space_items WHERE ${scope}`, key(req));
    if (!entry) throw notFound();
    res.json(entry);
  });

  app.put(item, async (req, res) => {
    if (req.params.kind === 'files') throw notFound();
    const values = [...key(req), ...entryText(req.body)];
    const { rowCount } = await pool.query(`UPDATE personal_space_items SET title = $4, body = $5, updated_at = now()
      WHERE ${scope}`, values);
    if (!rowCount) throw notFound();
    res.json({ ok: true });
  });

  app.patch(item, async (req, res) => {
    if (req.params.kind !== 'tasks') throw notFound();
    const completed = req.body?.completed;
    if (typeof completed !== 'boolean') throw new HttpError(400, '请选择待办状态。');
    const { rowCount } = await pool.query(`UPDATE personal_space_items SET completed = $4, updated_at = now()
      WHERE ${scope}`, [...key(req), completed]);
    if (!rowCount) throw notFound();
    res.json({ ok: true });
  });

  app.delete(item, async (req, res) => {
    const { rowCount } = await pool.query(`DELETE FROM personal_space_items WHERE ${scope}`, key(req));
    if (!rowCount) throw notFound();
    res.json({ ok: true });
  });
}
