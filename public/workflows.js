import { api, session } from './client.js';
import { btn, empty, escape, field, head, input, linkBtn, panel, query, routeUrl, select, table, time } from './ui.js';
import { workflowInitiatorField, workflowKinds } from './workflow-fields.js?v=workflow-initiator-link';
import { workflowFormFields, readWorkflowForm, bindWorkflowFormFields } from './workflow-form-editor.js?v=workflow-initiator-link';

const statuses={pending:'审批中',approved:'已通过',returned:'已退回',withdrawn:'已撤回',rejected:'已驳回'};
const decisions={approve:'通过',return:'退回',withdraw:'撤回',resubmit:'重新提交',transfer:'转办',addsign:'加签',
  'auto-approve':'超时通过','auto-reject':'超时驳回'};
const catalog=()=>session.options.workflows ?? Object.entries(workflowKinds).map(([kind,info])=>({kind,name:info.label}));
const publishedTemplates=()=>catalog().filter(row=>row.published && !row.archived);
let catalogRequest = 0;
export const requestMenuNames=(archived=false)=>Object.fromEntries(catalog().filter(row=>archived || !row.archived)
  .map(row=>[row.kind,row.name]));
export async function refreshWorkflowCatalog() {
  const request = ++catalogRequest;
  const actorId = session.user?.id;
  const { workflows } = await api('/workflows/catalog');
  if (request !== catalogRequest || actorId !== session.user?.id ||
    JSON.stringify(workflows) === JSON.stringify(session.options.workflows)) return false;
  session.options.workflows = workflows;
  document.dispatchEvent(new Event('workflow-catalog-changed'));
  return true;
}
export function grantedWorkflowNames(user, action) {
  if (user?.organizationActive === false) return [];
  const grants = new Set(user?.workflowAccess?.[action]);
  return publishedTemplates().filter(({kind})=>grants.has(kind)).map(({kind,name})=>[kind,name]);
}
const approvalLabel=name=>name.endsWith('审批')?name:name+'审批';
export const workflowReviewNames=()=>Object.fromEntries(Object.entries(requestMenuNames(true)).map(([kind,name])=>['workflow-'+kind,approvalLabel(name)]));
export function workflowReviewMenuItems(user) {
  const items = grantedWorkflowNames(user,'approve');
  const canHandleArchived = user?.organizationActive !== false && catalog().some(row => row.published && row.archived &&
    user?.workflowAccess?.approve?.includes(row.kind));
  return items.length || canHandleArchived ? [['workflow','流程待办'], ...items.map(([kind,name])=>['workflow-'+kind,approvalLabel(name)])] : [];
}
const typeName=row=>row.workflowName ?? requestMenuNames(true)[row.kind] ?? row.kind;
const readStatus=value=>'<span class="badge '+(value==='pending'?'submitted':escape(value))+'">'+escape(statuses[value]??value)+'</span>';
const textarea=(name,value='',required=false,max=4000)=>'<textarea name="'+name+'" rows="3" maxlength="'+max+'"'+
  (required?' required':'')+'>'+escape(value)+'</textarea>';
const cancel=()=>btn('取消','data-action="close"');
const submit=(label,value='save',primary=true)=>'<button type="submit" value="'+value+'" class="btn'+(primary?' primary':'')+'"'+
  (['return','withdraw','transfer','addsign'].includes(value)?' formnovalidate':'')+'>'+escape(label)+'</button>';
const openButton=(id,label)=>btn(label,'data-workflow-open="'+Number(id)+'"','text small');
const timeColumn=['提交时间',row=>escape(time(row.createdAt))];

const publishedPermissionTypes = () => publishedTemplates().map(({kind,name}) => [kind,name]);

function workflowPermissionRows(types, access) {
  return types.map(([key,name])=>'<tr><th scope="row">'+escape(name)+'</th>'+
      ['apply','approve'].map(action=>'<td><input type="checkbox" name="workflow-'+action+'" value="'+escape(key)+
        '" aria-label="'+escape(name+(action==='apply'?' · 可申请':' · 可审批'))+'"'+
        (access?.[action]?.includes(key)?' checked':'')+'></td>').join('')+'</tr>').join('')+
    (types.length ? '' : '<tr><td colspan="3">暂无已发布流程</td></tr>');
}

