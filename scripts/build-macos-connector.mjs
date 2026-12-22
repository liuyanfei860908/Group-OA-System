// Run on macOS. Only the verified, stapled result may enter the OA application tree.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [mode,version,...extra]=process.argv.slice(2);
const publish=mode==='--release';
if (process.platform!=='darwin' || !['--test','--release'].includes(mode) ||
    !/^\d+\.\d+\.\d+$/.test(version) || extra.length)
  throw new Error('在 macOS 运行 node scripts/build-macos-connector.mjs --test 或 --release，后接版本号（例如 2.1.0）。');
const {OA_INSTALLER_IDENTITY:identity,OA_NOTARY_PROFILE:profile}=process.env;
if (publish && (!/^Developer ID Installer: .+ \([A-Z0-9]{10}\)$/.test(identity) || !profile))
  throw new Error('正式包需要 Developer ID Installer 签名身份和 notarytool 钥匙串配置。');
const root=fileURLToPath(new URL('../',import.meta.url));
const hash=data=>createHash('sha256').update(data).digest('hex');
const source=await readFile(join(root,'src/help/oa.mjs'));
const work=await mkdtemp(join(tmpdir(),'group-oa-build-'));
const run=(tool,...args)=>execFileSync('/usr/bin/'+tool,args,{cwd:work,encoding:'utf8',stdio:['ignore','pipe','inherit']});
const id='net.moumou.oa.connector';
const name='oa-connector-macos.pkg';
const manager=`#!/bin/sh
# Moumou OA managed connector v2
set -eu
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$(dirname "$0")"
if ! command -v node >/dev/null; then
  echo '请先安装 Node.js 22.12 或更高版本。按回车退出。'
  read -r answer
  exit 1
fi
node ./oa.mjs install || { echo '未完成安装，按回车退出。'; read -r answer; exit 1; }
exec node "$HOME/.local/bin/oa" manage
`;
try {
  const payload=join(work,'payload');
  const resources=join(work,'resources');
  await mkdir(payload);
  await mkdir(resources);
  await writeFile(join(payload,'oa.mjs'),source,{mode:0o644});
  await writeFile(join(payload,'管理.command'),manager,{mode:0o755});
  await writeFile(join(resources,'conclusion.html'),`<html><head><meta charset="utf-8"></head><body>
    <h2>打开本机连接器完成设置</h2>
    <p>请先安装 Node.js 22.12 或更高版本。在访达按 ⇧⌘G，输入 ~/Applications/Moumou OA，打开「管理.command」。安装或更新后均需打开一次。</p>
    <p>选 1 授权，选 2 核对账号，选 3 注册 WorkBuddy。原有授权会保留。请勿将令牌填写在配置文件中。</p>
    </body></html>`);
  await writeFile(join(work,'distribution.xml'),`<?xml version="1.0" encoding="UTF-8"?>
<installer-gui-script minSpecVersion="2">
  <title>某某 OA 本机连接器 ${version}${publish?'':'（未签名测试版）'}</title>
  <options customize="never" require-scripts="false" hostArchitectures="arm64,x86_64"/>
  <domains enable_anywhere="false" enable_currentUserHome="true" enable_localSystem="false"/>
  <conclusion file="conclusion.html"/>
  <choices-outline><line choice="oa"/></choices-outline>
  <choice id="oa" visible="false"><pkg-ref id="${id}"/></choice>
  <pkg-ref id="${id}" version="${version}" onConclusion="none">#connector.pkg</pkg-ref>
</installer-gui-script>`);
  run('pkgbuild','--root',payload,'--install-location','/Applications/Moumou OA',
    '--identifier',id,'--version',version,'connector.pkg');
  run('productbuild','--distribution','distribution.xml','--resources',resources,'--package-path',work,
    ...(publish?['--sign',identity,'--timestamp']:[]),name);
  const out=join(root,publish?'src/connector-release':'dist/macos');
  const pkg=join(work,name);
  if (publish) {
    const signature=execFileSync('/usr/sbin/pkgutil',['--check-signature',pkg],{encoding:'utf8'});
    if (!signature.includes(identity)) throw new Error('签名身份不匹配。');
    const result=JSON.parse(run('xcrun','notarytool','submit',pkg,'--keychain-profile',profile,
      '--wait','--output-format','json'));
    if (result.status!=='Accepted') throw new Error('公证未通过。请检查提交记录 '+result.id);
    run('xcrun','stapler','staple',pkg);
    run('xcrun','stapler','validate',pkg);
    execFileSync('/usr/sbin/spctl',['--assess','--type','install',pkg]);
  }
  const bytes=await readFile(pkg);
  const dest=join(out,publish?name:'oa-connector-'+version+'-UNSIGNED-TEST.pkg');
  await mkdir(out,{recursive:true});
  await writeFile(dest+'.tmp',bytes,{mode:0o644});
  await rename(dest+'.tmp',dest);
  if (publish) {
    await writeFile(dest+'.json',JSON.stringify({version,sha256:hash(bytes),source:hash(source)})+'\n');
  }
  console.log(dest,hash(bytes));
} finally {
  await rm(work,{recursive:true,force:true});
}
