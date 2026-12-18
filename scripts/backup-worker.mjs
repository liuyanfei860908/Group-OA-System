import { execFile, spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const execute = promisify(execFile);

export function startBackupWorker(projectDirectory) {
  if (!projectDirectory || !isAbsolute(projectDirectory)) throw new Error('需要提供部署项目的绝对路径');
  const options = { cwd: projectDirectory, maxBuffer: 2 * 1024 * 1024 };
  let checking = false;
  let job;
  let lastError;

  async function query(sql, variables = {}) {
    const args = ['compose','exec','-T','db','psql','-XqAt','-v','ON_ERROR_STOP=1','-U','moumou','-d','moumou'];
    for (const [key,value] of Object.entries(variables)) args.push('-v', key+'='+value);
    // psql substitutes quoted variables when reading SQL on stdin.
    const process = spawn('docker', args, {cwd:projectDirectory,timeout:20000,stdio:['pipe','pipe','ignore']});
    return new Promise((resolve,reject) => {
      let output = '';
      process.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
      process.on('error',reject);
      process.on('close',code => code === 0 ? resolve(output.trim()) : reject(new Error('无法访问部署数据库')));
      process.stdin.on('error',() => {});
      process.stdin.end(sql);
    });
  }

  async function perform(claim) {
    try {
      if (!isAbsolute(claim.directory) || !(await stat(claim.directory)).isDirectory())
        throw new Error('备份目录不可用');
      const {stdout} = await execute(join(projectDirectory,'scripts/backup.sh'),[claim.directory],options);
      claim.result = 'success';
      claim.message = '已保存至 ' + stdout.trim().split('\n').at(-1);
    } catch (error) {
      claim.result = 'failed';
      claim.message = error.code === 'ENOENT' ? '备份目录或脚本不存在，请检查主机和挂载盘。' :
        '备份失败，请检查目录权限、剩余空间、Docker 及其他维护任务。';
      console.error(claim.message);
    }
    await tick();
  }

  async function tick() {
    if (checking) return;
    checking = true;
    try {
      if (job) {
        if (job.result) {
          await query(`UPDATE backup_schedule SET heartbeat_at=now(),last_result=:'result',last_message=:'message',
            last_finished_at=now(),lease_until=NULL WHERE id=1 AND last_started_at=:'started'::timestamptz;`,
          {result:job.result,message:job.message,started:job.started});
          job = undefined;
        } else {
          await query(`UPDATE backup_schedule SET heartbeat_at=now(),lease_until=now()+interval '5 minutes'
            WHERE id=1 AND last_result='running' AND last_started_at=:'started'::timestamptz;`,{started:job.started});
        }
      } else {
        const next = await query(`BEGIN;
          UPDATE backup_schedule SET heartbeat_at=now() WHERE id=1;
          UPDATE backup_schedule SET last_result='interrupted',last_message='任务进程中断，未收到完成结果。',last_finished_at=now()
            WHERE id=1 AND last_result='running' AND lease_until<now();
          UPDATE backup_schedule SET last_started_at=now(),last_finished_at=NULL,last_result='running',last_message=NULL,
            lease_until=now()+interval '5 minutes',next_run_at=next_daily_backup(daily_time,now())
            WHERE id=1 AND enabled AND next_run_at<=now() AND last_result IS DISTINCT FROM 'running'
            RETURNING json_build_object('directory',directory,'started',last_started_at);
          COMMIT;`);
        if (next) {
          job = JSON.parse(next);
          void perform(job);
        }
      }
      lastError = null;
    } catch (error) {
      if (lastError !== error.message) console.error('备份调度：' + error.message);
      lastError = error.message;
    } finally {
      checking = false;
    }
  }
  void tick();
  return setInterval(tick, 30000);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  startBackupWorker(process.cwd());
}
