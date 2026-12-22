import pg from 'pg';
import { recoverExpiredAdmin } from '../src/platform.js';
import { text } from 'node:stream/consumers';

if (process.stdin.isTTY || process.argv.length !== 4) throw Error('须通过标准输入安全传入两行密码，并指定账号和核验工单号');
const [current,replacement] = (await text(process.stdin)).split(/\r?\n/);
const pool = new pg.Pool();
try {
  if (!await recoverExpiredAdmin(pool,process.argv[2],current,replacement,process.argv[3]))
    throw Error('恢复条件不满足，请核对身份或由其他有效管理员办理');
  console.log('密码已更新，原会话已失效。');
} finally {
  await pool.end();
}
