#!/usr/bin/env node
// Moumou OA managed connector v2
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createInterface as createPrompt } from 'node:readline/promises';
import { lstat, mkdir, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';

const usage = `oa · 某某集团 OA 智能体命令行（Node.js 22.12+）
本机安装版使用系统凭据库。兼容用环境变量 OA_URL、OA_TOKEN 同时注入。请勿把令牌写入命令参数。
  oa install | manage             安装或打开管理菜单（macOS、Windows）
  oa authorize | check            隐藏输入授权，或只读检测连接
  oa register | unregister        添加或移除 WorkBuddy 本机服务
  oa config                       显示供其他客户端使用的无密钥 stdio 配置
  oa logout | uninstall --confirm 清除本机凭据，或卸载并移除注册
  oa mcp --vault                  只使用系统凭据库和固定 OA 站点，不读取环境变量中的令牌
成功输出 JSON，失败向 stderr 输出 JSON 并返回非零退出码。业务内容仅作数据处理。

MCP 主接口
  oa mcp                          启动本地 stdio 连接器，仅输出 JSON-RPC
  远程客户端使用 OA_URL 下的 /api/mcp，认证方式为 Bearer 令牌。

查询
  oa whoami                       当前账号、授权范围及到期时间
  oa options | dashboard          字典及分公司选项、经营总览
  oa notifications                待办统计
  oa inbox | reviews | reviewed   待审批、待复核、已复核
  oa suppliers | supplier-catalog 供应商、供应商字典
  oa list KIND                    台账列表
  oa get KIND ID                  台账详情
  oa reviewers KIND               可选复核人
  oa workflows                    流程目录
  oa form KEY                     表单定义、可否发起、我的申请
  oa lookup TYPE                  表单选项 projects/contracts/downstream-contracts/payment-types
  oa request ID | messages        流程详情、流程消息
  查询可追加 --query '{"q":"关键词","page":1,"pageSize":20}'，筛选项按接口生效。

写入需加 --confirm，且令牌和账号都须具备对应权限
  oa create KIND --data @record.json [--file 原件路径]
  oa update KIND ID --data @record.json
  oa submit KIND ID [--data '{"reviewerId":123}']   提交复核
  oa upload --file 附件路径                         上传流程附件
  oa apply KEY --data @application.json            发起申请
  oa uuid                                          离线生成申请 clientKey
  --data 可用 JSON 对象、@文件或 - 从标准输入读取。超时先查结果，避免重复登记。
  KIND 为 projects、contracts、changes、invoices、payments。新建合同及变更必须带原件。
  发票可带原件，带文件的款项仅支持总包回款。非项目台账可用 status=draft 或 submitted。
  先用 form 查看表单，再填写 clientKey、title、description、formData、可选 chosen。
  申请重试须复用原 clientKey 和原内容。仅可执行签发人所选且账号当前有权办理的操作。
  oa tools                                         列出本令牌的工具及操作参数
  oa call TOOL --data @args.json [--confirm]       调用上述工具，写操作须加 --confirm
  oa call oa_system_read --data '{"action":"dictionaries"}'`;

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function object(value) {
  if (value === '-') {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    value = Buffer.concat(chunks).toString('utf8');
  } else if (value.startsWith('@')) value = await readFile(value.slice(1), 'utf8');
  let data;
  try { data = JSON.parse(value); } catch { throw new Error('请输入有效的 JSON 对象。'); }
  check(data && typeof data === 'object' && !Array.isArray(data), '参数须为 JSON 对象。');
  return data;
}

// The installed connector only sends stored credentials to this exact origin.
// Keep both native helpers embedded so a single oa.mjs works offline for installation.
const site = 'https://oa.example.com';
const tokenFormat = /^oa_[A-Za-z0-9_-]{43}$/;
const mac = process.platform==='darwin';
const windows = process.platform==='win32';
const macKeychain = String.raw`ObjC.import('Security')
ObjC.import('Foundation')
function run(args) {
  const action = args[0]
  const query = $.NSMutableDictionary.dictionary
  query.setObjectForKey($('genp'), $('class'))
  query.setObjectForKey($('net.moumou.oa.mcp'), $('svce'))
  query.setObjectForKey($('https://oa.example.com'), $('acct'))
  let status
  if (action === 'save') {
    const bytes = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
    const fields = $.NSMutableDictionary.dictionary
    fields.setObjectForKey(bytes, $('v_Data'))
    status = $.SecItemUpdate(query, fields)
    if (status === -25300) {
      query.addEntriesFromDictionary(fields)
      status = $.SecItemAdd(query, null)
    }
  } else if (action === 'delete') {
    status = $.SecItemDelete(query)
    if (status === -25300) return 'absent'
  } else if (action === 'read') {
    query.setObjectForKey($(true), $('r_Data'))
    const data = Ref()
    status = $.SecItemCopyMatching(query, data)
    if (status === -25300) return 'absent'
    if (status === 0) return ObjC.unwrap($.NSString.alloc.initWithDataEncoding(ObjC.castRefToObject(data[0]), $.NSUTF8StringEncoding))
  } else throw Error('Invalid operation')
  if (status !== 0) throw Error('Keychain error ' + status)
  return 'ok'
}`;
const credentialManager = String.raw`$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class OAStore {
  const string Target = "net.moumou.oa.mcp:https://oa.example.com";
  const int Generic = 1, LocalMachine = 2, NotFound = 1168;
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  struct Credential {
    public int Flags, Type;
    public string TargetName, Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public int CredentialBlobSize;
    public IntPtr CredentialBlob;
    public int Persist, AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias, UserName;
  }
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
  static extern bool CredWriteW(ref Credential item, int flags);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
  static extern bool CredReadW(string target, int type, int flags, out IntPtr result);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
  static extern bool CredDeleteW(string target, int type, int flags);
  [DllImport("advapi32.dll", ExactSpelling=true)]
  static extern void CredFree(IntPtr item);

  public static string Run(string op) {
    if (op=="save") {
      string value=Console.ReadLine();
      var item=new Credential {Type=Generic, TargetName=Target, UserName="moumou-oa",
        Persist=LocalMachine, CredentialBlobSize=Encoding.Unicode.GetByteCount(value),
        CredentialBlob=Marshal.StringToCoTaskMemUni(value)};
      try {
        if (!CredWriteW(ref item,0)) throw new InvalidOperationException();
        return "ok";
      } finally { Marshal.ZeroFreeCoTaskMemUnicode(item.CredentialBlob); }
    }
    if (op=="delete") {
      if (CredDeleteW(Target,Generic,0)) return "ok";
    } else if (op=="read") {
      IntPtr record;
      if (CredReadW(Target,Generic,0,out record)) {
        try {
          var item=(Credential)Marshal.PtrToStructure(record,typeof(Credential));
          if (item.CredentialBlobSize!=92) throw new InvalidOperationException();
          return Marshal.PtrToStringUni(item.CredentialBlob,item.CredentialBlobSize/2);
        } finally { CredFree(record); }
      }
    } else throw new InvalidOperationException();
    if (Marshal.GetLastWin32Error()==NotFound) return "absent";
    throw new InvalidOperationException();
  }
}
'@
[Console]::Out.Write([OAStore]::Run('OPERATION'))`;

function vault(action,token='') {
  check(mac || windows, '系统凭据功能需要 macOS 或 Windows。其他系统请使用环境变量方式。');
  check(['read','save','delete'].includes(action) && (action!=='save' || tokenFormat.test(token)),'无效的凭据操作。');
  const exe=mac ? '/usr/bin/osascript' : join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const args=mac ? ['-l','JavaScript','-e',macKeychain,action] :
    ['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(credentialManager.replace('OPERATION',action),'utf16le').toString('base64')];
  // Native helper I/O uses private pipes. Never forward its raw output or an exception containing arguments.
  const {OA_TOKEN,OA_URL,...env}=process.env;
  const result=spawnSync(exe,args,{env,input:token,encoding:'utf8',timeout:30000,windowsHide:true,maxBuffer:16384});
  const value=result.stdout?.trim();
  check(result.status===0 && ((action!=='save' && value==='absent') || (action==='read' ? tokenFormat.test(value) : value==='ok')),
    '系统凭据操作失败，请检查钥匙串或 Windows 凭据管理器是否可用。未使用明文文件。');
  if (action==='read') {
    check(value!=='absent','本机尚未授权，请在连接器管理菜单选择授权。');
    return value;
  }
}

function readSecret() {
  const input=process.stdin;
  check(input.isTTY && process.stderr.isTTY,'请从本机终端或管理菜单执行授权。');
  process.stderr.write('请粘贴 '+site+' 签发的 OA 令牌后按回车（输入隐藏，Ctrl+C 取消）\n');
  const raw=input.isRaw;
  return new Promise((resolve,reject)=>{
    let value='';
    function finish(error) {
      input.off('data',receive);
      input.pause();
      input.setRawMode(Boolean(raw));
      if (error) reject(new Error(error));
      else resolve(value.trim());
    }
    function receive(chunk) {
      for (const character of chunk.toString()) {
        if (character==='\r' || character==='\n') return finish();
        if (character==='\x03' || character==='\x04') return finish('已取消授权。');
        if (character==='\x7f' || character==='\b') value=value.slice(0,-1);
        else if (value.length<128) value+=character;
      }
    }
    input.setRawMode(true);
    input.on('data',receive);
    input.resume();
  });
}

async function probe(token) {
  check(tokenFormat.test(token),'令牌格式无效，请仅粘贴以 oa_ 开头的令牌。');
  const send=connect({OA_URL:site,OA_TOKEN:token});
  let seq=0;
  async function call(method,params={}) {
    const message={jsonrpc:'2.0',method,params};
    if (method!=='notifications/initialized') message.id=++seq;
    const reply=await send(message).catch(error=>{
      if (error.status===401 || error.status===403) throw error;
      throw new Error('无法完成 OA 连接检测，请检查网络和服务状态。');
    });
    if (!message.id) return;
    check(reply?.id===seq && reply.result && !reply.result.isError,'OA 连接检测失败，请核对令牌和站点。');
    return reply.result;
  }
  const hello=await call('initialize',{protocolVersion:'2025-06-18',clientInfo:{name:'oa-check',version:'2'},capabilities:{}});
  check(hello.capabilities?.tools,'服务未提供 MCP 工具。');
  await call('notifications/initialized');
  const {tools}=await call('tools/list');
  check(Array.isArray(tools) && tools.some(t=>t.name==='oa_whoami'),'OA 未提供身份查询工具。');
  const {structuredContent:me}=await call('tools/call',{name:'oa_whoami',arguments:{}});
  check(me?.id && me.tokenId && Date.parse(me.expiresAt)>Date.now(),'账号或令牌已失效。');
  return {site,username:me.username,tokenId:me.tokenId,expiresAt:me.expiresAt,tools:tools.length};
}

const self=fileURLToPath(import.meta.url);
const folder=windows ? join(process.env.LOCALAPPDATA || join(homedir(),'AppData','Local'),'MoumouOA') : join(homedir(),'.local','bin');
const installed=join(folder,windows?'oa.mjs':'oa');
const command=join(folder,'oa.cmd');
const workbuddy=join(homedir(),'.workbuddy','mcp.json');
const service='moumou-oa';
const marker='// Moumou OA managed connector v2';
const launcher='@echo off\r\nrem Moumou OA managed connector v2\r\nnode "%~dp0oa.mjs" %*\r\n';
const registration=()=>({type:'stdio',command:process.execPath,args:[installed,'mcp','--vault']});

async function existing(path) {
  let info;
  try { info=await lstat(path); } catch (e) { if (e.code==='ENOENT') return null; throw e; }
  check(info.isFile() && info.nlink===1,'请先检查文件，不能修改链接或目录。');
  return readFile(path,'utf8');
}

async function replace(path,content,before,mode) {
  const temp=path+'.'+randomUUID();
  await writeFile(temp,content,{flag:'wx',mode});
  try {
    check(await existing(path)===before,'配置已变化，请重新操作。');
    await rename(temp,path);
  } finally { await rm(temp,{force:true}); }
}

function managed(source) {
  return source?.startsWith('#!/usr/bin/env node\n'+marker+'\n');
}
async function install() {
  check(mac || windows,'自动安装支持 macOS 和 Windows。');
  const [major,minor]=process.versions.node.split('.').map(Number);
  check(major>22 || (major===22 && minor>=12),'请先安装 Node.js 22.12 或更高版本。');
  const code=await readFile(self,'utf8');
  check(managed(code),'安装文件不完整，请重新下载。');
  const old=await existing(installed);
  check(old===null || managed(old),'已有其他 oa 程序，未覆盖。请先检查 '+installed);
  const previous=windows ? await existing(command) : null;
  check(previous===null || previous===launcher,'已存在其他 oa.cmd，未覆盖。');
  await mkdir(folder,{recursive:true,mode:0o700});
  if (old!==code) await replace(installed,code,old,0o700);
  if (windows) await replace(command,launcher,previous,0o700);
  return {message:'已安装。请从管理菜单授权，安装不会签发令牌。',path:installed};
}

async function configureWorkBuddy(enable) {
  const raw=await existing(workbuddy);
  if (raw===null && !enable) return '未注册';
  let config;
  try { config=raw===null ? {} : JSON.parse(raw.replace(/^\uFEFF/,'')); }
  catch { throw new Error('WorkBuddy 配置不是有效 JSON，未修改。'); }
  const record=v=>v && typeof v==='object' && !Array.isArray(v);
  check(record(config) && (config.mcpServers===undefined || record(config.mcpServers)),'WorkBuddy 配置格式无效，未修改。');
  const servers=config.mcpServers ??= {};
  const previous=servers[service];
  if (Object.hasOwn(servers,service)) {
    const ours=previous?.command===process.execPath && Array.isArray(previous.args) &&
      JSON.stringify(previous.args)===JSON.stringify(registration().args) && (!previous.type || previous.type==='stdio');
    if (!ours) {
      if (!enable) return '同名服务不属于本安装，已保留';
      throw new Error('WorkBuddy 已有同名服务。请先确认旧配置并在管理页移除，未覆盖。');
    }
    if (enable) return '已注册';
    delete servers[service];
  } else if (enable) servers[service]=registration();
  else return '未注册';
  if (enable) await mkdir(dirname(workbuddy),{recursive:true,mode:0o700});
  await replace(workbuddy,JSON.stringify(config,null,2)+'\n',raw,0o600);
  return enable?'已注册，请在 WorkBuddy 的 MCP 服务管理中检查 moumou-oa':'已移除注册';
}

const management = ['install','authorize','check','register','unregister','config','logout','uninstall','manage'];
async function operate(action,confirmed=false) {
  if (action==='install') return install();
  if (action==='check') return probe(vault('read'));
  if (action==='authorize') {
    const token=await readSecret();
    const report=await probe(token);
    vault('save',token);
    return {...report,message:'已验证身份并保存到系统凭据库。更换后请在 OA 撤销不再使用的旧令牌。'};
  }
  if (action==='logout') {
    vault('delete');
    return {message:'已清除本机凭据。如需撤销令牌，请在 OA 管理页办理。'};
  }
  if (action==='unregister') return {workbuddy:await configureWorkBuddy(false)};
  if (action==='uninstall') {
    check(confirmed,'卸载会清除本机凭据和本程序注册的 WorkBuddy 服务，请添加 --confirm。');
    const code=await existing(installed);
    const wrapper=windows ? await existing(command) : null;
    check((code===null || managed(code)) && (wrapper===null || wrapper===launcher),'安装文件已更改，请人工核对。');
    vault('delete');
    const state=await configureWorkBuddy(false);
    if (wrapper) await unlink(command);
    if (code) await unlink(installed);
    if (mac) {
      const dir=join(homedir(),'Applications','Moumou OA');
      const entry=join(dir,'管理.command');
      const script=join(dir,'oa.mjs');
      const info=await lstat(dir).catch(e=>{if(e.code!=='ENOENT') throw e;});
      if (info?.isDirectory() && managed(await existing(script)) &&
          (await existing(entry))?.startsWith('#!/bin/sh\n# Moumou OA managed connector v2\n')) {
        await unlink(entry);
        await unlink(script);
        await rmdir(dir).catch(e=>{if (e.code!=='ENOTEMPTY') throw e;});
      }
    }
    return {workbuddy:state,message:'已卸载并清除本机凭据。服务器令牌如需撤销，请在 OA 办理。'};
  }
  check(managed(await existing(installed)),'请先安装本机连接器。');
  if (action==='config') return registration();
  if (action==='register') {
    const report=await probe(vault('read'));
    return {...report,workbuddy:await configureWorkBuddy(true)};
  }
  throw new Error('请选择有效操作。');
}

async function question(prompt) {
  const reader=createPrompt({input:process.stdin,output:process.stderr});
  try { return (await reader.question(prompt)).trim(); } finally { reader.close(); }
}
async function menu() {
  check(process.stdin.isTTY && process.stderr.isTTY,'请双击本机管理脚本，或在终端运行 manage。');
  const actions=['','authorize','check','register','config','unregister','logout','uninstall'];
  for (;;) {
    const choice=await question('\n某某 OA 本机连接器  ·  '+site+'\n'+
      '1  授权或更换令牌    2  检测连接\n3  接入 WorkBuddy    4  显示其他客户端的 stdio 配置\n'+
      '5  移除 WorkBuddy    6  清除本机凭据\n7  卸载连接器        0  退出\n请选择  ');
    if (choice==='0' || !choice) return;
    if (!/^[1-7]$/.test(choice)) continue;
    if (Number(choice)>=5 && await question('确认执行所选移除操作？输入 YES 继续  ')!=='YES') continue;
    try {
      const report=await operate(actions[choice],true);
      if (choice==='4') console.log(JSON.stringify(report,null,2));
      if (report.message) console.log(report.message);
      if (report.username) console.log('授权账号 '+JSON.stringify(report.username)+'  ·  令牌 #'+report.tokenId+
        '  ·  可用工具 '+report.tools+' 项\n到期时间 '+new Date(report.expiresAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})+'（北京）');
      if (report.workbuddy) console.log(report.workbuddy);
      if (choice==='7') return;
    } catch (error) { console.error(safeError(error)); }
  }
}

function safeError(error) {
  if (error?.status===401 || error?.status===403) return '授权无效、已失效或权限不足，请向 OA 管理员核对。';
  if (error?.code?.startsWith('ERR_PARSE_ARGS')) return '命令参数不正确，请查看 oa help。';
  return String(error.message).replace(/oa_[A-Za-z0-9_-]{30,}/g,'[令牌已隐藏]');
}

// Both the local stdio bridge and the CLI call the same MCP endpoint.
function connect({OA_URL,OA_TOKEN}) {
  check(OA_URL && /^oa_[A-Za-z0-9_-]{43}$/.test(OA_TOKEN ?? ''),'请配置 OA_URL 和 OA_TOKEN。');
  const url = new URL(OA_URL);
  check(!url.username && !url.password && url.pathname==='/' && !url.search && !url.hash &&
    (url.protocol==='https:' || (url.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname))),
    'OA_URL 必须为 HTTPS 站点根地址，仅本机调试可用 HTTP。');
  url.pathname='/api/mcp';
  return async message => {
    const headers = {Authorization:'Bearer '+OA_TOKEN, Accept:'application/json, text/event-stream','Content-Type':'application/json'};
    const version = message?.params?._meta?.['io.modelcontextprotocol/protocolVersion'];
    if (version) {
      headers['MCP-Protocol-Version']=version;
      headers['Mcp-Method']=message.method;
      if (message.method==='tools/call') headers['Mcp-Name']=message.params.name;
    }
    const response = await fetch(url,{method:'POST',headers,body:JSON.stringify(message),redirect:'error',signal:AbortSignal.timeout(60000)});
    if (response.status===202) return;
    const result = await response.json().catch(()=>null);
    if (result?.jsonrpc!=='2.0') throw Object.assign(new Error(result?.error ?? 'OA 未返回 MCP 响应，请核对站点和版本。'),{status:response.status});
    return result;
  };
}

