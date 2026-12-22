import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { HttpError } from './errors.js';
import { validateFormat } from '../public/bid-format.js';
import { tenderWord } from './tender-word.js';

const run = promisify(execFile);
const python = process.env.BID_DOCUMENT_PYTHON || 'python3';
const script = name => fileURLToPath(new URL('./bid-document-' + name + '.py', import.meta.url));

async function workspace(action) {
  const dir = await mkdtemp(join(process.env.BID_DOCUMENT_TMPDIR || tmpdir(), 'bid-'));
  try {
    const env = { ...process.env, TMPDIR: dir, XDG_CACHE_HOME: dir, LC_ALL: 'C', PYTHONUTF8: '1' };
    if (process.platform === 'darwin' && !env.FONTCONFIG_FILE) {
      env.FONTCONFIG_FILE = join(dir, 'fonts.conf');
      await writeFile(env.FONTCONFIG_FILE, '<fontconfig><dir>/System/Library/Fonts</dir><dir>/Library/Fonts</dir>' +
        '<cachedir prefix="xdg">fontconfig</cachedir></fontconfig>');
    }
    const execute = (command, args, timeout = 120000) =>
      run(command, args, { cwd: dir, env, timeout, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
    async function convert(input, format) {
      const profile = join(dir, 'profile');
      await mkdir(join(profile, 'user'), { recursive: true });
      await mkdir(join(dir, 'out'), { recursive: true });
      await writeFile(join(profile, 'user', 'registrymodifications.xcu'),
        '<oor:items xmlns:oor="http://openoffice.org/2001/registry">' +
        '<item oor:path="/org.openoffice.Office.Common/Security/Scripting">' +
        '<prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>' +
        '<item oor:path="/org.openoffice.Office.Writer/Content/Update">' +
        '<prop oor:name="Link" oor:op="fuse"><value>2</value></prop></item></oor:items>');
      await execute('soffice', ['-env:UserInstallation=' + pathToFileURL(profile).href,
        '--headless', '--norestore', '--convert-to', format, '--outdir', 'out', input], 900000);
    }
    return await action({ dir, execute, convert });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error.code === 'ENOSPC') throw new HttpError(507, '排版临时磁盘空间不足，请清理存储或分册生成。');
    if (error.killed) throw new HttpError(504, '文档转换超时，请分册或压缩材料后重试。');
    if ((error.code === 'ENOENT' && error.syscall?.startsWith('spawn')) || error.stderr?.includes('ModuleNotFoundError'))
      throw new HttpError(503, '文档服务缺少转换程序，请联系管理员。');
    throw new HttpError(422, '文档处理失败，请检查格式、文件完整性和加密状态。');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// formXml is an opaque, server-side JSON description. Source XML is never spliced into the output.
export async function extractBidForms(buffer, ext) {
  return (await extractBidStructure(buffer, ext)).forms;
}

export async function extractBidStructure(buffer, ext) {
  const type = String(ext).toLowerCase().replace(/^\./, '');
  if (!['doc', 'docx'].includes(type)) throw new HttpError(400, '仅支持 Word 招标文件。');
  if (type === 'doc' && !buffer.subarray(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex')))
    throw new HttpError(422, '请提供有效的 Word DOC 文件。');
  return workspace(async ({ dir, execute, convert }) => {
    await writeFile(join(dir, 'source.' + type), buffer);
    if (type === 'doc') await convert('source.doc', 'docx:Office Open XML Text');
    await execute(python, [script('forms'), type === 'doc' ? 'out/source.docx' : 'source.docx']);
    return JSON.parse(await readFile(join(dir, 'forms.json'), 'utf8'));
  });
}


// Only original table cells can be edited. Row shape and merge metadata remain server-owned.
export function bidFormTables(formXml) {
  const { blocks } = JSON.parse(formXml);
  return blocks.flatMap((block, index) => block.rows ? [{
    index, headers: block.headers,
    rows: block.rows.map(row => row.map(cell => cell[0])),
    locked: block.rows.map(row => row.map(cell => cell[2] === 'continue')),
  }] : []);
}

export function fillBidFormTables(formXml, edits, texts = []) {
  const data = JSON.parse(formXml);
  const seen = new Set();
  const check = ok => {
    if (!ok) throw new HttpError(400, '表格结构与招标原表不一致，或单元格内容超过 5000 字。');
  };
  if (!Array.isArray(texts)) throw new HttpError(400, '原表段落格式错误。');
  const fields = s => (s.match(/\{\{[^{}]+\}\}/g) || []).join('|');
  for (const entry of texts) {
    const block = data.blocks[entry?.index];
    if (!Number.isInteger(entry?.index) || typeof block?.text !== 'string' || typeof entry.text !== 'string' ||
        !entry.text.trim() || entry.text.includes('\0') || entry.text.length > 12000 || fields(block.text) !== fields(entry.text)) {
      throw new HttpError(400, '请保留原表段落及双花括号内的关联字段。');
    }
    block.text = entry.text.toWellFormed();
  }
  check(Array.isArray(edits));
  for (const edit of edits) {
    check(Number.isInteger(edit?.index) && !seen.has(edit.index));
    seen.add(edit.index);
    const table = data.blocks[edit.index];
    check(table?.rows && Array.isArray(edit.rows) && table.rows.length === edit.rows.length);
    table.rows.forEach((row, i) => {
      const values = edit.rows[i];
      check(Array.isArray(values) && row.length === values.length);
      row.forEach((cell, j) => {
        const value = values[j];
        if (value === cell[0]) return;
        check(cell[2] !== 'continue' && typeof value === 'string' && value.length <= 5000 && !value.includes('\0'));
        cell[0] = value.toWellFormed();
      });
    });
  }
  return JSON.stringify(data);
}

async function render({ title, directoryTitle, lot = {}, chapters = [], files = [], fields = {}, editor = false, cover, edited, format }, report = false) {
  return workspace(async ({ dir, execute, convert }) => {
    const sources = new Map();
    const evidence = [];
    for (const file of files) {
      if (!chapters.some(chapter => String(chapter.id) === String(file.chapterId)))
        throw new HttpError(400, '证明材料缺少对应章节。');
      const key = createHash('sha256').update(file.document).digest('hex');
      if (!sources.has(key)) {
        const name = 'input' + sources.size + (file.mime_type === 'application/pdf' ? '.pdf' : '.img');
        await writeFile(join(dir, name), file.document);
        sources.set(key, name);
      }
      evidence.push({ chapterId: String(file.chapterId), name: file.name, source: sources.get(key) });
    }
    await writeFile(join(dir, 'base.docx'), await tenderWord('', ''));
    await writeFile(join(dir, 'input.json'), JSON.stringify({ title, directoryTitle, lot, chapters, evidence, fields, report, editor, cover, format:format&&validateFormat(format) }));
    try {
      if (edited) {
        await writeFile(join(dir, 'edited.docx'), edited);
        await execute(python, [script('render'), '--read']);
        return JSON.parse(await readFile(join(dir, 'changes.json'), 'utf8'));
      }
      await execute(python, [script('render')], 1800000);
    } catch (error) {
      if (error.code === 5) throw new HttpError(422, await readFile(join(dir, 'problem.txt'), 'utf8'));
      if (error.code === 3) throw new HttpError(413, '单册证明材料超过 3000 页或压缩后图片超过 600 MiB，请分册。');
      if (error.code === 4) throw new HttpError(422, '无法读取证明材料，请检查文件是否加密、损坏或图片像素过大。');
      throw error;
    }
    if (editor) return readFile(join(dir, 'edition.docx'));
    return finishEdition({ dir, execute, convert }, report);
  });
}

// Render only trusted, OA-assembled packages. External DOCX imports need separate validation.
async function finishEdition({ dir, execute, convert }, report) {
  if (!report) {
    await convert('edition.docx', 'docx:Office Open XML Text');
    try {
      await execute(python, [script('render'), '--cache-pages'], 300000);
    } catch (error) {
      if (error.code === 5) throw new HttpError(422, await readFile(join(dir, 'problem.txt'), 'utf8'));
      throw error;
    }
    await rm(join(dir, 'out', 'edition.docx'));
    await rm(join(dir, 'edition.docx'));
  }
  const name = report ? 'edition' : 'final';
  await convert(name + '.docx', 'pdf:writer_pdf_Export');
  const pdf = await readFile(join(dir, 'out', name + '.pdf'));
  if (pdf.subarray(0, 5).toString() !== '%PDF-') throw new HttpError(422, 'PDF 排版失败。');
  if (report) return pdf;
  await execute(python, [script('render'), '--text']);
  return { document: await readFile(join(dir, 'final.docx')), pdf, text: await readFile(join(dir, 'text.txt'), 'utf8') };
}

export const renderBidDocument = options => render(options);
export const renderBidReport = ({ title, body }) => render({ title, chapters: [{ body }] }, true);
