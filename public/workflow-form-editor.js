import { btn, escape, field, options, select } from './ui.js';
import { api, session } from './client.js';
import { calculateWorkflowNumber, calculationSources, workflowDetailLimit } from './workflow-calculation.js';
import { acceptsWorkflowInitiator, workflowInitiatorField } from './workflow-fields.js?v=workflow-initiator-link';

const components = [
  ['基础组件', [
    ['text', '单行文本', 'Aa'], ['textarea', '多行文本', '≡'], ['number', '数字', '123'],
    ['radio', '单选框', '◉'], ['checkbox', '多选框', '☑'], ['select', '下拉选择', '⌄'],
    ['date', '日期', '▦'], ['dateRange', '日期区间', '↔'], ['time', '时间', '◷'],
  ]],
  ['业务组件', [
    ['amount', '金额', '¥'], ['file', '附件上传', '↥'], ['image', '图片上传', '▧'],
    ['person', '人员选择', '人'], ['organization', '部门选择', '组'],
    ['ledgerProject', '项目选择', '项'], ['paymentContract', '合同选择', '合'],
    ['paymentType', '付款类型', '类'], ['detail', '费用明细', '明'],
    ['address', '地址', '址'], ['phone', '联系电话', '☎'],
  ]],
  ['布局组件', [['title', '分组标题', 'H'], ['note', '说明文字', '¶']]],
];
const componentByType = new Map(components.flatMap(([, items]) => items.map(item => [item[0], item])));
// 已保存的表单仍可显示旧版合同字段。
componentByType.set('ledgerContract', ['ledgerContract', '合同选择', '合']);
const choices = new Set(['select', 'radio', 'checkbox']);
const layouts = new Set(['title', 'note']);
const ranged = new Set(['number', 'date', 'dateRange', 'time']);
const attachments = new Set(['file', 'image']);
const ledgerKinds = { ledgerProject: 'projects', ledgerContract: 'contracts', paymentContract: 'downstream-contracts' };
const fullWidth = new Set(['textarea', 'address', 'dateRange', 'title', 'note', 'file', 'image', 'paymentContract', 'detail']);
const textLimit = { text: 200, textarea: 4000, phone: 40, address: 400 };
const operators = {
  eq: '等于', ne: '不等于', gt: '大于', gte: '大于或等于', lt: '小于', lte: '小于或等于',
  contains: '包含', empty: '为空', notEmpty: '不为空',
};
const valueless = new Set(['empty', 'notEmpty']);
const optionItems = labels => (labels ?? []).map(label => ({ id: label, label }));
const byLabel = list => list.map(item => ({ id: item.id, label: item.label ?? item.name }));
const isBlank = value => value == null || value === '' || (Array.isArray(value) && !value.some(item => !isBlank(item)));
const typeName = item => componentByType.get(item.type)?.[1] ?? item.type;
const isFull = item => item.width ? item.width === 'full' : fullWidth.has(item.type);
const attribute = (name, value) => value == null || value === '' ? '' : ` ${name}="${escape(value)}"`;
const inputType = type => ({ number: 'number', date: 'date', dateRange: 'date', time: 'time', phone: 'tel' })[type] ?? 'text';

function directoryChoices(type, organizations, accounts) {
  const items = byLabel(type === 'person' ? accounts : organizations);
  return type === 'organization' && !items.some(item => item.id === 'group')
    ? [{ id: 'group', label: '集团' }, ...items] : items;
}

function fieldOptions(item, organizations, accounts) {
  return choices.has(item.type) ? optionItems(item.options) : directoryChoices(item.type, organizations, accounts);
}

function operatorsFor(item) {
  if (item.type === 'checkbox') return ['contains', 'empty', 'notEmpty'];
  if (attachments.has(item.type) || ['dateRange', 'detail', 'paymentType'].includes(item.type) || Object.hasOwn(ledgerKinds, item.type)) return ['empty', 'notEmpty'];
  if (ranged.has(item.type)) return ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'empty', 'notEmpty'];
  if (Object.hasOwn(textLimit, item.type)) return ['eq', 'ne', 'contains', 'empty', 'notEmpty'];
  return ['eq', 'ne', 'empty', 'notEmpty'];
}

function matches(rule, value, source) {
  if (rule.operator === 'empty') return isBlank(value);
  if (rule.operator === 'notEmpty') return !isBlank(value);
  if (isBlank(value) || isBlank(rule.value)) return false;
  const expected = source.type === 'number' ? Number(rule.value) : String(rule.value ?? '');
  switch (rule.operator) {
    case 'eq': return value === expected;
    case 'ne': return value !== expected;
    case 'gt': return value > expected;
    case 'gte': return value >= expected;
    case 'lt': return value < expected;
    case 'lte': return value <= expected;
    case 'contains': return value.includes(expected);
    default: return false;
  }
}

function formState(fields, values, initiator) {
  const byKey = new Map(fields.map(item => [item.key, item]));
  const visible = new Set();
  const resolved = new Map();
  function read(item) {
    if (resolved.has(item.key)) return resolved.get(item.key);
    resolved.set(item.key, undefined);
    const rule = item.showWhen;
    if (rule) {
      const initiatorRule = rule.field === workflowInitiatorField.key;
      const source = initiatorRule ? workflowInitiatorField : byKey.get(rule.field);
      if (!source || !matches(rule, initiatorRule ? String(initiator?.id ?? '') : read(source), source)) return;
    }
    visible.add(item.key);
    // A review can show the saved total while hiding some of its source fields.
    let value = item.calculation && calculationSources(item.calculation).every(key => byKey.has(key))
      ? calculateWorkflowNumber(item.calculation, key => byKey.has(key) ? read(byKey.get(key)) : undefined) : values.get(item.key);
    if (item.valueSource === workflowInitiatorField.key && initiator) {
      value = item.type === 'person' ? String(initiator.id) : initiator.name;
    }
    resolved.set(item.key, value);
    return value;
  }
  fields.forEach(read);
  return { visible, resolved };
}

