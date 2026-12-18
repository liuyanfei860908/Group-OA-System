import { HttpError } from './errors.js';
import { readOrganizationAvatarChoice, sendOrganizationAvatar } from './organization-avatar.js';

export const organizationLock = 'SELECT pg_advisory_xact_lock(68104004)';
const has = (body, key) => Object.hasOwn(body, key);

export async function organizationScope(db, actor) {
  const { rows: [membership] } = await db.query(`SELECT unit.id, unit.kind, unit.company_branch_id AS "companyBranchId",
      org_unit_active(unit.id) AS "effectiveActive", ARRAY(SELECT role FROM user_roles WHERE user_id=u.id) AS roles
    FROM users u LEFT JOIN org_units unit ON unit.id=u.primary_org_id
    WHERE u.id=$1 AND u.active AND u.deleted_at IS NULL AND u.employment_status='employed'`, [actor.id]);
  const roles = membership?.roles ?? [];
  if (roles.includes('admin')) {
    const { rows: [root] } = await db.query("SELECT id FROM org_units WHERE kind = 'group'");
    return { level:'group', rootId: root?.id ?? null, ids: null, companyIds: null };
  }
  const level = roles.includes('org_company_admin') ? 'company' : roles.includes('org_department_admin') ? 'department' : null;
  if (!level) return { level, rootId: null, ids: [], companyIds: [] };
  if (!membership.effectiveActive) return { level, rootId: null, ids: [], companyIds: [] };
  const companyIds = membership.companyBranchId ? [membership.companyBranchId] : [];
  if (level === 'department') {
    const rootId = membership.kind === 'department' ? membership.id : null;
    return { level, rootId, ids: rootId ? [rootId] : [], companyIds };
  }
  if (!membership.companyBranchId) return { level, rootId: null, ids: [], companyIds };
  const { rows } = await db.query(`WITH RECURSIVE units AS (
    SELECT id, 0 AS depth FROM org_units WHERE branch_id = $1 AND deleted_at IS NULL
    UNION ALL
    SELECT child.id, parent.depth + 1 FROM org_units child JOIN units parent ON child.parent_id = parent.id
    WHERE child.company_branch_id = $1 AND child.deleted_at IS NULL
  ) SELECT id FROM units ORDER BY depth, id`, [membership.companyBranchId]);
  return { level, rootId: rows[0]?.id ?? null, ids: rows.map(unit => unit.id), companyIds };
}

export function assertOrganizationScope(scope, id) {
  if (!scope?.level || id == null || (scope.ids !== null && !scope.ids.includes(id))) {
    throw new HttpError(403, '没有此组织的数据权限。');
  }
}

