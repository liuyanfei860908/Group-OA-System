// Run locally on approved sample copies. No document text or file names in output.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServerAutomationHost } from '@docx-editor.dev/core/automation';
import { unzipSync, strFromU8 } from 'fflate';
import JSZip from 'jszip';
import {createHash} from 'node:crypto';
import {bodyPacket} from './body-packet.mjs';
import assert from 'node:assert/strict';

const marker = 'OA局部修改验证';
const part = 'word/document.xml';
function inspect(bytes) {
  const xml = strFromU8(unzipSync(bytes, {filter: f => f.name === part})[part]);
  const count = re => (xml.match(re) || []).length;
  return {
    images: count(/<a:blip\b/g), tables: count(/<w:tbl\b/g),
    sections: count(/<w:sectPr\b/g), landscape: count(/w:orient="landscape"/g),
    charts: count(/<c:chart\b/g), shapes: count(/<wps:wsp\b/g),
    groups: count(/<wpg:wgp\b/g), embedded: count(/<w:object\b/g)
  };
}

function assets(bytes) {
  const files = unzipSync(bytes, {filter: f => /^word\/(media|embeddings)\//.test(f.name) && !f.name.endsWith('/')});
  return Object.values(files).map(value => createHash('sha256').update(value).digest('hex')).sort();
}

async function roundtrip(path) {
  const start = performance.now();
  const data = readFileSync(path);
  const original = inspect(data);
  const open = bytes => {
    const result = createServerAutomationHost(bytes);
    if (!result.ok) throw Error('无法打开稿件 '+result.reason+' '+(result.limit || ''));
    return result.host;
  };
  function exec(host, operation) {
    const batch = host.execute({operations: [operation]});
    if (!batch.ok || batch.results[0].status !== 'ok') throw Error(operation.op + ' 未完成');
    return batch.results[0].value;
  }
  const body = host => exec(host, {op:'getBody', document: exec(host, {op:'getDocument'}).handle}).handle;
  const host = open(data);
  const opened = performance.now();
  exec(host, {op:'insertText', at: {body:body(host), at:'start'}, text:marker});
  const saved = host.save();
  host.dispose();
  assert.ok(saved.ok,'编辑器保存失败');
  const written = performance.now();
  const after = inspect(saved.bytes);
  const packet = bodyPacket(saved.bytes);
  assert.deepEqual(Object.keys(unzipSync(packet)), [part]);
  assert.equal(strFromU8(unzipSync(packet)[part]).includes(marker), true);
  // Replay the compact change against the *same* untouched test baseline.
  // This is a local fidelity probe, never a server import of untrusted packages.
  const copy=await JSZip.loadAsync(data);
  copy.file(part,unzipSync(packet)[part]);
  const merged=await copy.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
  assert.deepEqual(inspect(merged),original);
  const reopened = open(merged);
  const text = exec(reopened, {op:'getText',target:body(reopened)});
  reopened.dispose();
  assert.ok(JSON.stringify(text).includes(marker),'重开后缺少新增文字');
  console.log(JSON.stringify({bytes:data.length,original,after,output:saved.bytes.length,upload:packet.length,
    openMs:Math.round(opened-start),editSaveMs:Math.round(written-opened),
    reopenCheckMs:Math.round(performance.now()-written),peakMiB:Math.round(process.resourceUsage().maxRSS/1024)}));
  const hashes = JSON.stringify(assets(data));
  for (const output of [saved.bytes,merged]) {
    assert.ok(hashes===JSON.stringify(assets(output)), '原图或嵌入文件发生变化');
  }
  assert.deepEqual(after, original, '保存后对象数量发生变化');
}

if (process.argv[2] === '--single') {
  await roundtrip(process.argv[3]);
} else {
  const dir = fileURLToPath(new URL('../../标书样例/', import.meta.url));
  const files = process.argv.length > 2 ? process.argv.slice(2) :
    readdirSync(dir).filter(n=>n.endsWith('.docx')).map(n=>join(dir,n)).filter(p=>statSync(p).size>100*1024*1024);
  assert.ok(files.length, '未找到验证稿');
  for (const path of files) {
    const child = spawnSync(process.execPath,[fileURLToPath(import.meta.url),'--single',path],
      {stdio:'inherit',timeout:180000});
    if(child.status !== 0) process.exitCode=1;
  }
}
