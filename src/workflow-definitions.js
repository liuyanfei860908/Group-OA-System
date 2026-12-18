import { randomUUID } from 'node:crypto';
import { upgradeWorkflowInitiatorLink, workflowInitiatorField, workflowKinds } from '../public/workflow-fields.js';
import { workflowPresets } from '../public/workflow-presets.js';
import { HttpError } from './errors.js';
import { organizationAudit } from './organization-directory.js';
import { checkOrganizationSupervisor, readOrganizationPerson } from './organization-people.js';
import { activeDirectoryAccount, orgKey } from './organization-workflow.js';
import { normalizeWorkflowForm, normalizeWorkflowRule, workflowConditionFields, workflowFormData } from './workflow-form.js';
import { traceWorkflowPlan } from './workflow-plan.js';
import { deliveryChannels, workflowDeliveries } from './workflow-delivery.js';
import { decodeAvatar } from './avatar.js';

export const workflowCategories = ['人事', '财务', '行政', '其他'];
export const workflowKey = value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,62}$/.test(value);
const admin = user => user.permissions.includes('system.admin');
export const workflowManager = user => admin(user) || (user.organizationActive !== false && user.permissions.includes('workflow.manage'));
const managedUnit = user => user.primaryOrgKind === 'department' ? user.primaryOrgId : null;
const starter = [
  { id: 'start', kind: 'start', name: '开始', x: 40, y: 90, next: 'end' },
  { id: 'end', kind: 'end', name: '结束', x: 490, y: 90, outcome: 'approved' },
];
const sortedTypes = ['payment', 'reimbursement', 'procurement', 'seal', 'travel', 'leave', 'resignation'];
const workflowOrder = `array_position(ARRAY['${sortedTypes.join("','")}']::text[], kind) NULLS LAST, name, kind`;
const defaults = kind => workflowPresets[kind] ?? {
  name: workflowKinds[kind]?.label ?? '新流程',
  category: kind === 'travel' ? '人事' : '其他',
  form: { name: workflowKinds[kind]?.label ?? '申请表', reason: workflowKinds[kind]?.reason ?? '申请说明', fields: workflowKinds[kind]?.fields ?? [] },
  nodes: starter,
};

export function publishedWorkflow(row) {
  const fallback = defaults(row.kind);
  return {
    kind: row.kind,
    name: row.name ?? fallback.name,
    category: row.category,
    form: row.form_schema ?? (workflowKinds[row.kind] ? { ...workflowKinds[row.kind], name: fallback.name } : fallback.form),
    nodes: row.nodes,
    initiator: row.settings?.initiator ?? { mode: 'all', values: [] },
    icon: row.settings?.icon ?? null,
    iconImage: row.settings?.iconImage ?? null,
    channels: row.settings?.channels ?? [],
    peopleScope: row.settings?.peopleScope ?? null,
    revision: row.revision,
  };
}

function entry(row) {
  const definition = { ...publishedWorkflow(row), ...(row.draft ?? {}) };
  return {
    ...definition, form: { ...definition.form, fields: definition.form.fields.map(upgradeWorkflowInitiatorLink) },
    kind: row.kind, revision: row.revision, draftRevision: row.draft_revision, ownerId: row.owner_id,
    organizationId: row.organization_id, preset: row.preset, published: row.published, enabled: row.enabled,
    archived: Boolean(row.deleted_at), hasDraft: Boolean(row.draft), updatedAt: row.updated_at,
  };
}

function canManage(user, row) {
  return admin(user) || (workflowManager(user) && row.owner_id === user.id && row.organization_id === user.organizationBranchId);
}

async function workflowJobGrades(db) {
  const { rows } = await db.query(`SELECT id,label,active FROM data_dictionaries
    WHERE category='job_grades' AND deleted_at IS NULL ORDER BY sort_order,id`);
  return rows;
}

const legacyGradeNodes = '$[*].assignment ? (@.mode == "grades").values[*] ? (@.type() == "string")';

function linkGradeNames(nodes, idsByLabel) {
  let changed = false;
  const linked = nodes.map(node => {
    if (node.assignment?.mode !== 'grades') return node;
    const values = node.assignment.values ?? [];
    const ids = values.map(value => idsByLabel.get(value) ?? value);
    if (ids.every((id, index) => id === values[index])) return node;
    changed = true;
    return { ...node, assignment: { ...node.assignment, values: [...new Set(ids)] } };
  });
  return changed ? linked : nodes;
}

async function normalizeGradeNames(db, document) {
  if (!document.nodes.some(node => node.assignment?.mode === 'grades' &&
    node.assignment.values?.some(value => typeof value === 'string'))) return document;
  const idsByLabel = new Map((await workflowJobGrades(db)).map(grade => [grade.label, grade.id]));
  return { ...document, nodes: linkGradeNames(document.nodes, idsByLabel) };
}

