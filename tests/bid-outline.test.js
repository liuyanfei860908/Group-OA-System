import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkChapters, reviewPackets, signingPackets } from '../src/bid-review.js';
import { buildOutline, diffOutline, redactBidText } from '../src/bid-outline.js';

const source = text => ({id:'1',name:'测试招标.docx',kind:'original',text});
const lot = {name:'示例设备',code:'A01',projectName:'模拟采购'};
const sample = `目录
第一章 招标公告  5
第二章 投标人须知  16
第六章 投标文件格式  58
【第4页】
A01包件须提供营业执照。
B02包件须提供其他资质。
技术方案评分：进度计划完整得5分。
【章节｜第六章 投标文件格式】
第六章 投标文件格式
投 标 文 件
目   录
一、投标函……60
二、法定代表人（单位负责人）身份证明（适用于无委托代理人的情况）
二、授权委托书（适用于有委托代理人的情况）
三、资格审查资料
四、分项报价表
五、技术方案
一、投标函
1．本函承诺按时完成。
二、法定代表人（单位负责人）身份证明
附：法定代表人身份证复印件。
二、授权委托书
附：委托代理人身份证复印件。`;

test('规定目录优先于招标目录、评分及模型建议，保留签署分支与来源',async()=>{
  let prompt;
  const {chapters}=await buildOutline({lot,signer:'agent',sources:[source(sample)],ask:async messages=>{
    prompt=messages[1].content;
    return JSON.stringify({chapters:[{title:'评标办法'},{title:'追加章节'}],
      requirements:[{chapter:4,line:9999,kind:'mandatory',material:'不存在'}]});
  }});
  assert.doesNotMatch(prompt,/B02|其他资质/);
  assert.deepEqual(chapters.map(c=>c.title),['投标函','法定代表人（单位负责人）身份证明（适用于无委托代理人的情况）','授权委托书（适用于有委托代理人的情况）','资格审查资料','分项报价表','技术方案']);
  assert.deepEqual(chapters.map(c=>c.number),['一、','二、','二、','三、','四、','五、']);
  assert.equal(chapters[4].pricingRequired,true);
  assert.equal(chapters[5].pricingRequired,false);
  assert.ok(chapters.every(c=>!Object.hasOwn(c,'type')));
  assert.equal(chapters[5].requirements.find(r=>r.kind==='scoring')?.required,false);
  const req=chapters[3].requirements.find(r=>r.material.includes('营业执照'));
  assert.equal(req.source,'测试招标.docx 第4页 第6行');
  assert.equal(req.required,true);
  assert.match(chapters[1].requirements.at(-1).material,/法定代表人身份证/);
  assert.match(chapters[2].requirements.at(-1).material,/委托代理人身份证/);
  assert.match(prompt,/法定代表人身份证复印件/);
  assert.match(prompt,/委托代理人身份证复印件/);
  assert.doesNotMatch(JSON.stringify(chapters),/不存在|其他资质/);
  const legal=await buildOutline({lot,signer:'legal',sources:[source(sample)]});
  assert.match(legal.chapters[1].title,/法定代表人/);
  assert.deepEqual(legal.chapters,chapters);
});

test('按分册保留同名章节，中文层级和小数编号均按原文',async()=>{
  const {chapters}=await buildOutline({lot,sources:[source(`投标文件格式
目录
第一册 商务文件
一、资料
（一）营业执照
（二）业绩
二、附录
第二册 技术文件
一、资料
二、附录
第三册 报价文件
1. 报价表
1.1 分项报价表
1.1.1 单价表`)]});
  assert.deepEqual(chapters.map(c=>c.level),[1,2,2,1,1,1,1,2,3]);
  assert.equal(chapters[0].title,chapters[4].title);
  assert.equal(chapters[4].volume,'第二册 技术文件');
  assert.notEqual(chapters[0].id,chapters[4].id);
  assert.equal(chapters.at(-1).number,'1.1.1');
});

test('保留目录标题、混合编号和重复子标题，排除页码及正文',async()=>{
  const text='第一章 招标公告\n第六章 投标文件格式……8\n第六章 投标文件格式\n投标文件目录\n一、商务资料……12\n（一）资格文件……13\n1. 企业信息……14\n1.1 法定代表人……15\n1.2 联系方式……16\n（二）业绩文件……17\n1. 企业信息……18\n二、技术部分……19\n一、商务资料\n此处是格式正文。';
  const {chapters,directoryTitle}=await buildOutline({lot,sources:[source(text)]});
  assert.equal(directoryTitle,'投标文件目录');
  assert.deepEqual(chapters.map(c=>c.level),[1,2,3,4,4,2,3,1]);
  assert.deepEqual(chapters.map(c=>c.title),['商务资料','资格文件','企业信息','法定代表人','联系方式','业绩文件','企业信息','技术部分']);
  assert.notEqual(chapters[2].id,chapters[6].id);
});

