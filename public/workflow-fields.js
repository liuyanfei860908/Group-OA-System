export const workflowInitiatorField = Object.freeze({ key: '$initiator', label: '流程发起人', type: 'person' });
export const acceptsWorkflowInitiator = type => ['text', 'textarea', 'person'].includes(type);

export function upgradeWorkflowInitiatorLink(field) {
  if (field?.showWhen?.field !== workflowInitiatorField.key || !acceptsWorkflowInitiator(field.type)) return field;
  const linked = { ...field, valueSource: workflowInitiatorField.key };
  delete linked.showWhen;
  return linked;
}

export const workflowKinds = {
  payment: {
    label: '付款申请', reason: '付款事由', fields: [
      { key: 'payee', label: '收款单位', type: 'text', required: true },
      { key: 'amount', label: '付款金额（元）', type: 'number', min: 0.01, step: 0.01, required: true },
      { key: 'contractNumber', label: '合同编号', type: 'text' },
      { key: 'paymentDate', label: '计划付款日期', type: 'date' },
    ],
  },
  procurement: {
    label: '采购申请', reason: '采购用途', fields: [
      { key: 'project', label: '项目名称', type: 'text', required: true },
      { key: 'item', label: '采购品名', type: 'text', required: true },
      { key: 'quantity', label: '采购数量', type: 'number', min: 0.01, step: 0.01, required: true },
      { key: 'unit', label: '计量单位', type: 'text', required: true },
      { key: 'amount', label: '预算金额（元）', type: 'number', min: 0.01, step: 0.01, required: true },
      { key: 'deliveryDate', label: '期望到货日期', type: 'date' },
    ],
  },
  seal: {
    label: '用印申请', reason: '用印事由', fields: [
      { key: 'sealType', label: '印章类型', type: 'select', options: ['公章', '合同专用章', '财务专用章', '其他'], required: true },
      { key: 'document', label: '用印文件名称', type: 'text', required: true },
      { key: 'copies', label: '用印份数', type: 'number', min: 1, step: 1, required: true },
      { key: 'sealDate', label: '计划用印日期', type: 'date', required: true },
    ],
  },
  travel: {
    label: '出差申请', reason: '出差事由', fields: [
      { key: 'destination', label: '出差地点', type: 'text', required: true },
      { key: 'startDate', label: '出发日期', type: 'date', required: true },
      { key: 'endDate', label: '返回日期', type: 'date', required: true },
      { key: 'amount', label: '预计费用（元）', type: 'number', min: 0, step: 0.01, required: true },
    ],
  },
  leave: {
    label: '请假申请', reason: '请假事由', fields: [
      { key: 'leaveType', label: '请假类型', type: 'select', options: ['事假', '病假', '年假', '调休', '其他'], required: true },
      { key: 'startDate', label: '开始日期', type: 'date', required: true },
      { key: 'endDate', label: '结束日期', type: 'date', required: true },
      { key: 'days', label: '请假天数', type: 'number', min: 0.5, step: 0.5, required: true },
    ],
  },
};

export function conditionFields(kind) {
  const organization = { key: 'organization', label: '所属组织', type: 'organization' };
  const travelDays = { key: 'days', label: '出差天数', type: 'number', step: 1 };
  return [organization, ...workflowKinds[kind].fields, ...(kind === 'travel' ? [travelDays] : [])];
}

export const conditionOperators = {
  eq: '等于', ne: '不等于', gt: '大于', gte: '大于或等于', lt: '小于', lte: '小于或等于', contains: '包含',
};

export function fieldOperators(type) {
  if (type === 'number' || type === 'date') return ['eq', 'ne', 'gt', 'gte', 'lt', 'lte'];
  return type === 'text' ? ['eq', 'ne', 'contains'] : ['eq', 'ne'];
}
