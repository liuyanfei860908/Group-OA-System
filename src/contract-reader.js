import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { SaxesParser } from 'saxes';
import { HttpError } from './errors.js';

const maxFileBytes = 20 * 1024 * 1024;
const maxTextBytes = 4 * 1024 * 1024;
const wordUris = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
  'http://schemas.microsoft.com/office/word/2003/wordml'
]);
const aliases = {
  number: ['合同编号', '合同号', '协议编号', 'contractNumber', 'contractNo', 'number'],
  name: ['合同名称', '合同标题', '协议名称', 'contractName', 'contractTitle', 'name', 'title'],
  partyA: ['甲方', '甲方名称', '发包人', '发包方', 'partyA', 'partyAName'],
  partyB: ['乙方', '乙方名称', '承包人', '承包方', 'partyB', 'partyBName'],
  signedDate: ['签订日期', '签约日期', '签署日期', 'signedDate', 'signDate', 'signingDate', 'signatureDate'],
  amount: ['合同金额', '合同金额（元）', '合同总额', '合同总金额', '合同价款', '合同总价', '含税合同金额', '含税金额', '签约合同价', 'contractAmount', 'contractValue', 'totalAmount', 'amount'],
  type: ['合同类型', '合同类别', 'contractType', 'type']
};
const normalizeLabel = value => value.normalize('NFKC').toLowerCase().replace(/[\s_-]/g, '');
const fieldsByLabel = new Map(Object.entries(aliases).flatMap(([field, labels]) =>
  labels.map(label => [normalizeLabel(label), field])));
const typeValues = new Map([
  ['对上总包', 'upstream'], ['总包合同', 'upstream'], ['upstream', 'upstream'],
  ['对下供应', 'supply'], ['供应合同', 'supply'], ['采购合同', 'supply'], ['supply', 'supply'],
  ['对下分包', 'subcontract'], ['分包合同', 'subcontract'], ['subcontract', 'subcontract']
]);
const invalid = () => new HttpError(422, '文件格式不符、已加密或已损坏，请检查合同原件');
const tooLarge = () => new HttpError(422, '文档正文过大或结构过于复杂，请拆分后导入');

function normalizeValue(field, value) {
  if (value.length > (field === 'number' ? 100 : 200)) return;
  if (field === 'type') return typeValues.get(value.toLowerCase());
  if (field === 'signedDate') {
    const parts = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(value.normalize('NFKC'));
    if (!parts) return;
    const iso = parts[1] + '-' + parts[2].padStart(2, '0') + '-' + parts[3].padStart(2, '0');
    const date = new Date(iso + 'T00:00:00Z');
    if (Number.isFinite(date.getTime()) && date.toISOString().startsWith(iso + 'T')) return iso;
    return;
  }
  if (field === 'amount') {
    const match = /^(?:(?:人民币|RMB|CNY)\s*)?[¥￥]?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)\s*(?:元(?:整)?|人民币|CNY|RMB)?$/i.exec(value.normalize('NFKC'));
    if (!match) return;
    const [whole, decimal = ''] = match[1].replaceAll(',', '').split('.');
    const amount = whole.replace(/^0+(?=\d)/, '') + '.' + decimal.padEnd(2, '0');
    if (amount.split('.')[0].length <= 13 && amount !== '0.00') return amount;
    return;
  }
  return value;
}

function readLabels(text, offer) {
  let pending;
  for (const row of text.split(/[\r\n\f]+/)) {
    const line = row.trim();
    if (!line) continue;
    if (line.length > 500) { pending = undefined; continue; }
    const parts = /^([^:：\t]{1,55}?)(?:\s*[:：]\s*|\t+| {2,})(.*)$/.exec(line);
    const label = (parts?.[1] ?? line).trim();
    const field = fieldsByLabel.get(normalizeLabel(label));
    if (field) {
      const value = parts?.[2]?.trim();
      if (value) offer(field, value);
      pending = value ? undefined : field;
    } else {
      if (pending && !parts) offer(pending, line);
      pending = undefined;
    }
  }
}

export function decodeXml(buffer) {
  const prefix = buffer.subarray(0, 256);
  let encoding = 'utf-8';
  if (prefix[0] === 255 && prefix[1] === 254 || prefix[0] === 60 && prefix[1] === 0) encoding = 'utf-16le';
  else if (prefix[0] === 254 && prefix[1] === 255 || prefix[0] === 0 && prefix[1] === 60) encoding = 'utf-16be';
  else encoding = /^<\?xml\s+[^?]*?encoding\s*=\s*["']([^"']+)["']/i.exec(prefix.toString('ascii'))?.[1] || encoding;
  return new TextDecoder(encoding, { fatal: true }).decode(buffer);
}

