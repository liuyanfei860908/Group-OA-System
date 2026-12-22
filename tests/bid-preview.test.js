import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import {renderBidDocument} from '../src/bid-document.js';
import {reviewPackets} from '../src/bid-review.js';

const fixture=()=>({
  editor:true,title:'测试项目',fields:{招标人:'招标单位'},
  chapters:[
    {id:1,number:'一、',title:'申请书',forms:[{title:'申请书',formXml:JSON.stringify({version:1,blocks:[
      {text:'致：{{招标人}}'}, {text:'日期：{{投标日期}}'},
      {headers:['名称','说明'],count:1,widths:[200,400],rows:[
        [['名称',1,''],['说明',1,'']],[['原始内容',1,''],['未公开资料',1,'']]]}
    ]})}]},
    {id:2,number:'二、',title:'技术方案',body:'原始正文',requirements:[]},
    {id:3,number:'三、',title:'附录',body:'{{投标日期}}'}
  ]
});
async function edit(book,fn){
  const zip=await JSZip.loadAsync(book);
  const part='word/document.xml';
  zip.file(part,fn(await zip.file(part).async('string')));
  return zip.generateAsync({type:'nodebuffer'});
}
test('整本 Word 直接编辑原表、同名字段和正文，重开与成稿保留改动',async()=>{
  const options=fixture();
  const book=await renderBidDocument(options);
  const edited=await edit(book,xml=>xml.replace('原始正文','编辑后的正文').replace('原始内容','更新单元格').replace('【待填入投标日期】','2026年12月'));
  const {changes,fields}=await renderBidDocument({...options,edited});
  assert.deepEqual(fields,{投标日期:'2026年12月'});
  assert.deepEqual(changes.map(x=>x.index),[1,2]);
  Object.assign(options.fields,fields);
  for(const item of changes)Object.assign(options.chapters[item.index-1],{office:item.groups,body:item.text,officeProse:item.prose});
  const reopened=await renderBidDocument(options);
  const xml=await (await JSZip.loadAsync(reopened)).file('word/document.xml').async('string');
  assert.equal(xml.match(/2026年12月/g).length,3); // 封面和两处正文
  assert.match(xml,/更新单元格/);
  assert.match(xml,/编辑后的正文/);
  assert.deepEqual(await renderBidDocument({...options,edited:reopened}),{fields:{},changes:[]});
  const final=await renderBidDocument({...options,editor:false});
  assert.match(final.text,/更新单元格[\s\S]*编辑后的正文/);
  assert.doesNotMatch(final.text,/原始正文|原始内容|待填入/);
  assert.equal(final.pdf.subarray(0,5).toString(),'%PDF-');
  assert.doesNotMatch(JSON.stringify(reviewPackets(options.chapters.map(c=>({requirements:[],...c})),final.text,fields)),/未公开资料/);
});
test('整本 Word 保存拒绝被删除的书签、动态指令和被修改的联动报价',async()=>{
  const options=fixture(),book=await renderBidDocument(options);
  for(const fn of [s=>s.replace('w:name="bid1"','w:name="missing"'),s=>s.replace('原始正文</w:t>','原始正文</w:t><w:instrText>unsupported</w:instrText>')]){
    await assert.rejects(renderBidDocument({...options,edited:await edit(book,fn)}),{status:422});
  }
  options.chapters[1].managedPrice=true;
  await assert.rejects(renderBidDocument({...options,edited:await edit(book,s=>s.replace('原始正文','100'))}),{status:422});
});