export async function organizationAudit(db, actor, { action, entity, entityId, orgId, before, after }) {
  await db.query(`INSERT INTO org_change_log (actor_id, actor_name, action, entity, entity_id, org_id, before_data, after_data)
    VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
  [actor?.id ?? null, actor?.name ?? actor?.username ?? null, action, entity, String(entityId), orgId ?? null,
    before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after)]);
}

async function listUnits(db, scope, { id = null, parentId = null, search = null, companyBranchId = null,
  detail = false, onlyIds = null } = {}) {
  const { rows } = await db.query(`SELECT unit.id, unit.name, unit.code, unit.kind,
    unit.organization_type_id AS "organizationTypeId", organization_type.code AS "organizationTypeCode",
    organization_type.label AS "organizationTypeLabel",
    organization_type.organization_structure AS "organizationStructure",
    parent.id AS "parentId", parent.name AS "parentName", unit.company_branch_id AS "companyBranchId",
    unit.branch_id AS "branchId", unit.sort_order AS "sortOrder", unit.active, org_unit_active(unit.id) AS "effectiveActive",
    EXISTS (SELECT FROM org_units child WHERE child.parent_id = unit.id AND child.deleted_at IS NULL
      AND ($1::int[] IS NULL OR child.id = ANY($1)) AND ($5::int IS NULL OR child.company_branch_id = $5)) AS "hasChildren",
    unit.created_at AS "createdAt", unit.updated_at AS "updatedAt",
    COALESCE(branch.avatar_preset, headquarters.avatar_preset) AS "avatarPreset",
    CASE WHEN branch.avatar_preset IS NOT NULL THEN branch.avatar_revision
      WHEN headquarters.avatar_preset IS NOT NULL THEN headquarters.avatar_revision END AS "avatarRevision",
    leaders.primary_id AS "leaderId", leaders.primary_name AS "leaderName", leaders.deputy_ids AS "deputyIds", leaders.deputies,
    CASE WHEN $6 OR $3::int IS NOT NULL THEN unit.kind <> 'group' AND NOT org_unit_links(unit.id, unit.branch_id) END AS deletable,
    CASE WHEN $6 THEN (SELECT count(*)::int FROM (
      SELECT u.id FROM users u WHERE u.primary_org_id = unit.id AND u.deleted_at IS NULL
      UNION SELECT u.id FROM org_affiliations a JOIN users u ON u.id = a.user_id
        WHERE a.org_id = unit.id AND u.deleted_at IS NULL
    ) employees) END AS "personCount"
    FROM org_units unit
    LEFT JOIN org_units parent ON parent.id = unit.parent_id AND ($1::int[] IS NULL OR parent.id = ANY($1))
    LEFT JOIN branches branch ON branch.id = unit.branch_id
    LEFT JOIN group_organization headquarters ON unit.kind = 'group'
    LEFT JOIN data_dictionaries organization_type ON organization_type.id = unit.organization_type_id
    LEFT JOIN LATERAL (
      SELECT max(u.id) FILTER (WHERE l.kind = 'primary') AS primary_id,
        max(u.name) FILTER (WHERE l.kind = 'primary') AS primary_name,
        COALESCE(array_agg(u.id ORDER BY l.sort_order, u.id) FILTER (WHERE l.kind = 'deputy'), '{}') AS deputy_ids,
        COALESCE(jsonb_agg(jsonb_build_object('id', u.id, 'name', u.name) ORDER BY l.sort_order, u.id)
          FILTER (WHERE l.kind = 'deputy'), '[]') AS deputies
      FROM org_unit_leaders l JOIN users u ON u.id = l.user_id
      WHERE l.org_id = unit.id AND u.deleted_at IS NULL AND ($1::int[] IS NULL OR u.primary_org_id = ANY($1)
        OR EXISTS (SELECT FROM org_affiliations a WHERE a.user_id = u.id AND a.org_id = ANY($1) AND org_unit_active(a.org_id)))
    ) leaders ON true
    WHERE unit.deleted_at IS NULL AND ($1::int[] IS NULL OR unit.id = ANY($1))
      AND ($2::int IS NULL OR unit.id = $2) AND ($3::int IS NULL OR unit.parent_id = $3)
      AND ($4::text IS NULL OR strpos(lower(unit.name), lower($4)) > 0 OR strpos(lower(unit.code), lower($4)) > 0)
      AND ($5::int IS NULL OR unit.company_branch_id = $5) AND ($7::int[] IS NULL OR unit.id = ANY($7))
    ORDER BY unit.sort_order, unit.name, unit.id`,
  [scope.ids, id, parentId, search, companyBranchId, detail, onlyIds]);
  return rows;
}

async function readUnit(db, scope, id, detail = false) {
  assertOrganizationScope(scope, id);
  const [unit] = await listUnits(db, scope, { id, detail });
  if (!unit) throw new HttpError(404, '组织不存在。');
  return unit;
}

async function readAncestors(db, scope, parentId) {
  const { rows } = await db.query(`WITH RECURSIVE parents AS (
    SELECT id, parent_id, 0 AS depth FROM org_units WHERE id = $1 AND ($2::int[] IS NULL OR id = ANY($2))
    UNION ALL
    SELECT unit.id, unit.parent_id, parents.depth + 1 FROM org_units unit JOIN parents ON unit.id = parents.parent_id
    WHERE $2::int[] IS NULL OR unit.id = ANY($2)
  ) SELECT id FROM parents ORDER BY depth DESC`, [parentId, scope.ids]);
  const ancestors = await listUnits(db, scope, { onlyIds: rows.map(row => row.id) });
  const byId = new Map(ancestors.map(unit => [unit.id, unit]));
  return rows.map(({ id }) => byId.get(id)).filter(Boolean);
}

async function unitScope(db, actor) {
  const scope = await organizationScope(db, actor);
  if (!scope.rootId) throw new HttpError(403, '没有可管理的组织范围。');
  return scope;
}

function assertWritable(scope, kind) {
  if (scope.level !== 'group' && (scope.level !== 'company' || kind !== 'department')) {
    throw new HttpError(403, '没有此组织的管理权限。');
  }
}

function readSortOrder(value) {
  const order = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isInteger(order) || order < 0 || order > 2147483647) throw new HttpError(400, '排序号须为非负整数。');
  return order;
}

export async function requireOrganizationType(db, code, structure = code) {
  const preferredCode = code ?? structure;
  const fallbackCode = code == null && structure === 'group_department' ? 'branch_department' : null;
  const { rows: [type] } = await db.query(`SELECT id, code, organization_structure AS "organizationStructure" FROM data_dictionaries
    WHERE category='organization_types' AND code IN ($1, $2) AND active AND deleted_at IS NULL
    ORDER BY (code=$1) DESC LIMIT 1 FOR SHARE`, [preferredCode, fallbackCode]);
  if (!type) throw new HttpError(400, '请选择已启用的组织类型。');
  if (type.organizationStructure !== structure &&
      (structure === 'company' || !sharedDepartmentType(type.code, type.organizationStructure))) {
    throw new HttpError(400, '组织类型与所选上级组织不匹配，请重新选择。');
  }
  return type.id;
}

const structureOf = (kind, branchId) => kind === 'company' ? 'company' :
  branchId == null ? 'group_department' : 'branch_department';
const sharedDepartmentType = (code, structure) => code === 'branch_department' || structure === null;

async function checkParent(db, scope, unit, parentId, typeCode) {
  if (unit.kind === 'group') {
    if (parentId !== null) throw new HttpError(400, '集团总部没有上级组织。');
    return null;
  }
  if (parentId === null) throw new HttpError(400, '请选择上级组织。');
  const previousStructure = structureOf(unit.kind, unit.companyBranchId);
  let structure = previousStructure;
  if (parentId !== unit.parentId) {
    const parent = await readUnit(db, scope, parentId);
    const { rows: [check] } = await db.query(`WITH RECURSIVE parents AS (
      SELECT id, parent_id FROM org_units WHERE id = $1
      UNION SELECT unit.id, unit.parent_id FROM org_units unit JOIN parents ON unit.id = parents.parent_id
    ) SELECT EXISTS (SELECT FROM parents WHERE id = $2) AS cycle`, [parentId, unit.id]);
    if (check.cycle) throw new HttpError(409, '不能将组织移到自身或下级组织。');
    if (unit.kind === 'company' && parent.kind !== 'group') throw new HttpError(400, '分公司须直属集团总部。');
    structure = structureOf(unit.kind, parent.companyBranchId);
  }
  const currentCode = unit.organizationTypeCode ?? previousStructure;
  const canKeepType = previousStructure === structure ||
    (unit.kind === 'department' && unit.organizationTypeId != null &&
      sharedDepartmentType(currentCode, unit.organizationStructure));
  const code = typeCode ?? (unit.id !== null && canKeepType ? currentCode : undefined);
  if (unit.id !== null && canKeepType && currentCode === code) {
    return unit.organizationTypeId ?? null;
  }
  return requireOrganizationType(db, code, structure);
}

async function updateLeaders(db, scope, unit, body, identity) {
  if (!has(body, 'leaderId') && !has(body, 'deputyIds')) return;
  const leaderId = has(body, 'leaderId') ? (body.leaderId == null || body.leaderId === '' ? null : identity(body.leaderId)) : unit.leaderId;
  if (has(body, 'deputyIds') && (!Array.isArray(body.deputyIds) || body.deputyIds.length > 100)) {
    throw new HttpError(400, '请选择有效的副职负责人。');
  }
  const deputies = has(body, 'deputyIds') ? body.deputyIds.map(identity) : unit.deputyIds;
  if (leaderId === unit.leaderId && deputies.length === unit.deputyIds.length && deputies.every((id, index) => id === unit.deputyIds[index])) return;
  const combined = [leaderId, ...deputies].filter(id => id != null);
  if (new Set(combined).size !== combined.length) throw new HttpError(400, '正职与副职负责人不可重复。');
  const { rowCount } = await db.query(`SELECT id FROM users u WHERE id = ANY($1::int[])
    AND active AND deleted_at IS NULL AND employment_status = 'employed' AND org_unit_active(primary_org_id)
    AND ($2::int[] IS NULL OR primary_org_id = ANY($2)
      OR EXISTS (SELECT FROM org_affiliations a WHERE a.user_id = u.id AND a.org_id = ANY($2) AND org_unit_active(a.org_id)))`,
  [combined, scope.ids]);
  if (rowCount !== combined.length) throw new HttpError(400, '请选择管理范围内的在职负责人。');
  await db.query(`DELETE FROM org_unit_leaders l USING users u WHERE l.org_id = $1 AND u.id = l.user_id
    AND ($2::int[] IS NULL OR u.primary_org_id = ANY($2) OR (l.kind = 'primary' AND $3::int IS NOT NULL)
      OR EXISTS (SELECT FROM org_affiliations a WHERE a.user_id = u.id AND a.org_id = ANY($2) AND org_unit_active(a.org_id)))`,
  [unit.id, scope.ids, leaderId]);
  await db.query(`INSERT INTO org_unit_leaders(org_id, user_id, kind, sort_order)
    SELECT $1::int, id, 'primary', 0 FROM (SELECT $2::int AS id) leader WHERE id IS NOT NULL
    UNION ALL SELECT $1::int, id, 'deputy', position - 1 FROM unnest($3::int[]) WITH ORDINALITY AS deputies(id, position)`,
  [unit.id, leaderId ?? null, deputies]);
}

async function placeBefore(db, scope, id, parentId, beforeId) {
  const { rows } = await db.query(`SELECT id FROM org_units WHERE parent_id = $1 AND id <> $2 AND deleted_at IS NULL
    AND ($3::int[] IS NULL OR id = ANY($3)) ORDER BY sort_order, name, id`, [parentId, id, scope.ids]);
  const sortedIds = rows.map(row => row.id);
  const index = beforeId === null ? sortedIds.length : sortedIds.indexOf(beforeId);
  if (index === -1) throw new HttpError(400, '排序目标须为上级组织下的同级节点。');
  sortedIds.splice(index, 0, id);
  await db.query(`UPDATE org_units unit SET sort_order = ordered.position - 1, updated_at = now()
    FROM unnest($1::int[]) WITH ORDINALITY AS ordered(id, position)
    WHERE unit.id = ordered.id AND unit.sort_order <> ordered.position - 1`, [sortedIds]);
}

export function mountOrganizationDirectory(app, { pool, transaction, identity, text }) {
  const path = '/api/organization';
  const read = (req, run) => transaction(pool, async db => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    return run(db, await unitScope(db, req.user));
  });
  const change = (req, run) => transaction(pool, async db => {
    await db.query(organizationLock);
    return run(db, await unitScope(db, req.user));
  });

  app.get(path + '/tree', async (req, res) => {
    const result = await read(req, async (db, scope) => {
      const parentId = req.query.parentId == null || req.query.parentId === '' ? null : identity(req.query.parentId);
      const companyId = req.query.companyId == null || req.query.companyId === '' ? null : identity(req.query.companyId);
      const search = req.query.q == null || req.query.q === '' ? null : text(req.query.q, '搜索词', 120);
      if (parentId) await readUnit(db, scope, parentId);
      const { rows: companies } = await db.query(`SELECT id, name, code, branch_id AS "branchId",
        CASE WHEN $2::int[] IS NULL OR parent_id = ANY($2) THEN parent_id END AS "parentId",
        org_unit_active(id) AS "effectiveActive" FROM org_units
        WHERE kind = 'company' AND deleted_at IS NULL AND ($1::int[] IS NULL OR branch_id = ANY($1))
        ORDER BY sort_order, name, id`, [scope.companyIds, scope.ids]);
      const company = companyId === null ? null : companies.find(row => row.id === companyId);
      if (companyId !== null && !company) throw new HttpError(403, '没有此分公司的数据权限。');
      const rootId = company && scope.level === 'group' ? company.id : scope.rootId;
      const items = await listUnits(db, scope, { id: parentId || search ? null : rootId,
        parentId, search, companyBranchId: company?.branchId ?? null });
      return { items, rootId, level: scope.level, companies };
    });
    res.json(result);
  });

  app.get(path + '/units/:id', async (req, res) => {
    const id = identity(req.params.id);
    res.json(await read(req, async (db, scope) => {
      const unit = await readUnit(db, scope, id, true);
      const children = await listUnits(db, scope, { parentId: id });
      return { unit, children, ancestors: await readAncestors(db, scope, unit.parentId) };
    }));
  });

  app.get(path + '/units/:id/avatar', async (req, res) => {
    const id = identity(req.params.id);
    const unit = await read(req, (db, scope) => readUnit(db, scope, id));
    await sendOrganizationAvatar(res, unit.avatarPreset);
  });

  async function saveUnit(req, res) {
    const id = req.params.id == null ? null : identity(req.params.id);
    const body = req.body ?? {};
    const unit = await change(req, async (db, scope) => {
      const before = id == null ? null : await readUnit(db, scope, id, true);
      const kind = body.kind ?? before?.kind;
      if (!['group', 'company', 'department'].includes(kind) || (before && before.kind !== kind)) {
        throw new HttpError(400, '请选择有效的组织类型。');
      }
      assertWritable(scope, kind);
      if (!id && kind === 'group') throw new HttpError(409, '集团总部已存在。');
      const name = has(body, 'name') || !before ? text(body.name, '组织名称', 120) : before.name;
      const code = has(body, 'code') || !before ? text(body.code, '组织编码', 40).toUpperCase() : before.code;
      const parentId = has(body, 'parentId') ? (body.parentId == null ? null : identity(body.parentId)) :
        (before?.parentId ?? (kind === 'group' ? null : scope.rootId));
      const sortOrder = has(body, 'sortOrder') ? readSortOrder(body.sortOrder) : before?.sortOrder ?? 0;
      const active = has(body, 'active') ? body.active : before?.active ?? true;
      if (typeof active !== 'boolean') throw new HttpError(400, '请选择启用状态。');
      if (kind === 'group' && !active) throw new HttpError(400, '集团总部不能停用。');
      const avatar = readOrganizationAvatarChoice(body);
      if (avatar != null && kind === 'department') throw new HttpError(400, '部门没有组织头像设置。');
      const typeId = await checkParent(db, scope, { ...before, id, kind }, parentId, body.typeCode);
      if (before) await updateLeaders(db, scope, before, body, identity);

      let unitId = id;
      if (kind === 'company') {
        if (before) {
          await db.query(`UPDATE branches SET code = $1, name = $2, active = $3,
            parent_id = CASE WHEN $4 THEN NULL ELSE parent_id END,
            avatar_preset = CASE WHEN $5 THEN $6 ELSE avatar_preset END,
            avatar_revision = avatar_revision + CASE WHEN $5 THEN 1 ELSE 0 END WHERE id = $7`,
          [code, name, active, parentId !== before.parentId, avatar !== undefined, avatar ?? null, before.branchId]);
          await db.query('UPDATE org_units SET sort_order=$1, organization_type_id=$2, updated_at=now() WHERE id=$3',
            [sortOrder, typeId, id]);
        } else {
          const { rows: [branch] } = await db.query(`INSERT INTO branches(code, name, active, avatar_preset)
            VALUES ($1, $2, $3, $4) RETURNING id`, [code, name, active, avatar ?? null]);
          const { rows: [created] } = await db.query(`UPDATE org_units SET sort_order=$1, organization_type_id=$2
            WHERE branch_id=$3 RETURNING id`, [sortOrder, typeId, branch.id]);
          unitId = created.id;
        }
      } else if (kind === 'group') {
        await db.query(`UPDATE group_organization SET name = $1,
          avatar_preset = CASE WHEN $2 THEN $3 ELSE avatar_preset END,
          avatar_revision = avatar_revision + CASE WHEN $2 THEN 1 ELSE 0 END`, [name, avatar !== undefined, avatar ?? null]);
        await db.query('UPDATE org_units SET code = $1, sort_order = $2, updated_at = now() WHERE id = $3', [code, sortOrder, id]);
      } else if (before) {
        await db.query(`UPDATE org_units SET code=$1, name=$2, parent_id=$3, sort_order=$4,
          active=$5, organization_type_id=$6, updated_at=now() WHERE id=$7`, [code, name, parentId, sortOrder, active, typeId, id]);
      } else {
        const { rows: [created] } = await db.query(`INSERT INTO org_units(kind, code, name, parent_id, sort_order, active, organization_type_id)
          VALUES ('department', $1, $2, $3, $4, $5, $6) RETURNING id`, [code, name, parentId, sortOrder, active, typeId]);
        unitId = created.id;
      }

      const resultScope = !before && scope.ids !== null ? { ...scope, ids: [...scope.ids, unitId] } : scope;
      if (!before) await updateLeaders(db, resultScope, { id: unitId, leaderId: null, deputyIds: [] }, body, identity);
      const after = await readUnit(db, resultScope, unitId, true);
      const action = !before ? 'unit.create' : before.parentId !== after.parentId ? 'unit.move'
        : before.active !== after.active ? 'unit.status' : 'unit.update';
      await organizationAudit(db, req.user, { action, entity: 'unit',
        entityId: unitId, orgId: unitId, before, after });
      return after;
    }).catch(error => {
      if (error.code === '23505' && ['org_units_reserved_code', 'current_branch_code'].includes(error.constraint)) {
        throw new HttpError(409, '组织编码已被占用，请填写其他编码。');
      }
      throw error;
    });
    res.status(id === null ? 201 : 200).json(unit);
  }

  app.post(path + '/units', saveUnit);
  app.put(path + '/units/:id', saveUnit);

  app.put(path + '/units/:id/move', async (req, res) => {
    const id = identity(req.params.id);
    const body = req.body ?? {};
    const parentId = identity(body.parentId);
    const relative = has(body, 'beforeId');
    const beforeId = relative && body.beforeId !== null ? identity(body.beforeId) : null;
    res.json(await change(req, async (db, scope) => {
      const before = await readUnit(db, scope, id, true);
      assertWritable(scope, before.kind);
      if (before.kind === 'group') throw new HttpError(400, '集团总部不能移动。');
      const typeId = await checkParent(db, scope, before, parentId);
      const sortOrder = has(body, 'sortOrder') ? readSortOrder(body.sortOrder) : before.sortOrder;
      if (before.kind === 'company' && parentId !== before.parentId) {
        await db.query('UPDATE branches SET parent_id = NULL WHERE id = $1', [before.branchId]);
      }
      await db.query('UPDATE org_units SET parent_id=$1, sort_order=$2, organization_type_id=$3, updated_at=now() WHERE id=$4',
        [parentId, sortOrder, typeId, id]);
      if (relative) await placeBefore(db, scope, id, parentId, beforeId);
      const after = await readUnit(db, scope, id, true);
      await organizationAudit(db, req.user, { action: 'unit.move', entity: 'unit', entityId: id, orgId: id, before, after });
      return after;
    }));
  });

  app.delete(path + '/units/:id', async (req, res) => {
    const id = identity(req.params.id);
    await change(req, async (db, scope) => {
      const before = await readUnit(db, scope, id, true);
      assertWritable(scope, before.kind);
      if (before.kind === 'group') throw new HttpError(409, '集团总部不能删除。');
      if (!before.deletable) throw new HttpError(409, '该组织还有下级组织、人员、岗位或业务关联，处理后才能删除。');
      await db.query('DELETE FROM org_unit_leaders WHERE org_id = $1', [id]);
      if (before.branchId) await db.query('UPDATE branches SET active = false, deleted_at = now() WHERE id = $1', [before.branchId]);
      else await db.query('UPDATE org_units SET active = false, deleted_at = now(), updated_at = now() WHERE id = $1', [id]);
      await organizationAudit(db, req.user, { action: 'unit.delete', entity: 'unit', entityId: id, orgId: id, before,
        after: { ...before, active: false, effectiveActive: false, deleted: true, deletable: false,
          leaderId: null, leaderName: null, deputyIds: [], deputies: [] } });
    });
    res.json({ ok: true });
  });
}
