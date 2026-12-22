import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import ExcelJS from 'exceljs';
import multer from 'multer';
import { workflowKinds } from '../public/workflow-fields.js';
import { activeBranchIds, branchIds, hasBranch } from './branch-scope.js';
import { HttpError } from './errors.js';
import { activeDirectoryAccount, orgKey, organizationContext } from './organization-workflow.js';
import { workflowFormData, workflowLedgerKinds } from './workflow-form.js';
import { postWorkflowPayment, workflowLedgerOptions } from './ledger.js';
import { readInvoiceDocument } from './invoice-reader.js';
import { buildWorkflowPlan, selectableApprovals } from './workflow-plan.js';
import { freezeWorkflow, publishedWorkflow, workflowKey, workflowManager } from './workflow-definitions.js';
import { enqueueWorkflowDelivery } from './workflow-delivery.js';

const pageSize = 30;
const readUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10485760, files: 1 } }).single('file');
function upload(req,res,next) {
  if (!req.user.workflowAccess?.apply?.length && !req.user.workflowAccess?.approve?.length) {
    return next(new HttpError(403,'没有上传流程附件的权限。'));
  }
  readUpload(req,res,error=>next(error?.code==='LIMIT_FILE_SIZE' ? new HttpError(413,'流程附件单份最大 10 MB。') :
    error ? new HttpError(400,'请选择一份流程附件。') : undefined));
}
const admin = user => user.permissions.includes('system.admin');
const hasAccess = (user, action, kind) => user.organizationActive !== false && (user.workflowAccess?.[action]?.includes(kind) ?? false);
const requestFields = `r.id,r.kind,r.title,r.applicant_id AS "applicantId",r.applicant_name AS "applicantName",
  r.organization_id AS "organizationId",r.organization_unit_id AS "organizationUnitId",
  COALESCE((SELECT name FROM org_units WHERE id=r.organization_unit_id AND kind='department'),
    (SELECT name FROM branches WHERE id=r.organization_id)) AS "organizationName",
  r.status,r.step,COALESCE(r.execution ->> 'currentName',r.nodes -> r.step ->> 'name') AS "stepName",
  r.workflow_name AS "workflowName",r.created_at AS "createdAt",r.updated_at AS "updatedAt",r.lock_version AS "lockVersion"`;
const detailFields = requestFields + `,r.description,r.form_data AS "formData",r.form_schema AS "formSchema",
  r.source_definition AS "sourceDefinition",r.template_revision AS "templateRevision",r.nodes,r.history,r.execution`;
const scope = `($3::integer[] IS NULL OR r.organization_id=ANY($3))`;
const pending = `r.status='pending' AND r.applicant_id<>$1 AND ${scope}
  AND ((r.execution IS NULL AND r.kind=ANY($2::text[]) AND (r.nodes -> r.step -> 'reviewers') @> jsonb_build_array($1::int))
    OR EXISTS(SELECT FROM workflow_tasks t WHERE t.request_id=r.id AND t.grant_kind=ANY($2::text[])
      AND $1=ANY(t.reviewer_ids) AND NOT $1=ANY(t.passed_ids)))`;
const reviewArgs = actor => [actor.id, actor.organizationActive === false ? [] : actor.workflowAccess?.approve ?? [], branchIds(actor)];

export function validateWorkflowAccess(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !['apply','approve'].includes(key)) ||
      ['apply','approve'].some(key => !Array.isArray(value[key]) || value[key].length > 250 || !value[key].every(workflowKey))) {
    throw new HttpError(400, '请选择有效的流程申请与审批权限。');
  }
  return Object.fromEntries(['apply','approve'].map(key => [key, [...new Set(value[key])]]));
}

export async function workflowReviewNotices(db, actor) {
  const { rows } = await db.query(`SELECT 'workflow-' || r.kind AS category,count(*)::integer AS count,max(r.updated_at) AS latest
    FROM workflow_requests r WHERE ${pending} GROUP BY r.kind`, reviewArgs(actor));
  const { rows: [notice] } = await db.query(`SELECT 'workflow-messages' AS category,count(*)::integer AS count,max(created_at) AS latest
    FROM workflow_messages WHERE recipient_id=$1 AND read_at IS NULL`, [actor.id]);
  return notice.count ? [...rows, notice] : rows;
}

async function allowedInitiator(db, actor, { initiator:rule = { mode:'all' }, peopleScope } = {}) {
  if (peopleScope && (peopleScope.branchId !== actor.organizationBranchId ||
    (peopleScope.unitId && peopleScope.unitId !== actor.primaryOrgId))) return false;
  const values = rule.values ?? [];
  if (rule.mode === 'users') return values.includes(actor.id);
  if (rule.mode === 'roles') return actor.roles.some(role => values.includes(role));
  if (rule.mode === 'organizations') {
    const org = await organizationContext(db,actor.primaryOrgId,actor.organizationBranchId);
    return values.some(value => orgKey(value) ? org.units.includes(value) : value === org.branch);
  }
  return true;
}

async function readTemplate(db, kind) {
  const { rows: [row] } = await db.query('SELECT * FROM workflow_templates WHERE kind=$1', [kind]);
  if (!row) throw new HttpError(404, '流程不存在。');
  return row;
}

async function readRecord(db, id, lock = false) {
  const { rows: [record] } = await db.query(`SELECT ${detailFields} FROM workflow_requests r WHERE id=$1${lock ? ' FOR UPDATE OF r' : ''}`, [id]);
  if (!record) throw new HttpError(404, '找不到此申请。');
  return record;
}

async function tasksFor(db, id) {
  return (await db.query(`SELECT node_id AS "nodeId",grant_kind AS "grantKind",reviewer_ids AS "reviewerIds",
    passed_ids AS "passedIds",due_at AS "dueAt" FROM workflow_tasks WHERE request_id=$1 ORDER BY created_at,node_id`, [id])).rows;
}

async function notify(db, record, people, message, canView=false) {
  const recipients = [...new Set(people ?? [])];
  if (!recipients.length) return;
  await db.query(`INSERT INTO workflow_messages(request_id,recipient_id,message,can_view)
    SELECT $1,u.id,$3,$4 FROM users u WHERE u.id=ANY($2::integer[]) AND u.active AND u.deleted_at IS NULL
      AND (u.id=$5 OR (${activeDirectoryAccount('u')} AND (${activeBranchIds('u')} IS NULL OR $6::int=ANY(${activeBranchIds('u')}))))`,
  [record.id, recipients, `${record.title} · ${record.applicantName} · ${message}`, canView,record.applicantId,record.organizationId]);
  await enqueueWorkflowDelivery(db,record,message);
}

