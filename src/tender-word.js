import {applyTemplate} from './tender-template.js';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import { HttpError } from './errors.js';

const run = promisify(execFile);
const cjkFont = process.platform === 'darwin' ? 'Hiragino Sans GB' : 'Noto Serif CJK SC';
const proofsScript = fileURLToPath(new URL('./tender-proofs.py', import.meta.url));

const main = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const relation = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageNs = 'http://schemas.openxmlformats.org/package/2006';
const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const escapeXml = value => value.toWellFormed().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
  .replace(/[&<>]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[char]);

function paragraph(value, style = '') {
  const runs = value.split(/(\*\*[^*]+\*\*)/g).map(part => {
    const bold = part.startsWith('**') && part.endsWith('**');
    return '<w:r>' + (bold ? '<w:rPr><w:b/></w:rPr>' : '') + '<w:t xml:space="preserve">' +
      escapeXml(bold ? part.slice(2, -2) : part) + '</w:t></w:r>';
  }).join('');
  return '<w:p>' + (style ? '<w:pPr><w:pStyle w:val="' + style + '"/></w:pPr>' : '') + runs + '</w:p>';
}

const borders = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map(side =>
  '<w:' + side + ' w:val="single" w:sz="4" w:color="A9B8CB"/>').join('');
function table(rows, widths) {
  const cells = rows[0].map((_, index) => widths?.[index] ?? Math.floor(9000 / rows[0].length));
  return '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>' + borders +
    '</w:tblBorders></w:tblPr><w:tblGrid>' + cells.map(w => '<w:gridCol w:w="' + w + '"/>').join('') +
    '</w:tblGrid>' + rows.map((row, i) => '<w:tr>' + (!i ? '<w:trPr><w:tblHeader/></w:trPr>' : '') +
      row.map((cell, j) => '<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="' + cells[j] + '"/>' +
        (!i ? '<w:shd w:fill="E7EDF3"/>' : '') + '</w:tcPr>' + cell.split('\n').map(line => paragraph(line)).join('') +
        '</w:tc>').join('') + '</w:tr>').join('') + '</w:tbl>';
}

