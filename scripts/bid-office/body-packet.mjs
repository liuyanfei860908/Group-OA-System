import {unzipSync, zipSync} from 'fflate';

// Only the OA working-copy reader consumes this packet. Never use it as a DOCX export.
// The server already owns evidence, styles and relationships. Skip decompressing them.
export function bodyPacket(docx) {
  const part = 'word/document.xml';
  const parts = unzipSync(docx instanceof Uint8Array ? docx : new Uint8Array(docx), {
    filter: entry => entry.name === part
  });
  if (!parts[part]?.length) throw new Error('无法读取工作稿正文，请保留当前页面后重试。');
  return zipSync(parts, {level: 1});
}