const managedDepartment = actor => actor.primaryOrgKind === 'department' ? actor.primaryOrgId : null;
const administrativeView = (actor, record) => admin(actor) || (workflowManager(actor) &&
  (managedDepartment(actor) ? actor.primaryOrgId === record.organizationUnitId : actor.organizationBranchId === record.organizationId));
const taskAllowed = (actor, record, task) => actor.id !== record.applicantId && hasBranch(actor, record.organizationId) &&
  hasAccess(actor,'approve',task.grantKind) && task.reviewerIds.includes(actor.id) && !task.passedIds.includes(actor.id);
const legacyApprover = (actor, record) => record.status === 'pending' && !record.execution && record.applicantId !== actor.id &&
  hasAccess(actor,'approve',record.kind) && hasBranch(actor,record.organizationId) && record.nodes[record.step]?.reviewers.includes(actor.id);
function ccSigner(actor,record,task) {
  if (!record.execution || record.applicantId===actor.id || !hasBranch(actor,record.organizationId) || !hasAccess(actor,'approve',task.grantKind) ||
    record.history.some(entry=>entry.actorId===actor.id && entry.nodeId===task.nodeId && entry.decision==='addsign')) return false;
  return record.execution.plan.some(node=>node.kind==='cc' && node.timing!=='end' && node.allowCountersign &&
    record.execution.done.includes(node.id) && node.recipients?.includes(actor.id) && successors(record.execution.plan,node.id).has(task.nodeId));
}

async function visibleRecord(db, actor, record) {
  const tasks = record.execution && record.status === 'pending' ? await tasksFor(db, record.id) : [];
  const byId = new Map(record.execution?.plan?.map(node => [node.id,node]));
  const mine = tasks.filter(task => byId.has(task.nodeId) && taskAllowed(actor, record, task));
  const owner = record.applicantId === actor.id;
  const manages = administrativeView(actor, record);
  const participated = record.history.some(log => log.actorId === actor.id && hasAccess(actor,'approve',log.grantKind ?? record.kind));
  const copied = !owner && !manages && !mine.length && !participated && hasBranch(actor, record.organizationId) &&
    (await db.query('SELECT 1 FROM workflow_messages WHERE request_id=$1 AND recipient_id=$2 AND can_view LIMIT 1',[record.id, actor.id])).rowCount;
  const legacy = legacyApprover(actor, record);
  if (!owner && !manages && !mine.length && !legacy && !copied && !(participated && hasBranch(actor, record.organizationId))) {
    throw new HttpError(404, '申请不存在或当前账号无权查看。');
  }

  const frozen = tasks.some(task => task.passedIds.length > 0);
  const current = mine.map(task => {
    const node = byId.get(task.nodeId);
    return { nodeId: node.id, name: node.name, grantKind: task.grantKind, mode: node.mode, dueAt: task.dueAt, visibleFields:node.visibleFields,
      allowReturn: node.allowReturn !== false, allowTransfer: node.allowTransfer, allowCountersign: node.allowCountersign,
      requireOpinion: node.requireOpinion, fieldPermissions: Object.fromEntries(
        Object.entries(node.fieldPermissions ?? {}).map(([key,value])=>[key,frozen && value==='edit'?'read':value])), alreadyPassed:task.passedIds.length };
  });
  const { nodes, execution, sourceDefinition, ...detail } = record;
  // Approval snapshots remain server-side, even when later readers have broader access.
  detail.history = record.history.map(({approvedForm, ...entry}) => entry);
  const ccSignTasks = tasks.filter(task=>!mine.includes(task) && byId.has(task.nodeId) && ccSigner(actor,record,task))
    .map(task=>({nodeId:task.nodeId,name:byId.get(task.nodeId).name,grantKind:task.grantKind,copyOnly:true,allowCountersign:true}));
  const restricted = !owner && !manages && execution;
  // Preserve field restrictions when an approver later reads their processed item.
  const visiblePolicies = current.concat(record.history.filter(log => log.actorId === actor.id && log.nodeId &&
    byId.has(log.nodeId) && hasAccess(actor,'approve',log.grantKind ?? record.kind)).map(log => byId.get(log.nodeId)));
  if (restricted && visiblePolicies.length) {
    detail.formData = Object.fromEntries(Object.entries(detail.formData)
      .filter(([key]) => visiblePolicies.some(policy => (!policy.visibleFields || policy.visibleFields.includes(key)) &&
        policy.fieldPermissions?.[key] !== 'hidden')));
  }
  const hideLater = restricted && !copied && !mine.some(task => byId.get(task.nodeId)?.allowNext !== false);
  const steps = execution
    ? execution.plan.filter(node => node.kind === 'approval' && (!hideLater ||
        execution.done.includes(node.id) || tasks.some(task => task.nodeId === node.id))).map(node => node.name)
    : nodes.map(node => node.name);
  const form = detail.formSchema ?? (workflowKinds[record.kind] ? { ...workflowKinds[record.kind], name: record.workflowName } : undefined);
  return { ...detail, formSchema: form, steps, tasks: current, ccSignTasks, canReview: legacy || current.length > 0,
    canReturn: legacy ? nodes[record.step].allowReturn !== false : current.some(task => task.allowReturn),
    canWithdraw: owner && record.status === 'pending' && !record.history.slice(record.history.findLastIndex(log=>log.decision==='resubmit')+1)
      .some(log => ['approve','return','transfer','addsign','auto-approve'].includes(log.decision)),
    ...(owner && sourceDefinition && { selectable:selectableApprovals(sourceDefinition),chosen:execution?.chosen }),
    canResubmit: owner && ['withdrawn','returned'].includes(record.status) && Boolean(sourceDefinition) && hasAccess(actor,'apply',record.kind) };
}

function fileFields(form, data) {
  return (form?.fields ?? []).filter(field => ['file','image'].includes(field.type))
    .flatMap(field => (Array.isArray(data[field.key]) ? data[field.key] : []).map(id => ({ id, key:field.key, image:field.type === 'image' })));
}

