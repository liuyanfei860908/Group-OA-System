import { bindInsights } from './insights.js?v=insights-unified';
import { contractSearchField } from './contract-search.js?v=20261209-upstream-no-supplier';
import { supplierReport } from './suppliers.js?v=business-export';
import { contractRuleNames } from './settings.js?v=20261209-storage-pool';
import { api, choices, has, ledger, session } from './client.js';
import {
  actionNames, badge, btn, compact, date, details, empty, entryLink,
  escape, field, head, icon, input, kinds, linkBtn, list, money, ordinary, pair, panel,
  query, routeUrl, select, statusNames, table, time, today, typeNames, yuan
} from './ui.js?v=project-ledger-1';

export const ledgerMenuNames = {
  contracts: contractRuleNames,
  invoices: { downstream: '进项发票', upstream: '销项发票' },
  payments: { downstream: '供应商付款', upstream: '总包回款' },
};

export const reviewMenuNames = { contracts: '合同复核', invoices: '发票复核', payments: '收付款复核', tenders:'投标立项复核' };
export const reviewMenuItems = () => Object.entries(reviewMenuNames).filter(([kind]) => has(kind === 'tenders' ? 'tender.review' : kinds[kind].review));
export function canImportLedger(kind) {
  if (!has('data.import') || (kind === 'projects' && session.user.projectIds != null)) return false;
  return kind ? has(kinds[kind]?.permission) : Object.values(kinds).some(config => has(config.permission));
}

export function ledgerMenuRoute(kind, direction, params = {}) {
  if (kind === 'invoices' && direction === 'downstream') return routeUrl('input-invoices', { ...params, direction: '' });
  return routeUrl(kind, { ...params, direction });
}

export const contractTypeOptions = (includeInactive = false) =>
  (session.options.contractTypes ?? list(typeNames).map(item => ({ ...item,
    contractKind: item.id === 'upstream' ? 'upstream' : 'downstream',
    partyBMode: { upstream: 'branch', supply: 'supplier', subcontract: 'manual' }[item.id],
  })))
    .filter(item => includeInactive || item.active !== false);
const typeLabel = row => row.typeLabel ?? typeNames[row.type] ?? row.type;
export function sectorOptions(current) {
  const sectors = session.options.sectors;
  const items = sectors.map(sector => ({ id: sector, label: sector }));
  if (current && !sectors.includes(current)) items.push({ id: current, label: current + '（历史值）' });
  return items;
}
const branches = () => session.options.branches;
const selectProject = (items, value) => select('projectId', items.map(project => ({
  id: project.id, label: project.number + ' · ' + project.name
})), value, '全部项目');
const filtersSubmit = () => '<button class="btn primary" type="submit">' + icon('search') + '查询</button>';
const exportLink = (kind, params) => has('business.export')
  ? linkBtn('经营数据导出', '/api/excel/' + kind + '/export' + query(params), '', 'in') : '';
function btnCreate(kind, params = {}, direction) {
  if (!has(kinds[kind].permission) || (kind === 'projects' && session.user.projectIds != null)) return '';
  const labels = ledgerMenuNames[kind === 'changes' ? 'contracts' : kind] ?? {};
  const scoped = Object.hasOwn(labels, direction);
  const name = scoped && ['invoices', 'payments'].includes(kind) ? labels[direction] : kinds[kind].single;
  return btn('新建' + name,
    'data-action="edit" data-kind="' + kind + '" data-project="' + (Number(params.projectId) || '') +
    '" data-contract="' + (Number(params.contractId) || '') + '"' + (scoped ? ' data-scope="' + direction + '"' : '') +
    (params.document === 'change' ? ' data-document="change"' : ''), 'primary', 'add');
}
const order = ['branchId', 'sector', 'projectId', 'contractId', 'direction', 'type', 'dateFrom', 'dateTo', 'cutoff'];
const subfilter = params => Object.fromEntries(order.filter(key => params[key]).map(key => [key, params[key]]));
const baseFilters = params => ({
  branchId: params.branchId,
  sector: params.sector
});

function filterForm(path, content, advanced = '', showAdvanced = false, reset = routeUrl(path)) {
  return '<form class="filters" data-filter="' + escape(path) + '">' + content + filtersSubmit() +
    linkBtn('重置', reset) +
    (advanced ? '<details class="filter-advanced"' + (showAdvanced ? ' open' : '') + '><summary class="btn">' + icon('filter') + '日期与更多筛选</summary><div class="toolbar">' + advanced + '</div></details>' : '') +
    '</form>';
}

const branchField = params => session.user.branchId == null ? field('分公司', select('branchId', branches(), params.branchId, '全部分公司')) : '';
const sectorField = params => field('业务板块', select('sector', sectorOptions(params.sector), params.sector, '全部板块'));
const orgFields = params => branchField(params) + sectorField(params);
const dateFields = (params, first = '起始日期', last = '结束日期') =>
  field(first, input('dateFrom', params.dateFrom, 'type="date"')) + field(last, input('dateTo', params.dateTo, 'type="date"'));
const brandGraphic = '<div class="hero-graphic" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>';
export { brandGraphic };

