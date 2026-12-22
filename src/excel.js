import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import multer from 'multer';
import { branchIds, hasBranch } from './branch-scope.js';
import { HttpError } from './errors.js';
import { numberKey, readDashboard, readLedger, saveLedger } from './ledger.js';
import { dictionaryOptions, originalContractTypeLabels } from './settings.js';

const maxRows = 1000;
const upload = multer({ limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 0 } }).single('file');
const branchColumn = ['branchCode', '分支机构编码'];
const projectRef = [branchColumn, ['projectNumber', '项目编号']];
const contractRef = [...projectRef, ['contractNumber', '合同编号']];
const noteColumn = ['note', '备注'];
const specs = {
  projects: {
    name: '项目', permission: 'project.write', columns: [branchColumn, ['number', '项目编号'],
      ['name', '项目名称'], ['sector', '行业'], ['customer', '客户'], ['manager', '项目负责人'],
      ['startDate', '开始日期'], ['endDate', '结束日期'], ['status', '项目状态']],
    notes: ['项目编号、项目名称和项目状态必填。项目状态填写筹备中、进行中、已完工或已暂停。'],
  },
  contracts: {
    name: '合同', permission: 'contract.write', columns: [...projectRef, ['number', '合同编号'],
      ['name', '合同名称'], ['type', '合同类型'], ['upstreamNumber', '上游合同编号'], ['partyA', '甲方'],
      ['partyB', '乙方'], ['signedDate', '签订日期'], ['amount', '合同金额'], ['supplierName', '供应商名称']],
    notes: ['项目编号、合同编号、合同名称、合同类型、签订日期和合同金额必填。',
      '对下合同可填本分公司已建档的供应商名称。同名时，在供应商名称列填字典编号 GYS-数字。',
      '如关联上游合同，填写同项目的上游合同编号。同批导入时，上游合同写在前面。',
      '可先导入台账数据，再在合同详情中补传原件。'],
  },
  changes: {
    name: '合同变更', permission: 'contract.write', columns: [...contractRef, ['number', '变更编号'],
      ['name', '变更名称'], ['date', '变更日期'], ['amount', '变更金额'], noteColumn],
    notes: ['项目编号、合同编号、变更编号、变更名称、变更日期和变更金额必填。合同编号填写主合同编号。',
      '变更金额可填正数或负数，且不能为零。可在变更合同详情中补传原件。'],
  },
  invoices: {
    name: '发票', permission: 'finance.write', columns: [...contractRef, ['number', '发票编号'],
      ['date', '开票日期'], ['amount', '开票金额'], ['originalNumber', '原发票编号'], noteColumn],
    notes: ['项目编号、合同编号、发票编号、开票日期和开票金额必填。', '正常开票填正金额。红冲填负金额及同合同已复核的原发票编号。'],
  },
  payments: {
    name: '收付款', permission: 'finance.write', columns: [...contractRef, ['number', '收付款编号'],
      ['date', '收付款日期'], ['amount', '收付款金额'], ['originalNumber', '原收付款编号'], noteColumn, ['receiptTypeName', '收付款类型']],
    notes: ['总包回款、供应商付款均填写已启用的收付款类型名称，冲回留空。', '项目编号、合同编号、收付款编号、收付款日期和收付款金额必填。', '正常收付款填正金额。冲回填负金额及同合同已复核的原收付款编号。'],
  },
};
const projectStatus = { planned: '筹备中', active: '进行中', completed: '已完工', suspended: '已暂停' };
const businessStatus = { draft: '草稿', submitted: '待复核', approved: '已复核', returned: '已退回' };
const direction = { upstream: '对上', downstream: '对下' };
const dateFields = new Set(['date', 'startDate', 'endDate', 'signedDate', 'entryDate']);
const moneyFields = new Set(['receipts', 'payments', 'balance']);
const branchColumnExport = ['branchName', '分支机构'];
const stateColumnExport = ['status', '复核状态'];
const nameColumns = { project: ['projectName', '项目名称'], contract: ['contractName', '合同名称'] };

function specFor(kind) {
  if (!Object.hasOwn(specs, kind)) throw new HttpError(404, '未知的台账类型');
  return specs[kind];
}

