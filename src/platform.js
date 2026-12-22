import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { isDeepStrictEqual } from 'node:util';
import { mountAgentAccess, mountAgentAdmin } from './agent-access.js';
import { mountGroupNews } from './group-news.js';
import { mountAndroidPublishing } from './android-release.js';
import { decodeAvatar, sendAvatar } from './avatar.js';
import { activeBranchIds, branchIds, storedBranchIds } from './branch-scope.js';
import { mountChat } from './chat.js';
import { HttpError } from './errors.js';
import { readOrganizationAvatarChoice, sendOrganizationAvatar } from './organization-avatar.js';
import { mountOrganizationDirectory, organizationAudit, requireOrganizationType } from './organization-directory.js';
import { auditDates, mountOrganizationPeople, readOrganizationPerson } from './organization-people.js';
import { mountMail } from './personal-mail.js';
import { mountPersonalSpace } from './personal-space.js';
import { mountQrLogin } from './qr-login.js';
import { dictionaryOptions, mountSettings, readSettingsMenuOrder } from './settings.js';
import { mountTenderModels } from './tender-models.js';
import { mountTenders } from './tenders.js';
import { mountThemes, readUserTheme } from './themes.js';
import { mountWorkflows, validateWorkflowAccess } from './workflows.js';
import { initializeWorkflows, mountWorkflowDefinitions, workflowCatalog } from './workflow-definitions.js';

const deriveKey = promisify(scrypt);
const sessionDuration = 12 * 60 * 60 * 1000;
const sessionCookie = 'oa_session';
const loginWindow = 15 * 60;
const usernamePattern = /^[\p{L}\p{N}._@-]+$/u;
const roleDefinitions = {
  admin: { label: '平台管理员', summary: '管理和使用全平台功能，覆盖全部分公司和业务板块', permissions: ['system.admin'], groupOnly: true },
  group_viewer: { label: '集团查看员', summary: '查看集团经营数据', permissions: ['business.read'], groupOnly: true },
  branch_viewer: { label: '分公司查看员', summary: '查看授权分公司的经营数据', permissions: ['business.read'], branchOnly: true },
  news_publisher: { label: '动态发布专员', summary: '发布和撤下集团经营视图中的动态', permissions: ['news.publish'] },
  business_export: { label: '经营数据导出', summary: '导出当前权限范围内可查看的经营数据', permissions: ['business.export'] },
  project: { label: '项目专员', summary: '维护项目、合同和变更，支持批量导入与提交复核',
    permissions: ['business.read', 'project.write', 'contract.write', 'data.import'] },
  project_delete: { label: '项目删除', summary: '删除授权范围内的项目及其合同、变更、发票和收付款', permissions: ['business.read','project.delete'] },
  contract_delete: { label: '合同删除', summary: '删除合同及其变更、发票和收付款，保留关联的对下合同', permissions: ['business.read','contract.delete'] },
  payment_delete: { label: '收付款删除', summary: '删除授权范围内的总包回款、供应商付款及关联冲销记录', permissions: ['business.read','payment.delete'] },
  invoice_delete: { label: '发票删除', summary: '删除授权范围内的发票及关联红字票', permissions: ['business.read','invoice.delete'] },
  manager: { label: '合同复核员', summary: '复核合同和变更合同', permissions: ['business.read', 'contract.review'] },
  finance_entry: { label: '财务录入员', summary: '登记发票和收付款，支持批量导入与提交复核',
    permissions: ['business.read', 'finance.write', 'data.import'] },
  finance_review: { label: '财务复核员', summary: '复核发票和收付款', permissions: ['business.read', 'finance.review'] },
  tender: { label: '标书制作员', summary: '管理负责的投标立项，制作、导出和存档本人的标书', permissions: ['tender.write','tender.project'] },
  tender_project: { label: '投标立项专员', summary: '维护立项并提交审批', permissions: ['tender.project'] },
  tender_maker: { label: '指定标书制作人', summary: '制作已分配标包的投标文件', permissions: ['tender.write'] },
  tender_review: { label: '投标立项复核员', summary: '处理组织范围内的投标立项审批', permissions: ['tender.review'] },
  tender_library: { label: '标书资料维护专员', summary: '维护与发布标书知识库资料', permissions: ['tender.library'] },
  tender_sensitive: { label: '敏感标书资料使用', summary: '配合制作或维护角色使用身份证明原件', permissions: ['tender.sensitive'] },
  workflow_manager: { label: '流程管理员', summary: '创建和维护本人负责的部门流程，查看本部门申请数据', permissions: ['workflow.manage'] },
  org_company_admin: { label: '分公司组织管理员', summary: '维护所属分公司的部门、岗位与人员档案', permissions: ['organization.company'] },
  org_department_admin: { label: '部门组织管理员', summary: '维护主属部门的人员档案', permissions: ['organization.department'] },
};
const platformPermissions = [...new Set(Object.values(roleDefinitions).flatMap(role => role.permissions))];
const passwordExpiry = "(CASE WHEN NOT u.password_never_expires THEN u.password_changed_at + interval '720 hours' END)";
const passwordColumns = `u.password_never_expires AS "passwordNeverExpires", ${passwordExpiry} AS "passwordExpiresAt"`;
const expiredPasswordMessage = '密码已到期，请联系管理员重置密码。';
const userColumns = `u.id, u.username, u.name, u.branch_id AS "branchId",
  b.name AS "branchName", u.sector_ids AS "sectorIds", u.project_ids AS "projectIds", u.active, u.must_change_password AS "mustChangePassword",
  ${storedBranchIds('u')} AS "branchIds",
  ${passwordColumns},
  u.organization_branch_id AS "organizationBranchId",
  (SELECT name FROM branches WHERE id=u.organization_branch_id) AS "organizationBranchName",
  u.primary_org_id AS "primaryOrgId", u.employment_status AS "employmentStatus",
  (SELECT name FROM org_units WHERE id=u.primary_org_id) AS "primaryOrgName",
  (SELECT kind FROM org_units WHERE id=u.primary_org_id) AS "primaryOrgKind",
  org_unit_active(u.primary_org_id) AS "organizationActive",
  u.chat_access AS "chatAccess", u.workflow_access AS "workflowAccess", u.chat_send_key AS "chatSendKey", u.notifications_muted AS "notificationsMuted", (u.avatar_jpeg IS NOT NULL) AS "hasAvatar",
  ARRAY(SELECT r.role FROM user_roles r WHERE r.user_id = u.id ORDER BY r.role) AS roles`;
const chatScopes = ['group', 'branch'];
const chatLevels = ['none', 'read', 'write'];
const organizationLock = 'SELECT pg_advisory_xact_lock(68104004)';
const organizationAvatar = 'CASE WHEN avatar_preset IS NOT NULL THEN avatar_revision END AS "avatarRevision"';
const branchOrganization = `id, code, name, active, parent_id AS "parentId", ${organizationAvatar}`;
const scryptOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const dummyHash = `scrypt:${'0'.repeat(32)}:${'0'.repeat(128)}`;

const digest = (value) => createHash('sha256').update(value).digest('hex');

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await deriveKey(password, salt, 64, scryptOptions);
  return `scrypt:${salt.toString('hex')}:${key.toString('hex')}`;
}

