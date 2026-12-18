import { bindGroupNews } from './group-news.js?v=weather-108';
import {bindSidebarOrder,refreshSidebarOrder} from './sidebar-order.js?v=sidebar-motion-1';
import {bindSidebar} from './sidebar.js?v=phone-layout-1';
import { tenderProjectsPage, bindTenderProjects } from './tender-projects.js?v=multi-branch';
import { tenderLibraryPage, tenderProposalReviewPage, bindTenderLibrary, knowledgeGroups, knowledgeKind, knowledgePath } from './tender-library.js?v=bid-navigation';
import { bindContractSearch } from './contract-search.js?v=20261209-upstream-no-supplier';
import { avatarEditor, avatarMarkup, bindAvatarEditor } from './avatar.js?v=company-avatar-label';
import { mountChat, unmountChat, syncAppBadge } from './chat.js?v=work-badge-1';
import { branchAvatarSource, groupAvatarSource, organizationPage, organizationParents } from './organization.js?v=hide-organization-posts-tab';
import { similarSuppliers } from './suppliers.js?v=business-export';
import { api, choices, has, refreshOptions, session } from './client.js';
import { loadInbox, mailAction } from './personal-mail.js?v=mail-save';
import { personalProfileEditor, personalSpaceEditor, personalSpacePage, personalSpaceSections } from './personal-space.js?v=mail-save';
import { androidApp, bindBrowserQr, browserQrMarkup, browserQrToggle, scanLoginQr } from './qr-login.js?v=login-brand-layout';
import { branchDetail, canImportLedger, contractTypeOptions, dashboard, detailPage, excel, inputInvoices, ledgerMenuNames, ledgerMenuRoute, ledgerPage, reviewMenuItems as ledgerReviewMenuItems, reviewMenuNames, reviews, sectorOptions, supplierReportPage } from './pages.js?v=insights-unified';
import { contractRuleNames, deleteSettingButton, dictionariesPage, dictionaryEditor, directoryList, settingsMenu, settingsMenuMarkup, settingsNames, softwareVersionLabel, storagePage, themeChoices, themesPage, versionMaintenancePage } from './settings.js?v=tender-storage';
import { bindTenderEditor, submitTender, submitTenderModel, tenderMenu, tenderModelsPage, tenderPage, tenderRoute } from './tenders.js?v=bid-names-1';
import {
  actionNames, badge, btn, chart, details, empty, errorBlock, escape, field, head, icon, input, passwordField,
  kinds, linkBtn, list, options, ordinary, pair, query, routeUrl, select, statusNames, table, time, today
} from './ui.js?v=trend-view';
import { bindWorkflowPermissionFields, grantedWorkflowNames, refreshWorkflowCatalog, requestMenuNames, workflowApplicationsPage, workflowInboxPage, workflowPermissionFields, workflowReviewMenuItems, workflowReviewNames, workflowDataPage, workflowMessagePage } from './workflows.js?v=workflow-initiator-link';
import { workflowManagementPage } from './workflow-management.js?v=workflow-initiator-link';
import { workflowPresets } from './workflow-presets.js';
import { completedReviewsPage, pendingReviewsPage } from './review-inbox.js?v=personal-reviews';

const app = document.querySelector('#app');
if (androidApp) {
  const sheet = document.createElement('link');
  sheet.rel = 'stylesheet';
  sheet.href = '/phone.css?v=1';
  document.head.append(sheet);
}
const dialog = document.querySelector('#dialog');
const toast = document.querySelector('#toast');
let routeRequest = 0;
let stopChart;
let toastTimer;
let passwordReminderTimer;
let stopBrowserQr;
let workflowAccessRequest;
let workflowEvents;
const passwordRule = '至少 8 位，包含大写字母、小写字母、数字、特殊符号中的至少三种。';
const passwordReminderWindow = 3 * 24 * 60 * 60 * 1000;
const expandedMenus = new Map();
let sidebarView;
const chatScopes = { group: '集团群', branch: '分公司群' };
const chatLevels = [{ id: 'none', label: '无权限' }, { id: 'read', label: '仅查看' }, { id: 'write', label: '查看与发言' }];
const accountRoleGroups = [
  ['系统与数据权限', ['admin', 'group_viewer', 'branch_viewer', 'business_export', 'news_publisher']],
  ['台账删除', ['project_delete','contract_delete','invoice_delete','payment_delete']],
  ['项目与合同', ['project', 'manager']],
  ['财务', ['finance_entry', 'finance_review']],
  ['投标管理', ['tender_project', 'tender_review', 'tender', 'tender_maker', 'tender_library', 'tender_sensitive']],
  ['流程审批', ['workflow_manager']],
  ['组织管理', ['org_company_admin', 'org_department_admin']],
];

const names = {
  'personal-space': '个人空间',
  approvals: '流程申请',
  'workflow-messages': '流程消息',
  'workflow-inbox': '待我审批',
  'input-invoices':'供应商进项发票', 'supplier-report': '供应商统计', dashboard: '经营总览', reviews: '待我复核', excel: '数据导入', tenders: '投标管理',
  ...settingsNames,
  ...Object.fromEntries(Object.entries(kinds).map(([key, value]) => [key, value.label])),
  payments: '款项台账'
};

const applicationLabels = {
  payment: '借/付款申请',
  reimbursement: '报销申请',
  procurement: '采购申请',
  seal: '用印申请',
  leave: '请假申请',
  resignation: '离职申请',
};
const applicationLabel = (kind, name) => workflowPresets[kind]?.name === name ? applicationLabels[kind] ?? name : name;
const applicationMenuNames = () => Object.fromEntries(
  Object.entries(requestMenuNames(true)).map(([kind, name]) => [kind, applicationLabel(kind, name)]));
const applicationMenuItems = () => grantedWorkflowNames(session.user, 'apply').map(([kind, name]) => [kind, applicationLabel(kind, name)]);

const platformName = '某某集团OA办公管理平台';
const loginModeKey = 'moumou.login-mode';
const brandLockup = '<span class="brand-lockup"><img src="/brand.svg" alt="某某集团"></span>';
const groupName = () => session.options.organization?.name ?? '某某集团';
const logo = url => '<a class="brand" href="' + url + '" aria-label="' + platformName + '">' +
  brandLockup + '<small>OA办公管理平台</small></a>';

const tenderViews = () => Object.entries(tenderMenu).filter(([key]) => has({ dashboard:'tender.write',projects:'tender.project', ai:'tender.write', library:'tender.library' }[key]) || (key==='ai' && has('tender.project')));
const canDiagnoseMessages = () => has('system.admin') && Number(navigator.userAgent.match(/MoumouAndroid\/(\d+)/)?.[1]) >= 8;
const diagnosticsUrl = '/android/message-diagnostics';
const workflowReviews = () => workflowReviewMenuItems(session.user);
const proposalReviewName = '外部补件入库审核';
const reviewKinds = () => [...ledgerReviewMenuItems(),
  ...(has('tender.library') ? [['library-proposals', proposalReviewName]] : [])];
const reviewMenuItems = () => reviewKinds().length ? [['pending','待复核'],['reviewed','已复核']] : [];
const approvalMenuItems = () => workflowReviews().length
  ? [['workflow', '流程待办'], ['workflow-processed', '我已处理']] : [];
const canManageOrganization = () => has('system.admin') || has('organization.company') || has('organization.department');
const landing = () => (has('business.read') || has('news.publish')) ? 'dashboard' : tenderViews().length ? 'tenders' :
  approvalMenuItems().length ? 'workflow-inbox' : reviewMenuItems().length ? 'reviews' :
  applicationMenuItems().length ? 'approvals' :
    canManageOrganization() && !has('system.admin') ? 'branches' : 'settings';

function route() {
  const split = location.hash.slice(1).split('?');
  const [page, id] = split[0].split('/');
  return { page: page || landing(), id, params: Object.fromEntries(new URLSearchParams(split[1])) };
}

function flash(message) {
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3300);
}

function navigate(path) {
  const hash = '#' + path;
  if (location.hash === hash) void render();
  else location.hash = hash;
}

function knowledgeNav(selectedKind) {
  function branch(key,label,active,body) {
    const id=key+'-submenu';
    const expanded=expandedMenus.get(key) ?? active;
    return '<li><button type="button" class="nav-link nav-toggle'+(active ? ' current' : '')+
      '" data-action="toggle-ledger-menu" data-kind="'+key+'" aria-controls="'+id+'" aria-expanded="'+expanded+'">'+
      escape(label)+'<span class="nav-chevron">'+icon('right')+'</span></button>'+
      '<ul id="'+id+'" class="nav-submenu knowledge-submenu"'+(expanded ? '' : ' hidden')+'>'+body+'</ul></li>';
  }
  return branch('knowledge',tenderMenu.library,Boolean(knowledgePath(selectedKind)),knowledgeGroups.map(group=>
    '<li><a class="nav-link'+(Object.hasOwn(group.items,selectedKind) ? ' active" aria-current="page' : '')+'" href="'+
      escape(tenderRoute('library','',{kind:Object.keys(group.items)[0]}))+'">'+escape(group.name)+'</a></li>').join(''));
}

// Sidebar artwork uses the theme's text colour, including in compact mode.
const menuArt = {
  dashboard: ['M13 2.5V11h8.5A9 9 0 0 0 13 2.5Z','M9 3.5A9 9 0 1 0 20.5 15H9ZM13 2.5V11h8.5A9 9 0 0 0 13 2.5Z'],
  'workflow-inbox': ['M5 9h14v10H5Z','M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 3h6a1 1 0 0 1 1 1v3H8V4a1 1 0 0 1 1-1ZM8 14l2.6 2.6L16 11'],
  reviews: ['M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0','M18.5 10.5a8 8 0 1 1-16 0 8 8 0 1 1 16 0Zm-2.2 5.8 5 5M7 10.5l2.4 2.4 4.6-5'],
  approvals: ['M3 10 21 3 9 14Z','M3 10 21 3l-7 18-4-7ZM10 14 21 3M4 16l-1 1m4 1-3 3'],
  tenders: ['M13 13a4 4 0 1 0 8 0 4 4 0 1 0-8 0','M10 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v1M7 7h6M7 11h2m12 2a4 4 0 1 1-8 0 4 4 0 1 1 8 0Zm-7 3v5l3-1.8 3 1.8v-5'],
  projects: ['M3 9h18v10H3Z','M2 9V6a2 2 0 0 1 2-2h5l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2ZM2 10h20M7 14h6'],
  contracts: ['M10 20l1-4 8-8 3 3-8 8Z','M7 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v1M7 8h5m-5 4h3m0 9 1-4 8-8 3 3-8 8Zm7-10 3 3'],
  invoices: ['M4 4h16v6H4Z','M4 21V3l4 2 4-2 4 2 4-2v18l-4-2-4 2-4-2ZM9 8l3 3 3-3m-6 3h6m-6 3h6m-3-3v5'],
  payments: ['M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0','M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM8 10h8l-3-3m3 7H8l3 3'],
  excel: ['M9 4h11v16H9Z','M8 7V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-2M2 12h13m-4-4 4 4-4 4'],
  settings: ['M12 2 21 7v10l-9 5-9-5V7Z','M12 2 21 7v10l-9 5-9-5V7Zm3.5 10a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0']
};

function menuIcon(key, fallback) {
  if (!Object.hasOwn(menuArt,key)) return icon(fallback);
  const [shade, lines] = menuArt[key];
  return '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" opacity=".10" d="'+shade+'"/>'+
    '<path fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" d="'+lines+'"/></svg>';
}

function navGroup(title, items, current, selectedCategory) {
  return items.length ? '<section class="nav-section"><h2>' + escape(title) + '</h2><nav aria-label="' + escape(title) + '">' +
    items.map(([key, glyph]) => {
      const start='<div data-nav-item="'+escape(key)+'">';
      const active = key === current;
      const activeCategory = key === 'workflow-inbox' && selectedCategory !== 'workflow-processed' ? 'workflow' :
        key === 'reviews' && selectedCategory !== 'reviewed' ? 'pending' : selectedCategory;
      const linkName = key === 'settings' ? '系统设置' : names[key];
      const children = key === 'settings' ? settingsMenu : key === 'reviews' ? reviewMenuItems() :
        key === 'workflow-inbox' ? approvalMenuItems() : key === 'tenders' ? tenderViews() :
        key === 'approvals' ? applicationMenuItems() : Object.entries(ledgerMenuNames[key] ?? {});
      if (!children.length) return start+'<a class="nav-link' + (active ? ' active" aria-current="page' : '') + '" href="#' + key + '">' +
        menuIcon(key, glyph) + '<span class="nav-name">' + escape(names[key]) + '</span></a></div>';
      const expanded = (key === 'settings' && active) || (expandedMenus.get(key) ?? active);
      const menuId = key + '-submenu';
      return start+'<button type="button" class="nav-link nav-toggle' + (active ? ' current' : '') +
        '" data-action="toggle-ledger-menu" data-kind="' + key + '" aria-controls="' + menuId + '" aria-expanded="' + expanded + '">' +
        menuIcon(key, glyph) + '<span class="nav-name">' + escape(linkName) + '</span><span class="nav-chevron">' + icon('right') + '</span></button>' +
        '<ul id="' + menuId + '" class="nav-submenu" aria-label="' + escape(linkName) + (key === 'settings' ? '子菜单' : '分类') + '"' + (expanded ? '' : ' hidden') + '>' +
        (key === 'settings' ? settingsMenuMarkup(session.options.settingsMenuOrder, selectedCategory) : children.map(([category, label]) =>
          key==='tenders' && category==='library' ? knowledgeNav(active ? selectedCategory : '') : '<li><a class="nav-link' + (active && category === activeCategory ? ' active" aria-current="page' : '') + '" href="' +
          escape(['reviews', 'workflow-inbox', 'approvals'].includes(key) ? routeUrl(key, { category }) : key === 'tenders' ? tenderRoute(category) :
            ledgerMenuRoute(key, category)) + '">' + escape(label) + '</a></li>') .join('')) + '</ul></div>';
    }).join('') + '</nav></section>' : '';
}

const personalAvatarSource = (person, version = person.avatarVersion) => person.hasAvatar ? '/api/avatar' + query({ v: version }) : '';

function workbenchNavigation(current, category) {
  const workbench = (has('business.read') || has('news.publish')) ? [['dashboard', 'grid']] : [];
  if (approvalMenuItems().length) workbench.push(['workflow-inbox', 'check']);
  if (reviewMenuItems().length) workbench.push(['reviews', 'history']);
  if (applicationMenuItems().length) workbench.push(['approvals', 'out']);
  if (tenderViews().length) workbench.push(['tenders', 'building']);
  return navGroup('工作台', workbench, current, category);
}

