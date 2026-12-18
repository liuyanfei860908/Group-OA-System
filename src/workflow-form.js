import { acceptsWorkflowInitiator, upgradeWorkflowInitiatorLink, workflowInitiatorField, workflowKinds } from '../public/workflow-fields.js';
import { calculateWorkflowNumber, calculationSources, workflowDetailLimit } from '../public/workflow-calculation.js';
import { HttpError } from './errors.js';
import { orgKey } from './organization-workflow.js';

const choices = new Set(['select', 'radio', 'checkbox']);
const layout = new Set(['title', 'note']);
const attachments = new Set(['file', 'image']);
export const workflowLedgerKinds = Object.freeze({
  ledgerProject: 'projects', ledgerContract: 'contracts', paymentContract: 'downstream-contracts', paymentType: 'payment-types',
});
const ordered = new Set(['number', 'date', 'time']);
const textLimits = { text: 200, textarea: 4000, phone: 40, address: 400 };
const types = new Set([...choices, ...layout, ...attachments, ...ordered, ...Object.keys(textLimits),
  ...Object.keys(workflowLedgerKinds), 'dateRange', 'person', 'organization', 'detail']);
const organization = { key: 'organization', label: '所属组织', type: 'organization' };
const travelDays = { key: 'days', label: '出差天数', type: 'number', step: 1 };
const isObject = raw => raw !== null && typeof raw === 'object' && !Array.isArray(raw);
const blank = value => value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);
const fieldKey = /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/;

function text(raw, max, invalid) {
  const value = typeof raw === 'string' ? raw.trim().toWellFormed() : '';
  if (!value || value.length > max || value.includes('\0')) return invalid();
  return value;
}

function number(raw, invalid) {
  const value = typeof raw === 'number' || typeof raw === 'string' ? String(raw).trim() : '';
  if (!/^-?\d{1,10}(?:\.\d{1,4})?$/.test(value)) return invalid();
  return Number(value);
}

function id(raw, invalid) {
  if ((typeof raw !== 'number' && typeof raw !== 'string') || !/^\d+$/.test(String(raw))) return invalid();
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 2147483647) return invalid();
  return value;
}

function date(raw, invalid) {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return invalid();
  const value = new Date(raw + 'T00:00:00Z');
  if (!Number.isFinite(+value) || value.toISOString().slice(0, 10) !== raw) return invalid();
  return raw;
}

function clockTime(raw, invalid) {
  if (typeof raw !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw)) return invalid();
  return raw;
}

function boundsValue(type, raw, invalid) {
  if (type === 'number') return number(raw, invalid);
  if (type === 'time') return clockTime(raw, invalid);
  return date(raw, invalid);
}

function inBounds(field, value) {
  return (field.min === undefined || value >= field.min) && (field.max === undefined || value <= field.max);
}

function fieldValue(field, raw) {
  const invalid = () => { throw new HttpError(400, '请填写有效的' + field.label + '。'); };
  const { type } = field;
  if (ordered.has(type)) {
    const value = boundsValue(type, raw, invalid);
    if (!inBounds(field, value)) return invalid();
    if (type === 'number' && field.step !== undefined) {
      const units = Math.round(value * 10000) - Math.round((field.min ?? 0) * 10000);
      if (units % Math.round(field.step * 10000) !== 0) return invalid();
    }
    return value;
  }
  if (type === 'dateRange') {
    if (!Array.isArray(raw) || raw.length !== 2) return invalid();
    const start = date(raw[0], invalid);
    const end = date(raw[1], invalid);
    if (end < start || !inBounds(field, start) || !inBounds(field, end)) return invalid();
    return [start, end];
  }
  if (type === 'organization' && raw === 'group') return raw;
  if (type === 'organization' || type === 'person') return String(id(raw, invalid));
  if (Object.hasOwn(workflowLedgerKinds, type)) return String(id(isObject(raw) ? raw.id : raw, invalid));
  if (attachments.has(type)) {
    if (!Array.isArray(raw) || raw.length > 20) return invalid();
    return [...new Set(raw.map(value => id(value, invalid)))];
  }
  if (type === 'detail') {
    if (!Array.isArray(raw) || raw.length > workflowDetailLimit) return invalid();
    return raw.map((row, index) => {
      const invalidRow = () => { throw new HttpError(400, '请检查「' + field.label + '」第 ' + (index + 1) + ' 行的分类、金额和说明。'); };
      if (!isObject(row) || !field.options.includes(row.category)) return invalidRow();
      const amount = number(row.amount, invalidRow);
      if (amount < 0 || Math.round(amount * 10000) % 100) return invalidRow();
      return { category: row.category, amount, description: blank(row.description) ? '' : text(row.description, 200, invalidRow) };
    });
  }
  if (type === 'checkbox') {
    if (!Array.isArray(raw) || raw.length > field.options.length || raw.some(value => !field.options.includes(value))) return invalid();
    return field.options.filter(value => raw.includes(value));
  }
  const value = text(raw, textLimits[type] ?? 200, invalid);
  if (choices.has(type) && !field.options.includes(value)) return invalid();
  if (type === 'phone' && (!/^\+?\d[\d ()-]*$/.test(value) || !/^\d{7,20}$/.test(value.replace(/\D/g, '')))) return invalid();
  return value;
}

