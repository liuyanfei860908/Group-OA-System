import { api, has, session } from './client.js';
import { btn, escape, field, head, icon, input, linkBtn, list, panel, query, routeUrl, select, table } from './ui.js';

const base = '/tenders/library';
export const knowledgeGroups = [
  {id:'company',name:'内部资料库',items:{performance:'公司业绩',company:'公司资质',company_other:'其他'}},
  {id:'supplier',name:'外部资料库',items:{supplier_performance:'公司业绩',supplier:'公司资质',report:'检测报告'}},
];
const kinds = {
  performance:'公司业绩',company:'公司资质',company_other:'公司其他资料',
  supplier_performance:'供应商业绩',supplier:'供应商资质',report:'产品检测报告',
};
const supplierKind = kind => ['supplier','supplier_performance','report'].includes(kind);
export const knowledgeKind = value => Object.hasOwn(kinds,value) ? value : 'performance';
export function knowledgePath(kind) {
  const group=knowledgeGroups.find(entry=>Object.hasOwn(entry.items,kind));
  return group ? [group.name,group.items[kind]] : null;
}
const statuses = { draft: '草稿', published: '已发布', superseded: '已换版' };
const detailNames = {
  subtype: '资料类型', identifier: '证书或合同编号', issuer: '出具单位', category: '产品类别', model: '产品型号',
  project: '业绩项目', partyA: '签约甲方', partyB: '签约乙方', signedDate: '签约日期', amount: '合同金额（元）', description: '资料说明',
};
const detailFields = {
  performance: ['project','partyA','partyB','signedDate','amount','description'],
  company: ['subtype','identifier','description'],
  company_other: ['subtype','description'],
  supplier_performance: ['project','partyA','signedDate','amount','description'],
  supplier: ['subtype','identifier','issuer','description'],
  report: ['category','model','identifier','issuer','description'],
};
const performanceLabels = { project:'项目名称', description:'业绩内容说明' };
const certificateLabels = {title:'名称',identifier:'证书编号或统一社会信用代码',validFrom:'有效期起',validTo:'有效期止'};
const selectCertificatePrompt = '请选择原件，再点击「AI 辅助识别」或「重新识别」。';
const selectedCertificatePrompt = '已选择原件，可点击「AI 辅助识别」或「重新识别」。';
const certificateActions = '<div class="toolbar" data-certificate-actions hidden>'+
  btn('AI 辅助识别','data-certificate-ai aria-describedby="certificate-ai-note"','small')+
  btn('重新识别','data-certificate-retry','small')+'</div><small id="certificate-ai-note" hidden></small>';
const detailName = (kind,key) => (kind==='company' ? certificateLabels[key] :
  ['performance','supplier_performance'].includes(kind) ? performanceLabels[key] : null) || detailNames[key];
const versionUrl = item => base + '/' + item.recordId + '/versions/' + item.versionId;
const proofUpload = label => field(label,'<input type="file" name="files" multiple accept=".pdf,.png,.jpeg,.jpg"><small>' + batchHint + '</small>');
const batchHint = '支持 PDF、JPG 和 PNG，一次最多 5 份，单份最大 20 MB。';
const proposalUrl = id => '/api'+base+'/proposals/'+Number(id)+'/file';
const fileUrl = (id, draftId) => '/api' + base + '/files/' + Number(id) + query({draftId});
const command = (label, action, id = '', cls = 'small') => btn(label, 'data-lib="' + action + '" data-id="' + Number(id) + '"', cls);
const submit = label => '<button class="btn primary" type="submit">' + escape(label) + '</button>';
const validity = row => row.validFrom || row.validTo ? escape(row.validFrom || '不限') + ' 至 ' + escape(row.validTo || '长期') : row.kind==='performance' ? '—' : '长期';
const compactValidity = row => row.validFrom || row.validTo ? '<span class="library-date-range"><span>'+escape(row.validFrom || '不限')+
  '</span><span>至</span><span>'+escape(row.validTo || '长期')+'</span></span>' : '长期';
const scopeName = row => row.supplierName || row.branchName || '集团';
const kindSelect = value => field('资料库',select('kind',list(kinds),value,'全部资料库'));
const showError = (root,message) => {
  const box=root.querySelector('[data-lib-message]');
  box.textContent=message || '';
  box.hidden=!message;
};
const paging = result => '<div class="button-group">' + (result.page>1 ? command('上一页','page',result.page-1) : '') +
  (result.hasMore ? command('下一页','page',result.page+1) : '') + '</div>';

function modal(title, body) {
  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-label',title);
  dialog.innerHTML = '<header class="dialog-head"><h2>' + escape(title) + '</h2>' + command('关闭','close') +
    '</header><div class="dialog-body"><div data-lib-message role="status" class="form-error" hidden></div>' + body + '</div>';
  document.body.append(dialog);
  const close = () => dialog.close();
  window.addEventListener('hashchange',close);
  dialog.addEventListener('close',() => { window.removeEventListener('hashchange',close); dialog.remove(); },{once:true});
  dialog.querySelector('[data-lib="close"]').onclick=close;
  dialog.addEventListener('click',event=>{
    const proof=event.target.closest('[data-proof-url]');
    if (proof) previewTenderProof(proof.dataset.proofName,proof.dataset.proofUrl);
  });
  dialog.showModal();
  return dialog;
}

function previewButton(name,url) {
  return btn('预览','data-proof-name="'+escape(name)+'" data-proof-url="'+escape(url)+'"','small text');
}

