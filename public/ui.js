const paths = {
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M3 3l18 18M9 5.5a10 10 0 0 1 3-.5c6.4 0 10 7 10 7a20 20 0 0 1-3.2 4M6 7a20 20 0 0 0-4 5s3.6 7 10 7c1.6 0 3-.4 4.3-1M10 10a3 3 0 0 0 4 4"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="3"/><path d="m3 6 9 7 9-7"/>',
  logo: '<path d="M3 7 12 3l9 4v3l-9 4-9-4zM3 14l9 4 9-4M3 18l9 4 9-4"/>',
  settings: '<path d="M4 6h5m4 0h7M4 12h10m4 0h2M4 18h3m4 0h9"/><circle cx="11" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="9" cy="18" r="2"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  file: '<path d="M6 2h8l4 4v16H6zM14 2v5h5M9 12h6m-6 4h6"/>',
  ticket: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M7 15h4"/>',
  wallet: '<path d="M20 8V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-2M3 8h17a1 1 0 0 1 1 1v6h-5a3 3 0 0 1 0-6h5M16 12h.01"/>',
  check: '<rect x="4" y="4" width="16" height="17" rx="2"/><path d="M9 3h6v4H9zM8 14l3 3 5-6"/>',
  swap: '<path d="M4 7h15m-4-4 4 4-4 4m5 6H5m4-4-4 4 4 4"/>',
  building: '<path d="M3 21h18M6 21V3h12v18M10 7h.01m4 0h.01m-4 4h.01m4 0h.01m-3 10v-5h2v5"/>',
  people: '<path d="M16 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2m18 0v-2a4 4 0 0 0-3-4"/><circle cx="9.5" cy="8" r="4"/><path d="M17 4a4 4 0 0 1 0 8"/>',
  history: '<path d="M3 12a9 9 0 1 1 2.7 6.4M3 12V6m0 6h6m3-5v5l3 2"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
  in: '<path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4"/>',
  out: '<path d="M12 15V3m-4 4 4-4 4 4M4 16v4h16v-4"/>',
  filter: '<path d="M4 6h16M7 12h10m-7 6h4"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  grip: '<path stroke-width="2.8" d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01"/>',
  smile: '<circle cx="12" cy="12" r="9"/><path d="M8 14a4 4 0 0 0 8 0M9 9h.01M15 9h.01"/>',
  mic: '<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3"/>',
  keyboard: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M7 15h10"/>',
  phone: '<path d="M6 3h3l2 5-3 2a12 12 0 0 0 6 6l2-3 5 2v3a3 3 0 0 1-3 3C10 20 4 14 3 6a3 3 0 0 1 3-3z"/>',
  video: '<rect x="3" y="6" width="12" height="12" rx="2"/><path d="m15 10 6-4v12l-6-4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5"/>',
  moon: '<path d="M20.9 13.3A9 9 0 0 1 10.7 3.1a9 9 0 1 0 10.2 10.2Z"/>',
  palette: '<path d="M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1.5-3.3 1.5 1.5 0 0 1 1.1-2.5H18a3 3 0 0 0 3-3A9 9 0 0 0 12 3zM7 11h.01M10 7h.01M15 7h.01M17 11h.01"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  logout: '<path d="M10 4H4v16h6m4-4 4-4-4-4m4 4H9"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3"/>',
  pin: '<path d="m9 12 6-6a3 3 0 0 1 4 4l-9 9a5 5 0 0 1-7-7l9-9m-6 12 7-7"/>',
  chart: '<path d="M3 3v18h18M7 16l4-5 4 3 5-7"/>'
};

export const icon = name => paths[name] ? '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths[name] + '</svg>' : '';

export const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);