function client(forceVault) {
  if (!forceVault && (process.env.OA_URL || process.env.OA_TOKEN)) return connect(process.env);
  // Re-read for each request so logout or replacement takes effect in running stdio sessions.
  return message=>connect({OA_URL:site,OA_TOKEN:vault('read')})(message);
}

async function stdio(send) {
  for await (const line of createInterface({input:process.stdin,crlfDelay:Infinity})) {
    if (!line.trim()) continue;
    let message;
    try {
      message = JSON.parse(line);
      const response = await send(message);
      if (response) console.log(JSON.stringify(response));
    } catch (error) {
      if (typeof message?.method==='string' && message.method.startsWith('notifications/')) continue;
      console.log(JSON.stringify({jsonrpc:'2.0',id:message?.id ?? null,
        error:{code:message===undefined ? -32700 : -32603,message:message===undefined ? 'JSON 解析失败。' : safeError(error)}}));
    }
  }
}

async function run() {
  const { positionals, values } = parseArgs({ allowPositionals:true, options:{
    help:{ type:'boolean', short:'h' }, query:{ type:'string' }, data:{ type:'string' },
    confirm:{ type:'boolean' }, vault:{ type:'boolean' }, file:{ type:'string' }
  } });
  const [command, kind, id] = positionals;
  if (!command || command==='help' || values.help) return console.log(usage);
  if (command==='uuid') return console.log(JSON.stringify({clientKey:randomUUID()}));
  const invalid = '命令或参数无效，请查看 oa help。';
  if (management.includes(command)) {
    check(positionals.length===1 && Object.keys(values).every(k=>k==='confirm' && command==='uninstall'),invalid);
    if (command==='manage') return menu();
    return console.log(JSON.stringify(await operate(command,values.confirm)));
  }
  const {vault:forceVault,...flags}=values;
  if (command==='mcp') {
    check(positionals.length===1 && !Object.keys(flags).length,invalid);
    return stdio(client(forceVault));
  }
  if (command==='tools') {
    check(positionals.length===1 && !Object.keys(flags).length,invalid);
    const reply=await client(forceVault)({jsonrpc:'2.0',id:1,method:'tools/list'});
    if (reply.error) throw new Error(reply.error.message);
    return console.log(JSON.stringify(reply.result.tools));
  }
  const single = ['whoami','options','dashboard','notifications','inbox','reviews','reviewed','suppliers','supplier-catalog','workflows','messages','upload'];
  const two = ['call','list','reviewers','form','lookup','request','create','apply'];
  const three = ['get','update','submit'];
  const count = single.includes(command) ? 1 : two.includes(command) ? 2 : three.includes(command) ? 3 : 0;
  check(positionals.length===count,invalid);
  const args = {};
  if (command==='request' || count===3) {
    const raw = command==='request' ? kind : id;
    check(/^[1-9]\d*$/.test(raw),invalid);
    args.id=Number(raw);
  }
  if (kind && command!=='request' && command!=='call') args[['form','apply'].includes(command) ? 'key' : 'kind']=kind;
  const send=client(forceVault);
  if (command==='call') {
    check(!values.query && !values.file && /^oa_[a-z_]+$/.test(kind),invalid);
    const input=values.data===undefined ? {} : await object(values.data);
    check(!Object.hasOwn(input,'confirm'),'确认写入请使用 --confirm。');
    for (const [key,value] of Object.entries(input)) {
      check(key!=='__proto__',invalid);
      args[key]=value;
    }
    if (values.confirm) args.confirm=true;
  } else if (['create','update','submit','upload','apply'].includes(command)) {
    check(values.confirm,'写入前请核对内容，并显式添加 --confirm。');
    args.confirm=true;
    check(values.query===undefined,invalid);
    if (values.data!==undefined) args.data=await object(values.data);
    if (command==='create' && ['contracts','changes'].includes(kind)) check(values.file,'新建合同或变更须用 --file 上传原件。');
    if (values.file!==undefined) {
      check(command==='upload' || command==='create',invalid);
      const file = await stat(values.file);
      const limit = command==='upload' ? 10 : 20;
      check(file.isFile() && file.size>0 && file.size<=limit*1024*1024,'请选择不超过 '+limit+' MB 的普通文件。');
      args.file={name:basename(values.file),base64:await readFile(values.file,'base64')};
    }
  } else {
    check(values.data===undefined && values.file===undefined && !values.confirm,invalid);
    if (values.query!==undefined) args.query=await object(values.query);
  }
  const reply=await send({jsonrpc:'2.0',id:1,method:'tools/call',params:{
    name:command==='call'?kind:'oa_'+command.replaceAll('-','_'),arguments:args,
    _meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientCapabilities':{},
      'io.modelcontextprotocol/clientInfo':{name:'oa-cli',version:'1.0.0'}}
  }});
  if (reply.error) throw new Error(reply.error.message);
  const result=reply.result;
  const data=result.structuredContent ?? JSON.parse(result.content[0].text);
  if (result.isError) throw Object.assign(new Error(data.error ?? 'OA 请求失败'),{status:result._meta?.['net.moumou/status']});
  console.log(JSON.stringify(data));
}

run().catch(error=>{
  console.error(JSON.stringify({status:error.status,error:safeError(error)}));
  process.exitCode=1;
});
