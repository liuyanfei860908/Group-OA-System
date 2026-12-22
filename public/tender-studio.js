import {api} from './client.js';
import {escape as esc,table,linkBtn,select,field,btn,time,routeUrl} from './ui.js';
import {sectionRange} from './tender-clauses.js';
const steps=['招标解析','条款确认','资料准备','报价编制','标书生成','智能审查','定稿归档'];
const button=(text,op,primary=false)=>btn(text,'data-op="'+op+'"','small'+(primary?' primary':''));
const go=i=>btn((i+1)+'　'+steps[i],'data-step="'+i+'"','small');
const post=(url,data)=>api(url,{method:'POST',data});
const line=(...items)=>'<div class="button-group">'+items.join('')+'</div>';
const box=(title,inner)=>'<section class="panel exchange-card"><h2>'+title+'</h2>'+inner+'</section>';
const options=items=>items.map(x=>'<option>'+esc(x)+'</option>').join('');
const stats=items=>'<div class="bid-stats">'+items.map(([k,v])=>'<div><small>'+esc(k)+'</small><strong>'+esc(v)+'</strong></div>').join('')+'</div>';
const due=x=>!x?'未设置':Date.parse(x)<Date.now()?'已截止':'剩 '+Math.ceil((Date.parse(x)-Date.now())/3600000)+' 小时';

export async function dashboard(){
  const rows=await api('/tenders/lots/dashboard').then(r=>r.items);
  rows.sort((a,b)=>(Date.parse(a.deadline)||Infinity)-(Date.parse(b.deadline)||Infinity));
  const count=fn=>rows.filter(fn).length;
  const won=count(r=>r.result==='won'),lost=count(r=>r.result==='lost');
  return stats([['获批标包',rows.length],['72 小时内截止',count(r=>!r.archived&&Date.parse(r.deadline)>Date.now()&&Date.parse(r.deadline)<Date.now()+259200000)],['已起草',count(r=>r.written)],['当前版已归档',count(r=>r.archived)],
    ['已出结果',won+lost],['中标',won],['未中标',lost],['中标率',won+lost?(100*won/(won+lost)).toFixed(1)+'%':'—']])+
    '<section class="panel"><div class="panel-head"><h2>标包进度</h2></div>'+table([
      ['项目 / 标包',r=>esc(r.label)],['投标截止',r=>esc(time(r.deadline))+'<small class="secondary">'+due(r.deadline)+'</small>'],
      ['制作进度',r=>r.archived?'已归档':r.clauses&&!r.missing?'待核验':r.clauses?'逐章编制':r.draft?'待解析':'未开始'],
      ['已确认 / 章节',r=>r.confirmed+' / '+(r.clauses||0)],
      ['待处理 / 有变更',r=>r.draft?linkBtn(r.missing+' / '+r.risks,routeUrl('tenders/'+r.draft,{view:'make',step:r.missing?2:5}),'small'):'—'],['投标结果',r=>({won:'中标',lost:'未中标',pending:'待登记',withdrawn:'撤回',cancelled:'取消'})[r.result]||'待登记'],
      ['操作',r=>linkBtn(r.draft?'继续制作':'进入制作',routeUrl('tenders'+(r.draft?'/'+r.draft:''),{view:'make',lotId:r.id,step:r.clauses&&!r.missing?5:r.clauses?2:0}),'small primary')]
    ],rows,'暂无可制作的标包')+'</section>';
}