async function verifyReferences(db, actor, form, data, requestId = null, previous = {}) {
  const files = fileFields(form,data);
  const ids = [...new Set(files.map(file => file.id))];
  if (ids.length) {
    const { rows } = await db.query(`SELECT id,image,request_id FROM workflow_files WHERE id=ANY($1::integer[])
      AND (request_id IS NULL AND owner_id=$2 OR request_id=$3) FOR UPDATE`, [ids,actor.id,requestId]);
    if (rows.length !== ids.length || files.some(file => {
      const row=rows.find(item=>item.id===file.id);
      return file.image && !row?.image || row?.request_id != null && !previous[file.key]?.includes(file.id);
    })) {
      throw new HttpError(400,'附件不存在、格式不符或不属于此申请。');
    }
  }
  const people = (form?.fields ?? []).filter(field => field.type === 'person' && !field.valueSource && data[field.key])
    .map(field => Number(data[field.key]));
  if (people.length) {
    const unique = [...new Set(people)];
    const { rowCount } = await db.query(`SELECT id FROM users WHERE id=ANY($1::int[]) AND active AND deleted_at IS NULL
      AND ($2::int[] IS NULL OR organization_branch_id=ANY($2))`,[unique,branchIds(actor)]);
    if (rowCount !== unique.length) throw new HttpError(400,'请选择有效且有权限的人员。');
  }
  const organizations = (form?.fields ?? []).filter(field => field.type === 'organization' && data[field.key] && data[field.key] !== 'group')
    .map(field => Number(data[field.key]));
  if (organizations.length) {
    const unique = [...new Set(organizations)];
    const { rowCount } = await db.query('SELECT id FROM branches WHERE id=ANY($1::int[]) AND active AND deleted_at IS NULL AND ($2::int[] IS NULL OR id=ANY($2))',
      [unique,branchIds(actor)]);
    if (rowCount !== unique.length) throw new HttpError(400,'请选择有效且有权限的组织。');
  }
  return ids;
}

async function bindFiles(db, files, requestId) {
  if (files.length) await db.query('UPDATE workflow_files SET request_id=$2 WHERE id=ANY($1::int[])',[files,requestId]);
}

async function resolveLedgerFields(db, actor, form, data, previous = {}) {
  for (const [type, kind] of Object.entries(workflowLedgerKinds)) {
    const fields = (form?.fields ?? []).filter(field => field.type === type && data[field.key]);
    const changed = fields.filter(({ key }) => previous[key]?.id !== data[key]);
    const ids = [...new Set(changed.map(({ key }) => Number(data[key])))];
    const options = ids.length ? await workflowLedgerOptions(db, actor, kind, { ids }) : [];
    const byId = new Map(options.map(option => [String(option.id), { ...option, id: String(option.id) }]));
    for (const { key, label } of fields) {
      const reference = previous[key]?.id === data[key] ? previous[key] : byId.get(data[key]);
      if (!reference && type === 'paymentType') throw new HttpError(400, '请选择已启用的付款类型。');
      if (!reference) throw new HttpError(400, '请选择当前账号有权访问的「' + label + '」。');
      if (type === 'paymentContract' && !reference.partyB?.trim()) {
        throw new HttpError(400, '请先在对下合同台账补全所选合同的乙方。');
      }
      data[key] = reference;
    }
  }
}

const logEntry = (actor, node, decision, comment='', extra={}) => ({
  actorId: actor?.id ?? null, actor:actor?.name ?? '系统', node:node?.name ?? '申请', nodeId:node?.id,
  grantKind:node?.grantKind, decision, comment, at:new Date().toISOString(), ...extra,
});

function successors(plan, start) {
  const affected = new Set([start]);
  for (let expanded = true; expanded;) {
    expanded = false;
    for (const node of plan) if (!affected.has(node.id) && node.dependsOn.some(id => affected.has(id))) {
      affected.add(node.id);
      expanded = true;
    }
  }
  return affected;
}