export function previewTenderProof(name,url) {
  const preview=new URL(url,location.origin);
  preview.searchParams.set('preview','1');
  const src=escape(preview.pathname+preview.search);
  const buttons='<div class="button-group"><a class="btn small" href="'+src+'" target="_blank" rel="noopener">新窗口打开</a>'+
    linkBtn('下载原件',url,'small')+'</div>';
  const view=/[.](png|jpe?g)$/i.test(name) ?
    '<img width="100%" src="'+src+'" alt="'+escape(name)+'">' :
    '<iframe width="100%" height="580" src="'+src+'" title="'+escape(name)+'"></iframe>';
  modal(name,buttons+view);
}

function proofData(files,data) {
  if (!files.length) return data;
  if (files.length>5) throw new Error('一次最多导入 5 份原件。');
  const oversized=files.find(file=>file.size>20*1024*1024);
  if (oversized) throw new Error('「'+oversized.name+'」为 '+(oversized.size/1048576).toFixed(1)+' MB，超过单份 20 MB 上限。');
  const upload=new FormData();
  upload.set('metadata',JSON.stringify(data));
  for (const file of files) upload.append('files',file);
  return upload;
}

function draftData(form,data,includeFiles=true) {
  return proofData(includeFiles ? [...(form.elements.files?.files ?? [])] : [],data);
}

function certificatePreview(files,companyTypeId,signal,ai=false) {
  return api(base+'/certificate-preview',{method:'POST',data:proofData(files,{companyTypeId,ai}),signal});
}

function detailsHtml(item) {
  return (detailFields[item.kind] || []).filter(key=>item.details[key]).map(key=>
    '<div><dt>' + escape(detailName(item.kind,key)) + '</dt><dd>' + escape(item.details[key]) + '</dd></div>').join('');
}

function editForm(item, directory, contract, uploadLabel='导入原件') {
  const creating=!item.recordId;
  const performance=item.kind==='performance';
  const certificate=item.kind==='company';
  const branchChoices=directory.branches.filter(branch=>session.user.branchIds===null || session.user.branchIds.includes(branch.id));
  const branchId=contract?.branchId ?? item.branchId ?? session.user.branchId;
  const branchName=item.branchName ?? branchChoices.find(branch=>branch.id===branchId)?.name ?? '';
  const branchField=creating ? field('归属单位',select('branchId',branchChoices,branchId,
    performance ? '请选择签约分公司' : '集团',contract?.branchId ? 'disabled' : performance ? 'required' : ''))
    : performance ? field('归属单位',input('branchName',branchName,'readonly')) : '';
  const detailField=key=>{
    const label=detailName(item.kind,key);
    const locked=(contract || item.contractId) && ['project','partyA','signedDate','amount'].includes(key);
    if (key==='description') return field(label,'<textarea name="description" rows="3" maxlength="2000">'+
      escape(item.details?.description)+'</textarea>',performance || certificate ? 'full' : '');
    if (key==='subtype' && certificate) {
      const options=[...directory.companyTypes];
      if (item.companyTypeId && !options.some(type=>type.id===item.companyTypeId)) {
        options.push({id:item.companyTypeId,label:(item.details?.subtype || '原资料类型')+'（历史类型）'});
      }
      const hint=!item.companyTypeId && item.details?.subtype ? '原资料类型：'+item.details.subtype : '请选择资料类型';
      return field(label,select('companyTypeId',options,item.companyTypeId,hint));
    }
    if (key==='partyB') return field(label,input(key,contract?.partyB ?? (item.contractId ? item.details?.partyB : branchName),
      'readonly placeholder="选择归属单位后自动带出"'));
    return field(label,input(key,item.details?.[key],(locked ? 'readonly ' : '')+
      (key==='signedDate' ? 'type="date"' : key==='amount' ? 'type="number" min="0" step="0.01"' : 'maxlength="200"')+
      (item.kind==='report' && ['category','model'].includes(key) ? ' required' : '')));
  };
  const grid=field(performance ? '业绩名称' : '名称',input('title',item.title,'required maxlength="180"'),performance ? 'full' : '')+
    branchField+(performance ? detailField('partyB') : '')+
    (creating && supplierKind(item.kind) ? field('供应商档案',select('supplierId',directory.suppliers,null,'请选择供应商','required')) : '')+
    detailFields[item.kind].filter(key=>key!=='partyB' && !(certificate && key==='description')).map(detailField).join('')+
    (performance ? '' : field('有效期起',input('validFrom',item.validFrom,'type="date"'))+
      field('有效期止',input('validTo',item.validTo,'type="date"')))+(certificate ? detailField('description') : '');
  const recognition=certificate && creating ?
    '<div class="stack">'+proofUpload(uploadLabel)+'<small data-certificate-status role="status">'+selectCertificatePrompt+'</small>'+
    certificateActions+'</div>' : '';
  return '<form data-lib-edit class="stack'+(performance || certificate ? ' performance-editor':'')+'">'+
    recognition+(item.recognitionNote ? '<p class="muted" role="status">'+escape(item.recognitionNote)+'</p>' : '')+
    '<div class="form-grid">'+grid+'</div>'+
    (creating && has('tender.sensitive') ? '<label class="check"><input type="checkbox" name="sensitive"> 敏感原件（含身份证明）</label>' : '')+
    (contract?.proofCount ? '<label><input type="checkbox" name="copyContractProofs" checked> 同时归集台账中的 '+Number(contract.proofCount)+' 份 PDF 或图片原件</label>' : '')+
    (creating && !certificate ? proofUpload(uploadLabel) : '')+
    '<div class="performance-actions">'+submit(creating ? '保存并查看原件' : '保存资料信息')+'</div></form>';
}