test('无指定目录可使用模型建议，拒绝评分独立成章和伪造的资料',async()=>{
  const result=await buildOutline({lot,sources:[source('组织方案完整得5分。\n人员培训须提供培训计划。')],ask:async()=>JSON.stringify({
    chapters:[{title:'评分办法'},{title:'组织方案',number:'1.'},{title:'人员培训',number:'2.'}],
    requirements:[{line:1,chapter:2,kind:'scoring',required:true},{line:2,chapter:3,kind:'mandatory',material:'外部杜撰',required:true}]
  })});
  assert.deepEqual(result.chapters.map(c=>c.title),['组织方案','人员培训']);
  assert.equal(result.chapters[0].requirements[0].kind,'scoring');
  assert.equal(result.chapters[1].requirements[0].quote,'人员培训须提供培训计划。');
  assert.equal(result.chapters[1].requirements[0].material,'');
  assert.match(result.warnings.join(''),/模型建议/);
  const failure=await buildOutline({sources:[source('无规定目录')],ask:async()=>null});
  assert.ok(failure.chapters.some(c=>/身份证明/.test(c.title))&&failure.chapters.some(c=>/授权委托书/.test(c.title)));
  assert.match(failure.warnings.join(''),/通用目录/);
});

test('补遗只提示所涉章节，保留人工标题、正文、顺序及新增项',async()=>{
  const sources=[source(sample)];
  const {chapters:old}=await buildOutline({lot,sources});
  old[4].title='已编辑报价';
  old[4].body='报价原稿';
  old.unshift({id:'extra',title:'人工新增',body:'自填',requirements:[]});
  const {chapters:next}=await buildOutline({lot,sources:[...sources,{id:'2',kind:'addendum',name:'补遗一',text:'投标文件格式\nA01包件分项报价表改为按含税单价填报。\nB02包件技术方案修改。'}]});
  const {chapters,changes}=diffOutline(old,next);
  assert.deepEqual(changes.map(c=>c.chapterId),[old[5].id]);
  assert.match(changes[0].after,/含税单价/);
  assert.deepEqual(chapters.map(c=>c.title),old.map(c=>c.title));
  assert.equal(chapters[5].body,'报价原稿');
  assert.equal(chapters[5].requirements.at(-1).kind,'addendum');
  assert.deepEqual(diffOutline(chapters,next).changes,[]);
});

test('发送模型前遮蔽人员联系方式、证件和账号',async()=>{
  const text='联系人：模拟联系人，电话 13800000000，邮箱 test@example.org，证件 11010119900101001X，账号：1234567890123456';
  const sensitive=/模拟联系人|13800000000|test@example|110101199|1234567890/;
  assert.doesNotMatch(redactBidText(text),sensitive);
  let prompt;
  await buildOutline({lot,sources:[source(text)],ask:async messages=>{prompt=messages[1].content; return null;}});
  assert.doesNotMatch(prompt,sensitive);
});

test('旧稿补回同号章节，原稿、顺序和签署选择不被替换',async()=>{
  const {chapters:next}=await buildOutline({lot,sources:[source(sample)]});
  for(const index of [1,2]){
    const old=structuredClone(next);
    old.splice(index,1);
    Object.assign(old[1],{body:'原稿',confirmed:true,signRoles:['legal','agent']});
    const {chapters,changes}=diffOutline(old,next);
    assert.deepEqual(chapters.map(c=>c.id),next.map(c=>c.id));
    assert.deepEqual(chapters.find(c=>c.id===old[1].id),old[1]);
    assert.deepEqual(changes.map(c=>c.chapterId),[next[index].id]);
  }
});

