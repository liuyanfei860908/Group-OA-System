import {HttpError} from './errors.js';
import {cleanTenderAnalysis,tenderAnalysisPrompt,tenderWritingPrompt} from './tender-workflow.js';
import {confirmedMaterials} from './tender-materials.js';

export function splitSource(source,size=6000){
  const parts=[];
  let start=0, line=0;
  while(start<source.length){
    const boundary=source.lastIndexOf('\n',start+size);
    let end=start+size>=source.length?source.length:boundary>start?boundary:start+size;
    if(end<source.length && /[\uD800-\uDBFF]/.test(source[end-1]))end--;
    const part=source.slice(start,end);
    if(part.trim()) parts.push({start,end,line});
    line+=part.split('\n').length-1;
    start=end;
    if(source[start]==='\n'){line++;start++;}
  }
  return parts;
}

export function mergeAnalysis(results,source){
  const items=[],sections=new Set(),keys=new Set();
  for(const result of results){
    for(const title of result.sections) sections.add(title);
    for(const item of result.items){
      const key=JSON.stringify([item.line,item.quote,item.type,item.requirement]);
      if(!keys.has(key))items.push(item);
      keys.add(key);
    }
  }
  return cleanTenderAnalysis({items,sections:[...sections],more:results.some(r=>r.more)},source);
}

async function analyze(source,part,ask){
  const excerpt=source.slice(part.start,part.end);
  const result=await ask(tenderAnalysisPrompt(excerpt));
  let raw;
  try{raw=JSON.parse(result.content.replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi,''));}catch{}
  if(result.truncated||raw?.more||!Array.isArray(raw?.items)){
    if(excerpt.length<=800)throw new HttpError(422,'模型未完整解析第 '+(part.line+1)+' 行附近的条款，请重试。');
    const sub=[];
    for(const p of splitSource(excerpt,Math.ceil(excerpt.length/2))) sub.push(await analyze(excerpt,p,ask));
    raw=mergeAnalysis(sub,excerpt);
  }
  const checked=cleanTenderAnalysis(raw,excerpt);
  checked.items.forEach(i=>i.line+=part.line);
  return checked;
}

