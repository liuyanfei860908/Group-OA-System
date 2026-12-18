import {bindStudio,dashboard} from './tender-studio.js?v=bid-navigation';
import { bindTenderClauses } from './tender-clauses.js';
import { bindTenderSources } from './tender-sources.js';
import { api, has, session } from './client.js';
import { bindTenderMaterials } from './tender-materials.js?v=bid-workspace';
import { btn, date, errorBlock, escape, field, head, input, linkBtn, list, ordinary, query, routeUrl, select, table, time } from './ui.js';

export const tenderMenu = { dashboard:'标项概览',projects: '投标立项', ai: '标书制标', library:'标库资料' };
export const tenderRoute = (view, id = '', params = {}) => routeUrl('tenders' + (id ? '/' + Number(id) : ''),
  { view: view === 'ai' ? 'make' : view, ...params });
const tenderTabs = { make: '制作工作台', export: '工作稿', archive: '最终归档' };
const editors = new WeakMap();

const textarea = (name, value, rows, limit, hint = '') => '<textarea name="' + name + '" rows="' + rows +
  '" maxlength="' + limit + '"' + (hint ? ' placeholder="' + escape(hint) + '"' : '') + '>' + escape(value) + '</textarea>';

function submit(label, value, primary = true, disabled = false) {
  return '<button class="btn' + (primary ? ' primary' : '') + '" type="submit" value="' + value + '"' +
    (disabled ? ' disabled' : '') + '>' + label + '</button>';
}

function pages(view, { page, hasMore }) {
  const links = (page > 1 ? linkBtn('上一页', tenderRoute(view, '', { page: page - 1 }), 'small') : '') +
    (hasMore ? linkBtn('下一页', tenderRoute(view, '', { page: page + 1 }), 'small') : '');
  return links ? '<div class="pagination"><span>第 ' + Number(page) + ' 页</span><div class="button-group">' + links + '</div></div>' : '';
}

async function tenderFilesPage(view, page) {
  const archive = view === 'archive';
  const result = await api('/tenders/' + (archive ? 'archives' : 'drafts') + query({ page }));
  const columns = [
    ['标书名称', item => ordinary(item.title)], ['关联立项', item => ordinary(item.projectName)],
    ['版本', item => '第 ' + Number(item.revision) + ' 版'],
    [archive ? '存档时间' : '最近保存', item => time(archive ? item.archivedAt : item.updatedAt)],
    ['操作', item => {
      if (archive) {
        const url='/api/tenders/archives/'+Number(item.id)+'/export';
        return '<div class="button-group">'+linkBtn('Word',url+'?format=docx','small','out')+
          (item.hasPdf ? linkBtn('PDF',url+'?format=pdf','small','out') : '')+
          linkBtn('归档详情',tenderRoute('archive','',{archiveId:item.id}),'small')+'</div>';
      }
      return linkBtn(item.lotId ? '继续制作' : '关联标包',tenderRoute('make',item.id),'small');
    }],
  ];
  return '<section class="panel">' + table(columns, result.items, archive ? '暂无已存档标书' : '暂无已保存标书') +
    pages(view, result) + '</section>';
}