function pages(path, params, result) {
  if (result.total <= result.pageSize && Number(result.page || 1) === 1) return '';
  const page = Number(result.page || 1);
  const length = Math.max(1, Math.ceil(result.total / result.pageSize));
  return '<div class="pagination"><span>共 ' + result.total + ' 条 · 第 ' + page + ' / ' + length + ' 页</span><div class="button-group">' +
    (page > 1 ? linkBtn('上一页', routeUrl(path, { ...params, page: page - 1 }), 'small') : '') +
    (page < length ? linkBtn('下一页', routeUrl(path, { ...params, page: page + 1 }), 'small') : '') + '</div></div>';
}
function metricColumns(filter = {}) {
  return [
    ['合同', row => entryLink('contracts', row.id, row.name, row.number)],
    ['所属项目', row => entryLink('projects', row.projectId, row.projectName, row.branchName)],
    ['合同类型', row => ordinary(typeLabel(row))],
    ['当前合同额', row => money(row.contractAmount), 'amount'],
    ['累计票据', row => money(row.invoiceAmount), 'amount'],
    [filter.paymentLabel ? '分类实收付' : '累计实收付', row => money(filter.paymentLabel ?
      row.paymentsByType.find(item => (item.label || '未分类') === filter.paymentLabel)?.amount : row.paidAmount), 'amount'],
    ['合同余额', row => Number(row.balance) < 0 ? '<span class="badge negative">' + money(row.balance) + '</span>' : money(row.balance), 'amount'],
    ['明细', row => linkBtn('票据', ledgerMenuRoute('invoices', row.direction, { ...filter, contractId: row.id, projectId: row.projectId, status: 'approved' }), 'text small') +
      linkBtn('流水', ledgerMenuRoute('payments', row.direction, { ...filter, contractId: row.id, projectId: row.projectId, status: 'approved' }), 'text small')]
  ];
}

export const supplierReportPage = params => supplierReport(params, metricColumns({dateTo: params.cutoff || today()}), pages);

export async function branchDetail(branchId, params) {
  const original = subfilter(params);
  const back = linkBtn('返回分公司汇总', routeUrl('dashboard', { ...original, dimension: 'branch' }));
  const scope = { ...original, branchId };
  const cutoff = scope.cutoff || today();
  const period = { branchId, projectId: scope.projectId, sector: scope.sector, dateFrom: scope.dateFrom, dateTo: scope.dateTo || today(), status: 'approved' };
  const [report, payments] = await Promise.all([
    api('/dashboard' + query(scope)), ledger('payments', { ...period, page: params.page })
  ]);
  const branch = [...report.branches, ...branches()].find(item => String(item.id) === branchId);
  if (!branch) return head('分公司明细', '', back) + empty('当前账号可查看的分公司中没有此记录');
  const periodLabel = (period.dateFrom ? period.dateFrom + ' 至 ' : '截至 ') + period.dateTo;
  return head(branch.name + '经营明细', '合同余额截至 ' + cutoff + ' · 收付款发生日期' + periodLabel, back) +
    panel('项目与合同明细', table(metricColumns({ dateTo: cutoff }), report.contracts, '暂无已复核合同')) +
    panel('期间收付款明细', table(columnsFor('payments', true, false, undefined, false), payments.items, '期间内暂无已复核收付款') +
      pages('dashboard/' + branchId, { ...original, page: params.page }, payments),
      linkBtn('期间进项发票', ledgerMenuRoute('invoices', 'downstream', period), 'small') +
      linkBtn('期间销项发票', ledgerMenuRoute('invoices', 'upstream', period), 'small'));
}

