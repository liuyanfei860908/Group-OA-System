import { activeBranchIds } from './branch-scope.js';
import { HttpError } from './errors.js';
import { activeDirectoryAccount, orgKey, organizationContext, workflowDirectoryPeople } from './organization-workflow.js';
import { publishedWorkflow } from './workflow-definitions.js';
import { workflowFormData, workflowMatches } from './workflow-form.js';

const unique = values => [...new Set(values)];
const invalidPath = () => new HttpError(409, '流程含有循环、断开的连线或提前汇合的并行分支。');

async function expandPlan(db, definition, values, organization, { preview = false, initiatorId, initiatorName }) {
  const plan = [];
  const children = new Map();
  const calling = new Set();
  let traversed = 0;

  async function childDefinition(kind) {
    if (calling.has(kind)) throw new HttpError(409, '子流程不能循环引用。');
    if (!children.has(kind)) {
      if (definition.childDefinitions) {
        const snapshot = definition.childDefinitions[kind];
        if (!snapshot) throw new HttpError(409, '找不到申请使用的子流程版本。');
        children.set(kind, snapshot);
      } else {
        const { rows: [row] } = await db.query(`SELECT * FROM workflow_templates
          WHERE kind=$1 AND published AND enabled AND deleted_at IS NULL`, [kind]);
        if (!row) throw new HttpError(409, '引用的子流程已停用或尚未发布。');
        children.set(kind, publishedWorkflow(row));
      }
    }
    return children.get(kind);
  }

  function childData(child, parent, input) {
    const parentTypes = new Map((parent.form?.fields ?? []).map(field => [field.key, field.type]));
    const fields = child.form?.fields ?? [];
    const inputFields = fields.filter(field => parentTypes.get(field.key) === field.type && Object.hasOwn(input, field.key));
    const mapped = Object.fromEntries(inputFields.map(field => [field.key, input[field.key]]));
    const form = preview ? { ...child.form, fields: fields.map(field => ({ ...field, required: false })) } : child.form;
    try {
      return workflowFormData(form, mapped, child.kind, { initiatorId, initiatorName });
    } catch (error) {
      if (!(error instanceof HttpError) || preview) throw error;
      throw new HttpError(409, '子流程「' + child.name + '」需要与主流程兼容的申请数据。' + error.message);
    }
  }

  async function workflow(current, input, prefix, label, incoming, visibleFields) {
    if (!Array.isArray(current.nodes) || current.nodes.some(node => typeof node?.id !== 'string')) throw invalidPath();
    const nodes = new Map(current.nodes.map(node => [node.id, node]));
    const visited = new Set();
    const data = { ...input, organization:String(organization.branch) };
    if (nodes.size !== current.nodes.length || nodes.get('start')?.kind !== 'start') throw invalidPath();
    calling.add(current.kind);

    async function segment(first, stop, dependencies) {
      let id = first;
      let dependsOn = dependencies;
      while (id !== stop || stop === undefined) {
        const node = nodes.get(id);
        if (!node || visited.has(id)) throw invalidPath();
        if (++traversed > 1000) throw new HttpError(409, '展开后的流程超过 1000 个节点，请缩减并行分支或子流程。');
        visited.add(id);
        id = node.next;
        if (node.kind === 'start') continue;
        if (node.kind === 'condition') {
          if (!Array.isArray(node.rules) || node.rules.some(rule => typeof rule?.target !== 'string')) throw invalidPath();
          id = node.rules.find(rule => rule.field === 'organization' && orgKey(rule.value)
            ? organization.units.includes(rule.value) === (rule.operator === 'eq')
            : workflowMatches(data[rule.field], rule))?.target ?? node.next;
          continue;
        }
        if (node.kind === 'parallel') {
          if (!Array.isArray(node.branches) || node.branches.length < 2 || !nodes.has(node.next) ||
              node.branches.includes(node.next) || new Set(node.branches).size !== node.branches.length) throw invalidPath();
          const tails = [];
          for (const branch of node.branches) tails.push(...await segment(branch, node.next, dependsOn));
          dependsOn = unique(tails);
          continue;
        }
        if (node.kind === 'subflow') {
          const child = await childDefinition(node.workflowKind);
          const childLabel = label + (node.name || child.name) + ' / ';
          const parentTypes = new Map((current.form?.fields ?? []).map(field => [field.key, field.type]));
          const childFields = child.form.fields.filter(field => parentTypes.get(field.key) === field.type &&
            (!visibleFields || visibleFields.includes(field.key))).map(({key}) => key);
          dependsOn = await workflow(child, childData(child, current, input), prefix + node.id + '/', childLabel, dependsOn, childFields);
          continue;
        }
        if (!['approval', 'cc', 'end'].includes(node.kind)) throw invalidPath();
        const plannedId = prefix + node.id;
        const planned = { ...node, id: plannedId, name: label + (node.name ?? '结束'), grantKind: current.kind,
          grantRevision: current.revision, dependsOn, reviewers: [], ...(visibleFields && { visibleFields }) };
        if (current.peopleScope) planned.peopleScope = current.peopleScope;
        if (node.kind === 'approval') planned.assignment = node.assignment ?? { mode: 'users', values: node.reviewers ?? [] };
        if (node.returnTarget) planned.returnTarget = prefix + node.returnTarget;
        plan.push(planned);
        dependsOn = [plannedId];
        if (node.kind === 'end') {
          if (stop !== undefined) throw invalidPath();
          return dependsOn;
        }
      }
      return dependsOn;
    }

    try {
      return await segment('start', undefined, incoming);
    } finally {
      calling.delete(current.kind);
    }
  }

  await workflow(definition, values ?? {}, '', '', []);
  return plan;
}

