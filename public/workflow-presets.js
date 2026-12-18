import { workflowKinds } from './workflow-fields.js';

const start = next => ({ id: 'start', kind: 'start', name: '开始', x: 28, y: 48, next });
const end = x => ({ id: 'end', kind: 'end', name: '结束', x, y: 48, outcome: 'approved', recipients: [] });
const approval = (id, name, x, next, y = 48) => ({ id, kind: 'approval', name, x, y, next, reviewers: [], allowReturn: true });
const department = next => ({ ...approval('department', '部门负责人审批', 214, next), assignment: { mode:'department', values:[] } });
const manager = (x, next, y) => approval('manager', '总经理审批', x, next, y);
const condition = (name, x, next, rules) => ({ id: 'condition', kind: 'condition', name, x, y: 48, next, rules });
const copy = (name, x, next) => ({ id: 'copy', kind: 'cc', name, x, y: 48, next, recipients: [], timing: 'enter' });
const above = (field, value) => ({ field, operator: 'gt', value, target: 'manager' });
const legacyFields = kind => workflowKinds[kind].fields.map(field => ({ ...field, ...(field.options && { options: [...field.options] }) }));
const amount = (key, label) => ({ key, label, type: 'number', min: 0.01, step: 0.01, required: true });

export const workflowPresets = {
  payment: {
    name: '借款／付款申请流程', category: '财务',
    form: {
      name: '借款付款单', reason: '借款或付款用途',
      fields: legacyFields('payment').map(field => {
        if (field.key === 'payee') return { ...field, label: '收款对象' };
        if (field.key === 'amount') return { ...field, label: '申请金额（元）' };
        if (field.key === 'paymentDate') return { ...field, label: '计划还款或付款日期' };
        return field;
      }),
    },
    nodes: [
      start('department'), department('finance'), approval('finance', '财务审核', 400, 'condition'),
      condition('金额分级', 586, 'cashier', [above('amount', 1000)]), manager(726, 'cashier', 182),
      approval('cashier', '出纳打款', 870, 'end'), end(1056),
    ],
  },
  procurement: {
    name: '采购申请审批流程', category: '行政',
    form: {
      name: '采购申请表单', reason: '采购用途',
      fields: legacyFields('procurement').flatMap(field => {
        if (field.key === 'item') return [field, { key: 'specification', label: '规格', type: 'text' }];
        if (field.key === 'amount') return [amount('unitPrice', '预估单价（元）'), { ...field, label: '预算总额（元）' }];
        return [field];
      }),
    },
    nodes: [
      start('department'), department('administration'), approval('administration', '行政审核（库存确认）', 400, 'condition'),
      condition('金额分级', 586, 'purchase', [above('amount', 1000)]), manager(726, 'purchase', 182),
      approval('purchase', '行政执行采购', 870, 'end'), end(1056),
    ],
  },
  seal: {
    name: '用印申请审批流程', category: '行政',
    form: {
      name: '用印申请表单', reason: '用印用途',
      fields: [
        ...legacyFields('seal'),
        { key: 'takeOutside', label: '是否外带', type: 'radio', options: ['否', '是'], required: true },
      ],
    },
    nodes: [
      start('department'), department('administration'), approval('administration', '行政审核', 400, 'manager'),
      manager(586, 'copy'), copy('用印登记（抄送行政）', 772, 'end'), end(958),
    ],
  },
  leave: {
    name: '请假审批流程', category: '人事',
    form: {
      name: '请假申请表单', reason: '请假原因',
      fields: [
        ...legacyFields('leave').map(field => field.key === 'leaveType'
          ? { ...field, options: ['事假', '病假', '年假', '调休', '加班', '其他'] }
          : field),
        { key: 'handoverPerson', label: '工作交接人', type: 'person' },
      ],
    },
    nodes: [
      start('department'), department('condition'), condition('请假天数分级', 400, 'copy', [above('days', 3)]),
      manager(540, 'copy', 182), copy('行政人事备案', 684, 'end'), end(870),
    ],
  },
  reimbursement: {
    name: '费用报销审批流程', category: '财务',
    form: {
      name: '报销单', reason: '报销事由',
      fields: [
        { key: 'expenseType', label: '费用类型', type: 'select', options: ['日常报销', '差旅报销', '业务招待费', '交通费', '其他'], required: true },
        { key: 'destination', label: '出差地点', type: 'text', showWhen: { field: 'expenseType', operator: 'eq', value: '差旅报销' } },
        { key: 'details', label: '费用明细', type: 'textarea', required: true },
        amount('amount', '报销金额（元）'),
        { key: 'invoice', label: '发票附件', type: 'file' },
      ],
    },
    nodes: [
      start('department'), department('finance'), approval('finance', '财务审核', 400, 'condition'),
      condition('费用类型与金额分级', 586, 'cashier', [
        { field: 'expenseType', operator: 'eq', value: '业务招待费', target: 'manager' },
        above('amount', 500),
      ]),
      manager(726, 'cashier', 182), approval('cashier', '出纳付款', 870, 'end'), end(1056),
    ],
  },
  resignation: {
    name: '离职审批流程', category: '人事',
    form: {
      name: '离职申请表', reason: '离职原因',
      fields: [{ key: 'lastWorkDate', label: '预计最后工作日', type: 'date', required: true }],
    },
    nodes: [
      start('department'), department('personnel'), approval('personnel', '人事面谈审核', 394, 'manager'),
      manager(574, 'handover'), approval('handover', '工作交接确认', 754, 'payroll'),
      approval('payroll', '薪资结算', 934, 'end'), end(1114),
    ],
  },
};
