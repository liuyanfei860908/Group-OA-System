import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../',import.meta.url));

// Incremental deployments can inherit the previous image's build timestamp.
export async function desktopFingerprint(directory = root) {
  const hash = createHash('sha256');
  for (const folder of ['src','public']) {
    const base = join(directory,folder);
    const entries = await readdir(base,{recursive:true,withFileTypes:true});
    const paths = entries.filter(item=>item.isFile()).map(item=>join(item.parentPath,item.name)).sort();
    for (const path of paths) {
      const relative = path.slice(base.length+1);
      if (relative.split('/').some(part=>part.startsWith('.'))) continue;
      if (folder==='src' && relative==='software-release-at.txt') continue;
      const digest = createHash('sha256').update(await readFile(path)).digest();
      hash.update(folder+'/'+relative+'\0').update(digest);
    }
  }
  return hash.digest('hex');
}

export async function registerDesktopRelease(pool) {
  const fingerprint = await desktopFingerprint();
  const {rows} = await pool.query(`INSERT INTO desktop_releases(fingerprint,version)
    VALUES($1,to_char(clock_timestamp() AT TIME ZONE 'Asia/Shanghai','"V"YYYYMMDD.HH24MISS') || '-' || left($1,6))
    ON CONFLICT (fingerprint) DO NOTHING RETURNING version`,[fingerprint]);
  if (rows.length) return rows[0].version;
  const {rows:[existing]} = await pool.query('SELECT version FROM desktop_releases WHERE fingerprint=$1',[fingerprint]);
  return existing.version;
}