export function addSheet(workbook, name, columns, rows = []) {
  const sheet = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.columns = columns.map(([key, header]) => {
    let numFmt = '@';
    if (dateFields.has(key)) numFmt = 'yyyy-mm-dd';
    if (key.toLowerCase().includes('amount') || moneyFields.has(key)) numFmt = '#,##0.00;[Red]-#,##0.00';
    return { key, header, width: key === 'note' ? 36 : (key.endsWith('Name') || key === 'name' ? 24 : 18), style: { numFmt } };
  });
  const header = sheet.getRow(1);
  header.height = 23;
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF184259' } };
  header.alignment = { vertical: 'middle' };
  sheet.addRows(rows);
  if (rows.length) sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  return sheet;
}

export async function sendWorkbook(res, workbook, name, recordDownload) {
  const data = await workbook.xlsx.writeBuffer();
  if (recordDownload) await recordDownload();
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${name}.xlsx`)}`);
  res.send(Buffer.from(data));
}

function checkZipSize(buffer) {
  const endSignature = 0x06054b50;
  const entrySignature = 0x02014b50;
  const start = Math.max(0, buffer.length - 65557);
  let end = buffer.length - 22;
  while (end >= start && (buffer.readUInt32LE(end) !== endSignature || end + 22 + buffer.readUInt16LE(end + 20) !== buffer.length)) end--;
  if (end < start) throw new HttpError(400, '请选择有效的 .xlsx 文件');
  const entries = buffer.readUInt16LE(end + 10);
  if (entries > 500) throw new HttpError(400, '工作簿内容过大，请按模板分批导入');
  let offset = buffer.readUInt32LE(end + 16);
  let totalSize = 0;
  for (let i = 0; i < entries; i++) {
    if (offset + 46 > end || buffer.readUInt32LE(offset) !== entrySignature) throw new HttpError(400, '请选择有效的 .xlsx 文件');
    totalSize += buffer.readUInt32LE(offset + 24);
    if (totalSize > 24 * 1024 * 1024) throw new HttpError(400, '工作簿内容过大，请按模板分批导入');
    offset += 46 + buffer.readUInt16LE(offset + 28) + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
}

function readCell(cell, key, date1904) {
  let value = cell.value;
  if (value === null || value === undefined) return '';
  if (cell.type === ExcelJS.ValueType.Formula || cell.type === ExcelJS.ValueType.Error) {
    throw new HttpError(400, '数据单元格须填写实际值');
  }
  if (/number$/i.test(key) && typeof value === 'number' && Math.abs(value) >= 1e15) {
    throw new HttpError(400, '长编号可能已丢失精度，请将单元格设为文本后重新填写原始编号');
  }
  if (value.richText) value = value.richText.map(part => part.text).join('');
  if (value.hyperlink) value = value.text;
  if (dateFields.has(key) && typeof value === 'number') {
    if (!Number.isInteger(value) || value < (date1904 ? 0 : 1) || (!date1904 && value === 60)) {
      throw new HttpError(400, '日期须填写有效的日历日期');
    }
    const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, value > 60 ? 30 : 31);
    value = new Date(base + value * 86400000);
  }
  if (value instanceof Date) {
    if (!dateFields.has(key)) throw new HttpError(400, '请将日期格式的单元格改为文本并重新填写');
    if (!Number.isFinite(value.getTime()) || value.getUTCFullYear() > 9999) throw new HttpError(400, '日期超出有效范围');
    return value.toISOString().slice(0, 10);
  }
  if (typeof value !== 'string' && typeof value !== 'number') throw new HttpError(400, '单元格格式无效');
  return String(value).trim();
}