function xmlText(buffer, requireWord, offer) {
  if (buffer.length > maxTextBytes) throw tooLarge();
  const parser = new SaxesParser({ xmlns: true });
  const stack = [];
  const chunks = [];
  let isWord = false;
  let inBody = false;
  let elements = 0;
  parser.on('doctype', () => { throw invalid(); });
  parser.on('opentag', tag => {
    if (++elements > 100000 || stack.length >= 128) throw tooLarge();
    const wordTag = wordUris.has(tag.uri);
    if (!stack.length) {
      isWord = wordTag && ['document', 'wordDocument'].includes(tag.local);
      if (requireWord && !isWord) throw invalid();
    }
    if (isWord && wordTag && tag.local === 'body') inBody = true;
    if (inBody && wordTag && ['tab', 'br', 'cr'].includes(tag.local)) chunks.push(tag.local === 'tab' ? '\t' : '\n');
    const parent = stack.at(-1);
    if (parent) parent.hasChild = true;
    stack.push({ tag, wordTag, value: '', hasChild: false });
  });
  function onText(value) {
    const node = stack.at(-1);
    if (!node) return;
    if (isWord) {
      if (inBody && node.wordTag && node.tag.local === 't') chunks.push(value);
    } else {
      node.value += value;
    }
  }
  parser.on('text', onText);
  parser.on('cdata', onText);
  parser.on('closetag', () => {
    const { tag, value, wordTag, hasChild } = stack.pop();
    if (isWord) {
      if (inBody && wordTag && tag.local === 'p') chunks.push('\n');
      if (wordTag && tag.local === 'body') inBody = false;
    } else if (!hasChild && value.trim()) {
      const label = normalizeLabel(tag.local);
      const field = fieldsByLabel.get(label);
      const contractScope = stack.length <= 1 || ['contract', '合同'].includes(normalizeLabel(stack.at(-1).tag.local));
      const generic = ['number', 'name', 'title', 'type', 'amount', 'totalamount', '含税金额'].includes(label);
      if (field && (!generic || contractScope)) {
        const compatible = Object.values(tag.attributes).every(attr =>
          !['currency', 'unit', 'currencyid', '币种', '单位'].includes(normalizeLabel(attr.local)) ||
          /^(CNY|RMB|人民币|元|人民币元|圆)$/i.test(attr.value.trim()));
        offer(field, field === 'amount' && !compatible ? '' : value.trim());
      }
      chunks.push(value.trim(), '\n');
    }
  });
  try {
    parser.write(decodeXml(buffer)).close();
  } catch (error) {
    throw error instanceof HttpError ? error : invalid();
  }
  return chunks.join('').trim();
}

async function extractFile(buffer, ext) {
  const dir = await mkdtemp(join(tmpdir(), 'moumou-contract-'));
  const file = join(dir, 'contract' + ext);
  const [command, args] = {
    '.docx': ['unzip', ['-p', file, 'word/document.xml']],
    '.doc': ['antiword', ['-w', '0', '-m', 'UTF-8.txt', file]],
    '.pdf': ['pdftotext', ['-layout', '-enc', 'UTF-8', file, '-']]
  }[ext];
  try {
    await writeFile(file, buffer, { mode: 0o600 });
    return await new Promise((resolve, reject) => {
      const child = execFile(command, args, {
        maxBuffer: maxTextBytes, timeout: 10000, killSignal: 'SIGKILL', encoding: 'buffer'
      }, (error, stdout, stderr) => {
        if (error?.code === 'ENOENT') return reject(new HttpError(503, '服务器缺少文档解析工具，请联系管理员'));
        if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || error?.killed) return reject(tooLarge());
        if (error || (ext === '.pdf' && /^Syntax Error:/m.test(stderr.toString()))) return reject(invalid());
        resolve(stdout);
      });
      child.stdin.end();
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function validateContractFile(buffer, filename) {
  const ext = extname(filename).toLowerCase();
  if (!['.doc', '.docx', '.pdf', '.xml'].includes(ext)) throw new HttpError(400, '支持 DOC、DOCX、PDF 和 XML 合同文件');
  if (buffer.length > maxFileBytes) throw new HttpError(413, '合同文件不能超过 20 MiB');
  if (!buffer.length || (ext === '.doc' && !buffer.subarray(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex'))) ||
      (ext === '.pdf' && !buffer.subarray(0, 5).equals(Buffer.from('%PDF-'))) ||
      (ext === '.docx' && !buffer.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4])))) throw invalid();
  return ext;
}

export async function readContractDocument(buffer, filename) {
  const ext = validateContractFile(buffer, filename);
  const candidates = new Map();
  function offer(field, raw) {
    const value = normalizeValue(field, raw);
    if (value === undefined && field !== 'amount') return;
    // Conflicting totals (including totals with unsupported units) require manual confirmation.
    if (candidates.has(field) && candidates.get(field) !== value) candidates.set(field, null);
    else candidates.set(field, value);
  }
  const bytes = ext === '.xml' ? buffer : await extractFile(buffer, ext);
  const text = ext === '.xml' || ext === '.docx' ? xmlText(bytes, ext === '.docx', offer) : bytes.toString('utf8').trim();
  readLabels(text, offer);
  return { fields: Object.fromEntries([...candidates].filter(([, value]) => value)), text };
}