function bindCertificateRecognition(dialog,form) {
  const status=form.querySelector('[data-certificate-status]');
  if (!status) return;
  const upload=form.elements.files;
  const submitButton=form.querySelector('[type="submit"]');
  const retry=form.querySelector('[data-certificate-retry]');
  const aiButton=form.querySelector('[data-certificate-ai]');
  const actions=form.querySelector('[data-certificate-actions]');
  const note=form.querySelector('#certificate-ai-note');
  const sensitive=form.elements.sensitive;
  const autoValues=new Map();
  let current;
  let busy=false;
  let recognizingWithAi=false;
  function updateActions() {
    actions.hidden=note.hidden=!upload.files.length;
    aiButton.disabled=busy || Boolean(sensitive?.checked);
    retry.disabled=busy;
    note.textContent=sensitive?.checked ? '敏感原件仅支持本地识别。' :
      '点击「AI 辅助识别」会将所选图片或 PDF 前 3 页发送给 DeepSeek，识别名称、证书编号或统一社会信用代码、有效期起止。';
  }
  async function recognize(ai=false) {
    if (!upload.files.length || submitButton.disabled || (ai && sensitive?.checked)) return;
    const request=new AbortController();
    current=request;
    busy=submitButton.disabled=true;
    recognizingWithAi=ai;
    updateActions();
    try {
      status.textContent=ai ? 'AI 正在识别证书信息…' : '正在识别证书信息…';
      const files=[...upload.files];
      const type=form.elements.companyTypeId.value;
      const detect=()=>certificatePreview(files,type,request.signal,ai);
      const {fields,uncertain,unreadable,longTerm}=await detect().catch(async error=>{
        if (error.status!==429 || request.signal.aborted) throw error;
        await new Promise(resolve=>setTimeout(resolve,700));
        if (request.signal.aborted) return {};
        return detect();
      });
      if (request.signal.aborted) return;
      const found=[];
      for (const [name,value] of Object.entries(fields)) {
        const input=form.elements[name];
        if (!input || (input.value && input.value!==autoValues.get(name))) continue;
        input.value=value;
        autoValues.set(name,value);
        found.push(certificateLabels[name]);
      }
      const summary=found.length ? (ai ? 'AI 已带入' : '已带入')+found.join('、')+'，请对照原件核对。' :
        Object.keys(fields).length ? '已保留手动填写的信息。' :
        ai ? 'AI 未识别到明确字段，请核对原件后手动填写。' : '未识别到明确字段，可尝试 AI 辅助识别或手动填写。';
      const missing=ai && Object.keys(fields).length ? Object.keys(certificateLabels)
        .filter(name=>!form.elements[name].value && !uncertain.includes(name) && !(longTerm && name==='validTo'))
        .map(name=>certificateLabels[name]) : [];
      status.textContent=summary+
        (longTerm ? ' 原件标注长期有效。'+(form.elements.validTo.value ? '请核对已填写的有效期止。' : '有效期止留空。') : '')+
        (missing.length ? ' 请核对留空字段（'+missing.join('、')+'）。' : '')+
        (uncertain.length ? ' '+uncertain.map(name=>certificateLabels[name]).join('、')+'有多处不同结果，请手动填写。' : '')+
        (unreadable ? ' '+unreadable+' 份文件未能读取，请核对原件。' : '');
    } catch(error) {
      if (!request.signal.aborted) {
        status.textContent=error.message+' 可重新识别或手动填写。';
      }
    } finally {
      if (current===request && !request.signal.aborted) {
        busy=submitButton.disabled=false;
        updateActions();
      }
    }
  }
  upload.onchange=()=>{
    current?.abort();
    if (busy) busy=submitButton.disabled=false;
    for (const [name,value] of autoValues) if (form.elements[name].value===value) form.elements[name].value='';
    autoValues.clear();
    status.textContent=upload.files.length ? selectedCertificatePrompt : selectCertificatePrompt;
    updateActions();
  };
  form.addEventListener('input',event=>autoValues.delete(event.target.name));
  sensitive?.addEventListener('change',()=>{
    if (sensitive.checked && busy && recognizingWithAi) {
      current.abort();
      busy=submitButton.disabled=false;
      status.textContent='敏感原件仅支持本地识别。';
    }
    updateActions();
  });
  retry.onclick=()=>recognize();
  aiButton.onclick=()=>recognize(true);
  dialog.addEventListener('close',()=>current?.abort(),{once:true});
}

function editor(item,directory,refresh,contract) {
  const dialog=modal((item.recordId ? '编辑' : '新增')+kinds[item.kind],editForm(item,directory,contract));
  const form=dialog.querySelector('form');
  bindCertificateRecognition(dialog,form);
  if (item.kind==='performance' && !contract && form.elements.branchId) {
    form.elements.branchId.onchange=()=>{
      const branch=directory.branches.find(unit=>String(unit.id)===form.elements.branchId.value);
      form.elements.partyB.value=branch?.name ?? '';
    };
  }
  form.onsubmit=async event=>{
    event.preventDefault();
    const button=form.querySelector('[type="submit"]');
    if (button.disabled) return;
    button.disabled=true;
    try {
      const data=Object.fromEntries(new FormData(form));
      const details=Object.fromEntries(detailFields[item.kind].map(key=>[key,data[key] || '']));
      delete data.files;
      const saved=await api(item.recordId ? versionUrl(item) : base,{
        method:item.recordId ? 'PUT' : 'POST',data:draftData(form,{...data,kind:item.kind,contractId:contract?.id,copyContractProofs:form.elements.copyContractProofs?.checked===true,
          sensitive:form.elements.sensitive?.checked===true,branchId:contract?.branchId ?? data.branchId,details}),
      });
      await showVersion(item.recordId ? item : saved,directory,refresh,dialog);
    } catch(error) { showError(dialog,error.message); } finally { button.disabled=false; }
  };
}

