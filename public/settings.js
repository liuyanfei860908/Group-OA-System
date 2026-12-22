import { api } from './client.js';
import { btn, escape, field, head, icon, input, linkBtn, list, ordinary, panel, routeUrl, select, table, time } from './ui.js';

export const settingsNames = {
  settings: '系统版本维护', backup:'自动备份', storage: '存储池管理', dictionaries: '数据字典维护',
  branches: '组织架构管理', audit: '系统操作记录',
  themes: '系统主题设置', 'agent-cli': '模型与智能体接入', 'workflow-settings': '审批流程管理'
};
export const settingsMenu = [
  'settings', 'themes', 'storage', 'dictionaries', 'branches', 'workflow-settings',
  'audit', 'agent-cli',
].map(page => [page, settingsNames[page]]);

export function settingsMenuMarkup(order, selected) {
  const labels = new Map(settingsMenu);
  const pages = new Set([...(order ?? []), ...labels.keys()]);
  return [...pages].filter(page => labels.has(page)).map(page => {
    const label = escape(labels.get(page));
    return '<li data-settings-page="' + escape(page) + '"><a class="nav-link' +
      (page === selected ? ' active" aria-current="page' : '') + '" href="' + escape(routeUrl(page)) + '">' +
      label + '</a></li>';
  }).join('');
}

export function accessHeading(models) {
  const title = settingsNames['agent-cli'];
  const subtitle = models ? '配置可用于标书制作的模型。API 密钥由服务器加密保存。' :
    '签发人按模块、操作和流程选择权限。每次调用均受账号当前权限和数据范围限制。';
  const actions = models ? '' : btn('下载本机连接器','id="agent-download"') +
    btn('签发令牌','id="agent-issue"','primary');
  const tab = (active, href, label) => '<a class="tab' + (active ? ' active" aria-current="page' : '') +
    '" href="' + href + '">' + label + '</a>';
  return head(title,subtitle,actions) + '<nav class="tabs" aria-label="' + title + '">' +
    tab(!models,'#agent-cli','智能体接入（MCP）') + tab(models,'#agent-cli?view=models','模型 API 接入') + '</nav>';
}

export function deleteSettingButton(kind, id, name, label = '删除') {
  return btn(label, 'data-action="delete-setting" data-kind="' + kind + '" data-id="' + escape(id) +
    '" data-name="' + escape(name) + '"', 'danger small');
}

export const softwareVersionLabel = ({ testMode, version }) => (testMode ? '测试版' : '正式版') + ' ' + version;

const themePreview = id => '<span class="theme-preview" aria-hidden="true" data-preset="' + escape(id) +
  '"><i></i><span><b></b><i></i></span></span>';

export async function themesPage() {
  const { presets, defaultTheme, publishedThemes } = await api('/admin/themes');
  const choices = presets.map(({ id, label }) =>
    '<label class="panel theme-preset">' + themePreview(id) + '<span class="theme-preset-label"><strong>' + escape(label) +
    '</strong><span class="theme-published"><input type="checkbox" name="publishedThemes" value="' + escape(id) +
    '"' + (publishedThemes.includes(id) ? ' checked' : '') + ' aria-label="发布' + escape(label) + '">发布</span></span></label>').join('');
  const options = presets.map(({ id, label }) => '<option value="' + escape(id) + '"' +
    (id === defaultTheme ? ' selected' : '') + (publishedThemes.includes(id) ? '' : ' disabled') +
    '>' + escape(label) + '</option>').join('');
  return head(settingsNames.themes, '用户可从账号菜单切换已发布的主题。') +
    '<form id="theme-publication-form" class="stack"><div class="form-error"></div><div class="theme-grid">' + choices +
    '</div><section class="panel exchange-card">' + field('系统默认主题', '<select name="defaultTheme" required>' +
      options + '</select>') + '<div><button type="submit" class="btn primary">发布主题</button></div></section></form>';
}

export function themeChoices({ choices, defaultTheme, selectedTheme }) {
  const defaultLabel = choices.find(({ id }) => id === defaultTheme)?.label ?? '';
  const radio = (id, label, checked) => '<label class="theme-option' + (id ? '' : ' theme-option-system') +
    '"><input type="radio" name="themeId" value="' + escape(id) + '"' + (checked ? ' checked' : '') +
    '><span class="theme-option-name">' + escape(label) + '</span>' + (id ? themePreview(id) : '') + '</label>';
  return '<fieldset class="theme-options" aria-label="主题">' + radio('', '跟随系统（' + defaultLabel + '）',
    selectedTheme === null) + choices.map(({ id, label }) => radio(id, label, selectedTheme === id)).join('') +
    '</fieldset>';
}