function shell(current, content, category) {
  const actor = session.user;
  const business = has('business.read');
  const businessNav = business ? Object.entries(kinds).filter(([key]) => key !== 'changes').map(([key, value]) => [key, value.icon]) : [];
  if (canImportLedger()) businessNav.push(['excel', 'swap']);
  const securityNav = has('system.admin') ? [['settings', 'settings']] : [
    ...(canManageOrganization() ? [['branches', 'building'], ['audit', 'history']] : []),
    ...(has('workflow.manage') ? [['workflow-settings', 'check']] : []),
  ];
  const settingsActive = has('system.admin') && Object.hasOwn(settingsNames, current);
  const businessPage = ['supplier-report','changes'].includes(current) ? 'contracts' : current === 'input-invoices' ? 'invoices' : current;
  const selectedCategory = current === 'input-invoices' ? 'downstream' : category;
  const labels = { reviews: { ...reviewMenuNames, pending:'待复核', reviewed:'已复核', 'library-proposals': proposalReviewName }, 'workflow-inbox': { workflow: '流程待办',
    'workflow-processed': '我已处理', ...workflowReviewNames() },
    approvals: applicationMenuNames(), tenders: tenderMenu }[current] ?? ledgerMenuNames[businessPage];
  const knowledgeTrail=current==='tenders' ? knowledgePath(selectedCategory) : null;
  const subpage=knowledgeTrail?.at(-1) || (labels && Object.hasOwn(labels,selectedCategory) ? labels[selectedCategory] : '');
  return '<div class="shell"><aside class="sidebar" id="sidebar">' + logo('#' + landing()) +
    '<button class="nav-collapse" type="button" aria-controls="sidebar">' + icon('right') + '</button>' +
    '<div class="nav-indicator" aria-hidden="true"></div><div data-nav-groups><div data-workbench-navigation data-page="' + escape(current) + '" data-category="' + escape(selectedCategory) + '">' +
    workbenchNavigation(current, selectedCategory) + '</div>' +
    navGroup('业务台账', businessNav, businessPage, selectedCategory) +
    navGroup('系统管理', securityNav, settingsActive ? 'settings' : current, current) +
    '</div><div class="sidebar-bottom"><div class="sidebar-footnote">' + escape(actor.organizationBranchName || groupName()) + '</div></div></aside>' +
    '<div class="nav-resizer" tabindex="0" role="separator" aria-label="侧边栏宽度" aria-orientation="vertical" aria-controls="sidebar" title="拖动或按左右键调整宽度，双击恢复默认"></div>' +
    '<div class="workspace"><header class="topbar"><div class="crumb">' +
    btn('菜单', 'data-action="menu" aria-controls="sidebar"', 'mobile-toggle small', 'menu') + '<span class="crumb-label">' + platformName + '</span>' +
    icon('right') + (has('system.admin') && current !== 'settings' && Object.hasOwn(settingsNames, current) ?
      '<a href="#settings">系统设置</a>' + icon('right') : '') +
    (subpage ? '<span>' + escape(names[businessPage]) + '</span>' + icon('right') : '') +
    (knowledgeTrail ? '<span>'+escape(tenderMenu.library)+'</span>'+icon('right')+'<span>'+escape(knowledgeTrail[0])+'</span>'+icon('right') : '') + '<strong>' + escape(subpage || names[current] || '工作台') + '</strong></div>' +
    '<div class="topbar-actions">' +
    '<details class="account"><summary aria-label="账号菜单">' + avatarMarkup(actor.name || actor.username, personalAvatarSource(actor)) +
    '<span class="account-name">' + escape(actor.name) + '</span>' + icon('down') + '</summary><div class="account-menu">' +
    btn('个人空间', 'data-action="personal-space"', '', 'folder') +
    (androidApp ? btn('扫码登录', 'data-action="scan-login-qr"', '', 'search') : '') +
    btn('切换主题', 'data-action="theme"', '', 'palette') + btn('修改密码', 'data-action="password"', '', 'lock') +
    (canDiagnoseMessages() ? linkBtn('消息诊断', diagnosticsUrl, '', 'check') : '') +
    linkBtn('帮助', '/help/guide.html', '', 'file') +
    btn('退出登录', 'data-action="logout"', '', 'logout') + '</div></details></div></header>' +
    '<main class="content" id="main"><section class="password-expiry-reminder" aria-label="密码有效期提醒" hidden>' +
    '<p role="status"></p>' + btn('修改密码', 'data-action="password"', 'small', 'lock') + '</section>' +
    content + '</main></div></div>';
}

function updatePasswordReminder() {
  clearTimeout(passwordReminderTimer);
  const reminder = app.querySelector('.password-expiry-reminder');
  const expiry = Date.parse(session.user?.passwordExpiresAt);
  if (!reminder || !Number.isFinite(expiry)) return;
  const remaining = expiry - Date.now();
  if (remaining > passwordReminderWindow) {
    passwordReminderTimer = setTimeout(updatePasswordReminder, Math.min(remaining - passwordReminderWindow, 12 * 60 * 60 * 1000));
    return;
  }
  reminder.hidden = false;
  reminder.querySelector('p').textContent = remaining > 0
    ? '密码将于 ' + time(expiry) + '（北京时间）到期，请及时修改。'
    : '密码已到期，请联系管理员重置密码。';
  reminder.querySelector('button').hidden = remaining <= 0;
  if (remaining > 0) passwordReminderTimer = setTimeout(updatePasswordReminder, remaining);
}

// Derive shortcuts from the permitted menu, including the first accessible child route.
function syncPhoneTabs() {
  const tabs = app.querySelector('.phone-tabs');
  if (!tabs) return;
  const shortcuts = {dashboard:'总览', 'workflow-inbox':'审批', reviews:'复核', approvals:'申请',
    projects:'项目', tenders:'投标', contracts:'合同', settings:'设置'};
  const links = [];
  let selected = false;
  for (const [key,label] of Object.entries(shortcuts)) {
    const group = app.querySelector('#sidebar [data-nav-item="' + key + '"]');
    const link = group?.querySelector('a[href]');
    if (!link) continue;
    const active = group.querySelector('.active,.current');
    if (active) selected = true;
    links.push('<a href="' + escape(link.getAttribute('href')) + '"' +
      (active ? ' aria-current="location"' : '') + '>' + menuIcon(key) + label + '</a>');
    if (links.length === 4) break;
  }
  tabs.innerHTML = links.join('') + '<button type="button" data-action="menu" aria-controls="sidebar" aria-expanded="' + Boolean(app.querySelector('.sidebar.open')) + '"' +
    (selected ? '' : ' aria-current="location"') + '>' + icon('grid') + '全部</button>';
}

function setupPhone() {
  const workspace = app.querySelector('.workspace');
  const bar = app.querySelector('#sidebar');
  workspace.dataset.route = location.hash;
  workspace.insertAdjacentHTML('beforeend','<nav class="phone-tabs" aria-label="快捷导航"></nav>');
  bar.insertAdjacentHTML('afterend','<button class="phone-shade" type="button" aria-label="关闭菜单" data-action="menu"></button>');
  bar.insertAdjacentHTML('afterbegin',btn('关闭','data-action="menu"','phone-close','close'));
  bar.onkeydown = event => {
    if (event.key === 'Escape' && bar.classList.contains('open')) bar.querySelector('.phone-close').click();
  };
  const title = workspace.querySelector('.title-row h1');
  if (title && title.textContent === workspace.querySelector('.crumb strong').textContent)
    title.parentElement.classList.add('phone-repeat');
  for (const form of workspace.querySelectorAll('form.filters[data-filter], form.filters[data-workflow-filter]')) {
    const count = [...form.elements].filter(el => el.name && el.type !== 'hidden' && el.value).length;
    const box = document.createElement('details');
    box.className = 'phone-filter';
    box.innerHTML = '<summary>' + icon('filter') + '筛选' + (count ? ' · ' + count : '') +
      '<span>' + (form.querySelector('input[type="search"]') ? '搜索与条件' : '范围与日期') + '</span>' + icon('down') + '</summary>';
    form.before(box);
    box.append(form);
  }
  syncPhoneTabs();
}

function renderShell(page, content, category) {
  stopBrowserQr?.();
  const previous = sidebarView?.destroy();
  const lastRoute = app.querySelector('.workspace')?.dataset.route;
  const sidebarScroll = app.querySelector('#sidebar')?.scrollTop ?? 0;
  app.innerHTML = shell(page, content, category);
  const settingsSubmenu = app.querySelector('#settings-submenu');
  bindSidebarOrder(app.querySelector('#sidebar'),flash);
  sidebarView = bindSidebar(app.querySelector('#sidebar'),session.user.id,expandedMenus,previous);
  app.querySelector('#sidebar').scrollTop=sidebarScroll;
  const settingLink = settingsSubmenu?.querySelector('[aria-current="page"]');
  if (settingLink?.getClientRects().length) {
    const sidebar = settingLink.closest('#sidebar');
    sidebar.scrollTop = sidebarScroll;
    const viewport = sidebar.getBoundingClientRect();
    const item = settingLink.getBoundingClientRect();
    if (item.top < viewport.top) sidebar.scrollTop += item.top - viewport.top;
    else if (item.bottom > viewport.bottom) sidebar.scrollTop += item.bottom - viewport.bottom;
  }
  sidebarView.sync();
  if (androidApp) {
    setupPhone();
    if (lastRoute !== location.hash) window.scrollTo(0,0);
  }
  updatePasswordReminder();
  syncWorkNotifications();
  watchWorkflowChanges();
}

function syncWorkNotifications() {
  const topbar = app.querySelector('.topbar-actions');
  if (!topbar) return;
  let slot = topbar.querySelector('.chat-slot');
  const canChat = Object.values(session.user.chatAccess ?? {}).some(level => level === 'read' || level === 'write');
  if (!canChat && !approvalMenuItems().length && !reviewMenuItems().length && !applicationMenuItems().length) {
    unmountChat();
    syncAppBadge(null);
    slot?.remove();
    return;
  }
  if (!slot) {
    slot = document.createElement('div');
    slot.className = 'chat-slot';
    topbar.prepend(slot);
  }
  mountChat(slot,session.user,[
    ...workflowReviews().filter(([id]) => id !== 'workflow')
      .map(([id,label]) => [id,label,routeUrl('workflow-inbox',{category:id})]),
    ...reviewKinds().map(([id,label]) => [id,label,routeUrl('reviews',{category:id})]),
    ['workflow-messages','流程消息','#workflow-messages'],
  ]);
  const menu = slot.querySelector('#notification-menu');
  if (androidApp && menu) {
    const quiet = slot.querySelector('.notification-quiet');
    if (quiet && !menu.contains(quiet)) menu.append(quiet);
  }
  if (!canDiagnoseMessages()) {
    menu?.querySelector('[data-diagnostics]')?.remove();
  } else if (menu && !menu.querySelector('[data-diagnostics]')) {
    menu.insertAdjacentHTML('afterbegin', '<a class="notification-row" data-diagnostics href="' + diagnosticsUrl +
      '"><span>消息诊断</span><span>检测通知和角标 ›</span></a>');
  }
}

function bindLoginMode(shell) {
  const button = shell.querySelector('[data-login-theme-toggle]');
  let saved;
  try { saved = localStorage.getItem(loginModeKey); } catch {}
  const systemMode = matchMedia('(prefers-color-scheme: dark)').matches ? 'night' : 'day';
  function apply(mode) {
    shell.dataset.loginMode = mode;
    const dark = mode === 'night';
    const label = dark ? '切换到日间模式' : '切换到夜间模式';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = icon(dark ? 'sun' : 'moon');
  }
  apply(saved === 'day' || saved === 'night' ? saved : systemMode);
  button.addEventListener('click', () => {
    const mode = shell.dataset.loginMode === 'night' ? 'day' : 'night';
    apply(mode);
    try { localStorage.setItem(loginModeKey, mode); } catch {}
  });
}

document.addEventListener('session-replaced', () => {
  ++routeRequest;
  stopChart?.();
  stopChart = undefined;
  closeLedgerPrompt?.();
  document.querySelectorAll('dialog[open]').forEach(item => item.close());
  session.user = null;
  session.options = { branches: [], sectors: [], roles: [] };
  expandedMenus.clear();
  history.replaceState(null, '', location.pathname);
  login();
});

let passwordSessionTimer;
function login(showError = session.exitReason || '') {
  clearInterval(passwordSessionTimer);
  clearTimeout(passwordReminderTimer);
  stopBrowserQr?.();
  workflowEvents?.close();
  workflowEvents = undefined;
  unmountChat();
  delete document.documentElement.dataset.theme;
  const change = Boolean(session.user?.mustChangePassword);
  if (change) passwordSessionTimer = setInterval(() => {
    if (!document.hidden) void api('/me').catch(() => {});
  }, 10000);
  const qrAvailable = !change && !androidApp;
  const androidDownload = qrAvailable ?
    '<a class="android-login-download" href="/android">' +
    '<span><strong>下载安卓 App</strong><small>点击下载</small></span></a>' : '';
  sidebarView?.destroy();
  sidebarView = undefined;
  app.innerHTML = '<div class="login-shell"><button type="button" class="login-theme-toggle" data-login-theme-toggle></button>' +
    '<div class="login-graphic" aria-hidden="true">' +
    '<div class="login-orbits"><i></i><i></i><i></i><i></i><i></i></div></div>' +
    '<section class="login-art" aria-labelledby="login-platform"><div class="brand">' + brandLockup + '</div>' +
    '<div class="login-intro"><h1 id="login-platform" aria-label="' + platformName +
    '"><span>某某集团</span><span>OA办公管理平台</span></h1><p>流程审批、协同办公、工作台与经营分析</p></div>' +
    '<p class="login-motto">协同办公，高效管理</p></section><main class="login-area">' +
    '<form class="login-form" aria-labelledby="login-heading" id="' + (change ? 'required-password' : 'login-form') + '">' +
    (qrAvailable ? browserQrToggle() : '') +
    '<header><h2 id="login-heading">' + (change ? '设置新密码' : '登录管理平台') + '</h2>' +
    (change ? '<p>首次登录或管理员重置密码后，请设置新密码。</p>' : '<p>请使用管理员分配的账号登录。</p>') + '</header>' +
    '<div class="form-error">' + (showError ? errorBlock(showError) : '') + '</div>' +
    (change ? passwordInputs() : field('账号', input('username', '', 'autocomplete="username" required maxlength="64"')) +
      passwordField('密码', 'password', 'autocomplete="current-password" required maxlength="128"')) +
    '<button type="submit" class="btn primary">' + (change ? '保存并进入' : '登录') + '</button>' +
    (change ? btn('退出登录', 'data-action="logout"', '', 'logout') : '') +
    androidDownload + '</form>' +
    (qrAvailable ? browserQrMarkup() : '') + '</main>' +
    '<footer class="login-footer"><span class="login-software-version" hidden></span>' +
    '</footer></div>';
  bindLoginMode(app.firstElementChild);
  syncAppBadge(null);
  if (!change && !androidApp && matchMedia('(min-width: 761px) and (pointer: fine) and (hover: hover)').matches) {
    app.querySelector('#login-form [name=username]').focus({ preventScroll: true });
  }
  const versionLabel = app.querySelector('.login-software-version');
  void api('/software-version').then(release => {
    versionLabel.textContent = softwareVersionLabel(release);
    versionLabel.hidden = false;
  }).catch(() => {});
  if (qrAvailable) stopBrowserQr = bindBrowserQr(app, async user => {
    session.exitReason = null;
    session.user = user;
    await refreshOptions();
    await render();
  });
}

function refreshWorkflowAccess() {
  const actor = session.user;
  if (!actor || actor.mustChangePassword) return Promise.resolve(false);
  workflowAccessRequest ??= api('/me').then(async current => {
    if (session.user !== actor) return false;
    const { workflowAccess, organizationActive } = current;
    if (JSON.stringify(actor.workflowAccess) === JSON.stringify(workflowAccess) && actor.organizationActive === organizationActive) return false;
    const kinds = new Set(Object.keys(requestMenuNames(true)));
    if ([...(workflowAccess?.apply ?? []), ...(workflowAccess?.approve ?? [])].some(kind => !kinds.has(kind))) {
      const { workflows } = await api('/options').catch(() => ({}));
      if (session.user !== actor) return false;
      if (workflows) session.options.workflows = workflows;
    }
    session.user = { ...actor, workflowAccess, organizationActive };
    return true;
  }).catch(() => false).finally(() => { workflowAccessRequest = undefined; });
  return workflowAccessRequest;
}

async function refreshWorkflowMenus() {
  if (await refreshWorkflowAccess()) syncWorkflowNavigation();
}