export async function loadRows(file, spec) {
  if (!file || !/\.xlsx$/i.test(file.originalname)) throw new HttpError(400, '请上传 .xlsx 文件');
  checkZipSize(file.buffer);
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(file.buffer);
  } catch {
    throw new HttpError(400, '无法读取工作簿，请使用系统模板另存为 .xlsx 文件');
  }
  const sheet = workbook.getWorksheet(spec.name) || workbook.worksheets[0];
  if (!sheet) throw new HttpError(400, '工作簿中没有数据表');
  const headers = new Map();
  sheet.getRow(1).eachCell((cell, column) => {
    const header = cell.text.trim();
    if (header && headers.has(header)) throw new HttpError(400, `第 1 行的表头“${header}”重复`);
    headers.set(header, column);
  });
  if (spec === specs.payments && !headers.has('收付款类型') && headers.has('回款类型')) headers.set('收付款类型', headers.get('回款类型'));
  const missing = spec.columns.filter(([key, header]) => !['supplierName','receiptTypeName'].includes(key) && !headers.has(header));
  if (missing.length) throw new HttpError(400, `第 1 行缺少模板列：${missing.map(([, header]) => header).join('、')}`);
  const rows = [];
  const errors = [];
  sheet.eachRow((row, number) => {
    const hasValue = ([, header]) => {
      if (!headers.has(header)) return false;
      const cell = row.getCell(headers.get(header));
      return cell.type === ExcelJS.ValueType.Formula || cell.text.trim();
    };
    if (number === 1 || !spec.columns.some(hasValue)) return;
    if (rows.length + errors.length >= maxRows) throw new HttpError(400, `每次最多上传 ${maxRows} 行数据`);
    try {
      const data = {};
      for (const [key, header] of spec.columns) {
        try {
          data[key] = headers.has(header) ? readCell(row.getCell(headers.get(header)), key, workbook.properties.date1904) : '';
        } catch (error) {
          throw new HttpError(400, `${header}：${error.message}`);
        }
      }
      rows.push({ row: number, data });
    } catch (error) {
      errors.push({ row: number, message: error.message });
    }
  });
  if (!rows.length && !errors.length) errors.push({ row: 2, message: '请填写至少一条数据' });
  return { rows, errors };
}

function keyOf(...values) {
  return JSON.stringify(values.map(value => String(value).trim().toLowerCase()));
}

function enumValue(value, labels) {
  return Object.keys(labels).find(key => labels[key] === value) ?? value;
}

async function getActiveContractTypes(db) {
  const { contractTypes } = await dictionaryOptions(db);
  return new Map(contractTypes.filter(item => item.active).map(item => [item.id, item]));
}

function contractTypeCode(value, types) {
  if (types.has(value)) return value;
  for (const [code, { label }] of types) if (label === value) return code;
  const oldCode = enumValue(value, originalContractTypeLabels);
  const oldRule = oldCode === 'upstream' ? 'upstream' : 'downstream';
  return types.get(oldCode)?.contractKind === oldRule ? oldCode : value;
}

async function allItems(db, user, kind, filters = {}) {
  return (await readLedger(db, user, kind, { ...filters, all: true })).items;
}

async function getBranches(db) {
  return (await db.query('SELECT id, code FROM branches WHERE deleted_at IS NULL')).rows;
}

async function getReferences(db, user, kind) {
  const branches = await getBranches(db);
  const projects = kind === 'projects' ? [] : await allItems(db, user, 'projects');
  const contracts = kind === 'projects' ? [] : await allItems(db, user, 'contracts');
  const originals = kind === 'invoices' || kind === 'payments' ? await allItems(db, user, kind) : [];
  const suppliers = kind === 'contracts' ? (await db.query(
    'SELECT id, name, branch_id, catalog_id FROM suppliers WHERE $1::integer[] IS NULL OR branch_id=ANY($1) ORDER BY id', [branchIds(user)])).rows : [];
  const receiptTypes = kind === 'payments' ? (await db.query(
    "SELECT id,label FROM data_dictionaries WHERE category='receipt_types' AND active AND deleted_at IS NULL")).rows : [];
  const supplierNames = new Map();
  const supplierNumbers = new Map(suppliers.map(item => [keyOf(item.branch_id, 'GYS-' + item.id), item.id]));
  for (const item of suppliers) {
    const nameKey = keyOf(item.branch_id,item.name);
    supplierNames.set(nameKey, supplierNames.has(nameKey) ? null : item.id);
    if (item.catalog_id) {
      const catalogKey = keyOf(item.branch_id, 'GYS-' + item.catalog_id);
      if (!supplierNumbers.has(catalogKey)) supplierNumbers.set(catalogKey, item.id);
    }
  }
  return {
    receiptTypes: new Map(receiptTypes.map(item => [item.label, item.id])),
    supplierNames,
    supplierNumbers,
    branches: new Map(branches.map(item => [keyOf(item.code), item.id])),
    projects: new Map(projects.flatMap(item => item.branchIds.map(id => [keyOf(id, numberKey(item.number)), item]))),
    contracts: new Map(contracts.map(item => [keyOf(item.projectId, item.number), item])),
    originals: new Map(originals.map(item => [keyOf(item.contractId, item.number), item])),
  };
}

