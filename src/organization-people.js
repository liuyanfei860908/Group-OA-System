import ExcelJS from 'exceljs';
import multer from 'multer';
import { decodeAvatar, sendAvatar } from './avatar.js';
import { branchIds, storedBranchIds } from './branch-scope.js';
import { HttpError } from './errors.js';
import { addSheet, loadRows, sendWorkbook } from './excel.js';
import { assertOrganizationScope, organizationAudit, organizationScope } from './organization-directory.js';

const prefix = '/api/organization';
const pageSize = 50;
const statuses = { employed: '在职', inactive: '停用', resigned: '离职' };
const series = { management: '管理岗', technical: '技术岗', functional: '职能岗' };
const leaderKinds = { primary: '正职', deputy: '副职' };
const upload = multer({ limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 0 } }).single('file');
const peopleFrom = `FROM users u
  LEFT JOIN org_units unit ON unit.id=u.primary_org_id
  LEFT JOIN org_units company ON company.branch_id=unit.company_branch_id AND company.deleted_at IS NULL
  LEFT JOIN org_positions post ON post.id=u.job_post_id
  LEFT JOIN users boss ON boss.id=u.supervisor_id`;
const personFields = `u.id, u.username, u.name, u.employee_no AS "employeeNo", u.phone, u.email,
  u.entry_date::text AS "entryDate", unit.id AS "orgId", unit.name AS "orgName", unit.code AS "orgCode",
  unit.company_branch_id AS "companyBranchId",
  company.id AS "companyId", company.name AS "companyName", post.id AS "postId", post.name AS "postName", post.grade,
  u.supervisor_id AS "supervisorId", boss.name AS "supervisorName", boss.username AS "supervisorUsername",
  boss.primary_org_id AS "supervisorOrgId", u.employment_status AS status,
  u.avatar_jpeg IS NOT NULL AS "hasAvatar", u.password_never_expires AS "passwordNeverExpires",
  ${storedBranchIds('u')} AS "branchIds", u.sector_ids AS "sectorIds",
  ARRAY(SELECT role FROM user_roles WHERE user_id=u.id ORDER BY role) AS roles,
  (SELECT kind FROM org_unit_leaders l WHERE l.org_id=u.primary_org_id AND l.user_id=u.id) AS "leaderKind",
  COALESCE((SELECT jsonb_agg(jsonb_build_object('orgId', a.org_id, 'postId', a.post_id) ORDER BY a.org_id)
    FROM org_affiliations a WHERE a.user_id=u.id), '[]') AS affiliations`;
const assignablePost = 'p.active AND COALESCE(position_name.active, true) AND COALESCE(job_grade.active, true)';
const postFields = `p.id, p.org_id AS "orgId", p.name, p.series, p.grade, p.active,
  p.position_name_id AS "positionNameId", p.job_grade_id AS "jobGradeId", (${assignablePost}) AS assignable,
  unit.company_branch_id AS "companyBranchId",
  p.default_supervisor_id AS "defaultSupervisorId", boss.name AS "defaultSupervisorName",
  boss.primary_org_id AS "defaultSupervisorOrgId"`;
const postFrom = `FROM org_positions p LEFT JOIN users boss ON boss.id=p.default_supervisor_id
  LEFT JOIN org_units unit ON unit.id=p.org_id
  LEFT JOIN data_dictionaries position_name ON position_name.id=p.position_name_id
  LEFT JOIN data_dictionaries job_grade ON job_grade.id=p.job_grade_id`;

const importColumns = [['name', '姓名'], ['employeeNo', '工号'], ['username', '用户名'], ['password', '初始密码'],
  ['phone', '手机号'], ['email', '邮箱'], ['entryDate', '入职日期'], ['orgCode', '主属部门编码'], ['postName', '岗位名称'],
  ['supervisorUsername', '直属上级用户名'], ['leaderKind', '负责人类型'], ['status', '状态']];
const importSpec = { name: '人员档案', columns: importColumns };

const inScope = (scope, id) => scope.ids === null || scope.ids.includes(id);
const blank = value => value === undefined || value === null || value === '';
const readOptionalText = (value, label, max, text) => blank(typeof value === 'string' ? value.trim() : value) ? null : text(value, label, max);

export function validatePersonContacts({ phone, email }, text) {
  phone = readOptionalText(phone, '手机号', 32, text);
  email = readOptionalText(email, '邮箱', 160, text);
  if (phone && !/^(?=.*\d)[+0-9 ()-]+$/.test(phone)) throw new HttpError(400, '手机号格式有误。');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, '邮箱格式有误。');
  return { phone, email };
}

function enumValue(value, labels, message) {
  const key = Object.keys(labels).find(key => key === value || labels[key] === value);
  if (!key) throw new HttpError(400, message);
  return key;
}

