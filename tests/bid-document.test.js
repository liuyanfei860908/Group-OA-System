import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import JSZip from 'jszip';
import { buildOutline } from '../src/bid-outline.js';
import { attachForms } from '../src/bid-workspace.js';
import { extractBidStructure, bidFormTables, fillBidFormTables, extractBidForms, renderBidDocument, renderBidReport } from '../src/bid-document.js';

const python = process.env.BID_DOCUMENT_PYTHON || 'python3';
const ready = (cmd, ...args) => spawnSync(cmd, args, { stdio: 'ignore' }).status === 0;
const images = ready(python, '-c', 'import PIL') && ready('pdfinfo', '-v') && ready('pdftoppm', '-v');

async function sample() {
  const zip = new JSZip();
  const p = text => '<w:p><w:r><w:t>' + text + '</w:t></w:r></w:p>';
  const cell = (text, prop = '') => '<w:tc><w:tcPr>' + prop + '</w:tcPr>' + p(text) + '</w:tc>';
  const row = cells => '<w:tr>' + cells.join('') + '</w:tr>';
  zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    p('第二章 投标人须知') + p('投标函') + p('不属于表式') + p('第六章 投标文件格式') +
    p('一、授权委托书') + p('本人  （姓名）系  （投标人名称）的法定代表人，现委托（姓名）') +
    p('投标人：    （盖单位章）') + p('法定代表人：       （签字）') + p('项目名称：_____') +
    '<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>隐藏数据</w:t></w:r>' +
    '<w:r><w:instrText>INCLUDEPICTURE external.invalid</w:instrText></w:r>' +
    '<w:r><w:t>{{招标</w:t></w:r><w:r><w:t>编号}}</w:t></w:r></w:p>' +
    p('6.1 投标物资报价表') + '<w:tbl>' +
    row([cell('物资名称','<w:vMerge w:val="restart"/>'),cell('单价','<w:gridSpan w:val="2"/>')]) +
    row([cell('','<w:vMerge/>'),cell('不含税'),cell('含税')]) + row([cell(''),cell(''),cell('')]) +
    '</w:tbl></w:body></w:document>');
  zip.file('word/_rels/document.xml.rels', '<Relationships><Relationship TargetMode="External" Target="https://external.invalid/"/></Relationships>');
  return zip.generateAsync({ type:'nodebuffer' });
}

test('提取格式章的可编辑内容，区分合并表头，排除指令、外部关系和隐藏信息', async () => {
  const forms = await extractBidForms(await sample(), '.DOCX');
  assert.deepEqual(forms.map(f => f.title), ['授权委托书', '投标物资报价表']);
  assert.deepEqual(forms[0].fields, ['法定代表人','投标单位','委托代理人','项目名称','招标编号']);
  const source=forms[0].formXml;
  const paragraph=JSON.parse(source).blocks[0].text;
  const edited=fillBidFormTables(source,[],[{index:0,text:paragraph+' 已核对'}]);
  assert.equal(JSON.parse(edited).blocks[0].text,paragraph+' 已核对');
  assert.throws(()=>fillBidFormTables(source,[],[{index:0,text:'删除关联字段'}]),{status:400});
  assert.deepEqual(forms[1].headers, ['物资名称','单价不含税','单价含税']);
  assert.doesNotMatch(JSON.stringify(forms), /external.invalid|INCLUDEPICTURE|不属于表式|隐藏数据|<w:/);
  await assert.rejects(extractBidForms(Buffer.from('not word'), 'doc'), {status:422});
  await assert.rejects(extractBidForms(Buffer.from('not word'), 'docx'), {status:422});
  await assert.rejects(extractBidForms(Buffer.alloc(0), 'pdf'), {status:400});
});

test('格式章自动目录、无表父章和四级 Word 标题合并，同名表按编号归属',async()=>{
  const zip=new JSZip();
  const p=(text,style='Normal')=>'<w:p><w:pPr><w:pStyle w:val="'+style+'"/></w:pPr><w:r><w:t>'+text+'</w:t></w:r></w:p>';
  zip.file('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'+
    p('招标文件目录','TOC1')+p('第六章 投标文件格式','Heading1')+p('投标文件目录')+
    '<w:sdt><w:sdtContent>'+p('一、资格资料……1','TOC1')+p('二、其他材料……8','TOC1')+'</w:sdtContent></w:sdt>'+
    p('一、资格资料','Heading2')+p('（一）注册资料','Heading3')+p('企业资质','Heading4')+
    p('营业执照','Heading5')+p('请附证明。')+p('（二）其他材料','Heading3')+p('资格表内容。')+
    p('二、其他材料','Heading2')+p('末章内容。')+'</w:body></w:document>');
  const word=await extractBidStructure(await zip.generateAsync({type:'nodebuffer'}),'docx');
  const text='第六章 投标文件格式\n投标文件目录\n一、资格资料\n二、其他材料';
  const {chapters,directoryTitle}=await buildOutline({sources:[{name:'测试',text,word}]});
  assert.equal(directoryTitle,'投标文件目录');
  assert.deepEqual(chapters.map(c=>c.title),['资格资料','注册资料','企业资质','营业执照','其他材料','其他材料']);
  assert.deepEqual(chapters.map(c=>c.level),[1,2,3,4,2,1]);
  const result=attachForms(chapters,word.forms);
  assert.match(result[4].forms[0].formXml,/资格表内容/);
  assert.match(result[5].forms[0].formXml,/末章内容/);
  const old=[{...result[0],forms:result[4].forms,textEdits:[[{index:0,text:'已校对'}]]}];
  const moved=attachForms(chapters,word.forms,old);
  assert.deepEqual(moved[4].textEdits,old[0].textEdits);
  assert.equal(moved[5].textEdits,undefined);
});

