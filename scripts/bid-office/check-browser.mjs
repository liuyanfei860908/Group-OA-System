// Optional UI regression. Run from the project root with Playwright and Chrome available.
import {createRequire} from 'node:module';
import express from 'express';
import multer from 'multer';
import {renderBidDocument} from '../../src/bid-document.js';
import assert from 'node:assert/strict';
const {chromium}=createRequire(import.meta.url)('playwright');
const app=express();
const opts={editor:true,title:'测试标书',lot:{branchName:'示例单位'},chapters:[{id:'one',title:'技术文件',number:'一、',level:1,body:'原始文本',parameters:''}],sources:[],files:[],revision:1};
const file=await renderBidDocument(opts);
app.get('/test',(req,res)=>res.send('<body><script type="module">import {bidPage} from "/bid-workbench.js";let d=await bidPage("",1);document.body.innerHTML=d.html;d.bind(document.body)</script></body>'));
const base='/api/tenders/drafts/1/bid';
app.get(base,(req,res)=>res.json(opts));
app.get('/api/tenders/models',(req,res)=>res.json({items:[]}));
app.get(base+'/office',(req,res)=>res.send(file));
const edits=[];
let done;
const pending=new Promise(resolve=>done=resolve);
app.post(base+'/office',multer().single('file'),async(req,res)=>{
  const {changes}=await renderBidDocument({...opts,edited:req.file.buffer});
  edits.push(changes[0]?.text);
  if(edits.length===1)await pending;
  res.json({revision:++opts.revision,sync:false,states:[{confirmed:false}]});
});
app.use(express.static('public'));
const server=app.listen(0,'127.0.0.1');
await new Promise(done=>server.once('listening',done));
let browser;
try{
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(8000);
  await page.goto('http://127.0.0.1:'+server.address().port+'/test');
  await page.waitForFunction(()=>document.querySelector('[data-saved]')?.textContent==='已载入');
  const edit=async(text)=>{
    const frame=page.frames()[1];await frame.locator('[contenteditable=true]').first().focus();
    await page.keyboard.insertText(text);
    await page.waitForFunction(()=>document.querySelector('[data-saved]')?.textContent==='未保存');
  };
  await edit('第一次');
  const save=page.locator('[data-bid=save]');
  await save.click();
  await page.waitForFunction(()=>document.querySelector('[data-saved]').textContent==='正在保存…');
  await edit('第二次');
  done();
  await page.waitForFunction(()=>document.querySelector('[data-saved]').textContent==='有新修改未保存');
  await save.click();
  await page.waitForFunction(()=>document.querySelector('[data-saved]').textContent==='已保存');
  assert.match(edits[0],/第一次/);
  assert.doesNotMatch(edits[0],/第二次/);
  assert.match(edits[1],/第一次/);
  assert.match(edits[1],/第二次/);
  assert.deepEqual(errors,[]);
  console.log('Chrome OA workbench: edits made while saving survived, verified twice');
} finally {done();await browser?.close();server.close()}

