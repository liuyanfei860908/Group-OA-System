import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { promisify } from 'node:util';
import { SaxesParser } from 'saxes';
import { decodeXml } from './contract-reader.js';
import { HttpError } from './errors.js';

const run = promisify(execFile);
const maxTextBytes = 4 * 1024 * 1024;
const fileHeaders = new Map([
  ['.pdf', Buffer.from('%PDF-')], ['.jpg', Buffer.from('ffd8ff', 'hex')],
  ['.jpeg', Buffer.from('ffd8ff', 'hex')], ['.png', Buffer.from('89504e470d0a1a0a', 'hex')], ['.xml', null],
]);
const xmlLabels = new Map([
  ...['invoicenumber', 'invoiceno', 'eiid', '发票号码', '发票号', '发票票号'].map(label => [label, 'number']),
  ...['issuetime', 'issuedate', 'invoicedate', 'invoiceissuedate', 'dateofissue', '开票日期', '开具日期'].map(label => [label, 'date']),
  ...['totaltaxincludedamount', 'taxinclusivetotalamount', 'totalamountwithtax', 'totalamtwithtax', '价税合计', '价税合计小写', '含税总金额']
    .map(label => [label, 'amount']),
]);
const invalid = () => new HttpError(422, '发票附件无法读取，请检查文件是否完整或已加密');
const emptyCandidates = () => ({ number: new Set(), date: new Set(), amount: new Set() });

export function validateInvoiceFile(buffer, filename) {
  const ext = extname(filename).toLowerCase();
  if (!fileHeaders.has(ext)) throw new HttpError(400, '发票附件支持 PDF、JPG、PNG 和 XML');
  const header = fileHeaders.get(ext);
  if (!buffer.length || (header && !buffer.subarray(0, header.length).equals(header))) throw invalid();
  return ext;
}

