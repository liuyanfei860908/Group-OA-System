import { openConfirmPopover } from './confirm-popover.js';
import {api,has} from './client.js';
import {escape as e,icon,btn,linkBtn,head,field,input,select,routeUrl,time} from './ui.js';
import {proposeTenderMaterial} from './tender-library.js?v=library-search-1';
import {renumber} from './bid-numbering.js';
import {validateFormat} from './bid-format.js';
import {mountFormat} from './bid-format-panel.js';
import {mountPricing} from './bid-pricing.js';

const action=(title,id,main=false,attr='')=>btn(title,'data-bid="'+e(id)+'" '+attr,'small'+(main?' primary':''));
const link=(name,url)=>'<a class="btn small" href="'+e(url)+'" target="_blank" rel="noopener">'+e(name)+'</a>';
const row=(...items)=>'<div class="button-group">'+items.join('')+'</div>';
const panel=(label,...items)=>'<section class="panel exchange-card"><h2>'+e(label)+'</h2>'+items.join('')+'</section>';
const notes=items=>items?.length?'<div class="bw-note">'+items.map(x=>'<div>'+e(x)+'</div>').join('')+'</div>':'';
const area=(name,value,rows=4,attrs='')=>`<textarea name="${e(name)}" rows="${rows}" ${attrs}>${e(value)}</textarea>`;
const detail=(title,body,open=false)=>`<details ${open?'open':''}><summary>${e(title)}</summary><div class="bw-inner">${body}</div></details>`;
const archiveUrl=id=>routeUrl('tenders',{view:'archive',archiveId:id});


export async function archivePage(id,back){
  const url='/tenders/archives/'+id;
  const [a,{items}]=await Promise.all([api(url),api(url+'/outputs')]);
  const list=files=>row(...files.map(f=>link(f.name,'/api'+url+'/outputs/'+f.id)));
  const snapshot=a.snapshot;
  const raw=[...snapshot.sources.map(f=>({...f,kind:'source'})),...snapshot.proofs];
  const html=head(a.title,'第 '+a.revision+' 版 · '+time(a.archivedAt),linkBtn('返回最终归档',back))+
    '<div class="bid-desk">'+panel('正式投标文件',list(items.filter(f=>['pdf','docx','xlsx'].includes(f.kind))))+
    panel('签章版',list(items.filter(f=>f.kind==='signed')),has('tender.write')?
      row('<input type="file" accept=".pdf" aria-label="签章文件">',action('补传签章 PDF','sign',true))+'<p role="status"></p>':'')+
    panel('内部核验与来源',list(items.filter(f=>f.kind==='report')),detail('归档原件 · '+raw.length,row(...raw.map(f=>link(f.name,'/api'+url+'/files/'+f.kind+'/'+f.id)))))+'</div>';
  return {html,bind(root){
    const b=root.querySelector('[data-bid="sign"]');if(!b)return;
    b.onclick=async()=>{
      const status=b.closest('section').querySelector('[role="status"]');
      try{
        const file=b.closest('section').querySelector('input').files[0];
        if(!file)throw new Error('请选择签章文件。');
        const data=new FormData();data.append('file',file);
        b.disabled=true;status.textContent='正在补传…';
        await api(url+'/signed',{method:'POST',data});location.reload();
      }catch(err){status.textContent=err.message;b.disabled=false;}
    };
  }};
}

export async function bidPage(heading,id,params={}){
  const url='/tenders/drafts/'+id,base=url+'/bid';
  const [draft,{items}]=await Promise.all([api(base),api('/tenders/models')]);
  return {html:heading+'<div id="bid-desk" class="bid-desk"></div>',bind(app){
    workbench(app.querySelector('#bid-desk'),url,draft,items,params);
  }};
}