export async function versionMaintenancePage(view) {
  const current = ['backup','desktop'].includes(view) ? view : 'settings';
  const action = current === 'backup' ? btn('刷新状态', 'data-action="refresh-backup"') :
    current === 'settings' ? linkBtn('打开下载页', '/android') : '';
  const heading = head(settingsNames.settings, '', action) +
    '<nav class="tabs" aria-label="系统版本维护">' +
    [['settings', '安卓发布'], ['desktop', '电脑端更新'], ['backup', settingsNames.backup]].map(([key, label]) =>
      '<a class="tab' + (key === current ? ' active" aria-current="page' : '') +
      '" href="' + routeUrl('settings', key === 'settings' ? {} : { view:key }) + '">' + label + '</a>').join('') + '</nav>';
  const content = current === 'backup' ? await backupPage() : current === 'desktop' ? await desktopPage() : await releasePage();
  return heading + '<div class="stack maintenance">' + content + '</div>';
}

async function desktopPage() {
  const {items} = await api('/admin/desktop-releases');
  return panel('电脑端更新记录', table([
    ['版本', row => ordinary(row.version)],
    ['更新时间（北京）', row => time(row.publishedAt) + (row.backfilled ? '<small>（构建时间）</small>' : '')],
    ['更新说明', row => '<span class="prewrap">' + escape(row.notes) + '</span>'],
    ['状态', row => row.current ? '<strong>当前版本</strong>' : '历史版本'],
  ], items, '暂无电脑端更新记录'));
}

async function releasePage() {
  const [release, { items }] = await Promise.all([api('/software-version'), api('/admin/android-releases')]);
  return '<form id="android-release-form" class="panel maintenance-form"><section class="row-item"><div><label for="test-software-mode">测试版软件</label>' +
    '<p class="secondary" id="software-version-status" role="status">' + escape(softwareVersionLabel(release)) +
    '</p></div><input type="checkbox" class="software-switch" id="test-software-mode" role="switch" ' +
    'aria-describedby="software-version-status"' + (release.testMode ? ' checked' : '') + '></section>' +
    '<div class="exchange-card"><h2>发布安卓版本</h2><div class="form-error"></div>' +
    field('签名 APK', '<input type="file" name="file" accept=".apk,application/vnd.android.package-archive" required aria-describedby="apk-help">') +
    field('发布说明', '<textarea name="notes" rows="2" maxlength="1000" required></textarea>') +
    '<small id="apk-help">支持 20 MB 以内的正式签名 APK。发布后，登录页二维码将提供该版本。</small>' +
    '<div class="button-group"><button type="submit" class="btn primary">发布版本</button></div></div></form>' +
    panel('安卓发布记录', table([
      ['版本', release => ordinary(release.versionName)], ['版本编号', release => ordinary(release.versionCode)],
      ['发布时间', release => time(release.publishedAt)], ['说明', release => '<span class="prewrap">' + escape(release.notes) + '</span>'],
      ['状态', release => release.versionCode === items[0].versionCode ? '当前版本' : '历史版本'],
    ], items, '暂无已发布版本'));
}

const storageNames = { contractDirectory: '合同存储', invoiceDirectory: '发票存储', projectDirectory: '项目资料存储', tenderDirectory: '标书存储' };
const storageSize = bytes => bytes < 1024 ? bytes + ' B' : bytes < 1024 ** 2 ? (bytes / 1024).toFixed(1) + ' KB' :
  bytes >= 1024 ** 3 ? (bytes / 1024 ** 3).toFixed(1) + ' GB' : (bytes / 1024 ** 2).toFixed(1) + ' MB';