export async function traceWorkflowPlan(db, definition, values, { initiatorId, initiatorName }) {
  const selected = values?.organization;
  const unitId = orgKey(selected) ? Number(selected.slice(4)) : null;
  const branchId = unitId ? (await db.query('SELECT company_branch_id AS id FROM org_units WHERE id=$1',[unitId])).rows[0]?.id :
    (orgKey('org:' + selected) ? Number(selected) : null);
  return expandPlan(db, definition, values, await organizationContext(db,unitId,branchId), { preview: true, initiatorId, initiatorName });
}

export function selectableApprovals(definition) {
  const selected=[];
  function walk(current,prefix,parents) {
    if (parents.has(current.kind)) return;
    const active=new Set([...parents,current.kind]);
    for (const node of current.nodes) {
      if (node.kind==='approval' && node.assignment?.mode==='self') selected.push({id:prefix+node.id,name:node.name,grantKind:current.kind});
      if (node.kind==='subflow' && definition.childDefinitions?.[node.workflowKind]) {
        walk(definition.childDefinitions[node.workflowKind],prefix+node.id+'/',active);
      }
    }
  }
  walk(definition,'',new Set());
  return selected;
}

export async function buildWorkflowPlan(db, definition, values, actor, chosen = {}, previousPlan = []) {
  const organizationId = actor.organizationBranchId ?? null;
  const organization = await organizationContext(db,actor.primaryOrgId,organizationId);
  const plan = await expandPlan(db, definition, values, organization, { initiatorId: actor.id, initiatorName: actor.name });
  const previous = new Map(previousPlan.map(node => [node.id,node]));
  const available = new Map();
  const groups = new Map();
  let leader, supervisor;
  const scope = activeBranchIds('u');

  async function eligible(node) {
    if (!available.has(node.grantKind)) {
      const { rows } = await db.query(`SELECT u.id,u.organization_branch_id AS "branchId",u.primary_org_id AS "unitId",
        ARRAY(SELECT role FROM user_roles WHERE user_id=u.id) AS roles
        FROM users u WHERE ${activeDirectoryAccount('u')} AND u.id<>$1 AND u.workflow_access -> 'approve' ? $2
        AND (${scope} IS NULL OR $3::int=ANY(${scope})) ORDER BY u.id`, [actor.id, node.grantKind, organizationId]);
      available.set(node.grantKind, rows);
    }
    const rows = available.get(node.grantKind);
    const limits = node.peopleScope;
    return limits ? rows.filter(person => person.branchId===limits.branchId && (!limits.unitId || person.unitId===limits.unitId)) : rows;
  }

  async function selected(node) {
    const assignment = node.assignment;
    if (assignment.mode === 'department') {
      if (!leader) {
        const { rows } = await db.query(`SELECT user_id AS id FROM org_unit_leaders WHERE org_id=$1 AND org_unit_active(org_id)
          ORDER BY (kind='primary') DESC,sort_order,user_id`, [organization.units.length ? Number(organization.units[0].slice(4)) : null]);
        leader = rows.map(row => row.id);
      }
      return leader;
    }
    if (assignment.mode === 'supervisor') {
      if (!supervisor) {
        const { rows:[person] } = await db.query(`SELECT supervisor_id AS id FROM users WHERE id=$1`, [actor.id]);
        supervisor = person?.id ? [person.id] : [];
      }
      return supervisor;
    }
    if (assignment.mode === 'group') {
      const missing = assignment.values.filter(id => !groups.has(id));
      if (missing.length) {
        const { rows } = await db.query('SELECT id,members FROM workflow_assignment_groups WHERE id=ANY($1::int[])', [missing]);
        for (const id of missing) groups.set(id, []);
        for (const row of rows) groups.set(row.id, row.members);
      }
      return assignment.values.flatMap(id => groups.get(id));
    }
    if (assignment.mode === 'self') {
      const selection = chosen && Object.hasOwn(chosen, node.id) ? chosen[node.id] : [];
      return Array.isArray(selection) ? selection : [selection];
    }
    if (['organizations','positions','grades'].includes(assignment.mode)) return workflowDirectoryPeople(db,assignment);
    return assignment.mode === 'users' ? assignment.values : [];
  }

  for (const node of plan) {
    if (previous.has(node.id) && ['approval','cc','end'].includes(node.kind)) {
      const snapshot = previous.get(node.id);
      node.reviewers = snapshot.reviewers ?? node.reviewers;
      node.recipients = snapshot.recipients ?? node.recipients;
      continue;
    }
    if (node.kind === 'cc' && node.recipientSelection && node.recipientSelection.mode !== 'users') {
      const selection = node.recipientSelection;
      if (selection.mode === 'roles') {
        const {rows} = await db.query(`SELECT u.id FROM users u WHERE ${activeDirectoryAccount('u')}
          AND u.organization_branch_id IS NOT DISTINCT FROM $2
          AND EXISTS(SELECT FROM user_roles r WHERE r.user_id=u.id AND r.role=ANY($1::text[]))`, [selection.values,organizationId]);
        node.recipients=rows.map(row=>row.id);
      } else node.recipients = await workflowDirectoryPeople(db,selection);
    }
    if (['cc','end'].includes(node.kind) && node.peopleScope && node.recipients?.length) {
      const {rows} = await db.query(`SELECT id FROM users WHERE id=ANY($1::int[]) AND organization_branch_id IS NOT DISTINCT FROM $2
        AND ($3::int IS NULL OR primary_org_id=$3)`, [node.recipients,node.peopleScope.branchId,node.peopleScope.unitId]);
      node.recipients = rows.map(row => row.id);
    }
    if (node.kind !== 'approval') continue;
    const accounts = await eligible(node);
    if (node.assignment.mode === 'roles') {
      const roles = new Set(node.assignment.values);
      node.reviewers = accounts.filter(account => account.roles.some(role => roles.has(role))).map(account => account.id);
    } else {
      const ids = (await selected(node)).map(String);
      const allowed = new Map(accounts.map(account => [String(account.id),account.id]));
      node.reviewers = unique(ids.filter(id => allowed.has(id)).map(id => allowed.get(id)));
      if (node.assignment.mode === 'department') node.reviewers = node.reviewers.slice(0,1);
    }
    if (!node.reviewers.length) throw new HttpError(409, '节点「' + node.name + '」没有可处理本申请的审批人，请联系管理员。');
  }
  return plan;
}