function workbench(root,url,d,models,params){
  const base=url+'/bid';
  const $=q=>root.querySelector(q),all=q=>[...root.querySelectorAll(q)];
  const steps={format:'标书格式',source:'招标原件',outline:'确认目录',edit:'逐章编制',review:'核验与归档'};
  let mode=!d.format&&!d.sources.length&&!d.chapters.length?'format':d.proposal&&!d.mustAnalyze?'outline':d.mustAnalyze||!d.chapters.length?'source':params.step==='5'?'review':'edit';
  let current=d.chapters.find(c=>!c.confirmed)?.id||d.chapters[0]?.id;
  let model=d.model||models[0]?.id||'',proposal=d.proposal,outline=structuredClone(proposal?.chapters),pricing,dirty=false,wait=false,cycle=0;
  const modelSelect=()=>select('model',models.map(m=>({id:m.id,label:m.label+' · '+m.model})),model,'仅本地处理','aria-label="模型服务"');
  const message=(text,error=false)=>{
    const box=$('[data-msg]');if(!box)return;
    box.textContent=text;box.classList.toggle('bw-error',error);
    if(error)box.scrollIntoView({block:'nearest'});
  };
  function showProgress(text,completed,total){
    const box=$('[data-msg]');
    let bar=box.querySelector('progress');
    if(!bar){
      box.classList.remove('bw-error');
      box.innerHTML='<span></span><div class="bid-progress is-running"><progress aria-label="任务进度"></progress></div>';
      bar=box.querySelector('progress');
    }
    if(box.firstChild.textContent!==text)box.firstChild.textContent=text;
    if(total){bar.max=total;bar.value=completed;}
    else bar.removeAttribute('value');
  }
  const chapter=()=>d.chapters.find(c=>c.id===current);
  const post=(suffix,payload={},method='POST')=>api(base+suffix,{method,data:{...payload,revision:d.revision}});
  const modelName=()=>($('[name=model]')?.value??model);
  const controls=()=>row(field('模型服务',modelSelect()));
  function top(){
    const buttons=Object.entries(steps).map(([key,label],i)=>
      `<button type="button" data-bid="step:${key}" ${mode===key?'aria-current="step"':''} ${(key==='source'?!d.format&&!d.sources.length&&!d.chapters.length:i>1&&!d.chapters.length&&!(key==='outline'&&proposal))?'disabled':''}><b>${i+1}</b> ${label}</button>`);
    return `<section class="panel bw-top">
      <div class="bw-project"><div><strong>${e(d.title)}</strong><small>${e(d.lot.branchName)}<span>工作稿 V${d.revision}</span></small></div>
        ${d.chapters.length||proposal||d.sources.length?action('回退','rollback'):''}</div>
      <nav class="bw-steps" aria-label="标书制作步骤">${buttons.join('<i aria-hidden="true"></i>')}</nav>
    </section><div data-msg role="status" aria-live="polite"></div>`;
  }
  function source(){
    const files=d.sources.map(f=>{
      const version=f.label?.match(/^【([^｜]+)｜/)?.[1];
      return `<div class="bw-source-file">
        ${icon('file')}<span>${e(f.name||f.label)}</span>${f.name&&version?'<small>'+e(version)+'</small>':''}
        ${row(action('识别正文','text:'+f.id),action('移除','remove:'+f.id))}
      </div>`;
    }).join('');
    const kind=select('kind',[{id:'original',label:'招标文件或技术附件'},{id:'addendum',label:'补遗或答疑'}],d.chapters.length?'addendum':'original');
    const upload='<input type="file" name="source" accept=".doc,.docx,.pdf,.jpg,.jpeg,.png" multiple>';
    return `${notes(d.mustAnalyze&&d.chapters.length?['原件或标包发生变化。重新分析并确认差异前，保留原稿，暂停正式导出。']:[])}
      <div class="bw-source">
        <section class="panel bw-import">
          <header><h2>${icon('folder')}导入招标文件</h2><small>已导入 ${d.sources.length} 份</small></header>
          <div class="bw-upload">
            ${field('文件类型',kind)}
            ${field('Word、PDF、图片 · 单份 ≤ 20 MB',upload)}
            ${btn('导入文件','data-bid="upload"',d.sources.length?'':'primary','out')}
          </div>
          ${files?'<div class="bw-sources">'+files+'</div>':'<p class="bw-empty">可一次选择多份文件，导入后可核对识别正文。</p>'}
          <div data-manual></div><div data-excerpt></div>
        </section>
        <section class="panel bw-extract">
          <h2>${icon('menu')}核对标书格式</h2>
          <p>${d.format?'当前模板 · '+e(d.format.name)+(d.formatReady?'':'，原件有变化，请重新核对。'):'先选用模板，再按招标文件核对格式。'}</p>
          ${row(d.chapters.length?action('查看工作稿','step:edit'):'',btn(d.formatReady?'查看或调整格式':'核对格式并继续','data-bid="step:format" '+(d.sources.length?'':'disabled'),'primary','right'))}
        </section>
      </div>`;
  }
  let automatic=true,previousNumbers;
  const numberHint=()=>automatic?'改号后按回车或移开焦点，同级顺排，子级编号同步更新。':'仅修改当前编号。';
  function directory(){
    previousNumbers=null;
    const changes=proposal?.changes||[];
    const diff=changes.map(x=>detail(x.title,`<div class="bw-grid"><div>原要求<pre>${e(x.before||'无')}</pre></div><div>新要求<pre>${e(x.after)}</pre></div></div>`)).join('');
    const levels=Array.from({length:9},(_,i)=>({id:i+1,label:(i+1)+' 级'}));
    const rows=outline.map((c,i)=>`<div class="bw-ch bw-level-${e(c.level)}" data-idx="${i}">
      <div class="bw-heading">
        <button type="button" class="bw-fold" data-fold aria-expanded="true" aria-label="收起子目录">${icon('right')}</button>
        ${input('number',c.number,'aria-label="章节编号" placeholder="编号" maxlength="40"')}
        ${area('title',c.title,1,'aria-label="章节名称" placeholder="章节名称" maxlength="160"')}
      </div>
      ${input('volume',c.volume,'placeholder="分册" aria-label="分册"')}
      ${select('level',levels,c.level,undefined,'aria-label="标题层级"')}
      ${row(action('↑','up:'+i,false,'aria-label="上移"'),action('↓','down:'+i,false,'aria-label="下移"'),action('移除','drop:'+i))}
    </div>`).join('');
    const tools=`<div class="bw-outline-tools">
      <label><input type="checkbox" data-auto-number ${automatic?'checked':''}> 自动顺排</label>
      ${btn('撤销改号','data-undo-number disabled','small')}
      ${btn('全部收起','data-fold-all','small')}
      <small data-number-note role="status">${numberHint()}</small>
    </div>`;
    return panel((proposal?.directoryTitle||d.directoryTitle||'确认投标目录')+' · '+outline.length+' 项',notes(proposal?.warnings||d.warnings),
      changes.length?'<h3>变更对照 · '+changes.length+' 项</h3>'+diff:'',
      tools,
      '<div class="bw-list"><div class="bw-outline-labels" aria-hidden="true"><span>编号与章节标题</span><span>分册</span><span>层级</span><span>操作</span></div>'+rows+'</div>',
      row(action('新增章节','add'),action(changes.length?'确认差异并更新工作稿':'确认目录并开始编制','confirmOutline',true)));
  }
  const folded=new Set();
  function chapterEditor(c){
    const nav=d.chapters.map((x,i)=>{
      const volume=x.volume&&x.volume!==d.chapters[i-1]?.volume?'<h4>'+e(x.volume)+'</h4>':'';
      const status=x.confirmed?(x.reason?'不适用':'已确认'):x.changed?'有变更':x.body||x.responses?.some(Boolean)||x.textEdits?.some(a=>a.length)||d.files.some(f=>f.chapterId===x.id)?'草稿':'待处理';
      const color=x.confirmed?'bw-good':x.changed?'bw-risk':'';
      return `${volume}<div class="bw-node bw-level-${x.level}" data-node>
        <div class="bw-heading">
          <button type="button" class="bw-fold" data-fold aria-expanded="${!folded.has(x.id)}">${icon('right')}</button>
          <button type="button" class="bw-jump" data-bid="chapter:${e(x.id)}" ${x.id===c.id?'aria-current="true"':''}>
            ${x.number?'<b>'+e(x.number)+'</b>':''}<span>${e(x.title)}</span><small class="${color}">${status}</small>
          </button>
        </div>
      </div>`;
    }).join('');
    return `<div class="bw-layout"><aside class="panel" aria-label="标书目录">
      <header><h3>标书目录 <small>${d.chapters.filter(x=>x.confirmed).length} / ${d.chapters.length}</small></h3>
        ${btn('全部收起','data-fold-all','small')}</header>${nav}</aside>
    <section class="panel bw-chapter">
      <div data-tools>${chapterTools(c)}</div>
      <iframe title="整本标书 DOCX 编辑区" class="bw-office"></iframe>
    </section></div>`;
  }
  function chapterTools(c){
    const attached=d.files.filter(f=>f.chapterId===c.id);
    const files=attached.map(f=>`<div class="bw-file"><span>${e(f.name)}<small>${e(f.origin||'手动上传')} ${e(f.validTo||'')}</small></span>
      ${row(link('预览','/api'+base+'/files/'+f.id),f.fileId?'':action('入库申请','propose:'+f.id),action('移除','detach:'+f.id))}</div>`).join('');
    return `<header><strong>${e([c.number,c.title].filter(Boolean).join(' '))}</strong>
    <small data-saved role="status">${office?(dirty?'未保存':'已载入'):'正在打开文档…'}</small>
    ${row(action('保存整本','save'),action('确认本章','confirm',true),action('下一章','next'))}</header>
    ${notes([...(c.changed?['招标要求有变化，请复核本章内容。']:[]),...(d.mustAnalyze?['原件有变化，请到招标原件重新分析。']:[])])}
    ${c.reason?row(notes(['旧稿已排除此章，成稿只保留标题和“不适用”。原因是'+c.reason]),action('恢复本章内容','restoreChapter')):''}
    ${c.pricingEnabled&&d.reprice?notes(['报价要求已变更。请按补遗修正数据，重新核算并确认。']):''}
    <div class="bw-options">
    ${c.pricingEnabled?detail('报价明细','<div data-price></div>'):''}
    ${detail('证明与附件 · '+attached.length,files+row(action('从标库选择','library'),'<input aria-label="证明附件" type="file" name="proof" multiple accept=".pdf,.jpg,.jpeg,.png">',
      has('tender.sensitive')?'<label><input type="checkbox" name="sensitive"> 敏感原件</label>':'',action('上传附件','attach'))+'<div data-library></div>')}
    ${detail('AI 方案编写',controls()+field('建议参数与编写要求',area('parameters',c.parameters,4,'data-edit placeholder="可先获取建议，核实投入和工期后再生成。"'))+
      row(action('获取参数建议','suggest'),'<label><input type="checkbox" name="accepted"> 已确认参数可发送</label>',action('生成本章正文','generate',true))+'<div data-generated></div>')}
    </div>
    `;
  }
  let office=null,changes=0;
  function jump(){
    if(!office)throw new Error('文档尚未打开，请稍候。');
    if(!office.jump(d.chapters.indexOf(chapter())+1))throw new Error('章节书签已变更，请撤销标题修改。');
  }
  function openOffice(){
    const frame=$('.bw-office');
    const failed=()=>{if(frame.isConnected)message('DOCX 编辑器打开失败，请重新进入逐章编制。',true);};
    const loaded=new Promise(resolve=>frame.onload=resolve);
    frame.src='/bid-office/frame.html?v=body1';
    const file=fetch('/api'+base+'/office?revision='+d.revision,{cache:'no-store'}).then(async r=>{
      if(!r.ok)throw new Error((await r.json()).error||'读取工作稿失败。');
      return r.arrayBuffer();
    });
    Promise.all([loaded,file]).then(([,bytes])=>{
      if(!frame.isConnected)return;
      frame.contentWindow.openBidEditor(bytes,{
        title:d.title+'.docx',failed,hasChanges:()=>frame.isConnected&&(dirty||pricing?.isDirty()),
        ready(api){
          if(!frame.isConnected)return;
          office=api;
          $('[data-saved]').textContent='已载入';
          try{jump();}catch(err){message(err.message,true);}
        },
        changed(){
          if(!frame.isConnected)return;
          dirty=true;changes++;
          $('[data-saved]').textContent='未保存';
        },
        save(){if(frame.isConnected&&!wait)run('save');}
      });
    }).catch(err=>{if(frame.isConnected)message(err.message||'文档打开失败。',true);});
  }
  function selectChapter(id){
    if(pricing?.isDirty())throw new Error('请先核算并保存报价。');
    current=id;
    $('[data-tools]').innerHTML=chapterTools(chapter());
    mountPrice();
    syncTree(true);
    jump();
    const buttons=all('.bw-jump');
    buttons.forEach((b,i)=>{
      if(d.chapters[i].id===id)b.setAttribute('aria-current','true');
      else b.removeAttribute('aria-current');
    });
    buttons[d.chapters.indexOf(chapter())].scrollIntoView({block:'nearest'});
  }
  function mountPrice(){
    pricing=null;
    if($('[data-price]'))pricing=mountPricing($('[data-price]'),{price:d.price,headers:d.headers,revision:d.revision,url:'/api'+base+'/price',
      beforeSave:async()=>dirty?save():d.revision,onSaved:async()=>{await refresh();message('报价已确认，投标函及关联金额已更新。');},onError:text=>message(text,true)});
  }
  function draw(){
    const scroll=$('.bw-layout aside')?.scrollTop;
    cycle++;pricing=null;dirty=false;
    if(mode==='edit'&&!chapter())current=d.chapters[0]?.id;
    root.innerHTML=top()+(mode==='source'?source():mode==='format'?'<div data-format></div>':mode==='outline'?directory():mode==='edit'?chapterEditor(chapter()):'<div data-review></div>');
    if(mode==='format')mountFormat($('[data-format]'),{
      draft:d,modelSelect,api:()=>api(base+'/formats'),post,message,progress:showProgress,
      apply:async(format,selectedModel)=>{
        model=selectedModel;
        const reviewed=!!d.sources.length;
        if(!d.formatReady||JSON.stringify(format)!==JSON.stringify(validateFormat(d.format))){
          const saved=await post('/format',{format,reviewed},'PUT');
          d.revision=saved.revision;d.format=format;d.formatReady=reviewed;
          $('.bw-project small span').textContent='工作稿 V'+d.revision;
        }
        if(!reviewed){
          await refresh('source');
          message('已选用「'+format.name+'」，请导入招标文件。');
        }else if(!d.mustAnalyze&&(d.chapters.length||proposal)){
          await refresh(proposal?'outline':'edit');
          message('已应用标书格式，请核对文档排版。');
        }else await perform('analyze');
        root.scrollIntoView({block:'start'});
      }
    });
    if(mode==='outline'||mode==='edit')syncTree(true);
    office=null;
    if(mode==='edit')openOffice();
    const nav=$('.bw-layout aside'),active=nav?.querySelector('[aria-current=true]');
    if(active){
      nav.scrollTop=scroll||0;
      const y=active.getBoundingClientRect().top-nav.getBoundingClientRect().top;
      if(y<nav.querySelector('header').offsetHeight||y+active.offsetHeight>nav.clientHeight)
        nav.scrollTop+=y-nav.clientHeight/2;
    }
    mountPrice();
    if($('[data-review]'))refreshReview(cycle).catch(err=>message(err.message,true));
  }
  async function refresh(next=mode){
    d=await api(base);mode=next;proposal=d.proposal;
    if(mode==='outline')outline=structuredClone(proposal?.chapters||d.chapters);
    draw();
  }
  function readDirectory(){
    return all('[data-idx]').map(div=>{
      const item={...outline[Number(div.dataset.idx)]};
      for(const el of div.querySelectorAll('[name]'))item[el.name]=el.name==='level'?Number(el.value):el.value;
      return item;
    });
  }
  function syncTree(reveal=false){
    const editing=mode==='edit';
    const rows=all(editing?'[data-node]':'[data-idx]'),items=editing?d.chapters:readDirectory();
    if(editing&&reveal){
      const index=items.findIndex(c=>c.id===current);
      let depth=items[index]?.level;
      for(let i=index-1;i>=0&&depth>1&&items[i].volume===items[index].volume;i--){
        if(items[i].level>=depth)continue;
        rows[i].querySelector('[data-fold]').setAttribute('aria-expanded','true');
        depth=items[i].level;
      }
    }
    let closed=0,parents=0,collapsed=0;
    rows.forEach((row,i)=>{
      const {volume,level}=items[i],next=items[i+1];
      const parent=next&&next.volume===volume&&next.level>level;
      if(i===0||items[i-1].volume!==volume||level<=closed)closed=0;
      row.hidden=!!closed;
      if(!editing)row.className='bw-ch bw-level-'+level;
      const button=row.querySelector('[data-fold]');
      button.disabled=!parent;
      if(!parent)button.setAttribute('aria-expanded','true');
      const open=button.getAttribute('aria-expanded')==='true';
      button.setAttribute('aria-label',open?'收起子目录':'展开子目录');
      if(editing){
        if(open)folded.delete(items[i].id);else folded.add(items[i].id);
      }
      if(parent)parents++;
      if(!open){collapsed++;if(!closed)closed=level;}
    });
    const toggle=$('[data-fold-all]');
    toggle.disabled=!parents;
    toggle.textContent=collapsed?'全部展开':'全部收起';
    toggle.setAttribute('aria-expanded',String(!collapsed));
  }
  function applyNumbers(numbers){
    const inputs=all('[name=number]');
    let count=0;
    inputs.forEach((el,i)=>{
      const changed=el.value!==numbers[i];
      el.classList.toggle('bw-renumbered',changed&&!!previousNumbers);
      if(changed){el.value=numbers[i];count++;}
      outline[i].number=numbers[i];
    });
    $('[data-undo-number]').disabled=!previousNumbers;
    $('[data-number-note]').textContent=previousNumbers?
      (count?'已同步更新 '+count+' 处编号，请核对招标要求。':'已修改本项编号，后续编号未变。'):'已撤销上次改号。';
    dirty=true;
  }
  root.addEventListener('change',ev=>{
    if(mode!=='outline')return;
    const el=ev.target;
    if(el.matches('[data-auto-number]')){
      automatic=el.checked;
      $('[data-number-note]').textContent=numberHint();
    }else if(el.name==='number'){
      const i=Number(el.closest('[data-idx]').dataset.idx);
      const rows=readDirectory(),value=el.value.trim();
      rows[i].number=outline[i].number||'';
      el.value=value;
      if(value===rows[i].number)return;
      previousNumbers=rows.map(x=>x.number);
      applyNumbers(automatic?renumber(rows,i,value):rows.map((row,j)=>j===i?value:row.number));
    }else if(el.name==='level'||el.name==='volume')syncTree();
  });
  root.addEventListener('keydown',ev=>{
    if(mode==='outline'&&!ev.isComposing&&ev.key==='Enter'&&['number','title'].includes(ev.target.name)){
      ev.preventDefault();ev.target.blur();
    }
  });
  async function save({confirmed=false,restore=false,background=false}={}){
    const c=chapter();
    if(!office)throw new Error('请等待文档打开。');
    const data=new FormData();
    const parameters=$('[name=parameters]').value;
    for(const [key,value] of Object.entries({id:c.id,revision:d.revision,confirmed,restore,parameters}))data.append(key,value);
    const frame=$('.bw-office'),status=$('[data-saved]');
    const version=changes;
    let result;
    // A plain save captures the current revision. Let the user carry on typing.
    // Confirming, leaving or changing context must finish with a stable draft.
    if(!background)frame.inert=true;
    try{
      status.textContent='正在整理正文…';
      const packet=await office.save();
      data.append('file',new Blob([packet]),'正文.zip');
      status.textContent='正在保存…';
      result=await api(base+'/office',{method:'POST',data});
    }catch(error){
      status.textContent='保存失败，请重试';
      throw error;
    }finally{frame.inert=false;}
    d.revision=result.revision;c.parameters=parameters;
    $('.bw-project small span').textContent='工作稿 V'+d.revision;
    const labels=all('.bw-jump small');
    d.chapters.forEach((x,i)=>{
      Object.assign(x,result.states[i]);
      labels[i].textContent=x.confirmed?(x.reason?'不适用':'已确认'):x.changed?'有变更':'待确认';
      labels[i].className=x.confirmed?'bw-good':x.changed?'bw-risk':'';
    });
    $('.bw-layout aside h3 small').textContent=d.chapters.filter(x=>x.confirmed).length+' / '+d.chapters.length;
    dirty=changes!==version||parameters!==$('[name=parameters]').value;
    if(dirty){
      status.textContent='有新修改未保存';
      if(background)return {sync:false};
      throw new Error('保存期间有新的编辑，请再次保存整本。');
    }
    status.textContent='已保存';
    return result;
  }
  async function leave(){
    if(pricing?.isDirty())throw new Error('报价有未确认的改动，请先核算并保存。');
    if(mode==='edit'&&dirty){await save();d=await api(base);}
    if(mode==='outline'&&dirty&&!confirm('离开后将放弃本次未确认的目录调整，继续吗？'))return false;
    return true;
  }
  let uploading=[];
  async function uploadNext(){
    while(uploading.length){
      const {file,kind}=uploading[0],data=new FormData();
      data.append('file',file);
      showProgress('识别中 · '+file.name);
      if(!$('[name=excerpt]')){
        const result=await api(url+'/sources/preview',{method:'POST',data});
        if(!result.text||result.notices?.length||result.oversized){
          $('[data-manual]').innerHTML=notes(result.notices)+field('核对识别内容 · '+file.name,area('excerpt',result.text,10))+
            row(action('确认摘录并导入','manual',true),action('跳过此份','skip'));
          message('请核对原文后继续。');return;
        }
        data.append('extracted',result.text);
      }else data.append('extracted',$('[name=excerpt]').value);
      data.append('kind',kind);data.append('revision',d.revision);
      showProgress('正在保存原件 · '+file.name);
      const result=await api(url+'/sources',{method:'POST',data});
      d.revision=result.revision;uploading.shift();$('[data-manual]').replaceChildren();
    }
    await refresh('source');message('原件已保存，请按招标文件核对格式要求。');
  }
  async function library(page=1){
    const query=$('[name=searchLibrary]')?.value??'';
    const result=await api(url+'/library?q='+encodeURIComponent(query)+'&page='+page);
    const records=result.items.map(item=>`<div class="bw-req"><b>${e(item.title)}</b><small> ${e(item.branchName||item.supplierName)} ${e(item.validTo||'')}</small>
      ${item.files.map(f=>`<div class="bw-file"><label><input type="checkbox" name="proofId" value="${f.id}"> ${e(f.name)}</label>${link('预览','/api/tenders/library/files/'+f.id+'?draftId='+d.id+'&preview=1')}</div>`).join('')}</div>`).join('');
    $('[data-library]').innerHTML=row(field('标库检索',input('searchLibrary',query,'placeholder="证书、供应商或业绩"')),action('查找','library'),action('收起','closeLibrary'))+
      (records||'<p>没有符合条件的资料。</p>')+row(page>1?action('上一页','library:'+(page-1)):'',result.hasMore?action('下一页','library:'+(page+1)):'',action('引用所选资料','cite',true));
  }
  let job;
  async function refreshReview(n){
    const result=await api(base+'/check');
    if(!root.isConnected||cycle!==n)return;
    job=result;
    const box=$('[data-review]'),info=job.detail||{};
    if(d.archiveId){box.innerHTML=panel('本版已归档',row(linkBtn('下载文件或补传签章版',archiveUrl(d.archiveId),'primary')));return;}
    if(job.state==='running'){
      box.replaceChildren();
      showProgress('正在生成并核对成稿 · '+(info.progress||'正在排队或排版，可离开后再回来查看。'));
      setTimeout(()=>{if(root.isConnected&&cycle===n)refreshReview(n).catch(err=>message(err.message,true));},2700);return;
    }
    message('');
    if(job.state!=='ready'){
      box.innerHTML=panel('生成与核验',notes(info.message?[info.message]:[]),'<p>按确认的目录生成 Word 和 PDF，核对附件、原表、金额与章节完整性。</p>',
        row(action('生成预览并核验','render',true),action('返回编制','step:edit')));return;
    }
    if(info.reviewModel)model=info.reviewModel;
    const issues=info.issues;
    const errors=issues.filter(i=>i.level==='error').length;
    const risk=issues.filter(i=>i.level==='risk').length;
    const list=issues.map((i,n)=>`<div class="bw-file"><span><b class="bw-${i.level}">${({error:'必须修正',risk:'需复核',tip:'建议'})[i.level]}</b>　${e(i.title)} ${e(i.message)}</span>${i.level==='risk'?'<label><input type="checkbox" name="resolved" value="'+n+'"> 已核实</label>':''}${i.chapterId?action('定位章节','chapter:'+i.chapterId):''}</div>`).join('');
    box.innerHTML=panel('成稿预览 · V'+d.revision,
      row(...job.outputs.filter(f=>f.kind==='pdf').map(f=>link(f.name,'/api'+base+'/preview/'+f.id)),action('重新生成','render')),
      '<p>请核对 PDF 中的目录、页码、表格和签章位置。编辑后需要重新生成。</p>')+
      panel('核验结果 · '+errors+' 项错误，'+risk+' 项待复核',list)+
      (info.ai==='pending'?panel('脱敏内容核验',detail('预览拟发送的内容 · '+info.packets.length+' 段',info.packets.map(p=>`<h3>${e(p.title)}</h3><pre>${e(p.requirements)}\n\n${e(p.text)}</pre>`).join('')),
      '<p>只发送上方摘录。若发现敏感信息，请返回章节修改后重新生成。</p>',controls(),'<label><input type="checkbox" name="consent"> 已核对脱敏内容，允许发送给所选模型</label>',row(action(info.reviewed?'继续核验 · 已完成 '+info.reviewed+' / '+info.packets.length:'AI 核验成稿','review',true))):
      panel('核验状态',info.ai==='done'?'AI 已核验脱敏内容。':'没有可发送的正文，本次只执行本地检查，请人工核对。'))+
      panel('正式导出与归档','<label><input type="checkbox" name="ack"> 已逐项核实疑点、原表及签章位置，确认使用本版。</label>',
      row(action('正式导出并归档','archive',true,errors||info.ai==='pending'?'disabled':''),action('继续编制','step:edit')));
  }
  async function chooseRollback(b){
    const {preview,confirm,signal,close,position}=openConfirmPopover(b,{
      title:'回退工作稿 V'+d.revision,description:'正在核对本版记录…',label:'确认回退',pending:true});
    try{
      const plan=await api(base+'/rollback');
      if(signal.aborted||!b.isConnected)return;
      if(plan.revision!==d.revision||!plan.targets.length)throw new Error('工作稿已变化，请刷新后重试。');
      const options=plan.targets.map(id=>({id,label:steps[id]}));
      preview.innerHTML='<div>'+field('回退到',select('target',options,'','请选择目标步骤'))+'</div><div></div>';
      const choice=preview.querySelector('select'),summary=preview.lastElementChild;
      const scope={
        edit:'保留已保存的章节、报价和附件。清除核验记录及预览成稿。',
        outline:'保留已保存的目录和原表，需重新确认目录。清除章节内容、报价、附件（'+plan.proofCount+' 份）和核验成稿。',
        format:'保留本稿格式，删除 '+plan.sourceCount+' 份招标原件和补遗、目录、编制内容、报价、附件及核验成稿。',
        source:'保留本稿格式、招标原件和补遗。清除格式核对记录、目录、章节内容、报价、附件（'+plan.proofCount+' 份）和核验成稿。'
      };
      const signed=plan.signedCount?'和 '+plan.signedCount+' 份签章版':'';
      const archive=plan.archiveId?'本版正式归档、内部报告'+signed+'将一并删除。':'';
      choice.onchange=()=>{
        confirm.disabled=!choice.value;
        summary.innerHTML=choice.value?'<br><p>'+e(scope[choice.value])+'</p>'+
          (archive?'<p class="error">'+e(archive)+'</p>':'')+
          '历史归档保留。未保存的修改会丢失，<b>回退不可撤销。</b>':'';
        position();
      };
      confirm.onclick=()=>{
        if(signal.aborted||!choice.value||wait||!b.isConnected)return;
        close();run('rollback',{target:choice.value,token:plan.token,confirmed:true});
      };
      choice.focus({preventScroll:true});
    }catch(err){preview.textContent=err.message;}
    if(!signal.aborted)position();
  }
  async function perform(op,val){
    if(op==='rollback'){
      await post('/rollback',val);
      cycle++;job=null;uploading=[];dirty=false;current=proposal=outline=pricing=null;
      root.innerHTML='<div data-msg role="status">回退成功，正在加载…</div>';
      try{await refresh(val.target);}
      catch{throw new Error('回退已完成，请刷新页面查看最新工作稿。');}
      message('已回退到「'+steps[val.target]+'」，后续记录已删除。');return;
    }
    const i=Number(val);
    if(op==='chapter'&&office){
      if(pricing?.isDirty())throw new Error('请先核算并保存报价。');
      if($('[name=parameters]').value!==(chapter().parameters||'')){
        const result=await save();
        if(result.sync){current=val;return refresh();}
      }
      return selectChapter(val);
    }
    if(op==='step'||op==='chapter'){
      if(!await leave())return;
      if(op==='chapter'){mode='edit';current=val;}
      else{
        mode=val;
        if(mode==='outline')outline=structuredClone(proposal?.chapters||d.chapters);
      }
      draw();root.scrollIntoView({block:'start'});return;
    }
    if(op==='upload'){
      const selected=[...$('[name=source]').files];
      if(!selected.length)throw new Error('请选择原件。');
      uploading=selected.map(file=>({file,kind:$('[name=kind]').value}));
      $('[data-manual]').replaceChildren();return uploadNext();
    }
    if(op==='manual')return uploadNext();
    if(op==='skip'){uploading.shift();$('[data-manual]').replaceChildren();return uploadNext();}
    if(op==='text'){
      const r=await api(url+'/sources/'+i+'/text');$('[data-excerpt]').innerHTML=detail('已识别内容','<pre>'+e(r.text)+'</pre>',true);return;
    }
    if(op==='remove'){
      await api(url+'/sources/'+i,{method:'DELETE',data:{revision:d.revision}});return refresh();
    }
    if(op==='analyze'){
      model=modelName();showProgress('正在识别目录、原表及适用条款…');
      proposal=await post('/analyze',{model});
      if(!d.chapters.length)d.mustAnalyze=false;
      outline=structuredClone(proposal.chapters);mode='outline';draw();return;
    }
    if(['add','up','down','drop','confirmOutline'].includes(op)){
      outline=readDirectory();
      if(op==='confirmOutline'){
        const chapters=outline.map(({id,title,volume,number,level})=>({id,title,volume,number,level}));
        await post('/outline',{chapters,token:proposal?.token},'PUT');
        await refresh('edit');root.scrollIntoView({block:'start'});message('目录已确认，可逐章编制。');return;
      }
      if(op==='add')outline.push({title:'',number:'',level:1,volume:''});
      if(op==='drop')outline.splice(i,1);
      const j=op==='up'?i-1:i+1;
      if((op==='up'||op==='down')&&outline[j])[outline[i],outline[j]]=[outline[j],outline[i]];
      draw();dirty=true;
      if(op==='add')all('[name=title]').at(-1)?.focus();
      return;
    }
    if(op==='propose'){
      if(!await leave())return;
      root.dataset.id=d.id;root.dataset.revision=d.revision;
      const result=await proposeTenderMaterial(root,d.files.find(f=>f.id===i));
      if(result){await refresh();message('已提交入库申请，可再次打开查看进度。');}
      return;
    }
    if(op==='library')return library(i||1);
    if(op==='closeLibrary'){$('[data-library]').replaceChildren();return;}
    if(op==='restoreChapter'){
      if(pricing?.isDirty())throw new Error('请先核算并保存报价。');
      await save({restore:true});
      await refresh();
      message('本章已恢复，请复核后确认。');return;
    }
    if(['save','confirm','next'].includes(op)){
      if(pricing?.isDirty())throw new Error('请先核算并确认报价。');
      if(op==='next'&&!dirty){
        const index=d.chapters.indexOf(chapter());
        return selectChapter(d.chapters[index+1]?.id||d.chapters[0].id);
      }
      const result=await save({confirmed:op==='confirm',background:op==='save'});
      if(op==='next'){
        const index=d.chapters.findIndex(c=>c.id===current);
        current=d.chapters[index+1]?.id||d.chapters[0].id;
      }
      if(result.sync){
        // No new edits may slip in while replacing the editor with linked field updates.
        const frame=$('.bw-office');
        frame.inert=true;
        try{await refresh();}
        finally{frame.inert=false;}
      }else if(op==='next')selectChapter(current);
      return;
    }
    if(['attach','detach','cite'].includes(op)){
      if(!await leave())return;
      if(op==='cite')await post('/cite',{id:current,fileIds:all('[name=proofId]:checked').map(x=>Number(x.value))});
      if(op==='detach')await post('/files/'+i,{},'DELETE');
      if(op==='attach'){
        const attached=[...$('[name=proof]').files];if(!attached.length)throw new Error('请选择需要插入的证明。');
        for(const file of attached){
          const data=new FormData();data.append('file',file);data.append('revision',d.revision);data.append('id',current);
          data.append('sensitive',String(!!$('[name=sensitive]')?.checked));
          const next=await api(base+'/files',{method:'POST',data});d.revision=next.revision;
        }
      }
      return refresh();
    }
    if(op==='suggest'||op==='generate'){
      model=modelName();if(!model)throw new Error('请先选择模型。');
      const a=$('[name=parameters]');
      showProgress(op==='suggest'?'正在生成本章参数建议…':'正在生成本章正文…');
      const original=a.value;
      const r=await post('/ai',{id:current,model,action:op,parameters:original,accepted:$('[name=accepted]').checked});
      if(original!==a.value)throw new Error('编写参数已修改，请按最新参数重试。');
      if(op==='suggest'){a.value=r.text;$('[name=accepted]').checked=false;dirty=true;message('建议已填入，请核实后确认。');}
      else{$('[data-generated]').innerHTML=field('候选正文',area('candidate',r.text,10))+row(action('插入光标处','use',true),action('放弃','discard'));message('核对候选内容后再采用。');}
      return;
    }
    if(['use','discard'].includes(op)){
      if(op!=='discard'){
        if(!office?.insert($('[name=candidate]').value))throw new Error('请先在文档中选择插入位置。');
        $('[data-generated]').closest('details').open=false;
      }
      $('[data-generated]').replaceChildren();return;
    }
    if(op==='render'){showProgress('正在提交排版任务…');await post('/check');return refreshReview(cycle);}
    if(op==='review'){
      if(!$('[name=consent]').checked||!modelName())throw new Error('请选择模型并确认脱敏内容。');
      model=modelName();
      let token=job.token;
      try{
        for(let i=job.detail.reviewed||0;i<job.detail.packets.length&&root.isConnected;i++){
          showProgress('正在核验第 '+(i+1)+' / '+job.detail.packets.length+' 段，已完成的结果会保留。',i,job.detail.packets.length);
          const result=await post('/review',{token,consent:true,model});
          token=result.token;
          if(result.done)break;
        }
      }catch(err){await refreshReview(cycle);throw err;}
      return refresh();
    }
    if(op==='archive'){
      if(!$('[name=ack]').checked)throw new Error('请先逐项核实风险和签章位置。');
      if($('[name=resolved]:not(:checked)'))throw new Error('请逐项复核并勾选所有疑点。');
      showProgress('正在归档本版成稿和内部报告…');
      const resolved=all('[name=resolved]:checked').map(el=>Number(el.value));
      const result=await post('/archive',{token:job.token,acknowledged:true,resolved});location.hash=archiveUrl(result.id);
    }
  }
  root.addEventListener('input',ev=>{
    if(ev.target.matches('[data-auto-number]'))return;
    if(ev.target.matches('[data-edit]')||mode==='outline')dirty=true;
    if(ev.target.name==='parameters'){changes++;$('[data-saved]').textContent='未保存';$('[name=accepted]').checked=false;$('[data-generated]').replaceChildren();}
  });
  async function run(op,val){
    wait=true;root.setAttribute('aria-busy','true');message('');
    try{await perform(op,val);}
    catch(err){message(err.message,true);}
    finally{wait=false;root.removeAttribute('aria-busy');}
  }
  root.addEventListener('click',ev=>{
    if(wait||$('[data-format]')?.inert)return;
    const treeButton=ev.target.closest('[data-fold],[data-fold-all],[data-undo-number]');
    if(treeButton){
      if(treeButton.hasAttribute('data-undo-number')){
        const before=previousNumbers;previousNumbers=null;
        if(before)applyNumbers(before);
      }else{
        const buttons=treeButton.hasAttribute('data-fold-all')?all('[data-fold]'):[treeButton];
        const open=treeButton.getAttribute('aria-expanded')!=='true';
        for(const button of buttons)button.setAttribute('aria-expanded',String(open));
        syncTree();
      }
      return;
    }
    const b=ev.target.closest('[data-bid]');if(!b)return;
    const [op,val]=b.dataset.bid.split(':');
    if(op==='rollback')return chooseRollback(b);
    if(!['drop','remove','detach'].includes(op))return run(op,val);
    let title,description;
    if(op==='drop'){
      const name=b.closest('[data-idx]').querySelector('[name=title]').value.trim();
      title='确认移除章节？';
      description='确认目录后，将移除'+(name?'「'+name+'」':'此章节')+'及其工作稿内容。';
    }else if(op==='remove'){
      title='确认移除招标原件？';
      description='从本工作稿移除此原件，已归档版本保持不变。';
    }else{
      title='确认移除附件？';
      description='仅移除本章的附件，标库原件不受影响。';
    }
    const {confirm,close,signal}=openConfirmPopover(b,{title,description,label:'确认移除'});
    confirm.onclick=()=>{
      if(signal.aborted)return;
      close();
      if(b.isConnected&&!wait)run(op,val);
    };
  });
  draw();
}