export async function storagePage() {
  const [settings, capacity] = await Promise.all([api('/admin/settings'), api('/admin/storage-capacity').catch(() => null)]);
  const { totalBytes, availableBytes } = capacity ?? {};
  const volume = totalBytes > 0 && Number.isFinite(availableBytes) ?
    '<p>剩余 ' + storageSize(availableBytes) + '（' + (availableBytes / totalBytes * 100).toFixed(1) + '%） · 总容量 ' + storageSize(totalBytes) + '</p>' +
    '<progress class="storage-progress" aria-label="系统存储剩余比例" max="' + totalBytes + '" value="' + availableBytes + '"></progress>' :
    '<p>暂时无法读取系统存储容量。</p>';
  return head(settingsNames.storage) + '<div class="stack">' +
    '<section class="panel exchange-card"><h2>系统存储</h2>' + volume + '</section>' +
    '<p id="storage-help" class="notice">请选择服务器上已挂载的目录。留空使用默认存储卷，设置仅影响新文件。标书定稿时保存 Word 和 PDF。共用默认卷的附件按业务统计文件大小。</p>' +
    Object.entries(storageNames).map(([key, label]) => {
      const directory = settings[key];
      const used = capacity?.usage?.[key];
      const metric = directory || key === 'tenderDirectory' ? '磁盘占用' : '文件大小';
      return '<form class="panel exchange-card" data-storage-field="' + key + '" data-previous-directory="' + escape(directory) + '">' +
        '<div class="storage-heading"><h2>' + label + '</h2><span>' + metric + '　<strong>' +
        (Number.isFinite(used) ? storageSize(used) : '暂不可用') + '</strong></span></div><div class="form-error"></div>' +
        field('保存目录', input(key, directory, 'aria-describedby="storage-help" placeholder="浏览或填写服务器上的绝对路径"')) +
        '<div class="button-group">' + btn('浏览主机目录', 'data-action="browse-storage"', '', 'folder') +
        '<button class="btn primary" type="submit">保存目录</button>' +
        (directory ? deleteSettingButton('storage', key, directory, '删除目录配置') : '<span class="secondary">当前使用默认存储卷</span>') +
        '</div></form>';
    }).join('') + '</div>';
}

async function backupPage() {
  const config = await api('/admin/backup');
  const result = {running:'执行中',success:'成功',failed:'失败',interrupted:'中断'}[config.lastResult] || '尚未执行';
  return '<form id="backup-form" class="panel maintenance-form"><section class="row-item">' +
    '<div><label for="backup-enabled">自动备份</label><p class="secondary">数据库和附件 · 每日执行</p></div>' +
    select('enabled',[{id:'true',label:'启用'},{id:'false',label:'关闭'}],String(config.enabled),undefined,'id="backup-enabled"') +
    '</section><div class="exchange-card"><h2>备份计划</h2><div class="form-error"></div>' +
    field('每日执行时间（北京时间）',input('time',config.time,'type="time" step="60" required')) +
    field('备份目录',input('directory',config.directory,'placeholder="选择部署主机上的已有目录"')) +
    '<small>备份时平台会短暂停止服务，请选择业务低峰期。</small>' +
    '<div class="button-group">'+btn('浏览主机目录','data-action="browse-storage"','','folder') +
    '<button class="btn primary" type="submit">保存设置</button></div></div></form>' +
    panel('执行状态','<div class="panel-body"><p>任务进程　'+(config.workerOnline ? '在线' : '未检测到，请检查主机备份服务')+'</p>' +
      '<p>下次备份　'+(config.nextRunAt ? escape(time(config.nextRunAt)) : '未安排')+'</p>' +
      '<p>最近一次　'+result+(config.lastStartedAt ? ' · 开始于 '+escape(time(config.lastStartedAt)) : '') +
      (config.lastFinishedAt ? ' · 结束于 '+escape(time(config.lastFinishedAt)) : '')+'</p>' +
      (config.lastMessage ? '<p class="prewrap">'+escape(config.lastMessage)+'</p>' : '')+'</div>');
}

export function directoryList({ path, parent, items, truncated, root }) {
  const open = (label, target, glyph) => btn(label, 'data-directory="' + escape(target) + '"', 'small', glyph);
  const links = items.map(name => {
    const full = (path === '/' ? '' : path) + '/' + name;
    return '<div class="row-item"><button type="button" class="btn text" data-directory="' + escape(full) + '">' +
      icon('folder') + '<span class="prewrap">' + escape(name) + '</span></button></div>';
  }).join('');
  return '<p class="notice">当前目录　' + escape(path) + '</p><div class="toolbar">' +
    (parent && parent !== path ? open('上一级', parent) : '') + open('主目录', '', 'folder') +
    (root || path === '/' ? '' : open('根目录 /', '/', 'folder')) + '</div>' +
    (links ? '<div class="panel rows">' + links + '</div>' : '<p class="empty">没有可浏览的子目录</p>') +
    (truncated ? '<p class="notice">此目录仅显示部分子目录。也可以直接输入完整路径。</p>' : '');
}

const categories = { sectors: '业务板块', contract_types: '合同类型', receipt_types: '收付款类型', contractors: '总包单位',
  tender_platforms: '投标平台', tender_computers: '投标电脑', company_certificate_types:'公司资质资料类型',
  organization_types: '组织类型', position_names: '岗位', job_grades: '职级' };