function syncWorkflowNavigation() {
  const navigation = app.querySelector('[data-workbench-navigation]');
  if (!navigation) return;
  const { page, category } = navigation.dataset;
  navigation.innerHTML = workbenchNavigation(page, category);
  refreshSidebarOrder(navigation.closest("#sidebar"));
  if (androidApp) syncPhoneTabs();
  app.querySelector('#sidebar .brand').href = '#' + landing();
  syncWorkNotifications();
}

async function syncWorkflowCatalog() {
  if (await refreshWorkflowCatalog().catch(() => false)) syncWorkflowNavigation();
}

function refreshLedgerView() {
  if (!dialog.open && session.user) void render();
}

function watchWorkflowChanges() {
  if (workflowEvents) return;
  workflowEvents = new EventSource('/api/workflows/catalog/events');
  workflowEvents.addEventListener('open', () => {
    void syncWorkflowCatalog();
    void refreshWorkflowMenus();
  });
  workflowEvents.addEventListener('session-replaced', () => void refreshWorkflowAccess());
  workflowEvents.addEventListener('error', () => {
    if (workflowEvents?.readyState === EventSource.CLOSED) void refreshWorkflowAccess();
  });
  workflowEvents.addEventListener('catalog-change', syncWorkflowCatalog);
  workflowEvents.addEventListener('ledger-deleted', () => {
    const { page } = route();
    if (!has('business.read') || !(Object.hasOwn(kinds,page) ||
      ['dashboard','reviews','input-invoices','supplier-report'].includes(page))) return;
    if (dialog.open) dialog.addEventListener('close', refreshLedgerView, {once:true});
    else refreshLedgerView();
  });
  workflowEvents.addEventListener('access-change', async () => {
    await workflowAccessRequest;
    await refreshWorkflowMenus();
  });
}

async function render({ checkWorkflowAccess = false } = {}) {
  closeLedgerPrompt?.();
  const sequence = ++routeRequest;
  if (checkWorkflowAccess) await refreshWorkflowAccess();
  if (sequence !== routeRequest) return;
  stopChart?.();
  stopChart = undefined;
  if (!session.user || session.user.mustChangePassword) return login();
  const theme = session.options.theme;
  document.documentElement.dataset.theme = theme?.selectedTheme ?? theme?.defaultTheme ?? 'classic';
  let { page, id, params } = route();
  if (page === 'android-releases' || page === 'backup') {
    params = page === 'backup' ? { view: 'backup' } : {};
    page = 'settings';
    history.replaceState(history.state, '', routeUrl(page, params));
  }
  if (page === 'users') {
    page = 'branches';
    params = { view: 'roles' };
    history.replaceState(history.state, '', routeUrl(page, params));
  }
  if (page === 'workflow-data') {
    page = 'workflow-settings';
    params = { ...params, view: 'logs' };
    history.replaceState(history.state, '', routeUrl(page, params));
  }
  if (page === 'branches' && params.view === 'audit' && canManageOrganization()) {
    const { dateFrom, dateTo, action, actor, page: number } = params;
    params = { category: 'organization', dateFrom, dateTo, action, actor, page: number };
    page = 'audit';
    history.replaceState(history.state, '', routeUrl(page, params));
  }
  if (!has('business.read') && (page in kinds || ['dashboard', 'excel'].includes(page))) {
    page = landing();
  }
  if (page === 'tenders' && params.view === 'review') { page='reviews'; params.category='tenders'; }
  if (page === 'workflow-inbox' && params.category === 'library-proposals') {
    page='reviews';
    history.replaceState(history.state, '', routeUrl(page, params));
  }
  if (page === 'workflow-processed' || page === 'reviews' &&
    (params.category === 'workflow' || params.category?.startsWith('workflow-'))) {
    if (page === 'workflow-processed') params.category='workflow-processed';
    page='workflow-inbox';
    history.replaceState(history.state, '', routeUrl(page, params));
  }
  if (page === 'reviews' && !params.category && !reviewMenuItems().length && approvalMenuItems().length) {
    page='workflow-inbox';
    history.replaceState(history.state, '', routeUrl(page, params));
  }
  if (page === 'reviews' && !params.category) params.category='pending';
  if (page && !Object.hasOwn(names, page)) page = landing();
  const detail = /^\d+$/.test(id ?? '');
  if (page === 'approvals' && !Object.hasOwn(requestMenuNames(true), params.category)) {
    params.category = applicationMenuItems()[0]?.[0];
  }
  const firstView = tenderViews()[0]?.[0];
  let tenderView = ['dashboard','metrics','projects','library','make','export','archive'].includes(params.view) ? params.view : detail || firstView==='ai' ? 'make' : firstView;
  if (tenderView==='metrics') tenderView='dashboard';
  if (['make','export'].includes(tenderView) && !has('tender.write') && has('tender.project')) tenderView='archive';
  const selectedCategory = page === 'tenders'
    ? tenderView==='library' ? knowledgeKind(params.kind) : ['projects','dashboard'].includes(tenderView)?tenderView:'ai'
    : params.direction ?? params.category;
  if (!app.querySelector('.workspace')) renderShell(page, '<div class="empty" role="status">正在加载…</div>', selectedCategory);
  try {
    const ledgerKind = page === 'changes' ? 'contracts' : page;
    if (!detail && Object.hasOwn(ledgerMenuNames, ledgerKind)) {
      let direction = Object.hasOwn(ledgerMenuNames[ledgerKind], params.direction) ? params.direction : undefined;
      if (!direction && ledgerKind === 'contracts' && params.typeCode) {
        direction = contractTypeOptions(true).find(type => type.id === params.typeCode)?.contractKind;
      }
      if (!direction && /^\d+$/.test(params.contractId ?? '')) {
        const contract = await api('/ledger/contracts/' + params.contractId).catch(error => {
          if (error.status !== 404) throw error;
        });
        direction = contract?.direction;
      }
      if (sequence !== routeRequest) return;
      if (!direction) direction = ledgerKind === 'contracts' && !(['supply', 'subcontract'].includes(params.type) || params.supplierId ||
        params.supplierStatus === 'unassigned' || params.q === '供应商') ? 'upstream' : 'downstream';
      if (page === 'changes') params.view = 'changes';
      page = ledgerKind === 'invoices' && direction === 'downstream' ? 'input-invoices' : ledgerKind;
      params.direction = direction;
      const canonical = ledgerMenuRoute(ledgerKind, direction, params);
      if (canonical !== location.hash) history.replaceState(history.state, '', canonical);
    }
    let result;
    const workflowActions = { showModal, submitForm, closeDialog, render, flash, navigate, syncWorkflowCatalog };
    if (page in kinds) result = detail ? await detailPage(page, id, params) : await ledgerPage(page, params);
    else if (page === 'input-invoices' && has('business.read')) result = await inputInvoices(params);
    else if (page === 'supplier-report' && has('business.read')) result = await supplierReportPage(params);
    else if (page === 'dashboard' && !has('business.read') && has('news.publish')) result = await dashboard({});
    else if (page === 'dashboard') result = /^\d+$/.test(id ?? '') ? await branchDetail(id, params) : await dashboard(params);
    else if (page === 'reviews' && params.category==='tenders' && has('tender.review')) result=await tenderProjectsPage('review',params);
    else if (page === 'reviews' && params.category === 'library-proposals' && has('tender.library')) result = await tenderProposalReviewPage(params.proposalId);
    else if (page === 'reviews' && params.category === 'reviewed' && reviewMenuItems().length) result = await completedReviewsPage(params,workflowActions);
    else if (page === 'reviews' && params.category === 'pending' && reviewMenuItems().length) result = await pendingReviewsPage(params);
    else if (page === 'reviews' && has('business.read')) result = await reviews(params);
    else if (page === 'workflow-inbox' && params.category === 'workflow-processed') result = await workflowDataPage(params, workflowActions, { processed: true });
    else if (page === 'workflow-inbox') result = await workflowInboxPage(params.category, params, workflowActions);
    else if (page === 'approvals') result = params.category ? await workflowApplicationsPage(params.category, params, workflowActions)
      : head('流程申请') + empty('当前账号暂无已授权的流程申请。');
    else if (page === 'workflow-messages') result = await workflowMessagePage(params,workflowActions);
    else if (page === 'excel') result = excel(id);
    else if (page === 'personal-space') result = await personalSpacePage(params, landing());
    else if (page==='tenders' && tenderView==='projects' && has('tender.project')) result=await tenderProjectsPage('projects',params);
    else if (page==='tenders' && tenderView==='library' && has('tender.library')) result=tenderLibraryPage(selectedCategory);
    else if (page === 'tenders' && (has('tender.write') || (tenderView==='archive' && has('tender.project')))) result = await tenderPage(tenderView, detail ? id : '', params);
    else if (page === 'tender-models' && has('system.admin')) result = await tenderModelsPage();
    else if (page === 'settings' && has('system.admin')) result = await versionMaintenancePage(params.view);
    else if (page === 'workflow-settings' && (has('system.admin') || has('workflow.manage'))) result = await workflowManagementPage(params,workflowActions);
    else if (page === 'themes' && has('system.admin')) result = await themesPage();
    else if (page === 'storage' && has('system.admin')) result = await storagePage();
    else if (page === 'dictionaries' && has('system.admin')) result = await dictionariesPage(params);
    else if (page === 'audit' && canManageOrganization()) result = await auditPage(params);
    else if (page === 'branches' && canManageOrganization()) result = await organizationPage(params, {
      showModal, submitForm, closeDialog, render, flash, navigate, editPermissions, passwordRule,
      deletePerson: person => deleteSetting('users', person.id, person.name + ' · ' + person.username),
      refreshUser: async () => { session.user = await api('/me'); },
    });
    else result = head('工作台') + empty('当前账号尚未获得可访问的业务权限，请联系管理员。');
    if (sequence !== routeRequest) return;
    renderShell(page, result.html ?? result, ['tenders', 'reviews', 'workflow-inbox', 'approvals'].includes(page) ? selectedCategory : result.ledgerDirection ?? params.direction);
    result.bind?.(app);
    if ((page==='reviews' && params.category==='tenders') || (page==='tenders' && tenderView==='projects')) bindTenderProjects(app,render,showModal,submitForm);
    if (page==='tenders' && tenderView==='library') bindTenderLibrary(app);
    const tenderEditor = app.querySelector('#tender-editor');
    if (tenderEditor) bindTenderEditor(tenderEditor, result.tenderDraft, result.categories);
    const search = app.querySelector('#contract-search');
    if (search) bindContractSearch(search);
    const amountChart = app.querySelector('.amount-chart');
    if (amountChart) {
      amountChart.style.setProperty('--zero', amountChart.dataset.zero + '%');
      for (const bar of amountChart.querySelectorAll('[data-length]')) {
        bar.style.setProperty('--start', bar.dataset.start + '%');
        bar.style.setProperty('--length', bar.dataset.length + '%');
      }
    }
    const canvas = document.querySelector('#trend');
    const stopTrend = canvas && chart(canvas, result.trend);
    const inbox = app.querySelector('[data-inbox]');
    if (inbox) void loadInbox(inbox,flash);
    const feed = app.querySelector('[data-group-news]');
    const stopFeed = feed && bindGroupNews(feed, {showModal, submitForm, closeDialog, flash});
    if (canvas || feed) stopChart = () => { stopTrend?.(); stopFeed?.(); };
  } catch (error) {
    if (sequence !== routeRequest) return;
    if (error.status === 401) {
      session.user = null;
      login();
    } else renderShell(page, head(names[page] || '工作台') + errorBlock(error.message), selectedCategory);
  }
}

const auditCategories = {
  account: '账号与登录', organization: '组织与人员', business: '业务台账', workflow: '流程与审批',
  data: '导入与导出', settings: '系统设置', other: '其他操作',
};
const organizationAuditActions = {
  'unit.create': '新增组织', 'unit.update': '编辑组织', 'unit.move': '调整组织', 'unit.delete': '删除组织',
  'unit.leader': '变更组织负责人', 'unit.status': '变更组织状态',
  'person.create': '新增人员', 'person.update': '编辑人员', 'person.transfer': '人员调动',
  'person.status': '变更人员状态', 'person.bulk': '人员批量调整', 'person.import': '导入人员',
  'person.delete': '删除人员', 'person.supervisor': '变更直属上级',
  'post.create': '新增岗位', 'post.update': '编辑岗位', 'post.delete': '删除岗位',
};
const auditActions = {
  ...actionNames, ...organizationAuditActions,
  'projects.delete':'删除项目', 'contracts.delete':'删除合同', 'invoices.delete':'删除发票',
  'contracts.unlink':'解除总包关联', 'changes.delete':'联删变更合同', 'payments.delete':'删除收付款',
  'workflow.submit': '提交流程', 'workflow.resubmit': '重新提交流程', 'workflow.approve': '审批通过',
  'workflow.reject': '驳回申请', 'workflow.return': '退回申请', 'workflow.withdraw': '撤回申请',
  'workflow.timeout': '流程超时', 'workflow.export': '导出流程',
};
const auditActionLabel = action => Object.hasOwn(auditActions, action) ? auditActions[action] : action;
function auditTarget(item) {
  const labels = {
    unit: '组织', person: '人员', post: '岗位', users: '账号', branches: '分公司', group_organization: '集团',
    system_settings: '系统设置', data_dictionaries: '数据字典', audit_events: '操作记录',
    suppliers: '供应商关联', supplier_catalog: '供应商字典', android_releases: '安卓 App',
    tenders: '标书', 'tender-projects': '投标立项', 'tender-archives': '标书存档',
    workflow_requests: '流程申请', workflow_templates: '流程模板',
  };
  const label = Object.hasOwn(labels, item.entity) ? labels[item.entity] :
    kinds[item.entity]?.single || (Object.hasOwn(settingsNames, item.entity) ? settingsNames[item.entity] : item.entity);
  return ordinary(label) + (item.entityId ? ' · ' + escape(item.entityId) : '');
}

function auditDetails(item) {
  const snapshot = value => value == null ? '—' : escape(JSON.stringify(value, null, 2));
  if (item.source === 'organization') {
    return '<div class="system-audit-snapshots"><section><h3>变更前</h3><pre>' + snapshot(item.before) +
      '</pre></section><section><h3>变更后</h3><pre>' + snapshot(item.after) + '</pre></section></div>';
  }
  const { source, ...otherDetails } = item.details || {};
  const isLogin = item.action.startsWith('login.') || item.action === 'session.login';
  const loginIp = isLogin && typeof source === 'string' && source;
  const details = loginIp ? otherDetails : item.details || {};
  const ip = loginIp ? '<p class="prewrap">登录 IP：<code>' + escape(loginIp) + '</code></p>' : '';
  const extra = Object.keys(details).length ? '<pre>' + snapshot(details) + '</pre>' : '';
  return ip + extra;
}