function renderValue(item, value, organizations, accounts) {
  if (isBlank(value)) return '—';
  if (item.type === 'paymentType' || Object.hasOwn(ledgerKinds, item.type)) return escape(value.name ?? value);
  if (item.type === 'person' || item.type === 'organization') {
    return escape(directoryChoices(item.type, organizations, accounts).find(option => String(option.id) === String(value))?.label ?? value);
  }
  if (Array.isArray(value)) return escape(value.join(item.type === 'dateRange' ? ' 至 ' : '、'));
  return escape(value);
}

function paymentContractDetails(value) {
  return '<dl class="workflow-payment-contract-details">' +
    `<div><dt>付款对象</dt><dd data-workflow-party-b>${escape(value?.partyB || '—')}</dd></div>` +
    `<div><dt>合同编号</dt><dd data-workflow-contract-number>${escape(value?.number || '—')}</dd></div></dl>`;
}

function detailRow(item, row = {}) {
  return '<div class="workflow-detail-row" data-workflow-detail-row>' +
    '<label>分类<select data-detail-category aria-label="分类" required>' + options(optionItems(item.options), row.category, '请选择分类') + '</select></label>' +
    '<label>金额（元）<input type="number" min="0" step="0.01" data-detail-amount required' + attribute('value', row.amount) + '></label>' +
    '<label>说明<input type="text" maxlength="200" data-detail-description' + attribute('value', row.description) + '></label>' +
    btn('移除', 'data-workflow-detail-remove aria-label="移除此条明细"', 'text small') + '</div>';
}

function detailSummary(value) {
  if (!value?.length) return '<span>—</span>';
  return '<ul class="workflow-detail-summary">' + value.map(row =>
    `<li><strong>${escape(row.category)}</strong><span>${escape(row.amount)} 元</span>${row.description ? `<span>${escape(row.description)}</span>` : ''}</li>`).join('') + '</ul>';
}

function renderControl(item, value, { organizations, accounts, upload, preview, invoiceUpload }, inputId) {
  const name = attribute('name', item.key);
  const id = attribute('id', inputId);
  if (item.calculation) return `<input type="number"${id} readonly data-workflow-sum value="${escape(value)}">`;
  if (item.type === 'detail') {
    const rows = value?.length ? value : item.required ? [{}] : [];
    return `<div${id} role="group" aria-labelledby="${inputId}-label" class="workflow-detail"><div data-workflow-detail-rows>${rows.map(row => detailRow(item, row)).join('')}</div>` +
      btn('添加明细', 'data-workflow-detail-add' + (rows.length >= workflowDetailLimit ? ' disabled' : ''), 'small', 'add') + '</div>';
  }
  const isRequired = item.required ? ' required' : '';
  const placeholder = attribute('placeholder', item.placeholder);
  const bounds = attribute('min', item.min) + attribute('max', item.max);
  const numericStep = item.type === 'number' ? attribute('step', item.step ?? 'any') : '';
  const maxlength = attribute('maxlength', textLimit[item.type]);
  if (item.type === 'radio' || item.type === 'checkbox') {
    const selected = [value].flat();
    return `<div class="workflow-field-options" role="${item.type === 'radio' ? 'radiogroup' : 'group'}" aria-labelledby="${inputId}-label">` +
      (item.options ?? []).map((option, index) => `<label><input type="${item.type}"${name} value="${escape(option)}"${selected.includes(option) ? ' checked' : ''}${item.type === 'radio' && index === 0 ? isRequired : ''}>${escape(option)}</label>`).join('') + '</div>';
  }
  if (item.type === 'select' || item.type === 'person' || item.type === 'organization') {
    const items = fieldOptions(item, organizations, accounts);
    if (!isBlank(value) && !items.some(option => String(option.id) === String(value))) items.push({ id: value, label: value });
    return `<select${id}${name}${isRequired}>${options(items, value, item.placeholder || '请选择')}</select>`;
  }
  if (item.type === 'paymentType') {
    const types = session.options?.receiptTypes ?? [];
    return `<select${id}${name}${isRequired}>` +
      options(types, value?.id ?? value, types.length ? '请选择付款类型' : '请联系管理员维护收付款类型字典') + '</select>';
  }
  if (Object.hasOwn(ledgerKinds, item.type)) {
    const payment = item.type === 'paymentContract';
    const title = item.type === 'ledgerProject' ? '项目' : payment ? '对下合同' : '合同';
    const selected = isBlank(value) ? [] : [{ id: value.id, label: ledgerOptionLabel(value) }];
    return `<input type="search" data-workflow-ledger-search maxlength="200" placeholder="按${title}名称或编号搜索" aria-label="搜索${title}台账">` +
      `<select${id}${name}${isRequired} data-workflow-ledger-select aria-describedby="${inputId}-results"` +
      (payment && value ? attribute('data-workflow-payment-contract', JSON.stringify(value)) : '') + '>' +
      options(selected, value?.id, item.placeholder || '请选择' + title) +
      `</select><small id="${inputId}-results" class="workflow-field-hint" data-workflow-ledger-results aria-live="polite" hidden></small>` +
      (payment ? paymentContractDetails(value) : '');
  }
  if (item.type === 'textarea' || item.type === 'address') {
    return `<textarea${id}${name}${placeholder}${maxlength}${isRequired}>${escape(value)}</textarea>`;
  }
  if (item.type === 'dateRange') {
    const dates = Array.isArray(value) ? value : [];
    return '<div class="workflow-field-date-range">' +
      `<input type="date"${id}${attribute('name', item.key + '-start')} aria-label="${escape(item.label)}开始日期"${bounds}${isRequired} value="${escape(dates[0])}">` +
      '<span aria-hidden="true">至</span>' +
      `<input type="date"${attribute('name', item.key + '-end')} aria-label="${escape(item.label)}结束日期"${bounds}${isRequired} value="${escape(dates[1])}"></div>`;
  }
  if (attachments.has(item.type)) {
    const current = isBlank(value) ? '' : `<small>已上传 ${value.length} 项</small>`;
    if (!upload) return current || `<span class="workflow-field-hint">${preview ? '正式填报时可上传' : '—'}</span>`;
    const accept = invoiceUpload ? (item.type === 'image' ? '.jpg,.jpeg,.png' : '.pdf,.jpg,.jpeg,.png,.xml') :
      item.type === 'image' ? 'image/*' : '';
    return `<input type="file"${id}${name} data-workflow-upload multiple${attribute('accept', accept)}${isBlank(value) ? isRequired : ''}>${current}<small>单个文件不超过 10 MB，未关联申请的上传文件保留 7 天。</small>`;
  }
  const phone = item.type === 'phone' ? attribute('pattern', String.raw`\s*(?=(?:\D*\d){7,20}\D*$)\+?\d[\d \(\)\-]*\s*`) + ' title="请输入包含 7 至 20 位数字的联系电话"' : '';
  return `<input type="${inputType(item.type)}"${id}${name}${placeholder}${bounds}${numericStep}${maxlength}${phone}${isRequired} value="${escape(value)}">`;
}