export async function dashboard(params) {
  const manage = has('news.publish') ? btn('发布动态','data-news-publish','', 'add') : '';
  const feed = '<div class="group-news" data-group-news></div>';
  if (!has('business.read')) return {html:head('集团动态','',manage) + '<section class="hero">' + brandGraphic + feed + '</section>'};
  const dimension = params.dimension === 'branch' ? 'branch' : 'group';
  params = { ...params, dimension };
  const [data, projects] = await Promise.all([
    api('/dashboard' + query(params)),
    choices('projects', baseFilters(params))
  ]);
  const { summary, contracts, trend, branches: breakdown } = data;
  const paramsLink = subfilter(params);
  const drill = { ...baseFilters(params), projectId: params.projectId };
  const eventsThrough = { ...drill, dateTo: params.cutoff || today(), status: 'approved' };
  const canReview = has('contract.review') || has('finance.review') || has('tender.review') || has('tender.library');
  const canApprove = Boolean(session.user.workflowAccess?.approve?.length);
  const queueActions =
    (canApprove ? linkBtn('待我审批', routeUrl('workflow-inbox'), '', 'check') : '') +
    (canReview ? linkBtn('待我复核 · ' + (summary.reviewCount ?? 0), routeUrl('reviews', drill), '', 'check') : '');
  const actions = manage + exportLink('dashboard', params);
  const max = Math.max(1, ...breakdown.flatMap(branch => [Math.abs(Number(branch.receipts)), Math.abs(Number(branch.payments))]));
  const bar = (value, css) => '<progress class="branch-progress ' + css + '" aria-label="' + escape(css === 'teal' ? '对下付款' : '对上回款') + '" value="' + Math.abs(Number(value)) + '" max="' + max + '"></progress>';
  const scopes = [...breakdown, ...branches()].find(branch => String(branch.id) === params.branchId)?.name ||
    session.user.branchName || (session.user.branchIds === null ? '集团经营视图' : '授权分公司经营视图');
  const scopeDescription = (params.sector || '全部业务板块') + ' · ' +
    (projects.find(project => String(project.id) === params.projectId)?.name || '全部项目');
  const filter = filterForm('dashboard', (dimension === 'group' ? '' : input('dimension', dimension, 'type="hidden"')) + orgFields(params) + field('项目', selectProject(projects, params.projectId)), dateFields(params, '发生起始日', '发生结束日') +
    field('余额截止日', input('cutoff', params.cutoff, 'type="date"')), ['dateFrom', 'dateTo', 'cutoff'].some(key => params[key]));
  const chartText = trend.map(row => row.month + ' 回款 ' + money(row.receipts) + ' 元，付款 ' + money(row.payments) + ' 元').join('。');
  return {
    html: '<div class="overview">' + head('经营总览', '', actions) +
      '<section class="hero">' + brandGraphic + '<div class="hero-content"><time datetime="' + today() + '">' + today().replaceAll('-', '.') + '</time><h2>' + escape(scopes) +
      '</h2><p>' + escape(scopeDescription) + '</p></div>' + feed + '<div class="hero-actions button-group">' +
      (queueActions || linkBtn('查看项目台账', routeUrl('projects', drill), '', 'folder')) + '</div></section>' + filter +
      '<section class="cards overview-summary" aria-label="经营概况"></section>' +
      '<div class="dashboard-grid">' +
      panel('收付款趋势', '<div class="panel-body">' + (trend.length ? '<canvas class="chart" id="trend" aria-label="' + escape(chartText) + '" role="img">' + escape(chartText) + '</canvas>' : empty('暂无收付款记录')) + '</div>',
        '<div class="trend-tools"><span class="legend"><span><i></i>对上回款</span><span><i class="teal"></i>对下付款</span></span>' +
        (trend.length ? '<div class="trend-switch" role="group" aria-label="趋势图类型"><button type="button" data-trend="bar">柱状图</button><button type="button" data-trend="line">折线图</button></div>' : '') + '</div>') +
      panel('分公司收付', breakdown.length ? '<div class="branch-bars">' + breakdown.map(branch =>
        '<div class="branch-item"><header><a href="' + escape(routeUrl('dashboard', { ...paramsLink, branchId: branch.id, projectId: '' })) + '">' + escape(branch.name) + '</a>' +
        (branch.paymentCount ? '<b title="回款 / 付款">' + compact(branch.receipts) + ' / ' + compact(branch.payments) + ' 元</b></header><div class="bars">' +
          bar(branch.receipts, '') + bar(branch.payments, 'teal') + '</div>' : '<span class="secondary">暂无已复核收付款流水</span></header>') + '</div>'
      ).join('') + '</div>' : empty('暂无分公司收付记录'), '<span class="legend"><span><i></i>回款</span><span><i class="teal"></i>付款</span></span>') + '</div>' +
      '<section class="panel insights" data-cutoff="' + date(data.cutoff) + '"></section></div>',
    bind: root => bindInsights(root.querySelector('.insights'), contracts, (rows,paymentLabel) =>
      table(metricColumns({dateTo:data.cutoff,paymentLabel}), rows), id => routeUrl('dashboard/' + id, paramsLink),
      {summary, url: (kind,direction) => kind === 'projects' ? routeUrl('projects', drill) :
        ledgerMenuRoute(kind, direction, {...eventsThrough, dateTo:data.cutoff})}),
    trend
  };
}

const entryTypes = {
  payments: { upstream: '对上回款', downstream: '对下付款' },
  invoices: { upstream: '对上开票', downstream: '对下收票' },
};

function contractAttachmentBadge(present, uploaded = '已上传') {
  return present ? '<span class="badge approved">' + uploaded + '</span>' :
    '<span class="badge attachment-missing">合同附件未导入</span>';
}

const deletePermissions = { projects:'project.delete', contracts:'contract.delete', invoices:'invoice.delete', payments:'payment.delete' };
function deleteButton(kind,row,detail=false) {
  if (!has(deletePermissions[kind])) return '';
  return btn(detail ? '删除'+kinds[kind].single : '删除', 'data-action="delete-ledger" data-kind="'+kind+
    '" data-id="'+Number(row.id)+'" data-direction="'+escape(row.direction || '')+'"', detail ? 'danger' : 'danger small');
}
const deleteColumn = kind => has(deletePermissions[kind]) ? [['操作',row=>deleteButton(kind,row)]] : [];

