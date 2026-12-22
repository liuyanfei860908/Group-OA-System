import {test} from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {presets,validateFormat} from '../public/bid-format.js';
import {checkedFormat,recommendFormat} from '../src/bid-format.js';
import {renderBidDocument} from '../src/bid-document.js';

test('模板参数范围及 AI 脱敏，只接受可编辑样式项',async()=>{
  for(const f of presets)assert.deepEqual(validateFormat(f),f);
  const bad=structuredClone(presets[0]);
  bad.body.line=0;
  assert.throws(()=>checkedFormat(bad),{status:400});
  const source=[{text:'内部备注：项目联系人王某，字号四号。\n正文使用仿宋，行距固定 28 磅。13812345678 字体\n普通施工要求。'}];
  const result=await recommendFormat(source,async messages=>{
    const data=messages[1].content;
    assert.doesNotMatch(data,/王某|13812345678|普通施工要求/);
    assert.match(data,/正文使用仿宋/);
    return JSON.stringify({format:{body:{font:'仿宋',lineMode:'exact',line:28,extra:'ignored'}},reason:'按原文'});
  });
  assert.deepEqual(result.format.body,{...presets[0].body,font:'仿宋',lineMode:'exact',line:28});
  assert.deepEqual(result.format.heading1,presets[0].heading1);
  const same=await recommendFormat(source,async()=>'{"format":{},"reason":"已符合"}',presets[1]);
  assert.deepEqual(same.format,presets[1]);
  await assert.rejects(recommendFormat(source,async()=>'无可用格式'),{status:422});
  await assert.rejects(recommendFormat(source,async()=>'{"format":{"body":{"size":900}}}'),{status:400});
});

test('模板应用于整本编辑、原表、再次打开与 Word、PDF 成稿',async()=>{
  const format=structuredClone(presets[0]);
  Object.assign(format.body,{font:'仿宋',size:14,before:3,after:5,lineMode:'exact',line:28});
  const chapters=[{id:1,title:'项目要求',body:'正文示例',forms:[{title:'项目要求',formXml:JSON.stringify({
    version:1,blocks:[{text:'原表文字'},{headers:['名称'],count:1,widths:[100],rows:[[['名称',1,'']],[['内容',1,'']]]}]
  })}]}];
  const options={title:'项目',chapters,format,editor:true};
  const zip=await JSZip.loadAsync(await renderBidDocument(options));
  const styles=await zip.file('word/styles.xml').async('string');
  const body=styles.split('w:styleId="BidBody"')[1].split('</w:style>')[0];
  for(const attr of ['w:eastAsia="仿宋"','w:val="28"','w:line="560"','w:lineRule="exact"','w:before="60"','w:after="100"','w:firstLineChars="200"'])assert.ok(body.includes(attr),attr);
  assert.match(styles,/w:styleId="Heading1"[^]*?w:eastAsia="黑体"/);
  const part='word/document.xml',xml=await zip.file(part).async('string');
  assert.match(xml,/w:val="BidCell"/);
  assert.equal(xml.match(/w:val="BidBody"/g).length,2);
  zip.file(part,xml.replace('正文示例','编辑后保留'));
  const {changes}=await renderBidDocument({...options,edited:await zip.generateAsync({type:'nodebuffer'})});
  chapters[0].office=changes[0].groups;
  const reopened=await renderBidDocument(options);
  assert.deepEqual(await renderBidDocument({...options,edited:reopened}),{changes:[],fields:{}});
  const final=await renderBidDocument({...options,editor:false});
  assert.match(final.text,/原表文字[\s\S]*编辑后保留/);
  assert.equal(final.pdf.subarray(0,5).toString(),'%PDF-');
  const finalStyles=await (await JSZip.loadAsync(final.document)).file('word/styles.xml').async('string');
  assert.match(finalStyles,/仿宋/);
  assert.match(finalStyles,/w:line="560"/);
});