export function workflowPermissionFields(access) {
  return '<fieldset class="permission-fieldset workflow-permissions"><legend>流程申请与审批权限</legend>'+
    '<table><thead><tr><th scope="col">流程类型</th><th scope="col">申请权限</th><th scope="col">审批权限</th></tr></thead>'+
    '<tbody data-workflow-permission-rows>'+workflowPermissionRows(publishedPermissionTypes(),access)+'</tbody></table>'+
    '<p class="secondary">审批人需要获得对应流程的审批权限。</p></fieldset>';
}

export function bindWorkflowPermissionFields(form, access) {
  const rows = form.querySelector('[data-workflow-permission-rows]');
  const dialog = form.closest('dialog');
  const grants = { apply: new Set(access?.apply), approve: new Set(access?.approve) };
  let rendered = JSON.stringify(publishedPermissionTypes());

  function selections() {
    for (const input of rows.querySelectorAll('input')) {
      const selected = grants[input.name.slice(9)];
      if (input.checked) selected.add(input.value);
      else selected.delete(input.value);
    }
    return { apply: [...grants.apply], approve: [...grants.approve] };
  }

  function refresh() {
    if (!dialog.open || !form.isConnected) return;
    const types = publishedPermissionTypes();
    const latest = JSON.stringify(types);
    if (rendered !== latest) {
      const focused = document.activeElement;
      rows.innerHTML = workflowPermissionRows(types, selections());
      [...rows.querySelectorAll('input')].find(input => input.name === focused?.name && input.value === focused?.value)?.focus();
      rendered = latest;
    }
  }

  document.addEventListener('workflow-catalog-changed', refresh);
  function close() {
    if (dialog.open && form.isConnected) return;
    document.removeEventListener('workflow-catalog-changed', refresh);
    dialog.removeEventListener('close', close);
  }
  dialog.addEventListener('close', close);
  return selections;
}

function pager(result,page,params) {
  if (result.page===1 && !result.hasNext) return '';
  const at=position=>routeUrl(page,{...params,page:position});
  return '<div class="button-group workflow-pagination">'+
    (result.page>1?linkBtn('上一页',at(result.page-1),'small'):'')+'<span>第 '+Number(result.page)+' 页</span>'+
    (result.hasNext?linkBtn('下一页',at(result.page+1),'small'):'')+'</div>';
}

export async function workflowApplicationsPage(kind,params,actions) {
  const result=await api('/workflows/applications/'+encodeURIComponent(kind)+query({page:params.page}));
  const canSubmit=result.canApply && result.configured;
  const notice=result.canApply?(result.configured?'':'当前模板尚未发布或已经停用。'):'当前账号不在该流程的发起范围内。';
  const rows=[['申请标题',row=>openButton(row.id,row.title)],['状态',row=>readStatus(row.status)],
    ['当前节点',row=>escape(row.status==='pending'?row.stepName??'—':'—')],timeColumn];
  return {
    html:head(result.definition.name,'',canSubmit?btn('新建申请','data-workflow-apply','primary','add'):'')+
      (notice?'<p class="notice">'+escape(notice)+'</p>':'')+panel('我的申请',table(rows,result.items,'暂无申请记录。')+
        pager(result,'approvals',{category:kind})),
    bind(root) {
      bindDetails(root,actions);
      root.querySelector('[data-workflow-apply]')?.addEventListener('click',()=>applicationModal(result,actions));
    },
  };
}

export async function workflowInboxPage(category,params,actions) {
  const kind=category?.startsWith('workflow-')?category.slice(9):null;
  const result=await api('/workflows/inbox'+query({kind,page:params.page}));
  const columns=[['申请标题',row=>openButton(row.id,row.title)],['流程类型',row=>escape(typeName(row))],
    ['申请人',row=>escape(row.applicantName)],['所属组织',row=>escape(row.organizationName??'集团')],
    ['待办节点',row=>escape(row.stepName??'—')],timeColumn,['操作',row=>openButton(row.id,'查看并审批')]];
  return {
    html:head(workflowReviewNames()[category]??'流程待办')+
      '<div class="workflow-queue">'+panel('流程申请待办',table(columns,result.items,'当前没有待审批的流程申请。')+
        pager(result,'workflow-inbox',{category:category??'workflow'}))+'</div>',
    bind(root) { bindDetails(root,actions); },
  };
}

