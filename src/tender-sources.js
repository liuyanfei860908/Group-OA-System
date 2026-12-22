import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { basename, extname, join } from 'node:path';
import { promisify } from 'node:util';
import multer from 'multer';
import { readContractDocument, validateContractFile } from './contract-reader.js';
import { HttpError } from './errors.js';
import { tenderId } from './tender-projects.js';

const run = promisify(execFile);
const limit = 800000;
const maxBytes = 20 * 1024 * 1024;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize:maxBytes, files:1, fields:5, fieldSize:3500000, parts:7 } }).single('file');
const formats = { '.pdf':'application/pdf', '.doc':'application/msword',
  '.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg' };
const clean = value => value.replace(/\r\n?/g,'\n').replace(/[\u0000-\u0008\u000b\u000e-\u001f\u007f]/g,'').trim().toWellFormed();
const heading = /^\s*((?:第[一二三四五六七八九十百零〇\d]+[编篇章节]|(?:chapter|section)\s+\d+)\s*[、.．：:\s]?.{0,72})$/i;

function sourceFile(file) {
  const raw = file?.originalname;
  if (!raw) throw new HttpError(400,'请选择招标文件或补遗。');
  const decoded = Buffer.from(raw,'latin1').toString('utf8');
  const name = basename((/^[\x00-\xff]+$/.test(raw) && !decoded.includes('\ufffd') ? decoded : raw).replaceAll('\\','/'))
    .replace(/[\p{Cc}【】｜]/gu,'').trim().slice(0,180).toWellFormed();
  const ext = extname(name).toLowerCase();
  if (!Object.hasOwn(formats,ext)) throw new HttpError(400,'支持 PDF、DOC、DOCX、PNG 或 JPEG 招标文件。');
  if (file.buffer.length > maxBytes) throw new HttpError(413,'每份原件最多 20 MB。');
  if (['.jpg','.jpeg','.png'].includes(ext)) {
    const signature = Buffer.from(ext==='.png' ? '89504e470d0a1a0a' : 'ffd8ff','hex');
    if (!file.buffer.subarray(0,signature.length).equals(signature)) throw new HttpError(422,'原件格式和扩展名不符。');
  } else {
    try { validateContractFile(file.buffer,name); }
    catch { throw new HttpError(422,'原件格式和扩展名不符。'); }
  }
  return {name, ext, mime:formats[ext], bytes:file.buffer, digest:createHash('sha256').update(file.buffer).digest('hex')};
}

function markSections(text) {
  return clean(text).split('\n').map(line => {
    const match = heading.exec(line);
    return match ? '【章节｜'+match[1].trim().replace(/[【】｜]/g,'')+'】\n'+line : line;
  }).join('\n');
}

export function tenderSourceLocations(requirements) {
  let source='',page='',chapter='';
  return String(requirements ?? '').split('\n').map(line=>{
    const document = /^【((?:招标文件|补遗)第\d+版｜[^】]+)】$/.exec(line);
    const physical = /^【第(\d+)页】$/.exec(line);
    const section = /^【章节｜([^】]+)】$/.exec(line);
    if (document) { source=document[1]; page=''; chapter=''; }
    else if (physical) page=physical[1];
    else if (section) chapter=section[1];
    return {source,page,chapter};
  });
}
export function tenderSourceLocation(requirements,line) {
  return tenderSourceLocations(requirements)[line-1] ?? {source:'',page:'',chapter:''};
}