export async function tenderPage(view, id, params) {
  if (view==='archive' && params.archiveId) {
    const item=await api('/tenders/archives/'+Number(params.archiveId));
    const snap=item.snapshot;
    const rows=[...(snap?.sources ?? []).map(f=>({...f,kind:'source'})),...(snap?.proofs ?? [])];
    return head(item.title,'归档版本 '+item.revision,linkBtn('返回最终归档',tenderRoute('archive'))) +
      '<section class="panel exchange-card"><h2>定稿记录</h2><p>'+escape(snap?.lot?.projectName || '')+' '+escape(snap?.lot?.name || '')+' · '+time(item.archivedAt)+'</p>'+
      table([['归档材料',f=>ordinary(f.name)],['来源',f=>ordinary(f.kind)],['原件',f=>linkBtn('下载','/api/tenders/archives/'+item.id+'/files/'+f.kind+'/'+Number(f.originId ?? f.id),'small')]],rows,'历史归档无来源清单')+'</section>';
  }
  if(view==='dashboard')return head(tenderMenu.dashboard)+await dashboard();
  const intro = {};
  const heading = head(tenderMenu.ai, intro[view] ?? '', view === 'make' && id ? linkBtn('新建标书', tenderRoute('make'), '', 'add') : '') +
    '<nav class="tabs" aria-label="标书制标">' + Object.entries(tenderTabs).filter(([key])=>has('tender.write') || key==='archive').map(([key, label]) =>
      '<a class="tab' + (key === view ? ' active" aria-current="page' : '') + '" href="' + escape(tenderRoute(key)) + '">' +
      escape(label) + '</a>').join('') + '</nav>';
  if (view === 'export' || view === 'archive') return heading + await tenderFilesPage(view, params.page);

  const draft = id ? await api('/tenders/drafts/'+Number(id)) : null;
  if (!draft?.lotId) {
    const { items } = await api('/tenders/lots/options');
    const options = items.filter(lot=>!draft?.projectId || lot.projectId===draft.projectId);
    return heading+'<form id="tender-start" class="panel exchange-card" data-id="'+Number(draft?.id || 0)+'"><h2>'+
      (draft?'关联历史工作稿':'从已批准的标包开始')+'</h2><div class="form-error"></div>'+
      (options.length ? field('已批准标包',select('lotId',options,params.lotId,'请选择标包','required'))+
        '<div>'+submit(draft?'绑定并继续制作':'进入制作','start')+'</div>' : '<p>暂无已批准且分配给你的标包。</p>')+'</form>';
  }
  const { items:models,categories }=await api('/tenders/models');
  const labels = models.map(model => ({ id: model.id, label: model.label + ' · ' + model.model }));
  const html = heading +
    '<form id="tender-editor" class="stack" data-id="' + (draft?.id ?? '') + '" data-revision="' + (draft?.revision ?? '') + '">' +
    '<section class="panel exchange-card"><h2>招标要求</h2><div class="form-error"></div>' +
    
    field('标书名称', input('title', draft.title, 'required maxlength="160" placeholder="填写项目或标段名称"')) +
    '<div data-tender-sources></div>' +
    field('招标文件正文或摘录', textarea('requirements', draft?.requirements, 10, 800000, '上传招标文件自动提取，或粘贴需要响应的章节')) +
    field('内部备注（仅本地）', textarea('notes', draft?.notes, 4, 8000, '备注不发送至模型')) +
    field('分析模型', select('model', labels, draft?.model || labels[0]?.id, labels.length ? '请选择模型' : '暂无已启用的模型')) +
    (labels.length ? '<p class="notice">仅向模型发送招标文本和人工确认的资料摘要，原件留在本地。</p>' :
      '<p class="notice">请由管理员在「系统设置 → 模型API接入」配置并启用模型。</p>') +
    '<div>' + submit('分析招标要求', 'analyze', true, !labels.length) + '</div></section>' +
    '<section class="panel exchange-card" data-tender-review hidden><h2>招标要点与响应检查</h2>' +
    '<p class="secondary" data-tender-review-status role="status"></p><div data-tender-items></div><div data-clause-tools></div></section>' +
    '<section class="panel exchange-card" data-tender-materials hidden><h2>补件清单</h2>' +
    '<p data-material-progress></p><div>' + btn('下一项待补资料', 'data-material-next', 'small primary') + '</div>' +
    '<p data-material-status role="status" hidden></p><div data-material-list></div>' +
    '<div class="exchange-card" data-material-detail hidden></div><details data-material-extras hidden></details></section>' +
    '<section class="panel exchange-card"><h2>标书正文</h2>' +
    '<p data-tender-status role="status" class="secondary" hidden></p>' +
    field('编辑正文', textarea('content', draft?.content, 19, 800000, '生成初稿后可核对、补充和修改，也可直接录入正文')) +
    '<div class="button-group">' + submit('保存标书', 'save') +
    submit('预览 PDF','preview',false)+submit('确认定稿并归档','archive',false)+
    '</div><p data-tender-output></p></section></form>';
  return { html, categories, tenderDraft: {...draft,labels,step:params.step} };
}

export async function tenderModelsPage() {
  const { items } = await api('/admin/tender-models');
  return head('模型API接入', '配置可用于标书制作的模型。API 密钥由服务器加密保存。') +
    '<div class="stack">' + items.map(model => '<form class="panel exchange-card" data-tender-provider="' + escape(model.id) + '">' +
      '<h2>' + escape(model.label) + '</h2><div class="form-error"></div>' +
      field('模型 ID', input('model', model.model, 'required maxlength="160" placeholder="' + escape(model.example) + '"')) +
      field('API 密钥', input('key', '', 'type="password" autocomplete="new-password" maxlength="512" ' +
        (model.hasKey ? 'placeholder="已配置，留空保留现有密钥"' : 'placeholder="填写服务商控制台创建的 API 密钥" required'))) +
      field('启用状态', select('enabled', [{ id: 'true', label: '启用' }, { id: 'false', label: '停用' }], String(model.enabled))) +
      '<div class="button-group">' + submit('保存配置', 'save') + submit('测试已保存配置', 'test', false, !model.hasKey) +
      '</div><p class="secondary" role="status" hidden></p></form>').join('') + '</div>';
}