function prepareInput(user, kind, data, refs) {
  const { branchCode, projectNumber, contractNumber, upstreamNumber, originalNumber, ...input } = data;
  if (kind === 'projects' && branchCode) {
    const members = String(branchCode).split(/[,，、]/).map(code => refs.branches.get(keyOf(code.trim())));
    if (members.some(id => !id)) throw new HttpError(400, '分支机构编码不存在');
    if (members.some(id => !hasBranch(user, id))) throw new HttpError(403, '没有权限导入该分支机构的数据');
    return { ...input, branchId:members[0], branchIds:members, status:enumValue(input.status, projectStatus) };
  }
  const branchId = branchCode ? refs.branches.get(keyOf(branchCode)) : user.branchId;
  if (!branchId) throw new HttpError(400, branchCode ? '分支机构编码不存在' : '请填写分支机构编码');
  if (!hasBranch(user, Number(branchId))) throw new HttpError(403, '没有权限导入该分支机构的数据');
  if (kind === 'projects') return { ...input, branchId, status: enumValue(input.status, projectStatus) };
  const project = refs.projects.get(keyOf(branchId, numberKey(String(projectNumber))));
  if (!project) throw new HttpError(400, projectNumber ? '所填项目编号在该分支机构不存在' : '请填写项目编号');
  if (kind === 'contracts') {
    const upstream = upstreamNumber && refs.contracts.get(keyOf(project.id, upstreamNumber));
    if (upstreamNumber && !upstream) throw new HttpError(400, '所填上游合同编号在该项目不存在');
    const supplierKey = keyOf(branchId,input.supplierName || '');
    const supplierId = input.supplierName && (refs.supplierNumbers.get(supplierKey) ?? refs.supplierNames.get(supplierKey));
    if (supplierId === null) throw new HttpError(400,'该分公司有多个同名供应商，请在供应商名称列填写字典编号');
    if (input.supplierName && !supplierId) throw new HttpError(400, '供应商名称在该分公司不存在');
    return { ...input, ownerBranchId:branchId, projectId: project.id, upstreamId: upstream?.id, supplierId };
  }
  const contract = refs.contracts.get(keyOf(project.id, contractNumber));
  if (!contract) throw new HttpError(400, contractNumber ? '所填合同编号在该项目不存在' : '请填写合同编号');
  if (contract.branchId !== branchId) throw new HttpError(400, '分支机构与合同归属分公司不一致');
  if (kind === 'payments' && input.receiptTypeName) {
    input.receiptTypeId = refs.receiptTypes.get(input.receiptTypeName);
    if (!input.receiptTypeId) throw new HttpError(400, '请填写已启用的收付款类型名称');
  }
  const original = originalNumber && refs.originals.get(keyOf(contract.id, originalNumber));
  if (originalNumber && !original) throw new HttpError(400, `所填原${kind === 'invoices' ? '发票' : '收付款'}编号在该合同不存在`);
  return { ...input, contractId: contract.id, originalId: original?.id };
}

function validationMessage(error) {
  if (error instanceof HttpError && error.status < 500) return error.message;
  if (error.code === '23505') return '编号已存在';
  if (error.code === '22003' || error.code === '22P02') return '数据格式错误或数值超出范围';
  throw error;
}

