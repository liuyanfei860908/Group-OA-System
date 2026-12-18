import { createHash, randomBytes } from 'node:crypto';
import qrcode from 'qrcode-generator';
import { HttpError } from './errors.js';

const cookie = 'oa_qr_login';
const root = '/api/login/qr';
const lifetime = 120000;
const hash = value => createHash('sha256').update(value).digest('hex');
const randomToken = () => randomBytes(32).toString('base64url');

function browserHash(req) {
  const token = req.headers.cookie?.split(';').map(part => part.trim())
    .find(part => part.startsWith(cookie + '='))?.slice(cookie.length + 1);
  return /^[\w-]{43}$/.test(token ?? '') ? hash(token) : null;
}

function checkChallenge(value) {
  if (typeof value !== 'string' || !/^[\w-]{32}$/.test(value)) {
    throw new HttpError(400, '二维码无效，请刷新后重新扫描。');
  }
  return value;
}

export function mountQrLogin(app, { pool, transaction, cookieOptions, incrementAttempts, redeemSession, sendSession }) {
  const options = { ...cookieOptions, path: root };
  app.post(root, async (req, res) => {
    const source = req.ip ?? req.socket.remoteAddress ?? 'unknown';
    await pool.query('DELETE FROM login_throttles WHERE expires_at <= now()');
    if (await incrementAttempts(pool, hash('qr:' + source)) > 60) {
      throw new HttpError(429, '生成二维码过于频繁，请稍后再试。');
    }
    const id = randomBytes(24).toString('base64url');
    const browserToken = randomToken();
    const { rows: [challenge] } = await transaction(pool, async db => {
      await db.query('DELETE FROM qr_login_challenges WHERE expires_at <= now() OR browser_hash = $1', [browserHash(req)]);
      return db.query(`INSERT INTO qr_login_challenges (id, browser_hash, expires_at)
        VALUES ($1, $2, now() + interval '120 seconds') RETURNING expires_at AS "expiresAt"`, [id, hash(browserToken)]);
    });
    const qr = qrcode(0, 'M');
    qr.addData('moumou-login:' + id);
    qr.make();
    res.cookie(cookie, browserToken, { ...options, maxAge: lifetime }).status(201).json({
      id, image: qr.createDataURL(5, 20), expiresAt: challenge.expiresAt,
    });
  });

  app.post(root + '/redeem', async (req, res) => {
    const id = checkChallenge(req.body?.id);
    const binding = browserHash(req);
    if (!binding) throw new HttpError(404, '二维码已失效，请重新获取。');
    const result = await transaction(pool, async db => {
      const { rows: [challenge] } = await db.query(`SELECT approved_session FROM qr_login_challenges
        WHERE id = $1 AND browser_hash = $2 AND expires_at > now() FOR UPDATE`, [id, binding]);
      if (!challenge) return { expired: true };
      if (!challenge.approved_session) return { pending: true };
      const session = await redeemSession(db, req, challenge.approved_session);
      await db.query('DELETE FROM qr_login_challenges WHERE id = $1', [id]);
      return session ?? { expired: true };
    });
    if (result.pending) return res.json({ pending: true });
    res.clearCookie(cookie, options);
    if (result.expired) throw new HttpError(404, '二维码已失效，请重新获取。');
    return sendSession(res, result);
  });

  return async (req, res) => {
    const id = checkChallenge(req.body?.id);
    const changed = await pool.query(`UPDATE qr_login_challenges SET approved_session = $2
      WHERE id = $1 AND expires_at > now() AND approved_session IS NULL
      AND EXISTS (SELECT FROM sessions WHERE token_hash = $2 AND expires_at > now())`, [id, req.sessionHash]);
    if (!changed.rowCount) throw new HttpError(404, '二维码已失效或已确认，请重新扫描。');
    res.json({ ok: true });
  };
}