async function recognize(file) {
  const notices=[];
  let text='';
  const scratch=await mkdtemp(join(tmpdir(),'moumou-tender-source-'));
  const path=join(scratch,'original'+file.ext);
  const until=Date.now()+45000;
  async function command(name,args,maxTime=12000) {
    const remaining=until-Date.now();
    if (remaining<=0) throw new Error('timeout');
    return (await run(name,args,{timeout:Math.min(remaining,maxTime),killSignal:'SIGKILL',maxBuffer:4*1024*1024,
      env:{...process.env,OMP_THREAD_LIMIT:'1'}})).stdout;
  }
  async function ocr(image) {
    try {
      return await command('tesseract',[image,'stdout','-l','chi_sim+eng','--psm','6']);
    } catch (error) {
      if (process.platform!=='darwin' || error.code!=='ENOENT') throw error;
      // Vision performs OCR locally on Macs without Tesseract.
      return command('/usr/bin/osascript',['-l','JavaScript','-e',`
        ObjC.import("Vision");
        function run(args) {
          const request = $.VNRecognizeTextRequest.alloc.init;
          request.recognitionLanguages = ["zh-Hans", "en-US"];
          const handler = $.VNImageRequestHandler.alloc.initWithURLOptions($.NSURL.fileURLWithPath(args[0]), $({}));
          if (!handler.performRequestsError($.NSArray.arrayWithObject(request), null)) return "";
          const rows = [];
          for (let i=0; i<request.results.count; i++) {
            const candidates = request.results.objectAtIndex(i).topCandidates(1);
            if (candidates.count) rows.push(ObjC.unwrap(candidates.firstObject.string));
          }
          return rows.join("\\n");
        }
      `,image],25000);
    }
  }
  try {
    if (file.ext==='.doc' || file.ext==='.docx') {
      let body;
      try {
        body=(await readContractDocument(file.bytes,file.name)).text;
      } catch (error) {
        // Tender DOCX files can exceed the contract reader's XML size or node limit.
        if (file.ext!=='.doc' && error.status!==422) throw error;
      }
      if (!body?.trim()) {
        // Use the same bounded conversion for complex DOCX and legacy DOC files.
        await writeFile(path,file.bytes,{mode:0o600});
        if (process.platform==='darwin') {
          body=await command('textutil',['-convert','txt','-stdout',path]);
        } else {
          await run('timeout',['-k','2s','25s','soffice','-env:UserInstallation='+pathToFileURL(join(scratch,'profile')).href,
            '--headless','--norestore','--convert-to','txt:Text (encoded):UTF8','--outdir',scratch,path],
            {cwd:scratch,env:{PATH:process.env.PATH,HOME:scratch,TMPDIR:scratch,LANG:'C.UTF-8'},maxBuffer:65536});
          const output=join(scratch,'original.txt');
          if ((await stat(output)).size>4*1024*1024) throw new Error('Word text exceeds limit');
          body=await readFile(output,'utf8');
        }
      }
      text=markSections(body.replaceAll('\f','\n'));
    } else {
      await writeFile(path,file.bytes,{mode:0o600});
      if (file.ext!=='.pdf') {
        const value=markSections(await ocr(path));
        if (value) text='【第1页】\n'+value;
        notices.push('图片正文来自 OCR，请逐项核对名称、数值和编号。');
      } else {
        let raw;
        try {
          raw=await command('pdftotext',['-layout','-enc','UTF-8',path,'-']);
        } catch (error) {
          if (process.platform!=='darwin' || error.code!=='ENOENT') throw error;
          // Native PDFKit preserves page boundaries on Macs without Poppler.
          raw=await command('/usr/bin/osascript',['-l','JavaScript','-e',`
            ObjC.import("PDFKit");
            function run(args) {
              const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(args[0]));
              const pages = [];
              for (let i=0; i<doc.pageCount; i++)
                pages.push(ObjC.unwrap(doc.pageAtIndex(i).string) || "");
              return pages.join("\\f");
            }
          `,path]);
        }
        const pages=raw.split('\f');
        if (!pages.at(-1)?.trim()) pages.pop();
        const result=[],missing=[];
        let scanned=0;
        for (let i=0;i<pages.length;i++) {
          let body=markSections(pages[i]);
          if (!body && scanned<12 && Date.now()<until) {
            scanned++;
            const target=join(scratch,'page');
            try {
              await command('pdftoppm',['-f',String(i+1),'-l',String(i+1),'-scale-to','2200','-singlefile','-png',path,target]);
              body=markSections(await ocr(target+'.png'));
            } catch { /* The original remains available for manual transcription. */ }
          }
          if (!body) missing.push(i+1);
          result.push('【第'+(i+1)+'页】'+(body ? '\n'+body : ''));
        }
        if (scanned) notices.push('已尝试识别 '+scanned+' 个扫描页，请对照原件核对 OCR。');
        if (missing.length) notices.push('第 '+missing.slice(0,30).join('、')+(missing.length>30 ? ' 等 '+missing.length+' 个' : '')+' 页未取得文字，请补录相关条款或确认这些页为空白。');
        if (pages.length>missing.length) text=result.join('\n\n');
      }
    }
  } catch {
    if (file.ext!=='.doc') notices.push('自动解析未完成，请对照原件手工录入与本标段相关的内容。');
  } finally { await rm(scratch,{recursive:true,force:true}); }
  if (!text) notices.push(file.ext==='.doc'
    ? '未能读取旧版 Word 正文。请检查是否加密，或另存为 DOCX、PDF 后重新上传，也可手工录入。'
    : '未取得可用正文，请手工录入章节或关键条款。');
  const oversized=text.length>limit;
  if (oversized) notices.push('提取结果超过 800,000 字。下方为前 800,000 字，请对照原件选录相关章节。');
  return {text:text.slice(0,limit).toWellFormed(), notices, oversized};
}