export const statusNames = {
  planned: '筹备中', active: '进行中', completed: '已完工', suspended: '已暂停',
  draft: '草稿', submitted: '待复核', approved: '已复核', returned: '已退回'
};
export const typeNames = { upstream: '对上总包', supply: '对下供应', subcontract: '对下分包' };
export const paymentNames = { upstream: '收款', downstream: '付款' };
export const directionNames = { upstream: '对上', downstream: '对下' };
export const kinds = {
  projects: { label: '项目台账', single: '项目', icon: 'folder', permission: 'project.write' },
  contracts: { label: '合同台账', single: '合同', icon: 'file', permission: 'contract.write', review: 'contract.review' },
  changes: { label: '变更合同', single: '变更合同', icon: 'history', permission: 'contract.write', review: 'contract.review' },
  invoices: { label: '发票台账', single: '发票', icon: 'ticket', permission: 'finance.write', review: 'finance.review' },
  payments: { label: '收付款台账', single: '收付款', icon: 'wallet', permission: 'finance.write', review: 'finance.review' }
};
export const actionNames = {
  create: '新建', update: '修改', submit: '提交复核', reassign: '调整复核人', approve: '复核通过',
  withdraw: '撤回复核', return: '退回修改', delete: '删除合同', attach: '上传附件', 'import.confirm': '批量导入',
  'login.success': '登录成功', 'login.failure': '登录失败', 'login.failed': '登录失败',
  'session.login': '登录成功', 'session.logout': '退出登录', 'password.change': '修改密码', 'organization.update': '修改集团信息',
  'profile.update': '编辑个人资料',
  'branch.create': '创建分公司', 'branch.update': '修改分公司', 'user.create': '创建账号',
  'news.publish':'发布集团动态', 'news.withdraw':'撤下集团动态', 'backup.configure':'修改自动备份设置', 'settings.update': '修改存储池设置', 'dictionary.create': '新增字典项', 'dictionary.update': '修改字典项',
  'android-release.publish': '发布安卓 App 版本',
  'settings.software-version': '修改软件版本显示',
  'settings.menu-order': '调整系统设置菜单顺序',
  'settings.themes': '发布系统主题',
  'tender-model.configure': '配置大模型 API', 'tender.generate': '生成标书初稿',
  'tender.create': '保存标书', 'tender.update': '修改标书', 'tender.export': '导出标书',
  'tender-project.create': '新建投标立项', 'tender-project.update': '编辑投标立项',
  'tender.archive': '存档标书', 'tender.archive-export': '下载标书存档',
  'tender.material-upload': '上传标书补件', 'tender.material-update': '核对标书补件', 'tender.material-delete': '移除标书补件',
  'supplier.create':'新增供应商', 'supplier.update':'修改供应商', 'supplier.delete':'删除供应商', 'contract.supplier':'补录供应商',
  'branch.delete': '删除分公司', 'user.delete': '删除账号', 'dictionary.delete': '删除字典项', 'audit.delete': '删除操作记录',
  'login.blocked': '登录受限', 'admin.bootstrap': '初始化管理员', 'password.failure': '密码修改失败',
  'user.update': '修改账号或权限', export: '导出', 'excel.export': '导出 Excel'
};