let formInstance = 0;
export function workflowFormFields(form, { values = {}, organizations = [], accounts = [], preview = false, upload = false,
  permissions = {}, readonly = false, initiator } = {}) {
  const instance = ++formInstance;
  const fields = (form?.fields ?? []).filter(item => permissions[item.key] !== 'hidden');
  const initial = new Map(Object.entries(values).filter(([key]) => fields.some(item => item.key === key)));
  const { visible, resolved } = formState(fields, initial, initiator);
  return '<div class="workflow-form-fields" data-workflow-form-fields>' + fields.map((item, index) => {
    const value = item.calculation || item.valueSource ? resolved.get(item.key) : initial.get(item.key);
    const readOnly = item.valueSource || readonly || permissions[item.key] === 'read';
    const data = readOnly || attachments.has(item.type) ? attribute('data-workflow-value', JSON.stringify(value ?? (attachments.has(item.type) ? [] : ''))) : '';
    const label = escape(item.label);
    const id = `workflow-field-${instance}-${index}`;
    const full = isFull(item) ? ' workflow-field-full' : '';
    const attrs = ` data-workflow-field="${escape(item.key)}"${data}${readOnly ? ' data-workflow-readonly' : ''}${visible.has(item.key) ? '' : ' hidden'}`;
    if (item.type === 'title' || item.type === 'note') {
      return `<div class="workflow-field-layout${full}"${attrs}>${item.type === 'title' ? `<h3>${label}</h3>` : `<p>${label}</p>`}</div>`;
    }
    if (readOnly) {
      const display = item.type === 'detail' ? detailSummary(value) :
        `<output>${item.valueSource && initiator?.name ? escape(initiator.name) : renderValue(item, value, organizations, accounts)}</output>`;
      return `<div class="field workflow-field-read${full}"${attrs}><span>${label}</span>${display}` +
        (item.type === 'paymentContract' ? paymentContractDetails(value) : '') + '</div>';
    }
    const marker = item.required ? ' <span class="workflow-field-required" aria-hidden="true">*</span>' : '';
    const group = ['checkbox', 'radio', 'detail'].includes(item.type);
    return `<div class="field workflow-field-entry${full}"${attrs}><span id="${id}-label">${group ? label + marker : `<label for="${id}">${label}${marker}</label>`}</span>` +
      renderControl(item, value, { organizations, accounts, upload, preview, invoiceUpload: form.paymentLedger?.invoices === item.key }, id) + '</div>';
  }).join('') + '</div>';
}

function fieldElements(root) {
  const group = root.matches('[data-workflow-form-fields]') ? root : root.querySelector('[data-workflow-form-fields]');
  return new Map(Array.from(group?.children ?? [], row => [row.dataset.workflowField, row]));
}

function controlValue(row, item) {
  if (row.hasAttribute('data-workflow-value')) return JSON.parse(row.dataset.workflowValue);
  if (Object.hasOwn(ledgerKinds, item.type)) return row.querySelector('[data-workflow-ledger-select]').value;
  if (item.type === 'detail') return Array.from(row.querySelectorAll('[data-workflow-detail-row]'), line => {
    const amount = line.querySelector('[data-detail-amount]');
    return { category: line.querySelector('[data-detail-category]').value,
      amount: amount.value === '' ? '' : amount.valueAsNumber, description: line.querySelector('[data-detail-description]').value.trim() };
  });
  const controls = [...row.querySelectorAll('input, select, textarea')];
  if (item.type === 'checkbox') return controls.filter(control => control.checked).map(control => control.value);
  if (item.type === 'radio') return controls.find(control => control.checked)?.value ?? '';
  if (item.type === 'dateRange') {
    const dates = controls.map(control => control.value);
    return dates.some(Boolean) ? dates : [];
  }
  const value = controls[0]?.value ?? '';
  return item.type === 'number' && value !== '' ? Number(value) : value.trim();
}

