import { randomUUID } from 'node:crypto';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { convert } from 'html-to-text';
import nodemailer from 'nodemailer';
import multer from 'multer';
import { seal, unseal } from './tender-models.js';
import { savePersonalFile } from './personal-space.js';
import { HttpError } from './errors.js';

const providers = new Map([
  ['qq.com','QQ 邮箱'], ['163.com','网易 163'], ['126.com','网易 126'],
  ['exmail.qq.com','腾讯企业邮箱'], ['qiye.aliyun.com','阿里企业邮箱']
]);
const root = '/api/personal-mail';
const limit = 10 * 1024 * 1024;
const upload = multer({ defParamCharset:"utf8", limits:{ files:5, fileSize:limit, fields:5, fieldSize:100000 } }).array('files',5);
const email = /^[a-z0-9_+%-]+(?:\.[a-z0-9_+%-]+)*@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
const address = value => typeof value==='string' && value.length<=254 && email.test(value);
const cleanName = name => (name || '附件').replace(/[\x00-\x1f/\\]/g,'_').slice(-160);
const label = sender => [sender?.name,sender?.address].filter(Boolean).join(' · ');
const stale = () => new HttpError(409,'邮箱或邮件已变更，请刷新收件箱。');

function options(account, protocol) {
  return { host:protocol+'.'+account.provider, port:protocol==='imap'?993:465, secure:true,
    auth:{user:account.address,pass:account.pass}, logger:false, connectionTimeout:10000,
    greetingTimeout:10000, socketTimeout:30000, tls:{rejectUnauthorized:true} };
}

const folders = new Map([
  ['sent',['Sent','Sent Messages','已发送','已发送邮件']],
  ['drafts',['Drafts','草稿箱']], ['trash',['Trash','Deleted Messages','已删除','废纸篓']],
  ['junk',['Junk','Spam','垃圾箱','垃圾邮件']]
]);
async function folderPath(client, folder) {
  if (['inbox','unread','starred'].includes(folder)) return 'INBOX';
  if (!folders.has(folder)) throw stale();
  const boxes=await client.list();
  const match=boxes.find(b=>b.specialUse?.toLowerCase()==='\\'+folder) ||
    boxes.find(b=>folders.get(folder).some(name=>name.toLowerCase()===b.path.toLowerCase()));
  if (!match) throw new HttpError(404,'邮箱服务商未提供此文件夹。');
  return match.path;
}

async function inbox(account, action, folder='inbox') {
  const client = new ImapFlow({...options(account,'imap'),clientInfo:{name:'Moumou OA',version:'1.0',vendor:'Moumou'}});
  client.on('error',()=>client.close());
  try {
    await client.connect();
    const box = await client.mailboxOpen(await folderPath(client,folder));
    return await action(client,box);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(502,'收信失败，请检查邮箱服务、IMAP 权限及授权码。');
  } finally { client.close(); }
}

async function smtp(account, message) {
  const transport = nodemailer.createTransport({...options(account,'smtp'),disableFileAccess:true,disableUrlAccess:true});
  try {
    if (message) await transport.sendMail({from:account.address,...message});
    else await transport.verify();
  } catch {
    throw new HttpError(502,message?'未能确认发送成功，请核对邮箱后再试。':'发信验证失败，请检查 SMTP 权限及授权码。');
  } finally { transport.close(); }
}