test('旧稿和手动启用报价的章节均校验金额并排除 AI 摘录，停用后恢复正文核验',()=>{
  const c={id:'a',title:'设备清单',confirmed:true,body:'交付前检查设备。',requirements:[]};
  const errors=()=>checkChapters({studio:{chapters:[c]},approvedLot:{}},[]).filter(i=>i.level==='error');
  for(const option of [{type:'price'},{pricingEnabled:true},{pricingRequired:true}]){
    Object.assign(c,option);
    assert.ok(errors().some(i=>i.message.includes('报价')));
    assert.deepEqual(reviewPackets([c],c.body,{}),[]);
    delete c[Object.keys(option)[0]];
  }
  c.pricingEnabled=false;
  assert.deepEqual(errors(),[]);
  assert.equal(reviewPackets([c],c.body,{}).length,1);
});

test('正文编制不再提示单独填响应、签署人或不适用原因，仍核对必备附件',()=>{
  const c={id:'a',title:'授权委托书（如适用）',confirmed:true,body:'已按原表填写',requirements:[
    {kind:'mandatory',required:true,material:'证明材料',quote:'须附证明材料'}]};
  const issues=checkChapters({studio:{chapters:[c]},approvedLot:{}},[]);
  assert.ok(issues.some(i=>i.message.includes('请附证明')));
  assert.doesNotMatch(JSON.stringify(issues),/未单独填写响应|填写原因/);
  assert.doesNotMatch(signingPackets([c],[])[0].text,/未指定/);
});

test('两类签署材料按章核验，可同时编制，允许有条件排除，核验摘要只用角色及数量',async()=>{
  const {chapters}=await buildOutline({lot,sources:[source(sample)]});
  const pair=chapters.slice(1,3);
  const proofs=pair.map(c=>({chapterId:c.id,name:'敏感文件.pdf'}));
  for(const c of pair)Object.assign(c,{confirmed:true,body:'隐私内容',signRoles:['legal','agent']});
  const errors=()=>checkChapters({studio:{chapters:pair},approvedLot:{}},proofs).filter(i=>i.level==='error');
  assert.deepEqual(errors(),[]);
  pair[0].title='本人签署材料';
  assert.deepEqual(reviewPackets(pair,'隐私内容',{}),[]);
  pair[0].reason='私人说明';
  assert.deepEqual(errors(),[]);
  const packets=signingPackets(pair,proofs);
  assert.match(packets[0].text,/不适用/);
  assert.match(packets[1].text,/法定代表人、委托代理人.*附件 1 份/);
  assert.doesNotMatch(JSON.stringify(packets),/隐私内容|敏感文件|私人说明/);
  pair[1].reason='无代理人';
  assert.ok(errors().some(i=>i.message.includes('同时排除')));
  pair[0].reason='';
  assert.deepEqual(errors(),[]);
  pair[1].requirements.push({kind:'mandatory',required:true,quote:'投标人必须提交授权委托书。'});
  assert.ok(errors().some(i=>i.message.includes('不可省略')));
});

test('没有规定目录时保留模型建议的两项签署材料',async()=>{
  const {chapters}=await buildOutline({lot,sources:[source('须提交法定代表人身份证明和授权委托书。')],
    ask:async()=>JSON.stringify({chapters:[{number:'二、',title:'法定代表人身份证明（适用于无委托代理人的情况）'},
      {number:'二、',title:'授权委托书（适用于有委托代理人的情况）'}]})});
  assert.equal(chapters.length,2);
});

test('标包范围跨行限定，通用格式及补遗仍可命中，逐条响应不因新条款错位',async()=>{
  const original=source('第二包资格要求\n须提供专用资质证书。\n第一包资格要求\n须提供营业执照。\n投标文件格式\n目录\n一、资格审查\n二、技术方案');
  const inputs={lot:{code:'01',name:'第一包'},sources:[original]};
  const {chapters:old}=await buildOutline(inputs);
  assert.equal(old.length,2);
  assert.doesNotMatch(JSON.stringify(old),/专用资质/);
  assert.match(JSON.stringify(old[0]),/营业执照/);
  old[0].responses=['','已附执照'];
  const amendment={id:'2',kind:'addendum',name:'补遗',text:'01包资格审查须提供审计报告。\n02包技术方案须增加系统集成说明。'};
  const {chapters:next}=await buildOutline({...inputs,sources:[original,amendment]});
  next[0].requirements.reverse();
  const {chapters,changes}=diffOutline(old,next);
  assert.deepEqual(changes.map(c=>c.chapterId),[old[0].id]);
  assert.equal(chapters[0].responses[chapters[0].requirements.findIndex(r=>r.quote.includes('营业执照'))],'已附执照');
  assert.equal(chapters[0].responses[0],'');
  assert.doesNotMatch(JSON.stringify(chapters),/系统集成/);
});
