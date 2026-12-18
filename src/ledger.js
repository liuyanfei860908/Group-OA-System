import { dimensionReport } from './dashboard-dimensions.js';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, unlink } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import multer from 'multer';
import { branchIds, hasBranch } from './branch-scope.js';
import { readContractDocument, validateContractFile } from './contract-reader.js';
import { HttpError } from './errors.js';
import { readHostContract, removeHostContract, writeHostContract } from './host-storage.js';
import { readInvoiceDocument, validateInvoiceFile } from './invoice-reader.js';
import { audit, eligibleReviewers, permit } from './platform.js';
import { getAttachmentDirectory, projectSectorId } from './settings.js';

export const ledgerKinds = ['projects', 'contracts', 'changes', 'invoices', 'payments'];

const projectStatuses = ['planned', 'active', 'completed', 'suspended'];
const contractTypes = ['upstream', 'supply', 'subcontract'];
const writePermission = {
  projects: 'project.write',
  contracts: 'contract.write',
  changes: 'contract.write',
  invoices: 'finance.write',
  payments: 'finance.write',
};
const reviewPermission = {
  contracts: 'contract.review',
  changes: 'contract.review',
  invoices: 'finance.review',
  payments: 'finance.review',
};
const reviewCategories = {
  contracts: ['contracts', 'changes'],
  invoices: ['invoices'],
  payments: ['payments'],
};
const labels = { projects: '项目', contracts: '合同', changes: '变更', invoices: '发票', payments: '资金' };
const common = 't.id, t.number, t.status, t.created_by AS "createdBy", t.updated_by AS "updatedBy", t.created_at AS "createdAt", t.updated_at AS "updatedAt"';
const projectBranches = 'COALESCE(p.branch_ids, ARRAY[p.branch_id])';
const projectBranchNames = `(SELECT string_agg(pb.name, '、' ORDER BY pb.id) FROM branches pb WHERE pb.id=ANY(${projectBranches}))`;
const owner = 'COALESCE(c.owner_branch_id, p.branch_id)';
const branch = 'b.id AS "branchId", b.name AS "branchName", p.sector';
const project = 'p.id AS "projectId", p.name AS "projectName", p.number AS "projectNumber"';
const contract = 'c.id AS "contractId", c.number AS "contractNumber", c.name AS "contractName", c.type AS "contractType"';
const review = `t.return_reason AS "returnReason", COALESCE(t.last_edited_by, t.created_by) AS "lastEditedBy",
  t.assigned_reviewer_id AS "reviewerId",
  (SELECT name || ' · ' || username FROM users WHERE id=t.assigned_reviewer_id) AS "reviewerName"`;
const direction = "CASE WHEN c.type = 'upstream' THEN 'upstream' ELSE 'downstream' END";
const contractTypeJoin = `LEFT JOIN data_dictionaries ct ON ct.category = 'contract_types'
  AND (ct.id = c.contract_type_id OR (c.contract_type_id IS NULL AND ct.code = c.type))`;
const projectJoin = 'JOIN branches b ON b.id = p.branch_id AND p.deleted_at IS NULL';
const contractJoin = `JOIN projects p ON p.id = c.project_id AND c.deleted_at IS NULL
  JOIN branches b ON b.id = ${owner} AND p.deleted_at IS NULL`;
const entryQuery = kind => `
  FROM ${kind} t JOIN contracts c ON c.id = t.contract_id AND t.deleted_at IS NULL ${contractJoin}
  LEFT JOIN suppliers vendor ON vendor.id = c.supplier_id
  LEFT JOIN ${kind} original ON original.id = t.original_id`;
const entryFields = `${branch}, ${project}, ${contract}, ${review}, ${direction} AS direction,
  c.supplier_id AS "supplierId", vendor.name AS "supplierName", t."date"::text AS date, t.amount, t.note, t.original_id AS "originalId", original.number AS "originalNumber"`;

const contractFileExists = kind => `EXISTS (
  SELECT FROM attachments a WHERE a.kind = '${kind}' AND a.record_id = t.id
    AND a.size > 0 AND a.original_name ~* '[.](docx?|pdf|xml)$'
)`;

const sources = {
  projects: {
    from: `FROM projects t JOIN projects p ON p.id = t.id AND t.deleted_at IS NULL ${projectJoin}`,
    fields: `p.branch_id AS "branchId", ${projectBranches} AS "branchIds", p.sector,
      ${projectBranchNames} AS "branchName",
      t.name, t.sector_id AS "sectorId", t.customer, t.manager, t.start_date::text AS "startDate",
      t.end_date::text AS "endDate"`,
    search: `concat_ws(' ', t.number, t.name, t.customer, t.manager, ${projectBranchNames}, t.sector)`,
    date: 't.start_date',
  },
  contracts: {
    from: `FROM contracts t JOIN contracts c ON c.id = t.id AND t.deleted_at IS NULL ${contractJoin}
      LEFT JOIN contracts upstream ON upstream.id = t.upstream_id LEFT JOIN suppliers s ON s.id = t.supplier_id
      ${contractTypeJoin}`,
    fields: `${branch}, ${project}, ${review}, t.name, t.type, COALESCE(ct.code, t.type) AS "typeCode",
      ct.label AS "typeLabel", ${direction} AS direction,
      t.upstream_party_b_manual AS "upstreamPartyBManual",
      t.upstream_id AS "upstreamId", upstream.number AS "upstreamNumber", t.party_a AS "partyA",
      t.party_b AS "partyB", t.supplier_id AS "supplierId", s.catalog_id AS "supplierCatalogId",
      s.name AS "supplierName", t.signed_date::text AS "signedDate", t.amount,
      ${contractFileExists('contracts')} AS "hasContractFile"`,
    search: `concat_ws(' ', t.number, t.name, p.number, p.name, t.party_a, t.party_b, s.name,
      upstream.number, upstream.name, upstream.party_a, upstream.party_b, b.name, ct.label,
      t.signed_date::text, t.amount::text, to_char(t.amount, 'FM99,999,999,999,990.00'),
      CASE t.status WHEN 'draft' THEN '草稿' WHEN 'submitted' THEN '待复核'
        WHEN 'approved' THEN '已复核' WHEN 'returned' THEN '已退回' END)`,
    date: 't.signed_date',
  },
  changes: {
    from: `FROM changes t JOIN contracts c ON c.id = t.contract_id AND t.deleted_at IS NULL ${contractJoin}
      LEFT JOIN suppliers s ON s.id = c.supplier_id`,
    fields: `${branch}, ${project}, ${contract}, ${review}, ${direction} AS direction,
      t.name, t."date"::text AS date, t.amount, t.note, ${contractFileExists('changes')} AS "hasContractFile"`,
    search: `concat_ws(' ', t.number, t.name, p.number, p.name, b.name, c.number, c.name, c.party_a, c.party_b,
      s.name, t.note, t."date"::text, t.amount::text, to_char(t.amount, 'FM99,999,999,999,990.00'))`,
    date: 't."date"',
  },
  invoices: {
    from: entryQuery('invoices'),
    fields: entryFields,
    search: "concat_ws(' ', t.number, p.number, p.name, c.number, c.name, t.note, original.number)",
    date: 't."date"',
  },
  payments: {
    from: entryQuery('payments') + ' LEFT JOIN data_dictionaries rt ON rt.id = t.receipt_type_id',
    fields: entryFields + ', t.receipt_type_id AS "receiptTypeId", rt.label AS "receiptTypeName" ',
    search: "concat_ws(' ', t.number, p.number, p.name, c.number, c.name, t.note, original.number)",
    date: 't."date"',
  },
};

class Conditions {
  values = [];
  clauses = [];

  constructor(offset = 0) {
    this.offset = offset;
  }

  bind(value) {
    this.values.push(value);
    return '$' + (this.offset + this.values.length);
  }

  match(expression, value) {
    if (value !== null && value !== undefined && value !== '') {
      this.clauses.push(expression + ' ' + this.bind(value));
    }
  }

  where() {
    return this.clauses.length ? 'WHERE ' + this.clauses.join(' AND ') : '';
  }
}

function requireKind(kind) {
  if (!ledgerKinds.includes(kind)) throw new HttpError(404, '台账类型不存在');
}

function text(value, label, max, required = false) {
  if (value == null) value = '';
  if (typeof value !== 'string') throw new HttpError(400, label + '格式不正确');
  const clean = value.trim();
  if (required && clean === '') throw new HttpError(400, '请输入' + label);
  if (clean.length > max || clean.includes('\0')) throw new HttpError(400, label + '格式不正确');
  return clean;
}

function integer(value, label, required = false) {
  if (value == null || value === '') {
    if (required) throw new HttpError(400, '请选择' + label);
    return null;
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  if (!Number.isInteger(value) || value < 1 || value > 2147483647) {
    throw new HttpError(400, label + '格式不正确');
  }
  return value;
}

function dateValue(value, label, required = false) {
  if (value == null || value === '') {
    if (required) throw new HttpError(400, '请选择' + label);
    return null;
  }
  if (typeof value !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new HttpError(400, label + '格式不正确');
  }
  const date = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new HttpError(400, label + '格式不正确');
  }
  return value;
}

function amountValue(value) {
  if (!['number', 'string'].includes(typeof value)) throw new HttpError(400, '请输入金额');
  const amount = String(value).trim();
  if (!/^[+-]?(?:\d{1,13}(?:\.\d{1,2})?|\.\d{1,2})$/.test(amount) || Number(amount) === 0) {
    throw new HttpError(400, '金额必须非零，整数部分最多 13 位，小数部分最多 2 位');
  }
  return amount;
}

function money(value) {
  const result = Number(value);
  return Math.abs(result) <= 9999999999999.99 ? result : String(value);
}

function serialize(row) {
  if (row?.amount !== undefined) row.amount = money(row.amount);
  if (row?.changeAmount != null) row.changeAmount = money(row.changeAmount);
  if (row?.contractAmount != null) row.contractAmount = money(row.contractAmount);
  return row;
}

function addProjectScope(conditions, user, filters = {}) {
  const scope = branchIds(user);
  if (scope !== null) conditions.clauses.push(`${projectBranches} && ${conditions.bind(scope)}::integer[]`);
  if (user.sectorIds != null) conditions.clauses.push('p.sector_id = ANY(' + conditions.bind(user.sectorIds) + '::integer[])');
  const selected = integer(filters.branchId, '分公司');
  if (selected) conditions.clauses.push(`${conditions.bind(selected)} = ANY(${projectBranches})`);
  if (user.projectIds != null) conditions.clauses.push('p.id = ANY(' + conditions.bind(user.projectIds) + '::integer[])');
  conditions.match('p.id =', integer(filters.projectId, '项目'));
  const sector = text(filters.sector, '板块', 100);
  if (sector) {
    const label = conditions.bind(sector);
    conditions.clauses.push(`(p.sector = ${label} OR p.sector_id IN (
      SELECT id FROM data_dictionaries WHERE category = 'sectors' AND label = ${label}
    ))`);
  }
}

function supplierScope(conditions, user, filters) {
  const id = integer(filters.supplierId, '供应商');
  if (!id) return '';
  const selected = conditions.bind(id);
  const scope = branchIds(user);
  const branchScope = scope === null ? '' : ' AND chosen.branch_id=ANY(' + conditions.bind(scope) + '::integer[])';
  return `IN (SELECT related.id FROM suppliers chosen JOIN supplier_identities ci ON ci.id=chosen.identity_id
    JOIN supplier_identities ri ON (ri.id=ci.id OR ri.credit_code=ci.credit_code)
    JOIN suppliers related ON related.identity_id=ri.id WHERE chosen.id=${selected}${branchScope})`;
}