function valuesForVisibility(fields, rows, values) {
  return new Map(fields.map(item => {
    const row = rows.get(item.key);
    const value = values.get(item.key);
    const files = attachments.has(item.type) ? row.querySelector('input[type="file"]')?.files : null;
    return [item.key, files?.length ? [...value, ...files] : value];
  }));
}

export function readWorkflowForm(formElement, schema, initiator) {
  const rows = fieldElements(formElement);
  const fields = (schema?.fields ?? []).filter(item => rows.has(item.key) && !layouts.has(item.type));
  const values = new Map(fields.map(item => [item.key, controlValue(rows.get(item.key), item)]));
  const { visible } = formState(fields, valuesForVisibility(fields, rows, values), initiator);
  return Object.fromEntries(fields.filter(item => visible.has(item.key) && !item.calculation && !item.valueSource &&
    !rows.get(item.key).hasAttribute('data-workflow-readonly')).map(item => [item.key, values.get(item.key)]));
}

const ledgerOptionLabel = ({ name, number }) => number ? name + ' · ' + number : name;

function bindLedgerPicker(row, kind, linked) {
  let projectId;
  const search = row.querySelector('[data-workflow-ledger-search]');
  const control = row.querySelector('[data-workflow-ledger-select]');
  const status = row.querySelector('[data-workflow-ledger-results]');
  const placeholder = control.options[0].text;
  let timer;
  let requested = 0;
  const party = row.querySelector('[data-workflow-party-b]');
  const number = row.querySelector('[data-workflow-contract-number]');
  const initial = JSON.parse(control.dataset.workflowPaymentContract ?? 'null');
  let contracts = new Map(initial ? [[initial.id, initial]] : []);
  function showContractDetails() {
    const contract = contracts.get(control.value);
    party.textContent = contract ? contract.partyB || '未填写乙方' : '—';
    number.textContent = contract?.number || '—';
    control.setCustomValidity(contract && !contract.partyB?.trim() ? '请先在对下合同台账补全所选合同的乙方。' : '');
  }
  if (party) control.addEventListener('change', showContractDetails);
  function report(message) {
    status.textContent = message;
    status.hidden = !message;
  }
  async function load(query, request) {
    report('正在加载台账记录…');
    try {
      const params = new URLSearchParams({ q: query });
      if (linked) params.set('projectId', projectId);
      const { items, hasMore } = await api('/workflows/ledger-options/' + kind + '?' + params);
      if (request !== requested) return;
      const current = control.selectedOptions[0];
      const choices = items.map(item => ({ id: item.id, label: ledgerOptionLabel(item) }));
      if (party) {
        const selectedContract = contracts.get(current?.value);
        contracts = new Map(items.map(item => [String(item.id), item]));
        if (selectedContract) contracts.set(current.value, selectedContract);
      }
      if (current?.value) {
        const index = choices.findIndex(item => String(item.id) === current.value);
        const selected = { id: current.value, label: current.text };
        if (index < 0) choices.unshift(selected);
        else choices[index] = selected;
      }
      control.innerHTML = options(choices, current?.value, placeholder);
      report(hasMore ? '显示前 30 条，可输入名称或编号缩小范围。' : items.length ? '' : '没有匹配的台账记录。');
    } catch (error) {
      if (request === requested) report(error.status === 403 ? '当前账号无权查看台账。' : '读取台账失败，请重新搜索。');
    }
  }
  function searchForRecords(delay) {
    clearTimeout(timer);
    const request = ++requested;
    const query = search.value.trim();
    timer = setTimeout(() => load(query, request), delay);
  }
  search.addEventListener('input', () => searchForRecords(250));
  search.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.isComposing) return;
    event.preventDefault();
    searchForRecords(0);
  });
  return selectedProject => {
    if (linked) {
      const next = String(selectedProject?.id ?? selectedProject ?? '');
      search.disabled = control.disabled = !next;
      if (next !== projectId) {
        clearTimeout(timer);
        ++requested;
        if (projectId !== undefined || !next) {
          search.value = '';
          control.innerHTML = options([], '', next ? placeholder : '请先选择项目');
          contracts.clear();
          showContractDetails();
          report('');
        }
        projectId = next;
        if (next) searchForRecords(0);
      }
    } else if (!requested) searchForRecords(0);
  };
}

