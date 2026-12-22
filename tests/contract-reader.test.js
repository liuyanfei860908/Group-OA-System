import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { readContractDocument } from '../src/contract-reader.js';
import { readInvoiceDocument } from '../src/invoice-reader.js';

const readXml = text => readContractDocument(Buffer.from(text), '合同.XML');
const wordBody = '<w:body><w:p><w:r><w:t>合同编</w:t></w:r><w:r><w:t>号：OA-01</w:t></w:r></w:p>' +
  '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>合同金额（元）</w:t></w:r></w:p></w:tc>' +
  '<w:tc><w:p><w:r><w:t>￥1,234.56</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>';

test('中英文 XML 标签支持命名空间、实体、CDATA 及标准日期金额', async () => {
  const { fields } = await readXml('<合同 xmlns:c="urn:contract"><合同编号>OA-01</合同编号>' +
    '<c:contract_name>采购 &amp; 施工合同</c:contract_name><party_a><![CDATA[甲有限公司]]></party_a>' +
    '<乙方>乙有限公司</乙方><签约日期>2024年2月29日</签约日期><amount currency="CNY">人民币 1,234.56 元</amount>' +
    '<type>对下供应</type></合同>');
  assert.deepEqual(fields, { number: 'OA-01', name: '采购 & 施工合同', partyA: '甲有限公司', partyB: '乙有限公司',
    signedDate: '2024-02-29', amount: '1234.56', type: 'supply' });
});

test('金额仅采用明确的合同金额，遇到歧义、其他币种或无效日期时留空', async () => {
  for (const body of [
    '<lineItem><name>钢材</name><amount>200</amount></lineItem><payment>200</payment>',
    '<合同金额>1200</合同金额><合同总额>1500</合同总额>',
    '<合同金额>20万元</合同金额>', '<amount unit="万元">20</amount>',
    '<amount currencyID="USD">300</amount>', '<合同金额>1,2,3</合同金额>',
    '<signedDate>2025-02-29</signedDate>'
  ]) {
    assert.deepEqual((await readXml('<contract>' + body + '</contract>')).fields, {}, body);
  }
});

test('XML 拒绝 DTD、未定义实体、损坏的结构及非法编码', async () => {
  for (const xml of ['<!DOCTYPE contract><contract/>', '<contract>&missing;</contract>', '<contract><name></contract>']) {
    await assert.rejects(readXml(xml), { status: 422 });
  }
  await assert.rejects(readContractDocument(Buffer.from([60, 97, 62, 255, 60, 47, 97, 62]), 'bad.xml'), { status: 422 });
});

test('WordML 连接拆开的正文，保留段落与表格的字段关系', async () => {
  const source = '<w:wordDocument xmlns:w="http://schemas.microsoft.com/office/word/2003/wordml">' + wordBody + '</w:wordDocument>';
  const { fields, text } = await readContractDocument(Buffer.from('\uFEFF' + source, 'utf16le'), '合同.xml');
  assert.deepEqual(fields, { number: 'OA-01', amount: '1234.56' });
  assert.match(text, /合同编号：OA-01/);
});

