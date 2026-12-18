import {test} from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import {calculate,capital,importPrice} from '../src/tender-price.js';
import {splitSource,mergeAnalysis} from '../src/tender-tasks.js';
import {official,issues} from '../src/tender-studio.js';
import {inspectTemplate,applyTemplate} from '../src/tender-template.js';
import {tenderWord} from '../src/tender-word.js';

const row={name:'设备',model:'A',qty:'3',price:'0.335',rate:'13'};
test('按行四舍五入，校验最高限价、重复行、原表金额、税额及中文金额',()=>{
  const q=calculate({rows:[row]});
  assert.deepEqual([q.total,q.tax,q.capital],['1.01','0.12','壹元零壹分']);
  assert.equal(calculate({inclusive:false,rows:[row]}).total,'1.14');
  assert.throws(()=>calculate({rows:[row,row]}),/重复/);
  assert.throws(()=>calculate({rows:[row],limit:'1'}),/限价/);
  assert.throws(()=>calculate({rows:[{...row,expected:'1.00'}]}),/不符/);
  assert.equal(capital(10001000100n),'壹亿零壹万零壹元整');
});
test('Excel 根据列名、百分比格式导入',async()=>{
  const book=new ExcelJS.Workbook(), sheet=book.addWorksheet('清单');
  sheet.addRow(['产品名称','税率','单价','数量','含税合计']);
  sheet.addRow(['设备',.13,12.6,2,25.2]);
  sheet.getCell('B2').numFmt='0%';
  const rows=await importPrice(await book.xlsx.writeBuffer());
  assert.equal(rows[0].rate,'13');
  assert.equal(calculate({rows}).total,'25.20');
});
test('超过四万字和百条的要求按段定位，重叠引用去重',()=>{
  const lines=Array.from({length:210},(_,i)=>'条款'+i+'。'.repeat(230));
  const source=lines.join('\n'),parts=splitSource(source);
  const results=parts.map(p=>({sections:['技术'],items:source.slice(p.start,p.end).split('\n').map((s,i)=>({section:'技术',type:'mandatory',requirement:s.slice(0,8),quote:s.slice(0,8),line:p.line+i+1}))}));
  const a=mergeAnalysis([...results,results[0]],source);
  assert.equal(a.items.length,210);
  assert.equal(a.items.at(-1).line,210);
  assert.equal(a.more,false);
});
test('正式稿去除内部标记，报价本地统一回填，缺少引用时阻止定稿',()=>{
  const d={content:'投标总价：{{投标总价}} 元 [R001]',studio:{price:{...calculate({rows:[row]}),locked:true}}};
  assert.match(official(d,{}),/投标总价：1.01 元/);
  assert.doesNotMatch(official(d,{}),/R001/);
  assert.equal(issues(d,[{id:'R001',required:true}]).errors.length,0);
  assert.ok(issues(d,[{id:'R002',required:true}]).errors.length);
});
test('Word 模板保留表格和样式，替换字段并隔离内部资料',async()=>{
  const bytes=await tenderWord('投标函','|单位|名称|\n|---|---|\n|投标人|{{投标单位}}|\n{{正文}}');
  assert.deepEqual(await inspectTemplate(bytes),['投标单位','正文']);
  const body=await tenderWord('候选','技术说明',{custom:true,proofs:[],matrix:[{notes:'内部资料'}]});
  const result=await applyTemplate(bytes,{'投标单位':'甲&乙'},body);
  const doc=await (await JSZip.loadAsync(result)).file('word/document.xml').async('string');
  assert.match(doc,/甲&amp;乙/);
  assert.match(doc,/技术说明/);
  assert.match(doc,/<w:tbl>/);
  assert.doesNotMatch(doc,/内部资料|逐项响应表|{{正文}}/);
});
import {remapReferences} from '../src/tender-workflow.js';
test('补遗重排保留同一条款关联，实质变更不继承原响应',()=>{
  const a={id:'R001',key:'a'},b={id:'R002',key:'b'};
  const after={items:[{...b,id:'R001'},{...a,id:'R002',material:'新增材料'}]};
  assert.equal(remapReferences('[R002]',{items:[a,b]},after),'[R001]');
  assert.match(remapReferences('[R001]',{items:[a,b]},after),/待补充/);
});
test('识别下划线与拆分的 Word 域，保留原始文字',async()=>{
  const z=await JSZip.loadAsync(await tenderWord('投标函','项目名称：________\n{{投标单位}}'));
  const name='word/document.xml';
  z.file(name,(await z.file(name).async('string')).replace('{{投标单位}}','{{投标</w:t></w:r><w:r><w:t>单位}}'));
  const input=await z.generateAsync({type:'nodebuffer'});
  assert.deepEqual(await inspectTemplate(input),['项目名称','投标单位']);
});