export function bindWorkflowFormFields(root, schema, getInitiator = () => undefined) {
  const rows = fieldElements(root);
  const fields = (schema?.fields ?? []).filter(item => rows.has(item.key));
  const posting = schema?.paymentLedger;
  const linked = posting?.project && fields.some(item => item.key === posting.project);
  const loadLedger = new Map(fields.filter(item => Object.hasOwn(ledgerKinds, item.type) &&
    rows.get(item.key).querySelector('[data-workflow-ledger-select]'))
    .map(item => [item.key, bindLedgerPicker(rows.get(item.key), ledgerKinds[item.type], linked && item.key === posting.contract)]));
  function update() {
    const values = new Map(fields.map(item => [item.key, controlValue(rows.get(item.key), item)]));
    const initiator = getInitiator();
    const { visible, resolved } = formState(fields, valuesForVisibility(fields, rows, values), initiator);
    for (const item of fields) {
      const row = rows.get(item.key);
      row.hidden = !visible.has(item.key);
      const controls = [...row.querySelectorAll('input, select, textarea')];
      controls.forEach(control => { control.disabled = row.hidden; });
      if (item.calculation) {
        const control = row.querySelector('[data-workflow-sum], output');
        if (control) control.value = resolved.get(item.key) ?? (control.tagName === 'OUTPUT' ? '—' : '');
      }
      if (item.valueSource && initiator?.name) row.querySelector('output').value = initiator.name;
      if (!row.hidden) loadLedger.get(item.key)?.(values.get(posting?.project));
      if (item.type === 'checkbox' && item.required) {
        controls[0]?.setCustomValidity(isBlank(values.get(item.key)) ? '请至少选择一项。' : '');
      }
      if (item.type === 'dateRange' && controls.length === 2) {
        const [start, end] = controls;
        start.required = Boolean(item.required || end.value);
        end.required = Boolean(item.required || start.value);
        end.setCustomValidity(start.value && end.value && start.value > end.value ? '结束日期不能早于开始日期。' : '');
      }
    }
  }
  root.addEventListener('input', update);
  root.addEventListener('change', update);
  root.addEventListener('click', event => {
    const button = event.target.closest('[data-workflow-detail-add], [data-workflow-detail-remove]');
    if (!button) return;
    const row = button.closest('[data-workflow-field]');
    const item = fields.find(field => field.key === row.dataset.workflowField);
    const lines = row.querySelector('[data-workflow-detail-rows]');
    const add = row.querySelector('[data-workflow-detail-add]');
    if (button === add && lines.children.length < workflowDetailLimit) {
      lines.insertAdjacentHTML('beforeend', detailRow(item));
      lines.lastElementChild.querySelector('select').focus();
    } else if (button !== add) {
      button.closest('[data-workflow-detail-row]').remove();
    }
    add.disabled = lines.children.length >= workflowDetailLimit;
    if (item.required && lines.children.length === 0) {
      lines.innerHTML = detailRow(item);
    }
    if (button !== add) add.focus();
    update();
  });
  update();
}

function formCanvas(form, selected) {
  const cards = form.fields.map((item, index) => {
    const pressed = item.key === selected;
    const ctl = `${attribute('data-wfd-select', item.key)} aria-pressed="${pressed}"`;
    const cardLabel = escape(item.label || typeName(item));
    const glyph = escape(componentByType.get(item.type)?.[2] ?? '');
    const required = item.required ? ' <span class="workflow-field-required" aria-label="必填">*</span>' : '';
    const label = layouts.has(item.type) ? `<strong>${cardLabel}</strong>` :
      `<span class="workflow-form-card-symbol" aria-hidden="true">${glyph}</span><span class="workflow-form-card-label"><strong>${cardLabel}${required}</strong><small>${escape(typeName(item))}${item.calculation ? (item.calculation.type === 'sum' ? ' · 自动求和' : ' · 明细汇总') : ''}${item.valueSource ? ' · 自动带入发起人' : ''}${item.showWhen ? ' · 条件显示' : ''}</small></span>`;
    return `<article class="workflow-form-card${isFull(item) ? ' workflow-field-full' : ''}" data-wfd-card="${escape(item.key)}" draggable="true">` +
      `<button type="button" class="workflow-form-card-select"${ctl}>${label}</button>` +
      '<div class="workflow-form-card-actions">' +
      `<button type="button" data-wfd-move="-1" aria-label="上移${cardLabel}" title="上移"${index === 0 ? ' disabled' : ''}>↑</button>` +
      `<button type="button" data-wfd-move="1" aria-label="下移${cardLabel}" title="下移"${index === form.fields.length - 1 ? ' disabled' : ''}>↓</button>` +
      '</div></article>';
  }).join('');
  return '<div class="workflow-form-sheet"><div class="workflow-form-sheet-heading">' +
    `<strong>${escape(form.name || '未命名表单')}</strong>${btn('表单设置', 'data-wfd-settings' + (selected == null ? ' aria-pressed="true"' : ''), 'text small', 'settings')}</div>` +
    '<div class="workflow-form-cards">' + cards + '</div>' +
    `<p class="workflow-form-drop-zone" data-wfd-append>${cards ? '拖入组件以添加到末尾' : '点击左侧组件添加，也可以拖到这里'}</p></div>`;
}

function editorInput(property, value, attributes = '') {
  return `<input data-wfd-property="${property}"${attribute('value', value)} ${attributes}>`;
}

function editorSelect(property, items, value, placeholder) {
  return select('', items, value, placeholder, `data-wfd-property="${property}"`);
}

function conditionSources(fields, selected) {
  const byKey = new Map(fields.map(item => [item.key, item]));
  const sources = fields.filter(item => {
    if (layouts.has(item.type)) return false;
    for (let source = item, visited = new Set(); source && !visited.has(source.key); source = byKey.get(source.showWhen?.field)) {
      if (source.key === selected) return false;
      visited.add(source.key);
    }
    return true;
  });
  if (acceptsWorkflowInitiator(byKey.get(selected)?.type)) sources.unshift(workflowInitiatorField);
  return sources;
}

