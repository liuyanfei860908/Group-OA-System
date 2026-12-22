import { api } from './client.js';
import { btn, escape, field, input, panel, select, table, time } from './ui.js';

const path = '/admin/agent-tokens';
const cancel = btn('取消','data-action="close"');

function bindPermissions(form) {
  const account = form.elements.userId;
  const list = form.querySelector('[data-scopes]');
  const search = form.querySelector('[data-scope-search]');
  const count = form.querySelector('[data-count]');
  const submit = form.querySelector('[type=submit]');
  const boxes = group => [...group.querySelectorAll('[name=scopes]:enabled')];
  function update() {
    for (const group of list.querySelectorAll('details')) {
      const all = group.querySelector('[data-group]');
      const items = boxes(group);
      const selected = items.filter(box=>box.checked).length;
      all.disabled = !items.length;
      all.checked = selected>0 && selected===items.length;
      all.indeterminate = selected>0 && selected<items.length;
      group.querySelector('small').textContent = items.length ? selected+' / '+items.length : '无权限';
    }
    const selected = list.querySelectorAll('[name=scopes]:checked').length;
    count.textContent = '已选 '+selected+' 项';
    submit.disabled = !selected;
  }
  list.onchange = event=>{
    const input = event.target;
    if (input.hasAttribute('data-group'))
      for (const box of boxes(input.closest('details'))) box.checked = input.checked;
    update();
  };
  form.querySelector('[data-clear]').onclick = ()=>{
    for (const box of boxes(list)) box.checked=false;
    update();
  };
  search.oninput = ()=>{
    const term = search.value.trim().toLowerCase();
    let visible = 0;
    for (const group of list.querySelectorAll('details')) {
      group.hidden = !group.textContent.toLowerCase().includes(term);
      if (!group.hidden) visible++;
      if (term) group.open = !group.hidden;
    }
    form.querySelector('[data-no-match]').hidden = visible>0 || !term;
  };
  let generation=0;
  account.onchange = async ()=>{
    const request = ++generation;
    search.disabled=true;
    search.value='';
    form.querySelector('[data-no-match]').hidden=true;
    list.textContent = account.value ? '正在核对账号权限…' : '请先选择授权账号';
    update();
    if (!account.value) return;
    try {
      const {items} = await api(path+'/permissions/'+account.value);
      if (request!==generation) return;
      const modules = new Map();
      for (const item of items) {
        if (!modules.has(item.title)) modules.set(item.title,[]);
        modules.get(item.title).push(item);
      }
      list.innerHTML = [...modules].map(([title,entries],index)=>
        '<details'+(index===0?' open':'')+'><summary><strong>'+escape(title)+'</strong><small></small>'+
        '<label><input type="checkbox" data-group aria-label="'+escape(title)+'全选">全选</label></summary>'+
        '<div class="check-grid">'+entries.map(({key,label,enabled})=>
          '<label'+(enabled?'':' class="unavailable" title="账号未获此权限"')+'><input type="checkbox" name="scopes" value="'+
          escape(key)+'"'+(enabled?'':' disabled')+'>'+escape(label)+'</label>').join('')+'</div></details>').join('');
      search.disabled=false;
      update();
    } catch (error) {
      if (request===generation) list.textContent=error.message;
    }
  };
  account.onchange();
}