async function showVersion(ref,directory,refresh,previous) {
  const item=await api(versionUrl(ref));
  previous?.close();
  manageVersion(item,directory,refresh);
  await refresh();
}

function manageVersion(item,directory,refresh) {
  const draft=item.status==='draft';
  const certificate=item.kind==='company';
  const version='第 '+Number(item.number)+' 版';
  const status=statuses[item.status];
  const versionActions='<div class="button-group">'+
    (draft ? command('编辑资料信息','edit')+(item.contractId ? command('从合同台账导入证明','import') : '')+
      command('发布此版','publish','','small primary') : item.status==='published' ? command('建立新版本','revise') : '')+'</div>';
  const grantsPanel=!supplierKind(item.kind) ? '<details><summary>跨分公司引用授权</summary><form data-lib-grants class="stack">'+
    directory.branches.filter(branch=>branch.id!==item.branchId).map(branch=>'<label><input type="checkbox" name="branches" value="'+
      branch.id+'"'+(item.grants.includes(branch.id) ? ' checked' : '')+'> '+escape(branch.name)+'</label>').join('')+
    submit('保存授权')+'</form></details>' : '';
  const supplemental=(draft ? field('导入补充原件','<input type="file" multiple data-lib-upload accept=".pdf,.png,.jpeg,.jpg"><small>可以多选 PDF、JPG 或 PNG，单份最大 20 MB。更换原件时可先导入新文件，再移除旧文件。</small>') : '')+
    (draft && certificate ? '<p class="muted" data-lib-cert-summary role="status" hidden></p>'+certificateActions : '');
  const content=certificate ?
    '<dl class="details certificate-profile">'+[
      ['归属单位',scopeName(item),'certificate-owner'],['资料类型',item.details.subtype],
      ['证书编号或统一社会信用代码',item.details.identifier,'certificate-identifier'],['有效期起',item.validFrom],['有效期止',item.validTo],
      ...(item.details.description ? [['资料说明',item.details.description,'certificate-description']] : []),
    ].map(([label,value,cls=''])=>'<div class="'+cls+'"><dt>'+label+'</dt><dd>'+escape(value || '—')+'</dd></div>').join('')+
    '</dl><section class="certificate-files"><h3>原件</h3><div data-lib-proofs></div>'+supplemental+'</section>'+
    '<div class="certificate-version-footer">'+grantsPanel+versionActions+'</div>' :
    '<p>'+escape(scopeName(item))+' · '+version+' · '+status+(item.sensitive ? ' · 敏感原件' : '')+
    '</p><dl class="details">'+detailsHtml(item)+'</dl><div data-lib-proofs></div>'+versionActions+supplemental+grantsPanel;
  const dialog=modal(item.title,content);
  if (certificate) {
    dialog.classList.add('certificate-version');
    const heading=dialog.querySelector('.dialog-head h2');
    const meta=document.createElement('div');
    meta.className='certificate-version-meta';
    meta.innerHTML='<span>'+version+'</span><span class="badge'+(item.status==='published' ? ' active' : '')+'">'+status+'</span>'+
      (item.sensitive ? '<span class="badge">敏感原件</span>' : '');
    const group=document.createElement('div');
    heading.before(group);
    group.append(heading,meta);
  }
  const proofs=dialog.querySelector('[data-lib-proofs]');
  function renderProofs() {
    const fileActions=file=>'<div class="button-group">'+previewButton(file.name,fileUrl(file.id))+
      linkBtn('下载',fileUrl(file.id),'small text')+(draft ? command('移除','remove',file.id) : '')+'</div>';
    proofs.innerHTML=certificate ? (item.files.length ? '<ul class="certificate-file-list">'+item.files.map(file=>
      '<li><span class="certificate-file-name">'+icon('file')+'<span>'+escape(file.name)+'</span></span>'+fileActions(file)+'</li>').join('')+'</ul>' :
      '<p class="certificate-files-empty">尚无原件</p>') : table([['原件',file=>escape(file.name)],['操作',fileActions]],item.files,'尚无原件');
  }
  renderProofs();
  let busy=false;
  let imported=[];
  const feedback=dialog.querySelector('[data-lib-cert-summary]');
  const actions=dialog.querySelector('[data-certificate-actions]');
  const aiButton=dialog.querySelector('[data-certificate-ai]');
  const retry=dialog.querySelector('[data-certificate-retry]');
  const note=dialog.querySelector('#certificate-ai-note');
  function updateImportRecognition() {
    if (!feedback) return;
    feedback.hidden=actions.hidden=note.hidden=!imported.length;
    aiButton.disabled=busy || Boolean(item.sensitive);
    retry.disabled=busy;
    note.textContent=item.sensitive ? '敏感原件仅支持本地识别。' :
      '点击「AI 辅助识别」会将这批补充原件的图片或 PDF 前 3 页发送给 DeepSeek 识别编号和有效期。';
  }
  async function work(task) {
    if (busy) return;
    busy=true;
    updateImportRecognition();
    dialog.setAttribute('aria-busy','true');
    try { showError(dialog,''); await task(); }
    catch(error) { showError(dialog,error.message); }
    finally { busy=false; updateImportRecognition(); dialog.removeAttribute('aria-busy'); }
  }
  dialog.addEventListener('click',event=>{
    const target=event.target.closest('[data-lib]');
    if (!target || busy) return;
    const action=target.dataset.lib;
    if (action==='edit') { dialog.close(); return editor(item,directory,refresh); }
    if (!['import','publish','revise','remove'].includes(action)) return;
    void work(async ()=>{
      if (action==='remove') {
        await api(versionUrl(item)+'/files/'+target.dataset.id,{method:'DELETE'});
        const id=Number(target.dataset.id);
        item.files=item.files.filter(file=>file.id!==id);
        imported=imported.filter(file=>file.id!==id);
        updateImportRecognition();
        renderProofs(); await refresh(); return;
      }
      if (action==='publish' && !window.confirm('发布此版后，制作员可按授权引用，之前的发布版本将换版。确定发布？')) return;
      const saved=await api(action==='revise' ? base+'/'+item.recordId+'/versions' : versionUrl(item)+'/'+action,{method:'POST'});
      await showVersion({...item,versionId:saved.versionId ?? item.versionId},directory,refresh,dialog);
    });
  });
  const upload=dialog.querySelector('[data-lib-upload]');
  if (upload) upload.onchange=()=>void work(async ()=>{
    imported=[];
    updateImportRecognition();
    upload.disabled=true;
    try {
      for (const file of upload.files) {
        const data=new FormData();
        data.set('file',file);
        const saved=await api(versionUrl(item)+'/files',{method:'POST',data});
        const {id}=saved;
        if (!item.files.some(entry=>entry.id===id)) item.files.push(saved);
        if (feedback) imported.push({id,file});
        renderProofs();
      }
    } finally {
      upload.value=''; upload.disabled=false;
      updateImportRecognition();
      if (imported.length) feedback.textContent='补充原件已保存，可点击「AI 辅助识别」或「重新识别」。';
      await refresh();
    }
  });
  if (feedback) {
    const cancel=new AbortController();
    dialog.addEventListener('close',()=>cancel.abort(),{once:true});
    const recognize=ai=>void work(async ()=>{
      if (!imported.length || (ai && item.sensitive)) return;
      upload.disabled=true;
      feedback.textContent=ai ? 'AI 正在识别编号和有效期…' : '正在识别编号和有效期…';
      const candidates={identifier:new Set(),validFrom:new Set(),validTo:new Set()};
      const conflicts=new Set();
      let longTerm=false;
      try {
        const files=imported.map(entry=>entry.file);
        for (let start=0;start<files.length;start+=5) {
          const result=await certificatePreview(files.slice(start,start+5),item.companyTypeId,cancel.signal,ai);
          if (!dialog.open) return;
          longTerm ||= result.longTerm===true;
          for (const [key,values] of Object.entries(candidates)) {
            if (result.fields[key]) values.add(result.fields[key]);
            if (result.uncertain.includes(key)) conflicts.add(key);
          }
        }
      } catch(error) {
        if (dialog.open) feedback.textContent=error.message+' 可重试或在「编辑资料信息」手动填写。';
        return;
      } finally {
        upload.disabled=false;
      }
      if (longTerm && candidates.validTo.size) conflicts.add('validTo');
      const stored={identifier:item.details.identifier,validFrom:item.validFrom,validTo:item.validTo};
      const found={};
      const notes=[];
      const label=key=>key==='identifier' ? '编号' : certificateLabels[key];
      let matched=false;
      for (const [key,values] of Object.entries(candidates)) {
        if (conflicts.has(key) || values.size>1) {
          notes.push(label(key)+'有多处不同结果，请对照原件核对。');
          continue;
        }
        const [value]=values;
        if (!value) continue;
        if (!stored[key]) found[key]=value;
        else if (stored[key]!==value) notes.push('识别到的'+label(key)+'为 '+value+'，请核对现有记录。');
        else matched=true;
      }
      const from=found.validFrom || stored.validFrom;
      const to=found.validTo || stored.validTo;
      if (from && to && from>to) {
        delete found.validFrom;
        delete found.validTo;
        notes.push('有效期起止顺序异常，请核对原件。');
      }
      if (longTerm && !conflicts.has('validTo')) notes.push('原件标注长期有效。'+
        (stored.validTo ? '请核对现有的有效期止。' : '有效期止留空。'));
      const recognized=Object.keys(found);
      if (!recognized.length) {
        feedback.textContent=notes.join(' ') || (matched ? '识别结果与现有记录一致。' : '未识别到明确编号或有效期，可在「编辑资料信息」手动填写。');
      } else {
        const {identifier,...dates}=found;
        dialog.close();
        editor({...item,...dates,details:{...item.details,identifier:identifier || stored.identifier},
          recognitionNote:['已从补充原件带入'+recognized.map(label).join('、')+'，请核对后保存。',...notes].join(' ')},directory,refresh);
      }
    });
    retry.onclick=()=>recognize(false);
    aiButton.onclick=()=>recognize(true);
  }
  const grants=dialog.querySelector('[data-lib-grants]');
  if (grants) grants.onsubmit=event=>{
    event.preventDefault();
    void work(async ()=>{
      await api(base+'/'+item.recordId+'/grants',{method:'PUT',data:{branches:new FormData(grants).getAll('branches')}});
      await refresh(); dialog.close();
    });
  };
}

