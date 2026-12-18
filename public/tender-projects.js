import { api, has, session } from './client.js';
import { btn, date, details, errorBlock, escape, field, head, input, linkBtn, list, options, ordinary, pair, panel, query, routeUrl, select, table, time } from './ui.js';

const base = '/tenders';
const route = (view, params = {}) => routeUrl('tenders', { view, ...params });
const fileKinds = { bond:'保证金凭证',receipt:'递交回执',result:'结果文件' };
const batchStates = { submitted: '待审批', approved: '已通过', returned: '已退回', withdrawn: '已撤回' };
const projectReviewStates = { draft:'未提交', submitted:'待复核', approved:'复核通过', returned:'已退回', withdrawn:'已撤回',
  partial:'部分通过', deletion_pending:'待删除复核', deletion_returned:'删除复核退回' };
const submit = (label, value = '', primary = true, attributes = '') => '<button type="submit" class="btn' + (primary ? ' primary' : '') +
  '" value="' + escape(value) + '" '+attributes+'>' + escape(label) + '</button>';
const form = (path, method, revision, body) => '<form class="stack" data-tp-path="' + escape(path) + '" data-method="' + method +
  '" data-revision="' + (revision ?? '') + '">' + body + '<div data-error role="alert"></div></form>';
const grid = fields => '<div class="form-grid">' + fields.join('') + '</div>';
const fold = (title, body, expanded = false) => '<details class="panel tender-project-section"' + (expanded ? ' open' : '') +
  '><summary><strong>' + escape(title) + '</strong></summary><div class="tender-project-content">' + body + '</div></details>';