function columnsFor(kind, showContext = true, contractTotals = false, direction, allowDelete = true) {
  const instance = kinds[kind];
  if (kind === 'projects') return [
    ['项目名称', row => entryLink(kind, row.id, row.name, row.number)],
    ['分公司', row => ordinary(row.branchName)],
    ['业务板块', row => ordinary(row.sector)],
    ['客户', row => ordinary(row.customer)],
    ['负责人', row => ordinary(row.manager)],
    ['项目周期', row => '<span class="nowrap">' + date(row.startDate) + ' 至 ' + date(row.endDate) + '</span>'],
    ['状态', row => badge(row.status)], ...deleteColumn(kind)
  ];
  if (kind === 'contracts') {
    const party = (side, key) => ['签约方(' + side + ')', row =>
      '<span class="party-label">签约方(' + side + ')</span>' + ordinary(row[key])];
    const amountLine = (label, value) => '<div class="contract-sum"><span>' + label + '</span>' + value + '</div>';
    return [
      ['合同名称', row => entryLink(kind, row.id, row.name || row.number, row.name ? row.number : '') +
        '<div class="contract-meta">' + contractAttachmentBadge(row.hasContractFile, '附件已上传') + '<time>签订 ' + date(row.signedDate) + '</time></div>'],
      ['所属项目', row => entryLink('projects', row.projectId, row.projectName, row.branchName) +
        '<span class="secondary">' + ordinary(typeLabel(row)) + '</span>'],
      party('甲方', 'partyA'), party('乙方', 'partyB'),
      ['合同金额（元）', row => (contractTotals ?
        amountLine('当前', '<strong>' + (row.contractAmount == null ? '—' : money(row.contractAmount)) + '</strong>') +
        amountLine('累计变更', row.changeAmount == null ? '—' : linkBtn(money(row.changeAmount), routeUrl('contracts', { direction: row.direction, view: 'changes', contractId: row.id }), 'text small')) : '') +
        amountLine('含税签约', money(row.amount))],
      ['状态', row => badge(row.status) + (allowDelete ? deleteButton(kind,row) : ''), 'contract-state']
    ];
  }
  const base = [kind === 'changes' ?
    [instance.single, row => entryLink(kind, row.id, row.name || row.number, row.name ? row.number : '')] :
    [kind === 'invoices' ? '票号' : '流水号', row => entryLink(kind, row.id, row.number)]];
  if (kind === 'changes') base.push(['合同附件', row => contractAttachmentBadge(row.hasContractFile)]);
  if (showContext) base.push([kind === 'changes' ? '关联主合同' : '所属合同', row => entryLink('contracts', row.contractId, row.contractNumber, row.projectName)]);
  if (kind === 'payments') base.push([direction === 'downstream' ? '付款类型' : direction === 'upstream' ? '回款类型' : '收付款类型', row => ordinary(row.receiptTypeName || '未分类')]);
  if (entryTypes[kind]) base.push(['业务类型', row => entryTypes[kind][row.direction]]);
  base.push([['contracts', 'changes'].includes(kind) ? '签订日期' : '发生日期', row => date(row.signedDate || row.date)],
    [kind === 'changes' ? '变更额（元）' : kind === 'payments' ? '实际金额（元）' : '含税金额（元）', row => money(row.amount), 'amount']);
  base.push(['状态', row => badge(row.status)]);
  if (allowDelete) base.push(...deleteColumn(kind));
  return base;
}

export async function inputInvoices(params) {
  const filters = {...params,direction:'downstream'};
  const [rows, suppliers, projects] = await Promise.all([
    ledger('invoices',filters), api('/suppliers'), choices('projects',baseFilters(params))
  ]);
  const actions = (has('finance.write') ? btn('登记进项发票','data-action="edit" data-kind="invoices" data-scope="downstream" data-project="'+escape(params.projectId)+'" data-contract="'+escape(params.contractId)+'" data-supplier="'+escape(params.supplierId)+'"','primary','add') : '') +
    exportLink('invoices',filters);
  const supplierOptions = suppliers.items.map(row=>({id:row.id,label:row.name+' · '+row.branchName+' · '+row.code}));
  const form = field('发票号码',input('q',params.q,'type="search"')) + field('供应商',select('supplierId',supplierOptions,params.supplierId,'全部供应商')) +
    orgFields(params) + field('所属项目',selectProject(projects,params.projectId)) +
    field('复核状态',select('status',list(statusNames).slice(4),params.status,'全部状态')) +
    (params.contractId ? input('contractId', params.contractId, 'type="hidden"') : '');
  return head(ledgerMenuNames.invoices.downstream,'',actions) +
    filterForm('input-invoices',form,dateFields(params,'开票起始日','开票结束日'),Boolean(params.dateFrom || params.dateTo)) +
    '<section class="panel">'+table([
      ['发票号码',row=>entryLink('invoices',row.id,row.number,row.originalId ? '红字票' : '')],
      ['供应商',row=>ordinary(row.supplierName || '未关联供应商')],['分公司',row=>ordinary(row.branchName)],
      ['合同',row=>entryLink('contracts',row.contractId,row.contractNumber,row.projectName)],
      ['开票日期',row=>date(row.date)],['价税合计',row=>money(row.amount),'amount'],['状态',row=>badge(row.status)], ...deleteColumn('invoices')
    ],rows.items,'暂无符合条件的进项发票')+pages('input-invoices',params,rows)+'</section>';
}