function listConditions(user, kind, filters, offset = 0) {
  const result = new Conditions(offset);
  addProjectScope(result, user, filters);
  if (kind !== 'projects') result.match('b.id =', integer(filters.branchId, '分公司'));
  result.match('t.status =', text(filters.status, '状态', 30));
  if (['contracts', 'changes'].includes(kind)) {
    result.match('trim(c.party_a) =', text(filters.partyA, '签约方（甲方）', 200));
    result.match('trim(c.party_b) =', text(filters.partyB, '签约方（乙方）', 200));
    const partyName = text(filters.partyName, '签约方', 200);
    if (partyName) result.clauses.push(`${result.bind(partyName)} IN (trim(c.party_a), trim(c.party_b))`);
    const party = text(filters.party, '签约方', 200);
    if (party) {
      const value = result.bind(party);
      result.clauses.push(`(strpos(lower(c.party_a), lower(${value})) > 0 OR strpos(lower(c.party_b), lower(${value})) > 0)`);
    }
    if (['missing', 'uploaded'].includes(filters.attachmentStatus)) {
      result.clauses.push((filters.attachmentStatus === 'missing' ? 'NOT ' : '') + contractFileExists(kind));
    }
  }
  if (kind !== 'projects') {
    const supplier = supplierScope(result, user, filters);
    if (supplier) {
      result.clauses.push('c.supplier_id ' + supplier);
      if (kind === 'payments' && filters.status === 'approved') result.clauses.push("c.status='approved'");
    }
    if (['contracts', 'changes'].includes(kind) && filters.supplierStatus === 'unassigned') result.clauses.push("c.type<>'upstream' AND c.supplier_id IS NULL");
    result.match('c.id =', integer(filters.contractId, '合同'));
    result.match('c.type =', text(filters.type, '合同类型', 30));
    result.match(`COALESCE((SELECT code FROM data_dictionaries WHERE id = c.contract_type_id), c.type) =`,
      text(filters.typeCode, '合同类型编码', 40));
    result.match(`(${direction}) =`, text(filters.direction, '方向', 30));
  }
  const q = text(filters.q, '关键词', 200);
  if (['contracts', 'changes'].includes(kind) && q === '总包') result.clauses.push("c.type = 'upstream'");
  else if (['contracts', 'changes'].includes(kind) && q === '供应商') result.clauses.push("c.type <> 'upstream'");
  else if (q) result.clauses.push(`strpos(lower(${sources[kind].search}), lower(${result.bind(q)})) > 0`);
  const dateFrom = dateValue(filters.dateFrom, '开始日期');
  const dateTo = dateValue(filters.dateTo, '结束日期');
  if (dateFrom && dateTo && dateFrom > dateTo) throw new HttpError(400, '开始日期必须早于或等于结束日期');
  result.match(sources[kind].date + ' >=', dateFrom);
  result.match(sources[kind].date + ' <=', dateTo);
  return result;
}

function pagination(filters) {
  const page = integer(filters.page, '页码') ?? 1;
  const pageSize = Math.min(integer(filters.pageSize, '每页条数') ?? 25, 100);
  return { page, pageSize };
}

export async function readLedger(db, user, kind, filters = {}) {
  requireKind(kind);
  permit(user, 'business.read');
  const { page, pageSize } = pagination(filters);
  const conditions = listConditions(user, kind, filters);
  const source = sources[kind];
  const from = `${source.from} ${conditions.where()}`;
  const sort = 'ORDER BY t.updated_at DESC, t.id DESC';
  const totals = kind === 'contracts' && filters.contractTotals === '1';
  const cutoff = "(now() AT TIME ZONE 'Asia/Shanghai')::date";
  const totalFields = totals ? ', change_summary.amount AS "changeAmount", t.amount + change_summary.amount AS "contractAmount"' : '';
  const totalJoin = totals ? `LEFT JOIN LATERAL (
    SELECT COALESCE(sum(ch.amount), 0) AS amount FROM changes ch
    WHERE ch.contract_id = t.id AND ch.deleted_at IS NULL AND ch.status = 'approved' AND ch.date <= ${cutoff}
  ) change_summary ON t.status = 'approved' AND t.signed_date <= ${cutoff}` : '';
  const select = `SELECT ${common}, ${source.fields}${totalFields}
    ${source.from} ${totalJoin} ${conditions.where()} ${sort}`;
  if (filters.all === true) {
    const { rows } = await db.query(select, conditions.values);
    return { items: rows.map(serialize), total: rows.length, page: 1, pageSize: rows.length };
  }
  const count = await db.query(`SELECT count(*)::integer AS total ${from}`, conditions.values);
  const limit = conditions.bind(pageSize);
  const offset = conditions.bind((page - 1) * pageSize);
  const { rows } = await db.query(`${select} LIMIT ${limit} OFFSET ${offset}`, conditions.values);
  const result = { items: rows.map(serialize), total: count.rows[0].total, page, pageSize };
  if (['1','split'].includes(filters.partyOptions) && ['contracts', 'changes'].includes(kind)) {
    const scope = listConditions(user, 'contracts', { direction: filters.direction });
    scope.clauses.push("trim(party.name) <> ''");
    const parties = await db.query(`SELECT DISTINCT party.side, trim(party.name) AS name
      FROM contracts c ${contractJoin}
      CROSS JOIN LATERAL (VALUES ('A', c.party_a), ('B', c.party_b)) AS party(side, name)
      ${scope.where()} ORDER BY name`, scope.values);
    const options = side => [...new Set(parties.rows.filter(row => !side || row.side === side).map(row => row.name))]
      .map(name => ({ id: name, name }));
    if (filters.partyOptions === '1') result.parties = options();
    else {
      result.partyAOptions = options('A');
      result.partyBOptions = options('B');
    }
  }
  return result;
}

export async function workflowLedgerOptions(db, user, kind, { query, ids, projectId } = {}) {
  if (kind === 'payment-types') {
    const { rows } = await db.query(`SELECT id, label AS name FROM data_dictionaries
      WHERE category='receipt_types' AND active AND deleted_at IS NULL AND ($1::int[] IS NULL OR id=ANY($1))
      ORDER BY sort_order,id FOR SHARE`, [ids ?? null]);
    return rows;
  }
  const downstream = kind === 'downstream-contracts';
  if (kind !== 'projects' && kind !== 'contracts' && !downstream) throw new HttpError(404, '台账类型不存在。');
  permit(user, 'business.read');
  const conditions = new Conditions();
  addProjectScope(conditions, user, downstream ? { projectId } : {});
  if (downstream) conditions.clauses.push(`${direction} = 'downstream'`);
  if (downstream && projectId) conditions.clauses.push("t.status = 'approved'");
  const keyword = text(query, '关键词', 200);
  if (keyword) conditions.clauses.push("strpos(lower(concat_ws(' ', t.number, t.name)), lower(" + conditions.bind(keyword) + ')) > 0');
  if (ids) conditions.clauses.push(`t.id = ANY(${conditions.bind(ids)}::integer[])`);
  const { rows } = await db.query(`SELECT t.id, t.name, t.number${downstream ? ', t.party_b AS "partyB"' : ''}
    ${sources[downstream ? 'contracts' : kind].from} ${conditions.where()}
    ORDER BY t.updated_at DESC, t.id DESC ${ids ? '' : 'LIMIT 31'}`,
  conditions.values);
  return rows;
}

async function findRows(db, user, kind, ids, lock = false) {
  const conditions = new Conditions();
  addProjectScope(conditions, user);
  conditions.clauses.push(`t.id = ANY(${conditions.bind(ids)}::integer[])`);
  const source = sources[kind];
  const { rows } = await db.query(`
    SELECT ${common}, ${source.fields}
    ${source.from} ${conditions.where()}
    ${lock ? 'FOR UPDATE OF t' : ''}`, conditions.values);
  return rows.map(serialize);
}

async function findRecord(db, user, kind, id, lock = false) {
  const [record] = await findRows(db, user, kind, [id], lock);
  if (!record) throw new HttpError(404, labels[kind] + '不存在');
  return record;
}

function fieldsFor(kind, input, previous, user, autoNumber = false) {
  const value = { ...previous, ...input };
  const number = autoNumber ? undefined : text(value.number, labels[kind] + '编号', 100, true);
  if (kind === 'projects') {
    const requested = value.branchIds ?? [value.branchId ?? user.branchId];
    if (!Array.isArray(requested) || !requested.length) throw new HttpError(400, '请至少选择一家归属分公司');
    const members = [...new Set(requested.map(id => integer(id, '分公司', true)))].sort((a,b) => a-b);
    if (previous && (members.join() !== previous.branchIds.join() || Number(value.branchId) !== previous.branchId)) {
      throw new HttpError(409, '已登记项目的分公司固定');
    }
    if (!previous && members.some(id => !hasBranch(user, id))) throw new HttpError(403, '无权使用所选分公司');
    const startDate = dateValue(value.startDate, '开始日期');
    const endDate = dateValue(value.endDate, '结束日期');
    if (startDate && endDate && startDate > endDate) throw new HttpError(400, '开始日期必须早于或等于结束日期');
    const status = value.status ?? 'planned';
    if (!projectStatuses.includes(status)) throw new HttpError(400, '请选择有效的项目状态');
    return {
      ...(autoNumber ? {} : { number }),
      branch_id: members[0], branch_ids: members.length > 1 ? members : null,
      name: text(value.name, '项目名称', 200, true),
      sector: text(value.sector, '板块', 100),
      customer: text(value.customer, '客户', 200),
      manager: text(value.manager, '负责人', 100),
      start_date: startDate,
      end_date: endDate,
      status,
    };
  }
  const amount = amountValue(value.amount);
  if (kind === 'contracts') {
    if (!contractTypes.includes(value.type)) throw new HttpError(400, '请选择有效的合同类型');
    if (Number(amount) < 0) throw new HttpError(400, '合同金额必须为正数');
    const upstreamId = integer(value.upstreamId, '关联合同');
    const supplierId = integer(value.supplierId, '供应商');
    if (value.type === 'upstream' && supplierId !== null) throw new HttpError(400, '仅对下合同可关联供应商');
    if (value.type === 'upstream' && upstreamId !== null) throw new HttpError(400, '仅下游合同可关联上游合同');
    return {
      number, amount,
      project_id: integer(value.projectId, '项目', true),
      owner_branch_id: integer(value.ownerBranchId ?? value.branchId, '合同归属分公司'),
      name: text(value.name, '合同名称', 200, true),
      type: value.type,
      upstream_id: upstreamId,
      supplier_id: supplierId,
      party_a: text(value.partyA, '甲方', 200),
      party_b: text(value.partyB, '乙方', 200, value.upstreamPartyBManual),
      upstream_party_b_manual: value.upstreamPartyBManual,
      signed_date: dateValue(value.signedDate, '签订日期', true),
    };
  }
  const entry = {
    number, amount,
    contract_id: integer(value.contractId, '合同', true),
    date: dateValue(value.date, '业务日期', true),
    note: text(value.note, '备注', 2000),
  };
  if (kind === 'changes') return { ...entry, name: text(value.name, '变更名称', 200, true) };
  if (kind === 'payments') entry.receipt_type_id = integer(value.receiptTypeId, '收付款类型');
  const originalId = integer(value.originalId, '原单据');
  if (originalId === null && Number(amount) < 0) throw new HttpError(400, '负数金额必须关联原单据');
  if (originalId !== null && Number(amount) > 0) throw new HttpError(400, '关联原单据的金额必须为负数');
  return { ...entry, original_id: originalId };
}

async function checkPaymentType(db, type) {
  const result = await db.query(`SELECT id FROM data_dictionaries WHERE id=$1 AND category='receipt_types'
    AND active AND deleted_at IS NULL FOR SHARE`, [type]);
  if (!result.rowCount) throw new HttpError(400, '请选择已启用的收付款类型');
}