async function pump(db, record, execution) {
  const done = new Set(execution.done);
  const plan = execution.plan;
  while (true) {
    const next = plan.find(node => node.kind !== 'approval' && !done.has(node.id) && node.dependsOn.every(id => done.has(id)));
    if (!next) break;
    done.add(next.id);
    if (next.kind === 'cc' && next.timing !== 'end') await notify(db,record,next.recipients,'抄送 · '+next.name,true);
    if (next.kind === 'end' && next.outcome === 'rejected') {
      execution.done = [...done];
      return finish(db,record,execution,'rejected');
    }
  }
  execution.done = [...done];
  if (done.size === plan.length) return finish(db,record,execution,'approved');
  const ready = plan.filter(node => node.kind === 'approval' && !done.has(node.id) && node.dependsOn.every(id => done.has(id)));
  if (!ready.length) throw new HttpError(409,'此流程没有可继续的审批节点，请联系管理员。');
  await db.query('DELETE FROM workflow_tasks WHERE request_id=$1 AND NOT node_id=ANY($2::text[])',
    [record.id,ready.map(node => node.id)]);
  for (const node of ready) {
    const dueAt = node.timeoutHours ? new Date(Date.now()+node.timeoutHours*3600000) : null;
    const added = await db.query(`INSERT INTO workflow_tasks(request_id,node_id,grant_kind,reviewer_ids,due_at)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
    [record.id,node.id,node.grantKind,node.reviewers,dueAt]);
    if (added.rowCount) await notify(db,record,node.reviewers,'待审批 · '+node.name);
  }
  execution.currentName = ready.map(node => node.name).join(' / ');
  return 'pending';
}

async function finish(db, record, execution, status) {
  await db.query('DELETE FROM workflow_tasks WHERE request_id=$1',[record.id]);
  execution.currentName = null;
  const final = { approved:'已通过',rejected:'已驳回',withdrawn:'已撤回',returned:'已退回' }[status];
  await notify(db,record,[record.applicantId],final);
  if (['approved','rejected'].includes(status)) {
    const reached = new Set(execution.done);
    const recipients = execution.plan.filter(node => reached.has(node.id) &&
      (node.kind === 'end' || node.kind === 'cc' && node.timing === 'end')).flatMap(node => node.recipients ?? []);
    await notify(db,record,recipients,'流程结束 · '+final,true);
  }
  return status;
}

async function paymentLedgerData(db, record, data) {
  const config = record.formSchema.paymentLedger;
  const contract = data[config.contract];
  const contractId = Number(contract?.id);
  const amount = data[config.amount];
  const files = data[config.invoices];
  if (!contractId || !contract.partyB || !files?.length || !/^\d{1,10}(?:\.\d{1,2})?$/.test(String(amount)) || amount <= 0) {
    throw new HttpError(400, '请填写付款合同、正数付款金额（最多两位小数）并上传发票。');
  }
  const { rows:[linked] } = await db.query(`SELECT project_id FROM contracts
    WHERE id=$1 AND type<>'upstream' AND status='approved' AND deleted_at IS NULL FOR UPDATE`, [contractId]);
  if (!linked) throw new HttpError(409, '付款回填须关联已复核的对下合同。');
  if (config.project && linked.project_id !== Number(data[config.project]?.id)) {
    throw new HttpError(400, '付款合同不属于所选项目，请重新选择合同。');
  }
  const invoices = [];
  const numbers = new Set();
  for (const id of files) {
    const { rows: [file] } = await db.query(`SELECT id,filename,invoice_data,CASE WHEN invoice_data IS NULL THEN bytes END AS bytes
      FROM workflow_files WHERE id=$1 AND request_id=$2`, [id,record.id]);
    if (!file) throw new HttpError(400, '发票附件不存在或不属于本申请。');
    let invoice = file.invoice_data;
    if (!invoice) {
      try {
        invoice = await readInvoiceDocument(file.bytes,file.filename);
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        throw new HttpError(error.status, '「' + file.filename + '」' + error.message);
      }
      if (!invoice.number || !invoice.date || !(Number(invoice.amount) > 0)) {
        throw new HttpError(422, '无法读取「' + file.filename + '」的正数价税合计、发票号码或开票日期，请上传清晰原件。');
      }
      await db.query('UPDATE workflow_files SET invoice_data=$2 WHERE id=$1', [id,invoice]);
    }
    if (numbers.has(invoice.number)) throw new HttpError(409, '本申请重复上传发票 ' + invoice.number + '。');
    numbers.add(invoice.number);
    invoices.push({ id,filename:file.filename,...invoice });
  }
  return { contractId,payee:contract.partyB,amount,invoices };
}

async function persist(db, record, execution, status, history, data=record.formData) {
  const typeKey = record.formSchema?.paymentLedger?.paymentType;
  const paymentTypeId = typeKey ? data[typeKey]?.id : null;
  if (record.formSchema?.paymentLedger && ['pending','approved'].includes(status)) {
    if (typeKey && !paymentTypeId) throw new HttpError(400,'请选择付款类型。');
    const posting = await paymentLedgerData(db,record,data);
    if (status==='approved') {
      if (!execution.plan.some(node => node.kind==='approval' && execution.done.includes(node.id))) {
        throw new HttpError(409, '付款流程至少须完成一个审批节点才能回填台账。');
      }
      await postWorkflowPayment(db,record,{...posting,paymentTypeId});
    }
  }
  const { rows: [result] } = await db.query(`UPDATE workflow_requests r SET execution=$2,status=$3,history=$4,form_data=$5,payment_type_id=$6,
    updated_at=now(),lock_version=lock_version+1,ended_at=CASE WHEN $3 IN ('approved','rejected','withdrawn') THEN now() ELSE NULL END
    WHERE r.id=$1 RETURNING ${detailFields}`, [record.id,execution,status,JSON.stringify(history),data,paymentTypeId]);
  return result;
}

async function eligibleDelegate(db, actor, record, node, id) {
  if (id === actor.id || id === record.applicantId) throw new HttpError(400,'请选择其他有审批权限的人员。');
  const activeScope = activeBranchIds('u');
  const { rowCount } = await db.query(`SELECT id FROM users u WHERE id=$1 AND ${activeDirectoryAccount('u')}
    AND workflow_access -> 'approve' ? $2 AND (${activeScope} IS NULL OR $3::int=ANY(${activeScope}))
    AND (NOT $4::boolean OR (organization_branch_id IS NOT DISTINCT FROM $5 AND ($6::int IS NULL OR primary_org_id=$6)))`,
  [id,node.grantKind,record.organizationId,Boolean(node.peopleScope),node.peopleScope?.branchId,node.peopleScope?.unitId]);
  if (!rowCount) throw new HttpError(400,'该人员没有当前节点的审批权限。');
}

function input(kind, form, body, text, initiator) {
  return { title:text(body?.title,'申请标题',120), description:text(body?.description,form?.reason ?? '申请说明',4000),
    data:workflowFormData(form,body?.formData,kind,{initiatorId:initiator.id,initiatorName:initiator.name}) };
}

function sameSubmission(previous, kind, body, text, initiatorId) {
  if (previous.kind !== kind) throw new HttpError(409,'同一提交编号已用于其他流程。');
  const submitted = input(kind,previous.form_schema,body,text,{id:initiatorId,name:previous.applicant_name});
  const original = { ...previous.form_data };
  for (const { key, type } of previous.form_schema?.fields ?? []) {
    if (Object.hasOwn(workflowLedgerKinds, type) && original[key]?.id) original[key] = original[key].id;
  }
  if (previous.title !== submitted.title || previous.description !== submitted.description || !isDeepStrictEqual(original,submitted.data)) {
    throw new HttpError(409,'同一提交编号已用于不同申请内容，请重新打开表单。');
  }
  return {id:previous.id,created:false};
}

function applicationLookups(db, actor) {
  const scope = branchIds(actor);
  return Promise.all([
    db.query('SELECT id,name FROM branches WHERE active AND deleted_at IS NULL AND ($1::int[] IS NULL OR id=ANY($1)) ORDER BY name',[scope]),
    db.query(`SELECT id,name,username,workflow_access -> 'approve' AS "approveKinds" FROM users u
      WHERE ${activeDirectoryAccount('u')} AND ($1::int[] IS NULL OR organization_branch_id=ANY($1)) ORDER BY name,username`,[scope]),
  ]).then(([org,people]) => ({ organizations:org.rows,accounts:people.rows }));
}

export function mountWorkflows(app, { pool, transaction, audit, identity, text }) {
  const base='/api/workflows';
  const pageOf = req => req.query.page === undefined ? 1 : identity(req.query.page);
  const paged = (rows,page) => ({ items:rows.slice(0,pageSize),hasNext:rows.length>pageSize,page });

  app.get(base+'/ledger-options/:kind', async (req,res) => {
    const rows = await workflowLedgerOptions(pool, req.user, req.params.kind, { query: req.query.q, projectId: req.query.projectId });
    res.json({ items: rows.slice(0,30), hasMore: rows.length > 30 });
  });

  app.get(base+'/applications/:kind', async (req,res) => {
    const kind=req.params.kind, page=pageOf(req);
    const row=await readTemplate(pool,kind);
    const definition=publishedWorkflow(row);
    const {rows}=await pool.query(`SELECT ${requestFields} FROM workflow_requests r WHERE applicant_id=$1 AND kind=$2
      ORDER BY r.id DESC LIMIT $3 OFFSET $4`,[req.user.id,kind,pageSize+1,(page-1)*pageSize]);
    const canApply=hasAccess(req.user,'apply',kind) && await allowedInitiator(pool,req.user,definition);
    const configured=row.published && row.enabled && !row.deleted_at;
    const selectable=canApply && configured ? await freezeWorkflow(pool,definition).then(selectableApprovals).catch(error=>{
      if (!(error instanceof HttpError)) throw error;
      return [];
    }) : [];
    res.json({ ...paged(rows,page),canApply,configured,definition:{kind,name:definition.name,form:definition.form,selectable},
      ...(canApply && configured ? await applicationLookups(pool,req.user) : {}) });
  });

  app.post(base+'/applications/:kind', async (req,res) => {
    const kind=req.params.kind, signedIn=req.user;
    if (!hasAccess(signedIn,'apply',kind)) throw new HttpError(403,'没有此流程的申请权限。');
    const key=req.body?.clientKey;
    if (typeof key !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(key)) throw new HttpError(400,'无效的申请提交编号。');
    const result=await transaction(pool,async db => {
      await db.query('SELECT pg_advisory_xact_lock_shared(68104004)');
      const {rows:[account]}=await db.query(`SELECT name,primary_org_id AS "primaryOrgId",organization_branch_id AS "organizationBranchId",
        workflow_access AS "workflowAccess",ARRAY(SELECT role FROM user_roles WHERE user_id=u.id) AS roles
        FROM users u WHERE u.id=$1 AND ${activeDirectoryAccount('u')}`,[signedIn.id]);
      const actor={...signedIn,...account};
      if (!account || !hasAccess(actor,'apply',kind)) throw new HttpError(403,'没有此流程的申请权限。');
      const row=await readTemplate(db,kind);
      const findSubmission = async () => (await db.query('SELECT id,kind,title,description,applicant_name,form_data,form_schema FROM workflow_requests WHERE applicant_id=$1 AND client_key=$2',
        [actor.id,key])).rows[0];
      const previous = await findSubmission();
      if (previous) return sameSubmission(previous,kind,req.body,text,actor.id);
      if (!row.published || !row.enabled || row.deleted_at) throw new HttpError(409,'该流程尚未启用或发布。');
      const definition=await freezeWorkflow(db,publishedWorkflow(row));
      if (!await allowedInitiator(db,actor,definition)) throw new HttpError(403,'当前账号不在允许发起的范围内。');
      const {title,description,data}=input(kind,definition.form,req.body,text,actor);
      await resolveLedgerFields(db,actor,definition.form,data);
      const organizationId=actor.organizationBranchId ?? null;
      const chosen=req.body?.chosen && typeof req.body.chosen==='object' ? req.body.chosen : {};
      const plan=await buildWorkflowPlan(db,definition,data,actor,chosen);
      const execution={ plan,chosen,done:[],currentName:null };
      const { rows:[record] }=await db.query(`INSERT INTO workflow_requests AS r
        (kind,applicant_id,applicant_name,organization_id,title,description,form_data,template_revision,nodes,client_key,
        workflow_name,form_schema,source_definition,execution,organization_unit_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'[]',$9,$10,$11,$12,$13,$14)
        ON CONFLICT (applicant_id,client_key) DO NOTHING RETURNING ${detailFields}`,
      [kind,actor.id,actor.name,organizationId,title,description,data,definition.revision,key,definition.name,definition.form,definition,execution,actor.primaryOrgId]);
      if (!record) return sameSubmission(await findSubmission(),kind,req.body,text,actor.id);
      const files=await verifyReferences(db,actor,definition.form,data);
      await bindFiles(db,files,record.id);
      const status=await pump(db,record,execution);
      await persist(db,record,execution,status,[]);
      await audit(db,actor,'workflow.submit','workflow_requests',record.id,{kind,version:definition.revision},organizationId);
      return {id:record.id,created:true};
    });
    res.status(result.created?201:200).json({id:result.id});
  });

  app.get(base+'/inbox',async (req,res) => {
    const page=pageOf(req);
    const kind=req.query.kind;
    if (kind !== undefined && !workflowKey(kind)) throw new HttpError(400,'流程编号无效。');
    const {rows}=await pool.query(`SELECT ${requestFields} FROM workflow_requests r WHERE ${pending}
      AND ($4::text IS NULL OR r.kind=$4) ORDER BY r.updated_at DESC,r.id DESC LIMIT $5 OFFSET $6`,
    [...reviewArgs(req.user),kind??null,pageSize+1,(page-1)*pageSize]);
    res.json(paged(rows,page));
  });

  app.get(base+'/requests/:id',async (req,res) => {
    const id=identity(req.params.id);
    const details=await visibleRecord(pool,req.user,await readRecord(pool,id));
    res.json({ ...details,...(details.canResubmit || details.canReview || details.ccSignTasks.length ? await applicationLookups(pool,req.user) : {}) });
  });

  app.post(base+'/requests/:id/resubmit',async (req,res) => {
    const actor=req.user,id=identity(req.params.id);
    const result=await transaction(pool,async db => {
      const record=await readRecord(db,id,true);
      if (record.applicantId!==actor.id || !hasAccess(actor,'apply',record.kind)) throw new HttpError(403,'没有重新提交此申请的权限。');
      if (!['returned','withdrawn'].includes(record.status) || !record.sourceDefinition || record.lockVersion!==req.body?.lockVersion) {
        throw new HttpError(409,'该申请当前不能重新提交，请刷新检查状态。');
      }
      const originalInitiator={id:record.applicantId,name:record.applicantName};
      const {title,description,data}=input(record.kind,record.formSchema,req.body,text,originalInitiator);
      const previous = { ...record.formData };
      for (const field of record.formSchema?.fields ?? []) if (field.type === 'paymentType') delete previous[field.key];
      await resolveLedgerFields(db,actor,record.formSchema,data,previous);
      const chosen=req.body?.chosen ?? record.execution.chosen;
      const oldActor={...actor,...originalInitiator,organizationBranchId:record.organizationId,primaryOrgId:record.organizationUnitId};
      const plan=await buildWorkflowPlan(db,record.sourceDefinition,data,oldActor,chosen);
      const files=await verifyReferences(db,actor,record.formSchema,data,id,record.formData);
      await bindFiles(db,files,id);
      await db.query('UPDATE workflow_requests SET title=$2,description=$3 WHERE id=$1',[id,title,description]);
      const execution={plan,chosen,done:[],currentName:null};
      const edited={...record,title,description};
      const state=await pump(db,edited,execution);
      const result=await persist(db,edited,execution,state,[...record.history,logEntry(actor,null,'resubmit')],data);
      await audit(db,actor,'workflow.resubmit','workflow_requests',id,{kind:record.kind},record.organizationId);
      return visibleRecord(db,actor,result);
    });
    res.json(result);
  });

  app.post(base+'/requests/:id/decision',async (req,res) => {
    const actor=req.user,id=identity(req.params.id),body=req.body??{};
    const valid=['approve','return','withdraw','transfer','addsign'];
    if (!valid.includes(body.decision)) throw new HttpError(400,'无效的流程操作。');
    const comment=body.decision==='return' || (typeof body.comment==='string' && body.comment.trim())
      ? text(body.comment,'处理意见',1000) : '';
    const result=await transaction(pool,async db => {
      const record=await readRecord(db,id,true);
      const detail=await visibleRecord(db,actor,record);
      if (record.status!=='pending') throw new HttpError(409,'申请已经处理，请刷新后查看。');
      if (record.execution && record.lockVersion!==body.lockVersion || !record.execution && record.step!==body.step) {
        throw new HttpError(409,'审批节点已变更，请重新打开。');
      }
      if (body.decision==='withdraw' && (!detail.canWithdraw || (actor.agentScopes && !hasAccess(actor,'apply',record.kind)))) throw new HttpError(403,'只能在首个审批处理前撤回自己的申请。');
      const result=record.execution
        ? await performDecision(db,record,actor,body,comment,identity)
        : await performLegacyDecision(db,record,actor,body,comment);
      await audit(db,actor,'workflow.'+body.decision,'workflow_requests',id,{kind:record.kind,node:body.nodeId,status:result.status},record.organizationId);
      if (['transfer','addsign'].includes(body.decision)) return {status:result.status};
      return visibleRecord(db,actor,result);
    });
    res.json(result);
  });

  app.get(base+'/messages',async (req,res) => {
    const page=pageOf(req);
    const {rows}=await pool.query(`SELECT id,request_id AS "requestId",message,created_at AS "createdAt",read_at AS "readAt"
      FROM workflow_messages WHERE recipient_id=$1 ORDER BY id DESC LIMIT $2 OFFSET $3`,
    [req.user.id,pageSize+1,(page-1)*pageSize]);
    res.json(paged(rows,page));
  });
  app.put(base+'/messages/read',async (req,res) => {
    await pool.query('UPDATE workflow_messages SET read_at=now() WHERE recipient_id=$1 AND read_at IS NULL',[req.user.id]);
    res.json({ok:true});
  });

  mountDataCenter(app,{base,pool,audit,identity,pageOf,paged});
  mountAttachments(app,{base,pool,identity});
}

async function performLegacyDecision(db,record,actor,body,comment) {
  const {decision}=body;
  if (!['approve','return','withdraw'].includes(decision) || (decision!=='withdraw' && !legacyApprover(actor,record))) {
    throw new HttpError(403,'当前账号无权处理此节点。');
  }
  if (decision==='return' && record.nodes[record.step].allowReturn===false) throw new HttpError(403,'此节点不允许退回。');
  const step=decision==='approve' && record.step+1<record.nodes.length ? record.step+1 : record.step;
  const status=decision==='withdraw'?'withdrawn':decision==='return'?'returned':step===record.step?'approved':'pending';
  const history=[...record.history,logEntry(actor,{name:record.stepName,grantKind:record.kind},decision,comment)];
  const {rows:[result]}=await db.query(`UPDATE workflow_requests r SET step=$2,status=$3,history=$4,updated_at=now()
    WHERE id=$1 RETURNING ${detailFields}`,[record.id,step,status,JSON.stringify(history)]);
  if (status!=='pending') await notify(db,record,[record.applicantId],{approved:'已通过',returned:'已退回',withdrawn:'已撤回'}[status]);
  return result;
}

async function performDecision(db,record,actor,body,comment,identity) {
  const {decision}=body, execution=record.execution;
  if (decision==='withdraw') {
    await finish(db,record,execution,'withdrawn');
    return persist(db,record,execution,'withdrawn',[...record.history,logEntry(actor,null,decision,comment)]);
  }
  const active=await tasksFor(db,record.id);
  const mine=active.filter(task=>taskAllowed(actor,record,task) || decision==='addsign' && ccSigner(actor,record,task));
  const task=body.nodeId ? mine.find(item => item.nodeId===body.nodeId) : mine.length===1 ? mine[0] : undefined;
  const node=task && execution.plan.find(item => item.id===task.nodeId);
  if (!node) throw new HttpError(403,'您没有这个待办的审批权限。');
  if (node.requireOpinion && ['approve','return'].includes(decision) && !comment) throw new HttpError(400,'此节点必须填写审批意见。');

  if (decision==='transfer' || decision==='addsign') {
    if (!(decision==='transfer'?node.allowTransfer:node.allowCountersign || ccSigner(actor,record,task))) throw new HttpError(403,'当前节点未开放此操作。');
    const id=identity(body.targetId);
    await eligibleDelegate(db,actor,record,node,id);
    if (task.reviewerIds.includes(id)) throw new HttpError(400,'此人员已在当前审批节点中。');
    if (decision==='transfer') {
      node.reviewers=task.reviewerIds.map(userId => userId===actor.id?id:userId);
      await db.query('UPDATE workflow_tasks SET reviewer_ids=$3 WHERE request_id=$1 AND node_id=$2',[record.id,node.id,node.reviewers]);
      await notify(db,record,[id],'转办 · '+node.name);
    } else {
      const before=body.position==='before';
      if (before && task.passedIds.length) throw new HttpError(409,'本节点已有审批意见，只能在节点后加签。');
      const added={...node,id:'added-'+randomUUID(),name:'加签 · '+node.name,reviewers:[id],mode:'any',
        allowTransfer:false,allowCountersign:false,dependsOn:before?[...node.dependsOn]:[node.id]};
      if (before) node.dependsOn=[added.id];
      else for (const target of execution.plan) target.dependsOn=target.dependsOn.map(key => key===node.id?added.id:key);
      execution.plan.push(added);
      await pump(db,record,execution);
    }
    return persist(db,record,execution,'pending',[...record.history,logEntry(actor,node,decision,comment,{targetId:id})]);
  }

  if (decision==='return') {
    if (node.allowReturn===false) throw new HttpError(403,'此节点未开放退回权限。');
    let status;
    if (node.returnTo==='end') status=await finish(db,record,execution,'rejected');
    else if (node.returnTo==='previous' || node.returnTo==='node') {
      const previous=execution.plan.filter(candidate => candidate.kind==='approval' && execution.done.includes(candidate.id) &&
        successors(execution.plan,candidate.id).has(node.id));
      const selected=node.returnTo==='node' ? previous.find(candidate => candidate.id===node.returnTarget ||
        node.id.includes('/') && candidate.id===node.id.slice(0,node.id.lastIndexOf('/')+1)+node.returnTarget) : previous.at(-1);
      if (!selected) throw new HttpError(409,'该申请的实际流程中没有可退回的指定节点。');
      const affected=successors(execution.plan,selected.id);
      execution.done=execution.done.filter(id => !affected.has(id));
      await db.query('DELETE FROM workflow_tasks WHERE request_id=$1 AND node_id=ANY($2::text[])',[record.id,[...affected]]);
      status=await pump(db,record,execution);
      await notify(db,record,[record.applicantId],'退回重审 · '+selected.name);
    } else status=await finish(db,record,execution,'returned');
    return persist(db,record,execution,status,[...record.history,logEntry(actor,node,decision,comment)]);
  }

  let formData=record.formData;
  if (body.changes && typeof body.changes==='object') {
    const allowed=Object.keys(body.changes);
    if (allowed.some(key => node.fieldPermissions?.[key]!=='edit')) throw new HttpError(403,'表单包含当前节点无权编辑的字段。');
    if (allowed.length) {
      if (active.some(item=>item.passedIds.length)) throw new HttpError(409,'会签已有同意记录，表单已锁定。如需修改请先退回。');
      formData=workflowFormData(record.formSchema,{...formData,...body.changes},record.kind,
        {initiatorId:record.applicantId,initiatorName:record.applicantName});
      await resolveLedgerFields(db,actor,record.formSchema,formData,record.formData);
      const changedValues=Object.fromEntries(allowed.filter(key=>Object.hasOwn(formData,key)).map(key=>[key,formData[key]]));
      const files=await verifyReferences(db,actor,record.formSchema,changedValues,record.id,record.formData);
      await bindFiles(db,files,record.id);
      const routeData=execution.plan.some(item => item.kind==='approval' && item.id.startsWith('added-'));
      if (routeData) throw new HttpError(409,'流程已有临时加签，不能再修改表单数据。');
      const {rows:[person]}=await db.query(`SELECT
        ARRAY(SELECT role FROM user_roles WHERE user_id=u.id) AS roles FROM users u WHERE u.id=$1`,[record.applicantId]);
      const replanned=await buildWorkflowPlan(db,record.sourceDefinition,formData,
        {id:record.applicantId,name:record.applicantName,roles:person.roles,organizationBranchId:record.organizationId,
          primaryOrgId:record.organizationUnitId},execution.chosen,execution.plan);
      const recomputed=new Map(replanned.map(item => [item.id,item]));
      const fixed=new Set([...execution.done,...(await tasksFor(db,record.id)).map(item => item.nodeId)]);
      const old=new Map(execution.plan.map(item => [item.id,item]));
      if ([...fixed].some(id=>{
        const before=old.get(id), after=recomputed.get(id);
        return !after || !before || after.grantKind!==before.grantKind ||
          before.dependsOn.length!==after.dependsOn.length || before.dependsOn.some(dependency=>!after.dependsOn.includes(dependency));
      })) throw new HttpError(409,'修改会改变已经开始的审批路径，请先退回申请人。');
      execution.plan=replanned.map(item => fixed.has(item.id)?old.get(item.id):item);
    }
  }

  const passed=[...task.passedIds,actor.id];
  if (node.mode!=='all' || task.reviewerIds.every(id => passed.includes(id))) execution.done.push(node.id);
  else await db.query('UPDATE workflow_tasks SET passed_ids=$3 WHERE request_id=$1 AND node_id=$2',[record.id,node.id,passed]);
  const status=await pump(db,record,execution);
  if (status==='pending') await notify(db,record,[record.applicantId],'节点已处理 · '+node.name);
  return persist(db,record,execution,status,[...record.history,logEntry(actor,node,'approve',comment,{version:record.lockVersion+1,approvedForm:formData})],formData);
}

export async function cleanWorkflowUploads(db) {
  return db.query(`WITH stale AS (
    SELECT f.id FROM workflow_files f WHERE f.request_id IS NULL AND f.created_at < now()-interval '7 days'
      AND NOT EXISTS (SELECT FROM attachments a WHERE a.workflow_file_id=f.id)
    ORDER BY f.created_at LIMIT 50 FOR UPDATE OF f SKIP LOCKED
  ) DELETE FROM workflow_files f USING stale WHERE f.id=stale.id AND f.request_id IS NULL`);
}

export async function processWorkflowTimeouts(pool,transaction,audit) {
  await transaction(pool,async db => {
    const {rows}=await db.query(`SELECT r.id FROM workflow_requests r WHERE r.status='pending' AND EXISTS (
      SELECT FROM workflow_tasks t WHERE t.request_id=r.id AND due_at IS NOT NULL AND
        ((due_at<=now()+interval '1 hour' AND last_reminded_at IS NULL) OR due_at<=now() AND
          (last_reminded_at<due_at OR last_reminded_at<now()-interval '24 hours')))
      ORDER BY r.updated_at LIMIT 20 FOR UPDATE OF r SKIP LOCKED`);
    for (const {id} of rows) {
      const record=await readRecord(db,id);
      const execution=record.execution;
      if (!execution) continue;
      const {rows:due}=await db.query(`SELECT node_id AS id,reviewer_ids AS reviewers,passed_ids AS passed,due_at AS due,last_reminded_at AS reminded
        FROM workflow_tasks WHERE request_id=$1 AND due_at<=now()+interval '1 hour' ORDER BY due_at`,[id]);
      let history=record.history,state='pending';
      for (const task of due) {
        const node=execution.plan.find(item => item.id===task.id);
        if (!node) continue;
        const expired=Date.parse(task.due)<=Date.now();
        if (expired && node.timeoutAction==='reject') {
          state=await finish(db,record,execution,'rejected');
          history=[...history,logEntry(null,node,'auto-reject','节点超时')];
          break;
        }
        if (expired && node.timeoutAction==='approve') {
          execution.done.push(node.id);
          history=[...history,logEntry(null,node,'auto-approve','节点超时',{version:record.lockVersion+1,approvedForm:record.formData})];
          continue;
        }
        if (!task.reminded || expired && (Date.parse(task.reminded)<Date.parse(task.due) || Date.parse(task.reminded)<Date.now()-86400000)) {
          await notify(db,record,task.reviewers.filter(userId => !task.passed.includes(userId)),(expired?'已超时 · ':'即将超时 · ')+node.name);
          await db.query('UPDATE workflow_tasks SET last_reminded_at=now() WHERE request_id=$1 AND node_id=$2',[id,node.id]);
        }
      }
      if (history!==record.history) {
        const mayPost = state==='pending' && record.formSchema?.paymentLedger;
        if (mayPost) await db.query('SAVEPOINT workflow_timeout_item');
        try {
          if (state==='pending') state=await pump(db,record,execution);
          await persist(db,record,execution,state,history);
          await audit(db,null,'workflow.timeout','workflow_requests',id,{status:state},record.organizationId);
        } catch (error) {
          if (!mayPost || !(error instanceof HttpError)) throw error;
          await db.query('ROLLBACK TO SAVEPOINT workflow_timeout_item');
          await db.query('UPDATE workflow_tasks SET last_reminded_at=now() WHERE request_id=$1 AND due_at<=now()', [id]);
          await notify(db,record,[record.applicantId,...due.flatMap(task=>task.reviewers)],'自动办结未完成 · '+error.message);
          await audit(db,null,'workflow.timeout','workflow_requests',id,{status:'pending',reason:error.message},record.organizationId);
        }
        if (mayPost) await db.query('RELEASE SAVEPOINT workflow_timeout_item');
      }
    }
  });
}

function mountAttachments(app,{base,pool,identity}) {
  app.post(base+'/files',upload,async (req,res) => {
    const actor=req.user,file=req.file;
    if (!file?.size) throw new HttpError(400,'请选择不超过 10 MB 的附件。');
    const image=file.buffer.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) ||
      file.buffer.subarray(0,3).equals(Buffer.from('ffd8ff','hex')) ||
      ['GIF87a','GIF89a'].includes(file.buffer.toString('ascii',0,6)) ||
      file.buffer.toString('ascii',0,4)==='RIFF' && file.buffer.toString('ascii',8,12)==='WEBP';
    const decoded=Buffer.from(file.originalname,'latin1').toString('utf8');
    const filename=(decoded.includes('\ufffd') ? file.originalname : decoded).toWellFormed().replace(/[\/\\\x00-\x1f\x7f]/g,'_')
      .slice(-180)||'附件';
    const {rows:[uploaded]}=await pool.query(`INSERT INTO workflow_files(owner_id,filename,image,bytes)
      VALUES($1,$2,$3,$4) RETURNING id,filename,image`,[actor.id,filename,image,file.buffer]);
    res.status(201).json(uploaded);
  });
  app.get(base+'/files/:id',async (req,res) => {
    const {rows:[file]}=await pool.query(`SELECT id,owner_id,request_id,filename,bytes FROM workflow_files WHERE id=$1`,[identity(req.params.id)]);
    if (!file) throw new HttpError(404,'找不到此附件。');
    if (file.request_id) {
      const record=await visibleRecord(pool,req.user,await readRecord(pool,file.request_id));
      if (!fileFields(record.formSchema,record.formData).some(item => item.id===file.id)) throw new HttpError(404,'当前申请未公开此附件。');
    } else if (file.owner_id!==req.user.id) throw new HttpError(404,'找不到此附件。');
    res.attachment(file.filename).type('application/octet-stream').send(file.bytes);
  });
}

function mountDataCenter(app,{base,pool,audit,identity,pageOf,paged}) {
  const filter=(actor,filters) => {
    const center=workflowManager(actor) && filters.view!=='processed';
    const kind=workflowKey(filters.kind)?filters.kind:null;
    const state=['pending','approved','rejected','returned','withdrawn'].includes(filters.status)?filters.status:null;
    const q=typeof filters.q==='string'?filters.q.trim().slice(0,120):'';
    return [center && admin(actor),center,actor.organizationBranchId,actor.id,kind,state,q,branchIds(actor),
      actor.organizationActive === false ? [] : actor.workflowAccess?.approve??[],managedDepartment(actor)];
  };
  const where=`WHERE ($1 OR ($2 AND (($10::int IS NULL AND r.organization_id IS NOT DISTINCT FROM $3) OR r.organization_unit_id=$10)) OR
    (NOT $2 AND ($8::int[] IS NULL OR r.organization_id=ANY($8)) AND EXISTS(
      SELECT FROM jsonb_array_elements(r.history) AS h
      WHERE h -> 'actorId'=to_jsonb($4::int) AND COALESCE(h ->> 'grantKind',r.kind)=ANY($9::text[])
    )))
    AND ($5::text IS NULL OR r.kind=$5) AND ($6::text IS NULL OR r.status=$6)
    AND ($7='' OR strpos(lower(r.title || ' ' || r.applicant_name),lower($7))>0)`;
  app.get(base+'/data',async (req,res) => {
    const page=pageOf(req);
    const params=filter(req.user,req.query);
    const [items,totals]=await Promise.all([
      pool.query(`SELECT ${requestFields} FROM workflow_requests r ${where} ORDER BY r.updated_at DESC,r.id DESC LIMIT $11 OFFSET $12`,
        [...params,pageSize+1,(page-1)*pageSize]),
      pool.query(`SELECT r.status,count(*)::integer AS count FROM workflow_requests r ${where} GROUP BY r.status`,params),
    ]);
    res.json({ ...paged(items.rows,page),counts:totals.rows,exportAllowed:workflowManager(req.user) });
  });
  app.get(base+'/data/export',async (req,res) => {
    if (!workflowManager(req.user)) throw new HttpError(403,'没有导出审批数据的权限。');
    const {rows}=await pool.query(`SELECT ${requestFields} FROM workflow_requests r ${where} ORDER BY r.updated_at DESC,r.id DESC LIMIT 5001`,filter(req.user,req.query));
    if (rows.length>5000) throw new HttpError(400,'请缩小筛选范围，单次最多导出 5000 条。');
    const workbook=new ExcelJS.Workbook(),sheet=workbook.addWorksheet('流程审批记录');
    sheet.addRow(['编号','流程','申请标题','申请人','所属组织','状态','当前节点','提交时间','更新时间']);
    const statuses={pending:'审批中',approved:'已通过',returned:'已退回',rejected:'已驳回',withdrawn:'已撤回'};
    for (const row of rows) sheet.addRow([row.id,row.workflowName??workflowKinds[row.kind]?.label??row.kind,row.title,
      row.applicantName,row.organizationName??'集团',statuses[row.status],row.stepName??'',row.createdAt,row.updatedAt]);
    [12,20,42,18,30,14,28,22,22].forEach((width,i) => { sheet.getColumn(i+1).width=width; });
    await audit(pool,req.user,'workflow.export','workflow_requests',null,{count:rows.length});
    res.attachment('流程审批记录.xlsx').type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .send(Buffer.from(await workbook.xlsx.writeBuffer()));
  });
}