export async function ledgerPage(kind, params) {
  if (kind === 'contracts' && params.view === 'changes') kind = 'changes';
  const changes = kind === 'changes';
  const contracts = kind === 'contracts' || changes;
  const path = contracts ? 'contracts' : kind;
  const direction = Object.hasOwn(ledgerMenuNames[path] ?? {}, params.direction) ? params.direction : '';
  const showSupplier = direction !== 'upstream';
  if (contracts && !showSupplier) {
    const { supplierId, supplierStatus, ...scope } = params;
    params = scope;
  }
  if (changes) params = { ...params, view: 'changes' };
  const view = { view: changes ? 'changes' : '', direction };
  const [result, projects] = await Promise.all([
    ledger(kind, contracts ? { ...params, partyOptions: 'split', contractTotals: changes ? '' : '1' } : params),
    kind === 'projects' ? [] : choices('projects', baseFilters(params))
  ]);
  const states = list(kind === 'projects' ?
    Object.fromEntries(Object.entries(statusNames).slice(0, 4)) :
    Object.fromEntries(Object.entries(statusNames).slice(4)));
  const filters = (contracts ? contractSearchField(params.q, changes, showSupplier) :
    field('搜索', input('q', params.q, 'type="search" placeholder="输入编号或名称"'))) +
    (contracts ? field('签约方（甲方）', select('partyA', result.partyAOptions, params.partyA, '全部甲方')) +
      field('签约方（乙方）', select('partyB', result.partyBOptions, params.partyB, '全部乙方')) : '') +
    (changes ? input('view', 'changes', 'type="hidden"') : '') +
    (direction ? input('direction', direction, 'type="hidden"') : '') + (contracts ? sectorField(params) : orgFields(params)) +
    (kind === 'projects' ? '' : field('所属项目', selectProject(projects, params.projectId))) +
    field('状态', select('status', states, params.status, '全部状态')) +
    (contracts ? field('合同附件', select('attachmentStatus', [{ id: 'missing', label: '合同附件未导入' }, { id: 'uploaded', label: '已上传' }],
      params.attachmentStatus, '全部附件状态')) : '');
  const extras = (contracts ? field('合同类型', select('typeCode', contractTypeOptions(true)
    .filter(item => item.contractKind === direction), params.typeCode, '全部类型')) +
    (params.type ? input('type', params.type, 'type="hidden"') : '') +
    (showSupplier ? field('供应商关联', select('supplierStatus', [{ id: 'unassigned', label: '未关联供应商' }], params.supplierStatus, '全部合同')) : '') : '') +
    (params.contractId ? field('合同范围', input('contractId', params.contractId, 'type="number" min="1"')) : '') + dateFields(params);
  const actions = (canImportLedger(kind) ? linkBtn(contracts ? '导入 Excel' : '导入', routeUrl('excel/' + kind, { direction }), '', 'out') : '') +
    exportLink(kind, params) + btnCreate(path, changes ? { ...params, document: 'change' } : params, direction);
  const tabs = contracts ? '<nav class="tabs" aria-label="合同台账分类">' +
    [['主合同', false], ['变更合同', true]].map(([label, isChange]) => {
      const { page, contractId, view: selectedView, ...filters } = params;
      return '<a class="tab' + (changes === isChange ? ' active" aria-current="page' : '') + '" href="' +
        escape(routeUrl(path, { ...filters, view: isChange ? 'changes' : '' })) + '">' + label + '</a>';
    }).join('') + '</nav>' : '';
  return head(ledgerMenuNames[path]?.[direction] || kinds[path].label, kind === 'contracts' ? '累计变更额和当前合同额按截至当天已复核记录计算。' : '', actions) + tabs +
    filterForm(path, filters, extras, ['dateFrom', 'dateTo', 'contractId', 'type', 'typeCode', 'supplierStatus'].some(key => params[key]), routeUrl(path, view)) +
    '<section class="panel' + (kind === 'contracts' ? ' contract-ledger' : '') + '">' + table(columnsFor(kind, true, kind === 'contracts', direction), result.items) + pages(path, params, result) + '</section>';
}

const historyDetails = row => {
  if (row.details?.reviewerName) return '<small>复核安排 · ' + escape(row.details.reviewerName) + '</small>';
  if (row.details?.reason) return '<small>' + escape(row.details.reason) + '</small>';
  if (row.details?.name) return '<small>' + escape(row.details.name) + '</small>';
  return '';
};
const historyBlock = items => items.length ? '<div class="rows">' + items.map(row =>
  '<div class="row-item"><div class="history-text"><strong>' + ordinary(actionNames[row.action] || row.action) + '</strong><small>' +
  ordinary(row.actorName) + ' · ' + escape(time(row.createdAt)) + '</small>' + historyDetails(row) + '</div></div>'
).join('') + '</div>' : empty('暂无操作记录');
function attachmentsBlock(items, kind) {
  if (!items.length) return empty('暂无附件');
  return '<div class="rows">' + items.map(row => {
    const name = row.originalName || row.name;
    const id = Number(row.id);
    const extension = /\.(pdf|docx?|xml|txt|png|jpe?g)$/i.exec(name)?.[1]?.toLowerCase();
    const preview = ['contracts','changes','invoices'].includes(kind) && extension ? btn('预览', 'data-action="preview-attachment" data-id="' + id +
      '" data-extension="' + extension + '" data-name="' + escape(name) + '"', 'small') : '';
    return '<div class="row-item"><div>' + icon('pin') + ' ' + ordinary(name) + '<span class="secondary">' +
      Math.ceil(Number(row.size || 0) / 1024) + ' KB</span></div><div class="button-group">' + preview +
      linkBtn('下载', '/api/attachments/' + id, 'text small') + '</div></div>';
  }).join('') + '</div>';
}