function bindSearch(form, run) {
  let timer;
  form.oninput = event => {
    clearTimeout(timer);
    if (!event.isComposing) timer = setTimeout(() => {
      if (form.isConnected) form.requestSubmit();
    },300);
  };
  form.onsubmit = event => {
    event.preventDefault();
    clearTimeout(timer);
    run();
  };
}

export function tenderLibraryPage(kind) {
  const group=knowledgeGroups.find(entry=>Object.hasOwn(entry.items,kind));
  const tabs=Object.entries(group.items).map(([key,label])=>
    '<a class="tab'+(key===kind ? ' active" aria-current="page' : '')+'" href="'+
    escape(routeUrl('tenders',{view:'library',kind:key}))+'">'+escape(label)+'</a>').join('');
  return head(group.name)+'<nav class="tabs" aria-label="资料分类">'+tabs+'</nav>'+'<div data-tender-library="'+escape(kind)+'" class="stack">'+panel('资料档案',
    '<div class="panel-body tender-library-tools"><form class="tender-library-search library-category-search" data-lib-search>'+
    field('关键词',input('q','','type="search" maxlength="160" placeholder="名称、单位、编号或型号，多个关键词用空格分隔"'))+submit('查询')+'</form>'+
    '<div data-lib-message role="status" class="form-error" hidden></div></div><div data-lib-list></div>',
    '<div class="button-group">'+
    btn('新增'+kinds[kind],'data-create-kind="'+kind+'"','small primary','add')+
    (kind==='performance' ? command('从已复核对上合同归集业绩','contracts') : '')+
    command('外部补件入库审核','proposals')+'</div>')+'</div>';
}

