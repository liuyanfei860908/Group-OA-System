import { api } from './client.js';
import { btn, escape, field, linkBtn, select, table } from './ui.js';

function sourceDialog(title,body) {
  const dialog=document.createElement('dialog');
  dialog.setAttribute('aria-label',title);
  dialog.innerHTML='<header class="dialog-head"><h2>'+escape(title)+'</h2>'+btn('关闭','data-source-close','small')+
    '</header><div class="dialog-body">'+body+'</div>';
  document.body.append(dialog);
  const close=()=>dialog.close();
  window.addEventListener('hashchange',close);
  dialog.addEventListener('close',()=>{window.removeEventListener('hashchange',close);dialog.remove();},{once:true});
  dialog.querySelector('[data-source-close]').onclick=close;
  dialog.showModal();
  return dialog;
}

export function bindTenderSources(form,onChange,flush) {
  const region=form.querySelector('[data-tender-sources]');
  if (!region) return;
  region.innerHTML=field('招标文件与补遗','<input type="file" data-source-input multiple accept=".pdf,.doc,.docx,.png,.jpeg,.jpg">')+
    '<small>可同时选择多份 PDF、Word 或扫描件，每份最多 20 MB。逐份核对后加入当前标书。</small>'+
    '<p data-source-count></p><p data-source-status role="status"></p><div data-source-list></div>';
  const fileInput=region.querySelector('[data-source-input]');
  const status=region.querySelector('[data-source-status]');
  const list=region.querySelector('[data-source-list]');
  const area=form.elements.requirements;
  const endpoint=()=>'/tenders/drafts/'+Number(form.dataset.id)+'/sources';
  let rows=[],busy=false;
  async function refresh() {
    fileInput.disabled=!form.dataset.id || busy;
    if (!form.dataset.id) { status.textContent='请先选择标段并创建标书草稿。';return; }
    const result=await api(endpoint());
    render(result.items);
  }
  function render(items) {
    rows=items;
    region.querySelector('[data-source-count]').textContent='当前共 '+rows.length+' 份原件。';
    list.innerHTML=table([['版本与原件',row=>linkBtn(row.label?.replace(/^【|】$/g,'') || row.name,
      '/api'+endpoint()+'/'+Number(row.id),'small text','file')],['操作',row=>'<div class="button-group">'+btn('查看保存摘录','data-source-view="'+Number(row.id)+'"','small')+
      btn('删除','data-source-delete="'+Number(row.id)+'"','small danger')+'</div>']],rows,'尚未保存招标原件');
  }
  list.onclick=async event=>{
    const remove=event.target.closest('[data-source-delete]');
    if (remove && !busy) {
      const item=rows.find(row=>row.id===Number(remove.dataset.sourceDelete));
      if (!item) return;
      const dialog=sourceDialog('删除招标原件','<p>'+escape(item.label||item.name)+'</p>'+
        '<p>确认从当前工作稿删除此文件？同步移除完整匹配的摘录，保留手工修改及历史归档。删除后需重新分析。</p>'+
        '<div class="button-group">'+btn('取消','data-cancel')+btn('确认删除','data-remove','danger')+'</div>');
      dialog.querySelector('[data-cancel]').onclick=()=>dialog.close();
      dialog.querySelector('[data-remove]').onclick=async()=>{
        dialog.querySelectorAll('button').forEach(b=>b.disabled=true);
        dialog.oncancel=e=>e.preventDefault();
        try {
          await flush();
          if (!form.isConnected) return;
          fileInput.disabled=busy=true;
          const saved=await api(endpoint()+'/'+item.id,{method:'DELETE',data:{revision:Number(form.dataset.revision)}});
          if (!form.isConnected) return;
          form.dataset.revision=String(saved.revision);
          area.value=saved.requirements;
          render(rows.filter(row=>row.id!==item.id));
          status.textContent='已删除原件。'+(saved.excerptRemoved?'已同步移除摘录。':'摘录未能唯一匹配，正文已保留，请手动核对。')+
            (rows.length?'请重新分析。':'请上传正确的原件。');
          onChange(saved);
          form.dispatchEvent(new Event('bid-source-removed'));
        } catch(error){status.textContent=error.message;}
        finally {busy=false;fileInput.disabled=false;dialog.close();}
      };
      return;
    }
    const view=event.target.closest('[data-source-view]');
    if (!view) return;
    const item=rows.find(row=>row.id===Number(view.dataset.sourceView));
    if (!item) return;
    try {
      const {text}=await api(endpoint()+'/'+item.id+'/text');
      if (form.isConnected) sourceDialog(item.name,'<pre style="white-space:pre-wrap">'+escape(text)+'</pre>');
    } catch(error){status.textContent=error.message;}
  };
  async function review(file,preview) {
    const type=/补遗|澄清|更正/.test(file.name)?'addendum':'original';
    const dialog=sourceDialog('核对招标原件', '<p>'+escape(file.name)+'</p>'+field('文件类型',
      select('kind',[{id:'original',name:'招标文件'},{id:'addendum',name:'补遗'}],type))+
      preview.notices.map(notice=>'<p>'+escape(notice)+'</p>').join('')+
      field('本次加入的正文或摘录','<textarea name="sourceText" rows="12" maxlength="800000" placeholder="填写章节与条款，可用【第3页】标记原件页码"></textarea>')+
      '<small>保留需要响应的条款和原文页码，确认后须重新分析招标要求。</small><div data-review-status role="alert"></div>'+
      '<div class="button-group">'+btn('确认并加入标书','data-source-commit','primary')+btn('跳过此文件','data-source-skip','small')+'</div>');
    const notes=dialog.querySelector('[name=sourceText]');
    notes.value=preview.text;
    const close=dialog.querySelector('[data-source-close]');
    const skip=dialog.querySelector('[data-source-skip]');
    const commit=dialog.querySelector('[data-source-commit]');
    const feedback=dialog.querySelector('[data-review-status]');
    const kind=dialog.querySelector('[name=kind]');
    let saving=false,action='stop';
    skip.onclick=()=>{action='skip';dialog.close();};
    dialog.addEventListener('cancel',event=>{if(saving)event.preventDefault();});
    const closed=new Promise(resolve=>dialog.addEventListener('close',()=>resolve(action),{once:true}));
    commit.onclick=async()=>{
      if (saving) return;
      const text=notes.value.trim();
      if (!text) {feedback.textContent='请核对或录入所需正文。';notes.focus();return;}
      saving=true;
      const wasReadOnly=area.readOnly;
      area.readOnly=true;
      for (const el of [close,skip,commit,notes,kind]) el.disabled=true;
      feedback.textContent='正在保存原件…';
      const data=new FormData();
      data.set('revision',form.dataset.revision);
      data.set('requirements',area.value);
      data.set('kind',kind.value);
      data.set('extracted',text);
      data.set('file',file);
      try {
        const saved=await api(endpoint(),{method:'POST',data});
        if (form.isConnected && !saved.duplicate) {
          form.dataset.revision=String(saved.revision);
          area.value=saved.requirements;
          onChange?.({requirements:saved.requirements,revision:saved.revision});
          area.dispatchEvent(new Event('input',{bubbles:true}));
        }
        action=saved.duplicate ? 'duplicate' : 'saved';
        dialog.close();
      } catch(error) {feedback.textContent=error.message;}
      finally {
        area.readOnly=wasReadOnly;
        saving=false;
        for (const el of [close,skip,commit,notes,kind]) el.disabled=false;
      }
    };
    return closed;
  }
  fileInput.onchange=async()=>{
    const selection=[...fileInput.files];
    if (busy || !selection.length || !form.dataset.id) return;
    fileInput.disabled=busy=true;
    let saved=0,duplicates=0;
    const failed=[];
    try {
      for (const file of selection) {
        if (!form.isConnected) break;
        status.textContent='正在解析 '+file.name+'…';
        try {
          const data=new FormData();data.set('file',file);
          const preview=await api(endpoint()+'/preview',{method:'POST',data});
          if (!form.isConnected) break;
          const action=await review(file,preview);
          if (action==='stop') break;
          if (action==='saved') {saved++;await refresh();}
          if (action==='duplicate') duplicates++;
        } catch(error){failed.push(file.name+' · '+error.message);}
      }
      status.textContent=(saved?'本次新增 '+saved+' 份原件。':'本次未新增原件。')+(duplicates ? ' '+duplicates+' 份相同原件已保存。' : '')+
        (failed.length ? ' 未完成的文件：'+failed.join('；') : '');
    } finally {busy=false;fileInput.disabled=false;fileInput.value='';}
    if(saved&&!failed.length)form.dispatchEvent(new Event('bid-sources'));
  };
  void refresh().catch(error=>{status.textContent=error.message;});
  return {refresh,get busy(){return busy;}};
}