const localTime = value => value ? new Date(Date.parse(value) + 8 * 3600000).toISOString().slice(0,-1) : '';
const textArea = (name,value) => '<textarea name="' + name + '" maxlength="2000" rows="2">' + escape(value) + '</textarea>';
function selectedOption(items, value, label) {
  return value && !items.some(item => String(item.id) === String(value)) ? [...items,{ id:value,label:label + '（原记录）' }] : items;
}
function dictionaryField(key,label,items,item,placeholder,className) {
  const id = item[key+'Id'] ?? (item[key] ? 'legacy' : '');
  return field(label,select(key+'Id',selectedOption(items,id,item[key]),id,placeholder ?? '请选择'+label),className);
}
function pagination(view, result, params = {}) {
  const links = (result.page > 1 ? linkBtn('上一页',route(view,{ ...params,page:result.page-1 }),'small') : '') +
    (result.hasMore ? linkBtn('下一页',route(view,{ ...params,page:result.page+1 }),'small') : '');
  return links ? '<div class="pagination"><span>第 ' + Number(result.page) + ' 页</span><div class="button-group">' + links + '</div></div>' : '';
}
function reviewBadge(state) {
  const color = { deletion_pending:'submitted', deletion_returned:'returned', partial:'active' }[state] || state;
  return '<span class="badge '+escape(color)+'">'+escape(projectReviewStates[state])+'</span>';
}
function withdrawButton(pending) {
  return form('/reviews/'+pending.id+'/withdraw','POST',pending.revision,
    '<div>'+submit(pending.isDeletion?'撤回删除请求':'撤回复核','',false)+'</div>');
}
function deleteButton(p) {
  return btn(p.requiresDeletionReview?'申请删除':'删除',
    'data-tp-delete="'+p.id+'" data-revision="'+p.revision+'" data-name="'+escape(p.name)+'"'+
    (p.requiresDeletionReview?' data-review-deletion':''),'small'+(p.requiresDeletionReview?'':' danger'));
}
function people(staff, branchId, permission) {
  return staff.filter(person => branchId && (person.branchIds === null || person.branchIds.includes(Number(branchId))) && person[permission])
    .map(person => ({ id:person.id,label:person.name+' · '+(person.organizationName || '集团总部') }));
}
function withSavedPerson(items, id, name) {
  return id && !items.some(item => String(item.id) === String(id)) ?
    [...items,{ id,label:name+'（原记录，当前不可分派）' }] : items;
}
function staffField(label,key,staff,branchId,savedId,savedName,placeholder) {
  const permission = key === 'responsibleId' ? 'canLead' : 'canMake';
  const items = people(staff,branchId,permission);
  const selected = savedId ?? (permission === 'canLead' && items.some(item=>item.id===session.user.id) ? session.user.id : '');
  return field(label,select(key,withSavedPerson(items,savedId,savedName),selected,placeholder,
    'data-staff="'+permission+'" data-branch="'+escape(branchId)+'" data-saved-id="'+escape(savedId)+
    '" data-saved-name="'+escape(savedName)+'" data-placeholder="'+escape(placeholder)+'"'+(permission==='canLead'?' required':'')));
}
const scheduleField = (label,key,value) => field(label,input(key,localTime(value),'type="datetime-local" step="0.001"'));
function bondFields(l) {
  return field('是否需要投标保证金',select('bondRequired',[{id:'false',label:'否'},{id:'true',label:'是'}],String(l.bondRequired ?? false)))+
    '<div data-bond-fields'+(l.bondRequired?'':' hidden')+'>'+grid([
      field('保证金金额（元）',input('bondAmount',l.bondAmount,'type="number" min="0" max="99999999999999.99" step="0.01"')),
      field('保证金缴纳形式',input('bondMethod',l.bondMethod,'maxlength="160" placeholder="如银行转账、电子保函"')),
      scheduleField('保证金办理截止时间（北京时间）','bondDeadlineAt',l.bondDeadlineAt),
      field('需随标附保证金凭证',select('bondProofRequired',[{id:'false',label:'否'},{id:'true',label:'是'}],String(l.bondProofRequired ?? false))),
      field('保证金要求',textArea('bondTerms',l.bondTerms),'full'),
    ])+'</div>';
}
function projectForm(p,f) {
  const branchId=p.branchId ?? session.user.branchId;
  const basics = [
    field('项目名称',input('name',p.name,'required maxlength="160"'),'tender-wide-field'),
    field('投标状态',select('status',list(f.statuses),p.status || 'planned')),
    field('招标编号',input('tenderNumber',p.tenderNumber,'maxlength="160"')),
    dictionaryField('tenderer','招标人',f.options.tenderer,p,
      f.options.tenderer.length ? '从总包字典选择招标人' : '总包字典暂无启用单位','tender-wide-field'),
    field('投标单位',select('branchId',selectedOption(f.branches,p.branchId,p.branchName),branchId,'请选择投标单位','required')),
    staffField('投标负责人','responsibleId',f.items,branchId,p.responsibleId,p.responsibleName,'请选择负责人'),
    staffField('默认标书制作员','defaultMakerId',f.items,branchId,p.defaultMakerId,p.defaultMakerName,'按标包指定'),
  ];
  return form('/projects'+(p.id ? '/'+p.id : ''),p.id?'PUT':'POST',p.revision,
    '<div class="tender-project-basics">'+grid(basics)+'</div>'+
    '<section class="tender-project-block"><h3>默认投标设置</h3>'+grid([
      dictionaryField('platform','默认投标平台',f.options.platform,p),dictionaryField('computer','默认投标电脑',f.options.computer,p),
      scheduleField('默认投标截止时间（北京时间）','deadlineAt',p.deadlineAt),
      scheduleField('默认开标时间（北京时间）','openingAt',p.openingAt),
      ...(p.openingDate?[field('原项目开标日期',input('openingDate',p.openingDate,'type="date"'))]:[]),
    ])+'</section>'+(!p.id?'<section class="tender-project-block"><h3>标包与保证金</h3><div class="tender-lot-settings">'+
      field('标包设置',select('lotMode',[{id:'single',label:'单包 · 同时创建默认标包'},{id:'multiple',label:'多包 · 创建后分别录入'}],'single'))+
      '<div data-single-lot>'+grid([field('标包编号',input('singleNumber','','maxlength="120"')),
      field('标包名称',input('singleName','','maxlength="160" placeholder="默认标包"'))])+bondFields({})+'</div></div></section>':'')+
    '<div>'+submit(p.id?'保存项目信息':'创建投标立项')+'</div>');
}
function lotForm(l,p,f) {
  return form(l.id ? '/lots/'+l.id : '/projects/'+p.id+'/lots',l.id?'PUT':'POST',l.revision,
    grid([
      field('标包编号',input('number',l.number,'maxlength="120"')),
      field('标包名称',input('name',l.name,'required maxlength="160"')),
      staffField('标书制作员','makerId',f.items,p.branchId,l.makerOverrideId,l.makerName,
        p.defaultMakerName?'沿用项目 · '+p.defaultMakerName:'请选择制作员'),
      scheduleField('投标截止时间（留空沿用项目）','deadlineAt',l.deadlineOverrideAt),
      scheduleField('开标时间（留空沿用项目）','openingAt',l.openingOverrideAt),
      dictionaryField('platform','标包投标平台',f.options.platform,l,p.platform?'沿用项目 · '+p.platform:'沿用项目投标平台'),
      dictionaryField('computer','标包投标电脑',f.options.computer,l,p.computer?'沿用项目 · '+p.computer:'沿用项目投标电脑'),
    ])+bondFields(l)+'<div>'+submit(l.id?'保存标段信息':'添加标段')+'</div>');
}
function executionForm(l,p) {
  return form('/lots/'+l.id+'/outcome','POST',l.revision,grid([
    ...(l.bondRequired ? [
      field('保证金缴纳状态',select('bondStatus',list(p.bondStates).filter(x=>x.id!=='none'),l.bondStatus)),
      field('保证金凭证编号或留存位置',textArea('bondEvidence',l.bondEvidence)),
    ] : []),
    field('递交回执编号或留存位置',textArea('receipt',l.receipt)),
    field('投标结果',select('result',list(p.results),l.result)),
    field('结果说明',textArea('resultNotes',l.resultNotes),'full'),
  ])+'<div>'+submit('保存执行情况')+'</div>');
}
function lotDetails(l,p) {
  return details([
    ['标包编号',ordinary(l.number)],['制作员',ordinary(l.makerName)],['投标平台',ordinary(l.platform || p.platform)],['审批状态',ordinary(p.reviews[l.reviewStatus])],
    ['投标截止',time(l.deadlineAt)],['开标时间',time(l.openingAt)],['投标电脑',ordinary(l.computer || p.computer)],
    ['保证金',l.bondRequired?'需要缴纳':'无需缴纳'],
    ...(l.bondRequired ? [['金额（元）',ordinary(l.bondAmount)],['缴纳形式',ordinary(l.bondMethod)],['办理截止',time(l.bondDeadlineAt)],['保证金要求',ordinary(l.bondTerms)],
      ['需随标附凭证',l.bondProofRequired?'是':'否'],['缴纳状态',ordinary(p.bondStates[l.bondStatus])],['保证金凭证',ordinary(l.bondEvidence)]] : []),
    ['原件',l.files?.length?l.files.map(f=>linkBtn(fileKinds[f.kind]+' · '+f.name,'/api/tenders/lots/'+l.id+'/files/'+f.id,'small','out')).join(' '):'—'],
    ['递交回执',ordinary(l.receipt)],['投标结果',ordinary(p.results[l.result])],['结果说明',ordinary(l.resultNotes)],
    ...(l.reviewNote ? [['审批意见',ordinary(l.reviewNote)]] : []),
  ]);
}
function projectLots(p,f) {
  const cards=p.lots.map(l=> {
    let content=lotDetails(l,p);
    if (l.reviewStatus==='approved') {
      if (l.makerId===session.user.id || has('system.admin')) content+='<p>'+linkBtn('制作标书',route('make',{ lotId:l.id,projectId:p.id }),'small')+'</p>';
      if (!p.pendingReview) content+=fold('登记保证金、递交回执与结果',executionForm(l,p));
    }
    if (!p.pendingReview && l.reviewStatus!=='submitted') content+=fold('上传凭证或回执原件',form('/lots/'+l.id+'/files','POST',l.revision,grid([
      field('原件类型',select('kind',list(fileKinds).filter(k=>l.bondRequired||k.id!=='bond'))),
      field('文件（最多 20 MB）','<input type="file" name="file" required>'),
    ])+'<div>'+submit('上传原件')+'</div>'));
    if (!p.pendingReview && l.reviewStatus!=='submitted') content+=fold(l.reviewStatus==='approved'?'变更标段并重新报批':'编辑标段',lotForm(l,p,f));
    return fold(l.name+' · '+p.reviews[l.reviewStatus],content);
  }).join('');
  return cards+(p.pendingReview?'':fold('新增标段',lotForm({},p,f),!p.lots.length));
}
function batches(p) {
  let action='';
  if (p.pendingReview) action=withdrawButton(p.pendingReview);
  else {
    const candidates=p.lots.filter(l=>['draft','returned'].includes(l.reviewStatus));
    const initial=!p.lots.some(l=>l.reviewStatus==='approved');
    if (candidates.length) action=form('/projects/'+p.id+'/submit','POST',p.revision,'<fieldset><legend>本次报批标段</legend>'+
      candidates.map(l=>initial?'<p>'+escape(l.name)+'</p>':'<label class="check"><input type="checkbox" name="lotIds" value="'+l.id+'" checked> '+escape(l.name)+'</label>').join('')+
      '</fieldset><div>'+submit('提交立项审批')+'</div>');
  }
  const history=p.submissions.length ? table([
    ['提交时间',s=>time(s.submittedAt)],['复核类型',s=>s.isDeletion?'删除复核':'立项复核'],['提交人',s=>ordinary(s.submitterName)],
    ['报批标段 / 删除原因',s=>ordinary(s.isDeletion?s.requestReason:s.lotIds.map(id=>p.lots.find(l=>l.id===id)?.name).join('、'))],
    ['状态',s=>ordinary(batchStates[s.status])],['处理人',s=>ordinary(s.deciderName)],['处理时间',s=>time(s.decidedAt)],['意见',s=>ordinary(s.reason)],
  ],p.submissions) : '';
  return action || history ? panel('立项复核', (action?'<div class="panel-body">'+action+'</div>':'')+history) : '';
}
async function editor(id,page) {
  const [f,p]=await Promise.all([api(base+'/projects/staff'),id ? api(base+'/projects/'+Number(id)) : {}]);
  let archives='';
  if (p.id && (p.responsibleId===session.user.id || has('system.admin'))) {
    const records=await api(base+'/archives'+query({projectId:p.id,page}));
    archives=panel('项目标书存档',table([
      ['标书名称',item=>ordinary(item.title)],['标包',item=>ordinary(item.lotName)],['版本',item=>String(item.revision)],['定稿时间',item=>time(item.archivedAt)],
      ['下载',item=>linkBtn('Word','/api/tenders/archives/'+item.id+'/export','small')+
        (item.hasPdf?linkBtn('PDF','/api/tenders/archives/'+item.id+'/export?format=pdf','small'):'')],
    ],records.items,'暂无可查看的标书存档')+pagination('projects',records,{projectId:p.id}));
  }
  const management=p.id && !p.pendingReview ? deleteButton(p) : '';
  const info=p.pendingReview ? details([
    ['复核状态',reviewBadge(p.reviewStatus)],['投标状态',ordinary(f.statuses[p.status])],
    ['招标编号',ordinary(p.tenderNumber)],['招标人',ordinary(p.tenderer)],['投标单位',ordinary(p.branchName)],
    ['投标负责人',ordinary(p.responsibleName)],['默认标书制作员',ordinary(p.defaultMakerName)],
    ['默认投标平台',ordinary(p.platform)],['默认投标电脑',ordinary(p.computer)],
    ['投标截止时间',time(p.deadlineAt)],['开标时间',p.openingAt?time(p.openingAt):date(p.openingDate)],
  ]) : projectForm(p,f);
  return head(p.id?p.name:'新建投标立项',p.id?'创建人 · '+p.ownerName:'',linkBtn('返回立项列表',route('projects'))+management) +
    '<div class="stack">'+fold('项目信息',info,!p.id || !!p.pendingReview)+(p.id?projectLots(p,f)+batches(p)+archives:'')+'</div>';
}
async function queue(params) {
  if (!params.submissionId) {
    const result=await api(base+'/reviews'+query({page:params.page}));
    return head('投标立项复核')+panel('待复核项目',table([
      ['复核类型',s=>s.isDeletion?'删除复核':'立项复核'],
      ['项目名称',s=>ordinary(s.projectName)],['投标单位',s=>ordinary(s.branchName)],['标段数',s=>String(s.lotIds.length)],
      ['提交人',s=>ordinary(s.submitterName)],['提交时间',s=>time(s.submittedAt)],['操作',s=>linkBtn('查看并复核',route('review',{submissionId:s.id}),'small')],
    ],result.items,'暂无待复核的投标立项')+pagination('review',result));
  }
  const s=await api(base+'/reviews/'+Number(params.submissionId));
  return head(s.projectName,s.isDeletion?'删除立项复核':'投标立项复核',linkBtn('返回待复核项目',route('review'))) + '<div class="stack">'+
    panel('项目信息',details([['招标编号',ordinary(s.tenderNumber)],['招标人',ordinary(s.tenderer)],['投标单位',ordinary(s.branchName)],['创建人',ordinary(s.ownerName)],['负责人',ordinary(s.responsibleName)],
    ['投标平台',ordinary(s.platform)],['投标电脑',ordinary(s.computer)],['提交人',ordinary(s.submitterName)],['提交时间',time(s.submittedAt)],
    ...(s.isDeletion?[['删除原因',ordinary(s.requestReason)]]:[])]))+
    s.lots.map(l=>fold(l.name,lotDetails(l,s),!s.isDeletion)).join('')+
    panel('复核意见','<div class="panel-body">'+form('/reviews/'+s.id,'POST',s.revision,field('意见（退回时必填）',textArea('reason',''))+
      '<div class="button-group">'+submit(s.isDeletion?'通过并删除':'通过本次立项','approve',true,s.isDeletion?'data-confirm-deletion':'')+
      submit(s.isDeletion?'退回删除请求':'退回修改','return',false)+'</div>')+'</div>')+'</div>';
}
export async function tenderProjectsPage(view,params={}) {
  let content;
  if (view==='review') content=await queue(params);
  else if (params.projectId || params.new) content=await editor(params.projectId,params.page);
  else {
    const r=await api(base+'/projects'+query({page:params.page}));
    content=head('投标立项','',linkBtn('新建投标立项',route('projects',{new:1}),'primary','add'))+
      '<section class="panel tender-project-list"><header class="panel-head"><h2>项目列表</h2></header>'+table([
      ['项目 / 招标编号',p=>pair(p.name,p.tenderNumber),'tender-list-title'],
      ['投标单位 / 负责人',p=>pair(p.branchName,p.responsibleName),'tender-list-owner'],
      ['投标状态',p=>ordinary(r.statuses[p.status]),'tender-list-short'],
      ['复核状态',p=>reviewBadge(p.reviewStatus),'tender-list-review'],
      ['标段数',p=>String(p.lotCount),'tender-list-count'],
      ['投标平台 / 开标时间',p=>pair(p.platform,p.openingAt?time(p.openingAt):p.openingDate),'tender-list-schedule'],
      ['操作',p=>'<div class="tender-list-actions">'+linkBtn(p.pendingReview?'查看':'查看 / 编辑',route('projects',{projectId:p.id}),'small')+
        (p.pendingReview?withdrawButton(p.pendingReview):deleteButton(p))+'</div>','tender-list-operation'],
    ],r.items,'暂无投标立项')+pagination('projects',r)+'</section>';
  }
  return '<div data-tender-projects>'+content+'</div>';
}
export function bindTenderProjects(app,render,showModal,submitForm) {
  const root=app.querySelector('[data-tender-projects]');
  if (!root || root.dataset.bound) return;
  root.dataset.bound='1';
  root.addEventListener('click',event=>{
    const button=event.target.closest('[data-tp-delete]');
    if (!button) return;
    const {tpDelete:id,revision,name}=button.dataset;
    const needsReview=button.hasAttribute('data-review-deletion');
    const body='<p>项目：'+escape(name)+'</p>'+(needsReview ?
      field('删除原因（选填）',textArea('reason','')) : '<p>删除后，该立项将从项目列表移除。</p>');
    const dialog=showModal(needsReview?'提交删除复核':'删除投标立项',body,
      btn('取消','data-action="close"')+submit(needsReview?'提交删除复核':'确认删除'));
    dialog.onsubmit=event=>submitForm(dialog,event,async values=>{
      await api(base+'/projects/'+id+(needsReview?'/deletion-requests':''),{
        method:needsReview?'POST':'DELETE',data:{revision,reason:values.get('reason')},
      });
      dialog.closest('dialog').close();
      if (!needsReview && new URLSearchParams(location.hash.split('?')[1]).has('projectId')) location.hash=route('projects');
      else await render();
    });
  });
  let staffRequest;
  function refreshStaff(form) {
    if (staffRequest) return;
    staffRequest=api(base+'/projects/staff',{cache:'no-store'}).then(({items})=>{
      if (!root.isConnected) return;
      for (const control of root.querySelectorAll('select[data-staff]')) {
        const {branch,savedId,savedName,staff,placeholder}=control.dataset;
        const currentBranch=control.form.elements.branchId?.value ?? branch;
        const value=control.value;
        const available=people(items,currentBranch,staff);
        const choices=currentBranch===branch && value===savedId ? withSavedPerson(available,savedId,savedName) : available;
        const displayed=[{id:'',label:placeholder},...choices];
        if (control.options.length!==displayed.length || displayed.some((item,index)=>
          String(item.id)!==control.options[index].value || item.label!==control.options[index].textContent)) {
          control.innerHTML=options(choices,value,placeholder);
        }
      }
    }).catch(error=>{
      if (form.isConnected) form.querySelector('[data-error]').innerHTML=errorBlock('无法刷新可分派账号。'+error.message);
    }).finally(()=>{ staffRequest=undefined; });
  }
  for (const event of ['focusin','pointerdown']) root.addEventListener(event,event=>{
    if (event.target.matches('select[data-staff]')) refreshStaff(event.target.form);
  });
  root.addEventListener('change',event=>{
    if (event.target.name==='branchId') {
      const form=event.target.form;
      for (const control of form.querySelectorAll('select[data-staff]')) {
        control.innerHTML=options([],'',control.dataset.placeholder);
      }
      refreshStaff(form);
    }
    if (event.target.name==='lotMode') event.target.form.querySelector('[data-single-lot]').hidden=event.target.value!=='single';
    if (event.target.name==='bondRequired') event.target.form.querySelector('[data-bond-fields]').hidden=event.target.value!=='true';
  });
  root.addEventListener('submit',async event=>{
    const f=event.target;
    if (!f.dataset.tpPath) return;
    event.preventDefault();
    if (f.dataset.busy) return;
    const values=new FormData(f);
    const body=Object.fromEntries(values);
    const path=f.dataset.tpPath;
    const intent=event.submitter?.value;
    if (event.submitter?.hasAttribute('data-confirm-deletion') && !window.confirm('确认通过删除复核并移除此立项？')) return;
    const message=f.querySelector('[data-error]');
    message.textContent='';
    let endpoint=path;
    if (f.dataset.revision) body.revision=Number(f.dataset.revision);
    for (const key of ['bondRequired','bondProofRequired']) if (values.has(key)) body[key]=body[key]==='true';
    for (const key of ['deadlineAt','openingAt','bondDeadlineAt']) if (body[key]) body[key]+='+08:00';
    if (path==='/projects' && body.lotMode==='single') {
      body.singleLot={name:body.singleName,number:body.singleNumber};
      for (const key of ['bondRequired','bondProofRequired','bondAmount','bondMethod','bondDeadlineAt','bondTerms']) body.singleLot[key]=body[key];
    }
    if (path.endsWith('/submit') && f.querySelector('[name=lotIds]')) body.lotIds=values.getAll('lotIds');
    if (intent) endpoint+='/'+intent;
    f.dataset.busy='1';
    const buttons=[...f.querySelectorAll('button[type=submit]')];
    buttons.forEach(b=>b.disabled=true);
    try {
      const upload=values.has('file');
      if (upload) values.set('revision',String(body.revision));
      const saved=await api(base+endpoint,{ method:f.dataset.method,data:upload?values:body });
      if (!f.isConnected) return;
      if (path==='/projects') location.hash=route('projects',{projectId:saved.id});
      else if (intent==='approve'||intent==='return') location.hash=route('review');
      else await render();
    } catch(error) {
      message.innerHTML=errorBlock(error.message);
    } finally {
      delete f.dataset.busy;
      buttons.forEach(b=>b.disabled=false);
    }
  });
}