test('DOCX 从压缩包中的 Word 正文读取，拒绝格式错配', async () => {
  const bytes = Buffer.from('UEsDBBQAAAAIADaQll10JJxTuwAAAD4BAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbJWQuQ7CMAyGX6XKiqgRAwNquwArMPACVuq2EbkUuxxvT8o1sDHa//FZrk73SFzcnPVcq0EkrgFYD+SQyxDJZ6ULyaHkMfUQUZ+xJ1guFivQwQt5mcvUoZpqSx2OVordLa/ZBF+rRJZVsXkZJ1atMEZrNErW4eLbH8r8TShz8unhwUSeZYOCpjpcKCXTUnHEJHt0uQ6uIbXQBj26jCgn41+80HVG0zc/tcUUNDEb3ztbfhWHxn/ugOfbmgdQSwMEFAAAAAgANpCWXWF7L0OJAAAA8gAAAAsAAABfcmVscy8ucmVsc43POw4CIRAG4KsQDrCzWlgYoLLZ1ngBAsMjLo8MGPX2UlisxsJy5p98f0accdU9ltxCrI090pqb5KH3egRoJmDSbSoV80hcoaT7GMlD1eaqPcJ+ng9AW4MrsTXZYiWnxe44uzwr/mMX56LBUzG3hLn/qPi6GLImj13yeyEL9r2eBstBCfh4Ub0AUEsDBBQAAAAIADaQll2hR8fjoQAAAOEAAAARAAAAd29yZC9kb2N1bWVudC54bWyzKbdKyU8uzU3NK1GoyM3JK7Yqt1XKKCkpsNLXL07OSM1NLNbLL0jNA8ql5RflJpYAuUXp+uX5RSkFRfnJqcXFmXnpuTn6RgYGZvq5iZl5SnY25VZJ+SmVILoARBSBiBK7pxM6nk7oeb5n2tP+7e/3zPJ31DUwtNEHyYDIIjBZgF3Ty/aJLxfNBWp6v3+poY6RsYmeqRkWrfowi/URnrIDAFBLAQIUAxQAAAAIADaQll10JJxTuwAAAD4BAAATAAAAAAAAAAAAAACAAQAAAABbQ29udGVudF9UeXBlc10ueG1sUEsBAhQDFAAAAAgANpCWXWF7L0OJAAAA8gAAAAsAAAAAAAAAAAAAAIAB7AAAAF9yZWxzLy5yZWxzUEsBAhQDFAAAAAgANpCWXaFHx+OhAAAA4QAAABEAAAAAAAAAAAAAAIABngEAAHdvcmQvZG9jdW1lbnQueG1sUEsFBgAAAAADAAMAuQAAAG4CAAAAAA==', 'base64');
  assert.deepEqual((await readContractDocument(bytes, '合同.docx')).fields, { number: 'OA-01', amount: '1234.56' });
  for (const name of ['合同.pdf', '合同.doc', '合同.docx']) {
    await assert.rejects(readContractDocument(Buffer.from('<contract/>'), name), { status: 422 });
  }
  await assert.rejects(readContractDocument(bytes.subarray(0, 12), '损坏.docx'), { status: 422 });
});

const hasCommand = name => spawnSync(name, ['-h']).error?.code !== 'ENOENT';
test('Word 97 二进制 DOC 保留中文字段', { skip: !hasCommand('antiword') }, async () => {
  // A Word 97 document saved by macOS textutil, compressed for this fixture.
  const bytes = gunzipSync(Buffer.from('H4sIAAAAAAAC/+2cTUwTQRTH/92WUrCFLQjW4kcFgyYKgShRE2MgICoaQGniVb4hKWAQ1J7kYuLFBOJBDxoDCScTo5F4FT3oScUDBznhkURj5WI4yPpmdgqlBWmJEWrfb/N2Zmd25k3fzOzubPZ16qN7dvS59wuiOAUrFo0M2CPSLCT7wgc6UKTSFg3DEEk+EoNJKr6Ov1YdGsp5ZfaymzrVIjq+liQLbQTWIF+cgKabphThzxhG9rrxMAG5H1NHY1gfcc52xM9LEifJGxWG+S5GNDaPbzSlfNry8QxJHpitzoeoccQwWx+H3+nPv/WzyWvUoAHVKMEJHINLprv8oaDXeDdSclceybRPI48eeI1ylMmtFBW0udiMyYu6zy+wJVIEZ0OdFRdJqus8y895c2yY/wR6Jne9LYazTLtiG7ZPOkKZPldj9pD7We5snu6p9K44ean/mZTEwiZIbXKQjUwaBt0UarDK7ShQ+cPQREiXh3r0oR89aJZrck2ussWtQ9xGGtWtpOdshi227pOoqpw3RikUV6UatKODahmkegbgQyPF+0k65f4quiitlnT1Um40Reo9gXjPJPfqqmWLeIJJi4iLC5qmryhsvskSBc7Yh+Ma9n4ySg81+ho1rJ7CGxReogYKU/RSfgXVo8VRTxOCVKaFSgoDHolTexWZpVsZPd4Wn6VWBnCd9gNUtpVK+3CBYp1k3AH5gs6GMscdD0JT1PAuWefM+UCxkNirgUUe22DVLTGp4RSfFSGdZ9EGGbdPpk9gAkPIKfv7tYuxWbg8LamfHGxyhmEYhmEYhkllFmlFbcuMXV2KlNnbj+cXGrr0JyMOHDrw4rNYo3hUnhBdLTLmfrEdGYZhGIZhGIZhGCZZ1//a9Pvph6UF+r37tP4/vPCU1/8MwzAMwzAMwzAMk5xY1BreCvPjePEVvfhSPh3m/zpkUJhJsg2md7Pw9cwiyVb5bggfAiAXpve98FTPJ9mh8ndSKFyOCkh2kewm2UOyV+ULKYyIL/JfMvxThENDn/THOC09L/oRTGj85CPNEq5LjCF7hukSMWlm165WZj/JkIqXw49mtCCA9g2N3ywavZG/J54y8jN45bVwWXq3tKGGwlYMSoeP1TxQ1sILzSLmUCL6EaE/DU1Sa4/0hgniHGnvWPK4EW4cfdLZZC0Okn5Nzd149esr9Ef/8sTac5z0J2p/T4R+hmEYZnP4DZ4GADwATAAA', 'base64'));
  assert.deepEqual((await readContractDocument(bytes, '合同.doc')).fields, {
    number: 'DOC-97', name: '采购合同', amount: '1000.55'
  });
});