export async function bindTenderLibrary(root=document) {
  const region=root.matches?.('[data-tender-library]') ? root : root.querySelector('[data-tender-library]');
  if (!region || region.dataset.bound) return;
  region.dataset.bound='1';
  const kind=region.dataset.tenderLibrary;
  const filters=region.querySelector('[data-lib-search]');
  const container=region.querySelector('[data-lib-list]');
  const performance=kind==='performance';
  const certificate=kind==='company';
  const compact=performance || certificate;
  if (compact) container.classList.add('library-compact-list');
  const setupButtons=[...region.querySelectorAll('[data-create-kind],[data-lib="contracts"],[data-lib="proposals"]')];
  setupButtons.forEach(button=>{button.disabled=true;});
  let directory,rows=[],page=1,serial=0;
  async function refresh() {
    const request=++serial;
    const result=await api(base+query({...Object.fromEntries(new FormData(filters)),kind,page}));
    if (request!==serial) return;
    rows=result.items;
    showError(region,'');
    const columns=[['资料',item=>escape(item.title)+(item.sensitive ? '<small class="secondary">敏感原件</small>' : ''),'library-record-title'],
      [supplierKind(kind) ? '供应商' : '归属单位',item=>escape(scopeName(item)),'library-record-owner'],
      ['版本',item=>compact ? '<span class="library-version-number">第 '+Number(item.number)+' 版</span><span class="badge'+
        (item.status==='published' ? ' active' : '')+'">'+statuses[item.status]+'</span>' : '第 '+Number(item.number)+' 版 · '+statuses[item.status],
      'library-record-version']];
    if (!performance || rows.some(item=>item.validFrom || item.validTo)) columns.push(['有效期',certificate ? compactValidity : validity,'library-record-validity']);
    columns.push(['原件',item=>String(item.files.length),'library-record-count'],
      ['操作',item=>'<div class="button-group">'+command('查看','open',item.versionId,compact ? 'small text' : 'small')+
        command('删除','delete-record',item.versionId,'small danger')+'</div>','library-record-actions']);
    container.innerHTML=table(columns,rows,'暂无符合条件的资料')+paging(result);
  }
  bindSearch(filters,()=>{page=1;void refresh().catch(error=>showError(region,error.message));});
  region.onclick=event=>{
    const target=event.target.closest('button');
    if (!target || !directory) return;
    if (target.dataset.createKind) return editor({kind:target.dataset.createKind,details:{}},directory,refresh);
    if (target.dataset.lib==='delete-record') {
      const item=rows.find(row=>row.versionId===Number(target.dataset.id));
      if (!item || target.disabled || !window.confirm('确定删除「'+item.title+'」及其所有版本？制作时将无法再选用此资料，已经引用的原件会保留。')) return;
      target.disabled=true;
      void api(base+'/'+item.recordId,{method:'DELETE'}).then(refresh)
        .catch(error=>showError(region,error.message)).finally(()=>{target.disabled=false;});
      return;
    }
    if (target.dataset.lib==='open') return manageVersion(rows.find(item=>item.versionId===Number(target.dataset.id)),directory,refresh);
    if (target.dataset.lib==='page') {page=Number(target.dataset.id);void refresh().catch(error=>showError(region,error.message));}
    if (target.dataset.lib==='contracts') void browseContracts(directory,refresh);
    if (target.dataset.lib==='proposals') void reviewProposals(directory,refresh);
  };
  try { [directory]=await Promise.all([api(base+'/options'),refresh()]); setupButtons.forEach(button=>{button.disabled=false;}); }
  catch(error) { showError(region,error.message); }
}

