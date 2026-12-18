import { copyFileSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join, dirname } from 'node:path';
import { homedir, networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { parseEnv } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const envPath = join(root, '.env');
const script = join(root, 'scripts/host-storage.mjs');
if (!['darwin', 'linux'].includes(process.platform)) throw new Error('请在主机上使用 node --env-file=.env scripts/host-storage.mjs 启动存储服务。');
let config = readFileSync(envPath, 'utf8');
if (!parseEnv(config).HOST_STORAGE_TOKEN) {
  config = config.replace(/^HOST_STORAGE_TOKEN=.*$/gm, '');
  writeFileSync(envPath, config.trimEnd() + '\nHOST_STORAGE_TOKEN=' + randomBytes(32).toString('hex') + '\n', { mode: 0o600 });
}
if (process.platform === 'darwin') {
  const xml = value => value.replaceAll('&', '&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const label = 'com.moumou.contract-storage';
  const serviceDir = join(homedir(), 'Library/Application Support/MoumouStorage');
  mkdirSync(serviceDir, { recursive: true, mode: 0o700 });
  const hostConfig = parseEnv(readFileSync(envPath, 'utf8'));
  const localEnv = join(serviceDir, 'storage.env');
  const vars = ['HOST_STORAGE_TOKEN', 'HOST_STORAGE_BIND', 'HOST_STORAGE_PORT'].filter(key => hostConfig[key]);
  writeFileSync(localEnv, vars.map(key => key + '=' + hostConfig[key]).join('\n') + '\n', {mode: 0o600});
  copyFileSync(join(root,'scripts/backup-worker.mjs'),join(serviceDir,'backup-worker.mjs'));
  const localScript = join(serviceDir, 'host-storage.mjs');
  copyFileSync(script, localScript);
  const dir = join(homedir(), 'Library/LaunchAgents');
  const file = join(dir, label + '.plist');
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>' +
    '<key>Label</key><string>' + label + '</string><key>ProgramArguments</key><array>' +
    [process.execPath, '--env-file=' + localEnv, localScript].map(arg=>'<string>'+xml(arg)+'</string>').join('') +
    '</array><key>EnvironmentVariables</key><dict><key>BACKUP_PROJECT_DIR</key><string>'+xml(root)+'</string>' +
    '<key>PATH</key><string>'+xml(process.env.PATH)+'</string></dict><key>RunAtLoad</key><true/><key>KeepAlive</key><true/></dict></plist>', { mode: 0o600 });
  const domain = 'gui/' + process.getuid();
  const target = domain + '/' + label;
  let loaded = true;
  try { execFileSync('launchctl', ['print', target], {stdio:'ignore'}); } catch { loaded = false; }
  if (loaded) execFileSync('launchctl', ['bootout', target]);
  // bootout can return before launchd releases the old label.
  for (let attempt = 0; ; attempt++) {
    try {
      execFileSync('launchctl', ['bootstrap', domain, file], {stdio:'pipe'});
      break;
    } catch (error) {
      if (!loaded || error.status !== 5 || attempt >= 20) throw error;
      await wait(500);
    }
  }
} else {
  const dir = join(homedir(), '.config/systemd/user');
  const quote = value => '"' + value.replaceAll('\\','\\\\').replaceAll('"','\\"').replaceAll('%','%%').replaceAll('$','$$') + '"';
  const gateway = parseEnv(config).HOST_STORAGE_BIND || networkInterfaces().docker0?.find(addr=>addr.family==='IPv4')?.address;
  if (!gateway) throw new Error('请配置 HOST_STORAGE_BIND 为 Docker 网桥地址。');
  mkdirSync(dir, { recursive:true });
  writeFileSync(join(dir,'moumou-contract-storage.service'),
    '[Unit]\nDescription=Moumou contract storage\n[Service]\nExecStart=' +
    [process.execPath,'--env-file='+envPath,script].map(quote).join(' ') + '\nEnvironment='+quote('BACKUP_PROJECT_DIR='+root)+'\nEnvironment='+quote('PATH='+process.env.PATH)+'\nEnvironment="HOST_STORAGE_BIND='+gateway+'"\nRestart=on-failure\n[Install]\nWantedBy=default.target\n', {mode:0o600});
  execFileSync('systemctl',['--user','daemon-reload']);
  execFileSync('systemctl',['--user','enable','--now','moumou-contract-storage.service']);
  execFileSync('systemctl',['--user','restart','moumou-contract-storage.service']);
}
console.log('已配置当前用户的合同存储与备份服务。');