export async function verifyPassword(password, value) {
  if (typeof password !== 'string' || typeof value !== 'string') return false;
  const [algorithm, salt, key] = value.split(':');
  if (algorithm !== 'scrypt' || !/^[a-f0-9]{32}$/.test(salt) || !/^[a-f0-9]{128}$/.test(key)) return false;
  const actual = await deriveKey(password, Buffer.from(salt, 'hex'), 64, scryptOptions);
  return timingSafeEqual(actual, Buffer.from(key, 'hex'));
}

export async function transaction(pool, run) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await run(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

export async function initializeDatabase(pool) {
  const files = ['schema-platform.sql', 'schema-ledger.sql', 'schema-excel.sql', 'schema-chat.sql', 'schema-tenders.sql', 'schema-tender-projects.sql', 'schema-tender-workspace.sql', 'schema-tender-library.sql', 'schema-tender-finalize.sql', 'schema-bids.sql', 'schema-personal-space.sql', 'schema-workflows.sql', 'schema-organization.sql'];
  return transaction(pool, async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(68104001)');
    for (const file of files) await db.query(await readFile(new URL(file, import.meta.url), 'utf8'));
    await initializeWorkflows(db);
  });
}

function text(value, label, maxLength) {
  const cleaned = typeof value === 'string' ? value.trim().toWellFormed() : '';
  if (!cleaned || cleaned.length > maxLength || cleaned.includes('\0')) {
    throw new HttpError(400, `${label}不能为空且最多为 ${maxLength} 个字符。`);
  }
  return cleaned;
}

function normalizedUsername(value) {
  const username = text(value, '用户名', 80).normalize('NFKC').toLowerCase();
  if (username.length > 80 || !usernamePattern.test(username)) {
    throw new HttpError(400, '用户名只能包含字母、数字及 . _ @ -。');
  }
  return username;
}

function validatePassword(value) {
  if (typeof value !== 'string' || value.length > 128 || [...value].length < 8) {
    throw new HttpError(400, '密码长度须为 8–128 个字符。');
  }
  const categories = [/\p{Lu}/u, /\p{Ll}/u, /\p{Nd}/u, /[\p{P}\p{S}]/u];
  if (categories.filter(pattern => pattern.test(value)).length < 3) {
    throw new HttpError(400, '密码须包含大写字母、小写字母、数字、特殊符号中的至少三种。');
  }
  return value;
}

function identity(id) {
  const value = typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : id;
  if (!Number.isInteger(value) || value < 1 || value > 2147483647) throw new HttpError(400, '无效编号。');
  return value;
}

function activeValue(value) {
  if (typeof value !== 'boolean') throw new HttpError(400, '请选择启用状态。');
  return value;
}

async function groupOrganization(db) {
  return (await db.query(`SELECT name, ${organizationAvatar} FROM group_organization`)).rows[0];
}

async function checkBranchParent(db, id, parentId) {
  if (parentId === null) return;
  const { rows: [check] } = await db.query(`WITH RECURSIVE parents AS (
    SELECT id, parent_id FROM branches WHERE id = $1 AND deleted_at IS NULL
    UNION
    SELECT b.id, b.parent_id FROM branches b JOIN parents p ON b.id = p.parent_id
  )
  SELECT count(*) > 0 AS found, coalesce(bool_or(id = $2), false) AS cycle FROM parents`, [parentId, id]);
  if (!check.found) throw new HttpError(400, '请选择有效的上级组织。');
  if (check.cycle) throw new HttpError(409, '上级组织不能选择自身或下级组织。');
}

function effectiveChatAccess(row) {
  const fallback = row.roles.includes('admin') ? 'write' : 'none';
  return Object.fromEntries(chatScopes.map(scope => [scope, row.chatAccess?.[scope] ?? fallback]));
}

function sessionUser(row) {
  const { id, username, name, organizationBranchId, organizationBranchName, primaryOrgId, primaryOrgName, primaryOrgKind, organizationActive, sectorIds, projectIds,
    roles, mustChangePassword, passwordNeverExpires, passwordExpiresAt, hasAvatar, notificationsMuted, chatSendKey, workflowAccess } = row;
  const allowed = row.allowedBranchIds;
  const branchId = allowed?.length === 1 ? allowed[0] : null;
  const branchName = branchId === row.branchId ? row.branchName : null;
  const admin = roles.includes('admin');
  const chatAccess = effectiveChatAccess(row);
  if (admin) {
    return { id, username, name, branchId: null, branchIds: null, branchName: null, organizationBranchId, organizationBranchName, primaryOrgId, primaryOrgName, primaryOrgKind, organizationActive,
      sectorIds: null, projectIds: null, roles, permissions: platformPermissions, mustChangePassword, passwordNeverExpires, passwordExpiresAt,
      chatAccess, hasAvatar, notificationsMuted, chatSendKey, workflowAccess };
  }
  const permissions = [...new Set(roles.flatMap((role) => roleDefinitions[role].permissions))]
    .filter(permission => organizationActive || !permission.startsWith('organization.'));
  return { id, username, name, branchId, branchIds: allowed, branchName, organizationBranchId, organizationBranchName, primaryOrgId, primaryOrgName, primaryOrgKind, organizationActive,
    sectorIds, projectIds, roles, permissions, mustChangePassword, passwordNeverExpires, passwordExpiresAt,
    chatAccess, hasAvatar, notificationsMuted, chatSendKey, workflowAccess };
}

export async function eligibleReviewers(db, permission, project, excluded) {
  const roles = Object.keys(roleDefinitions).filter(key => key === 'admin' || roleDefinitions[key].permissions.includes(permission));
  const { rows } = await db.query(`SELECT u.id, u.name, u.username, u.sector_ids AS "sectorIds", u.project_ids AS "projectIds",
    ${activeBranchIds('u')} AS "allowedBranchIds",
    ARRAY(SELECT role FROM user_roles WHERE user_id=u.id) AS roles
    FROM users u WHERE u.active AND u.deleted_at IS NULL AND NOT (u.id=ANY($1::int[]))
      AND COALESCE(${passwordExpiry} > now(), true)
      AND EXISTS (SELECT FROM user_roles WHERE user_id=u.id AND role=ANY($2::text[]))
    ORDER BY u.name, u.username`, [excluded, roles]);
  return rows.filter(row => {
    const actor = sessionUser(row);
    return row.allowedBranchIds?.length !== 0 && actor.permissions.includes('business.read') &&
      (actor.branchIds == null || project.branchIds.some(id => actor.branchIds.includes(id))) &&
      (actor.sectorIds == null || actor.sectorIds.includes(project.sectorId)) &&
      (actor.projectIds == null || actor.projectIds.includes(project.id));
  }).map(({id,name,username}) => ({id,label:name + ' · ' + username}));
}

export function permit(user, permission) {
  if (!user?.permissions.includes(permission)) throw new HttpError(403, '没有执行此操作的权限。');
}

export async function audit(db, user, action, entity, entityId, details = {}, branchId = null) {
  await db.query(`INSERT INTO audit_events (actor_id, actor_name, action, entity, entity_id, branch_id, details)
    VALUES ($1, $2, $3, $4, $5, $6, $7)`, [user?.id ?? null, user?.name ?? null, action, entity,
    entityId == null ? null : String(entityId), branchId ?? user?.branchId ?? null,
    user?.agentTokenId ? { ...details, agentTokenId:user.agentTokenId } : details]);
}

async function activeAdminCount(db) {
  const result = await db.query(`SELECT count(*)::int AS count FROM users u
    JOIN user_roles r ON r.user_id = u.id AND r.role = 'admin' WHERE u.active AND u.branch_id IS NULL`);
  return result.rows[0].count;
}