test('只允许按服务端的原表形状编辑内容，锁定纵向合并的延续格', async () => {
  const [,quote] = await extractBidForms(await sample(), 'docx');
  const [table] = bidFormTables(quote.formXml);
  assert.deepEqual(table.locked[1], [true,false,false]);
  table.rows[2][0] = '样品 <w:evil/> & 设备';
  const changed = fillBidFormTables(quote.formXml, [table]);
  assert.deepEqual(bidFormTables(changed), [table]);
  const rejected = () => assert.throws(() => fillBidFormTables(quote.formXml, [table]), {status:400});
  table.rows[1][0] = '锁定';
  rejected();
  table.rows[1][0] = '';
  table.rows.pop();
  rejected();
});

test('拒绝原始 XML 和没有目标章节的证明文件', async () => {
  await assert.rejects(renderBidDocument({ chapters:[{id:1,title:'表',formXml:'<w:p/>'}] }), {status:422});
  await assert.rejects(renderBidDocument({ files:[{chapterId:2}] }), {status:400});
});

test('生成可分页的标书、报告及跨章节复用的附件', {
  skip: !images || !ready('soffice', '--version') ? '需要 Pillow、Poppler 和 LibreOffice' : false,
  timeout:120000,
}, async () => {
  const [auth, quote] = await extractBidForms(await sample(), 'docx');
  const report = await renderBidReport({ title:'校对报告',body:'测试第一行\n第二行' });
  assert.equal(report.subarray(0,5).toString(), '%PDF-');
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const rows = Array.from({length:110}, (_,i) => ['材料'+i,'10.00','11.30']);
  const labels = ['材料费','人工费','机械加工费','水电费','管理费','利税','运杂费'];
  const cost = {title:'物资报价成本分析表',headers:['物资名称',...labels,'到站单价','备注/来源'],
    rows:['甲材料','乙材料'].map(name => [name,...labels.map(()=>'1.00'),'7.00','成本说明'])};
  const headers = ['序号','项目','单位','数量','单价（元）','金额','备注/来源'];
  const template = [headers,...[...labels.map(key=>key+'小计'),'生产成本合计','成本合计','出厂单价','到站单价']
    .map(label => ['',label,'','','','',''])].map(row => row.map(value=>[value,1,'']));
  const costForm = {title:cost.title,formXml:JSON.stringify({version:1,blocks:[
    {text:'物资名称：　规格型号：'},{headers,rows:template,count:1,widths:[]} ]})};
  const chapters = [
    {id:1,number:'一、',title:auth.title,formXml:auth.formXml,body:'项目 {{项目名称}}'},
    {id:2,number:'二、',title:'分项报价表',forms:[quote,costForm],tables:[{title:quote.title,headers:quote.headers,rows},cost]},
    {id:3,number:'2.1.1.1',level:4,title:'附件',body:'说明正文'}
  ];
  const { document, pdf, text } = await renderBidDocument({
    title:'标书',directoryTitle:'投标文件目录',lot:{projectName:'测试<项目>',companyName:'甲&乙',name:'测试包'},chapters,
    fields:{法定代表人:'测试甲',委托代理人:'测试乙',招标编号:'A-901'},
    files:[{chapterId:1,name:'首章图.png',document:image},{chapterId:3,name:'复用图.png',document:image},
      {chapterId:3,name:'附件.pdf',mime_type:'application/pdf',document:report}]
  });
  assert.equal(pdf.subarray(0,5).toString(), '%PDF-');
  assert.match(text,/投标文件目录/);
  assert.match(text,/2\.1\.1\.1\s*附件/);
  assert.match(text, /本人测试甲系甲&乙.*现委托测试乙/);
  assert.match(text, /测试<项目>[\s\S]*A-901[\s\S]*首章图[\s\S]*材料109[\s\S]*说明正文[\s\S]*复用图[\s\S]*附件.pdf/);
  assert.doesNotMatch(text, /隐藏数据|external.invalid|{{/);
  assert.equal((text.match(/生产成本合计\s*4.00\s*成本合计\s*5.00\s*出厂单价\s*6.00\s*到站单价\s*7.00/g)||[]).length, 2);
  const zip = await JSZip.loadAsync(document);
  const xml = await zip.file('word/document.xml').async('string');
  assert.match(xml, /w:orient="landscape"/);
  // Preserve the OA-authored media relationship, not Writer's renamed image copies.
  assert.ok(zip.file('word/media/page1.jpg'));
  assert.match(xml, /r:embed="page1"/);
  assert.match(xml, /w:gridSpan w:val="2"/);
  assert.equal((xml.match(/<w:tblHeader/g)||[]).length, 4);
  assert.equal((xml.match(/<w:drawing>/g)||[]).length, 3);
  assert.equal(zip.file(/^word\/media\/.+/).length, 2);
  assert.equal((xml.match(/PAGEREF bid\d+[^<]*<\/w:instrText>.*?<w:t[^>]*>\d+<\/w:t>/g)||[]).length, 3);
});