function visibilitySettings(form, item, { organizations, accounts }) {
  const sources = conditionSources(form.fields, item.key);
  const rule = item.showWhen;
  const selected = item.valueSource ?? rule?.field;
  const source = sources.find(candidate => candidate.key === selected);
  if (!sources.length && !rule) return '';
  const fields = sources.map(candidate => ({ id: candidate.key, label: candidate.label }));
  if (rule && !source) fields.push({ id: rule.field, label: '原联动字段（不可用）' });
  let result = '<div class="workflow-form-visibility"><h4>显示条件</h4>' +
    field('联动字段', editorSelect('source', fields, selected, '始终显示'));
  if (item.valueSource === workflowInitiatorField.key) {
    return result + '<p class="workflow-field-hint">自动带入本流程发起人。</p></div>';
  }
  if (rule && !source) result += '<p class="workflow-field-hint">请重新选择联动字段，或改为始终显示。</p>';
  if (source) {
    const allowed = operatorsFor(source);
    result += field('比较方式', editorSelect('operator', allowed.map(op => ({ id: op, label: operators[op] })), rule.operator));
    if (!valueless.has(rule.operator)) {
      const directory = ['person', 'organization'].includes(source.type);
      const values = choices.has(source.type) || directory ? fieldOptions(source, organizations, accounts) : null;
      const compare = values
        ? editorSelect('expected', values, rule.value, '请选择')
        : editorInput('expected', rule.value, `type="${inputType(source.type)}"${source.type === 'number' ? ' step="any"' : ''}`);
      result += field('比较值', compare);
      if (values && !isBlank(rule.value) && !values.some(option => String(option.id) === String(rule.value))) {
        result += '<p class="workflow-field-hint">原比较值「' + escape(rule.value) + '」已不可用，请重新选择。</p>';
      }
    }
  }
  return result + '</div>';
}

const postingFields = [
  ['project', '所属项目', ['ledgerProject']],
  ['contract', '付款合同', ['paymentContract']],
  ['paymentType', '付款类型', ['paymentType']],
  ['amount', '付款金额', ['number']],
  ['invoices', '发票附件', ['file', 'image']],
];

function paymentLedgerSettings(form) {
  const posting = form.paymentLedger;
  let markup = `<label class="workflow-form-toggle"><input type="checkbox" data-wfd-property="paymentLedger"${posting ? ' checked' : ''}>办结后回填财务台账</label>`;
  if (posting) {
    markup += '<p class="workflow-field-hint">启用后申请人须从收付款类型字典选择付款类型。请选择必填且始终显示的字段，审批通过后生成待复核的付款和发票记录。</p>' +
      postingFields.map(([key,label,types]) => field(label,editorSelect('posting-' + key,
        form.fields.filter(item => item.required && !item.showWhen && types.includes(item.type))
          .map(({key,label}) => ({id:key,label})), posting[key], '请选择'))).join('');
  }
  return '<div class="workflow-form-visibility">' + markup + '</div>';
}

function calculationSettings(form, item) {
  const calculation = item.calculation;
  const modes = [
    { id: 'manual', label: '手动填写' }, { id: 'sum', label: '数字字段求和' }, { id: 'detailSum', label: '按明细分类汇总' },
  ];
  let markup = '<div class="workflow-form-visibility">' +
    field('计算方式', editorSelect('calculate', modes, calculation?.type ?? 'manual'));
  if (calculation?.type === 'sum') {
    const sources = form.fields.filter(source => source.type === 'number' && source.key !== item.key);
    markup += '<div class="stack" role="group" aria-label="参与求和的字段">' +
      '<small class="workflow-field-hint">选择至少两个数字字段。</small>' +
      sources.map(source => `<label class="workflow-form-toggle"><input type="checkbox" data-wfd-property="sum-source" value="${escape(source.key)}"${calculation.fields.includes(source.key) ? ' checked' : ''}>${escape(source.label)}</label>`).join('') +
      '</div>';
  } else if (calculation?.type === 'detailSum') {
    const details = form.fields.filter(source => source.type === 'detail');
    const detail = details.find(source => source.key === calculation.field);
    const categories = optionItems(detail?.options);
    if (calculation.category && !categories.some(option => option.id === calculation.category)) {
      categories.unshift({ id: calculation.category, label: calculation.category + '（已移除）' });
    }
    markup += field('费用明细', editorSelect('detail-source', details.map(source => ({ id: source.key, label: source.label })),
      calculation.field, '请选择明细')) +
      field('汇总分类', editorSelect('detail-category', categories, calculation.category, '全部分类'));
  }
  return markup + '</div>';
}