export function mountTasks(app,{pool,ownedDraft,runModel,audit}){
  const base='/api/tenders/drafts/:draftId/tasks';
  const running=new Set();
  const latest=async(req,d)=>(await pool.query('SELECT * FROM tender_tasks WHERE draft_id=$1 AND actor=$2 ORDER BY id DESC LIMIT 1',[d.id,req.user.id])).rows[0];
  app.get(base,async(req,res)=>{
    const d=await ownedDraft(req), task=await latest(req,d);
    if(!task)return res.json({});
    const {id,kind,state,parts,results,error,revision}=task;
    const answer={id,kind,state:state==='running'&&!running.has(id)?'paused':state,total:parts.length,done:results.length,error,revision};
    if(revision===d.revision){
      if(kind==='analyze'&&state==='done')answer.analysis=mergeAnalysis(results,d.requirements);
      if(kind!=='analyze')answer.results=results;
    }
    res.json(answer);
  });
  app.post(base,async(req,res)=>{
    const d=await ownedDraft(req), actor=req.user.id;
    if(!d.lotId||d.revision!==req.body.revision)throw new HttpError(409,'工作稿已更新，请刷新。');
    let task=await latest(req,d);
    const {action,kind,provider}=req.body;
    if(action==='pause'&&task){
      await pool.query("UPDATE tender_tasks SET state='paused' WHERE id=$1 AND state='running'",[task.id]);
      return res.json({});
    }
    if(task&&running.has(task.id))throw new HttpError(409,'上一项任务正在结束，请稍后再试。');
    if(action==='resume'){
      if(!task||task.revision!==d.revision||task.state==='done') throw new HttpError(409,'请按当前版本重新启动。');
      await pool.query("UPDATE tender_tasks SET state='running',error=NULL WHERE id=$1",[task.id]);
    }else{
      if(!['analyze','write','check','polish'].includes(kind)||!provider||!d.requirements||
        !(await pool.query('SELECT 1 FROM tender_sources WHERE draft_id=$1 LIMIT 1',[d.id])).rowCount)
        throw new HttpError(400,'请先上传原件、确认正文并选择模型。');
      const a=d.analysis;
      if(typeof provider!=='string'||!(await pool.query('SELECT 1 FROM tender_models WHERE provider=$1 AND enabled',[provider])).rowCount)
        throw new HttpError(400,'请选择已启用的模型。');
      if(kind!=='analyze'&&!a?.items?.length)throw new HttpError(400,'请先分析并确认条款。');
      let parts;
      if(kind==='analyze')parts=splitSource(d.requirements);
      else if(kind==='polish'){
        const {excerpt,style}=req.body;
        if(typeof excerpt!=='string'||!excerpt.trim()||excerpt.trim()===d.content.trim()||excerpt.length>2000||!d.content.includes(excerpt)||!['扩写','精简','润色'].includes(style)||req.body.confirmed!==true)
          throw new HttpError(400,'仅可处理已确认允许发送的摘要（最多 2000 字）。');
        parts=[{excerpt,style}];
      }else{
        parts=a.sections.filter(s=>kind==='check'||(!d.studio?.locks?.includes(s)&&(!req.body.section||req.body.section===s))).map(section=>({section}));
      }
      if(!parts.length)throw new HttpError(400,'没有可处理的章节。');
      task=(await pool.query("INSERT INTO tender_tasks(draft_id,actor,revision,kind,provider,state,parts) VALUES($1,$2,$3,$4,$5,'running',$6) RETURNING *",
        [d.id,actor,d.revision,kind,provider,JSON.stringify(parts)])).rows[0];
    }
    running.add(task.id);
    res.json({id:task.id});
    async function current(){
      if(!(await pool.query("SELECT 1 FROM tender_tasks WHERE id=$1 AND state='running'",[task.id])).rowCount) throw new HttpError(409,'已暂停');
      if((await ownedDraft(req)).revision!==d.revision) throw new HttpError(409,'版本变化，结果未写入正文。');
    }
    const ask=async messages=>{
      await current();
      return runModel(req,null,task.provider,messages);
    };
    try{
      for(const part of task.parts.slice(task.results.length)){
        let output;
        if(task.kind==='analyze') output=await analyze(d.requirements,part,ask);
        else{
          let messages;
          if(task.kind==='polish')messages=[{role:'system',content:part.style+'以下已确认摘要。不得新增事实、数字和承诺。仅输出正文。'},{role:'user',content:part.excerpt}];
          else{
            const items=d.analysis.items.filter(i=>i.section===part.section);
            const analysis={items,sections:[part.section]};
            const materials=await confirmedMaterials(pool,d,analysis);
            const requirements=items.map(i=>i.id+' '+i.quote).join('\n');
            messages=tenderWritingPrompt({title:'本标包',requirements,notes:'',analysis,materials});
            messages[0].content+=task.kind==='check'?'\n改为独立审查，不起草正文。逐条比对原文和已确认资料，列明编号、证据不足、可能失分和待核实承诺。未看到成稿，不推测成稿质量。':
              '\n只生成该章节正文，不重复标题。不输出内部检查说明。报价只用 {{投标总价}} 和 {{金额大写}}，由系统回填。';
          }
          const result=await ask(messages);
          if(result.truncated)throw new HttpError(422,'该章输出被截断，请拆分章节再试。');
          output={section:part.section,text:result.content.replaceAll('\0','')};
        }
        await current();
        await pool.query("UPDATE tender_tasks SET results=results||$2::jsonb,updated_at=now() WHERE id=$1 AND state='running'",[task.id,JSON.stringify([output])]);
      }
      await pool.query("UPDATE tender_tasks SET state='done' WHERE id=$1 AND state='running'",[task.id]);
      await audit(pool,req.user,'tender.'+task.kind,'tenders',d.id,{provider:task.provider,parts:task.parts.length});
    }catch(err){
      await pool.query("UPDATE tender_tasks SET state='failed',error=$2 WHERE id=$1 AND state='running'",[task.id,err instanceof HttpError?err.message:'任务中断，请重试。']);
    }finally{running.delete(task.id);}
  });
}