function formFields(form, kind) {
  return form?.fields ?? (Object.hasOwn(workflowKinds, kind) ? workflowKinds[kind].fields : []);
}

function derivesTravelDays(fields, kind) {
  return kind === 'travel' && !fields.some(field => field.key === 'days') &&
    ['startDate', 'endDate'].every(key => fields.some(field => field.key === key && field.type === 'date'));
}

export function workflowConditionFields(form, kind) {
  const fields = formFields(form, kind).filter(field => !layout.has(field.type));
  return [organization, ...fields, ...(derivesTravelDays(fields, kind) ? [travelDays] : [])];
}

export function normalizeWorkflowRule(fields, raw) {
  const invalid = () => { throw new HttpError(400, '请选择有效的判断字段和比较方式。'); };
  const field = isObject(raw) && fields.find(item => item.key === raw.field);
  if (!field || layout.has(field.type)) return invalid();
  const { operator, target } = raw;
  if (field.key === workflowInitiatorField.key && operator !== 'eq' && operator !== 'ne') return invalid();
  if (operator === 'empty' || operator === 'notEmpty') return { field: field.key, operator, value: null, target };
  if (Object.hasOwn(workflowLedgerKinds, field.type) || field.type === 'detail') return invalid();
  if (operator === 'contains') {
    if (!Object.hasOwn(textLimits, field.type) && field.type !== 'checkbox') return invalid();
  } else if (operator === 'eq' || operator === 'ne') {
    if (field.type === 'checkbox' || field.type === 'dateRange' || attachments.has(field.type)) return invalid();
  } else if (!['gt', 'gte', 'lt', 'lte'].includes(operator) || !ordered.has(field.type)) {
    return invalid();
  }
  const comparison = { ...field, min: undefined, max: undefined, step: undefined };
  if (field.type === 'checkbox') comparison.type = 'select';
  if (field.type === 'phone' && operator === 'contains') comparison.type = 'text';
  const value = field.key === organization.key && orgKey(raw.value) ? raw.value : fieldValue(comparison, raw.value);
  return { field: field.key, operator, value, target };
}

export function workflowMatches(actual, { operator, value }) {
  if (operator === 'empty') return blank(actual);
  if (operator === 'notEmpty') return !blank(actual);
  if (blank(actual)) return false;
  switch (operator) {
    case 'eq': return actual === value;
    case 'ne': return actual !== value;
    case 'gt': return typeof actual === typeof value && actual > value;
    case 'gte': return typeof actual === typeof value && actual >= value;
    case 'lt': return typeof actual === typeof value && actual < value;
    case 'lte': return typeof actual === typeof value && actual <= value;
    case 'contains': return (typeof actual === 'string' || Array.isArray(actual)) && actual.includes(value);
    default: return false;
  }
}

