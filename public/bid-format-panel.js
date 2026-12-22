import {escape as e,icon,field,select,input,btn} from './ui.js';
import {sections,presets,validateFormat,fonts,sizes,alignments,lineModes} from './bid-format.js';

const choices=dict=>Object.entries(dict).map(([id,label])=>({id,label}));
const sample={title:'投标文件',heading1:'一、技术方案',heading2:'1.1　项目实施计划',heading3:'1.1.1　实施安排',
  body:'我方将根据项目要求制定实施计划，明确各阶段的交付标准，按期完成设备供货、安装调试及验收工作。'};
const option=(id,label)=>btn(label,'data-format-op="'+id+'"','small');

export function mountFormat(root,{draft,modelSelect,api,post,apply,message,progress}){
  let key='body',current=draft.format?'current':'preset0',busy=false;
  const items=new Map(presets.map((format,i)=>['preset'+i,{label:'内置 · '+format.name,format:structuredClone(format)}]));
  if(draft.format)items.set('current',{label:'本标书 · '+draft.format.name,format:structuredClone(draft.format)});
  const selected=()=>items.get(current);
  const $=q=>root.querySelector(q);
  const all=q=>[...root.querySelectorAll(q)];
  const review=!!draft.sources.length;
  const continuing=!draft.mustAnalyze&&(draft.proposal||draft.chapters.length);
  const applyLabel=!review?'选用模板并导入原件':continuing?'应用到本标书':'确认格式并提取大纲';
  const hint=!review?'导入招标文件后可核对原文格式。':continuing?'保留正文和附件，应用后请重新核验成稿。':'核对格式和提取目录时，仅发送对应的脱敏摘录与格式参数。';
  root.innerHTML=`<section class="panel bf-setup">
    <header class="bf-head">
      <h2>${icon('file')}${review?'核对标书格式':'选择标书格式'}</h2>
      <small>${e(draft.lot.branchName)}</small>
      ${btn(applyLabel,'data-format-op="apply"','primary','right')}
    </header>
    <div class="bf-pick">
      ${field('选择模板',select('template',[]))}
      ${field('AI 模型',modelSelect())}
      ${btn(review?'AI 核对格式':'AI 生成模板','data-format-op="suggest"','small','check')}
    </div>
    <div data-evidence></div><div data-reason class="bw-note" role="status" hidden></div>
    <div class="bf-layout">
      <div class="bf-config">
        <div class="bf-name">${field('模板名称',input('formatName','','maxlength="40"'))}
          ${option('copy','发布为共享模板')}${option('update','更新共享模板')}</div>
        <nav aria-label="格式区域">${Object.entries(sections).map(([id,label])=>btn(label,'data-section="'+id+'"','small')).join('')}</nav>
        <div class="bf-grid"></div>
        <small class="bf-note">${icon('lock')}本稿独立保存，不影响共享模板。手动格式和原表对齐方式优先。</small>
      </div>
      <section class="bf-preview" aria-label="排版预览">
        <div class="bf-preview-head"><h3>${icon('eye')}实时预览</h3><small>点击文字切换样式 · 封面留白已压缩</small></div>
        <div class="bf-sheet">
          ${Object.entries(sample).map(([id,label])=>'<p data-sample="'+id+'">'+label+'</p>').join('')}
          <table><tbody><tr><td data-sample="table">实施阶段</td><td data-sample="table">交付成果</td></tr>
          <tr><td data-sample="table">验收</td><td data-sample="table">验收报告</td></tr></tbody></table>
        </div>
      </section>
    </div>
    <footer><small>${hint}</small><small>缺少指定字体时使用替代字体。</small></footer>
  </section>`;

  function menu(){
    $('[name=template]').innerHTML=Array.from(items,([id,t])=>'<option value="'+id+'">'+e(t.label)+'</option>').join('');
    $('[name=template]').value=current;
  }
  function preview(){
    for(const el of all('[data-sample]')){
      const s=selected().format[el.dataset.sample];
      el.classList.toggle('bf-active',el.dataset.sample===key);
      Object.assign(el.style,{fontFamily:'"'+s.font+'",'+(/黑|等线|Sans/.test(s.font)?'sans-serif':'serif'),
        fontSize:s.size+'px',fontWeight:s.bold?'700':'400',textAlign:s.align==='both'?'justify':s.align,
        textIndent:s.indent+'em',lineHeight:s.lineMode==='exact'?s.line+'px':String(s.line),
        paddingTop:(el.dataset.sample==='title'?Math.min(22,s.before):s.before)+'px',paddingBottom:s.after+'px'});
    }
  }
  function controls(){
    const s=selected().format[key];
    const number=(name,label,min,max,unit,step='any')=>field(label,
      '<span class="bf-number">'+input(name,s[name],`type="number" min="${min}" max="${max}" step="${step}" aria-label="${label}（${unit}）" required`)+'<span>'+unit+'</span></span>');
    const common=Object.entries(sizes).sort((a,b)=>b[0]-a[0]).map(([id,label])=>({id,label:label+' · '+id+' 磅'}));
    const exact=s.lineMode==='exact';
    $('.bf-grid').innerHTML=`<section><h3><span aria-hidden="true">Aa</span>字体</h3><div class="bf-fields">
      ${field('字体',select('font',fonts.map(id=>({id,label:id})),s.font))}
      ${field('字形',select('bold',choices({normal:'常规',bold:'加粗'}),s.bold?'bold':'normal'))}
      ${field('字号',select('sizeChoice',common,s.size,'自定义'))}
      ${number('size','磅值',6,72,'磅',.5)}
    </div></section>
    <section><h3><span aria-hidden="true">¶</span>段落</h3><div class="bf-fields">
      ${field('对齐方式',select('align',choices(alignments),s.align))}
      ${number('indent','首行缩进',0,8,'字符')}
      ${field('行距类型',select('lineMode',choices(lineModes),s.lineMode))}
      ${exact?number('line','固定行距',6,120,'磅'):number('line','行距倍数',1,4,'倍')}
      ${number('before','段前',0,180,'磅')}
      ${number('after','段后',0,180,'磅')}
    </div></section>`;
    for(const el of all('[data-section]'))el.setAttribute('aria-pressed',String(el.dataset.section===key));
    preview();
  }
  function display(){
    const t=selected();
    menu();
    $('[name=formatName]').value=t.format.name;
    $('[data-format-op=update]').hidden=!t.mine;
    $('[data-reason]').hidden=!t.reason;
    $('[data-reason]').textContent=t.reason||'';
    controls();
  }
  function valid(){
    const invalid=$('.bf-grid :invalid');
    if(invalid){invalid.reportValidity();return false;}
    return true;
  }
  root.oninput=ev=>{
    const el=ev.target,s=selected().format[key];
    if(el.name==='formatName'){selected().format.name=el.value;return;}
    if(!el.closest('.bf-grid'))return;
    if(el.name==='sizeChoice'){
      if(!el.value){$('[name=size]').select();return;}
      s.size=Number(el.value);$('[name=size]').value=s.size;
    }else if(el.name==='lineMode'){
      s.lineMode=el.value;s.line=el.value==='exact'?Math.ceil(s.size*1.5):1.5;controls();return;
    }else if(el.type==='number'){
      if(!el.validity.valid)return;
      s[el.name]=el.valueAsNumber;
      if(el.name==='size')$('[name=sizeChoice]').value=sizes[s.size]?s.size:'';
    }else s[el.name]=el.name==='bold'?el.value==='bold':el.value;
    preview();
  };
  root.onchange=ev=>{
    if(ev.target.name==='template'){current=ev.target.value;display();message('');}
  };
  function shared(item){
    items.set('shared'+item.id,{...item,label:'共享 · '+item.format.name+'（'+(item.mine?'我发布的':item.author)+'）'});
  }
  root.onclick=async ev=>{
    const target=ev.target.closest('[data-section],[data-sample],[data-format-op]');
    if(!target||busy)return;
    const op=target.dataset.formatOp;
    if(!valid())return;
    if(!op){key=target.dataset.section||target.dataset.sample;controls();return;}
    busy=true;root.inert=true;
    try{
      message('');
      const model=$('[name=model]').value;
      if(op==='suggest'){
        if(!model)throw new Error('请先选择 AI 模型，也可以直接使用内置模板。');
        progress(review?'正在对照招标文件核对格式…':'正在生成格式模板…');
        const format=validateFormat(selected().format);
        const r=await post('/format/suggest',{model,format});
        const labels={font:'字体',size:'字号',bold:'加粗',align:'对齐',lineMode:'行距方式',line:'行距',indent:'缩进',before:'段前',after:'段后'};
        const show=v=>typeof v==='boolean'?(v?'是':'否'):alignments[v]||lineModes[v]||v;
        const changes=Object.entries(sections).flatMap(([id,title])=>{
          const diffs=Object.keys(labels).filter(k=>format[id][k]!==r.format[id][k]);
          return diffs.length?[title+'　'+diffs.map(k=>labels[k]+' '+show(format[id][k])+' → '+show(r.format[id][k])).join('，')]:[];
        });
        r.reason=[r.reason,...(changes.length?changes:['未建议修改当前格式，请核对原文。'])].join('\n');
        current='ai';items.set(current,{label:'AI 推荐模板',format:r.format,reason:r.reason});
        display();message('已生成候选模板，请核对后确认。');
      }else{
        const format=validateFormat(selected().format);
        if(op==='apply')return await apply(format,model);
        const target=op==='update'?selected():{};
        const item=await post('/formats',{format,id:target.id,version:target.version});
        shared(item);current='shared'+item.id;display();
        message('已共享至「'+draft.lot.branchName+'」。已有标书不变，点击「'+applyLabel+'」可应用到本稿。');
      }
    }catch(error){message(error.message,true);}
    finally{busy=false;root.inert=false;}
  };
  display();
  api().then(r=>{
    if(!root.isConnected)return;
    r.items.forEach(shared);menu();
    if(!review)return;
    $('[data-evidence]').innerHTML=r.excerpts.length?
      '<details><summary>核对格式摘录 · '+r.excerpts.length+' 条</summary><div class="bw-inner">'+r.excerpts.map(t=>'<p>'+e(t)+'</p>').join('')+'</div></details>':
      '<small>未识别到明确的排版要求，请核对招标原文。</small>';
  }).catch(err=>message(err.message,true));
}
