import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { readFile } from 'node:fs/promises';

// The macOS build host stages this pair only after signing, notarization and Gatekeeper assessment.
const digest=data=>createHash('sha256').update(data).digest('hex');
export async function macConnector(base=new URL('./connector-release/',import.meta.url)) {
  const sha256=digest(await readFile(new URL('./help/oa.mjs',import.meta.url)));
  const fallback={sha256};
  try {
    const pkg=new URL('oa-connector-macos.pkg',base);
    const info=JSON.parse(await readFile(new URL(pkg.href+'.json'),'utf8'));
    if (info.source!==sha256 || !/^\d+\.\d+\.\d+$/.test(info.version)) return fallback;
    const data=await readFile(pkg);
    if (digest(data)===info.sha256 && data.subarray(0,4).toString()==='xar!') return {sha256,version:info.version,data};
  } catch (error) {
    if (error.code!=='ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  return fallback;
}

const manager = 'node "%~dp0oa.mjs"';
const windows = operation => [
  '@echo off','setlocal','chcp 65001 >nul','set "NoDefaultCurrentDirectoryInExePath=1"',
  'where.exe node.exe >nul 2>nul || (echo Please install Node.js 22.12+ from https://nodejs.org/ & pause & exit /b 1)',
  'node -e "const [m,n]=process.versions.node.split(\'.\').map(Number);process.exit(m>22 || m===22 && n>=12 ? 0 : 1)" || (echo Node.js 22.12+ required & pause & exit /b 1)',
  ...(operation==='install' ? [manager+' install || (pause & exit /b 1)'] : []),
  ...(operation==='uninstall' ? ['choice /M "Remove the OA connector and its local credential"', 'if errorlevel 2 exit /b 0',
    manager+' uninstall --confirm','pause'] : [manager+' manage || pause']),
  ''
].join('\r\n');

const macos = operation => [
  '#!/bin/sh',
  'export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"',
  'cd "$(dirname "$0")" || exit 1',
  'fail() { printf "%s\\n" "$1" "按回车关闭"; read -r answer; exit 1; }',
  'command -v node >/dev/null && node -e "const [m,n]=process.versions.node.split(\'.\').map(Number);process.exit(m>22 || m===22 && n>=12 ? 0 : 1)" || fail "请先从 https://nodejs.org/ 安装 Node.js 22.12 或更高版本。"',
  ...(operation==='install' ? ['node ./oa.mjs install || fail "安装失败。"'] : []),
  ...(operation==='uninstall' ? ['echo "卸载连接器并清除本机凭据？输入 YES 确认"', 'read -r answer',
    '[ "$answer" = YES ] || exit 0','node ./oa.mjs uninstall --confirm || fail "未能完成卸载。"'] :
    ['node ./oa.mjs manage || fail "管理程序已退出。"']),
  ''
].join('\n');

// Only these files are packaged. Never include a workstation configuration or credentials.
export async function connectorPackage(platform) {
  if (!['macos','windows'].includes(platform)) throw new Error('Unsupported connector platform');
  const zip=new JSZip();
  const mac=platform==='macos';
  const extension=mac?'.command':'.cmd';
  const root='Moumou-OA-'+platform+'/';
  const add=(file,data,mode=0o100644)=>zip.file(root+file,data,{unixPermissions:mode,createFolders:false});
  add('oa.mjs',await readFile(new URL('./help/oa.mjs',import.meta.url)));
  for (const [operation,name] of [['install','安装'],['manage','管理'],['uninstall','卸载']])
    add(name+extension,(mac?macos:windows)(operation),0o100755);
  const text=[
    '某某集团 OA 本机连接器  ·  https://oa.example.com',
    '请先从 https://nodejs.org/ 安装 Node.js 22.12 或更高版本，完整解压本文件夹。',
    '1. 双击「安装'+extension+'」。再次安装会更新程序，保留已有授权。',
    '2. 在菜单选 1，粘贴管理员为你签发的令牌，输入时不显示字符，按回车。',
    '   验证成功后才会保存到'+(mac?' macOS 钥匙串。':' Windows 凭据管理器。'),
    '3. 选 2 核对账号、有效期和可用工具数量。选 3 接入 WorkBuddy，然后在 MCP 服务管理查看 moumou-oa。',
    '   如列表未刷新，请退出并重新打开 WorkBuddy。其他客户端选 4，按输出设置 stdio。',
    '4. 后续双击「管理'+extension+'」更换令牌或检测。双击「卸载'+extension+'」清除本机凭据和本程序登记的 WorkBuddy 服务。',
    '   不会撤销 OA 服务端令牌，其他客户端请自行移除对应条目。仅清除本机授权可选 6。',
    '请勿将令牌粘贴到智能体对话、JSON 配置、终端命令参数或日志。若泄露请从 OA 管理页立即撤销。',
    '请仅在可信的当前用户环境使用，系统凭据库无法限制已授权应用实际调用 OA 的能力。',
    'CLI 路径为 '+(mac?'~/.local/bin/oa':'%LOCALAPPDATA%\\MoumouOA\\oa.cmd')+'，可运行 help 查看命令。'
  ];
  add('使用说明.txt','\uFEFF'+text.join(mac?'\n':'\r\n'));
  return zip.generateAsync({type:'nodebuffer',platform:'UNIX',compression:'DEFLATE'});
}