async function validateLinks(db, user, kind, fields, recordId, stage, { financeScope, supplierCatalogId, contractRule, partyBranchId, retainedSupplierId } = {}) {
  if (kind === 'projects') {
    const members = fields.branch_ids ?? [fields.branch_id];
    const { rowCount } = await db.query('SELECT id FROM branches WHERE id = ANY($1::int[]) AND deleted_at IS NULL AND (active OR $2) FOR SHARE', [members, recordId != null]);
    if (rowCount !== members.length) throw new HttpError(400, '请选择有效的分公司');
    return fields.branch_id;
  }
  if (kind === 'contracts') {
    const project = await findRecord(db, user, 'projects', fields.project_id, stage === 'save');
    const ownerId = fields.owner_branch_id ?? (project.branchIds.length === 1 ? project.branchId : null);
    if (!project.branchIds.includes(ownerId)) throw new HttpError(400, '请从项目参与公司中选择一家合同归属分公司');
    fields.owner_branch_id = ownerId;
    if (stage === 'save') {
      const { rows: [company] } = await db.query('SELECT name FROM branches WHERE id=$1 AND deleted_at IS NULL AND (active OR $2) FOR SHARE', [ownerId, recordId != null]);
      if (!company) throw new HttpError(400, '请选择有效的合同归属分公司');
      if (contractRule) {
        const upstream = contractRule === 'upstream';
        const { rows: [branch] } = await db.query('SELECT name FROM branches WHERE id=$1 AND active AND deleted_at IS NULL FOR SHARE', [partyBranchId]);
        if (!branch) throw new HttpError(400, upstream ? '请选择已启用的乙方分公司' : '请选择已启用的甲方分公司');
        if (upstream) {
          if (!project.customer) throw new HttpError(400, '请先在项目台账填写客户，作为对上合同的甲方');
          fields.party_a = project.customer;
          fields.party_b = branch.name;
        } else fields.party_a = branch.name;
      } else if (fields.type === 'upstream') fields.party_b ||= company.name;
      else fields.party_a ||= company.name;
      if (supplierCatalogId != null) {
        const supplier = await linkContractCatalogSupplier(db, user, ownerId, supplierCatalogId, retainedSupplierId);
        fields.supplier_id = supplier.id;
        fields.party_b = supplier.name;
      }
    }
    if (fields.supplier_id != null) await checkSupplier(db, fields.supplier_id, ownerId, recordId);
    if (fields.upstream_id !== null) {
      if (fields.upstream_id === recordId) throw new HttpError(400, '请选择同一项目的上游合同');
      const upstream = await findRecord(db, user, 'contracts', fields.upstream_id, true);
      if (upstream.type !== 'upstream' || upstream.projectId !== project.id) {
        throw new HttpError(400, '请选择同一项目的上游合同');
      }
      if (stage === 'approve' && upstream.status !== 'approved') {
        throw new HttpError(409, '请先审批关联的上游合同');
      }
    }
    if (fields.type !== 'upstream' && recordId != null) {
      const { rowCount } = await db.query('SELECT id FROM contracts WHERE upstream_id = $1 AND deleted_at IS NULL LIMIT 1', [recordId]);
      if (rowCount) throw new HttpError(409, '该合同已作为上游合同关联其他合同');
    }
    return ownerId;
  }
  // Serializes approvals for each contract, including corrections to different original records.
  const contract = await findRecord(db, user, 'contracts', fields.contract_id, true);
  if (financeScope !== undefined && contract.direction !== financeScope) {
    throw new HttpError(400, '所选合同方向与当前财务台账不一致');
  }
  if (stage === 'approve' && contract.status !== 'approved') throw new HttpError(409, '请先审批关联合同');
  if (kind === 'changes') {
    if (contractRule !== undefined && contract.direction !== contractRule) {
      throw new HttpError(400, '请选择与核算规则一致的主合同');
    }
    if (stage === 'approve') {
      const { rows: [totals] } = await db.query(`
        SELECT ($2::numeric + $3::numeric + COALESCE(sum(amount), 0)) >= 0 AS valid
        FROM changes WHERE contract_id = $1 AND deleted_at IS NULL AND status = 'approved'`,
      [contract.id, contract.amount, fields.amount]);
      if (!totals.valid) throw new HttpError(409, '变更后合同金额不能为负数');
    }
    return contract.branchId;
  }
  if (kind === 'payments' && fields.original_id === null) {
    const type = fields.receipt_type_id;
    if (stage === 'submit' && !type) {
      throw new HttpError(400, '提交复核前请编辑并选择收付款类型。若无选项，请联系管理员维护收付款类型字典。');
    }
    if (type && stage !== 'approve') await checkPaymentType(db, type);
  }
  if (fields.original_id !== null) {
    const { rows: [original] } = await db.query(`
      SELECT ${kind === 'payments' ? 'receipt_type_id,' : ''} amount, amount + COALESCE((
        SELECT sum(amount) FROM ${kind}
        WHERE original_id = original.id AND deleted_at IS NULL AND status = 'approved'
      ), 0) + $3::numeric >= 0 AS valid,
      "date" <= $4::date AS valid_date
      FROM ${kind} original WHERE id = $1 AND deleted_at IS NULL AND contract_id = $2 AND status = 'approved' AND amount > 0 FOR SHARE OF original`,
    [fields.original_id, contract.id, fields.amount, fields.date]);
    if (!original || fields.original_id === recordId) throw new HttpError(400, '请选择同一合同已审批的正数原单据');
    if (kind === 'payments') fields.receipt_type_id = original.receipt_type_id;
    if (!original.valid_date) throw new HttpError(400, '红冲或冲回日期必须等于或晚于原单据日期');
    if (!original.valid) throw new HttpError(409, '累计红冲或冲回金额不能超过原单据金额');

  }
  return contract.branchId;
}

function databaseError(error) {
  if (error.code === '23505') return new HttpError(409, '编号已存在');
  if (error.code === '23503') return new HttpError(409, '关联记录不可用，或该记录已被其他台账引用');
  return error;
}

export const numberKey = value => value.normalize('NFKC').replace(/\s/g, '').toLowerCase();

async function matchingNumbers(db, kind, number, excludeId = null, lock = true) {
  requireKind(kind);
  const key = numberKey(number);
  // Serialize competing writes even when no matching row exists yet.
  if (lock) await db.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [kind, key]);
  const parent = kind === 'contracts' ? 'project_id' : kind === 'projects' ? 'unnest(COALESCE(branch_ids, ARRAY[branch_id]))' : 'contract_id';
  const { rows } = await db.query(`SELECT id, ${parent} AS parent FROM ${kind}
    WHERE regexp_replace(lower(normalize(number, NFKC)), '[[:space:]]+', '', 'g') = $1
      AND id IS DISTINCT FROM $2::integer ${kind === 'payments' ? '' : 'AND deleted_at IS NULL'}`, [key, excludeId]);
  return rows;
}

async function nextPaymentNumber(db) {
  const { rows: [{ stamp }] } = await db.query(
    "SELECT to_char(clock_timestamp() AT TIME ZONE 'Asia/Shanghai', 'YYYYMMDDHH24MISS') AS stamp");
  // Deleted payment numbers remain reserved for audit history.
  // matchingNumbers locks each candidate until this transaction finishes.
  let number = stamp;
  for (let suffix = 1; (await matchingNumbers(db, 'payments', number)).length; suffix++) {
    number = stamp + '-' + String(suffix).padStart(2, '0');
  }
  return number;
}

function duplicateMessage(kind, number) {
  const scope = { projects:'本分公司', contracts:'本项目', changes:'本合同', invoices:'系统', payments:'本合同' };
  const label = { projects:'项目编号', contracts:'合同编号', changes:'变更编号', invoices:'发票号码', payments:'收付款编号' };
  return `${scope[kind]}已存在${label[kind]}「${number}」，请勿重复导入。`;
}

export async function saveLedger(db, user, kind, input, { id, status, autoNumber = false, onCrossProject } = {}) {
  requireKind(kind);
  permit(user, writePermission[kind]);
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, '请输入台账记录');
  const previous = id == null ? null : await findRecord(db, user, kind, integer(id, '记录', true), true);
  if (kind !== 'projects' && previous && !['draft', 'returned'].includes(previous.status)) {
    throw new HttpError(409, '仅草稿及退回记录可编辑');
  }
  if (kind !== 'projects' && status !== undefined && !['draft', 'submitted'].includes(status)) {
    throw new HttpError(400, '请选择草稿或提交状态');
  }
  let selectedType;
  const contractRule = kind === 'changes' ? input.contractKind ?? previous?.direction : kind === 'contracts' ? input.contractKind : undefined;
  if (previous && contractRule !== undefined && previous.direction !== contractRule) {
    throw new HttpError(400, '已登记合同的核算规则固定');
  }
  if (kind === 'contracts') {
    const code = text(input.typeCode ?? input.type ?? previous?.typeCode, '合同类型', 40, true);
    const { rows: [item] } = await db.query(`SELECT id, contract_kind AS kind, upstream_party_b_manual AS "upstreamPartyBManual" FROM data_dictionaries
      WHERE category = 'contract_types' AND code = $1 AND (active OR code = $2) FOR SHARE`, [code, previous?.typeCode ?? null]);
    if (!item) throw new HttpError(400, '请选择已启用的合同类型');
    const sameType = code === previous?.typeCode;
    const type = sameType ? previous.type : item.kind;
    const rule = type === 'upstream' ? 'upstream' : 'downstream';
    if (previous && previous.direction !== rule) throw new HttpError(400, '已登记合同的核算规则固定');
    if (contractRule !== undefined && contractRule !== rule) throw new HttpError(400, '请选择与核算规则一致的合同类型');
    selectedType = item;
    input = { ...input, type,
      upstreamPartyBManual: contractRule === undefined && (sameType ? previous.upstreamPartyBManual : item.upstreamPartyBManual) };
    if (contractRule === 'upstream') input = { ...input, partyA: '', partyB: '', supplierId: null, upstreamId: null };
  }
  if (kind === 'payments' && previous) input = { ...input, number: previous.number };
  const fields = fieldsFor(kind, input, previous, user, autoNumber);
  let supplierCatalogId;
  let partyBranchId;
  if (selectedType) {
    fields.contract_type_id = selectedType.id;
    supplierCatalogId = integer(input.supplierCatalogId, '乙方供应商', contractRule === 'downstream');
    if (contractRule === 'upstream') partyBranchId = integer(input.partyBBranchId, '乙方分公司', true);
    if (contractRule === 'downstream') partyBranchId = integer(input.partyABranchId, '甲方分公司', true);
    if (supplierCatalogId !== null && fields.type === 'upstream') throw new HttpError(400, '仅对下合同可关联供应商');
    if (supplierCatalogId !== null && integer(input.supplierId, '供应商') !== null) throw new HttpError(400, '请选择一条乙方供应商记录');
  }
  if (kind === 'projects') {
    if (!previous && user.projectIds != null) throw new HttpError(403, '指定项目范围的账号只能维护已授权的项目。');
    fields.sector_id = await projectSectorId(db, fields.sector, previous);
    if (user.sectorIds != null && !user.sectorIds.includes(fields.sector_id)) {
      throw new HttpError(403, '无权使用所选业务板块');
    }
  }
  const retainedSupplierId = supplierCatalogId != null && fields.project_id === previous?.projectId &&
    supplierCatalogId === previous.supplierCatalogId ? previous.supplierId : null;
  let financeScope;
  if (kind === 'invoices' || kind === 'payments') {
    financeScope = input.financeScope ?? (kind === 'invoices' ? input.invoiceScope : undefined) ?? previous?.direction;
    if (previous && financeScope !== previous.direction) throw new HttpError(400, '已登记财务单据的台账方向固定');
  }
  const branchId = await validateLinks(db, user, kind, fields, previous?.id, 'save',
    { financeScope, supplierCatalogId, contractRule, partyBranchId, retainedSupplierId });
  if (previous && branchId !== previous.branchId) throw new HttpError(409, '已登记记录的分公司固定');
  if (autoNumber && kind === 'payments') fields.number = await nextPaymentNumber(db);
  if (!autoNumber) {
    const matches = await matchingNumbers(db, kind, fields.number, previous?.id);
    const parent = fields.project_id ?? fields.branch_id ?? fields.contract_id;
    if (matches.some(item => kind === 'invoices' || item.parent === parent || fields.branch_ids?.includes(item.parent))) {
      throw new HttpError(409, duplicateMessage(kind, fields.number));
    }
    if (kind === 'contracts' && matches.length && input.confirmCrossProject !== true) {
      const warning = `其他项目已存在合同编号「${fields.number}」，请核实是否为不同合同。`;
      if (!onCrossProject) throw new HttpError(428, warning);
      onCrossProject(warning);
    }
  }
  const values = { ...fields, updated_by: user.id };
  if (kind !== 'projects') values.last_edited_by = user.id;
  if (previous?.status === 'returned' && status === 'draft') {
    values.status = 'draft';
    values.return_reason = '';
  }
  if (!previous) values.created_by = user.id;
  const columns = Object.keys(values);
  const params = Object.values(values);
  try {
    const placeholders = params.map((_, index) => '$' + (index + 1)).join(', ');
    let saved;
    if (autoNumber && kind === 'projects') {
      const members = params.push(fields.branch_ids ?? [fields.branch_id]);
      // The project identity sequence keeps generated numbers distinct. Skip any matching legacy number.
      do {
        ({ rows: [saved] } = await db.query(`WITH candidate AS (
            SELECT nextval(pg_get_serial_sequence('projects', 'id'))::int AS id
          )
          INSERT INTO projects (id, number, ${columns.join(', ')})
          SELECT id, 'XM-' || id, ${placeholders} FROM candidate
          WHERE NOT EXISTS (SELECT FROM projects p WHERE p.deleted_at IS NULL AND lower(p.number)='xm-' || candidate.id
            AND ${projectBranches} && $${members}::integer[])
          ON CONFLICT (branch_id, lower(number)) WHERE deleted_at IS NULL DO NOTHING RETURNING id`, params));
      } while (!saved);
    } else {
      const query = previous
        ? `UPDATE ${kind} SET ${columns.map((column, index) => column + ' = $' + (index + 1)).join(', ')},
            updated_at = now() WHERE id = $${params.push(previous.id)} RETURNING id`
        : `INSERT INTO ${kind} (${columns.join(', ')}) VALUES (${placeholders}) RETURNING id`;
      ({ rows: [saved] } = await db.query(query, params));
    }
    const after = await findRecord(db, user, kind, saved.id);
    await audit(db, user, previous ? 'update' : 'create', kind, saved.id, { before: previous, after, number: after.number }, branchId);
    if (kind !== 'projects' && status === 'submitted') return submitLedger(db, user, kind, saved.id, input.reviewerId);
    return after;
  } catch (error) {
    throw databaseError(error);
  }
}