// Operator console only. No HTTP route or automatic reset on startup.
export async function recoverExpiredAdmin(pool, username, current, replacement, ticket) {
  if (!/^[A-Za-z0-9_-]{3,64}$/.test(ticket ?? '') || !canVerifyPassword(current) || replacement === current)
    throw new Error('请核对工单和新旧密码');
  validatePassword(replacement);
  return transaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock(68104002)');
    const {rows} = await db.query(`SELECT u.id,u.username,u.password_hash,${passwordExpiry} <= now() AS expired
      FROM users u JOIN user_roles r ON r.user_id=u.id AND r.role='admin'
      WHERE u.active AND u.deleted_at IS NULL AND u.branch_id IS NULL ORDER BY u.id FOR UPDATE OF u`);
    const account = rows.find(row => row.username === username);
    if (!account || rows.some(row => !row.expired) || !await verifyPassword(current,account.password_hash)) {
      await audit(db,null,'admin.recovery.denied','users',account?.id,{ticket});
      return false;
    }
    await db.query(`UPDATE users SET password_hash=$2,password_changed_at=now(),must_change_password=false WHERE id=$1`,
      [account.id,await hashPassword(replacement)]);
    await db.query('DELETE FROM sessions WHERE user_id=$1',[account.id]);
    await audit(db,null,'admin.recovery','users',account.id,{ticket});
    return true;
  });
}

export async function bootstrapAdmin(pool, { username, password }) {
  if (!username && !password) return false;
  return transaction(pool, async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(68104002)');
    if (await activeAdminCount(db)) return false;
    if (!username || !password) throw new Error('首次部署须同时提供 BOOTSTRAP_ADMIN_USERNAME 和 BOOTSTRAP_ADMIN_PASSWORD。');
    const account = normalizedUsername(username);
    const result = await db.query(`INSERT INTO users (username, name, password_hash)
      VALUES ($1, $2, $3) RETURNING id`, [account, '平台管理员', await hashPassword(validatePassword(password))]);
    const { id } = result.rows[0];
    await db.query(`INSERT INTO user_roles (user_id, role) VALUES ($1, 'admin')`, [id]);
    await audit(db, null, 'admin.bootstrap', 'users', id, { username: account });
    return true;
  });
}

function clientType(req) {
  return /\bMoumouAndroid(?:\/\d+)?(?:\s|$)/i.test(req.get('user-agent') ?? '') ? 'app' : 'browser';
}

// Only pre-upgrade sessions lack a type. Serialize first use with password and QR logins.
async function claimLegacySession(pool, id, hash, type) {
  return transaction(pool, async db => {
    await db.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [id]);
    await db.query('DELETE FROM sessions WHERE user_id=$1 AND client_type=$2 AND expires_at<=now()', [id,type]);
    const result = await db.query(`UPDATE sessions SET client_type=$3
      WHERE user_id=$1 AND token_hash=$2 AND expires_at>now() AND client_type IS NULL
        AND NOT EXISTS (SELECT FROM sessions WHERE user_id=$1 AND client_type=$3)`, [id,hash,type]);
    if (result.rowCount) return true;
    const {rowCount} = await db.query('SELECT FROM sessions WHERE token_hash=$1 AND expires_at>now() AND client_type IS NOT NULL', [hash]);
    if (!rowCount) await db.query('UPDATE sessions SET replaced_until=expires_at, expires_at=now() WHERE token_hash=$1 AND expires_at>now()', [hash]);
    return Boolean(rowCount);
  });
}