function recordDetails(kind, entry) {
  if (kind === 'projects') return [
    ['项目编号', ordinary(entry.number)], ['业务板块', ordinary(entry.sector)], ['负责人', ordinary(entry.manager)],
    ['起始日期', date(entry.startDate)], ['结束日期', date(entry.endDate)],
    ['归属分公司', (entry.branchName || '—').split('、').map(name => '<span>' + escape(name) + '</span>').join('')],
    ['客户', ordinary(entry.customer)]
  ];
  if (kind === 'contracts') {
    const fields = [
      ['合同编号', ordinary(entry.number)], ['合同类型', ordinary(typeLabel(entry))],
      ['签订日期', date(entry.signedDate)], ['状态', badge(entry.status)],
      ['所属项目', entryLink('projects', entry.projectId, entry.projectName)], ['合同归属分公司', ordinary(entry.branchName)],
      ['甲方', ordinary(entry.partyA)], ['乙方', ordinary(entry.partyB)],
    ];
    if (entry.direction === 'downstream') fields.push(['供应商', ordinary(entry.supplierName || '未关联')]);
    if (entry.upstreamId) fields.push(['关联上游合同', entryLink('contracts', entry.upstreamId, entry.upstreamNumber || '查看关联上游合同')]);
    return fields;
  }
  const record = [
    [kind === 'invoices' ? '票号' : kind === 'payments' ? '流水号' : '编号', ordinary(entry.number)],
    ['所属项目', entryLink('projects', entry.projectId, entry.projectName)],
    ['分公司', ordinary(entry.branchName)],
    ['状态', badge(entry.status)],
    [kind === 'changes' ? '变更日期' : '发生日期', date(entry.date)],
    ['金额', yuan(entry.amount)]
  ];
  if (kind === 'invoices' && entry.direction === 'downstream') record.push(['供应商', ordinary(entry.supplierName || '未关联供应商')]);
  if (kind === 'payments') record.push([entry.direction === 'upstream' ? '回款类型' : '付款类型', ordinary(entry.receiptTypeName || '未分类')]);
  record.push([kind === 'changes' ? '关联主合同' : '所属合同', entryLink('contracts', entry.contractId, entry.contractNumber)], ['备注', ordinary(entry.note)]);
  if (entry.originalId) record.push(['原始记录', entryLink(kind, entry.originalId, entry.originalNumber || '查看原始记录')]);
  return record;
}

function amountChart(path, rows, direction) {
  const amounts = rows.flatMap(row => row.values.map(([, amount]) => Number(amount ?? 0)));
  const min = Math.min(0, ...amounts);
  const max = Math.max(0, ...amounts);
  const position = amount => (Number(amount) - min) / (max - min || 1) * 100;
  const zero = position(0);
  const labels = { upstream: '对上（客户）', downstream: '对下（供应商、分包商）' };
  const legend = (direction ? [direction] : ['upstream', 'downstream']).map(key =>
    '<span><i' + (key === 'downstream' ? ' class="teal"' : '') + '></i>' + labels[key] + '</span>').join('');
  const ledgerLink = (label, tab) => tab ? '<a href="' + escape(routeUrl(path, { tab })) +
    '" aria-label="' + label + '，查看' + kinds[tab].label + '">' + label + '</a>' : label;
  const bars = row => row.values.map(([label, amount, tab], index) => {
    const style = direction || (index ? 'downstream' : 'upstream');
    const end = amount == null ? zero : position(amount);
    return '<div class="amount-chart-row ' + style + '"><dt>' + ledgerLink(label, tab) + '</dt>' +
      '<dd><span class="amount-chart-track" aria-hidden="true"><i data-start="' + Math.min(zero, end) + '" data-length="' +
      Math.abs(end - zero) + '"></i></span><strong>' + (amount == null ? '—' : yuan(amount)) + '</strong></dd></div>';
  }).join('');
  return '<div class="amount-chart' + (direction ? ' contract-chart' : '') + '" data-zero="' + zero + '">' +
    '<div class="legend">' + legend + '</div>' +
    rows.map(row => '<div class="amount-chart-group"><h4>' + ledgerLink(row.title, row.tab) + '</h4>' +
      '<dl>' + bars(row) + '</dl></div>').join('') +
    '<div class="amount-chart-row amount-chart-axis" aria-hidden="true"><div><span>' + compact(min) + '元</span>' +
    (min !== max ? '<span>' + compact(max) + '元</span>' : '') + '</div></div></div>';
}

function projectFinanceSummary(path, summary, cutoff) {
  const rows = [
    { title: '合同总额', tab: 'contracts', values: [['对上合同', summary.upstreamContract], ['对下合同', summary.downstreamContract]] },
    { title: '发票汇总', tab: 'invoices', values: [['累计开票', summary.upstreamInvoice], ['累计收票', summary.downstreamInvoice]] },
    { title: '收付款汇总', tab: 'payments', values: [['累计回款', summary.receipts], ['累计付款', summary.payments]] },
  ];
  return '<section class="detail-finance" aria-labelledby="project-finance-title">' +
    '<header class="panel-head"><h3 id="project-finance-title">项目经营汇总</h3>' +
    '<span class="legend">截至 ' + date(cutoff) + ' · 仅已复核</span></header>' +
    '<div class="detail-finance-total"><div><h4>现金净流入</h4><span>累计回款 − 累计付款</span></div>' +
    '<strong>' + yuan(summary.cashNet) + '</strong></div>' + amountChart(path, rows) + '</section>';
}