function lookups(value) { return {organizations:value.organizations??[],accounts:value.accounts??[]}; }

async function readPayload(form,schema,uploads,initiator) {
  const formData=readWorkflowForm(form,schema,initiator);
  for (const input of form.querySelectorAll('[data-workflow-upload]')) {
    if (input.closest('[data-workflow-field]').hidden || input.disabled || !input.files.length) continue;
    const ids=[];
    for (const file of input.files) {
      if (!uploads.has(file)) {
        const data=new FormData();
        data.set('file',file);
        uploads.set(file,await api('/workflows/files',{method:'POST',data}));
      }
      ids.push(uploads.get(file).id);
    }
    formData[input.name]=ids;
  }
  return formData;
}

function applicationModal(result,{showModal,submitForm,closeDialog,render,flash},record=null) {
  const {kind,name,form:schema,selectable=[]}=result.definition;
  const clientKey=crypto.randomUUID(), uploads=new Map();
  const initiator=record ? {id:record.applicantId,name:record.applicantName} : session.user;
  const chooser=selectable.map(node=>field('选择审批人 · '+node.name,
    '<select name="chosen-'+escape(node.id)+'" multiple data-select-approvers data-node-id="'+escape(node.id)+'">'+
      (result.accounts??[]).filter(account=>account.approveKinds?.includes(node.grantKind??kind))
        .map(account=>'<option value="'+Number(account.id)+'"'+(record?.chosen?.[node.id]?.includes(account.id)?' selected':'')+'>'+
          escape(account.name+' · '+account.username)+'</option>').join('')+'</select>','full')).join('');
  const content='<div class="form-grid">'+field('申请标题',input('title',record?.title??'','required maxlength="120"'),'full')+
    workflowFormFields(schema,{...lookups(result),values:record?.formData,upload:true,initiator})+
    field(schema.reason??'申请说明',textarea('description',record?.description??'',true),'full')+chooser+'</div>';
  const form=showModal(name,content,cancel()+submit(record?'重新提交':'提交申请'));
  bindWorkflowFormFields(form,schema,()=>initiator);
  form.onsubmit=event=>submitForm(form,event,async values=>{
    const chosen=Object.fromEntries([...form.querySelectorAll('[data-select-approvers]')].map(node=>
      [node.dataset.nodeId,[...node.selectedOptions].map(option=>Number(option.value))]));
    const data={clientKey,title:values.get('title'),description:values.get('description'),chosen,
      formData:await readPayload(form,schema,uploads,initiator),lockVersion:record?.lockVersion};
    await api(record?'/workflows/requests/'+record.id+'/resubmit':'/workflows/applications/'+kind,{method:'POST',data});
    closeDialog();
    flash('申请已提交');
    await render();
  });
}

function bindDetails(root,actions) {
  for (const button of root.querySelectorAll('[data-workflow-open]')) {
    button.onclick=async ()=>{
      button.disabled=true;
      try {
        const record=await api('/workflows/requests/'+button.dataset.workflowOpen);
        if (button.isConnected) requestModal(record,actions);
      } catch (error) { if (button.isConnected) actions.flash(error.message); }
      finally { button.disabled=false; }
    };
  }
}

function filesMarkup(schema,values) {
  return (schema?.fields??[]).filter(field=>['file','image'].includes(field.type))
    .flatMap(field=>(values[field.key]??[]).filter(Number.isInteger).map((id,index)=>
      linkBtn(field.label+' '+(index+1),'/api/workflows/files/'+id,'small','in'))).join('');
}