export function mountTenderSources(app,{pool,transaction,audit,ownedDraft}) {
  const base='/api/tenders/drafts/:draftId/sources';
  const reading=new Set();
  async function parse(user,file) {
    if (reading.has(user.id) || reading.size>=3) throw new HttpError(429,'当前有原件正在解析，请稍后再试。');
    reading.add(user.id);
    try {return await recognize(file);} finally {reading.delete(user.id);}
  }
  async function writable(req,db=pool,lock=false) {
    const draft=await ownedDraft(req,db,lock);
    if (!draft.lotId) throw new HttpError(409,'请先绑定获批标段，再导入招标原件。');
    return draft;
  }
  const canUpload=async(req,_res,next)=>{await writable(req);next();};
  const receive=(req,res,next)=>upload(req,res,error=>next(error ? new HttpError(error.code==='LIMIT_FILE_SIZE' ? 413 : 400,'每次请选择一份 20 MB 以内的原件，并核对表单字段。') : undefined));
  app.get(base,async(req,res)=>{
    const draft=await ownedDraft(req);
    const {rows:items}=await pool.query(`SELECT id,name,created_at AS "createdAt",octet_length(document) AS size,
      split_part(extracted,E'\\n',1) AS label FROM tender_sources WHERE draft_id=$1 ORDER BY id`,[draft.id]);
    res.json({items});
  });
  const read=async(req,field)=>{
    const draft=await ownedDraft(req);
    const id=tenderId(req.params.sourceId,'招标原件不存在。',404);
    const {rows:[file]}=await pool.query('SELECT name,mime_type,'+field+' FROM tender_sources WHERE draft_id=$1 AND id=$2',[draft.id,id]);
    if (!file) throw new HttpError(404,'招标原件不存在。');
    return file;
  };
  app.get(base+'/:sourceId',async(req,res)=>{
    const file=await read(req,'document');
    res.set('Cache-Control','private, no-store').attachment(file.name).type(file.mime_type).send(file.document);
  });
  app.get(base+'/:sourceId/text',async(req,res)=>{const file=await read(req,'extracted');res.json({text:file.extracted});});
  app.delete(base+'/:sourceId',async(req,res)=>{
    const id=tenderId(req.params.sourceId,'招标原件不存在。',404);
    const result=await transaction(pool,async db=>{
      const draft=await writable(req,db,true);
      if (req.body?.revision!==draft.revision) throw new HttpError(409,'工作稿已有更新，请重新打开后再删除。');
      const {rows:[file]}=await db.query('DELETE FROM tender_sources WHERE draft_id=$1 AND id=$2 RETURNING extracted',[draft.id,id]);
      if (!file) throw new HttpError(404,'招标原件不存在或已删除。');
      // 只移除唯一且完整的原文块，保留手工改写和相邻文件。
      const text=draft.requirements;
      const start=text.indexOf(file.extracted),end=start+file.extracted.length;
      const removed=start>=0 && start===text.lastIndexOf(file.extracted) &&
        (start===0 || text.slice(start-2,start)==='\n\n') && (end===text.length || text.startsWith('\n\n',end));
      let requirements=text;
      if (removed) requirements=start===0 ? text.slice(end+2) : text.slice(0,start-2)+text.slice(end);
      const {rows:[saved]}=await db.query(`UPDATE tender_drafts SET requirements=$2,previous_analysis=COALESCE(analysis,previous_analysis),
        analysis=NULL,revision=revision+1,updated_at=now() WHERE id=$1 RETURNING revision,requirements`,[draft.id,requirements]);
      await db.query("UPDATE tender_tasks SET state='paused' WHERE draft_id=$1 AND state='running'",[draft.id]);
      await audit(db,req.user,'tender.source-delete','tenders',draft.id,{sourceId:id,excerptRemoved:removed});
      return {...saved,excerptRemoved:removed};
    });
    res.json(result);
  });
  app.post(base+'/preview',canUpload,receive,async(req,res)=>{
    const file=sourceFile(req.file);
    res.json({name:file.name,...await parse(req.user,file)});
  });
  app.post(base,canUpload,receive,async(req,res)=>{
    const file=sourceFile(req.file);
    const body=req.body ?? {};
    const manual=Object.hasOwn(body,'extracted');
    let selected;
    if (manual) selected=body.extracted;
    else {
      const result=await parse(req.user,file);
      if (!result.text || result.oversized || result.notices.length) throw new HttpError(422,'此原件需要核对识别结果，请先预览并确认所需段落。');
      selected=result.text;
    }
    if (typeof selected!=='string' || !clean(selected) || clean(selected).length>limit) throw new HttpError(400,'请核对并填写不超过 800,000 字的招标要求摘录。');
    if (body.kind!=null && !['original','addendum'].includes(body.kind)) throw new HttpError(400,'请选择文件类型。');
    if (body.requirements!==undefined && (typeof body.requirements!=='string' || clean(body.requirements).length>limit || body.revision==null)) throw new HttpError(400,'追加当前编辑内容需要有效的草稿版本和正文。');
    const result=await transaction(pool,async db=>{
      const draft=await writable(req,db,true);
      if (draft.studio&&!draft.studio.format&&!draft.studio.chapters?.length)
        throw new HttpError(409,'请先选用标书格式模板。');
      if (body.revision!==undefined && Number(body.revision)!==draft.revision) throw new HttpError(409,'草稿版本已变化。请保留当前摘录并重新打开草稿。');
      const {rows:[duplicate]}=await db.query('SELECT id FROM tender_sources WHERE draft_id=$1 AND digest=$2',[draft.id,file.digest]);
      if (duplicate) return {duplicate:true,id:duplicate.id,revision:draft.revision};
      const {rows:[usage]}=await db.query(`SELECT count(*)::int AS n,COALESCE(max(substring(extracted from '^【(?:招标文件|补遗)第([0-9]+)版｜')::int),0)+1 AS version,COALESCE(sum(octet_length(document)),0) AS bytes FROM tender_sources WHERE draft_id=$1`,[draft.id]);
      if (usage.n>=60 || Number(usage.bytes)+file.bytes.length>200*1024*1024) throw new HttpError(413,'每份标书最多 60 份招标原件，共 200 MB。');
      const label='【'+((body.kind ?? (usage.n ? 'addendum' : 'original'))==='original' ? '招标文件' : '补遗')+'第'+usage.version+'版｜'+file.name+'】';
      const extracted=label+'\n'+clean(selected);
      const combined=[clean(body.requirements ?? draft.requirements),extracted].filter(Boolean).join('\n\n');
      if (combined.length>limit) throw new HttpError(422,'合并正文超过 800,000 字，请精简当前正文或本次摘录后再导入。');
      const {rows:[item]}=await db.query(`INSERT INTO tender_sources(draft_id,name,mime_type,document,digest,extracted)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[draft.id,file.name,file.mime,file.bytes,file.digest,extracted]);
      const {rows:[saved]}=await db.query(`UPDATE tender_drafts SET requirements=$2,previous_analysis=COALESCE(analysis,previous_analysis),analysis=NULL,
        revision=revision+1,updated_at=now() WHERE id=$1 RETURNING revision,requirements`,[draft.id,combined]);
      await audit(db,req.user,'tender.source-import','tenders',draft.id,{sourceId:item.id,version:usage.version});
      return {...item,...saved};
    });
    res.status(result.duplicate ? 200 : 201).json(result);
  });
}