async function browseContracts(directory,refresh) {
  const dialog=modal('归集已复核对上合同','<form data-find-contract class="button-group">'+input('q','','type="search" maxlength="160" placeholder="签约方、项目或合同，支持空格分词" aria-label="搜索合同"')+
    submit('查询')+'</form><div data-contracts></div>');
  let rows=[],page=1,serial=0;
  const form=dialog.querySelector('form');
  async function load() {
    const request=++serial;
    try {
      const result=await api(base+'/contracts'+query({q:form.elements.q.value,page}));
      if (request!==serial) return;
      rows=result.items;
      dialog.querySelector('[data-contracts]').innerHTML=table([['合同',row=>escape(row.name)+'<small class="secondary">'+escape(row.number)+'</small>'],
        ['签约乙方',row=>escape(row.partyB)],['归属单位',row=>escape(directory.branches.find(b=>b.id===row.branchId)?.name || '待认领')],
        ['可归集原件',row=>Number(row.proofCount)+' 份'],['操作',row=>command(row.branchId ? '归集' : '指定单位后归集','contract',row.id)]],rows,'暂无待归集的已复核对上合同')+paging(result);
    } catch(error) {showError(dialog,error.message);}
  }
  bindSearch(form,()=>{page=1;void load();});
  dialog.addEventListener('click',event=>{
    const target=event.target.closest('[data-lib]');
    if (!target) return;
    if (target.dataset.lib==='page') {page=Number(target.dataset.id);void load();}
    if (target.dataset.lib==='contract') {
      const c=rows.find(row=>row.id===Number(target.dataset.id));
      dialog.close();
      editor({kind:'performance',title:c.name,details:{...c,identifier:c.number}},directory,refresh,c);
    }
  });
  await load();
}

export async function pickTenderLibrary(form,itemKey) {
  const draftId=Number(form.dataset.id);
  if (!draftId) throw new Error('请先保存标书草稿。');
  const endpoint='/tenders/drafts/'+draftId+'/library';
  const dialog=modal('从资料库选择证明原件','<form data-candidate-search class="form-grid">'+kindSelect('')+
    field('关键词',input('q','','type="search" maxlength="160" placeholder="多个关键词用空格分隔"'))+
    field('供应商',input('supplier','','type="search" maxlength="160"'))+
    field('产品类别',input('category','','type="search" maxlength="160"'))+
    field('产品型号',input('model','','type="search" maxlength="160"'))+submit('筛选')+'</form>'+
    '<div data-candidates></div><div class="button-group"><span data-selected aria-live="polite"></span>'+
    command('引用所选原件','cite','','primary')+'</div>');
  const search=dialog.querySelector('form');
  const container=dialog.querySelector('[data-candidates]');
  const selection=new Set();
  let page=1,serial=0,result=null,saving=false;
  const done=new Promise(resolve=>dialog.addEventListener('close',()=>resolve(result),{once:true}));
  const sync=()=>{
    dialog.querySelector('[data-selected]').textContent='已选 '+selection.size+' 份';
    dialog.querySelector('[data-lib="cite"]').disabled=saving || !selection.size;
  };
  async function load() {
    const request=++serial;
    try {
      const response=await api(endpoint+query({...Object.fromEntries(new FormData(search)),page}));
      if (serial!==request || !dialog.open) return;
      container.innerHTML=table([['资料',item=>escape(item.title)+'<small class="secondary">'+kinds[item.kind]+' · '+escape(scopeName(item))+
          ' · 第 '+Number(item.number)+' 版'+(item.sensitive ? ' · 敏感原件' : '')+'</small>'+
          '<details><summary>资料信息</summary><dl class="details">'+detailsHtml(item)+'</dl></details>'],['有效期',validity],
        ['证明原件',item=>item.files.map(file=>'<div><label><input type="checkbox" data-file="'+Number(file.id)+'"'+
          (selection.has(file.id) ? ' checked' : '')+'> '+escape(file.name)+'</label> '+previewButton(file.name,fileUrl(file.id,draftId))+'</div>').join('')]],
        response.items,'没有符合筛选条件并可在本标包使用的已发布资料')+paging(response);
    } catch(error) { showError(dialog,error.message); }
  }
  sync();
  bindSearch(search,()=>{page=1;void load();});
  container.onchange=event=>{
    if (!event.target.dataset.file) return;
    const fileId=Number(event.target.dataset.file);
    if (event.target.checked) selection.add(fileId); else selection.delete(fileId);
    sync();
  };
  dialog.addEventListener('cancel',event=>{ if (saving) event.preventDefault(); });
  dialog.addEventListener('click',async event=>{
    const target=event.target.closest('[data-lib]');
    if (!target || saving) return;
    if (target.dataset.lib==='page') {page=Number(target.dataset.id);return load();}
    if (target.dataset.lib!=='cite') return;
    saving=true; sync();
    dialog.querySelector('[data-lib="close"]').disabled=true;
    try {
      result=await api(endpoint+'/'+encodeURIComponent(itemKey)+'/cite',{method:'POST',data:{fileIds:[...selection],revision:Number(form.dataset.revision)}});
      dialog.close();
    } catch(error) { showError(dialog,error.message); }
    finally {saving=false;sync();dialog.querySelector('[data-lib="close"]').disabled=false;}
  });
  await load();
  return done;
}

