import JSZip from 'jszip';
import {HttpError} from './errors.js';

const token=/{{([^{}<>]{1,60})}}/g;
const files=z=>z.file(/^word\/(document|header\d+|footer\d+)\.xml$/);
function normalizeFields(xml){
  // Word often splits a placeholder between runs. Keep all surrounding run styles.
  return xml.replace(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g,p=>{
    const texts=[...p.matchAll(/<w:t(?:\s[^>]*)?>([^<>]*)<\/w:t>/g)];
    const pieces=texts.map(m=>m[1]);
    const whole=pieces.join('');
    if(!whole.includes('{{')&&!/_{2,}/.test(whole))return p;
    const spans=[...whole.matchAll(token)];
    for(const m of whole.matchAll(/(项目名称|投标单位|标包编号|投标总价|金额大写)[：:]\s*(_{2,})/g))
      spans.push({index:m.index+m[0].length-m[2].length,0:m[2],1:m[1]});
    for(const m of spans.sort((a,b)=>b.index-a.index)){
      let pos=0;
      for(let n=0;n<texts.length;n++){
        const left=m.index-pos,right=left+m[0].length;
        pos+=texts[n][1].length;
        if(right<=0||left>=texts[n][1].length)continue;
        pieces[n]=pieces[n].slice(0,Math.max(0,left))+(left>=0?'{{'+m[1]+'}}':'')+pieces[n].slice(right);
      }
    }
    let i=0;
    return p.replace(/(<w:t(?:\s[^>]*)?>)[^<>]*(<\/w:t>)/g,(_,a,b)=>a+pieces[i++]+b);
  });
}
async function open(bytes){
  let z;
  try{z=await JSZip.loadAsync(bytes);}catch{}
  if(!z?.file('word/document.xml')||Object.keys(z.files).some(n=>/vbaProject|embeddings|activeX|altChunk/i.test(n))||
    Object.values(z.files).reduce((n,f)=>n+(f._data?.uncompressedSize||0),0)>50000000)
    throw new HttpError(400,'请使用不含宏、嵌入对象的 DOCX 模板。');
  for(const f of z.file(/\.rels$/))if(/TargetMode\s*=\s*["']External/i.test(await f.async('string')))throw new HttpError(400,'请移除模板中的外部链接。');
  for(const file of files(z))z.file(file.name,normalizeFields(await file.async('string')));
  return z;
}
export async function inspectTemplate(bytes){
  const z=await open(bytes),fields=new Set();
  for(const file of files(z)){
    const xml=await file.async('string');
    if(/DDE|INCLUDETEXT|INCLUDEPICTURE|\bLINK\s/i.test(xml))throw new HttpError(400,'模板包含外部域，请移除后重试。');
    for(const m of xml.matchAll(token))fields.add(m[1]);
    if(/{{|}}/.test(xml.replace(token,'').replace(/<[^>]*>/g,'')))throw new HttpError(400,'存在跨格式占位符，请在 Word 中重新输入完整字段。');
  }
  return [...fields];
}
export async function applyTemplate(bytes,map,standard){
  const z=await open(bytes),g=await JSZip.loadAsync(standard);
  const source=await g.file('word/document.xml').async('string');
  let body=source.split('<w:body>')[1].split('<w:sectPr>')[0];
  const namespaces=source.match(/<w:document ([^>]+)>/)[1];
  body='<w:sdt '+namespaces+'><w:sdtContent>'+body+'</w:sdtContent></w:sdt>';
  for(const file of files(z)){
    let xml=await file.async('string');
    if(file.name==='word/document.xml'){
      const anchor=/<w:p\b(?:(?!<\/w:p>)[\s\S])*?{{正文}}(?:(?!<\/w:p>)[\s\S])*?<\/w:p>/;
      if(anchor.test(xml)){
        const p=xml.match(anchor)[0];
        if(p.replace(/<[^>]*>/g,'').trim()!=='{{正文}}')throw new HttpError(400,'正文占位符必须单独成段。');
        xml=xml.replace(anchor,()=>body);
      }else xml=xml.replace(/(<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>\s*)?<\/w:body>$/,m=>body+m);
    }
    if(file.name==='word/document.xml'&&!xml.includes(body))throw new HttpError(400,'无法定位正文，请在模板中单独加入 {{正文}}。');
    z.file(file.name,xml.replace(token,(_,k)=>String(map[k]??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')));
  }
  const rel='word/_rels/document.xml.rels';
  let rels=await z.file(rel)?.async('string')||'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  for(const f of g.file(/^word\/media\/proof\d+.jpg$/)){
    const target=f.name.slice(5), id=target.split('/')[1].split('.')[0];
    if(z.file(f.name)||rels.includes('"'+id+'"'))throw new HttpError(400,'模板图片编号冲突，请调整模板。');
    z.file(f.name,await f.async('nodebuffer'));
    rels=rels.replace('</Relationships>','<Relationship Id="'+id+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="'+target+'"/></Relationships>');
  }
  z.file(rel,rels);
  const types=await z.file('[Content_Types].xml').async('string');
  if(!types.includes('Extension="jpg"'))z.file('[Content_Types].xml',types.replace('</Types>','<Default Extension="jpg" ContentType="image/jpeg"/></Types>'));
  return z.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
}
