import { api, has, session } from './client.js';
import { empty, escape, date, entryLink, field, head, input, linkBtn, money, ordinary, query, routeUrl, select, table, today, yuan } from './ui.js';

export function contractTabs(current) {
  const tabs = [['contracts','合同台账'],['supplier-report','供应商统计']];
  return '<nav class="tabs" aria-label="合同管理">' + tabs.map(([key,label]) =>
    '<a class="tab ' + (key === current ? 'active' : '') + '" href="#' + key + '">' + label + '</a>').join('') + '</nav>';
}

function nameStem(name) {
  return name.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu, '')
    .replace(/(?:有限责任公司|股份有限公司|集团有限公司|有限公司|集团公司|公司)$/, '');
}

export function similarSuppliers(name, items, currentId) {
  const stem = nameStem(name);
  if (stem.length < 2) return [];
  const grams = str => new Set(Array.from({length:str.length-1}, (_,i)=>str.slice(i,i+2)));
  const input = grams(stem);
  return items.filter(row=>row.id !== currentId).map(row => {
    const candidate = nameStem(row.name);
    if (candidate.length < 2) return {row,score:0};
    if (stem === candidate) return {row,score:2};
    if (Math.min(stem.length,candidate.length) >= 3 && Math.abs(stem.length-candidate.length) <= 1) {
      let left = 0;
      while (left < stem.length && stem[left] === candidate[left]) left++;
      let endA = stem.length, endB = candidate.length;
      while (endA > left && endB > left && stem[endA-1] === candidate[endB-1]) { endA--; endB--; }
      if (endA-left <= 1 && endB-left <= 1) return {row,score:1};
    }
    const other = grams(candidate);
    const common = [...input].filter(pair=>other.has(pair)).length;
    const score = stem.includes(candidate) || candidate.includes(stem) ? 1 : 2*common/(input.size+other.size);
    return {row,score};
  }).filter(item=>item.score>=0.45).sort((a,b)=>b.score-a.score || a.row.id-b.row.id).map(item=>item.row);
}

export async function supplierReport(params, metricColumns, pagination) {
  const { items } = await api('/suppliers');
  const selected = items.find(row => String(row.id) === params.supplierId);
  const groupKey = row => row.groupKey;
  const groups = new Map(items.map(row => [groupKey(row), row]));
  if (selected) groups.set(groupKey(selected), selected);
  const suppliers = [...groups.values()].map(row => ({id:row.id,label:row.name + ' · ' + (row.creditCode || row.branchName + ' · ' + row.code)}));
  const exportButton = has('business.export') ? linkBtn('经营数据导出','/api/excel/dashboard/export'+query(params),'','in') : '';
  const html = head('供应商统计','',selected ? linkBtn('进项发票',routeUrl('input-invoices',{supplierId:selected.id,branchId:params.branchId,projectId:params.projectId,dateFrom:params.dateFrom,dateTo:params.dateTo,status:'approved'})) + exportButton : '') + contractTabs('supplier-report') +
    '<form data-filter="supplier-report" class="filters">' + field('供应商',select('supplierId',suppliers,params.supplierId,'请选择供应商','required')) +
    (session.user.branchId == null ? field('分公司',select('branchId',session.options.branches,params.branchId,'全部分公司')) : '') +
    ['projectId','sector'].filter(key=>params[key]).map(key=>'<input type="hidden" name="'+key+'" value="'+escape(params[key])+'">').join('') +
    field('发生起始日',input('dateFrom',params.dateFrom,'type="date"')) + field('发生结束日',input('dateTo',params.dateTo,'type="date"')) +
    field('余额截止日',input('cutoff',params.cutoff,'type="date"')) + '<button type="submit" class="btn primary">查询</button>' +
    (selected ? linkBtn('查看该供应商全部项目',routeUrl('supplier-report',{supplierId:selected.id})) : '')+'</form>';
  if (!selected) return html + empty(items.length ? '请选择供应商查看合同、收票与付款。' : '暂无供应商档案。');
  const [report, payments] = await Promise.all([
    api('/dashboard'+query(params)),
    api('/ledger/payments'+query({...params,dateTo:params.dateTo || today(),status:'approved'}))
  ]);
  const {summary,contracts,period} = report;
  return html + '<section class="panel"><header class="panel-head"><h2>'+escape(selected.name)+'</h2><span>'+escape(selected.creditCode || selected.branchName)+' · '+summary.contractCount+' 份已复核合同</span></header>' +
    '<div class="kpi-line">'+[['对下合同额',summary.downstreamContract],['累计收票',summary.downstreamInvoice],['累计付款',summary.payments],['应付余额',summary.downstreamBalance],['期间收票',period.downstreamInvoice],['期间付款',period.payments]].map(([label,amount])=>'<span>'+label+'<strong>'+yuan(amount)+'</strong></span>').join('')+'</div></section>' +
    '<section class="panel"><header class="panel-head"><h2>分公司及项目合同明细</h2></header>' +
    table(metricColumns,contracts,'暂无符合条件的已复核合同')+'</section>' +
    '<section class="panel"><header class="panel-head"><h2>期间付款明细</h2><span>'+payments.total+' 笔</span></header>' +
    table([['付款日期',row=>date(row.date)],['流水号',row=>entryLink('payments',row.id,row.number)],
      ['分公司',row=>ordinary(row.branchName)],['项目',row=>entryLink('projects',row.projectId,row.projectName)],
      ['合同',row=>entryLink('contracts',row.contractId,row.contractNumber)],['实付金额',row=>money(row.amount),'amount']
    ],payments.items,'期间内暂无已复核付款')+pagination('supplier-report',params,payments)+'</section>';
}