function readSession(req) {
  const token = req.headers.cookie?.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${sessionCookie}=`))?.slice(sessionCookie.length + 1);
  return /^[\w-]{43}$/.test(token ?? '') ? digest(token) : null;
}

async function incrementAttempts(db, key) {
  const result = await db.query(`INSERT INTO login_throttles (key, attempts, expires_at)
    VALUES ($1, 1, now() + $2 * interval '1 second')
    ON CONFLICT (key) DO UPDATE SET
      attempts = CASE WHEN login_throttles.expires_at <= now() THEN 1 ELSE login_throttles.attempts + 1 END,
      expires_at = CASE WHEN login_throttles.expires_at <= now() THEN EXCLUDED.expires_at ELSE login_throttles.expires_at END
    RETURNING attempts`, [key, loginWindow]);
  return result.rows[0].attempts;
}

function canVerifyPassword(password) {
  return typeof password === 'string' && password.length <= 128;
}

export function mountPlatform(app, { pool, workNotices, secureCookies = false, checkHostDirectory, listHostDirectories, attachmentDir }) {
  const cookieOptions = { httpOnly: true, sameSite: 'strict', secure: secureCookies, path: '/' };
  const allowedBranches = `${activeBranchIds('u')} AS "allowedBranchIds"`;
  async function lockAccountBranches(db, account) {
    if (!account.branchIds) return true;
    const available = await db.query(`SELECT id FROM branches WHERE id=ANY($1::integer[]) AND active
      AND deleted_at IS NULL ORDER BY id FOR SHARE`, [account.branchIds]);
    account.allowedBranchIds = available.rows.map(row => row.id);
    return available.rowCount > 0;
  }
  async function createSession(db, req, account, method) {
    const token = randomBytes(32).toString('base64url');
    const user = sessionUser(account);
    const type = method === 'qr' ? 'browser' : clientType(req);
    await db.query('DELETE FROM sessions WHERE COALESCE(replaced_until,expires_at)<=now() OR token_hash=$1', [readSession(req)]);
    const {rows: replaced} = await db.query(`UPDATE sessions SET replaced_until=expires_at, expires_at=now(), client_type=NULL
      WHERE user_id=$1 AND client_type=$2 RETURNING token_hash`, [user.id,type]);
    await db.query('INSERT INTO sessions (token_hash,user_id,expires_at,client_type) VALUES ($1,$2,$3,$4)',
      [digest(token), user.id, new Date(Date.now() + sessionDuration), type]);
    await audit(db, user, 'login.success', 'users', user.id, { source: req.ip ?? req.socket.remoteAddress ?? 'unknown', method, clientType:type });
    return { user, token, replaced };
  }
  const sendSession = (res, session) => {
    for (const row of session.replaced) app.emit('session-replaced', row.token_hash);
    return res.cookie(sessionCookie, session.token, { ...cookieOptions, maxAge: sessionDuration }).json(session.user);
  };
  mountAgentAccess(app, { pool, userColumns, passwordExpiry, sessionUser, digest, audit });
  const approveQr = mountQrLogin(app, {
    pool, transaction, cookieOptions, incrementAttempts, sendSession,
    async redeemSession(db, req, approvedSession) {
      const { rows: [account] } = await db.query(`SELECT ${userColumns}, ${allowedBranches} FROM sessions s JOIN users u ON u.id = s.user_id
        LEFT JOIN branches b ON b.id = u.branch_id
        WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active AND u.deleted_at IS NULL
          AND NOT u.must_change_password AND COALESCE(${passwordExpiry} > now(), true)
        FOR UPDATE OF u`, [approvedSession]);
      if (!account || !await lockAccountBranches(db, account)) return;
      if (!(await db.query('SELECT FROM sessions WHERE token_hash=$1 AND expires_at>now()', [approvedSession])).rowCount) return;
      return createSession(db, req, account, 'qr');
    },
  });

  app.get('/api/health', async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });

  app.post('/api/login', async (req, res) => {
    const source = req.ip ?? req.socket.remoteAddress ?? 'unknown';
    const submittedUsername = typeof req.body?.username === 'string' ? req.body.username.slice(0, 256) : '';
    const username = submittedUsername.trim().normalize('NFKC').toLowerCase().toWellFormed().replaceAll('\0', '\uFFFD');
    const password = req.body?.password;
    const sourceKey = digest(`ip:${source}`);
    const accountKey = digest(`account:${source}:${username}`);
    await pool.query('DELETE FROM login_throttles WHERE expires_at <= now()');
    // Cap total traffic separately. Successful sign-ins never consume the shared failure allowance.
    const traffic = await incrementAttempts(pool, digest('traffic:'+source));
    const failures = await pool.query('SELECT attempts FROM login_throttles WHERE key=$1 AND expires_at>now()', [sourceKey]);
    const blocked = traffic > 600 || failures.rows[0]?.attempts >= 60;
    if (blocked || await incrementAttempts(pool, accountKey) > 8) {
      await audit(pool, null, 'login.blocked', 'users', null, { username, source });
      res.set('Retry-After', String(loginWindow));
      throw new HttpError(429, '登录尝试过多，请稍后再试。');
    }

    let row;
    if (username.length <= 80 && usernamePattern.test(username)) {
      const result = await pool.query(`SELECT ${userColumns}, u.password_hash, ${allowedBranches} FROM users u
        LEFT JOIN branches b ON b.id = u.branch_id WHERE u.username = $1 AND u.deleted_at IS NULL`, [username]);
      row = result.rows[0];
    }
    const valid = canVerifyPassword(password) && await verifyPassword(password, row?.password_hash ?? dummyHash);
    if (!valid || !row?.active || row.allowedBranchIds?.length === 0) {
      await incrementAttempts(pool, sourceKey);
      await audit(pool, row, 'login.failure', 'users', row?.id, { username, source });
      throw new HttpError(401, '用户名或密码错误，或账号已停用。');
    }

    const session = await transaction(pool, async (db) => {
      const current = await db.query(`SELECT ${userColumns}, ${allowedBranches}, u.password_hash, ${passwordExpiry} <= now() AS "passwordExpired" FROM users u
        LEFT JOIN branches b ON b.id = u.branch_id WHERE u.id = $1 FOR UPDATE OF u`, [row.id]);
      const account = current.rows[0];
      if (!account?.active || account.password_hash !== row.password_hash) return null;
      if (!await lockAccountBranches(db, account)) return null;
      if (account.passwordExpired) return { passwordExpired: true };
      await db.query('DELETE FROM login_throttles WHERE key = $1', [accountKey]);
      return createSession(db, req, account, 'password');
    });
    if (!session || session.passwordExpired) {
      const reason = session?.passwordExpired ? 'password_expired' : 'account_changed';
      await incrementAttempts(pool, sourceKey);
      await audit(pool, row, 'login.failure', 'users', row.id, { username, source, reason });
      throw new HttpError(401, session?.passwordExpired ? expiredPasswordMessage : '账号状态已变更，请重新登录。');
    }
    return sendSession(res, session);
  });

  const auth = async (req, res, next) => {
    if (req.user) return next();
    const tokenHash = readSession(req);
    if (!tokenHash) throw new HttpError(401, '请先登录。');
    const result = await pool.query(`SELECT s.client_type, s.replaced_until, ${userColumns}, ${allowedBranches}, ${passwordExpiry} <= now() AS "passwordExpired" FROM sessions s JOIN users u ON u.id = s.user_id
      LEFT JOIN branches b ON b.id = u.branch_id
      WHERE s.token_hash=$1 AND (s.expires_at>now() OR s.replaced_until>now()) AND u.active AND u.deleted_at IS NULL`, [tokenHash]);
    const row = result.rows[0];
    if (row && (row.replaced_until || (!row.client_type &&
        !await claimLegacySession(pool,row.id,tokenHash,req.path==='/chat/unread' ? 'app' : clientType(req))))) {
      return res.status(401).json({ code:'SESSION_REPLACED', error:'账号已在另一台同类终端登录，当前设备已退出。' });
    }
    if (!result.rowCount || result.rows[0].allowedBranchIds?.length === 0) throw new HttpError(401, '登录已失效，请重新登录。');
    if (result.rows[0].passwordExpired) throw new HttpError(401, expiredPasswordMessage);
    req.user = sessionUser(result.rows[0]);
    req.sessionHash = tokenHash;
    next();
  };

  app.use('/api', auth);

  app.get('/api/me', (req, res) => res.json(req.user));

  app.post('/api/logout', async (req, res) => {
    await transaction(pool, async (db) => {
      await db.query('DELETE FROM sessions WHERE token_hash = $1', [req.sessionHash]);
      await audit(db, req.user, 'session.logout', 'users', req.user.id);
    });
    res.clearCookie(sessionCookie, cookieOptions).json({ ok: true });
  });

  app.post('/api/password', async (req, res) => {
    const currentPassword = req.body?.currentPassword;
    const newPassword = validatePassword(req.body?.newPassword);
    if (currentPassword === newPassword) throw new HttpError(400, '新密码须与当前密码不同。');
    const { rows: [account] } = await pool.query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    if (!canVerifyPassword(currentPassword) || !await verifyPassword(currentPassword, account.password_hash)) {
      await audit(pool, req.user, 'password.failure', 'users', req.user.id);
      throw new HttpError(400, '当前密码不正确。');
    }
    const newHash = await hashPassword(newPassword);
    const policy = await transaction(pool, async (db) => {
      const updated = await db.query(`UPDATE users u SET password_hash = $2, must_change_password = false, password_changed_at = now()
        WHERE id = $1 AND password_hash = $3 RETURNING ${passwordColumns}`, [req.user.id, newHash, account.password_hash]);
      if (!updated.rowCount) throw new HttpError(409, '密码已变更，请重新登录。');
      await db.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [req.user.id, req.sessionHash]);
      await audit(db, req.user, 'password.change', 'users', req.user.id);
      return updated.rows[0];
    });
    res.json({ ...req.user, ...policy, mustChangePassword: false });
  });

  app.put('/api/me/sidebar-order', async (req,res) => {
    const {group,items}=req.body ?? {};
    if(typeof group!=='string'||!/^([a-z][a-z0-9-]{0,63})$/.test(group)||
       !Array.isArray(items)||items.length<2||items.length>1000||new Set(items).size!==items.length||
       items.some(key=>typeof key!=='string'||!key.length||key.length>500||key.includes('\0'))){
      throw new HttpError(400,'菜单顺序无效，请刷新后重试。');
    }
    // Preferences only order already visible siblings. They never define routes or permissions.
    const result=await pool.query(`UPDATE users SET sidebar_order=jsonb_set(sidebar_order,ARRAY[$2::text],$3::jsonb)
      WHERE id=$1 AND (sidebar_order ? $2 OR (SELECT count(*) FROM jsonb_object_keys(sidebar_order))<64)
      RETURNING sidebar_order`,[req.user.id,group,JSON.stringify(items)]);
    if(!result.rowCount)throw new HttpError(400,'菜单分组无效。');
    res.json(result.rows[0].sidebar_order);
  });

  app.get('/api/options', async (req, res) => {
    if (req.user.mustChangePassword) {
      const [theme, organization] = await Promise.all([readUserTheme(pool, req.user.id),groupOrganization(pool)]);
      return res.json({theme, organization:{name:organization.name}});
    }
    const canWriteContracts = req.user.permissions.includes('contract.write');
    const canManageSettings = req.user.permissions.includes('system.admin');
    const scope = branchIds(req.user);
    const [result, dictionaries, theme, organization, workflows, settingsMenuOrder, sidebar] = await Promise.all([
      pool.query(`SELECT id, code, name, active FROM branches
        WHERE deleted_at IS NULL AND ($1::integer[] IS NULL OR id = ANY($1) OR ($2 AND active)) ORDER BY code`,
        [scope, canWriteContracts]),
      dictionaryOptions(pool, req.user.sectorIds),
      readUserTheme(pool, req.user.id),
      groupOrganization(pool),
      workflowCatalog(pool),
      canManageSettings ? readSettingsMenuOrder(pool) : undefined,
      pool.query('SELECT sidebar_order FROM users WHERE id=$1',[req.user.id]),
    ]);
    const roles = Object.entries(roleDefinitions).map(([id, { label, summary, groupOnly, branchOnly }]) =>
      ({ id, label, summary, groupOnly, branchOnly }));
    const branches = result.rows.filter(row => scope === null || scope.includes(row.id));
    const contractPartyBranches = canWriteContracts ? result.rows.filter(row => row.active).map(({ id, name }) => ({ id, name })) : [];
    res.json({ branches, contractPartyBranches, ...dictionaries, roles, theme, organization, workflows, settingsMenuOrder, sidebarOrder:sidebar.rows[0].sidebar_order });
  });

  app.use('/api', (req, _res, next) => {
    if (req.user.mustChangePassword) throw new HttpError(403, '请先修改初始密码。');
    next();
  });
  app.post('/api/login/qr/approve', approveQr);

  app.use('/api/admin', (req, _res, next) => {
    permit(req.user, 'system.admin');
    next();
  });

  const sectorCatalog = `SELECT id, label, active FROM data_dictionaries WHERE category = 'sectors'
    UNION ALL
    SELECT p.sector_id AS id, min(p.sector) AS label, false AS active FROM projects p
    WHERE p.deleted_at IS NULL AND p.sector_id IS NOT NULL AND NOT EXISTS (SELECT FROM data_dictionaries d WHERE d.id = p.sector_id)
    GROUP BY p.sector_id`;
  mountAgentAdmin(app, { pool, transaction, identity, text, digest, audit, passwordExpiry, userColumns, sessionUser });
  mountGroupNews(app, {pool, permit, audit, transaction, text, identity});
  mountSettings(app, { pool, transaction, audit, checkHostDirectory, listHostDirectories, attachmentDir });
  mountAndroidPublishing(app, { pool, transaction, audit, attachmentDir });
  mountThemes(app, { pool, transaction, audit });
  mountOrganizationDirectory(app, { pool, transaction, identity, text });
  mountOrganizationPeople(app, { pool, transaction, identity, text, hashPassword, validatePassword,
    normalizedUsername, activeAdminCount, audit, sectorCatalog });
  const notifyWorkflowAccessChange = mountWorkflowDefinitions(app, { pool, transaction, audit, identity, text, roles:roleDefinitions });
  mountWorkflows(app, { pool, transaction, audit, identity, text });
  mountChat(app, { pool, transaction, workNotices });
  mountMail(app, { pool, attachmentDir });
  mountPersonalSpace(app, { pool, transaction, audit, text });
  mountTenderModels(app, { pool, transaction, audit, attachmentDir });
  mountTenders(app, { pool, permit, transaction, audit, attachmentDir });

  async function readAvatar(res, id) {
    const { rows: [user] } = await pool.query('SELECT avatar_jpeg FROM users WHERE id = $1 AND deleted_at IS NULL', [id]);
    sendAvatar(res, user?.avatar_jpeg);
  }
  app.get('/api/avatar', (req, res) => readAvatar(res, req.user.id));
  app.get('/api/admin/users/:id/avatar', (req, res) => readAvatar(res, identity(req.params.id)));
  app.get('/api/organization/avatar', async (_req, res) => {
    const { rows: [group] } = await pool.query('SELECT avatar_preset FROM group_organization');
    await sendOrganizationAvatar(res, group?.avatar_preset);
  });
  app.get('/api/admin/branches/:id/avatar', async (req, res) => {
    const { rows: [branch] } = await pool.query('SELECT avatar_preset FROM branches WHERE id = $1 AND deleted_at IS NULL', [identity(req.params.id)]);
    await sendOrganizationAvatar(res, branch?.avatar_preset);
  });

  app.get('/api/admin/branches', async (_req, res) => {
    const [result, organization] = await Promise.all([
      pool.query(`SELECT ${branchOrganization} FROM branches WHERE deleted_at IS NULL ORDER BY code`),
      groupOrganization(pool),
    ]);
    res.json({ items: result.rows, organization });
  });

  app.put('/api/admin/organization', async (req, res) => {
    const name = text(req.body?.name, '集团名称', 120);
    const avatar = readOrganizationAvatarChoice(req.body);
    const saved = await transaction(pool, async db => {
      await db.query(organizationLock);
      const before = await groupOrganization(db);
      const { rows: [row] } = await db.query(`UPDATE group_organization SET name = $1,
        avatar_preset = CASE WHEN $3 THEN $2 ELSE avatar_preset END,
        avatar_revision = avatar_revision + CASE WHEN $3 THEN 1 ELSE 0 END
        RETURNING name, ${organizationAvatar}`, [name, avatar ?? null, avatar !== undefined]);
      await audit(db, req.user, 'organization.update', 'group_organization', null, { name, avatarChanged: avatar !== undefined });
      const { rows: [unit] } = await db.query("SELECT id FROM org_units WHERE kind='group'");
      await organizationAudit(db, req.user, { action:'unit.update', entity:'unit', entityId:unit.id, orgId:unit.id, before, after:row });
      return row;
    });
    res.json(saved);
  });

  async function saveBranch(req, res) {
    const id = req.params.id === undefined ? null : identity(req.params.id);
    const code = text(req.body?.code, '分支机构编码', 40).toUpperCase();
    const name = text(req.body?.name, '分支机构名称', 120);
    const active = activeValue(req.body?.active);
    const hasParent = Object.hasOwn(req.body ?? {}, 'parentId');
    const parentId = req.body?.parentId == null ? null : identity(req.body.parentId);
    const avatar = readOrganizationAvatarChoice(req.body);
    const branch = await transaction(pool, async (db) => {
      await db.query(organizationLock);
      const before = id === null ? null : (await db.query(`SELECT ${branchOrganization} FROM branches WHERE id=$1`, [id])).rows[0];
      if (hasParent) await checkBranchParent(db, id, parentId);
      if (id === null) await requireOrganizationType(db, 'company');
      const values = [code, name, active, parentId, avatar ?? null];
      const result = id === null
        ? await db.query(`INSERT INTO branches (code, name, active, parent_id, avatar_preset) VALUES ($1, $2, $3, $4, $5)
          RETURNING ${branchOrganization}, deleted_at`, values)
        : await db.query(`UPDATE branches SET code = $1, name = $2, active = $3,
          parent_id = CASE WHEN $6 THEN $4 ELSE parent_id END,
          avatar_preset = CASE WHEN $7 THEN $5 ELSE avatar_preset END,
          avatar_revision = avatar_revision + CASE WHEN $7 THEN 1 ELSE 0 END
          WHERE id = $8 AND deleted_at IS NULL RETURNING ${branchOrganization}, deleted_at`, [...values, hasParent, avatar !== undefined, id]);
      if (!result.rowCount) throw new HttpError(404, '分支机构不存在。');
      const row = result.rows[0];
      if (!active) await db.query(`DELETE FROM sessions WHERE user_id IN (SELECT u.id FROM users u
        WHERE $1=ANY(${storedBranchIds('u')}) AND cardinality(${activeBranchIds('u')})=0)`, [row.id]);
      await audit(db, req.user, id === null ? 'branch.create' : 'branch.update', 'branches', row.id,
        { code, name, active, parentId: row.parentId, avatarChanged: avatar !== undefined }, row.id);
      const { rows:[unit] } = await db.query('SELECT id FROM org_units WHERE branch_id=$1', [row.id]);
      await organizationAudit(db, req.user, { action:id === null ? 'unit.create' : 'unit.update',
        entity:'unit', entityId:unit.id, orgId:unit.id, before:before && {...before,companyBranchId:row.id},
        after:{...row,companyBranchId:row.id} });
      return row;
    });
    res.status(id === null ? 201 : 200).json(branch);
  }

  app.post('/api/admin/branches', saveBranch);
  app.put('/api/admin/branches/:id', saveBranch);

  app.get('/api/admin/users', async (_req, res) => {
    const [result, sectors] = await Promise.all([
      pool.query(`SELECT ${userColumns} FROM users u LEFT JOIN branches b ON b.id = u.branch_id WHERE u.deleted_at IS NULL ORDER BY u.username`),
      pool.query(sectorCatalog + ' ORDER BY active DESC, label, id'),
    ]);
    res.json({ items: result.rows.map(row => ({ ...row, chatAccess: effectiveChatAccess(row) })), sectors: sectors.rows });
  });

  app.get('/api/admin/users/:id', async (req, res) => {
    const id = identity(req.params.id);
    const [account, sectors, projects] = await Promise.all([
      pool.query(`SELECT ${userColumns} FROM users u LEFT JOIN branches b ON b.id=u.branch_id
        WHERE u.id=$1 AND u.deleted_at IS NULL`, [id]),
      pool.query(sectorCatalog + ' ORDER BY active DESC, label, id'),
      pool.query(`SELECT p.id, p.name, p.number, COALESCE(p.branch_ids, ARRAY[p.branch_id]) AS "branchIds", p.sector_id AS "sectorId",
        (SELECT string_agg(pb.name,'、' ORDER BY pb.id) FROM branches pb WHERE pb.id=ANY(COALESCE(p.branch_ids,ARRAY[p.branch_id]))) AS "branchName"
        FROM projects p JOIN branches b ON b.id=p.branch_id
        WHERE p.deleted_at IS NULL AND b.deleted_at IS NULL ORDER BY b.name,p.name,p.id`),
    ]);
    const [row] = account.rows;
    if (!row) throw new HttpError(404, '人员不存在。');
    res.json({ item: { ...row, chatAccess: effectiveChatAccess(row) }, sectors: sectors.rows, projects: projects.rows });
  });

  async function saveUser(req, res) {
    const id = req.params.id === undefined ? null : identity(req.params.id);
    const body = req.body ?? {};
    const permissionsOnly = req.method === 'PATCH';
    if (permissionsOnly && Object.keys(body).some(key => !['roles','branchIds','sectorIds','projectIds','chatAccess','workflowAccess'].includes(key))) {
      throw new HttpError(400, '此操作仅用于调整角色和权限。');
    }
    const requestedUsername = permissionsOnly ? null : normalizedUsername(body.username);
    const requestedName = permissionsOnly ? null : text(body.name, '姓名', 120);
    if (body.branchIds != null && (!Array.isArray(body.branchIds) || !body.branchIds.length)) {
      throw new HttpError(400, '请选择集团公司或至少一家分公司。');
    }
    const requestedBranchIds = body.branchIds !== undefined
      ? body.branchIds === null ? null : [...new Set(body.branchIds.map(identity))].sort((a, b) => a - b)
      : body.branchId === undefined ? undefined : body.branchId == null || body.branchId === '' ? null : [identity(body.branchId)];
    const requestedOrganizationBranchId = body.organizationBranchId == null || body.organizationBranchId === '' ? null : identity(body.organizationBranchId);
    const requestedActive = permissionsOnly ? null : activeValue(body.active);
    if (body.passwordNeverExpires !== undefined && typeof body.passwordNeverExpires !== 'boolean') {
      throw new HttpError(400, '请选择密码有效期设置。');
    }
    if (!Array.isArray(body.roles) || body.roles.some((role) => typeof role !== 'string' || !Object.hasOwn(roleDefinitions, role))) {
      throw new HttpError(400, '请选择有效角色。');
    }
    const roles = [...new Set(body.roles)].sort();
    if (roles.includes('admin') && roles.length > 1) {
      throw new HttpError(400, '平台管理员已包含全部岗位权限，不能与其他岗位角色同时选择。');
    }
    if (roles.includes('group_viewer') && roles.includes('branch_viewer')) {
      throw new HttpError(400, '集团查看员与分公司查看员只能选择一个。');
    }
    const platformAdmin = roles.includes('admin');
    if (roles.includes('business_export') && !platformAdmin && !roles.some(role => roleDefinitions[role].permissions.includes('business.read'))) {
      throw new HttpError(400, '经营数据导出须配合拥有经营数据查看权限的角色使用。');
    }
    if (body.sectorIds != null && (!Array.isArray(body.sectorIds) || !body.sectorIds.length)) {
      throw new HttpError(400, '请选择至少一个业务板块，或选择全部板块。');
    }
    const requestedSectors = body.sectorIds == null ? null : [...new Set(body.sectorIds.map(identity))].sort((a, b) => a - b);
    if (body.projectIds != null && (!Array.isArray(body.projectIds) || !body.projectIds.length)) {
      throw new HttpError(400, '请选择至少一个项目，或选择全部项目。');
    }
    const requestedProjects = body.projectIds == null ? null : [...new Set(body.projectIds.map(identity))].sort((a,b) => a-b);
    const requestedChat = body.chatAccess;
    const requestedWorkflow = body.workflowAccess === undefined ? undefined : validateWorkflowAccess(body.workflowAccess);
    // Older account forms still send the retired project key.
    if (requestedChat !== undefined && (!requestedChat || typeof requestedChat !== 'object' ||
        Object.keys(requestedChat).some(scope => scope !== 'project' && !chatScopes.includes(scope)) ||
        chatScopes.some(scope => !chatLevels.includes(requestedChat[scope])))) {
      throw new HttpError(400, '请选择有效的工作聊天权限。');
    }
    const avatar = decodeAvatar(body.avatarData);
    const passwordHash = id === null || (body.password !== undefined && body.password !== '')
      ? await hashPassword(validatePassword(body.password)) : null;

    const changed = await transaction(pool, async (db) => {
      await db.query(organizationLock);
      await db.query('SELECT pg_advisory_xact_lock(68104002)');
      const previous = id === null ? null : (await db.query(
        `SELECT ${userColumns} FROM users u LEFT JOIN branches b ON b.id = u.branch_id
         WHERE u.id = $1 AND u.deleted_at IS NULL FOR UPDATE OF u`, [id])).rows[0];
      if (id !== null && !previous) throw new HttpError(404, '用户不存在。');
      const username = requestedUsername ?? previous.username;
      const name = requestedName ?? previous.name;
      const active = requestedActive ?? previous.active;
      const beforePerson = previous ? await readOrganizationPerson(db,id) : null;
      if (permissionsOnly && previous.employmentStatus === 'resigned') throw new HttpError(409, '离职人员须恢复在职后才能授权。');
      if (active && previous?.employmentStatus === 'resigned') throw new HttpError(409, '请在组织架构管理中处理离职人员。');
      if (previous?.employmentStatus === 'resigned' && roles.some(role => ['admin','org_company_admin','org_department_admin'].includes(role))) {
        throw new HttpError(409, '离职人员不能授予管理员角色。');
      }
      const workflowAccess = requestedWorkflow ?? previous?.workflowAccess ?? { apply: [], approve: [] };
      if (requestedWorkflow) {
        const kinds = [...new Set([...requestedWorkflow.apply, ...requestedWorkflow.approve])];
        const { rowCount } = await db.query('SELECT kind FROM workflow_templates WHERE kind=ANY($1::text[])', [kinds]);
        if (rowCount !== kinds.length) throw new HttpError(400, '请选择系统已有的流程。');
      }
      if (!permissionsOnly && !roles.length && !Object.values(workflowAccess).some(items => items.length)) {
        throw new HttpError(400, '请至少选择一个岗位角色或一项流程权限。');
      }
      const scope = requestedBranchIds === undefined ? previous?.branchIds ?? null : requestedBranchIds;
      const branchId = scope?.[0] ?? null;
      const multipleBranches = scope?.length > 1 ? scope : null;
      const organizationBranchId = body.organizationBranchId === undefined ?
        (previous ? previous.organizationBranchId : scope?.length === 1 ? branchId : null) : requestedOrganizationBranchId;
      if (scope && roles.some((role) => roleDefinitions[role].groupOnly)) {
        throw new HttpError(400, '平台管理员与集团查看员必须使用集团权限范围。');
      }
      if (!scope && roles.some((role) => roleDefinitions[role].branchOnly)) {
        throw new HttpError(400, '分公司查看员须选择至少一家分公司。');
      }
      const sectorIds = platformAdmin ? null : body.sectorIds === undefined ? previous?.sectorIds ?? null : requestedSectors;
      if (sectorIds) {
        const result = await db.query(`SELECT id FROM (${sectorCatalog}) sectors WHERE id = ANY($1::integer[])`, [sectorIds]);
        if (result.rowCount !== sectorIds.length) throw new HttpError(400, '请选择有效的业务板块。');
      }
      if (scope) {
        const branch = await db.query('SELECT id FROM branches WHERE id=ANY($1::integer[]) AND deleted_at IS NULL ORDER BY id FOR SHARE', [scope]);
        if (branch.rowCount !== scope.length) throw new HttpError(400, '指定的分支机构不存在。');
      }
      if (organizationBranchId !== null && organizationBranchId !== branchId) {
        const organization = await db.query('SELECT id FROM branches WHERE id = $1 AND deleted_at IS NULL FOR SHARE', [organizationBranchId]);
        if (!organization.rowCount) throw new HttpError(400, '指定的所属组织不存在。');
      }
      const projectIds = platformAdmin ? null : body.projectIds === undefined ? previous?.projectIds ?? null : requestedProjects;
      if (projectIds && body.projectIds !== undefined) {
        const { rowCount } = await db.query(`SELECT p.id FROM projects p JOIN branches b ON b.id=p.branch_id
          WHERE p.id=ANY($1::int[]) AND p.deleted_at IS NULL AND b.deleted_at IS NULL
            AND ($2::int[] IS NULL OR COALESCE(p.branch_ids,ARRAY[p.branch_id]) && $2)
            AND ($3::int[] IS NULL OR p.sector_id=ANY($3)) FOR SHARE OF p`, [projectIds, scope, sectorIds]);
        if (rowCount !== projectIds.length) throw new HttpError(400, '项目不存在或超出授权的分公司、业务板块范围。');
      }
      const chatAccess = requestedChat === undefined ? previous?.chatAccess ?? {} :
        Object.fromEntries(chatScopes.map(scope => [scope, requestedChat[scope]]));
      if (id && req.user.agentScopes && !req.user.agentScopes.includes('accounts.permissions') &&
        !isDeepStrictEqual([roles,scope,sectorIds,projectIds,chatAccess,workflowAccess],
          [previous.roles,previous.branchIds,previous.sectorIds,previous.projectIds,previous.chatAccess,previous.workflowAccess]))
        throw new HttpError(403,'未授予调整账号权限与范围的权限。');
      const passwordNeverExpires = body.passwordNeverExpires ?? previous?.passwordNeverExpires ?? false;
      const values = [username, name, branchId, active, passwordHash, sectorIds, chatAccess, avatar ?? null,
        organizationBranchId, passwordNeverExpires, multipleBranches, projectIds];
      const result = id === null
        ? await db.query(`INSERT INTO users (username, name, branch_id, active, password_hash, sector_ids, chat_access, avatar_jpeg, organization_branch_id, password_never_expires, branch_ids, project_ids)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`, values)
        : await db.query(`UPDATE users SET username = $1, name = $2, branch_id = $3, active = $4,
          password_hash = COALESCE($5, password_hash), must_change_password = ($5 IS NOT NULL OR must_change_password),
          password_changed_at = CASE WHEN $5 IS NOT NULL THEN now() ELSE password_changed_at END, password_never_expires = $10,
          sector_ids = $6, chat_access = $7, organization_branch_id = $9, branch_ids = $11, project_ids = $12,
          avatar_jpeg = CASE WHEN $13 THEN $8 ELSE avatar_jpeg END
          WHERE id = $14 AND deleted_at IS NULL RETURNING id`, [...values, avatar !== undefined, id]);
      if (!result.rowCount) throw new HttpError(404, '用户不存在。');
      const userId = result.rows[0].id;
      if (requestedWorkflow !== undefined) {
        await db.query('UPDATE users SET workflow_access = $2 WHERE id = $1', [userId, requestedWorkflow]);
      }
      await db.query('DELETE FROM user_roles WHERE user_id = $1', [userId]);
      const affiliationChanged = previous && previous.organizationBranchId !== organizationBranchId;
      const grantedRoles = roles.filter(role => !affiliationChanged || !['org_company_admin','org_department_admin'].includes(role));
      if (!permissionsOnly && !grantedRoles.length && !Object.values(workflowAccess).some(items => items.length)) {
        throw new HttpError(400, '所属公司变更会撤销原组织管理员角色。请在组织架构中调动人员，再为其授权。');
      }
      await db.query('INSERT INTO user_roles (user_id, role) SELECT $1, unnest($2::text[])', [userId, grantedRoles]);
      if (!await activeAdminCount(db)) throw new HttpError(409, '至少须保留一名启用的平台管理员。');
      if (!active || passwordHash) await db.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
      await audit(db, req.user, id === null ? 'user.create' : 'user.update', 'users', userId,
        { username, name, branchId, branchIds: scope, organizationBranchId, roles:grantedRoles, sectorIds, projectIds, chatAccess, active, passwordNeverExpires,
          workflowAccess,
          passwordReset: Boolean(passwordHash), avatarChanged: avatar !== undefined,
          ...(previous && { previous: { branchId: previous.branchId, branchIds: previous.branchIds, organizationBranchId: previous.organizationBranchId, passwordNeverExpires: previous.passwordNeverExpires,
            roles: previous.roles, sectorIds: previous.sectorIds, projectIds: previous.projectIds, chatAccess: effectiveChatAccess(previous), workflowAccess: previous.workflowAccess } }) }, branchId);
      const user = await db.query(`SELECT ${userColumns} FROM users u LEFT JOIN branches b ON b.id = u.branch_id WHERE u.id = $1`, [userId]);
      const row = user.rows[0];
      await organizationAudit(db, req.user, { action:id === null ? 'person.create' : 'person.update',
        entity:'person', entityId:userId, orgId:row.primaryOrgId, before:beforePerson, after:await readOrganizationPerson(db,userId) });
      return { ...row, chatAccess: effectiveChatAccess(row) };
    });
    if (id !== null && requestedWorkflow !== undefined) notifyWorkflowAccessChange(id);
    res.status(id === null ? 201 : 200).json(changed);
  }

  app.post('/api/admin/users', saveUser);
  app.put('/api/admin/users/:id', saveUser);
  app.patch('/api/admin/users/:id', saveUser);

  app.delete('/api/admin/branches/:id', async (req, res) => {
    const id = identity(req.params.id);
    await transaction(pool, async db => {
      await db.query(organizationLock);
      const { rows: [branch] } = await db.query(`SELECT ${branchOrganization} FROM branches WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!branch) throw new HttpError(404, '分公司不存在。');
      const { rows: [unit] } = await db.query('SELECT id,org_unit_links(id,branch_id) AS linked FROM org_units WHERE branch_id=$1', [id]);
      if (unit.linked) throw new HttpError(409, '分公司仍有关联组织、人员或业务记录。请先处理关联档案，或停用分公司。');
      await db.query('DELETE FROM org_unit_leaders WHERE org_id=$1', [unit.id]);
      await db.query('UPDATE branches SET active = false, deleted_at = now() WHERE id = $1', [id]);
      await audit(db, req.user, 'branch.delete', 'branches', id, branch, id);
      await organizationAudit(db, req.user, { action:'unit.delete', entity:'unit', entityId:unit.id, orgId:unit.id,
        before:{...branch,companyBranchId:id}, after:null });
    });
    res.json({ ok: true });
  });

  app.delete('/api/admin/users/:id', async (req, res) => {
    const id = identity(req.params.id);
    if (id === req.user.id) throw new HttpError(409, '当前登录账号不能删除。');
    await transaction(pool, async db => {
      await db.query(organizationLock);
      await db.query('SELECT pg_advisory_xact_lock(68104002)');
      const before = await readOrganizationPerson(db,id,true);
      const result = await db.query(`UPDATE users SET active = false, deleted_at = now()
        WHERE id = $1 AND deleted_at IS NULL RETURNING username, name, branch_id`, [id]);
      if (!result.rowCount) throw new HttpError(404, '人员不存在。');
      if (!await activeAdminCount(db)) throw new HttpError(409, '至少须保留一名启用的平台管理员。');
      await db.query('DELETE FROM sessions WHERE user_id = $1', [id]);
      await db.query('DELETE FROM personal_mailboxes WHERE owner_id=$1', [id]);
      await db.query('DELETE FROM org_unit_leaders WHERE user_id=$1', [id]);
      const user = result.rows[0];
      await audit(db, req.user, 'user.delete', 'users', id, { username: user.username, name: user.name }, user.branch_id);
      await organizationAudit(db, req.user, {action:'person.delete',entity:'person',entityId:id,orgId:before.orgId,before,
        after:{...before,status:before.status === 'resigned' ? 'resigned' : 'inactive',leaderKind:null,deleted:true}});
    });
    res.json({ ok: true });
  });

  app.delete('/api/admin/audit/:id', async (req, res) => {
    const id = req.params.id;
    if (!/^[1-9]\d{0,18}$/.test(id) || BigInt(id) > 9223372036854775807n) throw new HttpError(400, '无效的记录编号。');
    await transaction(pool, async db => {
      const result = await db.query(`UPDATE audit_events SET deleted_at = now()
        WHERE id = $1 AND deleted_at IS NULL RETURNING action`, [id]);
      if (!result.rowCount) throw new HttpError(404, '操作记录不存在。');
      await audit(db, req.user, 'audit.delete', 'audit_events', id, { originalAction: result.rows[0].action });
    });
    res.json({ ok: true });
  });

  app.get('/api/admin/audit', async (req, res) => {
    const pageSize = 50;
    const page = req.query.page === undefined ? 1 : identity(req.query.page);
    const [dateFrom, dateTo] = auditDates(req.query);
    const search = typeof req.query.q === 'string' ? req.query.q.slice(0, 160).trim().toLowerCase() : '';
    const actor = typeof req.query.actor === 'string' ? req.query.actor.slice(0, 120).trim().toLowerCase() : '';
    const action = typeof req.query.action === 'string' ? req.query.action.slice(0, 80).trim() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.slice(0, 32) : '';
    const records = `WITH events AS (
      SELECT 'system'::text AS source, id, action, entity, entity_id, actor_id, actor_name, created_at,
        branch_id, details, NULL::jsonb AS before, NULL::jsonb AS after
      FROM audit_events WHERE deleted_at IS NULL
      UNION ALL
      SELECT 'organization', id, action, entity, entity_id, actor_id, actor_name, created_at,
        NULL, NULL, before_data, after_data FROM org_change_log
    ), classified AS (
      SELECT *, CASE
        WHEN source='organization' OR split_part(action,'.',1) IN ('branch','organization') THEN 'organization'
        WHEN action='export' OR split_part(action,'.',1) IN ('excel','import')
          OR action IN ('tender.export','tender.archive-export','workflow.export') THEN 'data'
        WHEN split_part(action,'.',1) IN ('login','session','password','user','profile','admin','agent') THEN 'account'
        WHEN action IN ('submit','approve','return','withdraw') OR split_part(action,'.',1) IN ('workflow','workflow-template') THEN 'workflow'
        WHEN split_part(action,'.',1) IN ('settings','dictionary','backup','audit','news','android-release','tender-model') THEN 'settings'
        WHEN entity IN ('projects','contracts','changes','invoices','payments','suppliers','supplier_catalog')
          OR split_part(action,'.',1) IN ('tender','tender-project','tender-library') THEN 'business'
        ELSE 'other' END AS category
      FROM events
    ), filtered AS (
      SELECT * FROM classified
      WHERE strpos(lower(concat_ws(' ', actor_name, action, entity, entity_id, details::text)), $1)>0
        AND ($2='' OR category=$2) AND ($3='' OR action=$3)
        AND ($4='' OR strpos(lower(COALESCE(actor_name,'')), $4)>0 OR actor_id::text=$4)
        AND ($5::date IS NULL OR created_at >= ($5::date::timestamp AT TIME ZONE 'Asia/Shanghai'))
        AND ($6::date IS NULL OR created_at < (($6::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai'))
    )`;
    const args = [search, category, action, actor, dateFrom, dateTo];
    res.json(await transaction(pool, async db => {
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const { rows: [count] } = await db.query(records + ' SELECT count(*)::int AS total FROM filtered', args);
      const { rows: items } = await db.query(records + `
        SELECT e.source, e.category, e.id, e.action, e.entity, e.entity_id AS "entityId", e.details, e.before, e.after,
          e.actor_name AS "actorName", e.created_at AS "createdAt", b.name AS "branchName"
        FROM filtered e LEFT JOIN branches b ON b.id=e.branch_id
        ORDER BY e.created_at DESC, e.source, e.id DESC LIMIT $7 OFFSET $8`, [...args, pageSize, (page - 1) * pageSize]);
      return { items, total: count.total, page, pageSize };
    }));
  });

  return auth;
}
