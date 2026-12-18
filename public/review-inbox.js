import { api } from './client.js';
import { btn, details, escape, head, linkBtn, money, ordinary, pair, query, routeUrl, table, time } from './ui.js';

const kindNames = { contracts:'合同复核',changes:'合同变更复核',invoices:'发票复核',payments:'收付款复核',
  tenders:'投标立项复核','library-proposals':'外部补件入库审核' };
const resultNames = { approved:'通过',returned:'退回',rejected:'退回' };
const reviewRoute = (category, params={}) => routeUrl('reviews', { category,...params });
const subject = row => pair(row.title,row.number === row.title ? '' : row.number);
const organization = row => pair(row.project_name ?? '—',row.branch_name);

function pagination(result, category, filters) {
  if (result.page === 1 && !result.hasNext) return '';
  return '<div class="pagination"><span>第 ' + result.page + ' 页</span><div class="button-group">' +
    (result.page > 1 ? linkBtn('上一页',reviewRoute(category,{...filters,page:result.page-1}),'small') : '') +
    (result.hasNext ? linkBtn('下一页',reviewRoute(category,{...filters,page:result.page+1}),'small') : '') +
    '</div></div>';
}

function pendingLink(row) {
  if (row.kind === 'tenders') return reviewRoute('tenders',{submissionId:row.id});
  if (row.kind === 'library-proposals') return reviewRoute(row.kind,{proposalId:row.id});
  return routeUrl(row.kind + '/' + row.id);
}

export async function pendingReviewsPage(params) {
  const filters = { branchId:params.branchId,projectId:params.projectId,sector:params.sector };
  const result = await api('/reviews/pending' + query({...filters,page:params.page}));
  return head('待复核') + '<section class="panel">' + table([
    ['业务类型',row=>ordinary(kindNames[row.kind])],['事项',subject],['所属项目 / 公司',organization],
    ['金额（元）',row=>row.amount == null ? '—' : money(row.amount),'amount'],
    ['提交时间',row=>time(row.updated_at)],['操作',row=>linkBtn('去复核',pendingLink(row),'text')],
  ],result.items,'当前没有待复核的记录。') + pagination(result,'pending',filters) + '</section>';
}

export async function completedReviewsPage(params, { showModal, render, flash }) {
  const archived = params.archived === '1';
  const filters = { archived:archived ? '1' : '' };
  const result = await api('/reviews/history' + query({...filters,page:params.page}));
  const tabs = '<nav class="tabs" aria-label="复核记录">' + [['','已复核'],['1','已归档']].map(([value,label]) =>
    '<a class="tab' + (value===filters.archived ? ' active" aria-current="page' : '') + '" href="' +
    escape(reviewRoute('reviewed',{archived:value})) + '">' + label + '</a>').join('') + '</nav>';
  const key = row => row.kind + '/' + row.id;
  const archiveLabel = archived ? '恢复' : '归档';
  return {
    html:head('已复核') + '<section class="panel">' + tabs + table([
      ['业务类型',row=>ordinary(kindNames[row.kind])],['事项',subject],['所属项目 / 公司',organization],
      ['复核结果',row=>'<span class="badge '+(row.result==='approved'?'approved':'returned')+'">'+resultNames[row.result]+'</span>'],
      ['复核时间',row=>time(row.occurred_at)],
      ...(archived ? [['归档时间',row=>time(row.archived_at)]] : []),
      ['操作',row=>'<div class="button-group">'+btn('详情','data-review-detail="'+escape(key(row))+'"','text small')+
        btn(archiveLabel,'data-review-archive="'+escape(key(row))+'"','small')+'</div>'],
    ],result.items,archived?'暂无已归档的复核记录。':'暂无已复核的记录。') + pagination(result,'reviewed',filters) + '</section>',
    bind(root) {
      for (const button of root.querySelectorAll('[data-review-detail]')) {
        button.onclick = () => {
          const row = result.items.find(item=>key(item)===button.dataset.reviewDetail);
          showModal('复核记录', details([
            ['业务类型',ordinary(kindNames[row.kind])],['事项',subject(row)],['所属项目 / 公司',organization(row)],
            ['复核结果',ordinary(resultNames[row.result])],['复核时间',time(row.occurred_at)],
            ['复核意见','<p class="prewrap">'+escape(row.reason || '—')+'</p>'],
          ]), (row.available ? linkBtn('查看台账记录',routeUrl(row.kind+'/'+row.record_id),'small') : '') +
            btn('关闭','data-action="close"','small'));
        };
      }
      for (const button of root.querySelectorAll('[data-review-archive]')) {
        button.onclick = async () => {
          button.disabled = true;
          try {
            await api('/reviews/history/'+button.dataset.reviewArchive+'/archive',{method:'PUT',data:{archived:!archived}});
            flash(archived?'复核记录已恢复':'复核记录已归档');
            await render();
          } catch (error) {
            flash(error.message);
          } finally {
            button.disabled = false;
          }
        };
      }
    },
  };
}
