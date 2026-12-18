import { btn, escape, field, list, options } from './ui.js';

function headings(markdown) {
  const found = [];
  let fence = null;
  let previous = null;
  let htmlEnd = null;
  for (const match of markdown.matchAll(/[^\r\n]*(?:\r\n|\n|\r|$)/g)) {
    if (!match[0]) break;
    const line = match[0].replace(/[\r\n]+$/, '');
    const row = { start:match.index, end:match.index + match[0].length, text:line };
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence || marker) {
      if (!fence) fence = marker[1];
      else if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
      previous = null;
      continue;
    }
    if (!htmlEnd) {
      const raw=/^ {0,3}<(pre|script|style|textarea)(?:[ >]|$)/i.exec(line);
      if (/^ {0,3}<!--/.test(line)) htmlEnd='-->';
      else if (raw) htmlEnd='</'+raw[1].toLowerCase()+'>';
    }
    if (htmlEnd) {
      if (line.toLowerCase().includes(htmlEnd)) htmlEnd=null;
      previous=null;
      continue;
    }
    const atx = /^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/.exec(line);
    const setext = /^ {0,3}(=+|-+)[ \t]*$/.exec(line);
    if (atx) {
      found.push({start:row.start,end:row.end,level:atx[1].length,title:atx[2].replace(/[ \t]+#+$/, '').trim()});
      previous = null;
    } else if (setext && previous) {
      found.push({start:previous.start,end:row.end,level:setext[1][0] === '=' ? 1 : 2,title:previous.text.trim()});
      previous = null;
    } else {
      previous = /^(?:\s*$| {4}|\t|\s*(?:>|<|[*+-] |\d+[.)] ))/.test(line) ? null : row;
    }
  }
  return found;
}

export function sectionRange(markdown, title, sections) {
  const all = headings(markdown);
  const matches = all.filter(heading => heading.title === title);
  if (matches.length !== 1) return null;
  const target = matches[0];
  const next = all.find(heading => heading.start > target.start &&
    (heading.level <= target.level || sections.includes(heading.title)));
  return { ...target, stop:next?.start ?? markdown.length };
}

function sectionBody(generated, title, sections, level) {
  const value = generated.trim();
  const all = headings(value);
  const first = all[0];
  const hasTitle = first?.start === 0 && first.title === title;
  const rest = hasTitle ? all.slice(1) : all;
  if (rest.some(h => h.level <= (hasTitle ? Math.max(first.level,level) : level) || sections.includes(h.title))) return null;
  return (hasTitle ? value.slice(first.end) : value).trim();
}

const button = (op, label, disabled = false, primary = false) => btn(label,'data-clauses-op="'+op+'"'+(disabled?' disabled':''),'small'+(primary?' primary':''));
const pick = (key,choices,value) => '<select data-clause-field="'+key+'">'+options(choices,value)+'</select>';
const entry = (key,value,max) => '<input data-clause-field="'+key+'" maxlength="'+max+'" value="'+escape(value)+'">';
const check = (key,label,value) => '<label><input type="checkbox" data-clause-field="'+key+'"'+(value?' checked':'')+'> '+escape(label)+'</label>';
const titles = analysis => [...new Set([...(analysis?.sections ?? []),...(analysis?.items ?? []).map(item=>item.section)].filter(Boolean))];
const joinParagraphs = (left,right) => left && right ? left + (left.endsWith('\n\n') ? '' : left.endsWith('\n') ? '\n' : '\n\n') + right : left+right;

export function bindTenderClauses(form,{getAnalysis,saveAnalysis,generateSection,categories}) {
  const root = form.querySelector('[data-clause-tools]');
  const editor = form.elements.content;
  let editing = null;
  let selected = 0;
  let section = '';
  let pending = null;
  let busy = false;
  let notice = '';
  let basis = null;

  const generationInputs=()=>JSON.stringify(['requirements','title','model','notes'].map(key=>form.elements[key]?.value ?? ''));

  function clauseEdit() {
    const clauses = editing.items;
    const item = clauses[selected];
    if (!item) return '<p class="secondary">可添加条款并引用招标原文。</p>';
    const choices = clauses.map((c,index)=>({id:index,label:(index+1)+'. '+(c.requirement || '新条款')}));
    return field('选择条款','<select data-clause-select>'+options(choices,selected)+'</select>')+
      '<div class="form-grid">'+field('类别',pick('type',list(categories),item.type))+
      field('响应章节',pick('section',editing.sections.map(name=>({id:name,label:name})),item.section))+
      field('要求摘要',entry('requirement',item.requirement,160),'full')+
      field('原文行号','<input data-clause-field="line" type="number" min="1" max="800000" value="'+Number(item.line || 1)+'">')+
      field('该行连续原文',entry('quote',item.quote,180))+
      field('所需材料',entry('material',item.material,120),'full')+'</div>'+
      '<div class="button-group">'+check('required','必须响应',item.required)+check('evidenceRequired','须附证明原件',item.evidenceRequired)+'</div>'+
      '<div class="button-group">'+button('up','条款上移',selected===0)+button('down','条款下移',selected===clauses.length-1)+button('delete','删除本条')+'</div>';
  }

  function draw() {
    const analysis=getAnalysis();
    const sections=editing?.sections ?? titles(analysis);
    if (!sections.includes(section)) section=sections[0] || '';
    const sectionPicker='<select data-section-select>'+options(sections.map(name=>({id:name,label:name})),section)+'</select>';
    let html='<h2>章节与条款</h2>';
    if (editing) {
      html+='<div class="stack">'+field('章节顺序',sectionPicker)+
        field('章节名称','<input data-section-title maxlength="60" value="'+escape(section)+'">')+
        '<div class="button-group">'+button('add-section','新增章节')+button('rename','应用名称',!section)+
        button('section-up','章节上移',sections.indexOf(section)<=0)+button('section-down','章节下移',sections.indexOf(section)>=sections.length-1)+
        button('delete-section','删除章节',!section)+'</div>'+clauseEdit()+
        '<div class="button-group">'+button('add','新增条款',editing.items.length>=3000)+button('save','保存条款与章节',false,true)+button('cancel','取消编辑')+'</div></div>';
    } else {
      html+=(sections.length?'<ol>'+sections.map(s=>'<li>'+escape(s)+'</li>').join('')+'</ol>':'')+
        '<div>'+button('edit',analysis?.items?.length?'调整条款与章节':'手动录入条款')+'</div>';
      if (sections.length) html+='<div class="form-grid">'+field('重生成章节',sectionPicker)+'</div><div>'+button('generate','仅生成所选章节')+'</div>';
    }
    if (pending) {
      const range=sectionRange(editor.value,pending.title,pending.sections);
      const canReplace=range && pending.before!=null && editor.value.slice(range.start,range.stop)===pending.before &&
        sectionBody(pending.text,pending.title,pending.sections,range.level);
      html+='<section class="stack"><h3>'+escape(pending.title)+' · 生成预览</h3><textarea readonly rows="8" aria-label="章节生成预览">'+escape(pending.text)+'</textarea>'+
        (!canReplace?'<p class="secondary">当前正文或生成结果无法唯一匹配该章节。可在正文中选择插入位置，或将结果追加至文末。</p>':'')+
        '<div class="button-group">'+(canReplace?button('replace','替换该章节正文',false,true):'')+button('insert','在正文光标处插入')+
        button('append','追加至文末')+button('discard','放弃预览')+'</div></section>';
    }
    root.innerHTML=html+'<p class="secondary" role="status" data-clauses-status>'+escape(notice)+'</p>';
    if (busy) root.querySelectorAll('button,input,select').forEach(control=>control.disabled=true);
  }
  function status(message) {
    notice=message;
    const output=root.querySelector('[data-clauses-status]');
    if (output) output.textContent=message;
  }
  function render() {
    const current=JSON.stringify(getAnalysis() ?? null);
    if (basis!==current && !busy) {
      if (editing) notice='条款来源已有更新，请重新打开编辑。';
      editing=null;
      pending=null;
    }
    basis=current;
    draw();
  }
  function move(array,index,direction) {
    const next=index+direction;
    if (index<0 || next<0 || next>=array.length) return index;
    [array[index],array[next]]=[array[next],array[index]];
    return next;
  }
  function validate() {
    if (!editing.items.length) throw new Error('请至少录入一项条款。');
    const lines=form.elements.requirements.value.trim().split('\n');
    const seen=new Set();
    editing.items.forEach((item,index)=>{
      const label='第 '+(index+1)+' 条';
      if (!item.requirement.trim() || !item.section || !Object.hasOwn(categories,item.type)) throw new Error(label+'缺少摘要、章节或类别。');
      if (!item.quote.trim() || !Number.isInteger(item.line) || !lines[item.line-1]?.includes(item.quote.trim())) {
        throw new Error(label+'的引文与指定行不符，请核对招标原文。');
      }
      const key=JSON.stringify([item.type,item.line,item.quote.trim(),item.requirement.trim()]);
      if (seen.has(key)) throw new Error(label+'与其他条款重复。');
      seen.add(key);
    });
  }
  function addItem() {
    if (editing.items.length>=3000) throw new Error('最多可保存 3000 项条款。');
    if (!editing.sections.length) editing.sections.push('投标响应');
    editing.items.push({type:Object.keys(categories)[0],requirement:'',section:section || editing.sections[0],line:1,quote:'',material:'',required:true,evidenceRequired:false});
    selected=editing.items.length-1;
  }
  root.addEventListener('input',event=>{
    const key=event.target.dataset.clauseField;
    const item=editing?.items[selected];
    if (!key || !item) return;
    const control=event.target;
    item[key]=control.type==='checkbox'?control.checked:key==='line'?Number(control.value):control.value;
    if (key==='evidenceRequired' && item[key]) {
      item.required=true;
      root.querySelector('[data-clause-field="required"]').checked=true;
    } else if (key==='required' && !item[key]) {
      item.evidenceRequired=false;
      root.querySelector('[data-clause-field="evidenceRequired"]').checked=false;
    }
  });
  root.addEventListener('change',event=>{
    if (event.target.matches('[data-clause-select]')) {selected=Number(event.target.value);draw();}
    if (event.target.matches('[data-section-select]')) {section=event.target.value;draw();}
  });
  root.addEventListener('keydown',event=>{
    if (event.key==='Enter' && event.target.tagName==='INPUT') event.preventDefault();
  });
  root.addEventListener('click',async event=>{
    const op=event.target.closest('[data-clauses-op]')?.dataset.clausesOp;
    if (!op || busy) return;
    try {
      notice='';
      if (op==='edit') {
        const original=getAnalysis();
        editing={items:structuredClone(original?.items ?? []),more:original?.more===true,sections:titles(original)};
        selected=0; pending=null;
        if (!editing.items.length) addItem();
      } else if (op==='cancel') {
        if (!window.confirm('放弃本次条款与章节编辑？')) return;
        editing=null;
      } else if (op==='add') addItem();
      else if (op==='up' || op==='down') selected=move(editing.items,selected,op==='up'?-1:1);
      else if (op==='delete') {
        if (!window.confirm('删除选中的条款？保存后生效。')) return;
        editing.items.splice(selected,1);selected=Math.max(0,Math.min(selected,editing.items.length-1));
      } else if (op==='section-up' || op==='section-down') {
        move(editing.sections,editing.sections.indexOf(section),op==='section-up'?-1:1);
      } else if (op==='rename' || op==='add-section') {
        const title=root.querySelector('[data-section-title]').value.trim();
        if (!title || (editing.sections.includes(title) && !(op==='rename' && title===section))) throw new Error('请输入新的、不重复的章节名称。');
        if (op==='add-section') {
          if (editing.sections.length>=500) throw new Error('最多可设置 500 个章节。');
          editing.sections.push(title);
        } else {
          editing.sections[editing.sections.indexOf(section)]=title;
          editing.items.forEach(item=>{if (item.section===section) item.section=title;});
        }
        section=title;
      } else if (op==='delete-section') {
        if (editing.items.some(item=>item.section===section)) throw new Error('请先把此章节的条款移到其他章节，或删除关联条款。');
        editing.sections.splice(editing.sections.indexOf(section),1);
      } else if (op==='save') {
        validate();
        if (/\[R\d{3,}\]/.test(editor.value) && !window.confirm('保存条款可能改变编号。请核对正文的条款引用，继续保存？')) return;
        busy=true;notice='正在保存…';draw();
        await saveAnalysis(structuredClone(editing));
        editing=null;basis=JSON.stringify(getAnalysis() ?? null);notice='条款与章节已保存。';
      } else if (op==='generate') {
        if (!section) return;
        if (pending && !window.confirm('生成新预览会替换当前章节预览，继续生成？')) return;
        const title=section, sections=titles(getAnalysis()), original=editor.value;
        const range=sectionRange(original,title,sections);
        const source=JSON.stringify(getAnalysis()), inputs=generationInputs();
        busy=true;pending=null;notice='正在生成「'+title+'」…';draw();
        const generated=await generateSection(title);
        if (!form.isConnected) return;
        if (source!==JSON.stringify(getAnalysis()) || inputs!==generationInputs()) throw new Error('生成期间招标依据已更新，请重新生成。');
        if (typeof generated!=='string' || !generated.trim()) throw new Error('未收到章节正文。');
        pending={title,sections,source,inputs,text:generated.trim(),before:range?original.slice(range.start,range.stop):null};
        notice='请核对预览后选择写入方式。';
      } else if (op==='discard') pending=null;
      else if (pending && ['replace','append','insert'].includes(op)) {
        if (pending.source!==JSON.stringify(getAnalysis()) || pending.inputs!==generationInputs()) {
          pending=null;
          throw new Error('招标依据已更新，请重新生成章节。');
        }
        if (editor.readOnly || editor.disabled) throw new Error('正文正在处理，请稍后写入。');
        const current=editor.value;
        const {title,text,sections}=pending;
        let updated;
        if (op==='replace') {
          const range=sectionRange(current,title,sections);
          if (!range || current.slice(range.start,range.stop)!==pending.before) throw new Error('该章节已发生变化，请核对后手动插入或重新生成。');
          const body=sectionBody(text,title,sections,range.level);
          if (!body) throw new Error('生成内容无法唯一归入该章节，请手动插入。');
          updated=joinParagraphs(current.slice(0,range.end),body)+(range.stop<current.length?'\n\n':'')+current.slice(range.stop);
        } else {
          const generated=headings(text)[0];
          const block=generated?.start===0 && generated.title===title ? text : '## '+title+'\n\n'+text;
          const position=op==='append'?current.length:editor.selectionStart;
          updated=joinParagraphs(joinParagraphs(current.slice(0,position),block),current.slice(position));
        }
        if (editor.maxLength>=0 && updated.length>editor.maxLength) throw new Error('写入后正文将超过长度上限，请先精简内容。');
        if (!window.confirm(({replace:'替换该章节正文',append:'追加至正文末尾',insert:'在当前光标处插入章节'})[op]+'？')) return;
        editor.value=updated;
        pending=null;
        editor.dispatchEvent(new Event('input',{bubbles:true}));
        notice='章节已写入编辑框，请核对并保存工作稿。';
      }
    } catch(error) {
      status(error.message);
    } finally {
      busy=false;
      if (form.isConnected) draw();
    }
  });
  render();
  return {render};
}