export function normalizeWorkflowForm(raw, { draft = false } = {}) {
  if (!isObject(raw) || !Array.isArray(raw.fields) || raw.fields.length > 50) {
    throw new HttpError(400, '请配置有效的申请表单，最多 50 个组件。');
  }
  const name = text(raw.name, 100, () => { throw new HttpError(400, '请填写有效的表单名称。'); });
  const reason = text(raw.reason ?? '申请事由', 80, () => { throw new HttpError(400, '请填写有效的申请事由标签。'); });
  const keys = new Set();
  const inputFields = raw.fields.map(upgradeWorkflowInitiatorLink);
  const fields = inputFields.map(field => {
    if (!isObject(field) || typeof field.key !== 'string' || !fieldKey.test(field.key) ||
        field.key === organization.key || keys.has(field.key) || !types.has(field.type)) {
      throw new HttpError(400, '表单含有无效或重复的字段。');
    }
    const { key, type } = field;
    keys.add(key);
    const label = text(field.label, type === 'note' ? 400 : 80, () => { throw new HttpError(400, '请填写有效的字段名称。'); });
    const invalid = () => { throw new HttpError(400, '请检查「' + label + '」的字段设置。'); };
    const normalized = { key, type, label };
    if (field.valueSource !== undefined) {
      if (field.valueSource !== workflowInitiatorField.key || !acceptsWorkflowInitiator(type) || field.showWhen) return invalid();
      normalized.valueSource = field.valueSource;
    }
    if (!blank(field.width)) {
      if (field.width !== 'full' && field.width !== 'half') return invalid();
      normalized.width = field.width;
    }
    if (layout.has(type)) return normalized;
    if (field.required !== undefined && typeof field.required !== 'boolean') return invalid();
    normalized.required = field.required ?? false;
    if (!blank(field.placeholder)) normalized.placeholder = text(field.placeholder, 150, invalid);
    if (choices.has(type) || type === 'detail') {
      if (!Array.isArray(field.options) || !field.options.length || field.options.length > 40) return invalid();
      normalized.options = field.options.map(option => text(option, 80, invalid));
      if (new Set(normalized.options).size !== normalized.options.length) return invalid();
    }
    if (ordered.has(type) || type === 'dateRange') {
      for (const bound of ['min', 'max']) {
        if (!blank(field[bound])) normalized[bound] = boundsValue(type, field[bound], invalid);
      }
      if (normalized.min > normalized.max) return invalid();
    }
    if (type === 'number' && !blank(field.step)) {
      normalized.step = number(field.step, invalid);
      if (normalized.step <= 0) return invalid();
    }
    if (field.calculation !== undefined) {
      const calculation = field.calculation;
      if (type !== 'number' || !isObject(calculation)) return invalid();
      if (calculation.type === 'sum') {
        if (!Array.isArray(calculation.fields) || calculation.fields.length > 50 ||
            calculation.fields.some(key => typeof key !== 'string' || !fieldKey.test(key))) return invalid();
        normalized.calculation = { type: 'sum', fields: [...new Set(calculation.fields)] };
      } else if (calculation.type === 'detailSum') {
        const { field = '', category = '' } = calculation;
        if (typeof field !== 'string' || (field && !fieldKey.test(field)) || typeof category !== 'string' || category.length > 80) return invalid();
        normalized.calculation = { type: 'detailSum', field, category };
      } else return invalid();
    }
    return normalized;
  });
  const byKey = new Map(fields.map(field => [field.key, field]));
  const visibilityFields = [workflowInitiatorField, ...fields];
  for (const [index, field] of fields.entries()) {
    const visibility = inputFields[index].showWhen;
    if (visibility === undefined || visibility === null || layout.has(field.type)) continue;
    const invalid = () => new HttpError(400, '请检查「' + field.label + '」的显示条件。');
    if (!isObject(visibility)) throw invalid();
    const { field: key, operator, value } = visibility;
    const comparable = value == null || (typeof value === 'string' && value.length <= textLimits.textarea) || Number.isFinite(value);
    if (typeof key !== 'string' || !key || key.length > 48 || typeof operator !== 'string' ||
        !operator || operator.length > 16 || !comparable) {
      throw invalid();
    }
    try {
      const rule = normalizeWorkflowRule(visibilityFields, visibility);
      field.showWhen = { field: rule.field, operator: rule.operator, value: rule.value };
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      if (!draft) {
        throw new HttpError(400, '「' + field.label + '」的显示条件无效，请重新选择联动字段、比较方式或比较值。');
      }
      field.showWhen = { field: key, operator, value };
    }
  }
  const checked = new Set();
  const path = new Set();
  function checkDependencies(field) {
    if (!field || checked.has(field.key)) return;
    if (path.has(field.key)) throw new HttpError(400, '表单字段的计算或显示条件不能循环引用。');
    const calculation = field.calculation;
    const sources = calculation ? calculationSources(calculation) : [];
    if (calculation?.type === 'sum' && ((!draft && sources.length < 2) || sources.some(key => byKey.get(key)?.type !== 'number'))) {
      throw new HttpError(400, '请为「' + field.label + '」选择至少两个有效的数字字段参与求和。');
    }
    if (calculation?.type === 'detailSum') {
      const detail = byKey.get(calculation.field);
      if (!draft && (detail?.type !== 'detail' || (calculation.category && !detail.options.includes(calculation.category)))) {
        throw new HttpError(400, '请为「' + field.label + '」选择有效的费用明细和分类。');
      }
    }
    path.add(field.key);
    for (const key of sources) checkDependencies(byKey.get(key));
    if (field.showWhen) checkDependencies(byKey.get(field.showWhen.field));
    path.delete(field.key);
    checked.add(field.key);
  }
  fields.forEach(checkDependencies);
  const form = { name, reason, fields };
  if (isObject(raw.paymentLedger)) {
    form.paymentLedger = Object.fromEntries(Object.entries({
      project: ['ledgerProject'], contract: ['paymentContract'], paymentType: ['paymentType'], amount: ['number'], invoices: ['file', 'image'],
    }).map(([key, types]) => {
      const field = byKey.get(raw.paymentLedger[key]);
      return [key, field?.required && !field.showWhen && types.includes(field.type) ? field.key : ''];
    }));
  }
  return form;
}