function contractFinanceSummary(path, entry, totals, cutoff) {
  const upstream = entry.direction === 'upstream';
  const paidLabel = upstream ? '累计回款' : '累计付款';
  const rows = [
    { title: '合同金额', values: [
      ['含税签约额', entry.amount], ['累计变更额', totals?.changeAmount, 'changes'], ['当前合同额', totals?.contractAmount],
    ] },
    { title: '发票汇总', tab: 'invoices', values: [[upstream ? '累计开票' : '累计收票', totals?.invoiceAmount]] },
    { title: '收付款汇总', tab: 'payments', values: [[paidLabel, totals?.paidAmount]] },
  ];
  return '<section class="detail-finance" aria-labelledby="contract-finance-title">' +
    '<header class="panel-head"><h3 id="contract-finance-title">合同经营汇总</h3>' +
    '<span class="legend">' + (cutoff ? '累计截至 ' + date(cutoff) + ' · 仅已复核' : '合同复核通过后计入统计') + '</span></header>' +
    '<div class="detail-finance-total"><div><h4>' + (upstream ? '应收余额' : '应付余额') + '</h4>' +
    '<span>当前合同额 − ' + paidLabel + '</span></div>' +
    '<strong>' + (totals ? yuan(totals.balance) : '—') + '</strong></div>' +
    amountChart(path, rows, entry.direction) + '</section>';
}

export async function detailPage(kind, id, params) {
  const path = kind + '/' + id;
  const url = '/ledger/' + path;
  const [entry, history, attachments, report] = await Promise.all([
    api(url), api(url + '/history'), api(url + '/attachments'),
    kind === 'projects' ? api('/dashboard' + query({ projectId: id })) : null,
  ]);
  const datum = entry.item ?? entry;
  const config = kinds[kind];
  const actor = session.user;
  const write = has(config.permission);
  const editable = write && (kind === 'projects' || ['draft', 'returned'].includes(datum.status));
  const canSubmit = editable && kind !== 'projects';
  const canWithdraw = kind === 'contracts' && write && datum.status === 'submitted' && datum.updatedBy === actor.id;
  const ownRecord = [datum.createdBy, datum.lastEditedBy, datum.updatedBy].includes(actor.id);
  const canReview = config.review && has(config.review) && datum.status === 'submitted' && !ownRecord &&
    (!datum.reviewerId || datum.reviewerId === actor.id);
  const buttonAttrs = ' data-kind="' + kind + '" data-id="' + Number(id) + '"';
  const contractRecord = ['contracts', 'changes'].includes(kind);
  const ledgerKind = kind === 'changes' ? 'contracts' : kind;
  const ledgerDirection = datum.direction;
  const back = ledgerMenuRoute(ledgerKind, ledgerDirection, { view: kind === 'changes' ? 'changes' : '' });
  const actions = linkBtn('返回台账', back) +
    (kind === 'contracts' && write && datum.type !== 'upstream' && !datum.supplierId && datum.status === 'approved' ?
      btn('补录供应商','data-action="assign-supplier" data-id="'+Number(id)+'"') : '') +
    (editable ? btn('编辑', 'data-action="edit"' + buttonAttrs) : '') +
    (write && kind !== 'projects' && datum.status === 'submitted' && datum.updatedBy === actor.id ?
      btn('调整复核人', 'data-action="reassign"' + buttonAttrs) : '') +
    (canWithdraw ? btn('撤回', 'data-action="withdraw"' + buttonAttrs) : '') +
    deleteButton(kind,datum,true) +
    (canSubmit ? btn('提交复核', 'data-action="submit"' + buttonAttrs, 'primary', 'check') : '') +
    (canReview ? btn('退回', 'data-action="review" data-decision="return"' + buttonAttrs, 'danger') +
      btn('复核通过', 'data-action="review" data-decision="approve"' + buttonAttrs +
        (kind === 'payments' && datum.direction === 'downstream' && !datum.originalId && !datum.receiptTypeId ? ' data-payment-type="required"' : ''), 'primary', 'check') : '') +
    (['invoices', 'payments'].includes(kind) && write && datum.status === 'approved' && Number(datum.amount) > 0 ?
      btn(kind === 'invoices' ? '登记红字票' : '登记冲销', 'data-action="edit" data-kind="' + kind + '" data-contract="' + Number(datum.contractId) + '" data-original="' + Number(id) + '"', 'primary', 'add') : '');
  const heading = datum.name || (config.single + ' · ' + datum.number);
  const needsFile = contractRecord && !datum.hasContractFile;
  const sidebar = '<div class="stack">' +
    panel('附件', attachmentsBlock(attachments.items, kind),
      (contractRecord ? contractAttachmentBadge(datum.hasContractFile) : '') +
      (write ? btn(needsFile ? '补传合同附件' : '上传附件', 'data-action="attach"' + buttonAttrs +
        (needsFile ? ' data-contract-file="1"' : ''), 'small', 'pin') : '')) +
    panel('处理历史', historyBlock(history.items)) + '</div>';
  let related = '';
  let finance = report ? projectFinanceSummary(path, report.summary, report.cutoff) : '';
  if (kind === 'projects' || kind === 'contracts') {
    const tabs = kind === 'projects' ? ['contracts', 'changes', 'invoices', 'payments'] : ['changes', 'invoices', 'payments'];
    const tab = tabs.includes(params.tab) ? params.tab : tabs[0];
    const filters = { projectId: datum.projectId || id, ...(kind === 'contracts' ? { contractId: id } : {}) };
    const [relatedData, contractReport] = await Promise.all([
      ledger(tab, { ...filters, page: params.page, pageSize: 10 }),
      kind === 'contracts' && datum.status === 'approved' ? api('/dashboard' + query({ projectId: datum.projectId })) : null,
    ]);
    if (kind === 'contracts') {
      const totals = contractReport?.contracts.find(row => row.id === datum.id);
      finance = contractFinanceSummary(path, datum, totals, contractReport?.cutoff);
    }
    const createAction = kind === 'contracts' ? btnCreate(tab, filters, datum.direction) : '';
    const relatedKind = tab === 'changes' ? 'contracts' : tab;
    const relatedFilters = { ...filters, view: tab === 'changes' ? 'changes' : '' };
    const viewActions = ledgerDirection ? linkBtn('查看全部', ledgerMenuRoute(relatedKind, ledgerDirection, relatedFilters), 'small') :
      Object.entries(ledgerMenuNames[relatedKind]).map(([direction, label]) => linkBtn('查看' + label,
        ledgerMenuRoute(relatedKind, direction, relatedFilters), 'small')).join('');
    const tabsMarkup = '<nav class="tabs" aria-label="相关台账">' + tabs.map(name => '<a class="tab ' + (tab === name ? 'active' : '') + '" href="' + escape(routeUrl(path, { tab: name })) + '"' + (tab === name ? ' aria-current="page"' : '') + '>' + kinds[name].label + '</a>').join('') + '</nav>';
    related = '<section class="panel">' + tabsMarkup + '<header class="panel-head"><h2>' + kinds[tab].label + '</h2><div class="button-group">' +
      viewActions + createAction + '</div></header>' + (tab === 'contracts' ? '<div class="contract-ledger">' : '') + table(columnsFor(tab), relatedData.items) + (tab === 'contracts' ? '</div>' : '') + pages(path, { tab }, relatedData) + '</section>';
  }
  const fields = recordDetails(kind, datum);
  if (datum.status === 'submitted') fields.push(['复核安排', ordinary(datum.reviewerName || '共享复核')]);
  const profile = details(fields);
  const profileClass = kind === 'projects' ? 'project-info' : finance ? 'detail-profile' : '';
  const basic = panel('基本信息', (profileClass ? '<div class="' + profileClass + '">' + profile + '</div>' : profile) +
    (datum.returnReason ? '<div class="panel-body"><div class="notice">退回原因 · ' + escape(datum.returnReason) + '</div></div>' : '') + finance, kind === 'projects' ? badge(datum.status) : '');
  return {
    html: head(heading, config.label + ' · ' + datum.number, actions) + '<div class="detail-layout"><div class="stack">' + basic + related + '</div>' + sidebar + '</div>',
    ledgerDirection,
  };
}

