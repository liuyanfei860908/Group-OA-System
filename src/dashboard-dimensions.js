// Each dimension groups only the approved contracts in the dashboard's project scope.
const dimensions = {
  branch: { label: '分公司', key: 'c.branch_id', name: 'min(c.branch_name)', idColumn: 'c.branch_id AS "branchId",' },
  project: { label: '项目', key: 'c.project_id', name: "min(c.project_name || ' · ' || c.project_number || ' · ' || c.project_branch_name)" },
  contractor: { label: '总包单位', key: 'btrim(c.party_a)', name: 'btrim(c.party_a)', direction: 'upstream' },
  supplier: {
    label: '供应商', key: 'coalesce(i.credit_code, i.id::text)', direction: 'downstream',
    idColumn: 'min(s.id) AS "supplierId",',
    joins: 'LEFT JOIN suppliers s ON s.id=c.supplier_id LEFT JOIN supplier_identities i ON i.id=s.identity_id',
    name: "coalesce((array_agg(s.name ORDER BY s.id))[1] || ' · ' || coalesce(max(i.credit_code), 'GYS-' || min(s.id)::text), '未关联供应商')",
  },
};

const downstream = " FILTER (WHERE c.direction='downstream')";
const upstream = " FILTER (WHERE c.direction='upstream')";
const sum = (column, filter = '') => 'coalesce(sum(' + column + ')' + filter + ',0)';
const orgMetrics = [
  ['downstreamContract', '累计对下合同额', sum('r.contract_amount', downstream)],
  ['downstreamBalance', '对下合同余额', sum('r.balance', downstream)],
  ['cashNet', '项目现金净流入', sum('r.paid_amount', upstream) + '-' + sum('r.paid_amount', downstream)],
  ['periodUpInvoice', '期间开票', sum('iv.amount', upstream)],
  ['periodDownInvoice', '期间收票', sum('iv.amount', downstream)],
  ['periodReceipts', '期间回款', sum('pay.amount', upstream)],
  ['periodPayments', '期间付款', sum('pay.amount', downstream)],
];

export function dimensionReport(dimension) {
  if (!Object.hasOwn(dimensions, dimension)) return null;
  const { label, key, name, direction, joins = '', idColumn = '' } = dimensions[dimension];
  const isUpstream = direction === 'upstream';
  const metrics = direction ? [
    ['contractAmount', isUpstream ? '对上合同额' : '对下合同额', sum('r.contract_amount')],
    ['invoiceAmount', isUpstream ? '累计开票' : '累计收票', sum('r.invoice_amount')],
    ['paidAmount', isUpstream ? '累计回款' : '累计付款', sum('r.paid_amount')],
    ['balance', isUpstream ? '应收余额' : '应付余额', sum('r.balance')],
    ['periodInvoice', isUpstream ? '期间开票' : '期间收票', sum('iv.amount')],
    ['periodPaid', isUpstream ? '期间回款' : '期间付款', sum('pay.amount')],
  ] : orgMetrics;
  return {
    columns: [['name', label], ...metrics.map(([field, title]) => [field, title])],
    sql: `SELECT ${name} AS name, ${idColumn}
        ${metrics.map(([field,, expression]) => '(' + expression + ')::text AS "' + field + '"').join(', ')}
      FROM approved_contracts c
      LEFT JOIN contract_report r ON r.id=c.id
      LEFT JOIN invoice_by_contract iv ON iv.contract_id=c.id
      LEFT JOIN payment_by_contract pay ON pay.contract_id=c.id
      ${joins}
      WHERE (r.id IS NOT NULL OR iv.contract_id IS NOT NULL OR pay.contract_id IS NOT NULL)
        ${direction ? "AND c.direction='" + direction + "'" : ''}
      GROUP BY ${key}`,
  };
}