function formInspector(form, selected, directories) {
  const item = form.fields.find(candidate => candidate.key === selected);
  if (!item) return '<h3>表单设置</h3>' + field('表单名称', editorInput('name', form.name, 'maxlength="100"')) +
    field('事由字段名称', editorInput('reason', form.reason, 'maxlength="80"')) +
    (directories.canLinkLedger ? paymentLedgerSettings(form) : '');
  const layout = layouts.has(item.type);
  const label = item.type === 'note' ? `<textarea data-wfd-property="label" maxlength="400">${escape(item.label)}</textarea>` : editorInput('label', item.label, 'maxlength="80"');
  let markup = '<div class="workflow-form-property-heading"><h3>' + escape(typeName(item)) + '</h3>' + btn('删除字段', 'data-wfd-delete', 'text small') + '</div>' +
    field(layout ? '显示文字' : '字段名称', label) +
    field('显示宽度', editorSelect('width', [{ id: 'half', label: '半行' }, { id: 'full', label: '整行' }], isFull(item) ? 'full' : 'half'));
  if (!layout) {
    markup += `<label class="workflow-form-toggle"><input type="checkbox" data-wfd-property="required"${item.required ? ' checked' : ''}>必填</label>`;
    if (['text', 'textarea', 'number', 'address', 'phone', 'select', 'person', 'organization'].includes(item.type) || Object.hasOwn(ledgerKinds, item.type)) {
      markup += field('填写提示', editorInput('placeholder', item.placeholder, 'maxlength="150"'));
    }
    if (choices.has(item.type) || item.type === 'detail') {
      markup += field(item.type === 'detail' ? '费用分类（每行一项）' : '选项（每行一项）',
        `<textarea rows="4" data-wfd-property="options">${escape((item.options ?? []).join('\n'))}</textarea>`);
    }
    if (ranged.has(item.type)) {
      const kind = inputType(item.type);
      const inputAttrs = `type="${kind}"${kind === 'number' ? ' step="any"' : ''}`;
      const rangeLabels = kind === 'number' ? ['最小值', '最大值'] : ['最早', '最晚'];
      markup += '<div class="workflow-form-bounds">' + field(rangeLabels[0], editorInput('min', item.min, inputAttrs)) +
        field(rangeLabels[1], editorInput('max', item.max, inputAttrs)) + '</div>';
      if (kind === 'number') markup +=
        field('数值步长', editorInput('step', item.step, 'type="number" min="0" step="any"')) + calculationSettings(form, item);
    }
  }
  return markup + (layout ? '' : visibilitySettings(form, item, directories));
}

export function workflowFormDesigner(form, directories = {}) {
  const normalized = { ...form, fields: form?.fields ?? [] };
  return '<div class="workflow-form-designer" data-workflow-form-designer>' +
    '<aside class="workflow-form-palette" aria-label="表单组件"><h3>组件库</h3>' + components.map(([group, items]) =>
      '<section><h4>' + group + '</h4><div class="workflow-form-palette-items">' + items.map(([type, label, glyph]) =>
        `<button type="button" class="workflow-form-component" data-wfd-component="${type}" draggable="true"><span aria-hidden="true">${glyph}</span>${label}</button>`).join('') + '</div></section>').join('') +
    '</aside><section class="workflow-form-canvas" data-wfd-canvas aria-label="表单画布">' + formCanvas(normalized, null) +
    '</section><aside class="workflow-form-properties" data-wfd-properties aria-label="表单属性">' + formInspector(normalized, null, directories) + '</aside></div>';
}

function newField(component) {
  const type = component === 'amount' ? 'number' : component;
  const key = 'field_' + Array.from(crypto.getRandomValues(new Uint32Array(2)), value => value.toString(16).padStart(8, '0')).join('');
  return { key, label: component === 'amount' ? '金额（元）' : componentByType.get(component)[1], type,
    ...(component === 'amount' ? { min: 0, step: 0.01 } : {}),
    ...(type === 'paymentContract' ? { label: '合同名称', required: true } : {}),
    ...(type === 'paymentType' ? { required: true } : {}),
    ...(type === 'detail' ? { options: ['有票', '无票'] } : {}),
    ...(choices.has(type) ? { options: ['选项一', '选项二'] } : {}) };
}