async function checkRows(db, user, kind, rows, confirmedRows) {
  const refs = await getReferences(db, user, kind);
  const types = kind === 'contracts' ? await getActiveContractTypes(db) : null;
  const normalizedRows = types ? rows.map(({ row, data }) => ({
    row, data: { ...data, type: contractTypeCode(data.type, types) },
  })) : rows;
  const errors = [];
  const warnings = [];
  const seen = new Map();
  for (const { row, data } of normalizedRows) {
    await db.query('SAVEPOINT import_row');
    try {
      const input = prepareInput(user, kind, data, refs);
      const parent = kind === 'invoices' ? null : input.contractId ?? input.projectId ?? input.branchId;
      const key = keyOf(parent, numberKey(input.number));
      if (seen.has(key)) throw new HttpError(409, `编号「${input.number}」与本文件第 ${seen.get(key)} 行重复，请删除重复行。`);
      const item = await saveLedger(db, user, kind, input, {
        status: kind === 'projects' ? undefined : 'submitted',
        onCrossProject(message) {
          if (!confirmedRows) warnings.push({ row, message });
          else if (!confirmedRows.has(row)) throw new HttpError(409, message + '请重新预检。');
        },
      });
      seen.set(key, row);
      if (kind === 'contracts') refs.contracts.set(keyOf(item.projectId, item.number), item);
    } catch (error) {
      await db.query('ROLLBACK TO SAVEPOINT import_row');
      errors.push({ row, message: validationMessage(error) });
    }
    await db.query('RELEASE SAVEPOINT import_row');
  }
  return { rows: normalizedRows, errors, warnings };
}

async function transaction(pool, operation, shouldCommit = () => true, begin = 'BEGIN') {
  const db = await pool.connect();
  try {
    await db.query(begin);
    const result = await operation(db);
    await db.query(shouldCommit(result) ? 'COMMIT' : 'ROLLBACK');
    return result;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    db.release();
  }
}

async function exportLedger(workbook, db, user, kind, filters) {
  const spec = specFor(kind);
  const reportFilters = kind === 'contracts' ? { ...filters, contractTotals: '1' } : filters;
  const [rows, branches] = await Promise.all([allItems(db, user, kind, reportFilters), getBranches(db)]);
  const branchCodes = new Map(branches.map(item => [item.id, item.code]));
  const upstreamContracts = kind === 'contracts' && filters.direction === 'upstream';
  const columns = spec.columns.filter(([key]) => key !== 'status' && !(upstreamContracts && key === 'supplierName'));
  columns.splice(1, 0, branchColumnExport);
  if (kind !== 'projects') columns.push(nameColumns.project);
  if (kind === 'contracts') columns.push(['changeAmount', '累计变更额'], ['contractAmount', '当前合同额']);
  if (['contracts', 'changes'].includes(kind)) columns.push(['contractAttachmentStatus', '合同附件']);
  if (kind !== 'projects' && kind !== 'contracts') columns.push(nameColumns.contract);
  if (kind === 'invoices') columns.push(['supplierName','供应商名称']);
  if (kind === 'invoices' || kind === 'payments') columns.push(['direction', '业务方向']);
  columns.push(kind === 'projects' ? ['status', '项目状态'] : stateColumnExport);
  addSheet(workbook, spec.name, columns, rows.map(item => ({
    ...item,
    contractAttachmentStatus: item.hasContractFile ? '已上传' : '合同附件未导入',
    branchCode: kind === 'projects' ? item.branchIds.map(id => branchCodes.get(id)).join(',') : branchCodes.get(item.branchId),
    status: (kind === 'projects' ? projectStatus : businessStatus)[item.status] || item.status,
    type: item.typeLabel ?? originalContractTypeLabels[item.type] ?? item.type,
    direction: direction[item.direction] || item.direction,
  })));
  return spec.name;
}