const moneyFormat = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const shortFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
export const money = amount => moneyFormat.format(amount || 0);
export const yuan = amount => '¥ ' + money(amount);
export const compact = amount => Math.abs(Number(amount)) >= 10000 ? shortFormat.format(Number(amount) / 10000) + ' 万' : shortFormat.format(Number(amount || 0));
export const date = value => value ? escape(String(value).slice(0, 10)) : '—';
export const time = value => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—';
export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' }).format();
export const badge = value => '<span class="badge ' + escape(value) + '">' + escape(statusNames[value] ?? value ?? '—') + '</span>';
export const ordinary = value => value == null || value === '' ? '—' : escape(value);
export const pair = (main, secondary) => ordinary(main) + (secondary ? '<span class="secondary">' + escape(secondary) + '</span>' : '');
export const list = (dictionary) => Object.entries(dictionary).map(([id, label]) => ({ id, label }));
export const options = (items, value, placeholder) => (placeholder === undefined ? '' : '<option value="">' + escape(placeholder) + '</option>') + items.map(item =>
  '<option value="' + escape(item.id) + '"' + (String(item.id) === String(value ?? '') ? ' selected' : '') + '>' + escape(item.label ?? item.name) + '</option>'
).join('');
export const field = (label, input, className = '') => '<label class="field ' + className + '"><span>' + escape(label) + '</span>' + input + '</label>';
export const input = (name, value, attributes = '') => '<input name="' + name + '" value="' + escape(value) + '" ' + attributes + '>';
export const passwordField = (label, name, attrs, hold = false) =>
  '<div class="field password-field"><label for="pwd-' + name + '">' + escape(label) + '</label>' +
  '<div class="password-control">' + input(name, '', 'id="pwd-' + name + '" type="password" ' + attrs) +
  '<button type="button" ' + (hold ? 'data-hold-password aria-label="按住显示密码" title="按住显示密码"' :
    'data-action="toggle-password" aria-label="显示密码" title="显示密码"') + '>' + icon('eye') + '</button></div></div>';
export const select = (name, items, value, placeholder, attributes = '') => '<select name="' + name + '" ' + attributes + '>' + options(items, value, placeholder) + '</select>';
export const btn = (label, attrs = '', className = '', glyph) => '<button type="button" class="btn ' + className + '" ' + attrs + '>' + icon(glyph) + escape(label) + '</button>';
export const linkBtn = (label, url, className = '', glyph) => '<a class="btn ' + className + '" href="' + escape(url) + '">' + icon(glyph) + escape(label) + '</a>';
export const empty = message => '<p class="empty">' + escape(message) + '</p>';
export const errorBlock = message => '<div class="error" role="alert">' + escape(message) + '</div>';
export const head = (title, subtitle = '', actions = '') => '<div class="title-row"><div><h1>' + escape(title) + '</h1>' + (subtitle ? '<p class="page-subtitle">' + escape(subtitle) + '</p>' : '') + '</div><div class="title-actions">' + actions + '</div></div>';
export const panel = (title, content, actions = '') => '<section class="panel"><header class="panel-head"><h2>' + escape(title) + '</h2>' + actions + '</header>' + content + '</section>';
export const table = (columns, rows, noResults = '暂无符合条件的记录') => rows.length ? '<div class="table-wrap"><table><thead><tr>' + columns.map(([label, , cls = '']) =>
  '<th scope="col" class="' + cls + '">' + escape(label) + '</th>'
).join('') + '</tr></thead><tbody>' + rows.map(row => '<tr>' + columns.map(([label, cell, cls = '']) =>
  '<td data-column="' + escape(label) + '" class="' + cls + '">' + cell(row) + '</td>'
).join('') + '</tr>').join('') + '</tbody></table></div>' : empty(noResults);
export const details = items => '<dl class="details">' + items.map(([label, value]) => '<div><dt>' + escape(label) + '</dt><dd>' + value + '</dd></div>').join('') + '</dl>';
export const query = values => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value !== '' && value != null) search.set(key, value);
  return search.size ? '?' + search : '';
};
export const routeUrl = (path, params = {}) => '#' + path + query(params);
export const entryLink = (kind, id, name, second) => '<a href="#' + kind + '/' + Number(id) + '">' + ordinary(name) + '</a>' + (second ? '<span class="secondary">' + escape(second) + '</span>' : '');

let trendMode = 'bar';

