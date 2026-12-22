// Synthetic regression document. Do not use a business bid as a test fixture here.
import assert from 'node:assert/strict';
import {writeFile, mkdir, readFile, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {createServerAutomationHost} from '@docx-editor.dev/core/automation';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import {tenderWord} from '../../src/tender-word.js';

const directory = process.argv[2];
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const ns = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const group = 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup';
const wps = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const relationship = (id,type,target)=>`<Relationship Id="${id}" Type="${rel}/${type}" Target="${target}"/>`;
const inline = (id, uri, h, xml) => `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="4900000" cy="${h}"/><wp:docPr id="${id}" name="Figure ${id}"/><a:graphic><a:graphicData uri="${uri}">${xml}</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;

function diagram(id, first, last) {
  const box = (n,x,label) => `<wps:wsp><wps:cNvPr id="${n}" name="Node ${n}"/><wps:cNvSpPr/>
  <wps:spPr><a:xfrm><a:off x="${x}" y="0"/><a:ext cx="1800000" cy="450000"/></a:xfrm>
  <a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="E5EFFA"/></a:solidFill></wps:spPr>
  <wps:txbx><w:txbxContent><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>${label}</w:t></w:r></w:p></w:txbxContent></wps:txbx><wps:bodyPr anchor="ctr"/></wps:wsp>`;
  return inline(id, group, 450000,`<wpg:wgp xmlns:wpg="${group}" xmlns:wps="${wps}"><wpg:cNvGrpSpPr/>
  <wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="4900000" cy="450000"/><a:chOff x="0" y="0"/><a:chExt cx="4900000" cy="450000"/></a:xfrm></wpg:grpSpPr>
  ${box(id+1,0,first)}${box(id+2,3100000,last)}
  <wps:wsp><wps:cNvPr id="${id+3}" name="Link ${id}"/><wps:cNvCnPr><a:stCxn id="${id+1}" idx="3"/><a:endCxn id="${id+2}" idx="1"/></wps:cNvCnPr>
  <wps:spPr><a:xfrm><a:off x="1800000" y="225000"/><a:ext cx="1300000" cy="0"/></a:xfrm><a:prstGeom prst="straightConnector1"><a:avLst/></a:prstGeom><a:ln w="19050"><a:solidFill><a:srgbClr val="224B79"/></a:solidFill><a:tailEnd type="triangle"/></a:ln></wps:spPr><wps:bodyPr/></wps:wsp></wpg:wgp>`);
}
const chartXml = `<c:chartSpace xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="${ns}" xmlns:r="${rel}"><c:chart><c:plotArea>
<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:v>交付数量</c:v></c:tx><c:spPr><a:solidFill><a:srgbClr val="315F91"/></a:solidFill></c:spPr>
<c:cat><c:strRef><c:f>Data!$A$2:$A$3</c:f><c:strCache><c:ptCount val="2"/><c:pt idx="0"><c:v>一期</c:v></c:pt><c:pt idx="1"><c:v>二期</c:v></c:pt></c:strCache></c:strRef></c:cat>
<c:val><c:numRef><c:f>Data!$B$2:$B$3</c:f><c:numCache><c:formatCode>0</c:formatCode><c:ptCount val="2"/><c:pt idx="0"><c:v>12</c:v></c:pt><c:pt idx="1"><c:v>18</c:v></c:pt></c:numCache></c:numRef></c:val>
</c:ser><c:axId val="1"/><c:axId val="2"/></c:barChart>
<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/><c:crossAx val="2"/></c:catAx>
<c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/><c:majorGridlines/><c:crossAx val="1"/></c:valAx>
</c:plotArea></c:chart><c:externalData r:id="data"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`;

async function sample(){
  const zip=await JSZip.loadAsync(await tenderWord('四类对象往返验证','| 阶段 | 数量 |\n| --- | --- |\n| 一期 | 12 |\n| 二期 | 18 |'));
  const book=new ExcelJS.Workbook();
  book.addWorksheet('Data').addRows([['阶段','交付数量'],['一期',12],['二期',18]]);
  zip.file('word/embeddings/data.xlsx',await book.xlsx.writeBuffer());
  zip.file('word/charts/chart1.xml',chartXml);
  zip.file('word/charts/_rels/chart1.xml.rels',`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationship('data','package','../embeddings/data.xlsx')}</Relationships>`);
  async function insert(path,before,xml){
    const original=await zip.file(path).async('string');
    assert.ok(original.includes(before));
    zip.file(path,original.replace(before,()=>xml+before));
  }
  await insert('word/_rels/document.xml.rels','</Relationships>',relationship('chart','chart','charts/chart1.xml'));
  await insert('[Content_Types].xml','</Types>','<Override PartName="/word/charts/chart1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/><Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/>');
  const caption = label=>`<w:p><w:r><w:t>${label}</w:t></w:r></w:p>`;
  await insert('word/document.xml','<w:sectPr>',caption('交付进度')+inline(1,ns,1800000,`<c:chart xmlns:c="${ns}" r:id="chart"/>`)+
    caption('验收流程')+diagram(10,'送检','验收')+caption('项目组织架构')+diagram(20,'项目负责人','技术负责人'));
  return zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
}

async function verify(bytes){
  const zip=await JSZip.loadAsync(bytes,{checkCRC32:true});
  const xml=await zip.file('word/document.xml').async('string');
  assert.match(xml,/<w:tbl\b/);
  assert.match(xml,/<c:chart\b/);
  assert.equal(xml.match(/<wpg:wgp\b/g)?.length,2);
  assert.equal(xml.match(/<wps:wsp\b/g)?.length,6);
  for (const name of ['送检','验收','项目负责人','技术负责人']) assert.ok(xml.includes(name));
  for (const id of [10,20]) {
    assert.ok(xml.includes('stCxn id="'+(id+1)+'"'));
    assert.ok(xml.includes('endCxn id="'+(id+2)+'"'));
  }
  const book=new ExcelJS.Workbook();
  await book.xlsx.load(await zip.file('word/embeddings/data.xlsx').async('nodebuffer'));
  assert.equal(book.getWorksheet('Data').getCell('B3').value,18);
  assert.match(await zip.file('word/charts/chart1.xml').async('string'),/Data!\$B\$2:\$B\$3/);
  assert.match(await zip.file('word/charts/_rels/chart1.xml.rels').async('string'),/embeddings\/data.xlsx/);
}
const before=await sample();
await verify(before);
const {host}=createServerAutomationHost(before);
const run=op=>host.execute({operations:[op]}).results[0].value;
const body=run({op:'getBody',document:run({op:'getDocument'}).handle}).handle;
run({op:'insertText',at:{body,at:'start'},text:'已复核 · '});
const result=host.save();
host.dispose();
assert.ok(result.ok);
if (directory) {
  await mkdir(directory,{recursive:true});
  await writeFile(join(directory,'objects.docx'),before);
  await writeFile(join(directory,'objects-edited.docx'),result.bytes);
}
await verify(result.bytes);
const reopened=createServerAutomationHost(result.bytes);
assert.ok(reopened.ok);
reopened.host.dispose();
// Exercise the same cache refresh as a formal export. Writer's re-saved
// document can have visible lines without either connector endpoint.
const dir=await mkdtemp(join(tmpdir(),'bid-objects-'));
try {
  const env={...process.env,XDG_CACHE_HOME:dir};
  if(process.platform==='darwin' && !env.FONTCONFIG_FILE){
    env.FONTCONFIG_FILE=join(dir,'fonts.conf');
    await writeFile(env.FONTCONFIG_FILE,'<fontconfig><dir>/System/Library/Fonts</dir><dir>/Library/Fonts</dir><cachedir prefix="xdg">fontconfig</cachedir></fontconfig>');
  }
  const runFile=(cmd,args)=>execFileSync(cmd,args,{env,cwd:dir,timeout:120000});
  const convert=(file,format)=>runFile('soffice',['-env:UserInstallation='+pathToFileURL(join(dir,'profile')).href,
    '--headless','--norestore','--convert-to',format,'--outdir','out',file]);
  await writeFile(join(dir,'edition.docx'),result.bytes);
  await mkdir(join(dir,'out'));
  convert('edition.docx','docx:Office Open XML Text');
  runFile(process.env.BID_DOCUMENT_PYTHON||'python3',[fileURLToPath(new URL('../../src/bid-document-render.py',import.meta.url)),'--cache-pages']);
  const final=await readFile(join(dir,'final.docx'));
  await verify(final);
  convert('final.docx','pdf:writer_pdf_Export');
  const pdf=await readFile(join(dir,'out','final.pdf'));
  assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
  if (directory) {
    await writeFile(join(directory,'objects-final.docx'),final);
    await writeFile(join(directory,'objects-final.pdf'),pdf);
  }
} finally { await rm(dir,{recursive:true,force:true}); }
console.log('内核重开、成稿对象结构和 PDF 生成通过。桌面 Word 中逐项编辑须单独验证。');