export function mountMail(app,{pool,attachmentDir}) {
  app.get(root,async(req,res)=>{
    const {rows:[account]}=await pool.query('SELECT binding,provider,address FROM personal_mailboxes WHERE owner_id=$1',[req.user.id]);
    res.json({account:account || null,providers:Array.from(providers,([id,label])=>({id,label}))});
  });

  app.put(root,async(req,res)=>{
    const {provider,address:mail,pass}=req.body || {};
    if (!providers.has(provider) || !address(mail) || typeof pass!=='string' || !pass.trim() || pass.length>256 || /[\r\n]/.test(pass))
      throw new HttpError(400,'请填写有效邮箱和客户端授权码。');
    const account={provider,address:mail,pass};
    await inbox(account,()=>{});
    await smtp(account);
    const binding=randomUUID();
    const credential=await seal(attachmentDir,'mail:'+req.user.id+':'+binding,pass);
    await pool.query(`INSERT INTO personal_mailboxes(owner_id,binding,provider,address,credential) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(owner_id) DO UPDATE SET binding=$2,provider=$3,address=$4,credential=$5`,
      [req.user.id,binding,provider,mail,credential]);
    res.json({ok:true});
  });

  app.delete(root,async(req,res)=>{
    const result=await pool.query('DELETE FROM personal_mailboxes WHERE owner_id=$1 AND binding::text=$2',[req.user.id,req.body?.binding]);
    if (!result.rowCount) throw stale();
    res.json({ok:true});
  });

  async function connected(req) {
    const {rows:[account]}=await pool.query('SELECT * FROM personal_mailboxes WHERE owner_id=$1',[req.user.id]);
    if (!account || !providers.has(account.provider) || account.binding!==req.query.binding) throw stale();
    try {account.pass=await unseal(attachmentDir,'mail:'+req.user.id+':'+account.binding,account.credential);}
    catch {throw new HttpError(503,'请重新绑定邮箱。');}
    return account;
  }

  app.get(root+'/inbox',async(req,res)=>{
    const page=Number(req.query.page || 1);
    if (!Number.isSafeInteger(page) || page<1) throw new HttpError(400,'页码无效。');
    res.json(await inbox(await connected(req),async(client,box)=>{
      const {folder,q=''}=req.query;
      if (typeof q!=='string' || q.length>100 || /[\r\n\0]/.test(q)) throw new HttpError(400,'搜索内容无效。');
      const filter=folder==='unread'?{seen:false}:folder==='starred'?{flagged:true}:{};
      const outgoing=folder==='sent' || folder==='drafts';
      if (q) filter.or=[{subject:q},outgoing?{to:q}:{from:q}];
      const matches=Object.keys(filter).length ? await client.search(filter,{uid:true}) || [] : null;
      const total=matches?.length ?? box.exists;
      const end=total-(page-1)*20;
      const start=Math.max(1,end-19);
      const range=matches ? matches.slice(start-1,end).join(',') : start+':'+end;
      const rows=end<1?[]:await client.fetchAll(range,{uid:true,envelope:true,flags:true,internalDate:true},{uid:!!matches});
      return {page,total,hasMore:start>1,items:rows.sort((a,b)=>b.uid-a.uid).map(m=>({
        id:box.uidValidity+'-'+m.uid,subject:m.envelope?.subject,from:label((outgoing?m.envelope?.to:m.envelope?.from)?.[0]),
        date:m.internalDate,unread:!m.flags?.has('\\Seen'),starred:m.flags?.has('\\Flagged')
      }))};
    },req.query.folder));
  });

  app.post(root+'/actions',async(req,res)=>{
    const {ids,action}=req.body || {};
    if (!Array.isArray(ids) || !ids.length || ids.length>20) throw stale();
    await inbox(await connected(req),async(client,box)=>{
      const range=ids.map(id=>{
        const parts=/^(\d{1,20})-([1-9]\d{0,9})$/.exec(id);
        if (!parts || String(box.uidValidity)!==parts[1]) throw stale();
        return parts[2];
      }).join(',');
      if (['read','unread','star','unstar'].includes(action)) {
        const method=['read','star'].includes(action)?'messageFlagsAdd':'messageFlagsRemove';
        const flag=['read','unread'].includes(action)?'\\Seen':'\\Flagged';
        if (!await client[method](range,[flag],{uid:true})) throw stale();
      } else if (['trash','junk','inbox'].includes(action)) {
        const dest=await folderPath(client,action);
        if (box.path===dest || !client.capabilities.has('MOVE')) throw new HttpError(409,'当前邮箱不支持此移动操作。');
        if (!await client.messageMove(range,dest,{uid:true})) throw stale();
      } else throw stale();
    },req.query.folder);
    res.json({ok:true});
  });

  async function read(req,res) {
    const parts=/^(\d{1,20})-([1-9]\d{0,9})$/.exec(req.params.id);
    if (!parts) throw stale();
    const attachment=await inbox(await connected(req),async(client,box)=>{
      if (String(box.uidValidity)!==parts[1]) throw stale();
      const uid=parts[2];
      const m=await client.fetchOne(uid,{source:{start:0,maxLength:2*limit+1},size:true,internalDate:true},{uid:true});
      if (!m?.source) throw stale();
      if (m.size>2*limit || m.source.length>2*limit) throw new HttpError(413,'邮件超过 20 MB，请在原邮箱查看。');
      const mail=await simpleParser(m.source,{skipImageLinks:true,skipTextToHtml:true,skipHtmlToText:true});
      if (req.params.index!==undefined) {
        if (!/^\d+$/.test(req.params.index)) throw stale();
        const file=mail.attachments[Number(req.params.index)];
        if (!file) throw stale();
        return file;
      }
      await client.messageFlagsAdd(uid,['\\Seen'],{uid:true}).catch(()=>{});
      res.json({subject:mail.subject,from:label(mail.from?.value[0]),date:mail.date || m.internalDate,
        replyTo:mail.replyTo?.value[0]?.address || mail.from?.value[0]?.address,messageId:mail.messageId,
        text:mail.text || (mail.html ? convert(mail.html,{selectors:[{selector:'img',format:'skip'}]}) : ''),attachments:mail.attachments.map(a=>({name:cleanName(a.filename),size:a.size}))});
    },req.query.folder);
    if (!attachment) return;
    const name=cleanName(attachment.filename);
    if (req.method==='POST') {
      const saved=await savePersonalFile(pool,req.user.id,name,attachment.content);
      return res.status(201).json(saved);
    }
    res.attachment(name).type('application/octet-stream').send(attachment.content);
  }
  app.get(root+'/messages/:id',read);
  app.get(root+'/messages/:id/files/:index',read);
  app.post(root+'/messages/:id/files/:index/save',read);

  app.post(root+'/send',(req,res,next)=>upload(req,res,err=>next(err?new HttpError(400,'最多 5 个附件，合计不超过 10 MB。'):undefined)),async(req,res)=>{
    const {to,subject,text,reply}=req.body || {};
    if (!address(to) || typeof subject!=='string' || !subject.trim() || /[\r\n]/.test(subject) || subject.length>200 ||
        typeof text!=='string' || !text.trim()) throw new HttpError(400,'请填写一位收件人的邮箱、主题和正文。');
    const files=req.files || [];
    if (files.reduce((n,f)=>n+f.size,0)>limit) throw new HttpError(413,'附件合计不能超过 10 MB。');
    const inReplyTo=typeof reply==='string' && /^<[^<>\s]{1,500}>$/.test(reply)?reply:undefined;
    await smtp(await connected(req),{to,subject,text,inReplyTo,references:inReplyTo,
      attachments:files.map(f=>({filename:cleanName(f.originalname),content:f.buffer}))});
    res.json({ok:true});
  });
}