export function chart(canvas, series) {
  const buttons = canvas.closest('.panel').querySelectorAll('[data-trend]');
  const values = series.flatMap(row => [Number(row.receipts), Number(row.payments)]);
  const draw = () => {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const scale = window.devicePixelRatio || 1;
    canvas.width = width * scale;
    canvas.height = height * scale;
    const ctx = canvas.getContext('2d');
    const colors = getComputedStyle(canvas);
    const inbound = colors.getPropertyValue('--chart-in').trim();
    const outbound = colors.getPropertyValue('--chart-out').trim();
    const muted = colors.getPropertyValue('--muted').trim();
    const line = colors.getPropertyValue('--line').trim();
    ctx.scale(scale, scale);
    const left = 56, right = 9, top = 13, bottom = height - 28;
    const max = Math.max(1, ...values);
    const min = Math.min(0, ...values);
    const stepPower = 10 ** Math.floor(Math.log10((max - min) / 4));
    const step = Math.ceil((max - min) / 4 / stepPower) * stepPower;
    const high = Math.ceil(max / step) * step;
    const low = Math.floor(min / step) * step;
    const y = value => bottom - (value - low) * (bottom - top) / (high - low);
    ctx.font = '12px system-ui';
    ctx.textBaseline = 'middle';
    ctx.setLineDash([3,4]);
    ctx.globalAlpha = .75;
    for (let tick = low; tick <= high; tick += step) {
      const position = y(tick);
      ctx.beginPath();
      ctx.strokeStyle = line;
      ctx.moveTo(left, position);
      ctx.lineTo(width - right, position);
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillStyle = muted;
      ctx.fillText(compact(tick), left - 8, position, left - 12);
    }
    ctx.globalAlpha = 1;
    const group = (width - left - right) / Math.max(1, series.length);
    if (trendMode === 'line') {
      for (const [key, color] of [['receipts', inbound], ['payments', outbound]]) {
        const points = series.map((row, i) => [left + (i + .5) * group, y(Number(row[key]))]);
        ctx.strokeStyle = ctx.fillStyle = color;
        ctx.lineWidth = 2.5;
        ctx.setLineDash(key === 'payments' ? [6, 4] : []);
        ctx.beginPath();
        points.forEach(([x, py]) => ctx.lineTo(x, py));
        ctx.stroke();
        for (const [x, py] of points) {
          ctx.beginPath();
          ctx.arc(x, py, key === 'payments' ? 3 : 4.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    const bar = Math.min(19, Math.max(1, group * .23));
    for (const [index, row] of series.entries()) {
      const center = left + (index + .5) * group;
      if (trendMode === 'bar') for (const [value, x, color] of [[row.receipts, center - bar - 2, inbound], [row.payments, center + 2, outbound]]) {
        const barY = y(Number(value));
        if (barY === y(0)) continue;
        const fill = ctx.createLinearGradient(0, y(0), 0, barY);
        fill.addColorStop(0, color);
        fill.addColorStop(1, colors.getPropertyValue(color === inbound ? '--rise-end' : '--pay-end').trim());
        ctx.fillStyle = fill;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(x, y(0), bar, barY - y(0), [0,0,5,5]);
        else ctx.rect(x, y(0), bar, barY - y(0));
        ctx.fill();
      }
      const month = String(row.month);
      if (index % Math.max(1, Math.ceil(series.length / (width / 46))) === 0) {
        ctx.textAlign = 'center';
        ctx.fillStyle = muted;
        ctx.fillText(/^\d{4}-\d{2}/.test(month) ? Number(month.slice(5, 7)) + '月' : month, center, height - 10, group);
      }
    }
  };
  canvas.onpointermove = event => {
    const index = Math.floor((event.offsetX - 56) / (canvas.clientWidth - 65) * series.length);
    const row = series[index];
    canvas.title = row ? row.month + ' · 回款 ' + yuan(row.receipts) + ' · 付款 ' + yuan(row.payments) : '';
  };
  const selectMode = mode => {
    trendMode = mode;
    buttons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.trend === mode)));
    draw();
  };
  buttons.forEach(button => { button.onclick = () => selectMode(button.dataset.trend); });
  selectMode(trendMode);
  const observer = new ResizeObserver(draw);
  observer.observe(canvas);
  return () => observer.disconnect();
}