function formatBody(content, headingParagraph = paragraph) {
  const rows = content.split(/\r?\n/);
  const cells = line => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
  const tableRow = line => /^\s*\|.+\|\s*$/.test(line ?? '');
  const body = [];
  for (let index = 0; index < rows.length; index++) {
    const line = rows[index];
    if (tableRow(line) && tableRow(rows[index + 1]) && cells(rows[index + 1]).every(cell => /^:?-{2,}:?$/.test(cell))) {
      const header = cells(line);
      const values = [header];
      index++;
      while (tableRow(rows[index + 1]) && cells(rows[index + 1]).length === header.length) values.push(cells(rows[++index]));
      body.push(table(values));
    } else {
      const heading = /^(#{1,3})[ \t]+(.+)/.exec(line);
      body.push(heading ? headingParagraph(heading[2], 'Heading' + heading[1].length)
        : paragraph(line.replace(/^\s*[-*] /, '• ')));
    }
  }
  return body.join('');
}

function onNewPage(block) {
  return block.startsWith('<w:p><w:pPr>') ? block.replace('</w:pPr>', '<w:pageBreakBefore/></w:pPr>')
    : block.replace('<w:p>', '<w:p><w:pPr><w:pageBreakBefore/></w:pPr>');
}
function proofImage(page, number, label) {
  const captionLines = Math.ceil([...label].length / 26);
  const height = Math.max(4800000, 7300000 - (captionLines - 1) * 300000);
  const scale = Math.min(5588000 / page.width, height / page.height);
  const size = 'cx="' + Math.round(page.width * scale) + '" cy="' + Math.round(page.height * scale) + '"';
  return '<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:drawing><wp:inline>' +
    '<wp:extent ' + size + '/><wp:docPr id="' + number + '" name="Proof ' + number + '"/><a:graphic>' +
    '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr>' +
    '<pic:cNvPr id="' + number + '" name="Proof ' + number + '"/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="proof' + number + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ' + size + '/></a:xfrm><a:prstGeom prst="rect">' +
    '<a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
}

function editionBody(title, content, edition) {
  const sections = [];
  function heading(value, style = 'Heading1') {
    const number = sections.length + 1;
    const target = 'section' + number;
    sections.push({ value, target, style });
    return paragraph(value, style).replace('</w:pPr>', '</w:pPr><w:bookmarkStart w:id="' + number +
      '" w:name="' + target + '"/>').replace('</w:p>', '<w:bookmarkEnd w:id="' + number + '"/></w:p>');
  }
  let body = heading('投标正文') + formatBody(content, heading);
  let number = 0;
  for (const proof of edition.proofs) {
    proof.pages.forEach((page, index) => {
      body += onNewPage(index ? paragraph(proof.label) : heading(proof.label, 'Heading2')) +
        paragraph('证明材料第 ' + (index + 1) + ' / ' + proof.pages.length + ' 页') + proofImage(page, ++number, proof.label);
    });
  }
  if(edition.custom)return body;
  const cover = paragraph(title, 'Title') + [edition.lot.projectName, edition.lot.tenderNumber && '招标编号　' + edition.lot.tenderNumber,
    [edition.lot.number, edition.lot.name].filter(Boolean).join('　'), edition.lot.tenderer && '招标人　' + edition.lot.tenderer,
    edition.lot.branchName && '投标人　' + edition.lot.branchName]
    .filter(Boolean).map(line => paragraph(line, 'Subtitle')).join('');
  const toc = sections.filter(entry => entry.style !== 'Heading3').map(({ value, target }) =>
    '<w:p><w:hyperlink w:anchor="' + target + '"><w:r><w:t>' + escapeXml(value) + '</w:t></w:r></w:hyperlink>' +
    '<w:r><w:t xml:space="preserve">    </w:t></w:r><w:fldSimple w:instr=" PAGEREF ' + target + ' "><w:r><w:t> </w:t></w:r></w:fldSimple></w:p>').join('');
  return cover + onNewPage(paragraph('目录', 'Heading1')) + toc + onNewPage(body);
}

export function tenderWord(title, content, edition = null) {
  const zip = new JSZip();
  const pictures = edition?.proofs.flatMap(proof => proof.pages) ?? [];
  pictures.forEach((page, i) => zip.file('word/media/proof' + (i + 1) + '.jpg', page.data));
  zip.file('[Content_Types].xml', xml + '<Types xmlns="' + packageNs + '/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="jpg" ContentType="image/jpeg"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/footer.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>');
  zip.file('_rels/.rels', xml + '<Relationships xmlns="' + packageNs + '/relationships">' +
    '<Relationship Id="rId1" Type="' + relation + '/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/_rels/document.xml.rels', xml + '<Relationships xmlns="' + packageNs + '/relationships">' +
    '<Relationship Id="rId1" Type="' + relation + '/styles" Target="styles.xml"/>' +
    '<Relationship Id="footer" Type="' + relation + '/footer" Target="footer.xml"/>' +
    pictures.map((_, i) => '<Relationship Id="proof' + (i + 1) + '" Type="' + relation +
      '/image" Target="media/proof' + (i + 1) + '.jpg"/>').join('') + '</Relationships>');
  zip.file('word/footer.xml', xml + '<w:ftr xmlns:w="' + main + '"><w:p><w:pPr><w:jc w:val="center"/></w:pPr>' +
    '<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>');
  const headings = [32, 28, 24].map((size, index) => '<w:style w:type="paragraph" w:styleId="Heading' + (index + 1) + '">' +
    '<w:name w:val="heading ' + (index + 1) + '"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:outlineLvl w:val="' + index +
    '"/></w:pPr><w:rPr><w:b/><w:sz w:val="' + size + '"/></w:rPr></w:style>').join('');
  zip.file('word/styles.xml', xml + '<w:styles xmlns:w="' + main + '"><w:style w:type="paragraph" w:default="1" w:styleId="Normal">' +
    '<w:name w:val="Normal"/><w:pPr><w:spacing w:after="120" w:line="360" w:lineRule="auto"/></w:pPr>' +
    '<w:rPr><w:rFonts w:ascii="' + cjkFont + '" w:hAnsi="' + cjkFont + '" w:eastAsia="' + cjkFont + '"/><w:sz w:val="22"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/>' +
    '<w:pPr><w:keepNext/><w:spacing w:before="2800" w:after="440"/><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/>' +
    '<w:pPr><w:jc w:val="center"/></w:pPr></w:style>' + headings + '</w:styles>');
  zip.file('word/document.xml', xml + '<w:document xmlns:w="' + main + '" xmlns:r="' + relation +
    '" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
    'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>' +
    (edition ? editionBody(title, content, edition) : paragraph(title, 'Title') + formatBody(content)) +
    '<w:sectPr><w:footerReference w:type="default" r:id="footer"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" ' +
    'w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>');
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export async function renderTenderEdition(draft, lot, matrix, warnings, files) {
  const directory = await mkdtemp(join(tmpdir(), 'tender-edition-'));
  const env = { ...process.env, LC_ALL: 'C', TMPDIR: directory, XDG_CACHE_HOME: directory };
  const options = { env, timeout: 120000, maxBuffer: 1024 * 1024, killSignal: 'SIGKILL' };
  try {
    if (process.platform === 'darwin' && !env.FONTCONFIG_FILE) {
      env.FONTCONFIG_FILE = join(directory, 'fonts.conf');
      await writeFile(env.FONTCONFIG_FILE, '<fontconfig><dir>/System/Library/Fonts</dir><dir>/Library/Fonts</dir>' +
        '<cachedir prefix="xdg">fontconfig</cachedir></fontconfig>');
    }
    const proofs = [];
    let totalPages = 0;
    let imageBytes = 0;
    for (const file of files) {
      const folder = join(directory, 'proof-' + proofs.length);
      await mkdir(folder);
      const input = join(folder, file.mime_type === 'application/pdf' ? 'source.pdf' : 'source.img');
      await writeFile(input, file.document);
      let result;
      try {
        result = await run('python3', [proofsScript, input, String(500 - totalPages), String(200 * 1024 * 1024 - imageBytes)], options);
      } catch (error) {
        if (error.code === 3) throw new HttpError(413, '单份标书的证明材料最多 500 页。');
        if (error.code === 4) throw new HttpError(413, '证明图片像素过大，请缩小后重新上传。');
        if (error.code === 5) throw new HttpError(413, '排版后的证明材料超过 200 MB，请压缩原件后重试。');
        if (typeof error.code !== 'number' || error.stderr?.includes('ModuleNotFoundError')) throw error;
        throw new HttpError(422, '无法排版证明文件「' + file.name + '」，请检查文件是否损坏或加密。');
      }
      const pages = [];
      for (const page of JSON.parse(result.stdout)) {
        const data = await readFile(join(folder, page.name));
        imageBytes += data.length;
        if (imageBytes > 200 * 1024 * 1024) throw new HttpError(413, '排版后的证明材料超过 200 MB，请压缩原件后重试。');
        pages.push({ data, width: page.width, height: page.height });
      }
      totalPages += pages.length;
      proofs.push({ label: file.label, pages });
      await rm(folder, { recursive: true, force: true });
    }
    const draftPath = join(directory, 'edition.docx');
    const standard=await tenderWord(draft.title,draft.content,{lot,proofs:proofs.filter((p,i)=>!files[i].digest||files.findIndex(f=>f.digest===files[i].digest)===i),custom:!!draft.layout});
    await writeFile(draftPath,draft.layout?await applyTemplate(draft.layout.bytes,draft.layout.map,standard):standard);
    const finalDirectory = join(directory, 'final');
    await mkdir(finalDirectory);
    const convert = (format, input) => run('soffice', ['-env:UserInstallation=' + pathToFileURL(join(directory, 'profile')).href,
      '--headless', '--convert-to', format, '--outdir', finalDirectory, input], options);
    // Writer populates the cached page references in the editable Word file before PDF export.
    await convert('docx:Office Open XML Text', draftPath);
    const finalWord = join(finalDirectory, 'edition.docx');
    await convert('pdf:writer_pdf_Export', finalWord);
    const document = await readFile(finalWord);
    const pdf = await readFile(join(finalDirectory, 'edition.pdf'));
    if (!pdf.subarray(0, 5).equals(Buffer.from('%PDF-'))) throw new Error('Invalid rendered PDF');
    return { document, pdf };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