function requestModal(record,actions,requestedNode=null) {
  const {showModal,submitForm,closeDialog,render,flash}=actions;
  const schema=record.formSchema??{fields:[]};
  const tasks=[...(record.tasks??[]),...(record.ccSignTasks??[])];
  const task=tasks.find(item=>item.nodeId===requestedNode)??tasks[0];
  const permission=task?.fieldPermissions??{};
  const actualFields=schema.fields.filter(item=>(!task?.visibleFields || task.visibleFields.includes(item.key)) && permission[item.key]!=='hidden' &&
    (record.formData[item.key]!==undefined || permission[item.key]==='edit' || ['title','note'].includes(item.type)));
  const keys=new Set(actualFields.map(item=>item.key));
  const visibleSchema={...schema,fields:actualFields.map(item=>item.showWhen && item.showWhen.field!==workflowInitiatorField.key &&
    !keys.has(item.showWhen.field)?{...item,showWhen:undefined}:item)};
  const initiator={id:record.applicantId,name:record.applicantName};
  const formFields=workflowFormFields(visibleSchema,{...lookups(record),values:record.formData,initiator,
    readonly:!task || task.copyOnly,upload:Boolean(task && !task.copyOnly),permissions:task?Object.fromEntries(actualFields.map(item=>
      [item.key,permission[item.key]??'read'])):{}});
  const history=record.history.length?'<section><h3>处理记录</h3><ol class="workflow-route">'+record.history.map(entry=>
    '<li><strong>'+escape(entry.actor+' · '+(decisions[entry.decision]??entry.decision))+'</strong> <time>'+escape(time(entry.at))+'</time>'+
    (entry.comment?'<p class="prewrap">'+escape(entry.comment)+'</p>':'')+'</li>').join('')+'</ol></section>':'';
  const candidateAccounts=(record.accounts??[]).filter(account=>account.id!==session.user.id && account.id!==record.applicantId &&
    account.approveKinds?.includes(task?.grantKind)).map(account=>({id:account.id,label:account.name+' · '+account.username}));
  const delegate=task?.allowTransfer || task?.allowCountersign;
  const attachments=filesMarkup({...schema,fields:schema.fields.filter(item=>permission[item.key]!=='hidden')},record.formData);
  const detail='<div class="stack"><div class="workflow-record-meta">'+readStatus(record.status)+'<span>'+
    escape(record.applicantName)+' · '+escape(record.organizationName??'集团')+' · '+escape(time(record.createdAt))+'</span></div>'+
    (tasks.length>1?field('处理待办',select('task',tasks.map(item=>({id:item.nodeId,label:item.name})),task.nodeId)):'')+
    '<div class="form-grid">'+formFields+'</div>'+(attachments?'<div class="button-group">'+attachments+'</div>':'')+
    '<div class="workflow-request-fields"><div class="full"><dt>'+escape(schema.reason??'申请说明')+
    '</dt><dd class="prewrap">'+escape(record.description)+'</dd></div></div>'+
    (record.steps.length?'<section><h3>审批节点</h3><p>'+escape(record.steps.join(' → '))+'</p></section>':'')+history+
    (task?.dueAt?'<p class="secondary">审批时限 '+escape(time(task.dueAt))+'</p>':'')+
    (record.canReview || record.canWithdraw || task?.copyOnly?field('处理意见',textarea('comment','',false,1000)):'')+
    (delegate?field('转办或加签人员',select('targetId',candidateAccounts,'','请选择')):'')+
    (task?.allowCountersign?field('加签位置',select('position',[{id:'after',label:'当前节点之后'},{id:'before',label:'当前节点之前'}],'after')):'')+'</div>';
  const controls=btn('关闭','data-action="close"')+
    (record.canResubmit?btn('修改并重新提交','data-resubmit','primary'):'')+(record.canWithdraw?submit('撤回申请','withdraw',false):'')+
    (task?.allowTransfer?submit('转办','transfer',false):'')+(task?.allowCountersign?submit('加签','addsign',false):'')+
    (!task?.copyOnly && (task?.allowReturn ?? record.canReturn)?submit('驳回或退回','return',false):'')+
    (record.canReview && !task?.copyOnly?submit('同意','approve'):'');
  const form=showModal(record.title,detail,controls);
  bindWorkflowFormFields(form,visibleSchema,()=>initiator);
  const uploads=new Map();
  form.elements.task?.addEventListener('change',()=>requestModal(record,actions,form.elements.task.value));
  form.querySelector('[data-resubmit]')?.addEventListener('click',()=>{
    applicationModal({definition:{kind:record.kind,name:typeName(record),form:schema,selectable:record.selectable},
      organizations:record.organizations,accounts:record.accounts},actions,record);
  });
  if (record.canReview || record.canWithdraw || task?.copyOnly) form.onsubmit=event=>submitForm(form,event,async (values,decision)=>{
    if (!decision) return;
    const body={decision,step:record.step,lockVersion:record.lockVersion,nodeId:task?.nodeId,comment:values.get('comment')??'',
      targetId:values.get('targetId'),position:values.get('position')};
    if (decision==='approve' && task && Object.values(permission).includes('edit')) {
      const data=await readPayload(form,visibleSchema,uploads,initiator);
      body.changes=Object.fromEntries(actualFields.filter(item=>permission[item.key]==='edit' && !item.calculation && !item.valueSource).flatMap(({ key, type })=>{
        const value=data[key]??'', previous=record.formData[key];
        if (type==='detail' && Array.isArray(value)) {
          const oldRows=previous??[];
          const unchanged=value.length===oldRows.length && value.every((row,index)=>
            row.category===oldRows[index].category && row.amount===oldRows[index].amount && row.description===oldRows[index].description);
          return unchanged ? [] : [[key,value]];
        }
        return JSON.stringify(value)===JSON.stringify(previous??'') ? [] : [[key,value]];
      }));
    }
    await api('/workflows/requests/'+record.id+'/decision',{method:'POST',data:body});
    closeDialog();
    flash('已'+decisions[decision]);
    await render();
  });
}