function displayReview(form) {
  const { analysis, reviewStatus, categories } = editors.get(form);
  const section = form.querySelector('[data-tender-review]');
  section.hidden = false;
  if (section.hidden) return;
  const body = form.elements.content.value;
  editors.get(form).clauses?.render();
  const marked = new Set([...body.matchAll(/\[(R\d{3,})\]/g)].map(match => match[1]));
  const items = analysis?.items ?? [];
  const count = items.filter(item => marked.has(item.id)).length;
  section.querySelector('[data-tender-review-status]').textContent = reviewStatus ||
    (items.length + ' 项要点，正文已引用 ' + count + ' 项。请核对引文和实际响应。' +
      (analysis?.more ? ' 部分条款可能未覆盖，请对照招标原文补核。' : ''));
  section.querySelector('[data-tender-items]').innerHTML = items.length ? table([
    ['编号', item => escape(item.id)], ['类别', item => escape(categories[item.type])],
    ['要求与原文依据', item => escape(item.requirement) + '<small class="secondary">'+escape([item.location?.source,item.location?.page && '第'+item.location.page+'页',item.location?.chapter].filter(Boolean).join(' · '))+' 第 ' + Number(item.line) + ' 行 · ' + escape(item.quote) + '</small>'],
    ['建议章节', item => escape(item.section)],
    ['正文引用', item => marked.has(item.id) ? '已标注' : '待核对'],
    ['操作',item=>btn('查原文','data-op="source-'+item.id+'"','small')+btn('补资料','data-op="material-'+item.id+'"','small')+btn('定位正文','data-op="text-'+item.id+'"','small')],
  ], items) : '';

}

export function bindTenderEditor(form, draft, categories) {
  const material = bindTenderMaterials(form);
  const model = form.elements.model.value;
  const snapshot = draft?.analysis && draft.requirements && draft.model === model ? { requirements: draft.requirements, model } : null;
  const state = { analysis: draft?.analysis, categories, snapshot, reviewStatus: '', material };
  editors.set(form, state);

  state.clauses=bindTenderClauses(form,{
    getAnalysis:()=>state.snapshot ? state.analysis : null,
    categories,
    saveAnalysis:async analysis=>{
      if(analysis.more && confirm('已逐页人工核对并补齐遗漏条款？'))analysis.more=false;
      const fields=saveFields();
      const saved=await persistTender(form,{...fields,analysis,workspace:true});
      if(form.elements.content.value===fields.content)form.elements.content.value=saved.content;
      state.snapshot={requirements:saved.requirements,model:saved.model};
      state.analysis=saved.analysis;
      await material.show(state.analysis.items);
      displayReview(form);
      return saved.analysis;
    },
    generateSection:async section=>{
      if (!state.snapshot) throw new Error('请重新分析当前招标文件。');
      const version=Number(form.dataset.revision);
      const result=await api('/tenders/generate',{method:'POST',data:{...state.snapshot,draftId:draft.id,revision:version,
        title:form.elements.title.value.trim(),notes:form.elements.notes.value.trim(),section}});
      if (version!==Number(form.dataset.revision)) throw new Error('工作稿已更新，请重新生成本章。');
      if(result.truncated) throw new Error('该章节超出模型输出限制，请缩小范围。');
      return result.content;
    }
  });
  state.previous=draft.previousAnalysis;
  state.sources = bindTenderSources(form, () => {
    state.previous=state.analysis || state.previous; state.snapshot=null; state.analysis=null;
    state.reviewStatus='招标原件已更新，请重新分析并核对受影响的条款。';
    displayReview(form);
    form.querySelector('[data-tender-materials]').hidden=true;
  });
  const saveFields=()=>({title:form.elements.title.value,model:form.elements.model.value,notes:form.elements.notes.value,
    requirements:form.elements.requirements.value,content:form.elements.content.value});
  bindStudio(form,draft,state,draft.labels,()=>persistTender(form,saveFields()),async analysis=>{
    const fields=saveFields();
    const saved=await persistTender(form,{...fields,analysis,workspace:true});
    if(form.elements.content.value===fields.content)form.elements.content.value=saved.content;
    state.analysis=saved.analysis;
    state.snapshot={requirements:saved.requirements,model:saved.model};
    state.reviewStatus='';
    displayReview(form);
    await material.show(saved.analysis.items);
  },draft.step);
  function invalidate() {
    if (!state.snapshot || (state.snapshot.requirements === form.elements.requirements.value.trim() &&
        state.snapshot.model === form.elements.model.value)) return;
    state.previous=state.analysis||state.previous;state.analysis=null;state.snapshot = null;
    form.querySelector('[data-tender-materials]').hidden=true;
    state.reviewStatus = '招标要求或模型已更改，请重新分析。';

    displayReview(form);
  }
  form.elements.requirements.addEventListener('input', invalidate);
  form.elements.model.addEventListener('change', invalidate);
  form.addEventListener('bid-review',()=>displayReview(form));
  if (state.analysis) {
    displayReview(form);

    void material.show(state.analysis.items).catch(error => {
      state.reviewStatus = error.message;
      displayReview(form);
    });
  }

}

