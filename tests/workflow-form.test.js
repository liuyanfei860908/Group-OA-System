import assert from 'node:assert/strict';
import test from 'node:test';
import { workflowInitiatorField } from '../public/workflow-fields.js';
import { normalizeWorkflowForm, workflowFormData } from '../src/workflow-form.js';

function expenseForm(value) {
  return { name: '报销单', fields: [
    { key: 'expenseType', type: 'select', label: '费用类型', options: ['出差报销', '会议费'] },
    { key: 'destination', type: 'text', label: '出差地点', required: true,
      showWhen: { field: 'expenseType', operator: 'eq', value } },
  ] };
}

test('草稿可保留未填或已失效的显示比较值，发布前须修正', () => {
  for (const value of ['', '差旅报销']) {
    const form = expenseForm(value);
    const draft = normalizeWorkflowForm(form, { draft: true });
    assert.deepEqual(draft.fields[0].options, ['出差报销', '会议费']);
    assert.deepEqual(draft.fields[1].showWhen, form.fields[1].showWhen);
    assert.throws(() => normalizeWorkflowForm(form), /「出差地点」的显示条件无效/);
  }
});

test('修正条件后，新增类型可提交并按新条件显示字段', () => {
  const schema = normalizeWorkflowForm(expenseForm('出差报销'));
  assert.deepEqual(workflowFormData(schema, { expenseType: '会议费', destination: '旧值' }), { expenseType: '会议费' });
  assert.throws(() => workflowFormData(schema, { expenseType: '出差报销' }), /请填写出差地点/);
  assert.deepEqual(workflowFormData(schema, { expenseType: '出差报销', destination: '天津' }),
    { expenseType: '出差报销', destination: '天津' });
});

function detailForm() {
  return { name: '报销单', fields: [
    { key: 'total', type: 'number', label: '总计', calculation: { type: 'sum', fields: ['receipt', 'noReceipt'] } },
    { key: 'receipt', type: 'number', label: '有票金额', calculation: { type: 'detailSum', field: 'details', category: '有票' } },
    { key: 'noReceipt', type: 'number', label: '无票金额', calculation: { type: 'detailSum', field: 'details', category: '无票' } },
    { key: 'details', type: 'detail', label: '费用明细', options: ['有票', '无票'], required: true },
    { key: 'reason', type: 'text', label: '补充事由', required: true, showWhen: { field: 'total', operator: 'gte', value: 100 } },
  ] };
}

test('按明细分类汇总，服务端重新计算并按总计判断字段显示', () => {
  const schema = normalizeWorkflowForm(detailForm());
  const details = [
    { category: '有票', amount: 0.1, description: '' },
    { category: '有票', amount: 0.2, description: '市内交通' },
    { category: '无票', amount: 99.7, description: '' },
  ];
  assert.throws(() => workflowFormData(schema, { details, total: 0 }), /请填写补充事由/);
  assert.deepEqual(workflowFormData(schema, { details, total: 0, receipt: 0, reason: '合计达到阈值' }),
    { total: 100, receipt: 0.3, noReceipt: 99.7, details, reason: '合计达到阈值' });
  assert.equal(workflowFormData(schema, { details: details.slice(0, 2) }).noReceipt, 0);
  assert.throws(() => workflowFormData(schema, { details: [{ category: '不存在', amount: 30 }] }), /第 1 行/);
  assert.throws(() => workflowFormData(schema, { details: [{ category: '有票', amount: 0.001 }] }), /第 1 行/);
});

test('草稿可保存未配置完的计算，发布时拒绝失效分类和循环引用', () => {
  const form = detailForm();
  form.fields[1].calculation.category = '旧分类';
  assert.doesNotThrow(() => normalizeWorkflowForm(form, { draft: true }));
  assert.throws(() => normalizeWorkflowForm(form), /选择有效的费用明细和分类/);
  form.fields[1].calculation.category = '有票';
  form.fields[3].showWhen = { field: 'total', operator: 'gte', value: 100 };
  assert.throws(() => normalizeWorkflowForm(form), /不能循环引用/);
});

test('已经提交的旧表单保留原有发起人显示条件', () => {
  const initiator = workflowInitiatorField.key;
  const form = { name: '申请单', fields: [
    { key: 'special', type: 'text', label: '专用说明', required: true, showWhen: { field: initiator, operator: 'eq', value: '7' } },
    { key: 'ordinary', type: 'text', label: '通用说明', showWhen: { field: initiator, operator: 'ne', value: '7' } },
  ] };
  assert.throws(() => workflowFormData(form, { [initiator]: '8' }, undefined, { initiatorId: 7 }), /请填写专用说明/);
  const submitted = { special: '专用', ordinary: '通用', [initiator]: '7' };
  assert.deepEqual(workflowFormData(form, submitted, undefined, { initiatorId: 8 }), { ordinary: '通用' });
  assert.deepEqual(workflowFormData(form, submitted, undefined, { initiatorId: 7 }), { special: '专用' });
});

test('绑定本流程发起人，文本保存姓名，人员字段保存账号 ID', () => {
  const valueSource = workflowInitiatorField.key;
  const form = normalizeWorkflowForm({ name: '报销单', fields: [
    { key: 'reporter', type: 'text', label: '报销人', required: true, showWhen: { field: valueSource, operator: 'eq', value: '8' } },
    { key: 'person', type: 'person', label: '报销账号', required: true, valueSource },
    { key: 'note', type: 'text', label: '补充说明', showWhen: { field: 'person', operator: 'eq', value: '7' } },
  ] });
  assert.equal(form.fields[0].valueSource, valueSource);
  assert.equal(form.fields[0].showWhen, undefined);
  const source = { reporter: '提交的姓名', person: '99', [valueSource]: '99', note: '本流程说明' };
  assert.deepEqual(workflowFormData(form, source, undefined, { initiatorId: 7, initiatorName: '原发起人' }),
    { reporter: '原发起人', person: '7', note: '本流程说明' });
});

test('付款类型引用字典编号，台账回填只接受必填的付款类型组件', () => {
  const source = { name:'付款申请', fields:[{ key:'payType', label:'付款类型', type:'paymentType', required:true }],
    paymentLedger:{ paymentType:'payType' } };
  const form = normalizeWorkflowForm(source);
  assert.equal(form.paymentLedger.paymentType,'payType');
  assert.equal(workflowFormData(form,{ payType:{ id:12, name:'伪造' } }).payType,'12');
  assert.throws(() => workflowFormData(form,{}), /付款类型/);
  source.fields[0].required=false;
  assert.equal(normalizeWorkflowForm(source).paymentLedger.paymentType,'');
});

test('付款回填绑定必填项目，拒绝空项目与错误字段类型', () => {
  const source = {name:'付款申请', fields:[{key:'project', type:'ledgerProject', label:'所属项目', required:true}],
    paymentLedger:{project:'project'}};
  const form = normalizeWorkflowForm(source);
  assert.equal(form.paymentLedger.project,'project');
  assert.throws(() => workflowFormData(form,{}), /所属项目/);
  source.fields[0].type='paymentContract';
  assert.equal(normalizeWorkflowForm(source).paymentLedger.project,'');
});