async function exportDashboard(workbook, db, user, filters) {
  const { summary, contracts, trend, branches, period, supplierPayments, dimensionColumns, dimensionRows } = await readDashboard(db, user, filters);
  const flowLabels = {
    upstreamInvoice: '对上开票金额', downstreamInvoice: '对下开票金额', receipts: '收款金额', payments: '付款金额',
  };
  const summaryLabels = {
    projectCount: '项目数', contractCount: '合同数', upstreamContract: '对上合同金额', downstreamContract: '对下合同金额',
    ...flowLabels, upstreamBalance: '应收余额', downstreamBalance: '应付余额', cashNet: '现金净额', reviewCount: '待复核数',
  };
  const metrics = (values, labels) => Object.entries(labels).map(([key, name]) => ({ name, value: values[key] }));
  const metricColumns = [['name', '指标'], ['value', '数值']];
  const supplierView = Boolean(filters.supplierId);
  if (supplierView) {
    const { rows: [supplier] } = await db.query(`SELECT s.name,s.credit_code, b.name AS branch FROM suppliers s JOIN branches b ON b.id=s.branch_id
      WHERE s.id=$1 AND ($2::integer[] IS NULL OR s.branch_id=ANY($2))`, [filters.supplierId,branchIds(user)]);
    if (!supplier) throw new HttpError(404, '供应商不存在');
    addSheet(workbook, '供应商统计', metricColumns, [
      { name: '供应商', value: supplier.name }, { name: '统一社会信用代码', value: supplier.credit_code || '未填写' },
      ...metrics(summary, {contractCount:'合同数', downstreamContract:'对下合同额', downstreamInvoice:'累计收票', payments:'累计付款', downstreamBalance:'应付余额'}),
      ...metrics(period, {downstreamInvoice:'期间收票', payments:'期间付款'})]);
  } else addSheet(workbook, '经营统计', metricColumns, metrics(summary, summaryLabels));
  if (dimensionColumns) {
    const sheet = addSheet(workbook, dimensionColumns[0][1] + '维度汇总', dimensionColumns, dimensionRows);
    for (const [key] of dimensionColumns.slice(1)) sheet.getColumn(key).numFmt = '#,##0.00;[Red]-#,##0.00';
  }
  addSheet(workbook, '项目合同明细', [
    branchColumnExport, ['sector', '行业'], projectRef[1], nameColumns.project, contractRef[2], nameColumns.contract,
    ['type', '合同类型'], ['direction', '业务方向'], ['signedDate', '签订日期'], ['contractAmount', '合同金额'],
    ['invoiceAmount', '开票金额'], ['paidAmount', '收付款金额'], ['balance', '余额'],
  ], contracts.map(item => ({ ...item, contractNumber:item.number, contractName: item.name,
    type: item.typeLabel ?? originalContractTypeLabels[item.type] ?? item.type, direction: direction[item.direction] })));
  if (supplierView) {
    const dateTo = filters.dateTo || new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',dateStyle:'short'}).format();
    const {items} = await readLedger(db,user,'payments',{...filters,dateTo,status:'approved',all:true});
    addSheet(workbook,'期间付款明细',[branchColumnExport,nameColumns.project,nameColumns.contract,['number','流水号'],['date','付款日期'],['amount','实付金额']],items);
    return '供应商统计';
  }
  addSheet(workbook, '供应商付款情况', [branchColumnExport,['supplierName','供应商'],['creditCode','统一社会信用代码'],['payments','累计付款'],['periodPayments','期间付款'],['balance','应付余额']],
    supplierPayments.map(row => ({ ...row, supplierName: row.supplierName ?? '未关联供应商' })));
  addSheet(workbook, '收付款趋势', [['month', '月份'], ['receipts', '收款金额'], ['payments', '付款金额']], trend);
  addSheet(workbook, '分支机构统计', [['name', '分支机构'], ['receipts', '收款金额'], ['payments', '付款金额']], branches);
  addSheet(workbook, '期间收支', metricColumns, metrics(period, flowLabels));
  return '经营统计';
}