async function auditPage({ category, q, action, actor, dateFrom, dateTo, page: requestedPage }) {
  const global = has('system.admin');
  category = global ? Object.hasOwn(auditCategories, category) ? category : '' : 'organization';
  const filters = { category, q, action, actor, dateFrom, dateTo };
  const { items, page, total, pageSize } = await api((global ? '/admin/audit' : '/organization/audit') +
    query({ ...filters, page: requestedPage }));
  const makeLink = (label, number) => linkBtn(label, routeUrl('audit', { ...filters, page: number }), 'small');
  const tab = (key, label) => '<a class="tab' + (key === category ? ' active' : '') + '" href="' +
    escape(routeUrl('audit', { category: key, q, actor, dateFrom, dateTo })) + '"' +
    (key === category ? ' aria-current="page"' : '') + '>' + escape(label) + '</a>';
  const tabs = global ? '<nav class="tabs system-audit-tabs" aria-label="操作分类">' +
    [['', '全部'], ...Object.entries(auditCategories)].map(([key, label]) => tab(key, label)).join('') + '</nav>' : '';
  const actionOptions = list(global ? auditActions : organizationAuditActions);
  if (action && !actionOptions.some(option => option.id === action)) actionOptions.push({ id: action, label: action });
  const recordKey = item => item.source + ':' + item.id;
  const html = '<section class="system-audit">' + head(settingsNames.audit) + tabs +
    '<section class="panel system-audit-list"><form data-filter="audit" class="system-audit-filters">' +
    input('category', category, 'type="hidden"') + (actor ? input('actor', actor, 'type="hidden"') : '') +
    field('关键词', input('q', q, 'type="search" placeholder="操作人、操作代码或对象" maxlength="160"')) +
    field('操作类型', select('action', actionOptions, action, '全部类型')) +
    field('开始日期', input('dateFrom', dateFrom, 'type="date"')) +
    field('结束日期', input('dateTo', dateTo, 'type="date"')) +
    '<div class="button-group"><button class="btn primary small" type="submit">筛选</button>' +
    linkBtn('重置', routeUrl('audit', { category }), 'small') + '</div></form>' +
    table([
      ['时间', item => escape(time(item.createdAt)), 'system-audit-time'],
      ['操作人', item => ordinary(item.actorName), 'system-audit-actor'],
      ['操作', item => ordinary(auditActionLabel(item.action)), 'system-audit-action'],
      ['对象', auditTarget, 'system-audit-target'],
      ...(category ? [] : [['分类', item => ordinary(auditCategories[item.category]), 'system-audit-category']]),
      ['操作详情', item => '<div class="button-group">' +
        btn('详情', 'data-audit-detail="' + escape(recordKey(item)) + '"', 'text small') +
        (item.source === 'system' ? deleteSettingButton('audit', item.id,
          time(item.createdAt) + ' · ' + auditActionLabel(item.action) + ' #' + item.id) : '') + '</div>', 'system-audit-actions'],
    ], items, '暂无符合条件的操作记录') +
    '<div class="pagination"><span>共 ' + total + ' 条 · 第 ' + page + ' / ' + Math.max(1, Math.ceil(total / pageSize)) +
    ' 页</span><div class="button-group">' + (page > 1 ? makeLink('上一页', page - 1) : '') +
    (page * pageSize < total ? makeLink('下一页', page + 1) : '') + '</div></div></section></section>';
  return { html, bind(root) {
    root.querySelector('.system-audit-list').addEventListener('click', event => {
      const key = event.target.closest('[data-audit-detail]')?.dataset.auditDetail;
      const item = key && items.find(item => recordKey(item) === key);
      if (item) showModal('操作记录', '<div class="stack system-audit-detail">' + details([
        ['时间', escape(time(item.createdAt))], ['操作人', ordinary(item.actorName)],
        ['操作类型', ordinary(auditActionLabel(item.action))], ['对象', auditTarget(item)],
      ]) + auditDetails(item) + '</div>', btn('关闭', 'data-action="close"'));
    });
  } };
}

function showModal(title, body, buttons) {
  if (dialog.open) dialog.close();
  dialog.innerHTML = '<form id="modal-form" aria-labelledby="dialog-title"><header class="dialog-head"><h2 id="dialog-title">' + escape(title) + '</h2>' +
    btn('关闭', 'data-action="close"', 'small', 'close') + '</header><div class="dialog-body"><div class="form-error"></div>' + body +
    '</div><footer class="dialog-foot">' + buttons + '</footer></form>';
  dialog.showModal();
  return dialog.querySelector('form');
}

const submitBtn = (label, value = 'save', main = true) => '<button class="btn' + (main ? ' primary' : '') + '" type="submit" name="intent" value="' + value + '">' + escape(label) + '</button>';
const cancel = () => btn('取消', 'data-action="close"');
const asData = form => Object.fromEntries(new FormData(form).entries());
const isEdited = id => Boolean(Number(id));
const uploadFile = (form, file) => {
  const data = new FormData();
  data.set('file', file ?? new FormData(form).get('file'));
  return data;
};

async function submitForm(form, event, handler) {
  event.preventDefault();
  const buttons = [...form.querySelectorAll('button[type="submit"]:not(:disabled)')];
  const place = form.querySelector('.form-error');
  place.innerHTML = '';
  buttons.forEach(button => { button.disabled = true; });
  try {
    await handler(new FormData(form), event.submitter?.value);
  } catch (error) {
    if (error.status === 401 && !form.matches('#login-form, #required-password')) {
      closeDialog();
      session.user = null;
      login();
      return;
    }
    place.innerHTML = errorBlock(error.message);
    place.scrollIntoView({ block: 'nearest' });
  } finally {
    buttons.forEach(button => { button.disabled = false; });
  }
}

function closeDialog() {
  if (dialog.open) dialog.close();
}

async function editPersonalProfile() {
  const path = '/personal-space/profile';
  const person = await api(path);
  const body = personalProfileEditor(person, personalAvatarSource(person, session.user.avatarVersion));
  const form = showModal('编辑个人资料', body, cancel() + submitBtn('保存'));
  const readAvatar = bindAvatarEditor(form);
  form.onsubmit = event => submitForm(form, event, async values => {
    const data = { ...await readAvatar() };
    if (!form.isConnected || !dialog.open) return;
    for (const field of ['phone', 'email']) {
      const value = values.get(field).trim();
      if (value !== person[field]) data[field] = value;
    }
    if (!Object.keys(data).length) return closeDialog();
    const saved = await api(path, { method: 'PATCH', data });
    session.user.hasAvatar = saved.hasAvatar;
    if (Object.hasOwn(data, 'avatarData')) session.user.avatarVersion = Date.now();
    if (form.isConnected) closeDialog();
    flash('个人资料已保存');
    await render();
  });
}

async function personalSpaceAction({ action, kind, id, name, completed }) {
  const section = personalSpaceSections[kind];
  const path = '/personal-space/' + kind + (id ? '/' + Number(id) : '');
  if (action === 'personal-space-status') {
    await api(path, { method: 'PATCH', data: { completed: completed === 'true' } });
    return render();
  }
  const remove = action === 'personal-space-delete';
  const entry = id && !remove ? await api(path) : {};
  const heading = remove ? '删除' + section.item : id ? '编辑' + section.item : section.create;
  const body = remove ? '<p>确认删除「' + escape(name) + '」？</p>' : personalSpaceEditor(kind, entry);
  const form = showModal(heading, body, cancel() + submitBtn(remove ? '确认删除' : kind === 'files' ? '上传' : '保存'));
  form.onsubmit = event => submitForm(form, event, async data => {
    if (remove) await api(path, { method: 'DELETE' });
    else await api(path, { method: id ? 'PUT' : 'POST', data: kind === 'files' ? data : Object.fromEntries(data) });
    closeDialog();
    flash(remove ? '已删除' : kind === 'files' ? '已上传' : '已保存');
    if (id) await render();
    else navigate('personal-space?kind=' + kind);
  });
}

function accountRoleOptions(selected) {
  const catalog = new Map(session.options.roles.map(role => [role.id, role]));
  const roleGroups = accountRoleGroups.map(([label, ids]) => {
    const roles = ids.map(id => catalog.get(id)).filter(Boolean);
    for (const role of roles) catalog.delete(role.id);
    return [label, roles];
  });
  if (catalog.size) roleGroups.push(['其他角色', [...catalog.values()]]);
  return roleGroups.filter(([, roles]) => roles.length).map(([label, roles], index) => {
    const heading = 'account-role-category-' + index;
    return '<section class="role-category" role="group" aria-labelledby="' + heading + '">' +
      '<h4 class="role-category-title" id="' + heading + '">' + label + '</h4><div class="role-options">' +
      roles.map(role => {
        const key = escape('account-role-' + role.id);
        return '<label class="role-option"><input type="checkbox" name="role" value="' + escape(role.id) + '"' +
          ' aria-labelledby="' + key + '" aria-describedby="' + key + '-description"' +
          (selected.includes(role.id) ? ' checked' : '') + '><span><strong id="' + key + '">' + escape(role.label) +
          '</strong><small id="' + key + '-description">' + escape(role.summary) + '</small></span></label>';
      }).join('') + '</div></section>';
  }).join('');
}

async function editAdmin(kind, id) {
  if (kind === 'users') return id ? editPermissions(id) : navigate('branches?view=people');
  const creating = !isEdited(id);
  const source = await api('/admin/branches');
  const item = creating ? { active:true } : source.items.find(row => row.id === Number(id));
  if (!item) throw new Error('该记录已不可用');
  const body = '<div class="stack organization-editor"><div class="form-grid">' +
    field('组织编码', input('code', item.code, 'required maxlength="40"')) +
    field('分公司名称', input('name', item.name, 'required maxlength="120"')) +
    field('上级组织', select('parentId', organizationParents(source.items, source.organization, item.id), item.parentId ?? 'group')) +
    field('组织状态', select('active', [{ id:'true', label:'启用' }, { id:'false', label:'停用' }], String(item.active))) +
    '</div>' + avatarEditor(item, { source:branchAvatarSource(item), organization:true }) + '</div>';
  const form = showModal(creating ? '新建分公司' : '编辑分公司', body, cancel() + submitBtn('保存'));
  const readAvatar = bindAvatarEditor(form);
  form.onsubmit = event => submitForm(form, event, async values => {
    const data = { ...Object.fromEntries(values), ...await readAvatar() };
    if (!dialog.open || !form.isConnected) return;
    data.active = data.active === 'true';
    data.parentId = data.parentId === 'group' ? null : Number(data.parentId);
    await api('/admin/branches' + (creating ? '' : '/' + id), { method:creating ? 'POST' : 'PUT', data });
    await refreshOptions();
    closeDialog();
    flash('已保存');
    await render();
  });
}

async function editPermissions(id) {
  const [{ item, sectors, projects }] = await Promise.all([api('/admin/users/' + id), refreshWorkflowCatalog()]);
  const org = session.options.branches;
  const sectorOptions = sectors.map(sector => '<label><input type="checkbox" name="sectorId" value="' + sector.id + '"' +
    (item.sectorIds?.includes(sector.id) ? ' checked' : '') + '>' + escape(sector.label + (sector.active ? '' : '（历史）')) + '</label>').join('');
  const allSectors = item.sectorIds === null;
  const projectOptions = projects.map(project => '<label><input type="checkbox" name="projectId" value="' + project.id + '"' +
    (item.projectIds?.includes(project.id) ? ' checked' : '') + '><span>' +
    escape([project.name, project.number, project.branchName].join(' · ')) + '</span></label>').join('');
  const chatFields = Object.entries(chatScopes).map(([scope, label]) =>
    field(label, select('chat-' + scope, chatLevels, item.chatAccess[scope]))).join('');
  const identity = '<div class="account-identity account-permission-identity">' +
    avatarMarkup(item.name, item.hasAvatar ? '/api/admin/users/' + Number(id) + '/avatar' : '') +
    '<div><strong>' + escape(item.name) + '</strong><span class="secondary">' +
    escape([item.username, item.primaryOrgName].filter(Boolean).join(' · ')) + '</span></div></div>';
  const body = '<div class="account-form-layout account-permissions">' + identity +
    '<section class="account-permission-roles" aria-labelledby="account-role-title"><div class="account-permission-heading">' +
    '<h3 id="account-role-title">岗位角色</h3><label class="role-description-toggle"><input type="checkbox">显示角色说明</label></div>' +
    '<div class="role-categories">' + accountRoleOptions(item.roles) + '</div></section>' +
    '<div class="account-form-section"><fieldset class="permission-fieldset" data-branch-permissions><legend>权限范围</legend><div class="account-branch-options">' +
    '<label><input type="checkbox" name="scopeBranch" value="group"' + (item.branchIds === null ? ' checked' : '') + '><span>集团公司</span></label>' +
    org.map(branch => '<label><input type="checkbox" name="scopeBranch" value="' + branch.id + '"' +
      (item.branchIds?.includes(branch.id) ? ' checked' : '') + '><span>' + escape(branch.name + (branch.active ? '' : '（已停用）')) + '</span></label>').join('') +
    '</div></fieldset></div><div class="account-form-section">' +
    '<fieldset class="permission-fieldset account-sector-scope"><legend>业务板块范围</legend>' +
    field('授权方式', select('sectorScope', [{ id:'all', label:'全部板块' }, { id:'selected', label:'指定板块' }],
      allSectors ? 'all' : 'selected', undefined, 'aria-label="业务板块范围"')) +
    '<fieldset class="permission-fieldset sector-options"><legend>可访问的业务板块</legend><div class="check-grid">' +
    (sectorOptions || '<span>暂无可选板块</span>') + '</div></fieldset></fieldset></div>' +
    '<div class="account-form-section"><fieldset class="permission-fieldset account-sector-scope"><legend>项目范围</legend>' +
    field('授权方式', select('projectScope', [{ id:'all', label:'全部项目' }, { id:'selected', label:'指定项目' }],
      item.projectIds == null ? 'all' : 'selected', undefined, 'aria-label="项目范围"')) +
    '<fieldset class="permission-fieldset sector-options" data-project-choices><legend>可访问的项目（多选）</legend>' +
    '<div class="field">' + input('projectSearch', '', 'type="search" placeholder="搜索项目名称、编号或分公司" aria-label="搜索授权项目"') + '</div>' +
    '<p class="secondary" role="status"></p><div class="check-grid">' + projectOptions + '</div></fieldset></fieldset></div>' +
    '<div class="account-form-section"><fieldset class="permission-fieldset"><legend>TMIS 工作聊天权限</legend><div class="chat-permission-grid">' +
    chatFields + '</div><p class="chat-permission-note">分公司群按账号的权限范围授权。</p></fieldset></div>' +
    '<div class="account-form-section">' + workflowPermissionFields(item.workflowAccess) + '</div></div>';
  const form = showModal('角色/权限授权', body, cancel() + submitBtn('保存权限'));
  const workflowSelections = bindWorkflowPermissionFields(form, item.workflowAccess);
  const adminRole = form.querySelector('input[name="role"][value="admin"]');
  const sectorScope = form.elements.sectorScope;
  const permissionScope = form.querySelector('[data-branch-permissions]');
  const [groupScope, ...companyScopes] = permissionScope.querySelectorAll('input');
  permissionScope.onchange = event => {
    if (!event.target.checked) return;
    if (event.target === groupScope) companyScopes.forEach(choice => { choice.checked = false; });
    else groupScope.checked = false;
  };
  const sectorChoices = form.querySelector('.sector-options');
  const projectScope = form.elements.projectScope;
  const projectChoices = form.querySelector('[data-project-choices]');
  const projectChecks = projectChoices.querySelectorAll('[name="projectId"]');
  const updateProjects = () => {
    const keyword = form.elements.projectSearch.value.trim().toLowerCase();
    const scope = new FormData(form);
    const branches = scope.getAll('scopeBranch');
    const sectors = scope.getAll('sectorId');
    let visible = 0, selected = 0;
    projectChecks.forEach((box, index) => {
      const project = projects[index];
      box.disabled = !(branches.includes('group') || project.branchIds.some(id => branches.includes(String(id)))) ||
        (sectorScope.value === 'selected' && !sectors.includes(String(project.sectorId)));
      const label = box.closest('label');
      label.hidden = box.disabled || !label.textContent.toLowerCase().includes(keyword);
      if (!label.hidden) visible++;
      if (!box.disabled && box.checked) selected++;
    });
    projectChoices.querySelector('[role="status"]').textContent = '已选 ' + selected + ' 个项目 · ' +
      (visible ? '当前显示 ' + visible + ' 个' : '当前范围内无匹配项目');
  };
  const updateScope = () => {
    if (adminRole.checked) {
      groupScope.checked = true;
      companyScopes.forEach(choice => { choice.checked = false; });
      sectorScope.value = projectScope.value = 'all';
    }
    permissionScope.disabled = sectorScope.disabled = projectScope.disabled = adminRole.checked;
    projectChoices.hidden = projectChoices.disabled = projectScope.value === 'all';
    sectorChoices.hidden = sectorChoices.disabled = sectorScope.value === 'all';
  };
  const groupViewer = form.querySelector('input[name="role"][value="group_viewer"]');
  const branchViewer = form.querySelector('input[name="role"][value="branch_viewer"]');
  groupViewer.onchange = () => { if (groupViewer.checked) branchViewer.checked = false; };
  branchViewer.onchange = () => { if (branchViewer.checked) groupViewer.checked = false; };
  adminRole.onchange = sectorScope.onchange = projectScope.onchange = updateScope;
  form.elements.projectSearch.oninput = updateProjects;
  form.elements.projectSearch.onkeydown = event => { if (event.key === 'Enter') event.preventDefault(); };
  form.addEventListener('change', event => {
    if (['scopeBranch','sectorScope','sectorId','projectScope','projectId','role'].includes(event.target.name)) updateProjects();
  });
  updateProjects();
  updateScope();

  form.onsubmit = event => submitForm(form, event, async values => {
    const roles = values.getAll('role');
    const fullAccess = roles.includes('admin');
    const scopes = values.getAll('scopeBranch');
    if (!fullAccess && !scopes.length) throw new Error('请选择集团公司或至少一家分公司。');
    const sectorIds = fullAccess || values.get('sectorScope') === 'all' ? null : values.getAll('sectorId').map(Number);
    if (sectorIds?.length === 0) throw new Error('请至少选择一个业务板块。');
    const projectIds = fullAccess || values.get('projectScope') === 'all' ? null : values.getAll('projectId').map(Number);
    if (projectIds?.length === 0) throw new Error('请至少选择一个项目。');
    await api('/admin/users/' + id, { method:'PATCH', data:{
      roles, sectorIds, projectIds,
      branchIds:fullAccess || scopes.includes('group') ? null : scopes.map(Number),
      workflowAccess:workflowSelections(),
      chatAccess:Object.fromEntries(Object.keys(chatScopes).map(scope => [scope, values.get('chat-' + scope)])),
    } });
    if (Number(id) === session.user.id) session.user = await api('/me');
    await refreshOptions();
    closeDialog();
    flash('权限已保存');
    await render();
  });
}