async function persistTender(form, data) {
  const { id, revision } = form.dataset;
  const draft = await api('/tenders/drafts/' + id, {
    method: 'PUT', data: { ...data, revision: Number(revision) },
  });
  if (!form.isConnected) return draft;
  form.dataset.id = draft.id;
  form.dataset.revision = draft.revision;

  return draft;
}

export async function submitTender(form, values, intent) {
  const state = editors.get(form);
  if (state.material.busy || state.sources?.busy) throw new Error('补件操作正在处理，请稍候。');
  await state.flush(intent);
  const status = form.querySelector('[data-tender-status]');
  const title = values.get('title').trim();
  const metadata = { title, notes: values.get('notes'), model:values.get('model'),requirements:values.get('requirements') };
  const body = form.elements.content;

  if(intent==='archive'){
    if(state.previewRevision!==Number(form.dataset.revision))throw new Error('请先预览当前版本的 PDF。');
    const report=await api('/tenders/drafts/'+form.dataset.id+'/check');
    if(report.errors.length)throw new Error('请先处理严重问题：'+report.errors.slice(0,3).join('；'));
    if(!window.confirm(['已核实关键事实、报价、承诺、签章与以下风险，确认定稿归档？',...report.risks,...report.signs].join('\n')))return;
  }
  const draft = await persistTender(form, { ...metadata, content:body.value });
  if (!form.isConnected) return;
  const output=form.querySelector('[data-tender-output]');
  output.replaceChildren();
  if (intent==='preview') {
    const response=await fetch('/api/tenders/drafts/'+draft.id+'/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:draft.revision})});
    if (!response.ok) throw new Error((await response.json()).error || '预览生成失败');
    if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
    state.previewRevision=draft.revision;
    state.previewUrl=URL.createObjectURL(await response.blob());
    const link=document.createElement('a'); link.href=state.previewUrl; link.target='_blank'; link.rel='noopener'; link.textContent='打开完整 PDF 预览';output.append(link);
  } else if (intent==='archive') {
    const result=await api('/tenders/drafts/'+draft.id+'/archive',{method:'POST',data:{revision:draft.revision}});
    const url='/api/tenders/archives/'+result.id+'/export?format=';
    output.innerHTML=linkBtn('下载最终 Word',url+'docx','small','out')+' '+linkBtn('下载最终 PDF',url+'pdf','small','out');
  }
  status.textContent=intent==='archive'?'最终版已归档。':intent==='preview'?'预览已就绪，请打开核对。':'工作稿已保存。';
  status.hidden=false;
}

export async function submitTenderModel(form, values, intent) {
  const path = '/admin/tender-models/' + form.dataset.tenderProvider;
  const status = form.querySelector('[role="status"]');
  status.hidden = false;
  status.textContent = intent === 'test' ? '正在测试模型连接…' : '正在保存配置…';
  try {
    if (intent === 'test') {
      await api(path + '/test', { method: 'POST' });
      status.textContent = '连接成功，模型已返回测试结果。';
    } else {
      await api(path, { method: 'PUT', data: {
        model: values.get('model').trim(), enabled: values.get('enabled') === 'true', key: values.get('key').trim() || undefined,
      } });
      form.elements.key.value = '';
      form.elements.key.required = false;
      form.elements.key.placeholder = '已配置，留空保留现有密钥';
      form.querySelector('button[value="test"]').disabled = false;
      status.textContent = '配置已保存。';
    }
  } catch (error) {
    status.hidden = true;
    throw error;
  }
}
