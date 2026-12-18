import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mountMail } from '../src/personal-mail.js';

test('个人邮箱验证、隔离、纯文本阅读、附件、回复及解绑',async t=>{
  const attachmentDir=await mkdtemp(join(tmpdir(),'oa-mail-'));
  t.after(()=>rm(attachmentDir,{recursive:true,force:true}));
  const app=express(), boxes=new Map();
  app.use(express.json(),(req,res,next)=>{req.user={id:Number(req.get('owner'))};next();});
  const saved=[];
  const pool={async query(sql,[id,binding,provider,address,credential]){
    if(sql.startsWith('INSERT INTO personal_space_items')) {
      saved.push([id,binding,provider.toString(),address]);
      return {rows:[{id:42}]};
    }
    const row=boxes.get(id);
    if(sql.startsWith('INSERT')) boxes.set(id,{binding,provider,address,credential});
    if(sql.startsWith('DELETE') && row?.binding===binding) return {rowCount:Number(boxes.delete(id))};
    if(!row) return {rows:[]};
    const {credential:secret,...profile}=row;
    return {rows:[sql.startsWith('SELECT *')?{...row}:profile]};
  }};
  mountMail(app,{pool,attachmentDir});
  app.use((err,req,res,next)=>res.status(err.status||500).json({message:err.message}));
  let sent, moved, flags, filter;
  t.mock.method(nodemailer,'createTransport',opts=>({
    async verify(){assert.equal(opts.host,'smtp.qq.com');},close(){},async sendMail(mail){sent=mail;}
  }));
  const source=Buffer.from(['From: sample@example.org','Subject: Report','Content-Type: multipart/mixed; boundary=test','',
    '--test','Content-Type: text/html; charset=utf-8','','<b>报告</b><img src="https://example.org/tracker">',
    '--test','Content-Disposition: attachment; filename="file.txt"','Content-Type: text/plain','','abc','--test--',''].join('\r\n'));
  for (const [key,fn] of Object.entries({
    async connect(){assert.equal(this.options.host,'imap.qq.com');if(this.options.auth.pass==='bad') throw new Error('bad');},
    async list(){return [{path:'已删除',specialUse:'\\Trash'}];},
    async search(criteria){filter=criteria;return [9];},
    async mailboxOpen(path){this.capabilities.set('MOVE',true);return {path,exists:1,uidValidity:20n};},async fetchAll(){return [{uid:9,flags:new Set()}];},
    async fetchOne(){return {source,size:source.length};},async messageFlagsAdd(...args){flags=args;return true;},async messageMove(...args){moved=args;return true;},close(){}
  })) t.mock.method(ImapFlow.prototype,key,fn);
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  t.after(()=>server.close());
  const call=(path='',method='GET',data,owner=1)=>fetch('http://127.0.0.1:'+server.address().port+'/api/personal-mail'+path,{
    method,headers:{owner,...(data && !(data instanceof FormData)?{'content-type':'application/json'}:{})},
    body:data instanceof FormData?data:JSON.stringify(data)
  });
  const credentials={provider:'qq.com',address:'example@qq.com',pass:'test-authorization-code'};
  assert.equal((await call('','PUT',{...credentials,provider:'invalid'})).status,400);
  assert.equal((await call('','PUT',credentials)).status,200);
  assert(!boxes.get(1).credential.includes(credentials.pass));
  const {account}=await (await call()).json();
  assert(!('credential' in account));
  const q='?binding='+account.binding;
  assert.equal((await call('','PUT',{...credentials,pass:'bad'})).status,502);
  assert.equal((await call('/inbox'+q,'GET',undefined,2)).status,409);
  const {items}=await (await call('/inbox'+q)).json();
  assert.equal(items[0].id,'20-9');
  assert.equal((await call('/inbox'+q+'&folder=unread&q=Report')).status,200);
  assert.deepEqual(filter,{seen:false,or:[{subject:'Report'},{from:'Report'}]});
  const action=(action,id='20-9',owner=1)=>call('/actions'+q,'POST',{action,ids:[id]},owner);
  assert.equal((await action('trash','21-9')).status,409);
  assert.equal((await action('trash','20-9',2)).status,409);
  assert.equal(moved,undefined);
  assert.equal((await action('star')).status,200);
  assert.deepEqual(flags,['9',['\\Flagged'],{uid:true}]);
  assert.equal((await action('trash')).status,200);
  assert.deepEqual(moved,['9','已删除',{uid:true}]);
  const mail=await (await call('/messages/20-9'+q)).json();
  assert.equal(mail.text,'报告');
  assert.equal(await (await call('/messages/20-9/files/0'+q)).text(),'abc');
  const save='/messages/20-9/files/0/save'+q;
  assert.equal((await call(save,'POST',{owner:1},2)).status,409);
  assert.equal((await call('/messages/20-9/files/2/save'+q,'POST',{})).status,409);
  assert.equal(saved.length,0);
  const result=await call(save,'POST',{owner:2});
  assert.equal(result.status,201);
  assert.deepEqual(await result.json(),{id:42});
  assert.deepEqual(saved,[[1,'file.txt','abc',3]]);
  const data=new FormData();
  data.set('to',mail.replyTo);data.set('subject','Re: Report');data.set('text','收到');data.set('reply','<test@example.org>');
  data.append('files',new Blob(['123']),'合同.txt');
  assert.equal((await call('/send'+q,'POST',data)).status,200);
  assert.equal(sent.from,credentials.address);assert.equal(sent.inReplyTo,'<test@example.org>');
  assert.equal(sent.attachments[0].filename,'合同.txt');
  assert.equal((await call('','DELETE',account)).status,200);
  assert.equal((await call('/messages/20-9'+q)).status,409);
});