const proposalStates={pending:'待审核',approved:'已建入库草稿',rejected:'已退回'};
export async function proposeTenderMaterial(form,file) {
  const endpoint='/tenders/drafts/'+Number(form.dataset.id)+'/materials/files/'+Number(file.id)+'/library-proposal';
  const {proposal}=await api(endpoint);
  if (proposal) {
    modal('外部补件入库申请','<p>'+escape(proposal.title)+' · '+escape(proposalStates[proposal.status])+'</p>'+
      (proposal.decisionNote ? '<p>'+escape(proposal.decisionNote)+'</p>' : ''));
    return null;
  }
  const dialog=modal('申请将外部补件入库','<p>'+escape(file.name)+'</p><form class="stack">'+
    field('资料分类',select('kind',list(kinds),'company'))+field('资料名称',input('title',file.name,'required maxlength="180"'))+
    field('提供方与用途说明','<textarea name="note" maxlength="2000" rows="3"></textarea>')+
    (has('tender.sensitive') ? '<label><input type="checkbox" name="sensitive"> 包含敏感身份证明</label>' : '')+
    submit('提交维护专员审核')+'</form>');
  let result=null;
  const closed=new Promise(resolve=>dialog.addEventListener('close',()=>resolve(result),{once:true}));
  const editor=dialog.querySelector('form');
  const close=dialog.querySelector('[data-lib="close"]');
  dialog.addEventListener('cancel',event=>{ if (close.disabled) event.preventDefault(); });
  editor.onsubmit=async event=>{
    event.preventDefault();
    const save=editor.querySelector('button');
    if (save.disabled) return;
    close.disabled=save.disabled=true;
    try {
      result=await api(endpoint,{method:'POST',data:{...Object.fromEntries(new FormData(editor)),revision:Number(form.dataset.revision),
        sensitive:editor.elements.sensitive?.checked===true}});
      dialog.close();
    } catch(error){showError(dialog,error.message);} finally {close.disabled=save.disabled=false;}
  };
  return closed;
}

const proposalControls = () => field('审核状态',select('status',list(proposalStates),'pending')) + '<div data-proposal-list></div>';

export async function tenderProposalReviewPage(proposalId) {
  const directory = await api(base + '/options');
  return {
    html: head('外部补件入库审核','',proposalId ? linkBtn('返回待复核','#reviews?category=pending','small') : '') +
      '<section class="panel panel-body stack" data-proposal-review>' +
      '<div data-lib-message role="status" class="form-error" hidden></div>' + proposalControls() + '</section>',
    bind(app) { void bindProposalReviews(app.querySelector('[data-proposal-review]'), directory,undefined,proposalId); },
  };
}

function reviewProposals(directory,refresh) {
  return bindProposalReviews(modal('外部补件入库审核',proposalControls()), directory, refresh);
}

async function bindProposalReviews(region,directory,refresh,proposalId) {
  const status=region.querySelector('[name=status]');
  let rows=[],page=1,serial=0;
  async function load() {
    const request=++serial;
    try {
      const result=await api(base+'/proposals'+query({status:status.value,page,proposalId}));
      if (request!==serial) return;
      rows=result.items;
      region.querySelector('[data-proposal-list]').innerHTML=table([
        ['资料',item=>escape(item.title)+'<small class="secondary">'+kinds[item.kind]+' · '+escape(item.branchName || '集团')+(item.sensitive?' · 敏感':'')+'</small>'],
        ['提交人',item=>escape(item.submitter)],['说明',item=>escape(item.note || '—')],
        ['核对',item=>escape(item.filename)+' '+previewButton(item.filename,proposalUrl(item.id))+
          (item.status==='pending' ? command('审核','decide',item.id) : '<p>'+escape(item.decisionNote || proposalStates[item.status])+'</p>')],
      ],rows,'暂无该状态的入库申请')+paging(result);
      showError(region,'');
    } catch(error) {showError(region,error.message);}
  }
  status.onchange=()=>{page=1;proposalId=undefined;void load();};
  region.addEventListener('click',event=>{
    const proof=event.target.closest('[data-proof-url]');
    if (proof && region.tagName !== 'DIALOG') previewTenderProof(proof.dataset.proofName,proof.dataset.proofUrl);
    const button=event.target.closest('[data-lib]');
    if (!button) return;
    if (button.dataset.lib==='page') {page=Number(button.dataset.id);void load();}
    if (button.dataset.lib==='decide') {
      const proposal=rows.find(item=>item.id===Number(button.dataset.id));
      const edit=modal('审核入库申请', '<p>'+escape(proposal.filename)+' · '+escape(proposal.submitter)+'</p>'+previewButton(proposal.filename,proposalUrl(proposal.id))+
        editForm({...proposal,details:{description:proposal.note}},directory,undefined,'导入补充原件')+field('退回理由','<textarea name="decisionNote" rows="2" maxlength="2000"></textarea>')+
        command('退回申请','reject'));
      const f=edit.querySelector('form');
      bindCertificateRecognition(edit,f);
      f.elements.branchId.disabled=true;
      if (f.elements.sensitive && proposal.sensitive) {f.elements.sensitive.checked=true;f.elements.sensitive.disabled=true;}
      const approve=f.querySelector('[type=submit]');
      approve.textContent='审核通过并创建入库草稿';
      const reject=edit.querySelector('[data-lib=reject]');
      let busy=false;
      async function decide(state) {
        if (busy || (state==='approved' && approve.disabled)) return;
        busy=true;approve.disabled=reject.disabled=true;
        try {
          const data=Object.fromEntries(new FormData(f));
          const details=Object.fromEntries(detailFields[proposal.kind].map(key=>[key,data[key] || '']));
          delete data.files;
          await api(base+'/proposals/'+proposal.id+'/decision',{method:'POST',data:draftData(f,{...data,details,status:state,
            sensitive:proposal.sensitive || f.elements.sensitive?.checked===true,reason:edit.querySelector('[name=decisionNote]').value},state==='approved')});
          await Promise.all([load(),refresh?.()]);edit.close();
        } catch(error){showError(edit,error.message);}finally{busy=false;approve.disabled=reject.disabled=false;}
      }
      f.onsubmit=event=>{event.preventDefault();void decide('approved');};
      reject.onclick=()=>void decide('rejected');
    }
  });
  await load();
}