async function editGroupOrganization() {
  const { organization } = await api('/admin/branches');
  const form = showModal('编辑集团', '<div class="stack organization-editor">' +
    field('集团名称', input('name', organization.name, 'required maxlength="120"')) +
    avatarEditor(organization, { source: groupAvatarSource(organization), organization: true }) + '</div>', cancel() + submitBtn('保存'));
  const readAvatar = bindAvatarEditor(form);
  form.onsubmit = event => submitForm(form, event, async values => {
    const avatar = await readAvatar();
    if (!dialog.open || !form.isConnected) return;
    await api('/admin/organization', { method: 'PUT', data: { name: values.get('name'), ...avatar } });
    await refreshOptions();
    closeDialog();
    flash('已保存');
    await render();
  });
}

function browseStorage(settingsForm) {
  const input = settingsForm.elements[settingsForm.dataset.storageField ?? 'directory'];
  const form = showModal('浏览主机目录', '<div class="directory-list stack" aria-live="polite"></div>',
    cancel() + submitBtn('使用当前目录'));
  const list = form.querySelector('.directory-list');
  const selectDir = form.querySelector('button[type="submit"]');
  let version = 0;
  let selected = '';
  async function load(path) {
    const request = ++version;
    selected = '';
    selectDir.disabled = true;
    list.innerHTML = '<p class="empty">正在读取目录…</p>';
    try {
      const result = await api('/admin/storage-directories' + query({ path }));
      if (request !== version) return;
      list.innerHTML = directoryList(result);
      selected = result.path;
      selectDir.disabled = selected === '/';
    } catch (error) {
      if (request !== version) return;
      list.innerHTML = errorBlock(error.message) + '<div class="toolbar">' +
        btn('主目录', 'data-directory=""', 'small', 'folder') + btn('根目录 /', 'data-directory="/"', 'small', 'folder') + '</div>';
    }
  }
  form.addEventListener('click', event => {
    const target = event.target.closest('[data-directory]');
    if (target) void load(target.dataset.directory);
  });
  form.onsubmit = event => {
    event.preventDefault();
    if (!selected || selected === '/') return;
    input.value = selected;
    closeDialog();
    input.focus();
  };
  void load(input.value.startsWith('/') ? input.value : '');
}

function saveStorageDirectory(key, directory, previous) {
  return api('/admin/settings', { method: 'PUT', data: { [key]: directory, previous: { [key]: previous } } });
}

async function editDictionary(id, category) {
  const { title, body, item } = await dictionaryEditor(id, category);
  const form = showModal(title, body, cancel() + submitBtn('保存'));
  form.onsubmit = event => submitForm(form, event, async values => {
    const data = { category: item.category, code: values.get('code'), label: values.get('label'),
      sortOrder: Number(values.get('sortOrder')), active: !values.has('active') || values.get('active') === 'true' };
    if (values.has('contractKind')) data.contractKind = values.get('contractKind');
    await api('/admin/dictionaries' + (id ? '/' + id : ''), { method: id ? 'PUT' : 'POST', data });
    await refreshOptions();
    closeDialog();
    flash('字典项已保存');
    await render();
  });
}

function bindProjectBranches(form) {
  const picker = form.querySelector('.project-branches');
  const summary = picker.querySelector('summary');
  const refresh = () => {
    const names = [...picker.querySelectorAll('input:checked')].map(box => box.nextElementSibling.textContent);
    summary.title = names.join('、');
    summary.firstElementChild.textContent = (names.length > 1 ? '已选 ' + names.length + ' 家 · ' : '') +
      (summary.title || '请选择分公司');
  };
  picker.addEventListener('change', refresh);
  form.addEventListener('click', event => {
    if (!picker.contains(event.target)) picker.open = false;
  });
  picker.addEventListener('focusout', event => {
    if (event.relatedTarget && !picker.contains(event.relatedTarget)) picker.open = false;
  });
  picker.addEventListener('keydown', event => {
    if (event.key === 'Escape' && picker.open) {
      event.preventDefault();
      picker.open = false;
      summary.focus();
    }
  });
  refresh();
}

function projectForm(entry) {
  const actor = session.user;
  const branches = session.options.branches.filter(branch => branch.active || branch.id === entry.branchId);
  const contractorNames = session.options.contractors ?? [];
  const customers = contractorNames.map(name => ({ id: name, label: name }));
  if (entry.customer && !contractorNames.includes(entry.customer)) {
    customers.push({ id: entry.customer, label: entry.customer + '（历史值）' });
  }
  return field('项目编号', input('number', entry.number, entry.id ? 'required maxlength="100"' : 'readonly placeholder="保存后自动生成"')) +
    field('项目名称', input('name', entry.name, 'required maxlength="200"')) +
    (entry.id ? field('归属分公司', input('members', entry.branchName, 'disabled'), 'full') :
      '<div class="field full"><span id="branch-label">归属分公司（可多选）</span>' +
      '<details class="project-branches"><summary aria-labelledby="branch-label branch-summary"><span id="branch-summary"></span></summary>' +
      '<div role="group" aria-labelledby="branch-label">' +
      branches.map(branch => '<label><input type="checkbox" name="branchIds" value="' + branch.id + '"' +
        (branch.id === actor.branchId || branches.length === 1 ? ' checked' : '') + '><span>' + escape(branch.name) +
        '</span></label>').join('') + '</div></details></div>') +
    field('业务板块', select('sector', sectorOptions(entry.sector), entry.sector, '请选择板块', 'required')) +
    field('客户', select('customer', customers, entry.customer, customers.length ? '请选择总包单位' : '总包字典暂无启用的单位', 'required')) +
    field('项目负责人', input('manager', entry.manager, 'required maxlength="100"')) +
    field('起始日期', input('startDate', entry.startDate, 'type="date"')) +
    field('结束日期', input('endDate', entry.endDate, 'type="date"')) +
    field('项目状态', select('status', list(statusNames).slice(0, 4), entry.status || 'planned'));
}

function ledgerProjectField(projects, selected) {
  return field('所属项目', select('projectId', projects.map(row => ({
    id: row.id, label: row.number + ' · ' + row.name + ' · ' + row.branchName
  })), selected, '请选择项目', 'required'));
}

const lockedContractRule = rule => field('核算规则', '<input data-contract-rule value="' + escape(contractRuleNames[rule]) + '" readonly>');

function contractFields(entry, catalog, rule) {
  const upstream = rule === 'upstream';
  const currentType = entry.typeCode ?? entry.type;
  const types = contractTypeOptions(true).filter(item => item.id === currentType || (item.active !== false && item.contractKind === rule));
  const type = types.find(item => item.id === currentType) ?? types[0];
  const branches = session.options.contractPartyBranches ?? [];
  const partyABranch = branches.find(item => item.name === entry.partyA);
  const partyBBranch = branches.find(item => item.name === entry.partyB);
  const supplierChoices = catalog.filter(item => item.active || item.id === entry.supplierCatalogId)
    .map(item => ({ id: item.id, label: item.name + ' · ' + item.code }));
  return lockedContractRule(rule) +
    field('合同归属分公司', select('ownerBranchId', [], '', '请选择合同归属分公司', 'required'), 'full') +
    field('合同类型', select('typeCode', types, type?.id, types.length ? '请选择合同类型' : '该核算规则暂无启用的合同类型', 'required')) +
    field('合同编号', input('number', entry.number, 'required maxlength="100"')) +
    field('合同名称', input('name', entry.name, 'required maxlength="200"')) +
    field('甲方', upstream ? input('partyA', '', 'readonly') : select('partyABranchId', branches, partyABranch?.id, '请选择甲方分公司', 'required')) +
    field('乙方', upstream ? select('partyBBranchId', branches, partyBBranch?.id, '请选择乙方分公司', 'required') :
      select('supplierCatalogId', supplierChoices, entry.supplierCatalogId,
        supplierChoices.length ? '请选择乙方供应商' : '供应商字典暂无可选档案', 'required')) +
    field('签订日期', input('signedDate', entry.signedDate || today(), 'type="date" required')) +
    field('含税签约额（元）', input('amount', entry.amount, 'type="number" step="0.01" min="0.01" required')) +
    (upstream ? '' : '<div class="full" id="upstream-field">' + field('关联合同（可选）',
      select('upstreamId', [], entry.upstreamId, '请选择上游合同')) + '</div>');
}

const contractOptions = (contracts, showSupplier) => contracts.map(row => ({
  id: row.id,
  label: row.number + ' · ' + row.name + ' · ' + row.projectName +
    (showSupplier && row.supplierName ? ' · ' + row.supplierName : ''),
}));

function paymentTypeField(entry, direction) {
  const label = direction === 'upstream' ? '回款类型' : direction === 'downstream' ? '付款类型' : '收付款类型';
  const types = session.options.receiptTypes ?? [];
  const selected = types.some(item => item.id === entry.receiptTypeId);
  const hint = !types.length ? '请联系管理员在「数据字典维护」中新增并启用收付款类型。' :
    entry.receiptTypeId && !selected ? '原类型「' + entry.receiptTypeName + '」已停用，请重新选择。' : '';
  return field(label + '（提交必填）', select('receiptTypeId', types, entry.receiptTypeId, '请选择' + label) +
    (hint ? '<small>' + escape(hint) + '</small>' : ''));
}

function eventForm(kind, entry, contracts, importInvoice = false, direction) {
  const isChange = kind === 'changes';
  const isInvoice = kind === 'invoices';
  const correcting = Boolean(entry.originalId);
  const record = correcting ? (isInvoice ? '红字票' : '冲销记录') : kinds[kind].single;
  const number = isChange ? '变更合同编号' : isInvoice ? '发票票号' : '资金流水号';
  return field(isChange ? '关联主合同' : '所属合同', select('contractId', contractOptions(contracts, isInvoice),
    entry.contractId, isChange ? '请选择主合同' : '请选择合同', 'required' + (correcting ? ' disabled' : ''))) +
    (importInvoice ? field('导入发票附件（选填）',
      '<input type="file" name="invoiceFile" accept=".pdf,.jpg,.jpeg,.png,.xml" aria-describedby="invoice-import-status">' +
      '<small id="invoice-import-status" role="status">支持 PDF、JPG、PNG、XML，选择后自动识别发票号、开票日期和含税金额。</small>', 'full') : '') +
    field(number, input('number', entry.number, kind === 'payments'
      ? 'readonly placeholder="保存时自动生成（北京时间，精确到秒）"' : 'required maxlength="100"')) +
    (isChange ? field('变更合同名称', input('name', entry.name, 'required maxlength="200"')) : '') +
    field(isChange ? '变更日期' : isInvoice ? '开票日期' : '银行发生日期', input('date', entry.date || today(), 'type="date" required')) +
    field(correcting ? record + '金额的绝对值（元）' : isChange ? '本次变更增减额（元）' :
      isInvoice ? '含税金额（元）' : '实际金额（元）',
      input('amount', correcting && entry.amount ? Math.abs(Number(entry.amount)) : entry.amount,
        'type="number" step="0.01"' + (correcting ? ' data-correction="true"' : '') + (isChange ? ' placeholder="增加填正数，减少填负数"' : ' min="0.01"') + ' required')) +
    (kind === 'payments' && !correcting ? paymentTypeField(entry, direction) : '') +
    (kind === 'payments' && !correcting && !entry.id && direction !== 'downstream' ?
      field('回款附件（选填）', '<input type="file" name="receiptFile"><small>单个文件不超过 20 MB，可在详情追加附件。</small>', 'full') : '') +
    (correcting ? '<div class="notice full">关联原始记录 · ' + escape(entry.originalNumber || entry.originalId) + '。按负金额入账。</div>' : '') +
    field('备注', '<textarea name="note" maxlength="1000">' + escape(entry.note) + '</textarea>', 'full');
}

function bindInvoiceImport(form) {
  const fileInput = form.elements.invoiceFile;
  const message = form.querySelector('#invoice-import-status');
  const controls = { number: form.elements.number, date: form.elements.date, amount: form.elements.amount };
  const filled = new Map();
  const submitButtons = form.querySelectorAll('button[type="submit"]');
  const hint = message.textContent;
  let pending;
  fileInput.onchange = async () => {
    pending?.abort();
    const request = new AbortController();
    pending = request;
    for (const [control, value] of filled) if (control.value === value) control.value = '';
    filled.clear();
    controls.number.oninput = null;
    message.classList.remove('error');
    const file = fileInput.files[0];
    submitButtons.forEach(button => { button.disabled = Boolean(file); });
    if (!file) {
      if (!controls.date.value) controls.date.value = controls.date.defaultValue;
      message.textContent = hint;
      return;
    }
    if (controls.date.value === controls.date.defaultValue) controls.date.value = '';
    const before = Object.fromEntries(Object.entries(controls).map(([key, control]) => [key, control.value]));
    message.textContent = '正在识别发票…';
    try {
      const { fields, warning } = await api('/invoice-import/preview', { method: 'POST', data: uploadFile(form, file), signal: request.signal });
      if (request.signal.aborted || !form.isConnected) return;
      for (const [key, control] of Object.entries(controls)) {
        if (fields[key] && control.value === before[key]) {
          control.value = key === 'amount' && fields.amount.startsWith('-') && control.dataset.correction === 'true'
            ? fields.amount.slice(1) : fields[key];
          filled.set(control, control.value);
        }
      }
      if (warning && filled.has(controls.number)) {
        message.classList.add('error');
        message.textContent = warning;
        controls.number.oninput = () => {
          message.classList.remove('error');
          message.textContent = hint;
          controls.number.oninput = null;
        };
        return;
      }
      const missing = Object.entries({ number: '发票号', date: '开票日期', amount: '含税金额' })
        .filter(([key]) => !fields[key]).map(([, label]) => label);
      if (fields.amount?.startsWith('-') && controls.amount.dataset.correction !== 'true') {
        message.textContent = '识别为红字发票。请从已复核原发票详情选择「登记红字票」，关联原发票后导入。';
        return;
      }
      message.textContent = missing.length ? '未识别出' + missing.join('、') + '，请核对附件后手动填写。' :
        '已识别发票号、开票日期和含税金额，请核对后保存。';
    } catch (error) {
      if (!request.signal.aborted && form.isConnected) message.textContent = error.message;
    } finally {
      if (pending === request) submitButtons.forEach(button => { button.disabled = false; });
    }
  };
}

