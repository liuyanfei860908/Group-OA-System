import { errorBlock, icon, input, passwordField, btn } from './ui.js?v=trend-view';
import { browserQrMarkup, browserQrToggle } from './qr-login.js?v=login-wave-1';

const modeKey = 'moumou.login-mode';
const glyph = path => '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + path + '</svg>';
const account = glyph('<circle cx="12" cy="7.5" r="4"/><path d="M4.5 21a7.5 6.5 0 0 1 15 0"/>');
const phone = glyph('<rect x="5.5" y="2" width="13" height="20" rx="2.6"/><path d="M11 18.5h2"/>');
const arrow = glyph('<path d="M3 12h17m-6.5-6.5L20 12l-6.5 6.5"/>');

const download = `
  <button type="button" class="login-download" aria-haspopup="dialog" aria-label="下载安卓 App" title="下载安卓 App">
    ${phone}<span>下载 App</span>
  </button>
  <dialog class="login-download-panel" aria-labelledby="download-heading">
    <button type="button" aria-label="关闭">${icon('close')}</button>
    <h2 id="download-heading">下载某某 OA 安卓 App</h2>
    <a href="/android" target="_blank" rel="noopener">打开下载页 ${arrow}</a>
  </dialog>`;

export function renderLogin(shell, { brandLockup, platformName, qrAvailable, changeFields, showError }) {
  const fields = changeFields || `
    <label class="field login-user"><span>账号</span>${account}
      ${input('username', '', 'placeholder="请输入账号" autocomplete="username" required maxlength="64"')}
    </label>
    ${passwordField('密码', 'password', 'placeholder="请输入密码" autocomplete="current-password" required maxlength="128"')}`;

  shell.innerHTML = `
    <section class="login-art" aria-labelledby="login-platform">
      <div class="login-logo">${brandLockup}</div>
      <div class="login-intro">
        <p lang="en">MOUMOU GROUP</p>
        <h1 id="login-platform" aria-label="${platformName}"><b>OA</b>办公管理平台</h1>
        <p class="login-motto">协同办公<span>高效管理</span></p>
      </div>
    </section>
    <header class="login-tools">
      ${qrAvailable ? download : ''}
      <div class="login-themes" role="group" aria-label="界面主题">
        <button type="button" data-mode="day" aria-label="浅色主题" title="浅色主题">${icon('sun')}</button>
        <button type="button" data-mode="night" aria-label="深色主题" title="深色主题">${icon('moon')}</button>
      </div>
    </header>
    <main class="login-area">
      <form class="login-form" aria-labelledby="login-heading" id="${changeFields ? 'required-password' : 'login-form'}">
        <header>
          <h2 id="login-heading">${changeFields ? '设置新密码' : '欢迎登录'}</h2>
          <p>${changeFields ? '首次登录或管理员重置密码后，请设置新密码。' : '请使用管理员分配的账号登录'}</p>
        </header>
        <div class="form-error">${showError ? errorBlock(showError) : ''}</div>
        ${fields}
        <button type="submit" class="btn primary">${changeFields ? '保存并进入' : '登录'}${arrow}</button>
        ${changeFields ? btn('退出登录', 'data-action="logout"', '', 'logout') : ''}
        ${qrAvailable ? browserQrToggle() : ''}
      </form>
      ${qrAvailable ? browserQrMarkup() : ''}
    </main>
    <footer class="login-footer"><span class="login-software-version" hidden></span>
    </footer>`;

  for (const control of shell.querySelectorAll('.password-control')) control.insertAdjacentHTML('afterbegin', icon('lock'));
  if (qrAvailable) {
    const panel = shell.querySelector('.login-download-panel');
    shell.querySelector('.login-download').onclick = () => panel.showModal();
    panel.querySelector('button').onclick = () => panel.close();
    panel.onclick = event => {
      const box = panel.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) panel.close();
    };
  }

  const buttons = shell.querySelectorAll('.login-themes button');
  function apply(mode) {
    shell.dataset.loginMode = mode;
    for (const button of buttons) button.setAttribute('aria-pressed', button.dataset.mode === mode);
  }
  let saved;
  try { saved = localStorage.getItem(modeKey); } catch {}
  apply(saved === 'day' || saved === 'night' ? saved : matchMedia('(prefers-color-scheme: dark)').matches ? 'night' : 'day');
  for (const button of buttons) button.onclick = () => {
    apply(button.dataset.mode);
    try { localStorage.setItem(modeKey, button.dataset.mode); } catch {}
  };
}
