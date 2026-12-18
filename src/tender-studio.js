import multer from 'multer';
import {HttpError} from './errors.js';
import {calculate,importPrice,priceText} from './tender-price.js';
import {inspectTemplate} from './tender-template.js';
import {mountTasks} from './tender-tasks.js';

const upload=multer({limits:{fileSize:20*1024*1024,files:1}}).single('file');
const bad=message=>{throw new HttpError(400,message);};
export async function remember(db,d,user){
  await db.query('INSERT INTO tender_versions(draft_id,revision,actor,content,studio) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',[d.id,d.revision,user.id,d.content,d.studio??{}]);
}

export function official(d,lot){
  const q=d.studio?.price;
  let value=d.content.replace(/\[R\d{3,}\]/g,'')
    .replaceAll('{{项目名称}}',()=>lot.projectName).replaceAll('{{投标单位}}',()=>lot.branchName)
    .replaceAll('{{标包编号}}',()=>lot.number);
  if(q?.locked){
    const lines=priceText(q);
    value=value.replaceAll('{{投标总价}}',q.total).replaceAll('{{金额大写}}',q.capital);
    value=value.includes('{{报价表}}')?value.replaceAll('{{报价表}}',()=>lines):value+'\n\n'+lines;
  }
  return value;
}
export function issues(d,matrix){
  const errors=[],risks=[],tips=[],signs=[],scores=[];
  if(d.analysis?.more)errors.push('分析仍有未覆盖条款，请人工补核并确认完整性。');
  const q=d.studio?.price;
  if(q&&!q.locked)errors.push('报价尚未锁定。');
  if(/{{[^}]+}}|【待补充|待填写|待确认：/.test(official(d,d.approvedLot||{})))errors.push('仍有未回填字段或待补事项。');
  const refs=new Set([...d.content.matchAll(/\[(R\d{3,})\]/g)].map(m=>m[1]));
  for(const row of matrix){
    const label=row.id+' · '+row.section+' · '+row.requirement;
    if(row.status==='不适用')continue;
    if(!refs.has(row.id)) (row.required?errors:risks).push(label+'：未关联正文，请在响应段落标注 ['+row.id+']');
    if(/签章|签字|盖章|签名/.test(row.quote)) signs.push(label);
    if(row.type==='scoring')scores.push({label,points:row.quote.match(/(\d+(?:\.\d+)?)\s*分/)?.[1],linked:refs.has(row.id)});
    if(row.required&&row.status==='待确认')errors.push(label+'：未确认');
    if(row.evidenceRequired&&!row.references.length)errors.push(label+'：缺证明');
    if(row.type==='response'&&refs.has(row.id)&&/参数|型号|偏差/.test(row.quote)) risks.push(label+'：核实响应参数与证明是否一致');
  }
  for(const ref of refs)if(!matrix.some(i=>i.id===ref))errors.push(ref+' 引用失效。');
  if(q?.locked){
    for(const m of d.content.matchAll(/(?:投标总价|报价总额)\s*[：:为]?\s*[￥¥]?\s*([\d,.]+)/g))
      if(Number(m[1].replaceAll(',',''))!==Number(q.total))errors.push('正文总价 '+m[1]+' 与锁定价不符。');
  }
  const lines=new Set();
  for(const match of d.content.matchAll(/^(#{1,3})\s+(.+)$/gm)){
    if(match[2].length>100)tips.push('标题过长，请核对分页：'+match[2].slice(0,28));
  }
  const headings=new Set();
  for(const m of d.content.matchAll(/^#\s+(.+)$/gm)){
    if(headings.has(m[1]))risks.push('一级标题重复：'+m[1]);
    headings.add(m[1]);
  }
  if(/(?:待核实|待补件|内部审核|内部核对|未响应的要点|AI 建议)/.test(d.content))risks.push('正文可能含内部提示，请核实后移除。');
  const duplicate=new Set();
  for(const item of matrix){
    const key=item.requirement?.trim()||item.requirement;
    if(key&&duplicate.has(key))risks.push(item.id+' 存在同名要求，请检查补遗冲突：'+key);
    duplicate.add(key);
  }
  for(const line of d.content.split('\n')){
    if(/^\s*\|/.test(line)&&!line.trim().endsWith('|'))tips.push('表格行未闭合：'+line.slice(0,40));
    if(line.length>35&&lines.has(line))tips.push('疑似重复：'+line.slice(0,40));
    lines.add(line);
    for(const [key,expected] of [['投标单位',d.approvedLot?.branchName],['项目名称',d.approvedLot?.projectName],['标包编号',d.approvedLot?.number]])
      if(expected&&line.startsWith(key+'：')&&!line.includes(expected)&&!line.includes('{{'))risks.push('核对'+key+'，立项值为 '+expected);
  }
  return {errors,risks,tips,signs,scores};
}
export function mountStudio(app,deps){
  const {pool,ownedDraft,transaction,audit}=deps;
  mountTasks(app,deps);
  const path='/api/tenders/drafts/:draftId/studio';
  app.get(path+'/versions',async(req,res)=>{
    const d=await ownedDraft(req);
    res.json((await pool.query('SELECT revision,created_at,studio->\'price\'->>\'total\' AS total FROM tender_versions WHERE draft_id=$1 ORDER BY revision DESC LIMIT 100',[d.id])).rows);
  });
  app.get(path+'/versions/:revision',async(req,res)=>{
    const d=await ownedDraft(req);
    const v=(await pool.query('SELECT content,studio FROM tender_versions WHERE draft_id=$1 AND revision=$2',[d.id,Number(req.params.revision)])).rows[0];
    if(!v)bad('没有该版本。');
    res.json(v);
  });
  app.post(path+'/import',upload,async(req,res)=>{
    await ownedDraft(req);
    if(!req.file)bad('请选择 Excel 文件。');
    try{res.json({rows:await importPrice(req.file.buffer)});}catch(e){if(e instanceof HttpError)throw e;bad('无法读取 Excel，请使用 xlsx。');}
  });
  app.post(path,async(req,res)=>{
    const b=req.body;
    if(b.action==='calculate'){await ownedDraft(req);return res.json(calculate(b));}
    const result=await transaction(pool,async db=>{
      const d=await ownedDraft(req,db,true);
      if(!d.lotId||b.revision!==d.revision)throw new HttpError(409,'版本变化，请刷新。');
      await remember(db,d,req.user);
      const s=d.studio;
      switch(b.action){
        case 'price':
          if(s.price?.locked)bad('请先解锁报价。');
          s.price={...calculate(b),locked:b.locked===true};
          break;
        case 'unlock':
          if(!s.price?.locked)bad('报价未锁定。');
          s.price.locked=false;
          break;
        case 'locks':
          if(!d.analysis?.sections.includes(b.section))bad('未知章节。');
          s.locks=(s.locks||[]).filter(n=>n!==b.section);
          if(b.locked)s.locks.push(b.section);
          break;
        case 'template':{
          if(!b.id){delete s.template;break;}
          const pattern=(await db.query('SELECT document,title FROM tender_patterns WHERE owner_id=$1 AND id=$2',[req.user.id,b.id])).rows[0];
          if(!pattern?.document)bad('请选择自己的模板。');
          const fields=await inspectTemplate(pattern.document);
          const map={};
          for(const name of fields){
            if(name==='正文')continue;
            const value=b.map?.[name];
            if(typeof value!=='string'||!value.trim()||value.length>500)bad('请设置模板字段：'+name);
            map[name]=['投标总价','金额大写','投标单位','项目名称','标包编号'].includes(name)?name:value;
          }
          s.template={id:b.id,title:pattern.title,map};
          break;
        }
        default:bad('不支持的操作。');
      }
      await db.query('UPDATE tender_drafts SET studio=$2,revision=revision+1,updated_at=now() WHERE id=$1',[d.id,s]);
      await audit(db,req.user,'tender.'+b.action,'tenders',d.id,{revision:d.revision+1});
      return {revision:d.revision+1,studio:s};
    });
    res.json(result);
  });
  const patterns='/api/tenders/patterns';
  app.get(patterns,async(req,res)=>res.json((await pool.query('SELECT id,category,title,body FROM tender_patterns WHERE owner_id=$1 ORDER BY id DESC',[req.user.id])).rows));
  app.post(patterns,upload,async(req,res)=>{
    const {title,category}=req.body;
    if(!['产品技术','优秀方案','Word 模板'].includes(category)||!title?.trim()||title.length>100)bad('请填写名称及分类。');
    const doc=category==='Word 模板'?req.file?.buffer:null;
    if(category==='Word 模板'&&!doc)bad('请上传 DOCX 模板。');
    const body=doc?JSON.stringify(await inspectTemplate(doc)):req.body.body;
    if(typeof body!=='string'||!body.trim()||body.length>40000)bad('请填写不超过 4 万字的资料。');
    res.json((await pool.query('INSERT INTO tender_patterns(owner_id,category,title,body,document) VALUES($1,$2,$3,$4,$5) RETURNING id',[req.user.id,category,title,body,doc])).rows[0]);
  });
}