function bindContractPicker(form, inputProject, inputContract, filters, label, showSupplier = false) {
  const formError = form.querySelector('.form-error');
  let upstreamIds = new Set();
  const toggleReceipt = () => {
    const hide = !upstreamIds.has(inputContract.value);
    const control = form.elements.receiptFile;
    control.disabled = hide;
    control.closest('label').hidden = hide;
    if (hide) control.value = '';
  };
  const mixed = form.elements.receiptFile && !filters.direction;
  if (mixed) inputContract.addEventListener('change', toggleReceipt);
  let requestNumber = 0;
  const refreshContracts = async selected => {
    const version = ++requestNumber;
    const projectId = inputProject.value;
    formError.replaceChildren();
    inputContract.disabled = true;
    inputContract.innerHTML = options([], '', projectId ? '正在加载合同…' : '请先选择项目');
    if (mixed) toggleReceipt();
    if (!projectId) return;
    try {
      const records = await choices('contracts', { ...filters, projectId });
      if (version !== requestNumber) return;
      inputContract.innerHTML = options(contractOptions(records, showSupplier), selected, records.length ? '请选择' + label : '该项目暂无可选' + label);
      if (mixed) {
        upstreamIds = new Set(records.filter(row => row.direction === 'upstream').map(row => String(row.id)));
        toggleReceipt();
      }
      inputContract.disabled = false;
    } catch (error) {
      if (version !== requestNumber) return;
      inputContract.innerHTML = options([], '', '合同加载失败');
      formError.innerHTML = errorBlock(error.message);
    }
  };
  inputProject.addEventListener('change', () => void refreshContracts());
  return refreshContracts;
}

function bindPartySearch(select) {
  const id = 'party-' + select.name;
  const label = select.closest('label');
  const placeholder = select.options[0].text.replace('请选择', '输入关键词搜索');
  label.htmlFor = id;
  select.required = false;
  select.hidden = true;
  select.insertAdjacentHTML('beforebegin', `<div class="party-search">
    <input id="${id}" required autocomplete="off" placeholder="${escape(placeholder)}" role="combobox"
      aria-expanded="false" aria-autocomplete="list" aria-controls="${id}-list">
    <div class="contract-popup" hidden><div id="${id}-list" role="listbox" aria-label="匹配结果"></div>
      <div class="match-note" role="status"></div></div></div>`);
  const box = select.previousElementSibling;
  const search = box.querySelector('input');
  const popup = box.querySelector('.contract-popup');
  const list = popup.firstElementChild;
  const normalize = text => text.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  const items = [...select.options].slice(1).map(option => ({option, key:normalize(option.text)}));
  let active = -1;
  let saved = select.value;
  search.value = saved ? select.selectedOptions[0].text : '';

  function close() {
    popup.hidden = true;
    search.setAttribute('aria-expanded', 'false');
    search.removeAttribute('aria-activedescendant');
    active = -1;
  }
  function show(query) {
    close();
    const words = query.trim().split(/\s+/).map(normalize);
    list.innerHTML = items.filter(item => words.every(word => item.key.includes(word)))
      .map(({option}) => `<div role="option" id="${id}-${option.index}" data-index="${option.index}" aria-selected="false">${escape(option.text)}</div>`).join('');
    popup.lastElementChild.textContent = list.childElementCount ? '' : '没有匹配的选项';
    popup.hidden = false;
    popup.scrollTop = 0;
    search.setAttribute('aria-expanded', 'true');
  }
  function choose(option) {
    select.value = saved = option.value;
    search.value = saved ? option.text : '';
    search.setCustomValidity('');
    close();
  }
  search.onfocus = () => {
    saved = select.value;
    if (saved) search.select();
    show(saved ? '' : search.value);
  };
  search.onclick = () => {
    if (popup.hidden) show(select.value ? '' : search.value);
    if (select.value) search.select();
  };
  search.oninput = () => {
    select.value = '';
    search.setCustomValidity(search.value ? '请从匹配结果中选择签约方' : '');
    show(search.value);
  };
  search.onblur = close;
  list.onmousedown = event => event.preventDefault();
  list.onclick = event => {
    if (event.target.dataset.index) choose(select.options[event.target.dataset.index]);
  };
  search.onkeydown = event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && !popup.hidden) {
      event.preventDefault();
      choose([...select.options].find(option => option.value === saved));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const option = list.children[active] || (list.childElementCount === 1 && list.firstElementChild);
      if (!popup.hidden && option) option.click();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (popup.hidden) show(select.value ? '' : search.value);
      const count = list.childElementCount;
      if (!count) return;
      list.children[active]?.setAttribute('aria-selected', 'false');
      active = event.key === 'ArrowDown' ? (active + 1) % count : (active <= 0 ? count : active) - 1;
      const option = list.children[active];
      option.setAttribute('aria-selected', 'true');
      search.setAttribute('aria-activedescendant', option.id);
      option.scrollIntoView({block:'nearest'});
    }
  };
}

function bindContractFields(form, scope, inputProject, projects, entry, rule) {
  scope.querySelectorAll('select[name=partyABranchId],select[name=partyBBranchId],select[name=supplierCatalogId]').forEach(bindPartySearch);
  const owner = scope.querySelector('[name=ownerBranchId]');
  const refreshOwner = () => {
    const members = projects.find(row => String(row.id) === inputProject.value)?.branchIds ?? [];
    const choices = session.options.contractPartyBranches.filter(branch => members.includes(branch.id));
    owner.innerHTML = options(choices, entry.branchId ?? (members.length === 1 ? members[0] : ''), '请选择合同归属分公司');
    owner.disabled = !!entry.id || members.length < 2;
    owner.closest('label').hidden = members.length < 2;
  };
  inputProject.addEventListener('change', refreshOwner);
  refreshOwner();
  if (rule === 'upstream') {
    const partyA = scope.querySelector('[name=partyA]');
    const refreshPartyA = () => {
      const project = projects.find(row => String(row.id) === inputProject.value);
      partyA.value = project?.customer ?? '';
      partyA.placeholder = project ? '请先在项目台账填写客户' : '选择项目后自动带出客户';
    };
    inputProject.addEventListener('change', refreshPartyA);
    refreshPartyA();
    return;
  }
  const target = scope.querySelector('#upstream-field');
  const inputType = scope.querySelector('[name=typeCode]');
  let requestNumber = 0;
  const refreshParents = async () => {
    const version = ++requestNumber;
    const projectId = inputProject.value;
    const parent = target.querySelector('[name=upstreamId]');
    target.hidden = !inputType.value;
    parent.disabled = target.hidden;
    if (target.hidden || !projectId) {
      parent.innerHTML = options([], '', '请选择上游合同');
      return;
    }
    try {
      const records = await choices('contracts', { projectId, type: 'upstream' });
      if (version !== requestNumber) return;
      const existing = parent.value || (String(entry.projectId) === projectId ? entry.upstreamId : '');
      parent.innerHTML = options(records.filter(row => row.id !== entry.id).map(row => ({ id: row.id, label: row.number + ' · ' + row.name })), existing, '请选择上游合同');
    } catch (error) {
      if (version === requestNumber) form.querySelector('.form-error').innerHTML = errorBlock(error.message);
    }
  };
  inputProject.addEventListener('change', refreshParents);
  inputType.onchange = refreshParents;
  void refreshParents();
}

async function chooseReviewer(kind, filters, reassign = false) {
  const {items, reviewerId} = await api('/ledger/' + kind + '/reviewers' + query(filters));
  const picker = document.createElement('dialog');
  const title = reassign ? '调整复核人' : '提交复核';
  picker.setAttribute('aria-label', title);
  picker.innerHTML = '<form method="dialog"><header class="dialog-head"><h2>' + title + '</h2></header>' +
    '<div class="dialog-body">' + field('指定复核人（可选）', select('reviewer', items, reviewerId, '共享复核')) +
    '<p class="secondary">共享时由符合权限的任一复核员处理。指定后仅所选人员可复核。</p>' +
    (!items.length ? errorBlock('当前没有符合条件的复核人。可先取消并保存草稿，或提交至共享待办后补充授权。') :
      reviewerId && !items.some(item => item.id === reviewerId) ? errorBlock('原复核人已不可选，请重新指定或恢复共享。') : '') +
    '</div><footer class="dialog-foot"><button type="submit" class="btn" value="cancel">取消</button>' +
    submitBtn(reassign ? '确认调整' : '确认提交','confirm') + '</footer></form>';
  document.body.append(picker);
  return new Promise(resolve => {
    picker.onclose = () => {
      const value = picker.querySelector('select').value;
      picker.remove();
      resolve(picker.returnValue === 'confirm' ? Number(value) || null : undefined);
    };
    picker.showModal();
    picker.querySelector('select').focus();
  });
}

async function saveWithNumberCheck(save) {
  try {
    return await save(false);
  } catch (error) {
    if (error.status !== 428) throw error;
    if (!window.confirm(error.message + '\n已核实为不同合同，继续保存？')) return null;
    return save(true);
  }
}

async function createContract({ project, contract, kind, scope, document: defaultDocument }) {
  const defaultKind = defaultDocument || (kind === 'changes' ? 'change' : 'main');
  const [projects, parent] = await Promise.all([
    choices('projects'), contract && (!project || !scope) ? api('/ledger/contracts/' + Number(contract)) : null,
    refreshOptions(),
  ]);
  const chosenProject = project || parent?.projectId;
  const rule = Object.hasOwn(contractRuleNames, scope) ? scope : parent?.direction ?? 'upstream';
  const suppliers = rule === 'downstream' ? (await api('/supplier-catalog')).items : [];
  const original = field('合同原件（必传）',
    '<input type="file" name="file" accept=".doc,.docx,.pdf,.xml" required aria-describedby="contract-file-hint">' +
    '<small id="contract-file-hint">支持 Word、PDF、XML，最大 20 MB。保存后可在附件中预览或下载。</small>', 'full');
  const form = showModal('新建合同', '<div class="form-grid">' +
    field('合同性质', select('documentKind', [{ id: 'main', label: '主合同' }, { id: 'change', label: '变更合同' }], defaultKind)) +
    ledgerProjectField(projects, chosenProject) + '</div>' +
    '<fieldset class="form-grid contract-fields" data-document="main" aria-label="主合同基本信息">' + contractFields({}, suppliers, rule) + '</fieldset>' +
    '<fieldset class="form-grid contract-fields" data-document="change" aria-label="变更合同基本信息">' +
    lockedContractRule(rule) + eventForm('changes', {}, []) + '</fieldset><div class="form-grid">' + original + '</div>',
    cancel() + submitBtn('保存草稿', 'draft', false) + submitBtn('保存并提交复核', 'submitted'));
  const mainFields = form.querySelector('[data-document="main"]');
  const changeFields = form.querySelector('[data-document="change"]');
  const inputProject = form.elements.projectId;
  const documentKind = form.elements.documentKind;
  bindContractFields(form, mainFields, inputProject, projects, {}, rule);
  const refreshParent = bindContractPicker(form, inputProject, changeFields.querySelector('[name=contractId]'), { direction: rule }, '主合同');
  documentKind.onchange = () => {
    const change = documentKind.value === 'change';
    mainFields.disabled = mainFields.hidden = change;
    changeFields.disabled = changeFields.hidden = !change;
  };
  documentKind.onchange();
  void refreshParent(contract);

  form.onsubmit = event => submitForm(form, event, async (values, intent) => {
    const { file, ...data } = Object.fromEntries(values);
    if (!file?.size) throw new Error('请上传合同原件');
    if (file.size > 20 * 1024 * 1024) throw new Error('合同原件不能超过 20 MB');
    if (data.documentKind === 'change' && !data.contractId) throw new Error('请选择关联主合同');
    data.status = intent === 'submitted' ? 'submitted' : 'draft';
    if (data.status === 'submitted') {
      data.reviewerId = await chooseReviewer(data.documentKind === 'change' ? 'changes' : 'contracts',
        { projectId:data.projectId, contractId:data.contractId });
      if (data.reviewerId === undefined) return;
    }
    const payload = uploadFile(form, file);
    const saved = await saveWithNumberCheck(confirmCrossProject => {
      payload.set('record', JSON.stringify({ ...data, contractKind: rule, confirmCrossProject }));
      return api('/contract-import/confirm', { method: 'POST', data: payload });
    });
    if (!saved) return;
    closeDialog();
    flash(data.status === 'submitted' ? '已提交复核' : '已保存');
    navigate((data.documentKind === 'change' ? 'changes/' : 'contracts/') + saved.id);
  });
}