export function mountExcel(app, { pool, permit, audit }) {
  function importSpecFor(user, kind) {
    const spec = specFor(kind);
    permit(user, 'data.import');
    permit(user, spec.permission);
    return spec;
  }

  app.get('/api/excel/:kind/template', async (req, res) => {
    const { kind } = req.params;
    const spec = importSpecFor(req.user, kind);
    const workbook = new ExcelJS.Workbook();
    addSheet(workbook, spec.name, spec.columns);
    const notes = [
      '使用第一张工作表填写数据，每条数据占一行，请保留表头。',
      '分支机构用户可以留空分支机构编码；总部用户须填写。多公司项目用逗号分隔编码，合同及其关联记录只填写合同归属公司编码。编号建议使用文本格式。',
      '日期使用 YYYY-MM-DD。先导入项目，再导入主合同。变更合同、发票和收付款须引用已有主合同。',
      ...spec.notes,
    ];
    if (kind === 'contracts') {
      const types = await getActiveContractTypes(pool);
      notes.push('合同类型填写名称或编码：' + [...types.values()].map(({ id, label }) => label + '（' + id + '）').join('、') + '。');
    }
    const info = addSheet(workbook, '填表说明', [['text', '填写规则']], notes.map(text => ({ text })));
    info.getColumn('text').width = 92;
    await sendWorkbook(res, workbook, `${spec.name}导入模板`);
  });

  app.post('/api/excel/:kind/precheck', (req, res, next) => {
    importSpecFor(req.user, req.params.kind);
    upload(req, res, error => {
      if (error?.code === 'LIMIT_FILE_SIZE') return next(new HttpError(400, '上传文件不能超过 5 MB'));
      if (error) return next(new HttpError(400, '请通过 file 字段上传单个 .xlsx 文件'));
      next();
    });
  }, async (req, res) => {
    const { kind } = req.params;
    const { rows, errors } = await loadRows(req.file, specFor(kind));
    let normalizedRows = rows;
    const warnings = [];
    if (rows.length) {
      const checked = await transaction(pool, db => checkRows(db, req.user, kind, rows), () => false);
      errors.push(...checked.errors);
      warnings.push(...checked.warnings);
      normalizedRows = checked.rows;
    }
    errors.sort((a, b) => a.row - b.row);
    let token = null;
    if (!errors.length) {
      token = randomUUID();
      await transaction(pool, async db => {
        await db.query("DELETE FROM excel_imports WHERE confirmed_count IS NULL AND created_at < now() - interval '1 day'");
        await db.query('INSERT INTO excel_imports (token, user_id, kind, rows) VALUES ($1, $2, $3, $4)',
          [token, req.user.id, kind, JSON.stringify(normalizedRows)]);
      });
    }
    res.json({ token, errors, warnings, count: rows.length, rows });
  });

  app.post('/api/excel/:kind/confirm', async (req, res) => {
    const { kind } = req.params;
    importSpecFor(req.user, kind);
    const { token } = req.body || {};
    if (typeof token !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(token)) {
      throw new HttpError(400, '请先校验导入文件');
    }
    const result = await transaction(pool, async db => {
      const { rows: [batch] } = await db.query(`SELECT rows, confirmed_count, created_at > now() - interval '1 day' AS valid
        FROM excel_imports WHERE token = $1 AND user_id = $2 AND kind = $3 FOR UPDATE`, [token, req.user.id, kind]);
      if (batch?.confirmed_count != null) return { count: batch.confirmed_count };
      if (!batch?.valid) throw new HttpError(400, '校验记录已失效，请重新上传文件');
      const confirmed = Array.isArray(req.body.confirmedRows) ? req.body.confirmedRows : [];
      const { errors } = await checkRows(db, req.user, kind, batch.rows, new Set(confirmed));
      if (errors.length) return { errors };
      const count = batch.rows.length;
      await db.query('UPDATE excel_imports SET confirmed_count = $2, rows = NULL WHERE token = $1', [token, count]);
      await audit(db, req.user, 'import.confirm', kind, null, { count }, req.user.branchId);
      return { count };
    }, result => !result.errors);
    if (result.errors) return res.status(409).json({ error: '业务数据已更新，请根据行错误检查文件', errors: result.errors });
    res.json(result);
  });

  app.get('/api/excel/:kind/export', async (req, res) => {
    permit(req.user, 'business.read');
    permit(req.user, 'business.export');
    const workbook = new ExcelJS.Workbook();
    const { kind } = req.params;
    const name = kind === 'dashboard'
      ? await transaction(pool, db => exportDashboard(workbook, db, req.user, req.query), undefined,
        'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
      : await exportLedger(workbook, pool, req.user, kind, req.query);
    await sendWorkbook(res, workbook, `${name}导出`, () => audit(pool, req.user, 'excel.export', kind, null));
  });
}