function addCandidate(candidates, field, raw) {
  const value = raw.normalize('NFKC').trim();
  if (field === 'number') {
    const number = value.replace(/[ \t]+/g, '');
    if (/^(?:\d{8}|\d{20})$/.test(number)) candidates.number.add(number);
    return;
  }
  if (field === 'date') {
    const match = /^(\d{4})[ \t]*(?:年|[-/.–—])[ \t]*(\d{1,2})[ \t]*(?:月|[-/.–—])[ \t]*(\d{1,2})(?:[ \t]*日)?(?=$|[Tt \t])/u.exec(value) ??
      /^(\d{4})(\d{2})(\d{2})(?=$|[Tt \t])/.exec(value);
    if (!match || match[1] === '0000') return;
    const date = [match[1], match[2].padStart(2, '0'), match[3].padStart(2, '0')].join('-');
    const instant = new Date(date + 'T00:00:00Z');
    if (!Number.isNaN(instant.getTime()) && instant.toISOString().slice(0, 10) === date) candidates.date.add(date);
    return;
  }
  const amount = /^(?:(?:CNY|RMB)\s*)?¥?\s*([+-]?)((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)$/i.exec(value);
  if (!amount) return;
  const [whole, fraction = ''] = amount[2].replaceAll(',', '').split('.');
  const normalized = whole.replace(/^0+(?=\d)/, '') + '.' + fraction.padEnd(2, '0');
  if (whole.length <= 13 && normalized !== '0.00') candidates.amount.add((amount[1] === '-' ? '-' : '') + normalized);
}

function readText(text, candidates) {
  const normalized = text.normalize('NFKC').replace(/[〈《【]/g, '(').replace(/[〉》】]/g, ')')
    .replace(/(?<=\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu, '');
  const numberPattern = /(?:发票(?:票号|号码?)|票号码?|invoice\s*(?:number|no\.?))\s*[:#]?\s*((?:\d[ \t]*){20}|(?:\d[ \t]*){8})(?![ \t]*\d)/gi;
  const datePattern = /(?:开票日期|开具日期|invoice\s*date|issue\s*date|date\s*of\s*issue)\s*:?\s*(\d{4}(?:[ \t]*(?:年|[-/.–—])[ \t]*\d{1,2}[ \t]*(?:月|[-/.–—])[ \t]*\d{1,2}(?:[ \t]*日)?|\d{4}))(?!\d)/gi;
  const amountPattern = /(?:价税合计(?:金额)?|(?<!不)含税(?:总)?金额|tax\s*inclusive\s*total|\(\s*小写\s*\)|小写\s*:)\s*(?:\(\s*小写\s*\))?\s*:?\s*((?:(?:CNY|RMB)\s*)?¥?\s*[-+]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)(?![\d.,])/gi;
  for (const match of normalized.matchAll(numberPattern)) addCandidate(candidates, 'number', match[1]);
  for (const match of normalized.matchAll(datePattern)) addCandidate(candidates, 'date', match[1]);
  for (const match of normalized.matchAll(amountPattern)) addCandidate(candidates, 'amount', match[1]);
}

function readXml(buffer, candidates) {
  if (buffer.length > maxTextBytes) throw new HttpError(422, '发票 XML 内容过大');
  const parser = new SaxesParser({ xmlns: true });
  const stack = [];
  parser.on('doctype', () => { throw invalid(); });
  parser.on('opentag', tag => {
    if (stack.length >= 128) throw invalid();
    const parent = stack.at(-1);
    if (parent) parent.field = undefined;
    let field = xmlLabels.get(tag.local.normalize('NFKC').toLowerCase().replace(/[\s_()\-]/g, ''));
    if (field === 'amount' && Object.values(tag.attributes).some(attr =>
      /^(?:currency|currencyid|币种)$/i.test(attr.local) && !/^(?:CNY|RMB|人民币|元)$/i.test(attr.value.trim()))) field = undefined;
    stack.push({ field, text: '' });
  });
  const append = text => {
    const node = stack.at(-1);
    if (node?.field) node.text += text;
  };
  parser.on('text', append);
  parser.on('cdata', append);
  parser.on('closetag', () => {
    const { field, text } = stack.pop();
    if (field) addCandidate(candidates, field, text);
  });
  try { parser.write(decodeXml(buffer)).close(); } catch { throw invalid(); }
}

async function extract(command, args) {
  try {
    const { stdout } = await run(command, args, {
      maxBuffer: maxTextBytes, timeout: 12000, killSignal: 'SIGKILL', env: { ...process.env, OMP_THREAD_LIMIT: '1' },
    });
    return stdout;
  } catch (error) {
    if (error.code === 'ENOENT') throw new HttpError(503, '发票识别工具暂不可用，请手动填写');
    if (error.killed) throw new HttpError(422, '发票识别超时，请手动填写');
    throw invalid();
  }
}

async function readVisual(buffer, ext, candidates) {
  const dir = await mkdtemp(join(tmpdir(), 'moumou-invoice-'));
  const file = join(dir, 'invoice' + ext);
  const ocr = image => extract('tesseract', [image, 'stdout', '-l', 'chi_sim+eng', '--psm', '6']);
  try {
    await writeFile(file, buffer, { mode: 0o600 });
    if (ext !== '.pdf') {
      readText(await ocr(file), candidates);
      return;
    }
    readText(await extract('pdftotext', ['-layout', '-enc', 'UTF-8', file, '-']), candidates);
    const missing = Object.keys(candidates).filter(field => candidates[field].size === 0);
    if (!missing.length) return;
    await extract('pdftoppm', ['-f', '1', '-l', '3', '-scale-to', '2200', '-png', file, join(dir, 'page')]);
    const scanned = emptyCandidates();
    for (const image of (await readdir(dir)).filter(name => /^page-\d+\.png$/.test(name)).sort()) {
      readText(await ocr(join(dir, image)), scanned);
    }
    for (const field of missing) candidates[field] = scanned[field];
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function readInvoiceDocument(buffer, filename) {
  const ext = validateInvoiceFile(buffer, filename);
  const candidates = emptyCandidates();
  if (ext === '.xml') readXml(buffer, candidates);
  else await readVisual(buffer, ext, candidates);
  return Object.fromEntries(Object.entries(candidates).filter(([, values]) => values.size === 1)
    .map(([field, values]) => [field, [...values][0]]));
}