export function studioLayout(form,d,labels){
  const children=[...form.children];
  const lot=d.approvedLot;
  const bar=document.createElement('div');
  bar.className='panel bid-top';
  bar.innerHTML='<div class="bid-line"><strong>'+esc(lot.projectName)+' / '+esc(lot.name)+'</strong><span>'+due(lot.deadline)+'</span><span data-save></span>'+button('保存工作稿','save',true)+'</div>'+
    '<nav>'+steps.map((_,i)=>go(i)).join('')+'</nav><div data-feedback role="status"></div>';
  form.prepend(bar);
  bar.append(form.querySelector('.form-error'));
  const [source,review,materials,writing]=children;
  const prices=document.createElement('section'),checks=document.createElement('section'),final=document.createElement('section');
  prices.innerHTML=box('报价编制','<div data-price></div>');
  checks.innerHTML=box('智能审查',line(button('重新检查','check',true),button('AI 交叉审查','aiCheck'),button('下载内部审查报告','report'),button('导出偏差核对表','deviation'))+
    '<p class="secondary">成稿在本地比对。AI 独立核对招标要求与已确认摘要，未读取工作稿。</p><div data-report></div>');
  final.innerHTML=box('定稿与归档','<div data-layout></div><p>预览后请核实模板、报价、签章与附件。正式文件不含内部报告。</p><div class="button-group" data-final></div>');
  final.querySelector('[data-final]').append(form.querySelector('[value=preview]'),form.querySelector('[value=archive]'));
  final.firstChild.append(form.querySelector('[data-tender-output]'));
  bar.append(form.querySelector('[data-tender-status]'));
  source.querySelector('[value=analyze]').replaceWith(document.createRange().createContextualFragment(button('分析招标要求','analyze',true)));
  source.insertAdjacentHTML('beforeend','<label><input type="checkbox" data-auto checked> 确认本批招标文件后自动分析</label><div class="form-grid">'+field('写作模型',select('writer',labels,'','沿用分析模型'))+field('复查模型',select('checker',labels,'','沿用分析模型'))+'</div>');
  materials.insertAdjacentHTML('afterbegin','<details open><summary>知识库推荐</summary><div data-recommend></div></details>');
  writing.insertAdjacentHTML('afterbegin','<div data-chapter></div>');
  writing.insertAdjacentHTML('beforeend',line(button('扩写选段','扩写'),button('精简选段','精简'),button('润色选段','润色'),button('版本记录','versions'),button('常用资料','patterns'))+'<div data-tools></div>');
  const panels=[source,review,materials,prices,writing,checks,final];
  const grid=document.createElement('div');
  grid.className='bid-grid';
  const main=document.createElement('div');
  main.className='bid-main';
  const side=document.createElement('details');
  side.className='panel bid-side';
  side.open=true;
  side.innerHTML='<summary>AI 助手</summary><button class="btn small bid-width" type="button">加宽助手</button><div class="bid-assistant"><div data-job></div><div data-info></div></div>';
  const widthButton=side.querySelector('.bid-width');
  widthButton.onclick=()=>{
    widthButton.textContent=grid.classList.toggle('bid-wide')?'恢复宽度':'加宽助手';
  };
  grid.append(main,side);
  form.append(grid);
  const containers=panels.map((p,i)=>{
    const node=document.createElement('div');
    node.append(p);
    if(i===1||i===2)node.insertAdjacentHTML('beforeend','<p class="notice bid-empty">请先完成招标解析。</p>');
    main.append(node);
    return node;
  });
  form.insertAdjacentHTML('beforeend','<div class="bid-foot">'+button('上一步','prev')+button('下一步','next',true)+'</div>');
  return containers;
}
const cols={name:'名称',model:'型号',unit:'单位',qty:'数量',price:'单价',rate:'税率 %',expected:'含税合计'};
function priceRow(r={},locked=false){
  return '<tr>'+Object.entries(cols).map(([key,label])=>'<td><input aria-label="'+label+'" data-col="'+key+'" value="'+esc(r[key]??'')+'" '+(locked?'disabled':'')+'></td>').join('')+
    '<td>'+(esc(r.amount)||'—')+'</td><td>'+(locked?'':button('移除','remove'))+'</td></tr>';
}
function pricePanel(q={}){
  const lock=q.locked?' disabled':'';
  return '<p class="secondary">Excel 首行使用下表列名。税率填 13 表示 13%，系统逐行四舍五入到分后汇总。</p>'+
    line('<select data-tax'+lock+'><option value="yes">含税单价</option><option value="no" '+(q.inclusive===false?'selected':'')+'>未税单价</option></select>',
      '<input aria-label="最高限价" data-limit placeholder="最高限价（选填）" value="'+esc(q.limit)+'"'+lock+'>',
      '<input type="file" data-import accept=".xlsx"'+lock+'>')+
    '<div class="bid-scroll"><table><thead><tr>'+Object.values(cols).map(c=>'<th>'+c+'</th>').join('')+'<th>计算合计</th><th></th></tr></thead><tbody>'+ (q.rows||[{}]).map(r=>priceRow(r,q.locked)).join('')+'</tbody></table></div>'+
    (q.total?stats([['未税金额',q.net],['税额',q.tax],['含税合计',q.total]])+'<strong>人民币'+esc(q.capital)+'</strong>':'')+
    (q.locked?line('已锁定',button('解锁修改','unlock')):line(button('增加一行','row'),button('核算','calculate'),button('保存报价','price'),button('确认并锁定','lock',true)));
}