async function editLedger(kind, ids) {
  if (['projects', 'contracts', 'payments'].includes(kind)) await refreshOptions();
  const id = Number(ids.id);
  const contract = Number(ids.contract);
  const original = Number(ids.original);
  const create = !id;
  const change = kind === 'changes';
  const importInvoice = kind === 'invoices' && create;
  const chooseProject = ['invoices', 'payments'].includes(kind) && create && !original;
  let project = Number(ids.project);
  if (chooseProject && !project && contract) {
    project = (await api('/ledger/contracts/' + contract)).projectId;
  }
  const path = '/ledger/' + kind;
  const contractFilters = {projectId:project || undefined, direction:ids.scope, supplierId:ids.supplier};
  const currentRequest = id ? api(path + '/' + id) : Promise.resolve({});
  const [current, projects, contracts, originalEntry, supplierCatalog] = await Promise.all([
    currentRequest,
    kind === 'contracts' || chooseProject ? choices('projects') : [],
    !chooseProject && ['changes', 'invoices', 'payments'].includes(kind) ? currentRequest.then(row =>
      choices('contracts', { ...contractFilters, direction: row.direction ?? ids.scope })) : [],
    original ? api(path + '/' + original) : null,
    kind === 'contracts' ? currentRequest.then(entry => entry.direction === 'downstream' ? api('/supplier-catalog') : null) : null,
  ]);
  const entry = { projectId: project || undefined, contractId: contract || undefined, originalId: original || undefined, originalNumber: originalEntry?.number, ...current };
  const body = kind === 'projects' ? projectForm(entry) : kind === 'contracts' ?
    ledgerProjectField(projects, entry.projectId) + contractFields(entry, supplierCatalog?.items ?? [], entry.direction) :
    (change ? lockedContractRule(entry.direction) : '') +
      eventForm(kind, entry, change ? contracts.filter(row => row.direction === entry.direction) : contracts, importInvoice, entry.direction ?? ids.scope);
  const single = ['invoices', 'payments'].includes(kind) && ledgerMenuNames[kind][ids.scope] || kinds[kind].single;
  const supplierInvoice = kind === 'invoices' && ids.scope === 'downstream';
  const title = supplierInvoice ? '登记供应商进项发票' : (create ? '新建' : '编辑') + single;
  const projectField = chooseProject ? ledgerProjectField(projects, project) : '';
  const form = showModal(title, '<div class="form-grid">' + projectField + body + '</div>',
    cancel() + (kind !== 'projects' ? submitBtn('保存草稿', 'draft', false) + submitBtn('保存并提交复核', 'submitted') : submitBtn('保存项目')));
  if (chooseProject) {
    const refreshContracts = bindContractPicker(form, form.elements.projectId, form.elements.contractId,
      contractFilters, '合同', kind === 'invoices');
    void refreshContracts(entry.contractId);
  }
  if (kind === 'projects' && create) bindProjectBranches(form);
  if (kind === 'contracts') bindContractFields(form, form, form.elements.projectId, projects, entry, entry.direction);
  if (importInvoice) bindInvoiceImport(form);
  form.onsubmit = event => submitForm(form, event, async (values, intent) => {
    const data = Object.fromEntries(values);
    if (kind === 'contracts' || change) data.contractKind = entry.direction;
    if (chooseProject) {
      if (!data.contractId) throw new Error('请选择所属合同');
      delete data.projectId;
    }
    if (['invoices', 'payments'].includes(kind)) data.financeScope = entry.direction ?? ids.scope;
    if (kind === 'projects') {
      if (create) {
        data.branchIds = values.getAll('branchIds').map(Number);
        if (!data.branchIds.length) throw new Error('请至少选择一家归属分公司');
        delete data.number;
      }
    } else data.status = intent === 'submitted' ? 'submitted' : 'draft';
    if (entry.originalId) {
      data.originalId = entry.originalId;
      data.contractId = entry.contractId;
      data.amount = '-' + data.amount;
    }
    if (form.elements.receiptTypeId && data.status === 'submitted' && !data.receiptTypeId) {
      throw new Error('请选择收付款类型后再提交复核。若无选项，请联系管理员维护收付款类型字典。');
    }
    if (data.receiptFile?.size > 20 * 1024 * 1024) throw new Error('回款附件不能超过 20 MB');
    if (kind !== 'projects' && data.status === 'submitted') {
      data.reviewerId = await chooseReviewer(kind, {
        id:entry.id, editing:1, projectId:data.projectId, contractId:data.contractId,
      });
      if (data.reviewerId === undefined) return;
    }
    const attachment = data.invoiceFile || data.receiptFile;
    delete data.receiptFile;
    delete data.invoiceFile;
    let saved;
    if (attachment?.size && (importInvoice || form.elements.receiptFile)) {
      const payload = uploadFile(form,attachment);
      payload.set('record',JSON.stringify(data));
      saved = await api(importInvoice ? '/invoice-import/confirm' : '/receipts',{method:'POST',data:payload});
    } else {
      const save = body => api(path + (id ? '/' + id : ''), { method: id ? 'PUT' : 'POST', data: body });
      saved = kind === 'contracts' ? await saveWithNumberCheck(confirmCrossProject => save({ ...data, confirmCrossProject })) : await save(data);
      if (!saved) return;
    }
    closeDialog();
    flash(data.status === 'submitted' ? '已提交复核' : '已保存');
    navigate(kind + '/' + saved.id);
  });
}

const supplierOption = row => ({id:row.id,label:row.name + ' · ' + row.code});

async function editSupplierCatalog(id) {
  const { items } = await api('/supplier-catalog');
  const item = id ? items.find(row => String(row.id) === id) : {};
  if (!item) throw new Error('供应商字典条目不存在');
  const form = showModal(id ? '编辑供应商' : '新增供应商', '<div class="form-grid">' +
    field('字典编码', input('code', item.code, 'readonly' + (id ? '' : ' placeholder="保存后自动生成"'))) +
    field('供应商名称', input('name', item.name, 'required maxlength="200"')) +
    field('统一社会信用代码（选填）', input('creditCode', item.creditCode, 'maxlength="18" minlength="18"')) +
    field('联系人', input('contact', item.contact, 'maxlength="100"')) +
    field('联系电话', input('phone', item.phone, 'type="tel" maxlength="50"')) +
    field('状态', select('active', [{ id:'true', label:'启用' }, { id:'false', label:'停用' }], String(item.active ?? true))) +
    '<div id="supplier-matches" class="full" aria-live="polite"></div></div>', cancel() + submitBtn('保存'));
  if (!id) {
    const matches = form.querySelector('#supplier-matches');
    const showMatches = () => {
      const candidates = form.elements.creditCode.value.trim() ? [] : similarSuppliers(form.elements.namedItem('name').value, items);
      matches.innerHTML = candidates.length ? field('相似供应商核对', select('matchDecision',
        [...candidates.map(supplierOption), { id:'separate', label:'另建供应商档案' }],
        '', '请选择已有档案或另建', 'required')) : '';
    };
    form.elements.namedItem('name').oninput = showMatches;
    form.elements.creditCode.oninput = showMatches;
  }
  form.onsubmit = event => submitForm(form, event, async values => {
    const existing = items.find(row => String(row.id) === values.get('matchDecision'));
    if (existing) {
      closeDialog();
      flash('字典中已有该供应商 · ' + existing.code);
      return;
    }
    const { name, creditCode, contact, phone, active } = Object.fromEntries(values);
    await api('/admin/supplier-catalog' + (id ? '/' + id : ''), {
      method: id ? 'PUT' : 'POST', data: { name, creditCode, contact, phone, active: active === 'true' }
    });
    closeDialog();
    flash('供应商字典已保存');
    await render();
  });
}

async function assignSupplier(id) {
  const {items} = await api('/supplier-catalog');
  const form = showModal('补录供应商', field('供应商',select('supplierCatalogId',items.filter(item=>item.active).map(supplierOption),'','请选择供应商字典档案','required')) +
    '<p>请对照已签合同核对名称，保存后将按该供应商统计。</p>',cancel()+submitBtn('确认关联'));
  form.onsubmit = event => submitForm(form,event,async values => {
    await api('/ledger/contracts/'+id+'/supplier',{method:'PUT',data:{supplierCatalogId:values.get('supplierCatalogId')}});
    closeDialog(); flash('供应商已关联'); await render();
  });
}

function deleteSetting(kind, id, name) {
  const endpoint = ['contract-types', 'contractors', 'tender-platforms', 'tender-computers', 'company-certificate-types',
    'receipt-types', 'organization-types', 'position-names', 'job-grades'].includes(kind) ? 'dictionaries' : kind;
  const [title, message] = {
    storage: ['删除目录配置', '此类新文件将保存到默认存储卷，已有文件不会被删除或迁移。'],
    dictionaries: ['删除业务板块', '删除后，新项目无法选择这个板块。已登记的项目会保留原板块名称。'],
    'contract-types': ['删除合同类型', '未被合同引用的类型可删除。已有合同引用的类型可在编辑中停用。'],
    'supplier-catalog': ['删除字典供应商', '已有分公司关联的供应商可在编辑中停用。'],
    contractors: ['删除总包单位', '删除后，该单位将从甲方填写建议中移除。已登记合同的甲方名称保留。'],
    'tender-platforms': ['删除投标平台', '已有投标立项引用的平台可在编辑中停用。'],
    'tender-computers': ['删除投标电脑', '已有投标立项引用的电脑可在编辑中停用。'],
    'company-certificate-types': ['删除公司资质资料类型', '已有引用的类型需先停用。删除后，已有资质和历史版本保留原类型名称。'],
    'organization-types': ['删除组织类型', '仍有启用的组织使用此类型时，请先更换这些组织的类型或停用组织。上级停用的组织按停用处理。删除后，历史组织会保留原类型名称。'],
    'position-names': ['删除岗位字典项', '已有岗位配置引用的字典项可在编辑中停用。'],
    'receipt-types': ['删除收付款类型', '已关联收付款的类型可在编辑中停用。'],
    'job-grades': ['删除职级字典项', '仍被人员或审批使用的职级需先解除引用。删除会一并归档该职级下的空置岗位组合。'],
    branches: ['删除分公司', '仅可删除没有下级组织及关联项目、人员或供应商的分公司。'],
    users: ['删除人员账号', '该账号的所有登录会话将失效。历史业务记录会保留经办人姓名。'],
    audit: ['删除操作记录', '该条记录将从操作列表移除。系统会记录本次删除，业务处理历史仍可查询。']
  }[kind];
  const form = showModal(title, '<p>确认删除「' + escape(name) + '」？</p><p>' + message + '</p>',
    cancel() + '<button type="submit" class="btn danger">确认删除</button>');
  form.onsubmit = event => submitForm(form, event, async () => {
    if (kind === 'storage') {
      await saveStorageDirectory(id, '', name);
    } else {
      await api('/admin/' + endpoint + '/' + id, { method: 'DELETE' });
    }
    closeDialog();
    flash(title + '成功');
    if (endpoint === 'branches' || endpoint === 'dictionaries') await refreshOptions();
    await render();
  });
}

let closeLedgerPrompt;

async function deleteLedger(kind, id, target) {
  const path = '/ledger/' + kind + '/' + Number(id);
  const pop = document.createElement('div');
  pop.className = 'ledger-confirm';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-labelledby', 'ledger-confirm-title');
  pop.innerHTML = '<strong id="ledger-confirm-title">确认删除' + escape(kinds[kind].single) + '？</strong>' +
    '<div role="status">正在核对删除范围…</div><footer>' +
    btn('取消', '', 'small') + btn('确认删除', 'disabled', 'small danger') + '</footer>';
  const preview = pop.querySelector('[role="status"]');
  const [cancelButton, confirm] = pop.querySelectorAll('button');
  const events = new AbortController();
  const { signal } = events;
  function close() {
    events.abort();
    pop.remove();
    closeLedgerPrompt = undefined;
  }
  function cancelPrompt() {
    close();
    target.focus({preventScroll:true});
  }
  closeLedgerPrompt?.();
  closeLedgerPrompt = close;
  document.body.append(pop);
  cancelButton.onclick = cancelPrompt;
  document.addEventListener('click', event => {
    if (!pop.contains(event.target)) close();
  }, {capture:true, signal});
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelPrompt();
    }
  }, {signal});
  window.addEventListener('resize', close, {signal});
  document.addEventListener('scroll', event => {
    if (!pop.contains(event.target)) close();
  }, {capture:true, signal});
  function position() {
    const rect = target.getBoundingClientRect();
    const center = rect.left + rect.width / 2;
    const left = Math.max(10, Math.min(center - pop.offsetWidth / 2, innerWidth - pop.offsetWidth - 10));
    const above = rect.top > innerHeight - rect.bottom;
    pop.classList.toggle('above', above);
    pop.style.left = left + 'px';
    pop.style.setProperty('--tip', Math.max(14, Math.min(center - left, pop.offsetWidth - 14)) + 'px');
    pop.style.maxHeight = Math.max(0, (above ? rect.top : innerHeight - rect.bottom) - 20) + 'px';
    pop.style.top = (above ? rect.top - pop.offsetHeight - 10 : rect.bottom + 10) + 'px';
  }
  position();
  cancelButton.focus({preventScroll:true});
  let impact;
  try {
    impact = await api(path + '/delete-preview');
    if (!impact.token) throw new Error('无法核对删除范围，请关闭后重试。');
  } catch (error) {
    if (signal.aborted) return;
    if (error.status === 401) { close(); throw error; }
    preview.innerHTML = errorBlock(error.message);
    position();
    return;
  }
  if (signal.aborted) return;
  const paymentInfo = kind === 'payments' ? '<p>合同 ' + escape(impact.contract) + ' · ' + escape(impact.amount) + ' 元</p><p>' +
    (impact.originalId ? '仅删除本条冲销记录，原流水保留。' : '关联冲销记录一并删除。') +
    '项目、合同及发票保留。</p>' : '';
  preview.innerHTML = '<p>「' + escape([impact.number,impact.name].filter(Boolean).join(' · ')) +
    '」</p>' + paymentInfo + '<div class="notice">本次删除包含 ' + impact.counts.map(item=>escape(item.label)+' '+item.count+' 条').join('、') +
    '。</div>' + (impact.detached ? '<p>另有 ' + impact.detached + ' 份对下合同将解除关联，合同及其下属记录保留。</p>' : '') +
    '<p>删除范围内已复核 ' + impact.approved + ' 条，待复核 ' + impact.pending +
    ' 条。删除后将同步更新统计、移除对应待办，历史和审计记录保留。</p>';
  position();
  confirm.disabled = false;
  confirm.onclick = async () => {
    if (signal.aborted || confirm.disabled || !target.isConnected) return;
    confirm.disabled = cancelButton.disabled = true;
    confirm.textContent = '删除中…';
    try {
      await api(path, { method:'DELETE', data:{token:impact.token} });
    } catch (error) {
      if (!signal.aborted) close();
      if (error.status === 401) { session.user = null; login(); }
      flash(error.message);
      return;
    }
    if (!signal.aborted) close();
    flash('已删除，台账和待办已更新');
    const current = route();
    if (current.page === kind && current.id === String(id)) navigate(ledgerMenuRoute(kind,target.dataset.direction).slice(1));
    else await render();
  };
}

async function previewAttachment({ id, name, extension }) {
  const url = '/api/attachments/' + Number(id) + '/preview';
  const pdf = extension === 'pdf';
  const image = ['jpg', 'jpeg', 'png'].includes(extension);
  const body = pdf ? '<iframe width="100%" height="440" title="PDF 原件" src="' + url + '"></iframe>' :
    image ? '<img width="100%" src="' + url + '" alt="' + escape(name) + '">' : '<div class="preview" role="status">正在读取文档…</div>';
  const form = showModal(name, body, linkBtn('下载原件', '/api/attachments/' + Number(id), '', 'in'));
  if (pdf || image) return;
  const output = form.querySelector('.preview');
  try {
    const { text } = await api('/attachments/' + Number(id) + '/preview');
    output.innerHTML = text ? '<pre class="prewrap">' + escape(text) + '</pre>' : empty('此文件没有可预览的文字，请下载原件查看。');
  } catch (error) {
    if (error.status === 401) throw error;
    output.innerHTML = errorBlock(error.message);
  }
}

function attachment(kind, id, contractFile) {
  const title = contractFile ? '补传合同附件' : '上传附件';
  const form = showModal(title, field(contractFile ? '合同原件' : '文件', '<input type="file" name="file" required' +
    (contractFile ? ' accept=".doc,.docx,.pdf,.xml"' : '') + '>'),
    cancel() + submitBtn('上传'));
  form.onsubmit = event => submitForm(form, event, async () => {
    await api('/ledger/' + kind + '/' + id + '/attachments' + query({ contractFile }), { method: 'POST', data: uploadFile(form) });
    closeDialog();
    flash('附件已上传');
    await render();
  });
}

async function review(kind, id, decision, needsType) {
  if (needsType) await refreshOptions();
  const returning = decision === 'return';
  const content = returning ? field('退回原因', '<textarea name="reason" required maxlength="500" placeholder="说明需要修改的内容"></textarea>') :
    '<p class="notice">确认业务资料和金额后提交复核结果。</p>' +
    (needsType ? field('付款类型（必填）', select('receiptTypeId', session.options.receiptTypes, '',
      session.options.receiptTypes.length ? '请选择付款类型' : '请联系管理员维护收付款类型字典', 'required')) : '');
  const form = showModal(returning ? '退回记录' : '确认复核通过', content, cancel() + submitBtn(returning ? '确认退回' : '复核通过'));
  form.onsubmit = event => submitForm(form, event, async values => {
    await api('/ledger/' + kind + '/' + id + '/review', { method: 'POST', data: { decision, reason: values.get('reason') ?? '', receiptTypeId:values.get('receiptTypeId') } });
    closeDialog();
    flash(returning ? '已退回修改' : '已复核通过');
    await render();
  });
}