async function setStatus(db, user, kind, record, status, action, reason = '', reviewer = null) {
  await db.query(`
    UPDATE ${kind} SET status = $2, return_reason = $3, updated_by = $4, assigned_reviewer_id = $5, updated_at = now() WHERE id = $1`,
  [record.id, status, reason, user.id, reviewer?.id ?? null]);
  await audit(db, user, action, kind, record.id, {
    ...(status === 'submitted' ? { reviewerId: reviewer?.id ?? null, reviewerName: reviewer?.label ?? '共享复核' } : {}),
    ...(kind === 'payments' ? { receiptTypeId:record.receiptTypeId } : {}),
    number: record.number, previousStatus: record.status, status, ...(reason ? { reason } : {}),
    ...(['approve','return'].includes(action) ? { name:record.name, projectName:record.projectName, amount:record.amount } : {}),
  }, record.branchId);
  return findRecord(db, user, kind, record.id);
}

export async function postWorkflowPayment(db, request, { contractId, payee, amount, invoices, paymentTypeId }) {
  const user = { id: request.applicantId };
  const branchId = await validateLinks(db, user, 'payments', {contract_id: contractId, original_id: null}, null, 'approve',
    { financeScope: 'downstream' });
  const origin = '付款流程 #' + request.id;
  const paymentNumber = await nextPaymentNumber(db);
  const note = origin + ' · 付款对象 ' + payee + ' · 发票 ' + invoices.map(item => item.number).join('、');
  const paymentAmount = amountValue(amount);
  const { rows: [payment] } = await db.query(`INSERT INTO payments
    (contract_id,number,"date",amount,note,status,created_by,updated_by,last_edited_by,workflow_request_id,receipt_type_id)
    VALUES($1,$2,(now() AT TIME ZONE 'Asia/Shanghai')::date,$3,$4,'submitted',$5,$5,$5,$6,$7)
    ON CONFLICT (workflow_request_id) DO NOTHING RETURNING id`,
  [contractId,paymentNumber,paymentAmount,note,user.id,request.id,paymentTypeId])
    .catch(error => { throw databaseError(error); });
  if (!payment) return;
  for (const { id,filename,number,date,amount } of invoices) {
    const matches = await matchingNumbers(db, 'invoices', number);
    if (matches.some(item => item.parent !== contractId) || matches.length > 1) {
      throw new HttpError(409, duplicateMessage('invoices', number));
    }
    let invoice;
    if (!matches.length) {
      ({ rows: [invoice] } = await db.query(`INSERT INTO invoices
      (contract_id,number,"date",amount,note,status,created_by,updated_by,last_edited_by)
      VALUES($1,$2,$3,$4,$5,'submitted',$6,$6,$6)
      RETURNING id`, [contractId,number,date,amount,origin,user.id]));
      await audit(db,null,'workflow.ledger.invoice','invoices',invoice.id,{ requestId:request.id, applicantId:user.id, number },branchId);
    } else {
      ({ rows: [invoice] } = await db.query(`SELECT id FROM invoices WHERE contract_id=$1 AND id=$2 AND deleted_at IS NULL
        AND "date"=$3::date AND amount=$4::numeric AND status IN ('submitted','approved')`,
      [contractId,matches[0].id,date,amount]));
      if (!invoice) throw new HttpError(409,'发票 ' + number + ' 已登记，请核对台账中的金额、开票日期与复核状态。');
    }
    const mime = { '.pdf':'application/pdf', '.xml':'application/xml', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg' };
    await db.query(`INSERT INTO attachments (kind,record_id,original_name,stored_name,mime_type,size,created_by,workflow_file_id)
      SELECT 'invoices',$1,filename,$2,$3,octet_length(bytes),$4,id FROM workflow_files WHERE id=$5
      ON CONFLICT DO NOTHING`, [invoice.id,randomUUID(),mime[extname(filename).toLowerCase()],user.id,id]);
  }
  await audit(db,null,'workflow.ledger.payment','payments',payment.id,
    { requestId:request.id, applicantId:user.id, number:paymentNumber, paymentTypeId },branchId);
}

const deletePermission = { projects:'project.delete', contracts:'contract.delete', invoices:'invoice.delete', payments:'payment.delete' };

async function ledgerDeletion(db, user, kind, id, confirmation) {
  if (!Object.hasOwn(deletePermission, kind)) throw new HttpError(400, '此台账不支持单独删除');
  permit(user, deletePermission[kind]);
  const deleting = confirmation !== undefined;
  const root = await findRecord(db, user, kind, id, deleting);
  // Take locks only during confirmation. Child inserts also lock their owning record.
  const targets = {};
  const lock = deleting ? 'FOR UPDATE NOWAIT' : '';
  async function include(table, condition, value) {
    const { rows } = await db.query(`SELECT id, status, xmin::text AS version FROM ${table}
      WHERE deleted_at IS NULL AND (${condition}) ORDER BY id ${lock}`, [value]);
    if (rows.length) targets[table] = rows;
    return rows.map(row => row.id);
  }
  if (kind === 'invoices' || kind === 'payments') {
    await include(kind, 'id=$1 OR original_id=$1', id);
  } else {
    if (kind === 'projects') await include('projects', 'id=$1', id);
    const contracts = await include('contracts', kind === 'projects' ? 'project_id=$1' : 'id=$1', id);
    if (contracts.length) {
      for (const table of ['changes','invoices','payments']) await include(table, 'contract_id=ANY($1::int[])', contracts);
    }
  }
  const detached = kind === 'contracts' && root.type === 'upstream'
    ? (await db.query(`SELECT id, xmin::text AS version FROM contracts
        WHERE upstream_id=$1 AND deleted_at IS NULL ORDER BY id ${lock}`, [id])).rows : [];
  const rows = Object.values(targets).flat();
  const counts = Object.entries(targets).map(([table, entries]) => ({ label:table==='payments' ? '收付款' : labels[table], count:entries.length }));
  const pending = rows.filter(row => row.status === 'submitted').length;
  const approved = rows.filter(row => row.status === 'approved').length;
  const token = createHash('sha256').update(JSON.stringify([user.id,kind,id,targets,detached])).digest('hex');
  if (!deleting) return { token, counts, pending, approved, detached:detached.length, number:root.number, name:root.name,
    ...(kind === 'payments' ? { amount:root.amount, contract:root.contractNumber, originalId:root.originalId } : {}) };
  if (confirmation !== token) throw new HttpError(409, '记录或关联范围已变化，请重新确认删除。');
  if (detached.length) {
    // Preserve the submitter, reviewer assignment and self-review restrictions.
    await db.query(`WITH unlinked AS (
      UPDATE contracts SET upstream_id=NULL,updated_at=now() WHERE id=ANY($1::int[]) RETURNING id,number
    ) INSERT INTO audit_events(actor_id,actor_name,action,entity,entity_id,branch_id,details)
      SELECT $2,$3,'contracts.unlink','contracts',id::text,$4,
        jsonb_build_object('number',number,'upstreamId',$5::int,'upstreamNumber',$6::text) FROM unlinked`,
    [detached.map(row=>row.id),user.id,user.name,root.branchId,id,root.number]);
  }
  for (const [table, entries] of Object.entries(targets)) {
    const ids = entries.map(row => row.id);
    await db.query(`UPDATE ${table} SET deleted_at=now(), updated_at=now(), updated_by=$2
      WHERE id=ANY($1::int[])`, [ids,user.id]);
    await db.query(`INSERT INTO audit_events(actor_id,actor_name,action,entity,entity_id,branch_id,details)
      SELECT $1,$2,$3,$4,id::text,$5,jsonb_build_object('number',number,'previousStatus',status,'source',$6::text)
      FROM ${table} WHERE id=ANY($7::int[])`,
    [user.id,user.name,table+'.delete',table,root.branchId,kind+'/'+id,ids]);
  }
  return { ok:true, counts, pending };
}

async function reviewerOptions(db, user, kind, record, projectId, editing = false) {
  const project = await findRecord(db, user, 'projects', projectId);
  const excluded = [user.id];
  if (record) {
    excluded.push(record.createdBy);
    if (!editing) excluded.push(record.lastEditedBy);
  }
  return eligibleReviewers(db, reviewPermission[kind], project, excluded);
}

async function checkedReviewer(db, user, kind, record, value) {
  const id = integer(value, '指定复核人');
  if (!id) return null;
  const options = await reviewerOptions(db, user, kind, record, record.projectId);
  const reviewer = options.find(item => item.id === id);
  if (!reviewer) throw new HttpError(400, '指定复核人不符合当前权限范围或自审限制，请重新选择。');
  return reviewer;
}

async function submitLedger(db, user, kind, id, reviewerId) {
  if (!reviewPermission[kind]) throw new HttpError(400, '项目使用项目状态管理');
  permit(user, writePermission[kind]);
  const record = await findRecord(db, user, kind, id, true);
  if (!['draft', 'returned'].includes(record.status)) throw new HttpError(409, '仅草稿及退回记录可提交');
  await validateLinks(db, user, kind, fieldsFor(kind, record, record, user), id, 'submit');
  const reviewer = await checkedReviewer(db, user, kind, record, reviewerId);
  return setStatus(db, user, kind, record, 'submitted', 'submit', '', reviewer);
}

async function withdrawContract(db, user, id) {
  permit(user, 'contract.write');
  const record = await findRecord(db, user, 'contracts', id, true);
  if (record.status !== 'submitted') throw new HttpError(409, '仅待复核的合同可撤回');
  if (record.updatedBy !== user.id) throw new HttpError(403, '仅提交人可撤回合同');
  return setStatus(db, user, 'contracts', record, 'draft', 'withdraw');
}

export async function reviewLedger(db, user, kind, id, input) {
  requireKind(kind);
  if (!reviewPermission[kind]) throw new HttpError(400, '该记录不需要审批');
  permit(user, reviewPermission[kind]);
  const record = await findRecord(db, user, kind, integer(id, '记录', true), true);
  if (record.status !== 'submitted') throw new HttpError(409, '仅待审批记录可审批');
  if (record.reviewerId && record.reviewerId !== user.id) throw new HttpError(403, '该单据已指定其他复核人。');
  if ([record.createdBy, record.lastEditedBy, record.updatedBy].includes(user.id)) {
    throw new HttpError(403, '录入人、最后编辑人及提交人不能审批该记录');
  }
  if (input?.decision === 'return') {
    const reason = text(input.reason, '退回原因', 1000, true);
    return setStatus(db, user, kind, record, 'returned', 'return', reason);
  }
  if (input?.decision !== 'approve') throw new HttpError(400, '请选择审批结果');
  if (kind === 'payments' && record.direction === 'downstream' && !record.originalId && !record.receiptTypeId) {
    const type = integer(input.receiptTypeId, '付款类型', true);
    await checkPaymentType(db, type);
    await db.query('UPDATE payments SET receipt_type_id=$1 WHERE id=$2', [type, record.id]);
    record.receiptTypeId = type;
  }
  await validateLinks(db, user, kind, fieldsFor(kind, record, record, user), id, 'approve');
  return setStatus(db, user, kind, record, 'approved', 'approve');
}

async function transaction(pool, operation, begin = 'BEGIN ISOLATION LEVEL READ COMMITTED') {
  const db = await pool.connect();
  try {
    await db.query(begin);
    const result = await operation(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    db.release();
  }
}

export function pendingLedgerReviews(user, filters) {
  const { category } = filters;
  if (category !== undefined && !Object.hasOwn(reviewCategories, category)) throw new HttpError(400, '无效的复核分类');
  const kinds = (category === undefined ? Object.keys(reviewPermission) : reviewCategories[category])
    .filter(kind => user.permissions.includes('business.read') && user.permissions.includes(reviewPermission[kind]));
  const values = [];
  const parts = kinds.map(kind => {
    const conditions = listConditions(user, kind, { ...filters, status: 'submitted' }, values.length);
    const actor = conditions.bind(user.id);
    conditions.clauses.push(`(t.assigned_reviewer_id IS NULL OR t.assigned_reviewer_id = ${actor})`);
    conditions.clauses.push(`${actor} NOT IN (
      t.created_by, COALESCE(t.last_edited_by, t.created_by), t.updated_by
    )`);
    values.push(...conditions.values);
    const title = ['contracts','changes'].includes(kind) ? 't.name' : 't.number';
    return `SELECT '${kind}' AS kind,t.id,t.updated_at,t.number,${title} AS title,
      p.name AS project_name,b.name AS branch_name,t.amount ${sources[kind].from} ${conditions.where()}`;
  });
  return { sql: parts.join(' UNION ALL '), values, kinds };
}

export function completedLedgerReviews(user) {
  const values = [];
  const parts = Object.entries(reviewPermission).filter(([,permission]) =>
    user.permissions.includes('business.read') && user.permissions.includes(permission)).map(([kind]) => {
    const conditions = new Conditions(values.length);
    addProjectScope(conditions, user);
    conditions.clauses.push(`a.actor_id=${conditions.bind(user.id)} AND a.action IN ('approve','return')`);
    values.push(...conditions.values);
    const title = ['contracts','changes'].includes(kind) ? 't.name' : 't.number';
    const contract = kind === 'contracts' ? 't' : 'c';
    const contractJoin = kind === 'contracts' ? '' : 'JOIN contracts c ON c.id=t.contract_id';
    return `SELECT '${kind}' AS kind,a.id,t.id AS record_id,COALESCE(a.details->>'number',t.number) AS number,
      COALESCE(a.details->>'name',${title}) AS title,COALESCE(a.details->>'projectName',p.name) AS project_name,
      b.name AS branch_name,COALESCE((a.details->>'amount')::numeric,t.amount) AS amount,a.created_at AS occurred_at,
      CASE a.action WHEN 'approve' THEN 'approved' ELSE 'returned' END AS result,a.details->>'reason' AS reason,
      t.deleted_at IS NULL AND ${contract}.deleted_at IS NULL AND p.deleted_at IS NULL AS available
      FROM ${kind} t JOIN audit_events a ON a.entity='${kind}' AND a.entity_id=t.id::text ${contractJoin}
      JOIN projects p ON p.id=${contract}.project_id JOIN branches b ON b.id=COALESCE(${contract}.owner_branch_id,p.branch_id) ${conditions.where()}`;
  });
  return { sql:parts.join(' UNION ALL '),values };
}

export async function ledgerReviewNotices(db,user) {
  const {sql,values}=pendingLedgerReviews(user,{});
  if (!sql) return [];
  const {rows}=await db.query(`SELECT CASE WHEN kind='changes' THEN 'contracts' ELSE kind END AS category,
    count(*)::integer AS count,max(updated_at) AS latest FROM (${sql}) pending GROUP BY 1`,values);
  return rows;
}

async function readReviews(db, user, filters) {
  permit(user, 'business.read');
  const { page, pageSize } = pagination(filters);
  const { sql, values, kinds } = pendingLedgerReviews(user, filters);
  if (!sql) return { items: [], total: 0, page, pageSize };
  const { rows: [count] } = await db.query(`SELECT count(*)::integer AS total FROM (${sql}) pending`, values);
  const { rows } = await db.query(`
    ${sql} ORDER BY updated_at DESC, kind, id DESC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
  [...values, pageSize, (page - 1) * pageSize]);
  const details = new Map();
  for (const kind of kinds) {
    const ids = rows.filter(row => row.kind === kind).map(row => row.id);
    if (!ids.length) continue;
    for (const item of await findRows(db, user, kind, ids)) {
      if (item.status === 'submitted') details.set(`${kind}/${item.id}`, { kind, ...item });
    }
  }
  const items = rows.map(row => details.get(`${row.kind}/${row.id}`)).filter(Boolean);
  return { items, total: count.total, page, pageSize };
}

const reportMoneyFields = [
  'upstreamContract', 'downstreamContract', 'upstreamInvoice', 'downstreamInvoice',
  'receipts', 'payments', 'upstreamBalance', 'downstreamBalance', 'cashNet',
];
function reportMoney(record, fields) {
  for (const key of fields) record[key] = money(record[key]);
  return record;
}

export async function readDashboard(db, user, filters = {}) {
  permit(user, 'business.read');
  const inputCutoff = dateValue(filters.cutoff, '截止日期');
  const dateFrom = dateValue(filters.dateFrom, '开始日期');
  const dateTo = dateValue(filters.dateTo, '结束日期');
  if (dateFrom && dateTo && dateFrom > dateTo) throw new HttpError(400, '开始日期必须早于或等于结束日期');
  const conditions = new Conditions();
  addProjectScope(conditions, user, filters);
  const supplierId = integer(filters.supplierId, '供应商');
  const supplier = supplierScope(conditions, user, filters);
  if (supplier) conditions.clauses.push(`EXISTS (SELECT FROM contracts sc WHERE sc.project_id=p.id AND sc.supplier_id ${supplier}
    AND sc.status='approved' AND sc.deleted_at IS NULL)`);
  const selectedBranch = integer(filters.branchId, '分公司');
  const branchFilter = selectedBranch ? `AND b.id = ${conditions.bind(selectedBranch)}` : '';
  const cutoff = conditions.bind(inputCutoff);
  const fromDate = conditions.bind(dateFrom);
  const toDate = conditions.bind(dateTo);
  const cutoffDate = `COALESCE(${cutoff}::date, (now() AT TIME ZONE 'Asia/Shanghai')::date)`;
  const datesAndScope = `
    WITH dates AS (
      SELECT ${cutoffDate} AS cutoff,
        COALESCE(${fromDate}::date, '-infinity'::date) AS from_date,
        COALESCE(${toDate}::date, (now() AT TIME ZONE 'Asia/Shanghai')::date) AS to_date
    ),
    visible_projects AS (
      SELECT p.*, ${projectBranchNames} AS branch_name FROM projects p ${projectJoin}
      ${conditions.where()}
    ),
    approved_contracts AS (
      SELECT c.*, b.id AS branch_id, b.name AS branch_name, p.branch_name AS project_branch_name, p.sector, p.name AS project_name, p.number AS project_number,
        ct.label AS type_label,
        CASE WHEN c.type='upstream' THEN btrim(c.party_a) ELSE btrim(parent.party_a) END AS contractor_name,
        CASE WHEN c.type<>'upstream' THEN COALESCE(vendor.name, NULLIF(btrim(c.party_b),'')) END AS vendor_name,
        COALESCE(identity_row.credit_code, identity_row.id::text) AS vendor_key,
        ${direction} AS direction
      FROM contracts c JOIN visible_projects p ON p.id = c.project_id JOIN branches b ON b.id=${owner}
      ${contractTypeJoin}
      LEFT JOIN contracts parent ON parent.id=c.upstream_id AND parent.project_id=c.project_id
        AND parent.deleted_at IS NULL AND parent.status='approved' AND parent.type='upstream'
      LEFT JOIN suppliers vendor ON vendor.id=c.supplier_id
      LEFT JOIN supplier_identities identity_row ON identity_row.id=vendor.identity_id
      WHERE c.status = 'approved' AND c.deleted_at IS NULL ${branchFilter} ${supplier ? 'AND c.supplier_id ' + supplier : ''}
    )`;
  const paymentTotals = `SELECT COALESCE(sum(total),0) AS total, COALESCE(sum(n),0) AS entry_count,
      COALESCE(jsonb_agg(jsonb_build_object('label',label,'amount',total::text)), '[]') AS by_type
      FROM (SELECT rt.label, sum(e.amount) AS total, count(*) AS n FROM payments e
        LEFT JOIN data_dictionaries rt ON rt.id=e.receipt_type_id
        WHERE e.contract_id=c.id AND e.deleted_at IS NULL AND e.status='approved' AND e."date" <= dates.cutoff
        GROUP BY rt.label) grouped`;
  const activities = kind => `
    SELECT COALESCE(sum(amount), 0) AS total
    FROM ${kind}
    WHERE contract_id = c.id AND deleted_at IS NULL AND status = 'approved' AND "date" <= dates.cutoff`;
  const dimension = dimensionReport(filters.dimension);
  if (filters.dimension && filters.dimension !== 'group' && !dimension) throw new HttpError(400, '无效的统计维度');
  const periodByContract = kind => `
    SELECT c.id AS contract_id, c.direction, sum(entry.amount) AS amount
    FROM ${kind} entry JOIN approved_contracts c ON c.id = entry.contract_id CROSS JOIN dates
    WHERE entry.deleted_at IS NULL AND entry.status = 'approved' AND entry."date" BETWEEN dates.from_date AND dates.to_date
    GROUP BY c.id, c.direction`;
  const periodTotals = source => `
    SELECT COALESCE(sum(amount) FILTER (WHERE direction='upstream'),0)::text AS upstream,
      COALESCE(sum(amount) FILTER (WHERE direction='downstream'),0)::text AS downstream FROM ${source}`;
  const { rows: [report] } = await db.query(`
    ${datesAndScope},
    contract_report AS (
      SELECT c.*, changes.total AS change_amount, c.amount + changes.total AS contract_amount,
        invoices.total AS invoice_amount, payments.total AS paid_amount, payments.entry_count AS payment_count, payments.by_type,
        c.amount + changes.total - payments.total AS balance
      FROM approved_contracts c CROSS JOIN dates
      CROSS JOIN LATERAL (${activities('changes')}) changes
      CROSS JOIN LATERAL (${activities('invoices')}) invoices
      CROSS JOIN LATERAL (${paymentTotals}) payments
      WHERE c.signed_date <= dates.cutoff
    ),
    supplier_balances AS (
      SELECT branch_id, supplier_id, sum(paid_amount) AS paid, sum(balance) AS balance
      FROM contract_report WHERE direction='downstream' GROUP BY branch_id, supplier_id
    ),
    invoice_by_contract AS (${periodByContract('invoices')}),
    payment_by_contract AS (${periodByContract('payments')}),
    supplier_period AS (
      SELECT c.branch_id, c.supplier_id, sum(e.amount) AS paid FROM payment_by_contract e
      JOIN approved_contracts c ON c.id=e.contract_id WHERE c.direction='downstream'
      GROUP BY c.branch_id,c.supplier_id
    ),
    supplier_keys AS (
      SELECT branch_id,supplier_id FROM supplier_balances UNION SELECT branch_id,supplier_id FROM supplier_period
    ),
    invoice_period AS (${periodTotals('invoice_by_contract')}),
    payment_period AS (${periodTotals('payment_by_contract')}),
    branch_report AS (
      SELECT DISTINCT b.id, b.name FROM visible_projects p JOIN branches b ON b.id=ANY(${projectBranches}) ${branchFilter}
    ),
    trend_dates AS (
      SELECT CASE WHEN dates.from_date = '-infinity'::date
        THEN (date_trunc('month', dates.to_date) - interval '5 months')::date
        ELSE dates.from_date END AS start_date, dates.to_date
      FROM dates
    ),
    trend_months AS (
      SELECT date_trunc('month', series.month)::date AS month
      FROM trend_dates CROSS JOIN LATERAL generate_series(
        date_trunc('month', trend_dates.start_date)::timestamp,
        date_trunc('month', trend_dates.to_date)::timestamp,
        interval '1 month'
      ) series(month)
      WHERE trend_dates.start_date <= trend_dates.to_date
    ),
    monthly AS (
      SELECT date_trunc('month', entry."date")::date AS month,
        sum(entry.amount) FILTER (WHERE c.direction = 'upstream') AS receipts,
        sum(entry.amount) FILTER (WHERE c.direction = 'downstream') AS payments
      FROM payments entry JOIN approved_contracts c ON c.id = entry.contract_id CROSS JOIN trend_dates
      WHERE entry.deleted_at IS NULL AND entry.status = 'approved' AND entry."date" BETWEEN trend_dates.start_date AND trend_dates.to_date
      GROUP BY 1
    )
    SELECT
      ${dimension ? `(SELECT coalesce(jsonb_agg(to_jsonb(g) ORDER BY g.name),'[]'::jsonb) FROM (${dimension.sql}) g)` : "'[]'::jsonb"} AS "dimensionRows",
      (SELECT to_char(cutoff,'YYYY-MM-DD') FROM dates) AS cutoff,
      (SELECT count(*)::integer FROM visible_projects) AS "projectCount",
      count(*)::integer AS "contractCount",
      (SELECT COALESCE(jsonb_agg(to_jsonb(g) ORDER BY g.payments::numeric DESC,g."supplierName"),'[]'::jsonb) FROM (
        SELECT min(s.id) AS "supplierId",min(s.name) AS "supplierName",max(i.credit_code) AS "creditCode",
          string_agg(DISTINCT b.name,'、' ORDER BY b.name) AS "branchName",sum(COALESCE(sb.paid,0))::text AS payments,
          sum(COALESCE(sb.balance,0))::text AS balance,sum(COALESCE(sp.paid,0))::text AS "periodPayments"
        FROM supplier_keys k JOIN branches b ON b.id=k.branch_id LEFT JOIN suppliers s ON s.id=k.supplier_id
        LEFT JOIN supplier_identities i ON i.id=s.identity_id
        LEFT JOIN supplier_balances sb ON sb.branch_id=k.branch_id AND sb.supplier_id IS NOT DISTINCT FROM k.supplier_id
        LEFT JOIN supplier_period sp ON sp.branch_id=k.branch_id AND sp.supplier_id IS NOT DISTINCT FROM k.supplier_id
        GROUP BY COALESCE(i.credit_code,i.id::text)) g) AS "supplierPayments",
      COALESCE(sum(contract_amount) FILTER (WHERE direction = 'upstream'), 0) AS "upstreamContract",
      COALESCE(sum(contract_amount) FILTER (WHERE direction = 'downstream'), 0) AS "downstreamContract",
      COALESCE(sum(invoice_amount) FILTER (WHERE direction = 'upstream'), 0) AS "upstreamInvoice",
      COALESCE(sum(invoice_amount) FILTER (WHERE direction = 'downstream'), 0) AS "downstreamInvoice",
      COALESCE(sum(paid_amount) FILTER (WHERE direction = 'upstream'), 0) AS receipts,
      COALESCE(sum(paid_amount) FILTER (WHERE direction = 'downstream'), 0) AS payments,
      COALESCE(sum(balance) FILTER (WHERE direction = 'upstream'), 0) AS "upstreamBalance",
      COALESCE(sum(balance) FILTER (WHERE direction = 'downstream'), 0) AS "downstreamBalance",
      COALESCE(sum(paid_amount) FILTER (WHERE direction = 'upstream'), 0) -
        COALESCE(sum(paid_amount) FILTER (WHERE direction = 'downstream'), 0) AS "cashNet",
      jsonb_build_object(
        'upstreamInvoice', (SELECT upstream FROM invoice_period),
        'downstreamInvoice', (SELECT downstream FROM invoice_period),
        'receipts', (SELECT upstream FROM payment_period),
        'payments', (SELECT downstream FROM payment_period)
      ) AS period,
      COALESCE(jsonb_agg(jsonb_build_object(
        'id', id, 'number', number, 'name', name, 'projectId', project_id, 'projectName', project_name,
        'projectNumber', project_number, 'branchId', branch_id, 'branchName', branch_name, 'sector', sector,
        'contractor', contractor_name, 'supplier', vendor_name, 'supplierKey', vendor_key, 'paymentsByType', by_type,
        'type', type, 'typeLabel', type_label, 'direction', direction, 'signedDate', signed_date::text,
        'contractAmount', contract_amount::text, 'changeAmount', change_amount::text,
        'invoiceAmount', invoice_amount::text, 'paidAmount', paid_amount::text, 'balance', balance::text
      ) ORDER BY project_name, signed_date, id), '[]'::jsonb) AS contracts,
      (SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id', b.id, 'name', b.name, 'receipts', b.receipts::text, 'payments', b.payments::text, 'paymentCount', b.payment_count
      ) ORDER BY b.name, b.id), '[]'::jsonb) FROM (
        SELECT branch_report.id, branch_report.name,
          COALESCE(sum(c.payment_count), 0) AS payment_count,
          COALESCE(sum(c.paid_amount) FILTER (WHERE c.direction = 'upstream'), 0) AS receipts,
          COALESCE(sum(c.paid_amount) FILTER (WHERE c.direction = 'downstream'), 0) AS payments
        FROM branch_report LEFT JOIN contract_report c ON c.branch_id = branch_report.id
        GROUP BY branch_report.id, branch_report.name
      ) b) AS branches,
      (SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'month', to_char(m.month, 'YYYY-MM'), 'receipts', COALESCE(monthly.receipts, 0)::text,
        'payments', COALESCE(monthly.payments, 0)::text
      ) ORDER BY m.month), '[]'::jsonb) FROM trend_months m LEFT JOIN monthly USING (month)) AS trend
    FROM contract_report`, conditions.values);
  const { cutoff:effectiveCutoff, contracts, trend, branches, period, supplierPayments, dimensionRows, ...summary } = report;
  const pending = pendingLedgerReviews(user, {
    branchId: filters.branchId, projectId: filters.projectId, sector: filters.sector, supplierId,
  });
  summary.reviewCount = 0;
  if (pending.sql) {
    const { rows: [count] } = await db.query(`SELECT count(*)::integer AS total FROM (${pending.sql}) pending`, pending.values);
    summary.reviewCount = count.total;
  }
  return {
    cutoff: effectiveCutoff,
    summary: reportMoney(summary, reportMoneyFields),
    ...(dimension ? { dimensionColumns: dimension.columns, dimensionRows: dimensionRows.map(row =>
      reportMoney(row, dimension.columns.slice(1).map(([field]) => field))) } : {}),
    supplierPayments: supplierPayments.map(item => reportMoney(item, ['payments','balance','periodPayments'])),
    contracts: contracts.map(item => reportMoney(item, ['contractAmount', 'changeAmount', 'invoiceAmount', 'paidAmount', 'balance'])),
    branches: branches.map(item => reportMoney(item, ['receipts', 'payments'])),
    trend: trend.map(item => reportMoney(item, ['receipts', 'payments'])),
    period: reportMoney(period, ['upstreamInvoice', 'downstreamInvoice', 'receipts', 'payments']),
  };
}

const maxAttachmentSize = 20 * 1024 * 1024;

function uploadFile(fields) {
  const upload = multer({
    storage: multer.memoryStorage(), limits: { fileSize: maxAttachmentSize + 1, files: 1, fields, fieldSize: 32 * 1024 },
  }).single('file');
  return (req, res, next) => upload(req, res, error => {
    if (error?.code === 'LIMIT_FILE_SIZE' || req.file?.size > maxAttachmentSize) {
      return next(new HttpError(413, '附件不能超过 20 MB'));
    }
    if (error) return next(new HttpError(400, '请通过 file 字段上传单个附件，并检查表单字段'));
    if (!req.file) return next(new HttpError(400, '请选择附件'));
    req.file.originalname = attachmentName(req.file.originalname);
    next();
  });
}

const uploadAttachment = uploadFile(0);
const attachmentFields = 'id, original_name AS name, original_name AS "originalName", mime_type AS "mimeType", size, created_by AS "createdBy", created_at AS "createdAt"';

function checkedRoute(req, permission) {
  const { kind } = req.params;
  requireKind(kind);
  permit(req.user, permission === 'write' ? writePermission[kind] : 'business.read');
  return { kind, id: req.params.id === undefined ? null : integer(req.params.id, '记录', true) };
}

function attachmentName(uploadName) {
  const raw = basename(uploadName.replaceAll('\\', '/'));
  let name = raw;
  if (/[^\x00-\x7f]/.test(raw) && [...raw].every(character => character.codePointAt(0) <= 255)) {
    const utf8 = Buffer.from(raw, 'latin1').toString('utf8');
    if (!utf8.includes('\ufffd')) name = utf8;
  }
  return name.replace(/[\u0000-\u001f\u007f]/g, '').trim() || 'attachment';
}

async function saveWithAttachment(pool, attachmentDir, user, kind, upload, getRecord) {
  const name = upload.originalname.slice(0, 240);
  const storedName = randomUUID();
  const path = join(attachmentDir, storedName);
  let fileWritten = false;
  let hostCopyDirectory;
  let readyToCommit = false;
  try {
    return await transaction(pool, async db => {
      const record = await getRecord(db);
      const directory = await getAttachmentDirectory(db, kind);
      await mkdir(attachmentDir, { recursive: true, mode: 0o700 });
      const file = await open(path, 'wx', 0o600);
      fileWritten = true;
      try {
        await file.writeFile(upload.buffer);
      } finally {
        await file.close();
      }
      if (directory) {
        await writeHostContract(directory, storedName, upload.buffer);
        hostCopyDirectory = directory;
      }
      const { rows: [attachment] } = await db.query(`
        INSERT INTO attachments (kind, record_id, original_name, stored_name, directory, mime_type, size, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${attachmentFields}`,
      [kind, record.id, name, storedName, directory, upload.mimetype, upload.size, user.id]);
      await audit(db, user, 'attach', kind, record.id, {
        number: record.number, name, attachmentId: attachment.id,
      }, record.branchId);
      readyToCommit = true;
      return { record, attachment };
    });
  } catch (error) {
    if (!readyToCommit) {
      if (fileWritten) await unlink(path).catch(() => {});
      if (hostCopyDirectory) await removeHostContract(hostCopyDirectory, storedName).catch(() => {});
    }
    throw error;
  }
}

function permitContractImport(req, _res, next) {
  permit(req.user, 'contract.write');
  next();
}

async function attachmentSource(pool, user, rawId, attachmentDir) {
  permit(user, 'business.read');
  const id = integer(rawId, '附件', true);
  const { rows: [attachment] } = await pool.query(`
    SELECT kind, record_id, original_name, directory, stored_name, workflow_file_id FROM attachments WHERE id = $1`, [id]);
  if (!attachment) throw new HttpError(404, '附件不存在');
  await findRecord(pool, user, attachment.kind, attachment.record_id);
  if (attachment.workflow_file_id) {
    const { rows: [source] } = await pool.query('SELECT bytes FROM workflow_files WHERE id=$1', [attachment.workflow_file_id]);
    return { name: attachment.original_name, contents: source.bytes };
  }
  const contents = attachment.directory
    ? await readHostContract(attachment.directory, attachment.stored_name).catch(() => null)
    : null;
  return { name: attachment.original_name, path: join(attachmentDir, attachment.stored_name), contents };
}

function attachmentError(error) {
  return error.code === 'ENOENT' ? new HttpError(404, '附件文件不存在') : error;
}

async function checkSupplier(db, id, branchId, contractId = null) {
  const result = await db.query(`SELECT s.id FROM suppliers s LEFT JOIN supplier_catalog c ON c.id=s.catalog_id
    WHERE s.id=$1 AND s.branch_id=$2 AND
      ((s.active AND COALESCE(c.active,true)) OR EXISTS (SELECT FROM contracts WHERE id=$3 AND supplier_id=$1))
    FOR SHARE OF s`, [id, branchId, contractId]);
  if (!result.rowCount) throw new HttpError(400, '请选择有效的供应商');
}

async function linkContractCatalogSupplier(db, user, branchId, catalogId, retainedSupplierId = null) {
  const { rows: [catalog] } = await db.query(`SELECT identity_id, name, credit_code FROM supplier_catalog
    WHERE id=$1 AND (active OR $2::integer IS NOT NULL) FOR UPDATE`, [catalogId, retainedSupplierId]);
  if (!catalog) throw new HttpError(400, '请选择已启用的供应商字典条目');
  if (retainedSupplierId != null) return { id: retainedSupplierId, name: catalog.name };
  const { rows: [existing] } = await db.query(`SELECT id FROM suppliers WHERE branch_id=$1
    AND (catalog_id=$2 OR (catalog_id IS NULL AND (identity_id=$3 OR (credit_code<>'' AND credit_code=$4))))
    ORDER BY catalog_id NULLS LAST, id LIMIT 1`, [branchId, catalogId, catalog.identity_id, catalog.credit_code]);
  if (existing) return { id: existing.id, name: catalog.name };
  const { rows: [supplier] } = await db.query(`INSERT INTO suppliers (branch_id, catalog_id, identity_id, name, credit_code)
    SELECT id, $2, $3, $4, $5 FROM branches WHERE id=$1 AND active AND deleted_at IS NULL RETURNING id, name`,
    [branchId, catalogId, catalog.identity_id, catalog.name, catalog.credit_code]);
  if (!supplier) throw new HttpError(400, '项目所属分公司已停用，无法关联供应商');
  await audit(db, user, 'supplier.create', 'suppliers', supplier.id,
    { name: supplier.name, creditCode: catalog.credit_code, catalogId, identityId: catalog.identity_id }, branchId);
  return supplier;
}

const supplierCatalogColumns = `id,'GYS-' || id AS code,name,credit_code AS "creditCode",active`;

function supplierCreditCode(value) {
  const code = text(value, '统一社会信用代码', 18).toUpperCase();
  if (code && !/^[0-9ABCDEFGHJKLMNPQRTUWXY]{18}$/.test(code)) throw new HttpError(400, '统一社会信用代码须为18位有效字符');
  return code;
}

function mountSupplierCatalog(app, pool) {
  app.get('/api/supplier-catalog', async (req, res) => {
    const admin = req.user.permissions.includes('system.admin');
    if (!admin) permit(req.user, 'contract.write');
    const { rows } = await pool.query(`SELECT ${supplierCatalogColumns}${admin ? ',contact,phone' : ''}
      FROM supplier_catalog ORDER BY name,id`);
    res.json({ items: rows });
  });

  async function saveCatalog(req, res) {
    const id = integer(req.params.id, '供应商字典');
    const { name, contact, phone, active = true } = req.body ?? {};
    if (typeof active !== 'boolean') throw new HttpError(400, '请选择启用状态');
    const creditCode = supplierCreditCode(req.body?.creditCode);
    const values = [text(name, '供应商名称', 200, true), creditCode,
      text(contact, '联系人', 100), text(phone, '联系电话', 50), active];
    const saved = await transaction(pool, async db => {
      const previous = id && (await db.query('SELECT * FROM supplier_catalog WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (id && !previous) throw new HttpError(404, '供应商字典条目不存在');
      const columns = `${supplierCatalogColumns},contact,phone`;
      let result;
      if (previous) {
        result = await db.query(`UPDATE supplier_catalog SET name=$1,credit_code=$2,contact=$3,phone=$4,active=$5
          WHERE id=$6 RETURNING ${columns}`, [...values, id]);
        if (previous.name !== values[0]) {
          await db.query('UPDATE suppliers SET name=$1 WHERE catalog_id=$2', [values[0], id]);
        }
        if (previous.credit_code !== creditCode) {
          await db.query('UPDATE suppliers SET credit_code=$1 WHERE catalog_id=$2', [creditCode, id]);
          await db.query("UPDATE supplier_identities SET credit_code=NULLIF($1,'') WHERE id=$2", [creditCode, previous.identity_id]);
        }
      } else {
        const { rows: [identity] } = await db.query('INSERT INTO supplier_identities(credit_code) VALUES (NULLIF($1,\'\')) RETURNING id', [creditCode]);
        result = await db.query(`INSERT INTO supplier_catalog(name,credit_code,contact,phone,active,identity_id)
          VALUES($1,$2,$3,$4,$5,$6) RETURNING ${columns}`, [...values, identity.id]);
      }
      const item = result.rows[0];
      await audit(db, req.user, id ? 'supplier.update' : 'supplier.create', 'supplier_catalog', item.id,
        { code: item.code, name: item.name, creditCode, active });
      return item;
    }).catch(error => {
      if (error.code === '23505') throw new HttpError(409, '已有相同统一社会信用代码的供应商，请核对后选用已有档案。');
      throw error;
    });
    res.status(id ? 200 : 201).json(saved);
  }

  app.post('/api/admin/supplier-catalog', saveCatalog);
  app.put('/api/admin/supplier-catalog/:id', saveCatalog);
  app.delete('/api/admin/supplier-catalog/:id', async (req, res) => {
    const id = integer(req.params.id, '供应商字典', true);
    await transaction(pool, async db => {
      const { rows: [item] } = await db.query(`DELETE FROM supplier_catalog WHERE id=$1 RETURNING ${supplierCatalogColumns}`, [id]);
      if (!item) throw new HttpError(404, '供应商字典条目不存在');
      await audit(db, req.user, 'supplier.delete', 'supplier_catalog', id, item);
    }).catch(error => {
      if (error.code === '23503') throw new HttpError(409, '该供应商已有分公司关联，请停用或先处理关联。');
      throw error;
    });
    res.json({ ok: true });
  });
}

export function mountLedger(app, { pool, attachmentDir }) {
  mountSupplierCatalog(app, pool);
  app.get('/api/suppliers', async (req, res) => {
    if (!req.user.permissions.includes('system.admin')) permit(req.user, 'business.read');
    const q = text(req.query.q, '关键词', 200);
    const { rows } = await pool.query(`SELECT s.id, 'GYS-' || COALESCE(s.catalog_id,s.id) AS code, s.name, c.name AS "catalogName", s.contact, s.phone,
      s.catalog_id AS "catalogId", s.active AS "branchActive", s.active AND COALESCE(c.active,true) AS active,
      COALESCE(i.credit_code,i.id::text) AS "groupKey", s.credit_code AS "creditCode", s.branch_id AS "branchId", b.name AS "branchName"
      FROM suppliers s JOIN supplier_identities i ON i.id=s.identity_id JOIN branches b ON b.id=s.branch_id
      LEFT JOIN supplier_catalog c ON c.id=s.catalog_id WHERE ($2::integer[] IS NULL OR s.branch_id=ANY($2))
      AND ($3::int IS NULL OR s.branch_id=$3) AND strpos(lower(concat_ws(' ', s.name, c.name, 'GYS-' || COALESCE(s.catalog_id,s.id), s.credit_code, s.contact, s.phone)), lower($1)) > 0
      ORDER BY s.name,b.name,s.id`, [q, branchIds(req.user), integer(req.query.branchId, '分公司')]);
    res.json({ items: rows });
  });
  async function saveSupplier(req, res) {
    if (!req.user.permissions.includes('system.admin')) permit(req.user, 'contract.write');
    const id = integer(req.params.id, '供应商');
    const catalogId = integer(req.body?.catalogId, '供应商字典');
    const creditCode = catalogId ? '' : supplierCreditCode(req.body?.creditCode);
    const active = req.body?.active ?? true;
    if (typeof active !== 'boolean') throw new HttpError(400,'请选择启用状态');
    const name = catalogId ? '' : text(req.body?.name, '供应商名称', 200, true);
    const contact = text(req.body?.contact, '联系人', 100);
    const phone = text(req.body?.phone, '联系电话', 50);
    const branchId = integer(req.body?.branchId ?? req.user.branchId, '分公司', true);
    if (!hasBranch(req.user, branchId)) throw new HttpError(403, '无权维护其他分公司的供应商');
    const item = await transaction(pool, async db => {
      const branch = await db.query('SELECT id FROM branches WHERE id=$1 AND deleted_at IS NULL AND (active OR $2) FOR SHARE', [branchId, Boolean(id)]);
      if (!branch.rowCount) throw new HttpError(400, '请选择有效的分公司');
      const catalog = catalogId && (await db.query('SELECT * FROM supplier_catalog WHERE id=$1 FOR UPDATE', [catalogId])).rows[0];
      if (catalogId && !catalog) throw new HttpError(400, '请选择有效的供应商字典条目');
      const previous = id && (await db.query(
        'SELECT name,identity_id,credit_code,catalog_id FROM suppliers WHERE id=$1 AND branch_id=$2 FOR UPDATE',[id,branchId])).rows[0];
      if (id && !previous) throw new HttpError(404,'供应商不存在');
      if (previous?.catalog_id && previous.catalog_id !== catalogId) throw new HttpError(400, '已绑定的供应商字典条目固定');
      if (catalog && !previous?.catalog_id) {
        if (!catalog.active) throw new HttpError(400, '请选择已启用的供应商');
        const duplicate = await db.query('SELECT 1 FROM suppliers WHERE branch_id=$1 AND catalog_id=$2', [branchId, catalogId]);
        if (duplicate.rowCount) throw new HttpError(409, '该分公司已关联此供应商');
      }
      const matchId = integer(req.body?.matchSupplierId,'相同供应商');
      if (matchId && (matchId === id || creditCode)) throw new HttpError(400,'仅无信用代码的档案可选择其他供应商进行归集');
      let identityId;
      if (catalog) {
        identityId = previous?.catalog_id ? previous.identity_id : catalog.identity_id;
      } else if (matchId) {
        const { rows: [match] } = await db.query(`SELECT identity_id FROM suppliers WHERE id=$1
          AND ($2::integer[] IS NULL OR branch_id=ANY($2)) FOR SHARE`,[matchId,branchIds(req.user)]);
        if (!match) throw new HttpError(404,'所选供应商不存在');
        identityId = match.identity_id;
      } else if (previous && previous.credit_code === creditCode && !req.body?.separateIdentity) {
        identityId = previous.identity_id;
      } else if (creditCode) {
        if (previous && !previous.credit_code) {
          const {rows:[promoted]} = await db.query(`UPDATE supplier_identities SET credit_code=$1
            WHERE id=$2 AND (credit_code IS NULL OR credit_code=$1) RETURNING id`,[creditCode,previous.identity_id]);
          identityId = promoted?.id;
        }
        if (!identityId) {
          const {rows:[identity]} = await db.query('INSERT INTO supplier_identities(credit_code) VALUES ($1) RETURNING id',[creditCode]);
          identityId = identity.id;
        }
      } else {
        identityId = (await db.query('INSERT INTO supplier_identities DEFAULT VALUES RETURNING id')).rows[0].id;
      }
      const values = [previous?.catalog_id ? previous.name : catalog?.name ?? name, contact, phone,
        previous?.catalog_id ? previous.credit_code : catalog?.credit_code ?? creditCode, active, identityId, catalogId];
      const columns = `id,'GYS-' || COALESCE(catalog_id,id) AS code,name,contact,phone,active,
        credit_code AS "creditCode",branch_id AS "branchId",identity_id AS "identityId",catalog_id AS "catalogId"`;
      const { rows: [saved] } = id ? await db.query(
        `UPDATE suppliers SET name=$1,contact=$2,phone=$3,credit_code=$4,active=$5,identity_id=$6,catalog_id=$7
          WHERE id=$8 RETURNING ${columns}`, [...values, id]) :
        await db.query(`INSERT INTO suppliers(name,contact,phone,credit_code,active,identity_id,catalog_id,branch_id)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${columns}`, [...values,branchId]);
      await audit(db, req.user, id ? 'supplier.update' : 'supplier.create', 'suppliers', saved.id,
        { name: saved.name, creditCode: saved.creditCode, catalogId, previousIdentity:previous?.identity_id, identityId, matchSupplierId:matchId }, branchId);
      return saved;
    }).catch(error => {
      if (error.code === '23505') throw new HttpError(409, '本分公司已有相同统一社会信用代码的供应商');
      throw error;
    });
    res.status(id ? 200 : 201).json(item);
  }
  app.post('/api/suppliers', saveSupplier);
  app.put('/api/suppliers/:id', saveSupplier);
  app.delete('/api/suppliers/:id', async (req, res) => {
    if (!req.user.permissions.includes('system.admin')) permit(req.user, 'contract.write');
    const id = integer(req.params.id, '供应商', true);
    await transaction(pool, async db => {
      const { rows: [item] } = await db.query('DELETE FROM suppliers WHERE id=$1 AND ($2::integer[] IS NULL OR branch_id=ANY($2)) RETURNING name, branch_id', [id,branchIds(req.user)]);
      if (!item) throw new HttpError(404, '供应商不存在');
      await audit(db, req.user, 'supplier.delete', 'suppliers', id, item, item.branch_id);
    }).catch(error => {
      if (error.code === '23503') throw new HttpError(409, '该供应商已关联合同，须保留档案');
      throw error;
    });
    res.json({ ok: true });
  });
  app.put('/api/ledger/contracts/:id/supplier', async (req, res) => {
    permit(req.user, 'contract.write');
    const id = integer(req.params.id, '合同', true);
    const catalogId = integer(req.body?.supplierCatalogId, '供应商字典');
    const linkedId = integer(req.body?.supplierId, '供应商', catalogId === null);
    if (catalogId !== null && linkedId !== null) throw new HttpError(400, '请选择一条供应商记录');
    await transaction(pool, async db => {
      const record = await findRecord(db, req.user, 'contracts', id, true);
      if (record.type === 'upstream' || record.status !== 'approved' || record.supplierId !== null)
        throw new HttpError(409, '仅可为尚未关联供应商的已复核对下合同补录供应商');
      const supplierId = catalogId === null ? linkedId : (await linkContractCatalogSupplier(db, req.user, record.branchId, catalogId)).id;
      await checkSupplier(db, supplierId, record.branchId);
      await db.query('UPDATE contracts SET supplier_id=$1 WHERE id=$2', [supplierId, id]);
      await audit(db, req.user, 'contract.supplier', 'contracts', id, { supplierId, number: record.number }, record.branchId);
    });
    res.json({ ok: true });
  });
  app.post('/api/contract-import/confirm', permitContractImport, uploadFile(1), async (req, res) => {
    if (typeof req.body?.record !== 'string') throw new HttpError(400, '请通过 record 字段提交合同记录');
    let input;
    try {
      input = JSON.parse(req.body.record);
    } catch {
      throw new HttpError(400, '合同记录的 JSON 格式无效');
    }
    validateContractFile(req.file.buffer, req.file.originalname);
    const documentKind = input?.documentKind ?? 'main';
    if (documentKind !== 'main' && documentKind !== 'change') throw new HttpError(400, '请选择主合同或变更合同');
    const kind = documentKind === 'change' ? 'changes' : 'contracts';
    const projectId = kind === 'changes' ? integer(input.projectId, '项目', true) : null;
    const { record } = await saveWithAttachment(pool, attachmentDir, req.user, kind, req.file, async db => {
      const saved = await saveLedger(db, req.user, kind, input, { status: input?.status });
      if (projectId !== null && saved.projectId !== projectId) throw new HttpError(400, '请选择同一项目的主合同');
      return saved;
    });
    res.status(201).json(record);
  });
  const permitFinanceWrite = (req, _res, next) => {
    permit(req.user, 'finance.write');
    next();
  };
  async function saveInvoiceAttachment(req, res, invoiceScope) {
    let data;
    try { data = JSON.parse(req.body.record); } catch { throw new HttpError(400, '发票登记信息无效'); }
    if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, '发票登记信息无效');
    const { record } = await saveWithAttachment(pool, attachmentDir, req.user, 'invoices', req.file,
      db => saveLedger(db, req.user, 'invoices', { ...data, financeScope: invoiceScope ?? data.financeScope ?? data.invoiceScope }, { status: data.status }));
    res.status(201).json(record);
  }
  app.post('/api/receipts', permitFinanceWrite, uploadFile(1), async (req, res) => {
    let data;
    try { data = JSON.parse(req.body.record); } catch { throw new HttpError(400, '回款登记信息无效'); }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, '回款登记信息无效');
    const { record } = await saveWithAttachment(pool, attachmentDir, req.user, 'payments', req.file,
      db => saveLedger(db, req.user, 'payments', { ...data, financeScope: 'upstream' }, { status: data.status, autoNumber: true }));
    res.status(201).json(record);
  });
  app.post('/api/input-invoices', permitFinanceWrite, uploadFile(1), (req, res) => saveInvoiceAttachment(req, res, 'downstream'));
  app.post('/api/invoice-import/preview', permitFinanceWrite, uploadAttachment, async (req, res) => {
    const fields = await readInvoiceDocument(req.file.buffer, req.file.originalname);
    const duplicate = fields.number && (await matchingNumbers(pool, 'invoices', fields.number, null, false)).length;
    res.json({ fields, warning: duplicate ? duplicateMessage('invoices', fields.number) : undefined });
  });
  app.post('/api/invoice-import/confirm', permitFinanceWrite, uploadFile(1), async (req, res) => {
    validateInvoiceFile(req.file.buffer, req.file.originalname);
    await saveInvoiceAttachment(req, res);
  });
  app.get('/api/ledger/:kind', async (req, res) => {
    res.json(await readLedger(pool, req.user, req.params.kind, { ...req.query, all: false }));
  });
  app.post('/api/ledger/:kind', async (req, res) => {
    const { kind } = checkedRoute(req, 'write');
    if (['contracts', 'changes'].includes(kind)) throw new HttpError(400, '新建合同必须上传合同原件，请从合同台账进入「新建合同」');
    const number = req.body?.number;
    const options = kind === 'projects'
      ? { autoNumber: number == null || (typeof number === 'string' && !number.trim()) }
      : { status: req.body?.status, autoNumber: kind === 'payments' };
    const result = await transaction(pool, db => saveLedger(db, req.user, kind, req.body, options));
    res.status(201).json(result);
  });
  app.get('/api/ledger/:kind/reviewers', async (req, res) => {
    const { kind } = checkedRoute(req, 'write');
    if (!reviewPermission[kind]) throw new HttpError(400, '该台账不需要复核');
    const id = integer(req.query.id, '记录');
    const record = id ? await findRecord(pool, req.user, kind, id) : null;
    let projectId = integer(req.query.projectId, '项目');
    if (req.query.contractId) {
      const contract = await findRecord(pool, req.user, 'contracts', integer(req.query.contractId, '合同', true));
      projectId = contract.projectId;
    }
    projectId ??= record?.projectId;
    if (!projectId) throw new HttpError(400, '请先选择所属项目或合同');
    const items = await reviewerOptions(pool, req.user, kind, record, projectId, req.query.editing === '1');
    res.json({ items, reviewerId: record?.reviewerId });
  });
  app.get('/api/ledger/:kind/:id', async (req, res) => {
    const { kind, id } = checkedRoute(req);
    res.json(await findRecord(pool, req.user, kind, id));
  });
  app.put('/api/ledger/:kind/:id', async (req, res) => {
    const { kind, id } = checkedRoute(req, 'write');
    const options = kind === 'projects' ? { id } : { id, status: req.body?.status };
    res.json(await transaction(pool, db => saveLedger(db, req.user, kind, req.body, options)));
  });
  app.get('/api/ledger/:kind/:id/delete-preview', async (req,res) => {
    const { kind,id } = checkedRoute(req);
    res.json(await transaction(pool, db => ledgerDeletion(db,req.user,kind,id), 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'));
  });
  app.delete('/api/ledger/:kind/:id', async (req,res) => {
    const { kind,id } = checkedRoute(req);
    try {
      const result = await transaction(pool, db => ledgerDeletion(db,req.user,kind,id,req.body?.token ?? null));
      res.json(result);
      app.emit('ledger-deleted');
    } catch (error) {
      if (error.code === '55P03' || error.code === '40P01') throw new HttpError(409,'关联数据正在修改，请稍后重新确认。');
      throw error;
    }
  });
  app.post('/api/ledger/:kind/:id/submit', async (req, res) => {
    const { kind, id } = checkedRoute(req, 'write');
    res.json(await transaction(pool, db => submitLedger(db, req.user, kind, id, req.body?.reviewerId)));
  });
  app.put('/api/ledger/:kind/:id/reviewer', async (req, res) => {
    const { kind, id } = checkedRoute(req, 'write');
    if (!reviewPermission[kind] || req.body?.reviewerId === undefined) throw new HttpError(400, '请选择复核方式');
    res.json(await transaction(pool, async db => {
      const record = await findRecord(db, req.user, kind, id, true);
      if (record.status !== 'submitted') throw new HttpError(409, '仅待复核单据可调整复核人');
      if (record.updatedBy !== req.user.id) throw new HttpError(403, '仅提交人可调整复核人');
      const reviewer = await checkedReviewer(db, req.user, kind, record, req.body.reviewerId);
      return setStatus(db, req.user, kind, record, 'submitted', 'reassign', '', reviewer);
    }));
  });
  app.post('/api/ledger/contracts/:id/withdraw', async (req, res) => {
    const id = integer(req.params.id, '合同', true);
    res.json(await transaction(pool, db => withdrawContract(db, req.user, id)));
  });
  app.post('/api/ledger/:kind/:id/review', async (req, res) => {
    const { kind, id } = checkedRoute(req);
    res.json(await transaction(pool, db => reviewLedger(db, req.user, kind, id, req.body)));
  });
  app.get('/api/ledger/:kind/:id/history', async (req, res) => {
    const { kind, id } = checkedRoute(req);
    await findRecord(pool, req.user, kind, id);
    const { rows } = await pool.query(`
      SELECT action, details, actor_name AS "actorName", created_at AS "createdAt"
      FROM audit_events WHERE entity = $1 AND entity_id = $2
      ORDER BY created_at DESC, id DESC`, [kind, String(id)]);
    res.json({ items: rows });
  });
  app.get('/api/ledger/:kind/:id/attachments', async (req, res) => {
    const { kind, id } = checkedRoute(req);
    await findRecord(pool, req.user, kind, id);
    const { rows } = await pool.query(`
      SELECT ${attachmentFields}${req.user.permissions.includes('system.admin') ? ', directory' : ''} FROM attachments
      WHERE kind = $1 AND record_id = $2 ORDER BY created_at DESC, id DESC`, [kind, id]);
    res.json({ items: rows });
  });
  app.post('/api/ledger/:kind/:id/attachments', async (req, _res, next) => {
    const { kind, id } = checkedRoute(req, 'write');
    await findRecord(pool, req.user, kind, id);
    next();
  }, uploadAttachment, async (req, res) => {
    const { kind, id } = checkedRoute(req, 'write');
    if (['contracts', 'changes'].includes(kind) && req.query.contractFile === '1') validateContractFile(req.file.buffer, req.file.originalname);
    const { attachment } = await saveWithAttachment(pool, attachmentDir, req.user, kind, req.file,
      db => findRecord(db, req.user, kind, id, true));
    res.status(201).json(attachment);
  });
  app.get('/api/attachments/:id', async (req, res, next) => {
    const source = await attachmentSource(pool, req.user, req.params.id, attachmentDir);
    if (source.contents) return res.attachment(source.name).type('application/octet-stream').send(source.contents);
    res.set('Content-Type', 'application/octet-stream');
    res.download(source.path, source.name, error => {
      if (error) next(attachmentError(error));
    });
  });
  app.get('/api/attachments/:id/preview', async (req, res) => {
    const source = await attachmentSource(pool, req.user, req.params.id, attachmentDir);
    const ext = extname(source.name).toLowerCase();
    const buffer = source.contents ?? await readFile(source.path).catch(error => { throw attachmentError(error); });
    if (['.doc', '.docx', '.xml'].includes(ext)) {
      const { text } = await readContractDocument(buffer, source.name);
      return res.json({ text });
    }
    if (ext === '.txt') {
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
        if (!text.includes('\0')) return res.json({ text });
      } catch {}
      throw new HttpError(415, '文本编码不受支持，请下载查看');
    }
    let mime;
    if (ext === '.pdf' && buffer.subarray(0, 5).toString() === '%PDF-') mime = 'application/pdf';
    if (ext === '.png' && buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) mime = 'image/png';
    if (['.jpg', '.jpeg'].includes(ext) && buffer.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) mime = 'image/jpeg';
    if (!mime) throw new HttpError(415, '此文件暂不支持在线预览，请下载查看');
    res.set({
      'Content-Disposition': 'inline', 'X-Frame-Options': 'SAMEORIGIN',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'self'",
    }).type(mime).send(buffer);
  });
  app.get('/api/reviews', async (req, res) => {
    res.json(await transaction(pool, db => readReviews(db, req.user, req.query), 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'));
  });
  app.get('/api/dashboard', async (req, res) => {
    res.json(await transaction(pool, db => readDashboard(db, req.user, req.query), 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'));
  });
}