const organizationStructures = { company: '分/子公司', branch_department: '分/子部门', group_department: '集团部门' };
export const contractRuleNames = { upstream: '对上合同', downstream: '对下合同' };
export async function dictionariesPage(filters) {
  const sections = { ...categories, contractors: '总包字典', suppliers: '供应商字典' };
  const category = Object.hasOwn(sections, filters.category) ? filters.category : 'sectors';
  const suppliers = category === 'suppliers';
  const editAction = suppliers ? 'edit-supplier-catalog' : 'edit-dictionary';
  const deleteKind = suppliers ? 'supplier-catalog' : category === 'sectors' ? 'dictionaries' : category.replaceAll('_', '-');
  const { items } = await api(suppliers ? '/supplier-catalog' : '/admin/dictionaries');
  const rows = suppliers ? items : items.filter(item => item.category === category);
  const meta = (label, value, style = '') => [label, item => '<span class="dictionary-cell-label" aria-hidden="true">' +
    escape(label) + '</span>' + ordinary(value(item)), style];
  const columns = [
    meta('编码', item => item.code, 'dictionary-code'),
    [suppliers ? '供应商名称' : '显示名称', item => ordinary(suppliers ? item.name : item.label), 'dictionary-name'],
    ...(suppliers ? [meta('统一社会信用代码', item => item.creditCode, 'dictionary-credit'),
      meta('联系人', item => item.contact), meta('联系电话', item => item.phone)]
      : [meta('排序', item => item.sortOrder, 'dictionary-sort')]),
    ...(category === 'contract_types' ? [meta('核算规则', item => contractRuleNames[item.contractKind])] : []),
    ...(category === 'organization_types' ? [meta('适用层级', item => item.code === 'branch_department' ?
      '随上级组织' : organizationStructures[item.organizationStructure] ?? '随上级组织')] : []),
    ['状态', item => '<span class="badge ' + (item.active ? 'active">启用' : 'returned">停用') + '</span>', 'dictionary-status'],
    ['操作', item => '<div class="button-group">' +
      btn('编辑', 'data-action="' + editAction + '" data-id="' + Number(item.id) + '"', 'text small') +
      deleteSettingButton(deleteKind, item.id, suppliers ? item.name : item.label) +
      '</div>', 'dictionary-actions'],
  ];
  const navigation = '<nav class="panel dictionary-nav" aria-label="字典分类">' + Object.entries(sections).map(([key, name]) =>
    '<a class="dictionary-nav-link" href="' + escape(routeUrl('dictionaries', { category: key })) + '"' +
    (key === category ? ' aria-current="page"' : '') + '>' + escape(name) + '</a>').join('') + '</nav>';
  const add = btn('新增' + (suppliers ? '供应商' : categories[category]),
    'data-action="' + editAction + '" data-category="' + category + '"', 'primary small', 'add');
  return '<section class="dictionary-workspace">' + head(settingsNames.dictionaries) +
    '<div class="dictionary-layout">' + navigation + panel(sections[category], table(columns, rows, '暂无字典项'), add) +
    '</div></section>';
}

export async function dictionaryEditor(id, category = 'sectors') {
  const item = id ? (await api('/admin/dictionaries')).items.find(row => row.id === Number(id)) :
    { category, label: '', code: '', sortOrder: 0, active: true };
  if (!item) throw new Error('该字典项已不可用');
  const autoCode = ['receipt_types', 'contractors', 'tender_platforms', 'tender_computers', 'company_certificate_types', 'position_names', 'job_grades'].includes(item.category);
  const codeAttributes = id ? 'readonly' : autoCode ? 'readonly placeholder="保存后自动生成"' :
    'required maxlength="40" pattern="[A-Za-z0-9][A-Za-z0-9_\\-]{0,39}" title="首位为英文字母或数字，可包含下划线和短横线"';
  const body = field('编码', input('code', item.code, codeAttributes)) +
    field(item.category === 'contractors' ? '单位名称' : '显示名称', input('label', item.label,
      'maxlength="' + ({ position_names: 120, job_grades: 80 }[item.category] ?? 100) + '" required')) +
    (item.category === 'contract_types' ?
      field('核算规则', select('contractKind', list(contractRuleNames), item.contractKind,
        '请选择核算规则', id ? 'disabled' : 'required')) : '') +
    field('排序', input('sortOrder', item.sortOrder, 'type="number" step="1" min="0" max="99999" required')) +
    field('状态', select('active', [{ id: 'true', label: '启用' }, { id: 'false', label: '停用' }], String(item.active)));
  return { item, title: (id ? '编辑' : '新增') + categories[item.category], body: '<div class="form-grid">' + body + '</div>' };
}
