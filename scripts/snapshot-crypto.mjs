import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { open, readFile, writeFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { join } from 'node:path';

// Each snapshot has its own off-archive key. Authenticate the payload name too.
const [, , mode, directory, name, file] = process.argv;
const path = join(directory, 'backup.key');
if (mode === 'init') {
  await writeFile(path, randomBytes(32), {mode:0o600, flag:'wx'});
} else {
  const key = await readFile(path);
  if (mode === 'seal') {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(name));
    process.stdout.write(iv);
    await pipeline(process.stdin, cipher, process.stdout, {end:false});
    process.stdout.end(cipher.getAuthTag());
  } else if (mode === 'open') {
    const handle = await open(file);
    try {
      const {size} = await handle.stat();
      if (size <= 28) throw Error('备份文件不完整');
      const iv = Buffer.alloc(12), tag = Buffer.alloc(16);
      await handle.read(iv,0,12,0);
      await handle.read(tag,0,16,size-16);
      const cipher = createDecipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(name));
      cipher.setAuthTag(tag);
      // Caller must discard this private staging file on any authentication failure.
      await pipeline(handle.createReadStream({start:12,end:size-17,autoClose:false}), cipher, process.stdout);
    } finally {
      await handle.close();
    }
  } else throw Error('未知备份操作');
}