export async function reviews(params) {
  const result = await api('/reviews' + query(params));
  const categoryName = reviewMenuNames[params.category];
  return head(categoryName || '待我复核', categoryName ? '' : '合同、发票与收付款的待办事项') + '<section class="panel">' +
    table([
      ['业务类型', row => ordinary(kinds[row.kind]?.single)],
      ['记录', row => entryLink(row.kind, row.id, row.name || row.number, row.name ? row.number : '')],
      ['项目', row => entryLink('projects', row.projectId, row.projectName, row.branchName)],
      ['金额（元）', row => money(row.amount), 'amount'],
      ['状态', row => badge(row.status)],
      ['操作', row => linkBtn('去复核', routeUrl(row.kind + '/' + Number(row.id)), 'text')]
    ], result.items, '当前没有需要你复核的记录') + pages('reviews', params, result) + '</section>';
}

export function excel(kind) {
  const available = Object.entries(kinds).filter(([key]) => canImportLedger(key));
  const rows = available.toSorted(([first], [second]) => Number(second === kind) - Number(first === kind));
  const instructions = canImportLedger('projects') ? '先导入项目和主合同，再导入关联台账。合同原件可在详情中补传。' :
    '导入发票或收付款时，请填写已有的主合同编号。';
  return '<div class="excel-import-page">' +
    head('数据导入', rows.length ? instructions : '') +
    (rows.length ? '<ul class="panel excel-import-list" aria-label="可导入的台账">' +
      rows.map(([key, entry]) => '<li class="excel-import-row"><h2><span class="excel-import-icon">' + icon(entry.icon) +
        '</span>' + escape(entry.label) + '</h2><div class="excel-import-actions">' +
        linkBtn('下载模板', '/api/excel/' + key + '/template', 'small', 'in') +
        btn('上传与预检', 'data-action="excel" data-kind="' + key + '"', 'primary small', 'out') +
        '</div></li>').join('') + '</ul>' : empty('当前账号无可导入的台账')) + '</div>';
}