function makePdf(content) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 500] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += (index + 1) + ' 0 obj\n' + object + '\nendobj\n';
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  return Buffer.from(pdf + 'xref\n0 6\n0000000000 65535 f \n' + offsets.join('') +
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF\n');
}

test('PDF 提取文字，无文字页面留空，损坏的 PDF 报错', { skip: !hasCommand('pdftotext') }, async () => {
  const text = makePdf('BT /F1 12 Tf 20 400 Td (Contract Number: PDF-23) Tj ET');
  assert.deepEqual((await readContractDocument(text, 'test.pdf')).fields, { number: 'PDF-23' });
  const blank = makePdf('20 20 100 100 re f');
  assert.deepEqual(await readContractDocument(blank, 'blank.pdf'), { fields: {}, text: '' });
  await assert.rejects(readContractDocument(Buffer.from('%PDF-1.4 damaged'), 'bad.pdf'), { status: 422 });
});

test('发票 XML 提取票号、开票日期和价税合计，忽略无效或冲突值', async () => {
  const read = xml => readInvoiceDocument(Buffer.from(xml), '发票.xml');
  assert.deepEqual(await read('<invoice><价税合计>-1,130.20</价税合计></invoice>'), { amount: '-1130.20' });
  assert.deepEqual(await read('<invoice><价税合计>-0.00</价税合计></invoice>'), {});
  const xml = '<invoice xmlns:e="urn:e-invoice"><e:InvoiceNumber>02442000000123456789</e:InvoiceNumber>' +
    '<e:TotalAmWithoutTax>1000</e:TotalAmWithoutTax><e:TotalTax-includedAmount>1,130.00</e:TotalTax-includedAmount>' +
    '<e:PostingDate>2024-03-01</e:PostingDate><TaxSupervisionInfo><IssueTime>2024-02-29T23:30:00-05:00</IssueTime></TaxSupervisionInfo>';
  assert.deepEqual(await read(xml + '</invoice>'), { number: '02442000000123456789', date: '2024-02-29', amount: '1130.00' });
  assert.deepEqual(await read(xml + '<价税合计>1160.00</价税合计><开票日期>2024年3月1日</开票日期></invoice>'),
    { number: '02442000000123456789' });
  assert.deepEqual(await read('<Invoice><InvoiceDate>20250229</InvoiceDate><RequestTime>2025-02-28</RequestTime></Invoice>'), {});
  assert.deepEqual(await read('<Invoice><InvoiceDate>20240229</InvoiceDate></Invoice>'), { date: '2024-02-29' });
  await assert.rejects(read('<!DOCTYPE a><a/>'), { status: 422 });
});

test('发票 PDF 读取票号、开票日期和含税合计，保留票号前导零', { skip: !hasCommand('pdftotext') }, async () => {
  const pdf = makePdf('BT /F1 16 Tf 20 400 Td (Invoice Number: 00123456) Tj ' +
    '0 -30 Td (Issue Date: 2024/2/9) Tj 0 -30 Td (Tax Inclusive Total: 1,130.50) Tj ET');
  assert.deepEqual(await readInvoiceDocument(pdf, 'invoice.pdf'), { number: '00123456', date: '2024-02-09', amount: '1130.50' });
});