export async function initializeWorkflows(db) {
  for (const kind of sortedTypes) {
    const template = defaults(kind);
    const preset = Object.hasOwn(workflowPresets, kind);
    const draft = { ...template, initiator: { mode: 'all', values: [] } };
    await db.query(`INSERT INTO workflow_templates(kind, name, category, revision, nodes, draft, preset, published, enabled)
      VALUES($1,$2,$3,1,$4,$5,$6,false,false) ON CONFLICT DO NOTHING`,
    [kind, template.name, template.category, JSON.stringify(starter), preset ? draft : null, preset]);
    await db.query(`UPDATE workflow_templates SET name=$2, category=$3, preset=$4,
      published=jsonb_array_length(nodes)>2, enabled=jsonb_array_length(nodes)>2
      WHERE kind=$1 AND name IS NULL`, [kind, template.name, template.category, preset]);
  }
  const { rows } = await db.query(`SELECT * FROM workflow_templates t WHERE published AND NOT EXISTS
    (SELECT FROM workflow_versions v WHERE v.kind=t.kind AND v.revision=t.revision)`);
  for (const row of rows) {
    await db.query(`INSERT INTO workflow_versions(kind,revision,definition) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,
      [row.kind, row.revision, publishedWorkflow(row)]);
  }
  const { rows: legacy } = await db.query(`SELECT kind,nodes,draft FROM workflow_templates
    WHERE jsonb_path_exists(nodes,$1::jsonpath) OR jsonb_path_exists(draft->'nodes',$1::jsonpath)`, [legacyGradeNodes]);
  if (legacy.length) {
    const idsByLabel = new Map((await workflowJobGrades(db)).map(grade => [grade.label, grade.id]));
    for (const row of legacy) {
      const nodes = linkGradeNames(row.nodes, idsByLabel);
      const draftNodes = row.draft?.nodes && linkGradeNames(row.draft.nodes, idsByLabel);
      if (nodes !== row.nodes || draftNodes !== row.draft?.nodes) {
        const draft = draftNodes !== row.draft?.nodes ? { ...row.draft, nodes: draftNodes } : row.draft;
        await db.query('UPDATE workflow_templates SET nodes=$2,draft=$3 WHERE kind=$1',
          [row.kind, JSON.stringify(nodes), draft]);
      }
    }
  }
}

export async function workflowCatalog(db) {
  const { rows } = await db.query(`SELECT kind, COALESCE(name, draft ->> 'name') AS name, category,
    published, enabled AND published AS available, deleted_at IS NOT NULL AS archived FROM workflow_templates ORDER BY ${workflowOrder}`);
  return rows;
}

export async function freezeWorkflow(db, definition) {
  if (definition.childDefinitions) return definition;
  const children={};
  async function collect(document, parents) {
    if (parents.has(document.kind)) throw new HttpError(409,'子流程不能循环引用。');
    const path = new Set([...parents,document.kind]);
    for (const node of document.nodes) {
      if (node.kind !== 'subflow') continue;
      if (!Object.hasOwn(children,node.workflowKind)) {
        const row = await getTemplate(db,node.workflowKind);
        if (!row?.published || !row.enabled || row.deleted_at) throw new HttpError(409,'引用的子流程尚未发布或已停用。');
        children[node.workflowKind] = publishedWorkflow(row);
      }
      await collect(children[node.workflowKind],path);
    }
  }
  await collect(definition,new Set());
  return { ...definition,childDefinitions:children };
}

const validIds = (input, identity) => {
  if (!Array.isArray(input) || input.length > 100) throw new HttpError(400, '人员或组织选择无效。');
  return [...new Set(input.map(identity))];
};

function selection(raw, modes, identity, roleKeys, optional = false) {
  if (raw == null && optional) return;
  if (!raw || !modes.includes(raw.mode)) throw new HttpError(400, '请选择有效的人员范围。');
  let values = raw.values ?? [];
  if (raw.mode === 'roles') {
    if (!Array.isArray(values) || values.some(role => !roleKeys.includes(role))) throw new HttpError(400, '请选择有效的账号角色。');
    values = [...new Set(values)];
  } else if (raw.mode === 'organizations') {
    if (!Array.isArray(values) || values.length > 100) throw new HttpError(400,'请选择有效的组织单元。');
    values = [...new Set(values.map(value => value === 'group' || orgKey(value) ? value : identity(value)))];
  } else if (raw.mode === 'grades') {
    if (!Array.isArray(values) || values.length > 100) throw new HttpError(400, '请选择有效的职级。');
    values = [...new Set(values.map(value => {
      if (typeof value === 'number') return identity(value);
      if (typeof value !== 'string' || !value.trim() || value.length > 80) throw new HttpError(400, '请选择有效的职级。');
      return value;
    }))];
  } else if (['users','group','positions'].includes(raw.mode)) values = validIds(raw.mode === 'group' && !Array.isArray(values) ? [values] : values, identity);
  else values = [];
  return { mode: raw.mode, values, ...(['organizations','positions','grades'].includes(raw.mode) &&
    raw.includeAffiliations === true && { includeAffiliations:true }) };
}

function normalizeDraft(kind, raw, identity, text, roleKeys, { draft = true } = {}) {
  const name = text(raw?.name, '流程名称', 100);
  const category = raw?.category;
  if (!workflowCategories.includes(category)) throw new HttpError(400, '请选择流程分类。');
  const form = normalizeWorkflowForm(raw.form, { draft });
  const fields = workflowConditionFields(form, kind);
  if (!Array.isArray(raw.nodes) || raw.nodes.length < 2 || raw.nodes.length > 52) throw new HttpError(400, '流程须包含开始、结束，最多 52 个节点。');
  const nodeId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(value);
  const target = id => nodeId(id) ? id : '';
  const nodes = raw.nodes.map(node => {
    if (!nodeId(node?.id) || !['start','end','approval','cc','condition','parallel','subflow'].includes(node.kind) ||
        ((node.kind === 'start') !== (node.id === 'start'))) throw new HttpError(400, '节点类型或编号无效。');
    if (!Number.isInteger(node.x) || !Number.isInteger(node.y) || node.x < 0 || node.y < 0 || node.x > 1120 || node.y > 1600) {
      throw new HttpError(400, '节点位置超出画布范围。');
    }
    const normalized = { id: node.id, kind: node.kind, x: node.x, y: node.y, name: text(node.name || {
      start:'开始',end:'结束',approval:'审批节点',cc:'抄送',condition:'条件分支',parallel:'并行分支',subflow:'子流程',
    }[node.kind], '节点名称', 80) };
    if (node.kind === 'end') return { ...normalized, outcome: node.outcome === 'rejected' ? 'rejected' : 'approved', recipients: validIds(node.recipients ?? [], identity) };
    const base = { ...normalized, next: target(node.next) };
    if (node.kind === 'start') return base;
    if (node.kind === 'cc') {
      const recipients=validIds(node.recipients??[],identity);
      const recipientSelection=selection(node.recipientSelection??{mode:'users',values:recipients},['users','organizations','roles','positions'],identity,roleKeys);
      if (recipientSelection.mode==='users') recipientSelection.values=recipients;
      return {...base,timing:node.timing==='end'?'end':'enter',recipients,recipientSelection,allowCountersign:node.allowCountersign===true};
    }
    if (node.kind === 'parallel') return { ...base, branches: [...new Set((Array.isArray(node.branches) ? node.branches : []).slice(0, 12).map(target))] };
    if (node.kind === 'subflow') return { ...base, workflowKind: workflowKey(node.workflowKind) && node.workflowKind !== kind ? node.workflowKind : '' };
    if (node.kind === 'condition') {
      if (!Array.isArray(node.rules) || node.rules.length > 12) throw new HttpError(400, '每个条件节点最多支持 12 条分支。');
      // Unfinished conditions can be saved in a draft and are checked again before publishing.
      const rules = node.rules.map(rule => {
        if (!rule || typeof rule.field !== 'string' || typeof rule.operator !== 'string' || rule.field.length > 63 || rule.operator.length > 16) {
          throw new HttpError(400, '「' + base.name + '」含有无效分支。');
        }
        const value = typeof rule.value === 'string' ? rule.value.slice(0, 200) : typeof rule.value === 'number' ? rule.value : '';
        return { field: rule.field, operator: rule.operator, value, target: target(rule.target) };
      });
      return { ...base, rules };
    }
    const fieldPermissions = Object.fromEntries(Object.entries(node.fieldPermissions ?? {}).flatMap(([key, value]) => {
      const field = fields.find(field => field.key === key && key !== 'organization');
      if (!field || !['edit', 'read', 'hidden'].includes(value)) return [];
      return [[key, (field.calculation || field.valueSource) && value === 'edit' ? 'read' : value]];
    }));
    const reviewers = validIds(node.reviewers ?? [], identity);
    const assignment = selection(node.assignment ?? { mode: 'users', values: reviewers },
      ['users','department','roles','self','supervisor','group','organizations','positions','grades'], identity, roleKeys);
    if (assignment.mode === 'users') assignment.values = reviewers;
    return { ...base, assignment, reviewers, mode: node.mode === 'all' ? 'all' : 'any',
      allowReturn: node.allowReturn !== false, allowTransfer: node.allowTransfer === true, allowCountersign: node.allowCountersign === true,
      allowNext: node.allowNext !== false, requireOpinion: node.requireOpinion === true,
      returnTo: ['applicant','previous','node','end'].includes(node.returnTo) ? node.returnTo : 'applicant',
      returnTarget: target(node.returnTarget), fieldPermissions,
      timeoutHours: node.timeoutHours === '' || node.timeoutHours === null ? null :
        node.timeoutHours === undefined ? (Object.hasOwn(workflowPresets, kind) ? 48 : null) : Number(node.timeoutHours),
      timeoutAction: ['approve','reject','remind'].includes(node.timeoutAction) ? node.timeoutAction : category === '财务' ? 'remind' : 'approve',
    };
  });
  if (new Set(nodes.map(node => node.id)).size !== nodes.length || !nodes.some(node => node.id === 'start') || !nodes.some(node => node.kind === 'end')) {
    throw new HttpError(400, '流程须有唯一的开始节点、至少一个结束节点，且节点编号不能重复。');
  }
  const initiator = selection(raw.initiator ?? nodes[0]?.initiator ?? { mode: 'all' },
    ['all','users','organizations','roles'], identity, roleKeys);
  const channels=deliveryChannels.filter(channel=>Array.isArray(raw.channels) && raw.channels.includes(channel));
  const iconImage=decodeAvatar(raw.iconImage ?? null);
  return { kind, name, category, form, nodes, initiator, channels, icon: typeof raw.icon === 'string' ? raw.icon.slice(0, 12) : null,
    iconImage:iconImage ? 'data:image/jpeg;base64,'+iconImage.toString('base64') : null };
}

export function checkedGraph(definition, { preview = false } = {}) {
  const byId = new Map(definition.nodes.map(node => [node.id, node]));
  const fields = workflowConditionFields(definition.form, definition.kind);
  const error = (node, message) => new HttpError(400, '「' + node.name + '」' + message);
  const outgoing = node => node.kind === 'end' ? [] : [
    node.next, ...(node.rules ?? []).map(rule => rule.target), ...(node.branches ?? []),
  ];
  for (const node of byId.values()) {
    if (outgoing(node).some(id => !byId.has(id) || id === 'start')) throw error(node, '须连接到有效的下一节点。');
    if (node.kind === 'condition') {
      if (!node.rules.length) throw error(node, '至少需要一条条件分支和一条默认路径。');
      node.rules = node.rules.map((rule, index) => {
        try {
          return normalizeWorkflowRule(fields, rule);
        } catch (issue) {
          if (!(issue instanceof HttpError)) throw issue;
          throw error(node, '的条件 ' + (index + 1) + ' 无效，请重新选择判断字段、比较方式或比较值。');
        }
      });
    }
    if (node.kind === 'approval') {
      if (!preview && ['users','roles','group','organizations','positions','grades'].includes(node.assignment.mode) &&
        !node.assignment.values.length) throw error(node, '还未配置审批人。');
      if (node.timeoutHours !== null && (!Number.isFinite(node.timeoutHours) || node.timeoutHours < 1 || node.timeoutHours > 8760)) {
        throw error(node, '的审批时限须为 1 至 8760 小时。');
      }
      if (node.returnTo === 'node' && (node.returnTarget === node.id || byId.get(node.returnTarget)?.kind !== 'approval')) {
        throw error(node, '须选择有效的退回审批节点。');
      }
    }
    if (node.kind === 'parallel' && (node.branches.length < 2 || node.branches.includes(node.next))) {
      throw error(node, '须配置至少两条分支和独立的汇合节点。');
    }
    if (node.kind === 'subflow' && !node.workflowKind) throw error(node, '须选择其它已发布流程。');
  }
  if (definition.initiator.mode !== 'all' && !definition.initiator.values.length) throw new HttpError(400, '请配置非空的发起人范围。');

  const inherited = new Set();
  const visiting = new Set();
  function visit(id) {
    const node = byId.get(id);
    if (visiting.has(id)) throw error(node, '形成了循环路径。');
    if (inherited.has(id)) return;
    visiting.add(id);
    outgoing(node).forEach(visit);
    visiting.delete(id);
    inherited.add(id);
  }
  visit('start');
  const orphan = definition.nodes.find(node => !inherited.has(node.id));
  if (orphan) throw error(orphan, '没有连到开始节点。');

  for (const node of byId.values()) {
    if (node.kind !== 'parallel') continue;
    const visitedByBranch = new Set();
    for (const branch of node.branches) {
      const branchNodes = new Set();
      function verify(id) {
        if (id === node.next || branchNodes.has(id)) return;
        if (visitedByBranch.has(id)) throw error(node, '的分支须在指定汇合节点汇合。');
        branchNodes.add(id);
        const next = outgoing(byId.get(id));
        if (!next.length) throw error(node, '的每条并行路径都须到达汇合节点。');
        next.forEach(verify);
      }
      verify(branch);
      for (const reached of branchNodes) visitedByBranch.add(reached);
    }
  }
  const approvalMemo = new Map();
  function requiresApproval(id, stop = null) {
    if (id === stop) return false;
    const key = id + '/' + (stop ?? '');
    if (approvalMemo.has(key)) return approvalMemo.get(key);
    const node=byId.get(id);
    let required;
    if (node.kind === 'end') required=false;
    else if (['approval','subflow'].includes(node.kind)) required=true;
    else if (node.kind === 'parallel') required=node.branches.some(branch=>requiresApproval(branch,node.next)) || requiresApproval(node.next,stop);
    else required=outgoing(node).every(next=>requiresApproval(next,stop));
    approvalMemo.set(key,required);
    return required;
  }
  if (!requiresApproval('start')) throw new HttpError(400,'每条执行路径都需要至少一个审批节点或子流程。');
  return definition;
}

async function getTemplate(db, kind, lock = false) {
  const { rows: [row] } = await db.query('SELECT * FROM workflow_templates WHERE kind=$1' + (lock ? ' FOR UPDATE' : ''), [kind]);
  return row;
}

async function eligibleDefinitions(db, user, managed) {
  const { rows } = await db.query(`SELECT * FROM workflow_templates ORDER BY ${workflowOrder}`);
  return managed ? rows.filter(row => canManage(user, row)) : rows;
}

export function mountWorkflowDefinitions(app, { pool, transaction, audit, identity, text, roles }) {
  const path = '/api/workflows/templates';
  const roleKeys = Object.keys(roles);
  const catalogListeners = new Map();
  app.on('ledger-deleted', () => {
    for (const stream of catalogListeners.keys()) stream.write('event: ledger-deleted\ndata: {}\n\n');
  });
  function notifyCatalogChange() {
    for (const stream of catalogListeners.keys()) stream.write('event: catalog-change\ndata: {}\n\n');
  }
  function notifyAccessChange(id) {
    for (const [stream, userId] of catalogListeners) {
      if (userId === id) stream.write('event: access-change\ndata: {}\n\n');
    }
  }
  app.on('session-replaced', hash => {
    for (const stream of catalogListeners.keys()) {
      if (stream.locals.sessionHash === hash) stream.end('event: session-replaced\ndata: {}\n\n');
    }
  });
  app.on('shutdown', () => {
    for (const stream of catalogListeners.keys()) stream.end();
  });
  app.get('/api/workflows/catalog', async (_req, res) => {
    res.json({ workflows: await workflowCatalog(pool) });
  });
  app.get('/api/workflows/catalog/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    res.write('retry: 1000\n\n');
    res.locals.sessionHash = req.sessionHash;
    catalogListeners.set(res, req.user.id);
    const timer = setTimeout(() => res.end(), 45000);
    res.on('close', () => {
      clearTimeout(timer);
      catalogListeners.delete(res);
    });
  });
  app.use(path, (req, _res, next) => {
    if (!workflowManager(req.user)) throw new HttpError(403, '没有管理审批流程的权限。');
    next();
  });
  mountAssignments(app, { path, pool, transaction, audit, identity, text });
  function assertManaged(user, row) {
    if (!row || !canManage(user, row)) throw new HttpError(404, '该流程不存在或当前账号无权管理。');
  }

  app.get(path, async (req, res) => {
    const rows = await eligibleDefinitions(pool, req.user, true);
    const group = admin(req.user);
    const scope = [group, req.user.organizationBranchId, managedUnit(req.user)];
    const [accounts, organizations, groups, orgUnits, positions, jobGrades] = await Promise.all([
      pool.query(`SELECT id, name, username, workflow_access -> 'approve' AS "approveKinds",
        organization_branch_id AS "organizationId", (SELECT name FROM org_units WHERE id=u.primary_org_id) AS organization
        FROM users u WHERE ${activeDirectoryAccount('u')} AND ($1 OR (organization_branch_id IS NOT DISTINCT FROM $2
          AND ($3::int IS NULL OR primary_org_id=$3))) ORDER BY name, username`, scope),
      pool.query(`SELECT id, name FROM branches WHERE deleted_at IS NULL AND ($1 OR id=$2) ORDER BY name`,
        [group, req.user.organizationBranchId]),
      pool.query('SELECT id,name FROM workflow_assignment_groups ORDER BY name'),
      pool.query(`SELECT id,name,kind,parent_id AS "parentId" FROM org_units WHERE org_unit_active(id)
        AND ($1 OR (company_branch_id IS NOT DISTINCT FROM $2 AND ($3::int IS NULL OR id=$3))) ORDER BY sort_order,name`, scope),
      pool.query(`SELECT p.id,p.name,p.grade,o.name AS organization FROM org_positions p LEFT JOIN org_units o ON o.id=p.org_id
        WHERE p.active AND p.deleted_at IS NULL AND (p.org_id IS NULL OR org_unit_active(p.org_id))
        AND ($1 OR p.org_id IS NULL OR (o.company_branch_id IS NOT DISTINCT FROM $2 AND ($3::int IS NULL OR o.id=$3)))
        ORDER BY p.name,p.grade`, scope),
      workflowJobGrades(pool),
    ]);
    const all = await workflowCatalog(pool);
    res.json({ definitions: rows.map(entry), templates: all.filter(row => row.available && !row.archived),
      accounts: accounts.rows, organizations: organizations.rows, groups: groups.rows,
      orgUnits:orgUnits.rows, positions:positions.rows, jobGrades,
      roles: Object.entries(roles).map(([id, { label }]) => ({ id, label })),
      deliveryChannels: group ? [...workflowDeliveries().keys()] : [] });
  });

  app.post(path, async (req, res) => {
    const body = req.body ?? {};
    const kind = 'custom-' + randomUUID();
    const candidate = await transaction(pool, async db => {
      const source = body.source ? await getTemplate(db, body.source) : null;
      if (body.source) assertManaged(req.user, source);
      const initial = body.definition ?? (source ? entry(source) : {
        name: body.name, category: body.category, form: { name: '申请表', reason: '申请说明', fields: [] }, nodes: starter,
      });
      const document = await normalizeGradeNames(db, normalizeDraft(kind, { ...initial, name: body.name || initial.name, category: body.category || initial.category,
        iconImage:body.iconImage ?? initial.iconImage },
        identity, text, roleKeys));
      const { rows: [saved] } = await db.query(`INSERT INTO workflow_templates
        (kind,name,category,revision,nodes,owner_id,organization_id,draft,published,enabled)
        VALUES($1,$2,$3,1,$4,$5,$6,$7,false,false) RETURNING *`,
      [kind, document.name, document.category, JSON.stringify(starter), req.user.id, req.user.organizationBranchId, document]);
      await audit(db, req.user, 'workflow.template.create', 'workflow_templates', kind);
      return entry(saved);
    });
    res.status(201).json(candidate);
  });

  app.put(path + '/:kind', async (req, res) => {
    const result = await transaction(pool, async db => {
      const row = await getTemplate(db, req.params.kind, true);
      assertManaged(req.user, row);
      if (row.deleted_at) throw new HttpError(409, '请先从回收站恢复此流程。');
      if (row.draft_revision !== req.body?.draftRevision) throw new HttpError(409, '模板已更新，请刷新后重新编辑。');
      const publish = req.body.publish === true;
      const document = await normalizeGradeNames(db, normalizeDraft(row.kind, req.body, identity, text, roleKeys, { draft: !publish }));
      if (publish) {
        await db.query('SELECT pg_advisory_xact_lock(68104010)');
        checkedGraph(document);
        await publishingChecks(db, document, req.user, row);
        document.peopleScope = admin(req.user) ? null : { branchId:row.organization_id, unitId:managedUnit(req.user) };
        const revision = row.published ? row.revision + 1 : 1;
        const update = await db.query(`UPDATE workflow_templates SET name=$2,category=$3,form_schema=$4,nodes=$5,
          settings=$6,revision=$7,published=true,enabled=true,draft=NULL,draft_revision=draft_revision+1,updated_at=now()
          WHERE kind=$1 RETURNING *`, [row.kind, document.name, document.category, document.form,
          JSON.stringify(document.nodes), { initiator: document.initiator, icon: document.icon, iconImage:document.iconImage,
            channels:document.channels, peopleScope:document.peopleScope }, revision]);
        await db.query('INSERT INTO workflow_versions(kind,revision,definition,published_by) VALUES($1,$2,$3,$4)',
          [row.kind, revision, { ...document, revision }, req.user.id]);
        await audit(db, req.user, 'workflow.template.publish', 'workflow_templates', row.kind, { revision });
        return entry(update.rows[0]);
      }
      const { rows: [saved] } = await db.query(`UPDATE workflow_templates SET draft=$2,draft_revision=draft_revision+1,updated_at=now()
        WHERE kind=$1 RETURNING *`, [row.kind, document]);
      return entry(saved);
    });
    if (req.body.publish === true) notifyCatalogChange();
    res.json(result);
  });

  app.post(path + '/:kind/preview', async (req, res) => {
    const row = await getTemplate(pool, req.params.kind);
    assertManaged(req.user, row);
    const document = await normalizeGradeNames(pool, normalizeDraft(row.kind, req.body, identity, text, roleKeys, { draft: false }));
    const graph = checkedGraph(document, { preview: true });
    await publishingChecks(pool, graph, req.user, row, true);
    const actor = req.user;
    const initiatorId = req.body?.initiatorId == null ? actor.id : identity(req.body.initiatorId);
    let initiatorName = actor.name;
    if (initiatorId !== actor.id) {
      const { rows: [person] } = await pool.query(`SELECT name FROM users u WHERE id=$1 AND ${activeDirectoryAccount('u')}
        AND ($2 OR (organization_branch_id IS NOT DISTINCT FROM $3 AND ($4::int IS NULL OR primary_org_id=$4)))`,
      [initiatorId, admin(actor), actor.organizationBranchId, managedUnit(actor)]);
      if (!person) throw new HttpError(400, '请选择管理范围内的有效发起人。');
      initiatorName = person.name;
    }
    const usesDerivedValues = graph.form.fields.some(field =>
      field.calculation || field.valueSource || field.showWhen?.field === workflowInitiatorField.key);
    const values = usesDerivedValues
      ? workflowFormData(graph.form, req.body?.values, row.kind, { preview: true, initiatorId, initiatorName }) : req.body?.values;
    const organization = req.body?.organization == null ? String(actor.organizationBranchId ?? 'group') : String(req.body.organization);
    const plan = await traceWorkflowPlan(pool, graph, { ...values, organization }, { initiatorId, initiatorName });
    res.json({ steps: plan.map(({id,name,kind,dependsOn})=>({id,name,kind,dependsOn})) });
  });

  app.get(path + '/:kind/versions', async (req, res) => {
    const row = await getTemplate(pool, req.params.kind);
    assertManaged(req.user, row);
    const { rows } = await pool.query(`SELECT revision, definition, published_at AS "publishedAt"
      FROM workflow_versions WHERE kind=$1 ORDER BY revision DESC LIMIT 100`, [row.kind]);
    res.json({ items: rows });
  });

  app.post(path + '/:kind/action', async (req, res) => {
    const { action, revision } = req.body ?? {};
    const result = await transaction(pool, async db => {
      const row = await getTemplate(db, req.params.kind, true);
      assertManaged(req.user, row);
      let draft = row.draft, enabled = row.enabled, removed = row.deleted_at;
      if (action === 'archive') {
        removed = new Date();
        enabled = false;
      } else if (action === 'restore') removed = null;
      else if (action === 'enable' && !removed && row.published) enabled = true;
      else if (action === 'disable') enabled = false;
      else if (action === 'reset' && row.preset && !removed) draft = { ...defaults(row.kind), initiator: { mode: 'all', values: [] } };
      else if (action === 'rollback' && !removed) {
        const { rows: [version] } = await db.query('SELECT definition FROM workflow_versions WHERE kind=$1 AND revision=$2', [row.kind, identity(revision)]);
        if (!version) throw new HttpError(404, '找不到该历史版本。');
        draft = await normalizeGradeNames(db, version.definition);
      } else throw new HttpError(400, '该流程当前不能执行此操作。');
      const { rows: [saved] } = await db.query(`UPDATE workflow_templates SET draft=$2, enabled=$3, deleted_at=$4,
        draft_revision=draft_revision+1,updated_at=now() WHERE kind=$1 RETURNING *`, [row.kind, draft, enabled, removed]);
      await audit(db, req.user, 'workflow.template.' + action, 'workflow_templates', row.kind);
      return entry(saved);
    });
    if (['archive','restore','enable','disable'].includes(action)) notifyCatalogChange();
    res.json(result);
  });

  app.post(path + '/reset-all', async (req, res) => {
    if (!admin(req.user)) throw new HttpError(403, '仅系统管理员可批量重置预制模板。');
    await transaction(pool, async db => {
      for (const [kind, definition] of Object.entries(workflowPresets)) {
        await db.query(`UPDATE workflow_templates SET draft=$2, draft_revision=draft_revision+1, deleted_at=NULL,
          updated_at=now() WHERE kind=$1 AND preset`, [kind, { ...definition, initiator: { mode:'all', values: [] } }]);
      }
      await audit(db, req.user, 'workflow.template.reset-all', 'workflow_templates', null);
    });
    notifyCatalogChange();
    res.json({ ok: true });
  });

  return notifyAccessChange;
}

async function publishingChecks(db, document, user, row, preview = false) {
  if (!preview && document.form.paymentLedger) {
    if (!admin(user)) throw new HttpError(403, '付款回填台账须由系统管理员发布。');
    if (Object.values(document.form.paymentLedger).some(key => !key)) {
      throw new HttpError(400, '请选择用于回填的所属项目、付款合同、付款类型、付款金额和发票附件字段。字段须必填且始终显示。');
    }
    if (!document.nodes.some(node => node.kind === 'approval')) {
      throw new HttpError(400, '启用付款回填的流程须包含审批节点。');
    }
  }
  if (!preview && document.channels.length && (!admin(user) ||
    document.channels.some(channel=>!workflowDeliveries().has(channel)))) {
    throw new HttpError(400,'外部通知须由系统管理员选择已配置的机器人。');
  }
  const explicit = document.nodes.flatMap(node => [
    ...(node.reviewers ?? []), ...(node.recipients ?? []),
  ]).concat(
    document.initiator.mode === 'users' ? document.initiator.values : [],
    document.form.fields.filter(field => field.showWhen?.field === workflowInitiatorField.key)
      .map(field => Number(field.showWhen.value)),
  );
  const ids = [...new Set(explicit)];
  if (!preview && ids.length) {
    const present = await db.query(`SELECT id FROM users u WHERE id=ANY($1::int[]) AND ${activeDirectoryAccount('u')}
      AND ($2 OR (organization_branch_id IS NOT DISTINCT FROM $3 AND ($4::int IS NULL OR primary_org_id=$4)))`,
    [ids, admin(user), row.organization_id, managedUnit(user)]);
    if (present.rowCount !== ids.length) throw new HttpError(400, '流程包含停用或超出管理范围的账号。');
  }
  const reviewers = [...new Set(document.nodes.filter(node=>node.kind==='approval' && node.assignment.mode==='users')
    .flatMap(node=>node.reviewers))];
  if (!preview && row.published && reviewers.length) {
    const {rowCount} = await db.query("SELECT id FROM users WHERE id=ANY($1::int[]) AND workflow_access -> 'approve' ? $2",
      [reviewers, document.kind]);
    if (rowCount !== reviewers.length) throw new HttpError(400, '所选审批人中存在未获此流程审批权限的账号。');
  }
  if (!preview) {
    const people = [document.initiator, ...document.nodes.flatMap(node => [node.assignment,node.recipientSelection])]
      .filter(Boolean);
    const orgValues = [...new Set(people.filter(item => item.mode === 'organizations').flatMap(item => item.values))];
    const newUnits = [...new Set([...orgValues, ...document.nodes.flatMap(node => (node.rules ?? [])
      .filter(rule => rule.field === 'organization').map(rule => rule.value))].filter(orgKey).map(value => Number(value.slice(4))))];
    const positions = [...new Set(people.filter(item => item.mode === 'positions').flatMap(item => item.values))];
    const grades = [...new Set(people.filter(item => item.mode === 'grades').flatMap(item => item.values))];
    const group = admin(user);
    const department = managedUnit(user);
    if (!group && orgValues.some(value => !orgKey(value) && (department || value !== (row.organization_id ?? 'group')))) {
      throw new HttpError(400,'请选择管理范围内的审批组织。');
    }
    const scope = [group,row.organization_id,department];
    if (newUnits.length) {
      const valid = await db.query(`SELECT id FROM org_units WHERE id=ANY($1::int[]) AND org_unit_active(id)
        AND ($2 OR (company_branch_id IS NOT DISTINCT FROM $3 AND ($4::int IS NULL OR id=$4)))`, [newUnits,...scope]);
      if (valid.rowCount !== newUnits.length) throw new HttpError(400,'请选择管理范围内的启用组织。');
    }
    if (grades.length) {
      if (grades.some(value => typeof value !== 'number')) throw new HttpError(400, '请从职级字典重新选择旧职级。');
      const valid = await db.query(`SELECT id FROM data_dictionaries
        WHERE id=ANY($1::int[]) AND category='job_grades' AND active AND deleted_at IS NULL FOR SHARE`, [grades]);
      if (valid.rowCount !== grades.length) throw new HttpError(400, '请选择已启用的职级。');
    }
    if (positions.length) {
      const valid = await db.query(`SELECT p.id FROM org_positions p LEFT JOIN org_units o ON o.id=p.org_id
        WHERE p.id=ANY($1::int[]) AND p.active AND p.deleted_at IS NULL AND (p.org_id IS NULL OR org_unit_active(p.org_id))
        AND ($2 OR p.org_id IS NULL OR (o.company_branch_id IS NOT DISTINCT FROM $3 AND ($4::int IS NULL OR o.id=$4)))
        FOR SHARE OF p`, [positions,...scope]);
      if (valid.rowCount !== positions.length) throw new HttpError(400,'请选择管理范围内的启用岗位。');
    }
  }
  const children = document.nodes.filter(node => node.kind === 'subflow').map(node => node.workflowKind);
  const path = new Set([document.kind]);
  async function checkChild(kind) {
    if (path.has(kind)) throw new HttpError(400, '子流程不能循环引用。');
    const child = await getTemplate(db, kind);
    if (!child?.published || !child.enabled || child.deleted_at || (!admin(user) && child.organization_id !== row.organization_id)) {
      throw new HttpError(400, '请选择已发布且有权限使用的子流程。');
    }
    path.add(kind);
    for (const node of child.nodes) if (node.kind === 'subflow') await checkChild(node.workflowKind);
    path.delete(kind);
  }
  for (const child of children) await checkChild(child);
}

function mountAssignments(app, { path, pool, transaction, audit, identity, text }) {
  const requireAdmin = (req, _res, next) => {
    if (!admin(req.user)) throw new HttpError(403, '仅系统管理员可配置审批人员关系。');
    next();
  };
  app.get(path + '/assignments', requireAdmin, async (_req, res) => {
    const [groups, departments, supervisors] = await Promise.all([
      pool.query('SELECT id,name,members FROM workflow_assignment_groups ORDER BY name'),
      pool.query(`SELECT CASE WHEN o.kind='group' THEN 'group' ELSE o.branch_id::text END AS organization, l.user_id AS leader
        FROM org_unit_leaders l JOIN org_units o ON o.id=l.org_id
        WHERE l.kind='primary' AND o.kind IN ('group','company') AND o.deleted_at IS NULL`),
      pool.query('SELECT id AS employee, supervisor_id AS supervisor FROM users WHERE supervisor_id IS NOT NULL AND deleted_at IS NULL'),
    ]);
    res.json({ groups: groups.rows, departments: departments.rows, supervisors: supervisors.rows });
  });

  app.put(path + '/assignments', requireAdmin, async (req, res) => {
    const body = req.body ?? {};
    await transaction(pool, async db => {
      if (body.type === 'group') {
        const members = validIds(body.members, identity);
        if (!members.length) throw new HttpError(400, '请选择审批组成员。');
        const name = text(body.name, '审批组名称', 60);
        if (body.id) await db.query('UPDATE workflow_assignment_groups SET name=$2,members=$3 WHERE id=$1', [identity(body.id), name, members]);
        else await db.query('INSERT INTO workflow_assignment_groups(name,members) VALUES($1,$2)', [name, members]);
      } else if (body.type === 'department') {
        await db.query('SELECT pg_advisory_xact_lock(68104004)');
        const branch = body.organization === 'group' ? null : identity(body.organization);
        const {rows:[unit]} = await db.query(`SELECT id FROM org_units WHERE (branch_id=$1 OR ($1 IS NULL AND kind='group'))
          AND org_unit_active(id)`,[branch]);
        if (!unit) throw new HttpError(400,'请选择有效的组织。');
        const leader = body.leader === null ? null : identity(body.leader);
        if (leader && !(await db.query(`SELECT FROM users u WHERE id=$1 AND ${activeDirectoryAccount('u')}`,[leader])).rowCount) {
          throw new HttpError(400,'请选择在职负责人。');
        }
        const {rows:[before]} = await db.query("DELETE FROM org_unit_leaders WHERE org_id=$1 AND kind='primary' RETURNING user_id AS leader",[unit.id]);
        if (leader) await db.query(`INSERT INTO org_unit_leaders(org_id,user_id,kind) VALUES($1,$2,'primary')
          ON CONFLICT (org_id,user_id) DO UPDATE SET kind='primary',sort_order=0`,[unit.id,leader]);
        await organizationAudit(db,req.user,{action:'unit.leader',entity:'unit',entityId:unit.id,orgId:unit.id,
          before:{leaderId:before?.leader ?? null,companyBranchId:branch},after:{leaderId:leader,companyBranchId:branch}});
      } else if (body.type === 'supervisor') {
        await db.query('SELECT pg_advisory_xact_lock(68104004)');
        await db.query('SELECT pg_advisory_xact_lock(68104002)');
        const employee = identity(body.employee);
        const supervisor = body.supervisor === null ? null : identity(body.supervisor);
        const before = await readOrganizationPerson(db,employee,true);
        await checkOrganizationSupervisor(db,{level:'group',ids:null},supervisor,employee,before.supervisorId);
        await db.query('UPDATE users SET supervisor_id=$2 WHERE id=$1',[employee,supervisor]);
        await organizationAudit(db,req.user,{action:'person.supervisor',entity:'person',entityId:employee,orgId:before.orgId,
          before,after:await readOrganizationPerson(db,employee)});
      } else throw new HttpError(400, '无效的审批人员关系。');
      await audit(db, req.user, 'workflow.assignment.save', 'workflow_templates', null, { type: body.type });
    });
    res.json({ ok: true });
  });
}