export function bindStudio(form,d,state,labels,save,apply,initial){
  const panels=studioLayout(form,d,labels), find=q=>form.querySelector(q);
  const root='/tenders/drafts/'+d.id, url=root+'/studio', e=form.elements, body=e.content;
  const rev=()=>Number(form.dataset.revision);
  let s=d.studio||{},page=0,timer,dirty=false,saving,task,report,patterns=[],pending,quoteDirty=false;
  const say=t=>find('[data-feedback]').textContent=t;
  const fail=err=>say(err.message);
  const analysis=()=>state.snapshot?state.analysis:null;
  const sectionNames=()=>analysis()?.sections||[];
  const section=()=>find('[data-section]')?.value;
  const chapterRange=name=>sectionRange(body.value,name,sectionNames());
  const drawPrice=q=>find('[data-price]').innerHTML=pricePanel(q);
  drawPrice(s.price);
  const price=()=>({rows:[...find('[data-price] tbody').rows].map(row=>Object.fromEntries([...row.querySelectorAll('input')].map(c=>[c.dataset.col,c.value.trim()]))),limit:find('[data-limit]').value,inclusive:find('[data-tax]').value==='yes'});
  async function saveNow(){
    if(saving)await saving;
    if(!dirty)return;
    if(state.material.busy||state.sources.busy)throw new Error('资料处理中，请稍后保存。');
    dirty=false;
    saving=save().catch(err=>{dirty=true;throw err;}).finally(()=>saving=null);
    await saving;
    find('[data-save]').textContent=dirty?'待保存':'已保存 · V'+rev();
  }
  async function change(data){
    await saveNow();
    const result=await post(url,{...data,revision:rev()});
    s=result.studio;
    form.dataset.revision=result.revision;
    say('已保存 · V'+rev());
  }
  function edited(){
    dirty=true;
    clearTimeout(timer);
    find('[data-save]').textContent='待保存';
    timer=setTimeout(()=>{if(form.isConnected)saveNow().catch(fail);},1400);
  }
  form.addEventListener('input',ev=>{
    if(ev.target.closest('[data-price]'))quoteDirty=true;
    if(['title','content','requirements','notes','model'].includes(ev.target.name))edited();
  });
  function chapters(){
    const chosen=section();
    find('[data-chapter]').innerHTML=line('<select data-section aria-label="章节目录">'+options(sectionNames())+'</select>',button('定位章节','locate'),button('锁定 / 解锁','toggle'),button('生成本章','single'),button('批量起草','write',true))+
      '<p class="secondary">已锁定：'+esc(s.locks?.join('、')||'无')+'　可插入 {{投标总价}}、{{金额大写}}、{{报价表}}。各响应段落用 [R001] 等编号关联。</p>';
    if(sectionNames().includes(chosen))find('[data-section]').value=chosen;
  }
  async function recommend(){
    const target=find('[data-recommend]');
    if(!analysis())return;
    target.textContent='正在本地匹配…';
    const [rec,{items}]=await Promise.all([api(root+'/library/recommend'),api(root+'/materials')]);
    const entries=items.filter(i=>!i.confirmed&&!i.notApplicable&&(i.notes||i.files.length)&&analysis()?.items.some(a=>a.key===i.key));
    if(!target.isConnected)return;
    target.innerHTML=rec.length?'<div class="bid-list">'+rec.map(r=>'<div><strong>'+esc(r.label)+'</strong> · '+esc(r.title)+'<small> '+esc(r.reason)+'</small>'+
      r.files.map(f=>'<label><input type="checkbox" data-cite="'+r.key+'" value="'+Number(f.id)+'"> '+esc(f.name)+'</label>').join('')+'</div>').join('')+'</div>'+button('引用所选证明','cite',true):'暂无匹配，可逐项补充。';
    if(entries.length)target.insertAdjacentHTML('afterbegin','<h3>待核实资料</h3><div class="bid-list">'+entries.map(i=>'<div><label><input type="checkbox" data-summary="'+esc(i.key)+'" value="'+esc(i.notes)+'"> '+esc(i.requirement)+'</label><p>'+esc(i.notes)+'</p>'+i.files.map(f=>linkBtn(f.name,'/api'+root+'/materials/files/'+Number(f.id),'small')).join('')+'</div>').join('')+'</div>'+button('确认所选资料','batch'));
  }
  async function check(){
    await saveNow();
    report=await api(root+'/check');
    find('[data-report]').innerHTML=stats([['阻止定稿',report.errors.length],['需核实',report.risks.length],['已关联评分项',report.scores.filter(x=>x.linked).length+' / '+report.scores.length]])+
      [['errors','严重问题'],['risks','风险提示'],['tips','优化建议'],['signs','签章清单'],['scores','评分覆盖']].map(([key,title])=>'<details open><summary>'+title+' · '+report[key].length+'</summary>'+
        report[key].map(item=>{
          const text=typeof item==='string'?item:item.label+' · '+(item.points||'待核')+' 分 · '+(item.linked?'已关联':'未关联');
          const id=text.match(/R\d{3,}/)?.[0];
          return '<div class="bid-line"><span>'+esc(text)+'</span>'+(id?button('定位','jump-'+id):'')+'</div>';
        }).join('')+'</details>').join('');
  }
  async function resources(layout){
    patterns=await api('/tenders/patterns');
    const list=patterns.filter(p=>(p.category==='Word 模板')===layout);
    const target=find(layout?'[data-layout]':'[data-tools]');
    target.innerHTML='<h3>'+(layout?'交付模板':'个人资料库')+'</h3>'+
      line('<select data-resource><option value="">'+(layout?'集团标准版':'选择资料')+'</option>'+list.map(p=>'<option value="'+p.id+'">'+esc(p.category+' · '+p.title)+'</option>').join('')+'</select>',layout?button('应用模板','template'):button('插入正文','insert'))+
      '<div data-fields></div><details><summary>'+(layout?'上传 Word 模板':'登记技术资料或优秀方案')+'</summary>'+
      (layout?'<p>使用 {{项目名称}}、{{投标单位}}、{{标包编号}}、{{投标总价}}、{{金额大写}} 或自定义字段。{{正文}} 独占一段，未标记时追加在模板末尾。</p><input type="file" accept=".docx" data-doc>':'<select data-kind>'+options(['产品技术','优秀方案'])+'</select><textarea data-snippet rows="6"></textarea>')+
      '<input data-title placeholder="资料名称">'+button('保存到个人库','pattern')+'</details>';
    if(layout&&s.template)target.querySelector('[data-resource]').value=s.template.id;
    mapping(target);
  }
  function mapping(target){
    const p=patterns.find(p=>p.id===Number(target.querySelector('[data-resource]').value));
    target.querySelector('[data-fields]').innerHTML=!p?'':p.category==='Word 模板'?JSON.parse(p.body).filter(k=>k!=='正文').map(k=>field(esc(k),'<input data-key="'+esc(k)+'" value="'+esc(s.template?.id===p.id?s.template.map[k]:k)+'">')).join(''):'<pre>'+esc(p.body)+'</pre>';
  }
  function show(i){
    page=Math.max(0,Math.min(6,i));
    panels.forEach((p,j)=>p.hidden=j!==page);
    form.querySelectorAll('[data-step]').forEach((b,j)=>b.setAttribute('aria-current',j===page?'step':'false'));
    find('[data-op=prev]').disabled=!page;
    find('[data-op=next]').disabled=page===6;
    const items=analysis()?.items||[];
    const risks=items.filter(x=>x.type==='disqualification');
    find('[data-info]').innerHTML='<h3>标包概况<span>'+(s.price?.locked?'报价已锁定':'报价未锁定')+'</span></h3>'+
      '<div>'+esc(d.approvedLot.branchName)+'</div>'+(s.price?.locked?'<p>投标总价 · '+esc(s.price.total)+'</p>':'')+
      (analysis()?'<dl class="bid-summary"><div><dt>招标要求</dt><dd>'+items.length+'</dd></div><div><dt>废标条款</dt><dd>'+risks.length+'</dd></div></dl>':'<p>完成解析并核对结果后显示条款统计。</p>')+
      (risks.length?'<details class="bid-clauses" open><summary>废标条款明细</summary>'+
        risks.map(x=>'<div class="bid-clause"><b>'+esc(x.id)+'</b><span>'+esc(x.requirement)+'</span></div>').join('')+'</details>':'');
    if(page===1)form.dispatchEvent(new Event('bid-review'));
    if(page===2)recommend().catch(fail);
    if(page===4)chapters();
    if(page===5)check().catch(fail);
    if(page===6)resources(true).catch(fail);
  }
  let pollTimer;
  async function poll(){
    clearTimeout(pollTimer);
    if(!form.isConnected)return;
    const previous=task;
    task=await api(root+'/tasks');
    const target=find('[data-job]');
    if(!task.id){target.textContent='准备就绪';return;}
    const running=task.state==='running', done=task.state==='done';
    const stale=task.revision!==rev();
    // Keep the moving highlight and keyboard focus intact across polling updates.
    if(running && previous?.id===task.id && previous.state==='running' && previous.error===task.error){
      const bar=target.querySelector('progress');
      bar.max=task.total;
      bar.value=task.done;
      target.querySelector('h3 span').textContent=task.done+' / '+task.total;
    } else target.innerHTML='<h3>'+({analyze:'条款解析',write:'章节起草',check:'资料复查',polish:'选段优化'})[task.kind]+'<span>'+task.done+' / '+task.total+'</span></h3>'+
      '<div class="bid-progress'+(running?' is-running':'')+'"><progress aria-label="AI 任务进度" max="'+task.total+'" value="'+task.done+'"></progress></div><p>'+esc(task.error||({running:'处理中',paused:'已暂停',done:'已完成',failed:'失败'})[task.state])+'</p>'+
      (running?button('暂停','pause'):stale?'工作稿已有更新，请重新运行。':!done?button('继续 / 重试','resume'):task.kind==='analyze'?button('核对分析结果','adopt',true):
      (task.results||[]).map((r,i)=>'<details><summary>'+esc(r.section||'修改建议')+'</summary><pre>'+esc(r.text)+'</pre>'+(task.kind==='check'?'':button('对照采用','use-'+i))+'</details>').join('')+
      (task.kind==='write'?button('补齐空缺章节并复查','assemble',true):''));
    if(running)pollTimer=setTimeout(()=>poll().catch(fail),2000);
  }
  async function job(kind,extra={}){
    await saveNow();
    const provider=(kind==='check'?e.checker.value:kind==='analyze'?'':e.writer.value)||e.model.value;
    if(!provider)throw new Error('请在招标解析中选择已启用模型。');
    if(!extra.action&&!['analyze','polish'].includes(kind)&&!analysis())throw new Error('请先分析并确认条款。');
    await post(root+'/tasks',{kind,provider,revision:rev(),...extra});
    find('.bid-side').open=true;
    await poll();
  }
  function setBody(value){
    if(value.length>body.maxLength)throw new Error('正文超出长度，请精简。');
    body.value=value;
    body.dispatchEvent(new Event('input',{bubbles:true}));
  }
  function compare(before,after,accept){
    show(4);
    pending={accept,original:body.value,revision:rev()};
    find('[data-tools]').innerHTML='<h3>修改对照</h3><div class="form-grid">'+field('当前正文','<textarea rows="9" readonly>'+esc(before)+'</textarea>')+
      field('候选正文','<textarea rows="9" data-after>'+esc(after)+'</textarea>')+'</div>'+line(button('采用修改','accept',true),button('取消','cancel'));
    find('[data-tools]').scrollIntoView({block:'nearest'});
  }
  function download(name,data){
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob(['\uFEFF',data],{type:'text/plain;charset=utf-8'}));
    a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
  }
  let selection;
  async function act(op,b){
    if(op==='next'||op==='prev'){await saveNow();show(page+(op==='next'?1:-1));return;}
    if(op==='save'){
      if(quoteDirty){await act('price',b);return;}
      dirty=true;await saveNow();return;
    }
    if(op==='analyze'||op==='write'||op==='aiCheck'||op==='single'){
      if(op==='analyze'&&!state.sources.busy){dirty=true;await saveNow();}
      return job(op==='aiCheck'?'check':op==='single'?'write':op,op==='single'?{section:section()}:{});
    }
    if(['扩写','润色','精简'].includes(op)){
      selection=[body.selectionStart,body.selectionEnd];
      const excerpt=body.value.slice(...selection);
      if(!excerpt||excerpt.length>2000||excerpt.trim()===body.value.trim())throw new Error('请选择部分正文作为摘要，最多 2000 字。');
      if(confirm('确认选段不含敏感信息或未确认报价，并允许作为摘要发送给模型？\n'+excerpt))await job('polish',{style:op,excerpt,confirmed:true});
    }
    if(op==='pause'||op==='resume'){await post(root+'/tasks',{action:op,revision:rev()});await poll();}
    if(op==='adopt'){
      if(dirty||task.revision!==rev())throw new Error('工作稿有变化，请重新分析。');
      const a=task.analysis;
      if(!a?.items.length)throw new Error('无可核实条款，请核对原文后重试。');
      const old=analysis()||state.previous;
      const diff=old?[...old.items.filter(i=>!a.items.some(j=>j.key===i.key)).map(i=>'移除或修改：'+i.requirement),...a.items.filter(i=>!old.items.some(j=>j.key===i.key)).map(i=>'新增或修改：'+i.requirement)]:[];
      if(!confirm('共 '+a.items.length+' 条。'+(a.more?'部分内容未识别，请补核。':'')+'确认采用？\n'+diff.join('\n')))return;
      await apply(a);show(1);say('条款已保存，请核对原文、章节和适用范围。');
    }
    if(op==='batch'){
      const chosen=[...form.querySelectorAll('[data-summary]:checked')];
      if(!chosen.length)throw new Error('请选择已核实的资料。');
      if(!confirm('确认所选原件及资料摘要准确，并允许将这些摘要提供给模型？'))return;
      await saveNow();
      for(const c of chosen){
        const result=await api(root+'/materials/'+c.dataset.summary,{method:'PUT',headers:{'X-Draft-Revision':String(rev())},data:{confirmed:true,notes:c.value}});
        form.dataset.revision=result.revision;
        c.disabled=true;
      }
      await state.material.show(analysis().items);
      await recommend();
      say('已确认 '+chosen.length+' 项。');
    }
    if(op==='cite'){
      const groups=new Map();
      for(const c of form.querySelectorAll('[data-cite]:checked'))groups.set(c.dataset.cite,[...(groups.get(c.dataset.cite)||[]),Number(c.value)]);
      await saveNow();
      for(const [key,fileIds] of groups){
        form.dataset.revision=(await post(root+'/library/'+key+'/cite',{fileIds,revision:rev()})).revision;
      }
      await state.material.show(analysis().items);await recommend();say('已引用 '+groups.size+' 项，请核对并确认摘要。');
    }
    if(op==='row')find('[data-price] tbody').insertAdjacentHTML('beforeend',priceRow());
    if(op==='remove')b.closest('tr').remove();
    if(['remove','row'].includes(op))quoteDirty=true;
    if(op==='calculate'){const input=price(),q=await post(url,{...input,action:op});drawPrice({...q,rows:q.rows.map((r,i)=>({...r,expected:input.rows[i].expected}))});}
    if(['unlock','price','lock'].includes(op)){
      if(op==='unlock'&&!confirm('解锁后请重新核对所有报价相关章节。'))return;
      const input=price();
      if(op==='lock'){
        const q=await post(url,{action:'calculate',...input});
        if(!confirm('锁定含税总价 '+q.total+' 元（'+q.capital+'）？'))return;
      }
      await change({action:op==='unlock'?op:'price',locked:op==='lock',...input});
      quoteDirty=false;drawPrice(s.price);show(page);
    }
    if(op==='toggle'){
      if(!section())throw new Error('请先选择章节。');
      await change({action:'locks',section:section(),locked:!s.locks?.includes(section())});chapters();
    }
    if(/^(source|material|text)-R/.test(op)){
      const item=analysis()?.items.find(i=>i.id===op.split('-')[1]);
      if(!item)throw new Error('请先核对当前条款。');
      if(op.startsWith('material-')){
        show(2);find('[data-material-open="'+item.key+'"]')?.click();
        find('[data-material-detail]').scrollIntoView({block:'center'});
      }else{
        const source=op.startsWith('source-'),area=source?e.requirements:body;
        const token=source?item.quote:'['+item.id+']';
        const offset=source?area.value.trim().split('\n').slice(0,item.line-1).join('\n').length:0;
        const idx=area.value.indexOf(token,offset);
        show(source?0:4);area.focus();
        if(idx>=0)area.setSelectionRange(idx,idx+token.length);
        else say('请在「'+item.section+'」对应段落添加 '+token);
      }
    }
    if(op==='locate'||op.startsWith('jump-')){
      const id=op.slice(5),item=analysis()?.items.find(i=>i.id===id);
      if(item&&!body.value.includes('['+id+']')){
        show(1);say(item.id+' · '+item.section+' · '+item.quote);
        [...form.querySelectorAll('[data-tender-items] tr')].find(r=>r.cells[0]?.textContent===id)?.scrollIntoView({block:'center'});return;
      }
      const range=chapterRange(section());
      const start=item?body.value.indexOf('['+id+']'):range?.start;
      if(start==null)throw new Error('正文未找到唯一同名标题。');
      show(4);body.focus();body.setSelectionRange(start,item?start+id.length+2:range.end);
    }
    if(op==='assemble'||op.startsWith('use-')){
      if(task.revision!==rev()||dirty)throw new Error('正文版本已变化，请重新生成。');
      if(op==='assemble'){
        const added=task.results.filter(r=>!chapterRange(r.section)&&!s.locks?.includes(r.section)&&!body.value.includes(r.section));
        if(!added.length)throw new Error('未找到缺失章节，请逐章核对。');
        compare(body.value,body.value+added.map(r=>'\n\n# '+r.section+'\n'+r.text).join(''),setBody);
        pending.review=true;
      }else{
        const r=task.results[Number(op.slice(4))];
        if(r.section&&s.locks?.includes(r.section))throw new Error('章节已锁定。');
        if(!r.section&&!selection)throw new Error('原选区已失效，请重新选择。');
        const range=r.section?chapterRange(r.section):null;
        const [start,end]=r.section?[range?.end??body.value.length,range?.stop??body.value.length]:selection;
        compare(body.value.slice(start,end),r.section&&!range?'\n\n# '+r.section+'\n'+r.text:r.text,x=>setBody(body.value.slice(0,start)+x+(r.section?'\n\n':'')+body.value.slice(end)));
      }
    }
    if(op==='accept'){
      if(!pending||pending.original!==body.value||pending.revision!==rev())throw new Error('正文已修改，请重新对照。');
      const updated=find('[data-after]').value;
      const previous=body.value;
      pending.accept(updated);
      for(const name of s.locks||[]){
        const before=sectionRange(previous,name,sectionNames()),after=chapterRange(name);
        if(before&&(!after||previous.slice(before.start,before.stop).trim()!==body.value.slice(after.start,after.stop).trim())){
          setBody(previous);throw new Error('修改涉及已锁定章节「'+name+'」，请先解锁。');
        }
      }
      await saveNow();
      if(pending.review)await job('check');
    }
    if(op==='accept'||op==='cancel'){pending=null;find('[data-tools]').replaceChildren();}
    if(op==='versions'){
      await saveNow();
      const versions=await api(url+'/versions');
      find('[data-tools]').innerHTML='<h3>版本记录</h3>'+versions.map(v=>line('V'+v.revision,esc(time(v.created_at)),esc(v.total),button('对照正文','restore-'+v.revision))).join('');
    }
    if(op.startsWith('restore-'))compare(body.value,(await api(url+'/versions/'+op.slice(8))).content,setBody);
    if(op==='patterns')await resources(false);
    if(op==='pattern'||op==='template'||op==='insert'){
      const layout=page===6,target=find(layout?'[data-layout]':'[data-tools]');
      const id=Number(target.querySelector('[data-resource]').value);
      if(op==='pattern'){
        const data=new FormData();
        data.set('title',target.querySelector('[data-title]').value);
        data.set('category',layout?'Word 模板':find('[data-kind]').value);
        if(layout)data.set('file',find('[data-doc]').files[0]);else data.set('body',find('[data-snippet]').value);
        const result=await post('/tenders/patterns',data);
        await resources(layout);target.querySelector('[data-resource]').value=result.id;mapping(target);
        say('已登记，请确认后应用。');
      }
      if(op==='template')await change({action:'template',id,map:Object.fromEntries([...target.querySelectorAll('[data-key]')].map(i=>[i.dataset.key,i.value]))});
      if(op==='insert'&&id)compare(body.value,body.value+'\n'+patterns.find(p=>p.id===id).body,setBody);
    }
    if(['check','report','deviation'].includes(op)){
      await check();
      if(op==='report')download('内部审查报告.txt',['严重问题',...report.errors,'风险',...report.risks,'优化建议',...report.tips,'签章',...report.signs,'评分覆盖',...report.scores.map(i=>i.label+(i.linked?' 已关联':' 未关联'))].join('\n'));
      if(op==='deviation')download('商务技术偏差核对表.tsv',['章节\t招标原文\t确认资料\t状态\t偏差（人工核定）',...report.matrix.map(r=>[r.section,r.quote,r.notes,r.status].map(x=>String(x).replace(/[\t\r\n]/g,' ').replace(/^(?=[=+@-])/,"'")).join('\t'))].join('\n'));
    }
  }
  form.addEventListener('click',async ev=>{
    const b=ev.target.closest('[data-op],[data-step]');
    if(!b)return;
    b.disabled=true;say('');
    try{
      if(b.dataset.step!=null){await saveNow();show(Number(b.dataset.step));}
      else await act(b.dataset.op,b);
    }catch(err){fail(err);}finally{b.disabled=b.dataset.op==='prev'?page===0:b.dataset.op==='next'?page===6:false;}
  });
  form.addEventListener('change',async ev=>{
    const t=ev.target;
    if(t.matches('[data-resource]'))mapping(t.closest('[data-tools],[data-layout]'));
    if(t.matches('[data-import]')&&t.files[0]){
      try{
        const data=new FormData();data.set('file',t.files[0]);
        const {rows}=await post(url+'/import',data);
        if(confirm('使用 '+rows.length+' 行报价替换当前表格？')){drawPrice({...price(),rows});quoteDirty=true;}
      }catch(err){fail(err);}
    }
  });
  state.flush=async intent=>{
    await saveNow();
    if(quoteDirty&&['archive','preview'].includes(intent))throw new Error('请先保存报价。');
    if(['preview','archive'].includes(intent)&&Number(find('[data-layout] [data-resource]')?.value||0)!==Number(s.template?.id||0))throw new Error('请先应用模板。');
  };
  form.addEventListener('bid-source-removed',()=>{
    find('[data-save]').textContent='已保存 · V'+rev();
    show(0);
    poll().catch(fail);
  });
  form.addEventListener('bid-sources',()=>{
    if(e.model.value&&find('[data-auto]').checked)act('analyze').catch(fail);
  });
  form.addEventListener('keydown',ev=>{
    if(ev.key==='Enter'&&ev.target.tagName==='INPUT')ev.preventDefault();
  });
  show(Number(initial)||0);
  poll().catch(fail);
}