export function bindWorkflowFormDesigner(root, form, onChange, directories = {}) {
  const editor = root.matches('[data-workflow-form-designer]') ? root : root.querySelector('[data-workflow-form-designer]');
  if (!editor) return;
  const canvas = editor.querySelector('[data-wfd-canvas]');
  const inspector = editor.querySelector('[data-wfd-properties]');
  let current = { ...form, fields: form?.fields ?? [] };
  let selected = null;
  let drag = null;
  let marked = null;

  function draw({ properties = true } = {}) {
    canvas.innerHTML = formCanvas(current, selected);
    if (properties) inspector.innerHTML = formInspector(current, selected, directories);
  }

  function change(next, { properties = true } = {}) {
    current = next;
    draw({ properties });
    onChange(current);
  }

  function add(component, index = current.fields.length) {
    const item = newField(component);
    selected = item.key;
    const fields = current.fields.slice();
    fields.splice(index, 0, item);
    change({ ...current, fields });
  }

  function move(key, index) {
    const from = current.fields.findIndex(item => item.key === key);
    if (from === -1 || from === index) return;
    const fields = current.fields.slice();
    fields.splice(from, 1);
    fields.splice(index, 0, current.fields[from]);
    selected = key;
    change({ ...current, fields });
  }

  editor.addEventListener('click', event => {
    const action = event.target.closest('button');
    if (!action) return;
    const { wfdComponent, wfdSelect, wfdMove } = action.dataset;
    if (wfdComponent) add(wfdComponent);
    else if (wfdSelect || action.hasAttribute('data-wfd-settings')) {
      selected = wfdSelect ?? null;
      draw();
      const replacement = [...canvas.querySelectorAll('[data-wfd-select], [data-wfd-settings]')].find(button => button.dataset.wfdSelect === wfdSelect);
      replacement?.focus();
    } else if (wfdMove) {
      const key = action.closest('[data-wfd-card]').dataset.wfdCard;
      move(key, current.fields.findIndex(item => item.key === key) + Number(wfdMove));
      const moved = [...canvas.querySelectorAll('[data-wfd-card]')].find(card => card.dataset.wfdCard === key);
      const nextAction = moved?.querySelector(`[data-wfd-move="${wfdMove}"]:not(:disabled)`) ?? moved?.querySelector('[data-wfd-select]');
      nextAction?.focus();
    } else if (action.hasAttribute('data-wfd-delete') && selected) {
      const key = selected;
      const fields = current.fields.filter(item => item.key !== key).map(item => {
        const calculation = item.calculation;
        const hasSource = calculation && calculationSources(calculation).includes(key);
        if (item.showWhen?.field !== key && !hasSource) return item;
        const next = { ...item };
        if (next.showWhen?.field === key) delete next.showWhen;
        if (hasSource) next.calculation = calculation.type === 'sum'
          ? { ...calculation, fields: calculation.fields.filter(source => source !== key) }
          : { type: 'detailSum', field: '', category: '' };
        return next;
      });
      selected = null;
      change({ ...current, fields });
      canvas.querySelector('[data-wfd-settings]')?.focus();
    }
  });

  function propertyChange(event) {
    const control = event.target.closest('[data-wfd-property]');
    if (!control) return;
    const selectOrCheck = control.tagName === 'SELECT' || control.type === 'checkbox';
    if (selectOrCheck !== (event.type === 'change')) return;
    const prop = control.dataset.wfdProperty;
    const raw = control.value;
    if (selected == null) {
      if (prop === 'paymentLedger') {
        const next = { ...current };
        if (control.checked) next.paymentLedger = {};
        else delete next.paymentLedger;
        change(next);
        inspector.querySelector('[data-wfd-property="paymentLedger"]')?.focus();
      } else if (prop.startsWith('posting-')) {
        change({ ...current, paymentLedger: { ...current.paymentLedger, [prop.slice(8)]: raw } }, { properties: false });
      } else {
        change({ ...current, [prop]: raw }, { properties: false });
      }
      return;
    }
    const fields = [...current.fields];
    const index = fields.findIndex(item => item.key === selected);
    const item = { ...fields[index] };
    fields[index] = item;
    let redraw = false;
    if (prop === 'source') {
      const source = conditionSources(fields, selected).find(candidate => candidate.key === raw);
      delete item.valueSource;
      delete item.showWhen;
      if (source === workflowInitiatorField) item.valueSource = source.key;
      else if (source) item.showWhen = { field: raw, operator: operatorsFor(source)[0], value: '' };
      redraw = true;
    } else if (prop === 'operator') {
      item.showWhen = { ...item.showWhen, operator: raw };
      if (valueless.has(raw)) delete item.showWhen.value;
      redraw = true;
    } else if (prop === 'expected') {
      item.showWhen = { ...item.showWhen, value: raw };
    } else if (prop === 'options') {
      item.options = [...new Set(raw.split('\n').map(line => line.trim()).filter(Boolean))];
    } else if (prop === 'calculate') {
      if (raw === 'sum') item.calculation = { type: 'sum', fields: [] };
      else if (raw === 'detailSum') item.calculation = { type: 'detailSum', field: '', category: '' };
      else delete item.calculation;
      redraw = true;
    } else if (prop === 'sum-source') {
      const keys = item.calculation.fields;
      item.calculation = { ...item.calculation, fields: control.checked ? [...keys, raw] : keys.filter(key => key !== raw) };
    } else if (prop === 'detail-source') {
      item.calculation = { ...item.calculation, field: raw, category: '' };
      redraw = true;
    } else if (prop === 'detail-category') {
      item.calculation = { ...item.calculation, category: raw };
    } else if (prop === 'required') {
      item.required = control.checked;
    } else if (['min', 'max', 'step', 'placeholder'].includes(prop) && raw === '') {
      delete item[prop];
    } else {
      item[prop] = control.type === 'number' ? Number(raw) : raw;
    }
    change({ ...current, fields }, { properties: redraw });
    if (redraw) inspector.querySelector(`[data-wfd-property="${prop}"]`)?.focus();
  }
  editor.addEventListener('input', propertyChange);
  editor.addEventListener('change', propertyChange);

  function clearMarker() {
    marked?.classList.remove('workflow-form-drop-before', 'workflow-form-drop-after');
    marked = null;
  }

  editor.addEventListener('dragstart', event => {
    const source = event.target.closest('[data-wfd-component], [data-wfd-card]');
    if (!source) return;
    drag = { key: source.dataset.wfdCard, component: source.dataset.wfdComponent };
    event.dataTransfer.effectAllowed = drag.key ? 'move' : 'copy';
    event.dataTransfer.setData('text/plain', drag.key ?? drag.component);
  });
  canvas.addEventListener('dragover', event => {
    if (!drag) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = drag.key ? 'move' : 'copy';
    clearMarker();
    const card = event.target.closest('[data-wfd-card]');
    marked = card ?? canvas.querySelector('[data-wfd-append]');
    const below = card && event.clientY > card.getBoundingClientRect().top + card.offsetHeight / 2;
    marked?.classList.add(below ? 'workflow-form-drop-after' : 'workflow-form-drop-before');
  });
  canvas.addEventListener('dragleave', event => {
    if (!canvas.contains(event.relatedTarget)) clearMarker();
  });
  canvas.addEventListener('drop', event => {
    if (!drag) return;
    event.preventDefault();
    const card = event.target.closest('[data-wfd-card]');
    let index = card ? current.fields.findIndex(item => item.key === card.dataset.wfdCard) + Number(marked?.classList.contains('workflow-form-drop-after') ?? false) : current.fields.length;
    clearMarker();
    if (drag.component) add(drag.component, index);
    else {
      const from = current.fields.findIndex(item => item.key === drag.key);
      if (from < index) index--;
      move(drag.key, index);
    }
    drag = null;
  });
  editor.addEventListener('dragend', () => {
    drag = null;
    clearMarker();
  });
}