export async function agentPage({ showModal, submitForm, closeDialog, render, flash }) {
  const { users, items, labels:scopeLabels } = await api(path);
  const labels = users.map(user => ({ id:user.id, label:user.name + ' · ' + user.username }));
  const scope = item => item.scopes ? '<details class="agent-summary"><summary>'+item.scopes.length+' 项权限</summary>'+
    item.scopes.map(key=>'<div>'+escape(scopeLabels[key] || key)+'</div>').join('')+'</details>' : ['查询', item.ledgerWrite && '台账录入', item.workflowApply && '流程申请'].filter(Boolean).join('、');
  const state = item => item.revokedAt ? '已撤销' : item.expired ? '已过期' :
    users.some(user => user.id === item.userId) ? '有效' : '账号受限';
  const html = '<div class="stack">' + panel('访问令牌', table([
      ['编号 / 名称', item => '#' + item.id + ' · ' + escape(item.label)],
      ['授权账号', item => escape(item.name + ' · ' + item.username)],
      ['权限上限', scope], ['签发人', item => escape(item.issuer)],
      ['最近使用', item => time(item.lastUsedAt)], ['到期时间（北京）', item => time(item.expiresAt)],
      ['状态', state], ['操作', item => btn(item.revokedAt ? '删除' : '撤销','data-token-id="' + item.id + '"','danger small')]
    ], items, '尚未签发令牌。请为智能体选择一个只具备所需权限的账号。')) +
    '<section class="panel exchange-card"><h2>本机 MCP 与命令行</h2>' +
    '<p>安装 Node.js 22.12 或更高版本后，点击「下载本机连接器」，按系统提示完成安装。授权后，令牌保存在 macOS 钥匙串或 Windows 凭据管理器中。</p>' +
    '<p>菜单选 1 授权，选 2 核对账号和可用工具，选 3 接入 WorkBuddy。其他客户端选 4 获取 stdio 启动配置。请勿把令牌填写在 MCP 配置中。</p>' +
    '<p>菜单选 6 清除本机凭据，选 7 卸载程序、清除凭据并移除本程序登记的 WorkBuddy 服务。服务器令牌仍需在上方撤销。</p></section>' +
    '<section class="panel exchange-card"><h2>远程 MCP 连接</h2>' +
    '<p>支持安全注入 Bearer 令牌的客户端可选择 Streamable HTTP，用 <code>oa_whoami</code> 核对账号。两种接入方式共用权限和操作记录。</p>' +
    field('MCP 地址','<input readonly aria-label="MCP 地址" value="' + escape(location.origin + '/api/mcp') + '">') +
    '<p>每个智能体单独签发。请勿把令牌粘贴到对话、命令参数或配置文件中。改密、停用账号或撤销令牌后，原令牌失效。</p></section></div>';

  async function download() {
    const form=showModal('下载本机连接器','<div class="stack"><p>适用于 https://oa.example.com，请先安装 Node.js 22.12 或更高版本。</p>'+
      '<section class="stack"><strong>macOS</strong><div class="stack" data-mac>正在读取版本…</div></section>'+
      '<section class="stack"><strong>Windows</strong><div><a class="btn" href="/help/oa-connector-windows.zip" download>下载 Windows 安装包</a></div>'+
      '<p>完整解压，双击「安装.cmd」。以后可双击「管理.cmd」打开菜单。</p></section>'+
      '<a href="/help/oa.mjs" download="oa.mjs">仅下载命令行脚本 oa.mjs</a></div>',
      btn('关闭','data-action="close"'));
    const target=form.querySelector('[data-mac]');
    try {
      const response=await fetch('/help/oa-connector-macos.json',{cache:'no-store'});
      if (!response.ok) throw new Error();
      const {sha256,version}=await response.json();
      if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error();
      if (version) {
        target.innerHTML='<div><a class="btn primary" download href="/help/oa-connector-macos.pkg">下载 macOS 安装包 '+escape(version)+' (.pkg)</a></div>'+
          '<p>安装后在访达按 ⇧⌘G，输入 <code>~/Applications/Moumou OA</code>，打开「管理.command」完成安装或更新。</p>';
        return;
      }
      const file='moumou-oa-'+sha256.slice(0,12)+'.mjs';
      const command=`(cd "$HOME/Downloads" && echo '${sha256}  ${file}' | /usr/bin/shasum -a 256 -c - && node ./${file} install && node "$HOME/.local/bin/oa" manage)`;
      target.innerHTML='<div><a class="btn primary" href="/help/oa.mjs" download="'+file+'">下载 Mac 脚本</a></div>'+
        '<p>1. 保存到「下载」文件夹，保留原文件名。无需双击脚本。</p>'+
        '<p>2. 复制下方命令到「终端」并回车。文件通过 SHA-256 校验后才会安装并打开菜单。</p>'+
        '<textarea aria-label="Mac 校验安装命令" readonly rows="4" spellcheck="false"></textarea>'+
        '<div>'+btn('复制校验安装命令','data-copy-install')+'</div>'+
        '<p>下次打开菜单可在终端运行 <code>~/.local/bin/oa manage</code>。校验失败请重新下载，无需更改系统安全设置。</p>';
      const text=target.querySelector('textarea');
      text.value=command;
      target.querySelector('[data-copy-install]').onclick=async ()=>{
        try { await navigator.clipboard.writeText(command); flash('安装命令已复制'); }
        catch { text.select(); flash('请手动复制已选中的命令'); }
      };
    } catch { target.textContent='无法读取 Mac 版本，请刷新页面并确认已登录。'; }
  }

  function issue() {
    const form = showModal('签发智能体令牌', '<div class="stack agent-issue">' +
      field('授权账号', select('userId',labels,'','请选择账号','required')) +
      '<div class="form-grid">'+field('令牌名称', input('label','','required maxlength="64" placeholder="例如：项目台账助手"')) +
      field('有效天数（1–90 天）',input('days',7,'type="number" required min="1" max="90"'))+'</div>' +
      '<section><div class="agent-filter field"><strong>令牌权限</strong><input type="search" data-scope-search placeholder="查找模块、操作或流程" aria-label="查找权限">'+
      btn('清空选择','data-clear','small')+'</div><p>默认不授权。全选仅作用于本组，灰色项超出账号权限。审批、删除和管理操作请谨慎授权。</p>'+
      '<div class="agent-scopes" data-scopes></div><p data-no-match hidden>没有匹配的模块或流程</p></section></div>',
      '<strong data-count aria-live="polite"></strong>'+cancel+'<button type="submit" class="btn primary" disabled>签发</button>');
    bindPermissions(form);
    form.onsubmit = event => submitForm(form,event,async values => {
      const result = await api(path,{ method:'POST', data:{ userId:Number(values.get('userId')),
        label:values.get('label'), days:Number(values.get('days')), scopes:values.getAll('scopes') } });
      const dialog = form.closest('dialog');
      if (dialog?.open && form.isConnected) {
        form.onsubmit = event => event.preventDefault();
        form.querySelector('h2').textContent = '令牌 #' + result.id + ' 已签发';
        form.querySelector('.dialog-body').innerHTML = field('仅显示一次，请立即安全保存',
          '<textarea readonly rows="3" autocomplete="off" spellcheck="false"></textarea>');
        const secret = form.querySelector('textarea');
        secret.value = result.token;
        dialog.addEventListener('close', () => { secret.value = ''; }, { once:true });
        form.querySelector('footer').innerHTML = btn('已保存，关闭','data-action="close"') + btn('复制令牌','data-copy-token','primary');
        form.querySelector('[data-copy-token]').onclick = async () => {
          try { await navigator.clipboard.writeText(secret.value); flash('令牌已复制'); }
          catch { secret.select(); flash('请手动复制已选中的令牌'); }
        };
        secret.select();
      } else flash('令牌已签发，若未保存请撤销后重签');
      await render();
    });
  }
  return { html, bind(root) {
    root.querySelector('#agent-download').onclick = download;
    root.querySelector('#agent-issue').onclick = issue;
    for (const button of root.querySelectorAll('[data-token-id]')) button.onclick = () => {
      const item = items.find(row => row.id === Number(button.dataset.tokenId));
      const removing = Boolean(item.revokedAt);
      const action = removing ? '删除' : '撤销';
      const target = escape('#' + item.id + ' · ' + item.username + ' 的「' + item.label + '」');
      const message = removing ? '确认永久删除已撤销的令牌记录 ' + target + '？系统操作记录将保留。' :
        '撤销 ' + target + ' 后，使用此令牌的新请求将被拒绝。';
      const form = showModal(action + '智能体令牌', '<p>' + message + '</p>',
        cancel + '<button class="btn danger" type="submit">确认' + action + '</button>');
      form.onsubmit = event => submitForm(form,event,async () => {
        await api(path+'/'+item.id+(removing ? '/record' : ''),{method:'DELETE'});
        closeDialog();
        flash(removing ? '令牌记录已删除' : '令牌已撤销');
        await render();
      });
    };
  } };
}