function dateValue(value, label) {
  if (blank(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000') ||
      !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new HttpError(400, `${label}须为有效的 YYYY-MM-DD 日期。`);
  }
  return value;
}

export function auditDates({ dateFrom, dateTo }) {
  const start = dateValue(dateFrom, '开始日期');
  const end = dateValue(dateTo, '结束日期');
  if (start && end && start > end) throw new HttpError(400, '开始日期不能晚于结束日期。');
  return [start, end];
}

async function managerScope(db, actor) {
  const scope = await organizationScope(db, actor);
  if (!scope.rootId) throw new HttpError(403, '没有管理组织人员的权限。');
  return scope;
}

function assertScope(scope, id) {
  if (scope.level !== 'group' || id !== null) assertOrganizationScope(scope, id);
}

async function lockPeople(db) {
  await db.query('SELECT pg_advisory_xact_lock(68104004)');
  await db.query('SELECT pg_advisory_xact_lock(68104002)');
}

function publicPerson(person, scope) {
  const { supervisorOrgId, supervisorUsername, companyBranchId, roles, branchIds, sectorIds, passwordNeverExpires, ...data } = person;
  if (!inScope(scope, supervisorOrgId)) {
    data.supervisorId = null;
    data.supervisorName = null;
  }
  data.affiliations = (data.affiliations ?? []).filter(item => inScope(scope, item.orgId));
  if (scope.level === 'group') Object.assign(data, { roles, branchIds, sectorIds, passwordNeverExpires });
  return data;
}

function publicPost(post, scope) {
  const { defaultSupervisorOrgId, companyBranchId, ...data } = post;
  if (!inScope(scope, defaultSupervisorOrgId)) {
    data.defaultSupervisorId = null;
    data.defaultSupervisorName = null;
  }
  return data;
}

async function getPerson(db, id, lock = false) {
  const { rows: [person] } = await db.query(`SELECT ${personFields} ${peopleFrom}
    WHERE u.id=$1 AND u.deleted_at IS NULL ${lock ? 'FOR UPDATE OF u' : ''}`, [id]);
  if (!person) throw new HttpError(404, '人员不存在。');
  return person;
}

export { getPerson as readOrganizationPerson };

async function getPost(db, id) {
  const { rows: [post] } = await db.query(`SELECT ${postFields} ${postFrom}
    WHERE p.id=$1 AND p.deleted_at IS NULL`, [id]);
  if (!post) throw new HttpError(404, '岗位不存在。');
  return post;
}

async function getUnit(db, id) {
  const { rows: [unit] } = await db.query(`SELECT id, kind, company_branch_id AS "companyBranchId",
    org_unit_active(id) AS active FROM org_units WHERE id=$1 AND deleted_at IS NULL`, [id]);
  if (!unit) throw new HttpError(404, '组织单元不存在。');
  return unit;
}

async function requireDepartment(db, scope, orgId) {
  assertOrganizationScope(scope, orgId);
  const unit = await getUnit(db, orgId);
  if (unit.kind !== 'department' || !unit.active) throw new HttpError(400, '请选择启用的部门。');
  return unit;
}

async function assignmentTarget(db, scope, orgId, allowCompany) {
  if (!allowCompany) return requireDepartment(db, scope, orgId);
  assertOrganizationScope(scope, orgId);
  const unit = await getUnit(db, orgId);
  if (!unit.active) throw new HttpError(400, '请选择启用的组织。');
  return unit;
}

export async function checkOrganizationSupervisor(db, scope, supervisorId, userId, existing = null) {
  if (supervisorId === null) return;
  if (supervisorId === userId) throw new HttpError(409, '直属上级不能选本人。');
  if (supervisorId === existing) return;
  const { rows: [result] } = await db.query(`WITH RECURSIVE chain AS (
    SELECT id, supervisor_id FROM users WHERE id=$1
    UNION SELECT u.id, u.supervisor_id FROM users u JOIN chain c ON u.id=c.supervisor_id
  ) SELECT u.primary_org_id AS "orgId", u.active AND u.deleted_at IS NULL AND u.employment_status='employed'
    AND (u.primary_org_id IS NULL OR org_unit_active(u.primary_org_id)) AS active,
    EXISTS (SELECT FROM chain WHERE id=$2) AS cycle FROM users u WHERE u.id=$1`, [supervisorId, userId]);
  if (!result?.active) throw new HttpError(400, '请选择在职的直属上级。');
  assertScope(scope, result.orgId);
  if (result.cycle) throw new HttpError(409, '直属上级不能形成循环汇报关系。');
}

async function unitDescendants(db, id) {
  const { rows } = await db.query(`WITH RECURSIVE subtree AS (
    SELECT id FROM org_units WHERE id=$1 AND deleted_at IS NULL
    UNION ALL SELECT o.id FROM org_units o JOIN subtree s ON o.parent_id=s.id WHERE o.deleted_at IS NULL
  ) SELECT id FROM subtree`, [id]);
  return rows.map(row => row.id);
}

async function selectorIds(db, actor, scope) {
  if (scope.level) return scope.ids;
  const { rows } = await db.query(`WITH memberships AS (
    SELECT primary_org_id AS id FROM users WHERE id=$1
    UNION SELECT org_id FROM org_affiliations WHERE user_id=$1
  ), companies AS (
    SELECT o.company_branch_id FROM org_units o JOIN users u ON u.primary_org_id=o.id WHERE u.id=$1 AND org_unit_active(o.id)
  ) SELECT id FROM org_units WHERE deleted_at IS NULL AND org_unit_active(id) AND (
    id IN (SELECT id FROM memberships) OR company_branch_id IN (SELECT company_branch_id FROM companies)
    OR company_branch_id=ANY($2::int[]))`, [actor.id, branchIds(actor) ?? []]);
  return rows.map(row => row.id);
}

export function mountOrganizationPeople(app, { pool, transaction, identity, text, normalizedUsername, audit,
  hashPassword, validatePassword, activeAdminCount, sectorCatalog }) {
  const optionalId = value => blank(value) ? null : identity(value);
  const optionalText = (value, label, max) => readOptionalText(value, label, max, text);
  const readDirectory = run => transaction(pool, async db => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    return run(db);
  });

  async function filterPeople(db, scope, query, all = false) {
    const orgId = optionalId(query.orgId);
    const companyId = optionalId(query.companyId);
    const postId = optionalId(query.postId);
    let unitIds = null;
    if (orgId !== null) {
      assertOrganizationScope(scope, orgId);
      await getUnit(db, orgId);
      unitIds = query.exact === 'true' ? [orgId] : await unitDescendants(db, orgId);
    }
    if (companyId !== null) {
      assertOrganizationScope(scope, companyId);
      if ((await getUnit(db, companyId)).kind !== 'company') throw new HttpError(400, '请选择有效的分公司。');
    }
    if (postId !== null) {
      const post = await getPost(db, postId);
      if (post.orgId !== null) assertOrganizationScope(scope, post.orgId);
    }
    const status = blank(query.status) ? null : enumValue(query.status, statuses, '请选择有效的人员状态。');
    const q = optionalText(query.q, '搜索内容', 160)?.toLowerCase() ?? '';
    const role = optionalText(query.role, '角色', 80);
    const groupPermission = query.permissionBranch === 'group';
    const permissionBranch = groupPermission ? null : optionalId(query.permissionBranch);
    const permissionSector = optionalId(query.permissionSector);
    if ((role || groupPermission || permissionBranch || permissionSector) && scope.level !== 'group') {
      throw new HttpError(403, '没有筛选账号权限的权限。');
    }
    const page = optionalId(query.page) ?? 1;
    const params = [scope.ids, unitIds, companyId, postId, status, q, role, groupPermission, permissionBranch, permissionSector];
    const where = `WHERE u.deleted_at IS NULL AND ($1::int[] IS NULL OR u.primary_org_id=ANY($1))
      AND ($2::int[] IS NULL OR u.primary_org_id=ANY($2)) AND ($3::int IS NULL OR company.id=$3)
      AND ($4::int IS NULL OR u.job_post_id=$4) AND ($5::text IS NULL OR u.employment_status=$5)
      AND strpos(lower(concat_ws(' ', u.name, u.employee_no, u.username, u.phone, u.email)), $6)>0
      AND ($7::text IS NULL OR EXISTS (SELECT FROM user_roles r WHERE r.user_id=u.id AND r.role=$7))
      AND (NOT $8::boolean OR ${storedBranchIds('u')} IS NULL)
      AND ($9::int IS NULL OR $9=ANY(${storedBranchIds('u')}))
      AND ($10::int IS NULL OR u.sector_ids IS NULL OR $10=ANY(u.sector_ids))`;
    const limit = all ? '' : 'LIMIT $11 OFFSET $12';
    const { rows } = await db.query(`SELECT ${personFields} ${peopleFrom} ${where}
      ORDER BY u.name, u.id ${limit}`, all ? params : [...params, pageSize, (page - 1) * pageSize]);
    if (all) return rows;
    const { rows: [count] } = await db.query(`SELECT count(*)::int AS total ${peopleFrom} ${where}`, params);
    const permissionSectors = scope.level === 'group' && query.exact !== 'true'
      ? (await db.query(sectorCatalog + ' ORDER BY active DESC, label, id')).rows : [];
    return { items: rows.map(item => publicPerson(item, scope)), total: count.total, page, pageSize, permissionSectors };
  }

  async function postDictionaryEntry(db, category, previousId, requestedId, requestedLabel, fieldLabel) {
    const id = requestedId === undefined && requestedLabel === undefined ? previousId ?? null : optionalId(requestedId);
    const label = typeof requestedLabel === 'string' ? requestedLabel.trim() : null;
    const { rows: [entry] } = await db.query(`SELECT id, label FROM data_dictionaries
      WHERE category=$1 AND deleted_at IS NULL AND (active OR id=$4)
        AND (id=$2 OR ($2::int IS NULL AND label=$3)) FOR SHARE`,
    [category, id, label, previousId ?? null]);
    if (!entry) throw new HttpError(400, '请选择数据字典中的' + fieldLabel + '。');
    return entry;
  }

  async function checkPost(db, orgId, postId) {
    if (postId === null) return null;
    const post = await getPost(db, postId);
    if (!post.assignable || (post.orgId !== null && post.orgId !== orgId)) {
      throw new HttpError(400, '请选择该部门可用的岗位。');
    }
    return post;
  }

  async function assignDictionaryPost(db, actor, orgId, { positionNameId, jobGradeId }) {
    const name = await postDictionaryEntry(db, 'position_names', null, positionNameId, undefined, '岗位名称');
    const grade = await postDictionaryEntry(db, 'job_grades', null, jobGradeId, undefined, '职级');
    const { rows: [existing] } = await db.query(`SELECT id, active FROM org_positions
      WHERE deleted_at IS NULL AND position_name_id=$2 AND job_grade_id=$3
        AND (org_id=$1 OR (org_id IS NULL AND active))
      ORDER BY active DESC, org_id NULLS LAST, id LIMIT 1`, [orgId, name.id, grade.id]);
    if (existing) {
      if (!existing.active) throw new HttpError(409, '该组织的岗位和职级组合已停用，请先在「组织岗位配置」中启用。');
      return existing.id;
    }
    const { rows: [created] } = await db.query(`INSERT INTO org_positions
      (org_id,name,series,grade,position_name_id,job_grade_id) VALUES ($1,$2,'functional',$3,$4,$5) RETURNING id`,
    [orgId, name.label, grade.label, name.id, grade.id]);
    await organizationAudit(db, actor, { action: 'post.create', entity: 'post', entityId: created.id, orgId,
      after: await getPost(db, created.id) });
    return created.id;
  }

  function validateContacts(body, previous) {
    const raw = (key, fallback = null) => Object.hasOwn(body, key) ? body[key] : previous?.[key] ?? fallback;
    const employeeNo = optionalText(raw('employeeNo'), '工号', 80)?.normalize('NFKC').toUpperCase() ?? null;
    if ((!previous || !blank(previous.employeeNo)) && !employeeNo) throw new HttpError(400, '请填写工号。');
    const contacts = validatePersonContacts({ phone: raw('phone'), email: raw('email') }, text);
    return { name: text(raw('name'), '姓名', 120), employeeNo, ...contacts,
      entryDate: dateValue(raw('entryDate'), '入职日期') };
  }

  async function preparePerson(db, scope, actor, body, previous, allowCompany = false) {
    const contacts = validateContacts(body, previous);
    const orgId = Object.hasOwn(body, 'orgId') ? optionalId(body.orgId) : previous?.orgId ?? null;
    const moving = previous !== null && orgId !== previous.orgId;
    let unit = null;
    if (!previous || moving) {
      if (orgId === null) throw new HttpError(400, '请选择主属组织。');
      unit = await assignmentTarget(db, scope, orgId, allowCompany);
    }
    let postId = Object.hasOwn(body, 'postId') ? optionalId(body.postId) : moving ? null : previous?.postId ?? null;
    if (Object.hasOwn(body, 'positionNameId') || Object.hasOwn(body, 'jobGradeId')) {
      if (!unit) await assignmentTarget(db, scope, orgId, allowCompany);
      postId = await assignDictionaryPost(db, actor, orgId, body);
    }
    const changePost = !previous || postId !== previous.postId || moving;
    const post = changePost ? await checkPost(db, orgId, postId) : null;
    const explicitSupervisor = Object.hasOwn(body, 'supervisorId');
    const maskedSupervisor = previous?.supervisorId && !inScope(scope, previous.supervisorOrgId);
    const keepSupervisor = explicitSupervisor && maskedSupervisor && blank(body.supervisorId) && !changePost;
    const useDefault = !explicitSupervisor && changePost;
    const supervisorId = explicitSupervisor && !keepSupervisor ? optionalId(body.supervisorId)
      : useDefault ? post?.defaultSupervisorId ?? null : previous?.supervisorId ?? null;
    await checkOrganizationSupervisor(db, useDefault ? { ids: null, level: 'group' } : scope, supervisorId,
      previous?.id ?? null, previous?.supervisorId ?? null);
    const status = Object.hasOwn(body, 'status') ? enumValue(body.status, statuses, '请选择有效的人员状态。') : previous?.status ?? 'employed';
    if (status !== 'employed' && previous?.id === actor.id) throw new HttpError(409, '不能停用或离职当前登录账号。');
    const leaderKind = Object.hasOwn(body, 'leaderKind') ? blank(body.leaderKind) ? null
      : enumValue(body.leaderKind, leaderKinds, '请选择正职或副职。') : moving ? null : previous?.leaderKind ?? null;
    if (leaderKind && (leaderKind !== previous?.leaderKind || moving)) {
      if (status !== 'employed') throw new HttpError(400, '只有在职人员可以设为部门负责人。');
      if (unit?.kind !== 'department') await requireDepartment(db, scope, orgId);
      if (leaderKind === 'primary' && (await db.query(`SELECT FROM org_unit_leaders
        WHERE org_id=$1 AND kind='primary' AND user_id IS DISTINCT FROM $2`, [orgId, previous?.id ?? null])).rowCount) {
        throw new HttpError(409, '该部门已有正职负责人，请先调整原负责人。');
      }
    }
    const existingAffiliations = previous?.affiliations ?? [];
    let affiliations = existingAffiliations.filter(item => item.orgId !== orgId);
    if (Object.hasOwn(body, 'affiliations')) {
      if (!Array.isArray(body.affiliations)) throw new HttpError(400, '请填写有效的兼职部门和岗位。');
      affiliations = affiliations.filter(item => !inScope(scope, item.orgId));
      const seen = new Set([orgId]);
      for (const item of body.affiliations) {
        const otherOrg = identity(item?.orgId);
        const otherPost = optionalId(item?.postId);
        assertOrganizationScope(scope, otherOrg);
        if (seen.has(otherOrg)) throw new HttpError(400, '兼职部门不能重复，也不能与主属部门相同。');
        const old = existingAffiliations.find(link => link.orgId === otherOrg);
        if (!old || old.postId !== otherPost) {
          await requireDepartment(db, scope, otherOrg);
          await checkPost(db, otherOrg, otherPost);
        }
        affiliations.push({ orgId: otherOrg, postId: otherPost });
        seen.add(otherOrg);
      }
    }
    return { ...contacts, orgId, postId, supervisorId, status, leaderKind, affiliations,
      moving, companyBranchId: unit?.companyBranchId ?? null };
  }

  async function uniquePerson(db, employeeNo, username, id = null) {
    const { rows: [match] } = await db.query(`SELECT EXISTS (SELECT FROM users WHERE lower(employee_no)=lower($1)
      AND id IS DISTINCT FROM $3) AS employee,
      EXISTS (SELECT FROM users WHERE username=$2 AND deleted_at IS NULL AND id IS DISTINCT FROM $3) AS username`,
    [employeeNo, username, id]);
    if (match.employee) throw new HttpError(409, '工号已存在。');
    if (match.username) throw new HttpError(409, '用户名已存在。');
  }

  async function savePerson(db, scope, actor, data, previous, account, action) {
    const { name, employeeNo, phone, email, entryDate, orgId, postId, supervisorId, status, leaderKind,
      affiliations, moving, companyBranchId } = data;
    const { passwordHash, passwordNeverExpires, avatar } = account ?? {};
    const values = [name, employeeNo, phone ?? '', email ?? '', entryDate, orgId, postId, supervisorId, status];
    let id = previous?.id;
    if (previous) {
      assertScope(scope, previous.orgId);
      const { rows } = await db.query('SELECT role FROM user_roles WHERE user_id=$1', [id]);
      const roles = rows.map(row => row.role);
      if ((roles.includes('admin') && scope.level !== 'group') ||
          (roles.includes('org_company_admin') && scope.level === 'department')) {
        throw new HttpError(403, '没有管理此账号的权限。');
      }
      await uniquePerson(db, employeeNo, null, id);
      await db.query(`UPDATE users SET name=$1, employee_no=$2, phone=$3, email=$4, entry_date=$5,
        primary_org_id=$6, job_post_id=$7, supervisor_id=$8, employment_status=$9,
        password_hash=COALESCE($11,password_hash), must_change_password=($11 IS NOT NULL OR must_change_password),
        password_changed_at=CASE WHEN $11 IS NOT NULL THEN now() ELSE password_changed_at END,
        password_never_expires=COALESCE($12,password_never_expires),
        avatar_jpeg=CASE WHEN $13 THEN $14 ELSE avatar_jpeg END WHERE id=$10`,
      [...values, id, passwordHash ?? null, passwordNeverExpires ?? null, avatar !== undefined, avatar ?? null]);
      if (moving) await db.query('DELETE FROM org_unit_leaders WHERE org_id=$1 AND user_id=$2', [previous.orgId, id]);
      if (roles.includes('admin') && status !== 'employed' && !await activeAdminCount(db)) {
        throw new HttpError(409, '至少须保留一名启用的平台管理员。');
      }
    } else {
      const { rows: [created] } = await db.query(`INSERT INTO users (name, employee_no, phone, email, entry_date, primary_org_id,
        job_post_id, supervisor_id, employment_status, username, password_hash, branch_id, password_never_expires, avatar_jpeg)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
      [...values, account.username, passwordHash, companyBranchId, passwordNeverExpires ?? false, avatar ?? null]);
      id = created.id;
    }

    if (leaderKind !== (previous?.leaderKind ?? null) || moving) {
      if (leaderKind && status === 'employed') {
        await db.query(`INSERT INTO org_unit_leaders (org_id,user_id,kind) VALUES ($1,$2,$3)
          ON CONFLICT (org_id,user_id) DO UPDATE SET kind=excluded.kind`, [orgId, id, leaderKind]);
      } else {
        await db.query('DELETE FROM org_unit_leaders WHERE org_id=$1 AND user_id=$2', [orgId, id]);
      }
    }
    const oldAffiliations = previous?.affiliations ?? [];
    const removed = oldAffiliations.filter(old => !affiliations.some(item => item.orgId === old.orgId));
    if (removed.length) await db.query('DELETE FROM org_affiliations WHERE user_id=$1 AND org_id=ANY($2)',
      [id, removed.map(item => item.orgId)]);
    for (const item of affiliations) {
      if (oldAffiliations.some(old => old.orgId === item.orgId && old.postId === item.postId)) continue;
      await db.query(`INSERT INTO org_affiliations(user_id,org_id,post_id) VALUES ($1,$2,$3)
        ON CONFLICT (user_id,org_id) DO UPDATE SET post_id=excluded.post_id`, [id, item.orgId, item.postId]);
    }

    if (status !== 'employed' || (previous && passwordHash)) await db.query('DELETE FROM sessions WHERE user_id=$1', [id]);
    if (status === 'resigned' && previous?.status !== 'resigned') {
      await db.query('DELETE FROM org_unit_leaders WHERE user_id=$1', [id]);
      await db.query('DELETE FROM user_roles WHERE user_id=$1', [id]);
      await db.query(`UPDATE users SET workflow_access='{"apply":[],"approve":[]}', chat_access='{}' WHERE id=$1`, [id]);
      await db.query('DELETE FROM workflow_organization_leads WHERE leader_id=$1', [id]);
      await db.query('DELETE FROM workflow_supervisors WHERE employee_id=$1 OR supervisor_id=$1', [id]);
      await db.query('UPDATE workflow_assignment_groups SET members=array_remove(members,$1) WHERE $1=ANY(members)', [id]);
      await db.query('UPDATE org_positions SET default_supervisor_id=NULL, updated_at=now() WHERE default_supervisor_id=$1', [id]);
    }
    const saved = await getPerson(db, id);
    const auditAction = action ?? (!previous ? 'person.create' : moving ? 'person.transfer' :
      status !== previous.status ? 'person.status' : 'person.update');
    await organizationAudit(db, actor, { action: auditAction, entity: 'person', entityId: id, orgId,
      before: previous, after: saved });
    return publicPerson(saved, scope);
  }

  async function writePerson(req, res) {
    const body = req.body ?? {};
    const id = optionalId(req.params.id);
    const result = await transaction(pool, async db => {
      await lockPeople(db);
      const scope = await managerScope(db, req.user);
      const previous = id === null ? null : await getPerson(db, id, true);
      if (previous) assertScope(scope, previous.orgId);
      if (Object.hasOwn(body, 'sourceOrgId') && previous?.orgId !== identity(body.sourceOrgId)) {
        throw new HttpError(409, '该人员的主属组织已变更，请刷新后重新选择。');
      }
      const managesAccount = ['avatarData','passwordNeverExpires'].some(key => Object.hasOwn(body,key)) ||
        (previous && Object.hasOwn(body,'password'));
      if (managesAccount && scope.level !== 'group') throw new HttpError(403, '仅平台管理员可管理这些账号设置。');
      if (body.passwordNeverExpires !== undefined && typeof body.passwordNeverExpires !== 'boolean') {
        throw new HttpError(400, '请选择密码有效期设置。');
      }
      const data = await preparePerson(db, scope, req.user, body, previous, scope.level === 'group');
      if (previous && data.status === 'resigned' && body.password) throw new HttpError(409, '离职人员须恢复在职后才能重置密码。');
      const account = {
        avatar: decodeAvatar(body.avatarData), passwordNeverExpires: body.passwordNeverExpires,
        passwordHash: !previous || (body.password !== undefined && body.password !== '') ? await hashPassword(validatePassword(body.password)) : null,
      };
      if (!previous) {
        account.username = normalizedUsername(body.username);
        await uniquePerson(db, data.employeeNo, account.username);
      }
      const saved = await savePerson(db, scope, req.user, data, previous, account);
      if (previous && (account.passwordHash || account.avatar !== undefined ||
        (account.passwordNeverExpires !== undefined && account.passwordNeverExpires !== previous.passwordNeverExpires))) {
        await audit(db,req.user,'user.update','users',id,{
          passwordReset:Boolean(account.passwordHash), avatarChanged:account.avatar !== undefined,
          passwordNeverExpires:saved.passwordNeverExpires,
        },data.moving ? data.companyBranchId : previous.companyBranchId);
      }
      return saved;
    });
    res.status(id === null ? 201 : 200).json(result);
  }

  app.get(`${prefix}/people`, async (req, res) => {
    res.json(await readDirectory(async db => filterPeople(db, await managerScope(db, req.user), req.query)));
  });

  app.get(`${prefix}/people/template`, async (req, res) => {
    const { rows } = await readDirectory(async db => {
      const scope = await managerScope(db, req.user);
      return db.query(`SELECT code, name FROM org_units WHERE kind='department' AND deleted_at IS NULL
        AND org_unit_active(id) AND ($1::int[] IS NULL OR id=ANY($1)) ORDER BY code`, [scope.ids]);
    });
    const workbook = new ExcelJS.Workbook();
    addSheet(workbook, importSpec.name, importColumns);
    const notes = addSheet(workbook, '填表说明', [['text', '填写规则']], [
      { text: '姓名、工号、用户名、初始密码、主属部门编码必填。' },
      { text: '初始密码至少 8 位，须包含大写字母、小写字母、数字、特殊符号中的至少三种。' },
      { text: '岗位填写主属部门或集团通用岗位的名称。同名时可填写岗位编号。' },
      { text: '直属上级填写已有在职人员的用户名，留空时使用岗位默认直属上级。' },
      { text: '负责人类型填写正职或副职。状态填写在职、停用或离职，留空默认在职。' },
      { text: '每次最多导入 100 人。若有错误，整批人员均不导入。' },
    ]);
    notes.getColumn('text').width = 100;
    addSheet(workbook, '可用部门', [['code', '部门编码'], ['name', '部门名称']], rows);
    await sendWorkbook(res, workbook, '人员导入模板');
  });

  app.get(`${prefix}/people/export`, async (req, res) => {
    const { scope, people } = await readDirectory(async db => {
      const scope = await managerScope(db, req.user);
      const people = await filterPeople(db, scope, req.query, true);
      return { scope, people };
    });
    const columns = [...importColumns.filter(([key]) => key !== 'password'),
      ['companyName', '分公司'], ['orgName', '主属部门'], ['grade', '职级'], ['supervisorName', '直属上级']];
    const workbook = new ExcelJS.Workbook();
    addSheet(workbook, importSpec.name, columns, people.map(person => ({
      ...publicPerson(person, scope), supervisorUsername: inScope(scope, person.supervisorOrgId) ? person.supervisorUsername : null,
      leaderKind: leaderKinds[person.leaderKind] ?? '', status: statuses[person.status],
    })));
    await sendWorkbook(res, workbook, '组织人员档案');
  });

  app.post(`${prefix}/people/import`, async (req, _res, next) => {
    await managerScope(pool, req.user);
    upload(req, _res, error => {
      if (error?.code === 'LIMIT_FILE_SIZE') return next(new HttpError(400, '上传文件不能超过 5 MB。'));
      if (error) return next(new HttpError(400, '请通过 file 字段上传单个 .xlsx 文件。'));
      next();
    });
  }, async (req, res) => {
    const { rows, errors } = await loadRows(req.file, importSpec);
    if (rows.length + errors.length > 100) throw new HttpError(400, '每次最多导入 100 人。');
    const result = await transaction(pool, async db => {
      await lockPeople(db);
      const scope = await managerScope(db, req.user);
      const accepted = [];
      const usernames = new Set();
      const employeeNos = new Set();
      const primaryLeaders = new Set();
      for (const { row, data } of rows) {
        try {
          const username = normalizedUsername(data.username);
          const password = validatePassword(data.password);
          const orgCode = text(data.orgCode, '主属部门编码', 80).toUpperCase();
          const { rows: [unit] } = await db.query(`SELECT id FROM org_units WHERE code=$1 AND deleted_at IS NULL
            AND ($2::int[] IS NULL OR id=ANY($2))`, [orgCode, scope.ids]);
          if (!unit) throw new HttpError(400, '主属部门编码无效或超出管理范围。');
          const body = { ...data, orgId: unit.id, status: data.status || 'employed' };
          if (data.postName) {
            const { rows: posts } = await db.query(`SELECT p.id ${postFrom} WHERE p.deleted_at IS NULL AND ${assignablePost}
              AND (p.org_id IS NULL OR p.org_id=$1) AND (p.name=$2 OR p.id::text=$2)`, [unit.id, data.postName]);
            if (posts.length !== 1) throw new HttpError(400, '岗位无效或有同名岗位，请填写岗位编号。');
            body.postId = posts[0].id;
          }
          if (data.supervisorUsername) {
            const { rows: [boss] } = await db.query('SELECT id FROM users WHERE username=$1 AND deleted_at IS NULL',
              [normalizedUsername(data.supervisorUsername)]);
            if (!boss) throw new HttpError(400, '未找到已有的直属上级。');
            body.supervisorId = boss.id;
          }
          const prepared = await preparePerson(db, scope, req.user, body, null);
          await uniquePerson(db, prepared.employeeNo, username);
          if (usernames.has(username)) throw new HttpError(400, '用户名在文件中重复。');
          if (employeeNos.has(prepared.employeeNo)) throw new HttpError(400, '工号在文件中重复。');
          if (prepared.leaderKind === 'primary' && primaryLeaders.has(prepared.orgId)) {
            throw new HttpError(400, '同一部门只能有一名正职负责人。');
          }
          usernames.add(username);
          employeeNos.add(prepared.employeeNo);
          if (prepared.leaderKind === 'primary') primaryLeaders.add(prepared.orgId);
          accepted.push({ prepared, username, password });
        } catch (error) {
          if (!(error instanceof HttpError)) throw error;
          errors.push({ row, message: error.message });
        }
      }
      if (errors.length) return { error: '请修正导入文件中的错误。', errors: errors.sort((a, b) => a.row - b.row) };
      for (const { prepared, username, password } of accepted) {
        await savePerson(db, scope, req.user, prepared, null, { username, passwordHash: await hashPassword(password) }, 'person.import');
      }
      return { count: accepted.length };
    });
    res.status(result.errors ? 400 : 201).json(result);
  });

  app.post(`${prefix}/people/bulk`, async (req, res) => {
    const { ids, ...body } = req.body ?? {};
    const fields = ['orgId', 'postId', 'status'];
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 || !Object.keys(body).length ||
      Object.keys(body).some(key => !fields.includes(key))) throw new HttpError(400, '请选择人员和需要批量设置的字段，每次最多 100 人。');
    const uniqueIds = [...new Set(ids.map(identity))];
    await transaction(pool, async db => {
      await lockPeople(db);
      const scope = await managerScope(db, req.user);
      for (const id of uniqueIds) {
        const previous = await getPerson(db, id, true);
        assertScope(scope, previous.orgId);
        const data = await preparePerson(db, scope, req.user, body, previous);
        await savePerson(db, scope, req.user, data, previous, null, 'person.bulk');
      }
    });
    res.json({ count: uniqueIds.length });
  });

  app.get(`${prefix}/people/:id`, async (req, res) => {
    res.json(await readDirectory(async db => {
      const scope = await managerScope(db, req.user);
      const person = await getPerson(db, identity(req.params.id));
      assertScope(scope, person.orgId);
      return publicPerson(person, scope);
    }));
  });
  app.get(`${prefix}/people/:id/avatar`, async (req, res) => {
    const { rows: [person] } = await readDirectory(async db => {
      const scope = await managerScope(db, req.user);
      return db.query(`SELECT avatar_jpeg FROM users WHERE id=$1 AND deleted_at IS NULL
        AND ($2::int[] IS NULL OR primary_org_id=ANY($2))`, [identity(req.params.id), scope.ids]);
    });
    sendAvatar(res, person?.avatar_jpeg);
  });
  app.post(`${prefix}/people`, writePerson);
  app.put(`${prefix}/people/:id`, writePerson);

  app.post(`${prefix}/units/:id/people`, async (req, res) => {
    const orgId = identity(req.params.id);
    const { ids } = req.body ?? {};
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100) {
      throw new HttpError(400, '请选择 1–100 名现有人员。');
    }
    const uniqueIds = [...new Set(ids.map(identity))];
    const count = await transaction(pool, async db => {
      await lockPeople(db);
      const scope = await managerScope(db, req.user);
      await assignmentTarget(db, scope, orgId, scope.level === 'group');
      let moved = 0;
      for (const id of uniqueIds) {
        const previous = await getPerson(db, id, true);
        assertScope(scope, previous.orgId);
        if (previous.orgId === orgId) continue;
        if (previous.status !== 'employed') throw new HttpError(400, '只能添加在职人员。');
        const data = await preparePerson(db, scope, req.user, { orgId }, previous, scope.level === 'group');
        await savePerson(db, scope, req.user, data, previous);
        moved++;
      }
      return moved;
    });
    res.json({ count });
  });

  app.get(`${prefix}/posts`, async (req, res) => {
    const orgId = optionalId(req.query.orgId);
    const active = blank(req.query.active) ? null : req.query.active;
    if (active !== null && active !== 'true' && active !== 'false') throw new HttpError(400, '请选择有效的岗位状态。');
    const items = await readDirectory(async db => {
      const scope = await organizationScope(db, req.user);
      const ids = await selectorIds(db, req.user, scope);
      if (orgId !== null && !inScope({ ids }, orgId)) throw new HttpError(403, '没有查看此组织的权限。');
      const { rows } = await db.query(`SELECT ${postFields} ${postFrom} WHERE p.deleted_at IS NULL
        AND (p.org_id IS NULL OR ($1::int[] IS NULL OR p.org_id=ANY($1)) AND ($2::int IS NULL OR p.org_id=$2))
        AND ($3::boolean IS NULL OR p.active=$3) AND ($4 OR p.active)
        ORDER BY position_name.sort_order, p.name, job_grade.sort_order, p.grade, p.id`, [ids, orgId, active, Boolean(scope.level)]);
      return rows.map(row => publicPost(row, { ids }));
    });
    res.json({ items });
  });

  async function postManagerScope(db, actor) {
    const scope = await managerScope(db, actor);
    if (scope.level === 'department') throw new HttpError(403, '没有管理岗位的权限。');
    return scope;
  }

  async function checkUnusedPost(db, id) {
    const { rows: [result] } = await db.query(`SELECT EXISTS (SELECT FROM users WHERE job_post_id=$1 AND deleted_at IS NULL)
      OR EXISTS (SELECT FROM org_affiliations a JOIN users u ON u.id=a.user_id
        WHERE a.post_id=$1 AND u.deleted_at IS NULL) AS used`, [id]);
    if (result.used) throw new HttpError(409, '该岗位仍有关联人员，请先调整人员的岗位。');
  }

  async function writePost(req, res) {
    const id = optionalId(req.params.id);
    const body = req.body ?? {};
    const saved = await transaction(pool, async db => {
      await lockPeople(db);
      const scope = await postManagerScope(db, req.user);
      const previous = id === null ? null : await getPost(db, id);
      if (previous) assertScope(scope, previous.orgId);
      const raw = (key, fallback = null) => Object.hasOwn(body, key) ? body[key] : previous?.[key] ?? fallback;
      const orgId = optionalId(raw('orgId'));
      assertScope(scope, orgId);
      if (orgId !== null && orgId !== previous?.orgId) await requireDepartment(db, scope, orgId);
      if (previous && orgId !== previous.orgId) await checkUnusedPost(db, id);
      const name = await postDictionaryEntry(db, 'position_names', previous?.positionNameId,
        body.positionNameId, body.name, '岗位名称');
      const postSeries = enumValue(raw('series'), series, '请选择岗位序列。');
      const grade = previous?.grade === '' && body.jobGradeId === undefined && body.grade === undefined ? { id: null, label: '' } :
        await postDictionaryEntry(db, 'job_grades', previous?.jobGradeId, body.jobGradeId, body.grade, '职级');
      const active = raw('active', true);
      if (typeof active !== 'boolean') throw new HttpError(400, '请选择岗位启用状态。');
      const maskedSupervisor = previous?.defaultSupervisorId && !inScope(scope, previous.defaultSupervisorOrgId);
      const supervisor = maskedSupervisor && blank(raw('defaultSupervisorId')) ? previous.defaultSupervisorId
        : optionalId(raw('defaultSupervisorId'));
      await checkOrganizationSupervisor(db, scope, supervisor, null, previous?.defaultSupervisorId);
      const args = [orgId, name.label, postSeries, grade.label, supervisor, active, name.id, grade.id];
      const { rows: [row] } = id === null ? await db.query(`INSERT INTO org_positions
        (org_id,name,series,grade,default_supervisor_id,active,position_name_id,job_grade_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, args)
        : await db.query(`UPDATE org_positions SET org_id=$1,name=$2,series=$3,grade=$4,
          default_supervisor_id=$5,active=$6,position_name_id=$7,job_grade_id=$8,updated_at=now() WHERE id=$9 RETURNING id`, [...args, id]);
      const post = await getPost(db, row.id);
      await organizationAudit(db, req.user, { action: id === null ? 'post.create' : 'post.update',
        entity: 'post', entityId: row.id, orgId, before: previous, after: post });
      return publicPost(post, scope);
    });
    res.status(id === null ? 201 : 200).json(saved);
  }

  app.post(`${prefix}/posts`, writePost);
  app.put(`${prefix}/posts/:id`, writePost);
  app.delete(`${prefix}/posts/:id`, async (req, res) => {
    const id = identity(req.params.id);
    await transaction(pool, async db => {
      await lockPeople(db);
      const scope = await postManagerScope(db, req.user);
      const post = await getPost(db, id);
      assertScope(scope, post.orgId);
      await checkUnusedPost(db, id);
      await db.query('UPDATE org_positions SET active=false,deleted_at=now(),updated_at=now() WHERE id=$1', [id]);
      await organizationAudit(db, req.user, { action: 'post.delete', entity: 'post', entityId: id,
        orgId: post.orgId, before: post });
    });
    res.json({ ok: true });
  });

  app.get(`${prefix}/selector`, async (req, res) => {
    const orgId = optionalId(req.query.orgId);
    const transferTo = optionalId(req.query.transferTo);
    const postId = optionalId(req.query.postId);
    const q = optionalText(req.query.q, '搜索内容', 160)?.toLowerCase() ?? '';
    const page = optionalId(req.query.page) ?? 1;
    const size = 100;
    const from = `FROM users u JOIN LATERAL (
      SELECT o.id AS "orgId", o.name AS "orgName", p.id AS "postId", p.name AS "postName"
      FROM (SELECT u.primary_org_id AS org_id, u.job_post_id AS post_id, 0 AS priority
        UNION ALL SELECT a.org_id, a.post_id, 1 FROM org_affiliations a WHERE a.user_id=u.id) m
      JOIN org_units o ON o.id=m.org_id LEFT JOIN org_positions p ON p.id=m.post_id AND p.active AND p.deleted_at IS NULL
      WHERE org_unit_active(o.id) AND ($1::int[] IS NULL OR o.id=ANY($1)) AND ($2::int[] IS NULL OR o.id=ANY($2))
        AND ($3::int IS NULL OR p.id=$3) AND ($6::int IS NULL OR (m.priority=0 AND o.id<>$6))
        ORDER BY m.priority, o.sort_order, o.id LIMIT 1
    ) membership ON true WHERE u.active AND u.deleted_at IS NULL AND u.employment_status='employed'
      AND strpos(lower(CASE WHEN $5 THEN concat_ws(' ',u.name,u.employee_no,u.username) ELSE u.name END),$4)>0
      AND ($6::int IS NULL OR $7 OR NOT EXISTS (SELECT FROM user_roles WHERE user_id=u.id AND role='admin'))`;
    res.json(await readDirectory(async db => {
      const scope = await organizationScope(db, req.user);
      if (transferTo !== null) await assignmentTarget(db, scope, transferTo, scope.level === 'group');
      const ids = await selectorIds(db, req.user, scope);
      if (orgId !== null && !inScope({ ids }, orgId)) throw new HttpError(403, '没有查看此组织的权限。');
      const selectedIds = orgId === null ? null : await unitDescendants(db, orgId);
      const args = [ids, selectedIds, postId, q, Boolean(scope.rootId), transferTo, scope.level === 'group'];
      const { rows: items } = await db.query(`SELECT u.id,u.name,membership.*${transferTo === null ? '' : ',u.username'}
        ${from} ORDER BY u.name,u.id LIMIT $8 OFFSET $9`,
        [...args, size, (page - 1) * size]);
      const { rows: [count] } = await db.query(`SELECT count(*)::int AS total ${from}`, args);
      const includeInactive = Boolean(scope.rootId) && req.query.includeInactive === 'true';
      const { rows: units } = await db.query(`SELECT id, parent_id AS "parentId", name, kind, active,
        company_branch_id AS "companyBranchId",
        org_unit_active(id) AS "effectiveActive" FROM org_units
        WHERE deleted_at IS NULL AND ($2 OR org_unit_active(id)) AND ($1::int[] IS NULL OR id=ANY($1))
        ORDER BY sort_order,name,id`, [ids, includeInactive]);
      for (const unit of units) if (!inScope({ ids }, unit.parentId)) unit.parentId = null;
      return { items, units, total: count.total, page, pageSize: size };
    }));
  });

  app.get(`${prefix}/audit`, async (req, res) => {
    const [dateFrom, dateTo] = auditDates(req.query);
    const action = optionalText(req.query.action, '操作类型', 80);
    const actor = optionalText(req.query.actor, '操作人', 120)?.toLowerCase() ?? '';
    const search = optionalText(req.query.q, '关键词', 160)?.toLowerCase() ?? '';
    const page = optionalId(req.query.page) ?? 1;
    res.json(await readDirectory(async db => {
      const scope = await managerScope(db, req.user);
      const companyIds = scope.level === 'company' ? scope.companyIds : null;
      const where = `FROM org_change_log WHERE ($1::text[] IS NULL OR
        ($2::text[] IS NULL AND (org_id::text=ANY($1) OR before_data->>'orgId'=ANY($1) OR after_data->>'orgId'=ANY($1)))
        OR before_data->>'companyBranchId'=ANY($2) OR after_data->>'companyBranchId'=ANY($2))
        AND ($3::date IS NULL OR created_at >= ($3::date::timestamp AT TIME ZONE 'Asia/Shanghai'))
        AND ($4::date IS NULL OR created_at < (($4::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai'))
        AND ($5::text IS NULL OR action=$5)
        AND (strpos(lower(COALESCE(actor_name,'')),$6)>0 OR actor_id::text=$6)
        AND strpos(lower(concat_ws(' ', actor_name, action, entity, entity_id)), $7)>0`;
      const args = [scope.ids?.map(String) ?? null, companyIds?.map(String) ?? null, dateFrom, dateTo, action, actor, search];
      const { rows } = await db.query(`SELECT id, actor_id AS "actorId", actor_name AS "actorName", action, entity,
        entity_id AS "entityId", org_id AS "orgId", before_data AS before, after_data AS after,
        created_at AS "createdAt" ${where} ORDER BY created_at DESC, id DESC LIMIT $8 OFFSET $9`, [...args, pageSize, (page - 1) * pageSize]);
      const { rows: [count] } = await db.query(`SELECT count(*)::int AS total ${where}`, args);
      const visibleLeaderIds = new Set();
      if (scope.ids !== null) {
        const leaderIds = rows.filter(item => item.entity === 'unit').flatMap(item => [item.before, item.after])
          .filter(Boolean).flatMap(unit => [unit.leaderId, ...(unit.deputyIds ?? [])]).filter(Number.isInteger);
        if (leaderIds.length) {
          const { rows: leaders } = await db.query('SELECT id FROM users WHERE id=ANY($1::int[]) AND primary_org_id=ANY($2::int[])',
            [leaderIds, scope.ids]);
          for (const leader of leaders) visibleLeaderIds.add(leader.id);
        }
      }
      const items = rows.map(item => {
        const snapshot = data => {
          if (!data) return null;
          const orgId = Object.hasOwn(data, 'orgId') ? data.orgId : item.orgId;
          const allowed = companyIds ? companyIds.includes(data.companyBranchId) : inScope(scope, orgId);
          if (!allowed) return null;
          if (item.entity === 'person') return publicPerson(data, scope);
          if (item.entity === 'post') return publicPost(data, scope);
          if (item.entity !== 'unit' || scope.ids === null) return data;
          const unit = { ...data };
          if (!inScope(scope, unit.parentId)) {
            unit.parentId = null;
            unit.parentName = null;
          }
          if (!visibleLeaderIds.has(unit.leaderId)) {
            unit.leaderId = null;
            unit.leaderName = null;
          }
          unit.deputyIds = (unit.deputyIds ?? []).filter(id => visibleLeaderIds.has(id));
          unit.deputies = (unit.deputies ?? []).filter(deputy => visibleLeaderIds.has(deputy.id));
          return unit;
        };
        return { ...item, source: 'organization', category: 'organization', orgId: inScope(scope, item.orgId) ? item.orgId : null,
          before: snapshot(item.before), after: snapshot(item.after) };
      });
      return { items, total: count.total, page, pageSize };
    }));
  });
}