export function workflowFormData(form, source, kind, { preview = false, initiatorId, initiatorName } = {}) {
  if (source != null && !isObject(source)) throw new HttpError(400, '申请表单数据无效。');
  const fields = formFields(form, kind).filter(field => !layout.has(field.type));
  const byKey = new Map(fields.map(field => [field.key, field]));
  const values = new Map();
  function read(field) {
    if (!field) return undefined;
    if (values.has(field.key)) return values.get(field.key);
    const rule = field.showWhen;
    let value;
    const compared = rule?.field === workflowInitiatorField.key
      ? (initiatorId == null ? undefined : String(initiatorId)) : rule && read(byKey.get(rule.field));
    if (!rule || workflowMatches(compared, rule)) {
      let raw;
      if (field.valueSource === workflowInitiatorField.key) raw = field.type === 'person' ? initiatorId : initiatorName;
      else if (field.calculation) raw = calculateWorkflowNumber(field.calculation, key => read(byKey.get(key)));
      else if (source && Object.hasOwn(source, field.key)) raw = source[field.key];
      const missing = blank(raw) || (field.type === 'dateRange' && Array.isArray(raw) && raw.length === 2 && raw.every(blank));
      if (missing && field.required && !preview) {
        throw new HttpError(400, field.calculation ? '请填写用于计算「' + field.label + '」的字段。' : '请填写' + field.label + '。');
      }
      if (!missing) value = fieldValue(field, raw);
    }
    values.set(field.key, value);
    return value;
  }
  const data = Object.fromEntries(fields.map(field => [field.key, read(field)]).filter(([, value]) => value !== undefined));
  if (['travel', 'leave'].includes(kind) && byKey.get('startDate')?.type === 'date' && byKey.get('endDate')?.type === 'date' &&
      data.startDate && data.endDate) {
    const days = (Date.parse(data.endDate) - Date.parse(data.startDate)) / 86400000 + 1;
    if (days < 1) throw new HttpError(400, '结束日期不能早于开始日期。');
    if (derivesTravelDays(fields, kind)) data.days = days;
    if (kind === 'leave' && byKey.get('days')?.type === 'number' && data.days > days) {
      throw new HttpError(400, '请假天数不能超过所选日期范围。');
    }
  }
  return data;
}