export async function workflowMessagePage(params,actions) {
  const page=await api('/workflows/messages'+query({page:params.page}));
  return {
    html:head('流程消息','',btn('全部标为已读','data-mark-workflow-read','small'))+
      panel('站内提醒',table([['消息',row=>openButton(row.requestId,row.message)],['状态',row=>row.readAt?'已读':'未读'],
        ['时间',row=>escape(time(row.createdAt))]],page.items,'暂无流程消息。')+pager(page,'workflow-messages',{})),
    bind(root) {
      bindDetails(root,actions);
      if (/^\d+$/.test(params.request ?? '')) {
        const marker=root.querySelector('[data-mark-workflow-read]');
        void api('/workflows/requests/'+params.request).then(record=>{
          if (marker?.isConnected) requestModal(record,actions);
        }).catch(error=>{ if (marker?.isConnected) actions.flash(error.message); });
      }
      root.querySelector('[data-mark-workflow-read]').onclick=async ()=>{
        try { await api('/workflows/messages/read',{method:'PUT',data:{}}); await actions.render(); }
        catch (error) { actions.flash(error.message); }
      };
    },
  };
}

export async function workflowDataPage(params, actions, { processed = false, tabs = '' } = {}) {
  const filter={kind:params.kind,status:params.status,q:params.q};
  const dataView=processed?{view:'processed'}:{};
  const page=await api('/workflows/data'+query({...filter,...dataView,page:params.page}));
  const route=processed?'workflow-inbox':'workflow-settings';
  const routeParams=processed?{category:'workflow-processed'}:{view:'logs'};
  const fields=field('流程',select('kind',Object.entries(requestMenuNames(true)).map(([id,label])=>({id,label})),params.kind,'全部流程'))+
    field('状态',select('status',Object.entries(statuses).map(([id,label])=>({id,label})),params.status,'全部状态'))+
    field('关键词',input('q',params.q??'','type="search" placeholder="申请标题或发起人" maxlength="120"'));
  const counts=page.counts.map(item=>'<span class="badge">'+escape(statuses[item.status])+' '+Number(item.count)+'</span>').join('');
  return {
    html:head(processed?'我已处理':'审批流程管理','',page.exportAllowed?linkBtn('导出 Excel','/api/workflows/data/export'+query({...filter,...dataView}),'','out'):'')+tabs+
      '<form class="panel filters" data-workflow-filter>'+fields+submit('查询')+'</form>'+
      (counts?'<div class="button-group workflow-queue">'+counts+'</div>':'')+
      panel('审批记录',table([['标题',row=>openButton(row.id,row.title)],['流程',row=>escape(typeName(row))],
        ['申请人',row=>escape(row.applicantName)],['所属组织',row=>escape(row.organizationName??'集团')],['状态',row=>readStatus(row.status)],timeColumn],
      page.items,'暂无符合条件的审批记录。')+pager(page,route,{...filter,...routeParams})),
    bind(root) {
      bindDetails(root,actions);
      root.querySelector('[data-workflow-filter]').onsubmit=event=>{
        event.preventDefault();
        actions.navigate(route+query({...Object.fromEntries(new FormData(event.target)),...routeParams}));
      };
    },
  };
}