function excelImport(kind) {
  if (!canImportLedger(kind)) throw new Error('没有该台账的数据导入权限。');
  const direction = route().params.direction;
  let token = null;
  let confirmedRows = [];
  const form = showModal('导入' + kinds[kind].single, field('Excel 文件', '<input type="file" name="file" accept=".xlsx" required>') +
    '<div class="preview" aria-live="polite"></div>', cancel() + submitBtn('预检文件', 'precheck', false) + submitBtn('确认导入', 'confirm'));
  const buttons = [...form.querySelectorAll('button[type="submit"]')];
  const confirm = buttons.find(button => button.value === 'confirm');
  const preview = form.querySelector('.preview');
  confirm.hidden = true;
  function showErrors(errors) {
    preview.innerHTML = errorBlock('预检未通过，本批未导入。请修正后重新预检。') + table([['Excel 行号', item => ordinary(item.row)], ['待修正问题', item => ordinary(item.message)]], errors);
  }
  form.elements.file.onchange = () => {
    token = null;
    confirm.hidden = true;
    preview.replaceChildren();
  };
  form.onsubmit = event => submitForm(form, event, async (values, intent) => {
    if (intent !== 'confirm') {
      const result = await api('/excel/' + kind + '/precheck', { method: 'POST', data: uploadFile(form, values.get('file')) });
      token = result.token;
      confirm.hidden = !token;
      if (result.errors.length) return showErrors(result.errors);
      confirmedRows = (result.warnings || []).map(item => item.row);
      if (confirmedRows.length) {
        preview.innerHTML = errorBlock('发现跨项目同号合同，请逐行核实。') +
          table([['Excel 行号', item => ordinary(item.row)], ['需核实的合同', item => ordinary(item.message)]], result.warnings) +
          '<label><input type="checkbox" name="verified"> 已核实上述同号合同均为不同合同，同意导入本批 ' + Number(result.count) + ' 条记录</label>';
        return;
      }
      preview.innerHTML = '<div class="success">预检通过，共 ' + Number(result.count) + ' 条。请确认导入。</div>' +
        (result.rows?.length ? table([['Excel 行号', item => ordinary(item.row)], ['台账编号', item => ordinary(item.data?.number || '—')]], result.rows.slice(0, 8)) : '');
    } else if (token) {
      try {
        if (confirmedRows.length && !values.has('verified')) throw new Error('请先核实跨项目同号合同并勾选确认。');
        const result = await api('/excel/' + kind + '/confirm', { method: 'POST', data: { token, confirmedRows } });
        closeDialog();
        flash('已导入 ' + Number(result.count) + ' 条记录');
        navigate((kind === 'changes' ? 'contracts' : kind) + query({ direction, view: kind === 'changes' ? 'changes' : '' }));
      } catch (error) {
        if (Array.isArray(error.details?.errors)) {
          token = null;
          confirm.hidden = true;
          showErrors(error.details.errors);
        }
        throw error;
      }
    }
  });
}

function passwordInputs() {
  return passwordField('当前密码', 'currentPassword', 'autocomplete="current-password" required maxlength="128"') +
    passwordField('新密码', 'newPassword', 'autocomplete="new-password" required minlength="8" maxlength="128" aria-describedby="password-rule"') +
    '<small class="secondary" id="password-rule">' + passwordRule + '</small>' +
    passwordField('确认新密码', 'repeat', 'autocomplete="new-password" required minlength="8" maxlength="128"');
}
async function passwordSave(values) {
  const { currentPassword, newPassword, repeat } = Object.fromEntries(values);
  if (newPassword !== repeat) throw new Error('两次输入的新密码不一致');
  await api('/password', { method: 'POST', data: { currentPassword, newPassword } });
  session.user = await api('/me');
  clearInterval(passwordSessionTimer);
  closeDialog();
  flash('密码已更新');
  await refreshOptions();
  await render();
}
function passwordModal() {
  const form = showModal('修改密码', passwordInputs(), cancel() + submitBtn('保存新密码'));
  form.onsubmit = event => submitForm(form, event, passwordSave);
}

function scanLoginModal() {
  const form = showModal('扫码登录', '<video class="qr-scan-video" autoplay muted playsinline></video>' +
    '<p data-scan-status role="status">正在打开摄像头…</p><input type="hidden" name="id">', cancel() + submitBtn('确认登录'));
  scanLoginQr(form);
  form.onsubmit = event => submitForm(form, event, async values => {
    await api('/login/qr/approve', { method: 'POST', data: { id: values.get('id') } });
    closeDialog();
    flash('已确认登录');
  });
}

async function themeModal() {
  const theme = await api('/themes');
  const form = showModal('切换主题', themeChoices(theme), cancel() + submitBtn('应用主题'));
  form.onsubmit = event => submitForm(form, event, async values => {
    session.options.theme = await api('/themes', { method: 'PUT', data: { themeId: values.get('themeId') || null } });
    closeDialog();
    flash('主题已切换');
    await render();
  });
}

app.addEventListener('submit', event => {
  const form = event.target;
  if (form.dataset.filter) {
    event.preventDefault();
    navigate(form.dataset.filter + query(asData(form)));
  } else if(form.id==='tender-start'){
    void submitForm(form,event,async values=>{
      const lotId=Number(values.get('lotId'));
      const id=Number(form.dataset.id);
      const result=await api(id?'/tenders/drafts/'+id+'/bind':'/tenders/lots/'+lotId+'/workspace',{method:'POST',data:{lotId}});
      navigate(tenderRoute('make',result.id).slice(1));
    });
  } else if (form.id === 'tender-editor') {
    void submitForm(form, event, (values, intent) => submitTender(form, values, intent));
  } else if (form.dataset.tenderArchive) {
    void submitForm(form, event, async values => {
      await api('/tenders/drafts/' + Number(form.dataset.tenderArchive) + '/archive', {
        method: 'POST', data: { revision: values.get('revision') },
      });
      if (!form.isConnected) return;
      flash('标书已存档');
      navigate(tenderRoute('archive').slice(1));
    });
  } else if (form.dataset.tenderProvider) {
    void submitForm(form, event, (values, intent) => submitTenderModel(form, values, intent));
  } else if (form.id === 'theme-publication-form') {
    void submitForm(form, event, async values => {
      const saved = await api('/admin/themes', { method: 'PUT',
        data: { defaultTheme: values.get('defaultTheme'), publishedThemes: values.getAll('publishedThemes') } });
      session.options.theme = saved.theme;
      flash('系统主题已发布');
      await render();
    });
  } else if (form.id === 'android-release-form') {
    void submitForm(form, event, async () => {
      const release = await api('/admin/android-releases', { method: 'POST', data: new FormData(form) });
      flash('已发布安卓版本 ' + release.versionName);
      await render();
    });
  } else if (form.id === 'backup-form') {
    void submitForm(form,event,async values => {
      await api('/admin/backup',{method:'PUT',data:{enabled:values.get('enabled') === 'true',time:values.get('time'),directory:values.get('directory')}});
      flash('自动备份设置已保存');
      await render();
    });
  } else if (form.dataset.storageField) {
    void submitForm(form, event, async values => {
      const key = form.dataset.storageField;
      await saveStorageDirectory(key, values.get(key), form.dataset.previousDirectory);
      flash('保存目录已更新');
      await render();
    });
  } else if (form.id === 'login-form') {
    void submitForm(form, event, async values => {
      session.user = await api('/login', { method: 'POST', data: Object.fromEntries(values) });
      session.exitReason = null;
      if (!session.user.mustChangePassword) await refreshOptions();
      await render();
    });
  } else if (form.id === 'required-password') void submitForm(form, event, passwordSave);
});

app.addEventListener('change', async event => {
  const { target } = event;
  if (target.name === 'publishedThemes' && target.form?.id === 'theme-publication-form') {
    const selected = new FormData(target.form).getAll('publishedThemes');
    const defaults = target.form.elements.defaultTheme;
    for (const option of defaults.options) option.disabled = !selected.includes(option.value);
    if (!selected.includes(defaults.value)) defaults.value = selected[0] ?? '';
    return;
  }
  if (target.id === 'test-software-mode') {
    const testMode = target.checked;
    const status = app.querySelector('#software-version-status');
    target.disabled = true;
    try {
      const release = await api('/admin/software-version', { method: 'PUT', data: { testMode } });
      target.checked = release.testMode;
      status.textContent = softwareVersionLabel(release);
      flash('软件版本显示已更新');
    } catch (error) {
      target.checked = !testMode;
      flash(error.message);
    } finally {
      target.disabled = false;
    }
    return;
  }
  if (!['branchId', 'sector'].includes(target.name) || !target.form?.dataset.filter) return;
  const project = target.form.elements.projectId;
  if (project) project.value = '';
});

function holdPassword(event) {
  const button = event.target.closest('[data-hold-password]');
  if (!button) return;
  const pointer = event.type === 'pointerdown';
  if (pointer ? event.button !== 0 || !event.isPrimary : ![' ', 'Enter'].includes(event.key)) return;
  event.preventDefault();
  const control = button.previousElementSibling;
  if (event.repeat || control.type !== 'password') return;
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  function hide() {
    control.type = 'password';
    button.innerHTML = icon('eye');
    listeners.abort();
  }
  control.type = 'text';
  button.innerHTML = icon('eyeOff');
  if (pointer) {
    button.addEventListener('pointerleave', hide, options);
    window.addEventListener('pointerup', hide, options);
    window.addEventListener('pointercancel', hide, options);
  } else {
    button.addEventListener('keyup', hide, options);
  }
  button.addEventListener('blur', hide, options);
  window.addEventListener('blur', hide, options);
  document.addEventListener('visibilitychange', hide, options);
}
document.addEventListener('pointerdown', holdPassword);
document.addEventListener('keydown', holdPassword);

document.addEventListener('click', async event => {
  const target = event.target.closest('[data-action]');
  if (!target) {
    const menu = app.querySelector('.sidebar.open');
    if (menu && androidApp && event.target.closest('#sidebar a[href]')) menu.querySelector('.phone-close').click();
    else if (menu && !androidApp && !event.target.closest('.sidebar')) menu.classList.remove('open');
    return;
  }
  const { action, kind, id, decision } = target.dataset;
  try {
    if (action === 'toggle-password') {
      const control = target.previousElementSibling;
      const reveal = control.type === 'password';
      control.type = reveal ? 'text' : 'password';
      target.title = reveal ? '隐藏密码' : '显示密码';
      target.setAttribute('aria-label', target.title);
      target.innerHTML = icon(reveal ? 'eyeOff' : 'eye');
      return;
    }
    if (action === 'close') return closeDialog();
    if (action === 'menu') {
      const open = app.querySelector('.sidebar')?.classList.toggle('open');
      if (androidApp) {
        app.querySelector('.workspace').inert = open;
        app.querySelector('.phone-tabs button').setAttribute('aria-expanded',String(open));
        app.querySelector(open ? '.phone-close' : '.phone-tabs button').focus({preventScroll:true});
      }
      return;
    }
    if (action === 'toggle-ledger-menu') return sidebarView.toggle(target);
    if (action === 'edit' && ['contracts', 'changes'].includes(kind) && !id) return await createContract(target.dataset);
    if (action === 'edit') return await editLedger(kind, target.dataset);
    if (action === 'refresh-backup') return await render();
    if (action.startsWith('mail-')) {
      target.disabled=true;
      return await mailAction(target,{showModal,closeDialog,submitForm,flash,navigate});
    }
    if (action === 'personal-space') {
      target.closest('details').open = false;
      return navigate('personal-space');
    }
    if (action === 'personal-space-profile') {
      target.disabled = true;
      return await editPersonalProfile();
    }
    if (action.startsWith('personal-space-')) {
      target.disabled = true;
      return await personalSpaceAction(target.dataset);
    }
    if (action === 'theme') {
      target.closest('details').open = false;
      return await themeModal();
    }
    if (action === 'browse-storage') return browseStorage(target.form);
    if (action === 'edit-dictionary') return await editDictionary(id, target.dataset.category);
    if (action === 'edit-supplier-catalog') return await editSupplierCatalog(id);
    if (action === 'assign-supplier') return await assignSupplier(id);
    if (action === 'edit-admin') return await editAdmin(kind, id);
    if (action === 'edit-organization') return await editGroupOrganization();

    if (action === 'delete-setting') return deleteSetting(kind, id, target.dataset.name);
    if (action === 'delete-ledger') return await deleteLedger(kind, id, target);
    if (action === 'preview-attachment') return await previewAttachment(target.dataset);
    if (action === 'attach') return attachment(kind, id, target.dataset.contractFile);
    if (action === 'review') return await review(kind, id, decision, target.dataset.paymentType === 'required');
    if (action === 'excel') return excelImport(kind);
    if (action === 'password') return passwordModal();
    if (action === 'scan-login-qr') {
      target.closest('details').open = false;
      return scanLoginModal();
    }
    if (action === 'logout') {
      await api('/logout', { method: 'POST', data: {} });
      session.user = null;
      session.options = { branches: [], sectors: [], roles: [] };
      expandedMenus.clear();
      history.replaceState(null, '', location.pathname);
      await render();
    }
    if (['submit','withdraw','reassign'].includes(action)) {
      target.disabled = true;
      const data = {};
      if (action !== 'withdraw') {
        data.reviewerId = await chooseReviewer(kind, {id}, action === 'reassign');
        if (data.reviewerId === undefined) return;
      }
      const path = '/ledger/' + kind + '/' + id + '/';
      if (action === 'reassign') await api(path + 'reviewer', { method:'PUT', data });
      else await api(path + action, { method:'POST', data });
      flash(action === 'withdraw' ? '已撤回，合同已转为草稿' : action === 'reassign' ? '已调整复核人' : '已提交复核');
      await render();
    }
  } catch (error) {
    if (error.status === 401) {
      closeDialog();
      session.user = null;
      login();
    } else flash(error.message);
  } finally {
    target.disabled = false;
  }
});

// Legacy clients through 1.0.4 did not report a build number.
if (androidApp) {
  const installed = Number(navigator.userAgent.match(/MoumouAndroid\/(\d+)/)?.[1] || 5);
  let checking = false, prompted = installed;
  async function checkUpdate() {
    if (checking || document.hidden || dialog.open) return;
    checking = true;
    try {
      const { release } = await api('/android-release', { cache: 'no-store' });
      if (!release || release.versionCode <= prompted || document.hidden || dialog.open) return;
      const legacy = installed <= 5;
      const form = showModal('某某OA 有新版本 ' + release.versionName,
        '<p class="prewrap">' + escape(release.notes) + '</p><p class="secondary">' +
        (legacy ? '下载后请从手机的下载目录打开安装包，确认升级。' : '下载并校验后，请按系统提示确认安装。') + '</p>',
        btn('稍后再说', 'data-action="close"') + '<a class="btn primary" href="/android/download">立即更新</a>');
      prompted = release.versionCode;
      form.querySelector('a').onclick = closeDialog;
    } catch { /* Update checks must not interrupt normal use. */ }
    finally { checking = false; }
  }
  document.addEventListener('visibilitychange', checkUpdate);
  void checkUpdate();
}

window.addEventListener('hashchange', () => void render({ checkWorkflowAccess: true }));
window.addEventListener('focus', () => void refreshWorkflowMenus());
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    updatePasswordReminder();
    void refreshWorkflowMenus();
  }
});
try {
  session.user = await api('/me');
  if (!session.user.mustChangePassword) await refreshOptions();
  await render();
} catch (error) {
  login(error.status === 401 ? session.exitReason : error.message);
}
