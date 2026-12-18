import { api, has, session } from './client.js';
import { btn, empty, errorBlock, escape, field, head, icon, input, linkBtn, panel, query, routeUrl, select, table, time } from './ui.js';
import { workflowEditor } from './workflow-editor.js?v=workflow-initiator-link';
import { bindWorkflowFormDesigner, bindWorkflowFormFields, readWorkflowForm, workflowFormDesigner, workflowFormFields } from './workflow-form-editor.js?v=workflow-initiator-link';
import { prepareAvatar } from './avatar.js?v=workflow-icon';
import { bindOrganizationPeoplePickers, organizationPeoplePicker } from './organization.js?v=hide-organization-posts-tab';
import { workflowDataPage } from './workflows.js?v=workflow-initiator-link';

const endpoint = '/workflows/templates';
const categories = ['人事', '财务', '行政', '其他'].map(label => ({ id: label, label }));
const route = params => routeUrl('workflow-settings', params);
const target = kind => endpoint + '/' + encodeURIComponent(kind);
const cancel = () => btn('取消', 'data-action="close"');
const close = () => btn('关闭', 'data-action="close"');
const submit = (label, primary = true) => `<button class="btn${primary ? ' primary' : ''}" type="submit">${escape(label)}</button>`;
const action = (label, name, id = '', style = 'small', glyph) => btn(label,
  `data-wm-action="${name}"${id === '' ? '' : ` data-wm-id="${escape(id)}"`}`, style, glyph);

const stateOf = definition => definition.archived ? 'archived' : !definition.published ? 'draft' : definition.enabled ? 'enabled' : 'disabled';
const stateLabels = { enabled: '启用中', disabled: '已停用', draft: '未发布', archived: '已归档' };
const nodeLabels = { start: '开始', approval: '审批', cc: '抄送', condition: '条件', parallel: '并行', subflow: '子流程', end: '结束' };
const stateItems = Object.entries(stateLabels).filter(([id]) => id !== 'archived').map(([id, label]) => ({ id, label }));
const formatVersion = definition => definition.published ? 'V' + definition.revision : '—';
const groupOrganization = { id: 'group', name: '集团' };
const labelOf = (users, id) => users.find(item => String(item.id) === String(id))?.name ?? `账号 #${id}`;
const organizationOptions = organizations => [groupOrganization, ...organizations];
function organizationUnitOptions(units) {
  const byId = new Map(units.map(unit => [unit.id,unit]));
  return units.map(unit => {
    const names = [unit.name];
    for (let parent = byId.get(unit.parentId); parent; parent = byId.get(parent.parentId)) names.unshift(parent.name);
    return { id:'org:' + unit.id, label:names.join(' / ') };
  }).sort((left,right) => left.label.localeCompare(right.label,'zh-CN'));
}

function templateStatus(definition) {
  const state = stateOf(definition);
  return `<span class="wm-status" data-state="${state}">${stateLabels[state]}</span>` +
    (definition.published && definition.hasDraft && !definition.archived ? '<small class="wm-muted">有待发布草稿</small>' : '');
}

function listing(rows, archived) {
  return table([
    ['流程名称', row => `<div class="wm-template"><span class="wm-template-icon">${row.iconImage ?
      '<img src="'+escape(row.iconImage)+'" width="32" height="32" alt="">' : icon(row.preset ? 'check' : 'file')}</span><div>${archived ? `<strong>${escape(row.name)}</strong>` : `<a class="wm-template-name" href="${escape(route({ kind: row.kind }))}">${escape(row.name)}</a>`}<small class="wm-muted">${row.preset ? '预制模板' : '自定义流程'}</small></div></div>`],
    ['分类', row => escape(row.category)], ['状态', templateStatus], ['已发布版本', row => escape(formatVersion(row))],
    ['最近更新', row => row.updatedAt ? escape(time(row.updatedAt)) : '—'],
    ['操作', row => '<div class="wm-row-actions">' + (archived
      ? action('恢复', 'restore', row.kind, 'text small')
      : `<a class="btn text small" href="${escape(route({ kind: row.kind }))}">设计</a>`) +
      action('更多', 'details', row.kind, 'small') + '</div>'],
  ], rows, archived ? '回收站没有流程。' : '没有符合条件的审批流程。');
}

function navigation(view, admin) {
  const links = [['', '模板库'], ['archived', '回收站'], ...(admin ? [['assignments', '审批人员']] : []), ['logs', '审批日志']];
  return '<nav class="tabs" aria-label="审批流程管理">' + links.map(([key, label]) =>
    `<a class="tab${view === key ? ' active' : ''}" href="${escape(route(key ? { view: key } : {}))}"${view === key ? ' aria-current="page"' : ''}>${label}</a>`).join('') + '</nav>';
}

function assignmentPanels(data, source) {
  return '<div class="wm-assignment-grid">' + panel('审批组', table([
    ['名称', row => escape(row.name)], ['成员', row => escape(row.members.map(id => labelOf(source.accounts, id)).join('、'))],
    ['操作', row => action('编辑', 'group', row.id, 'text small')],
  ], data.groups, '尚未配置审批组。'), action('新增审批组', 'group', '', 'small', 'add')) +
    panel('组织与人员关系', '<p>在组织架构中维护部门负责人、直属上级、岗位和职级。</p>',
      linkBtn('打开组织架构', '#branches', 'small')) + '</div>';
}

function versionContent(definition) {
  const byId = new Map((definition.nodes ?? []).map(node => [node.id, node.name || nodeLabels[node.kind]]));
  const fields = (definition.form?.fields ?? []).map(item => escape(item.label)).join('、');
  const nodes = (definition.nodes ?? []).map(node => {
    const targets = [node.next, ...(node.rules ?? []).map(rule => rule.target), ...(node.branches ?? [])].filter(Boolean);
    const labels = [...new Set(targets)].map(id => byId.get(id) ?? id).join('、');
    return `<li><strong>${escape(byId.get(node.id))}</strong>${labels ? ` <span>→ ${escape(labels)}</span>` : ''}</li>`;
  }).join('');
  return '<details class="wm-version-content"><summary>查看版本内容</summary>' +
    `<p>${escape(definition.form?.name || '申请表')}${fields ? ` · ${fields}` : ''}</p><ul>${nodes}</ul></details>`;
}

function download(definition, suffix = '') {
  const { name, category, form, nodes, initiator, icon: glyph, iconImage } = definition;
  const data = JSON.stringify({ format: 'moumou.workflow', version: 1, definition: { name, category, form, nodes, initiator, icon: glyph, iconImage } }, null, 2);
  const url = URL.createObjectURL(new Blob([data + '\n'], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 80)}${suffix}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function workflowManagementPage(params, actions) {
  const { showModal, submitForm, closeDialog, render, flash, navigate, syncWorkflowCatalog } = actions;
  const admin = has('system.admin');
  if (params.view === 'logs') {
    const logs = await workflowDataPage(params, actions, { tabs: navigation('logs', admin) });
    return { ...logs, html: '<div class="wm-page">' + logs.html + '</div>' };
  }
  const view = params.view === 'archived' || (params.view === 'assignments' && admin) ? params.view : '';
  const source = await api(endpoint);
  const assignments = view === 'assignments' ? await api(endpoint + '/assignments') : null;
  const definitions = new Map(source.definitions.map(item => [item.kind, item]));
  const selected = !view && params.kind ? definitions.get(params.kind) : null;
  const rows = source.definitions.filter(item => Boolean(item.archived) === (view === 'archived'));
  const directories = { accounts: source.accounts, organizations: source.organizations, canLinkLedger: admin };
  const orgUnits = organizationUnitOptions(source.orgUnits ?? []);
  const organizations = orgUnits.length ? orgUnits : organizationOptions(source.organizations);
  const go = (values = {}) => {
    if (navigate) navigate('workflow-settings' + query(values));
    else location.hash = route(values);
  };

  const editor = selected && !selected.archived ? workflowEditor({
    definition: selected, ...directories, orgUnits, positions:source.positions, jobGrades: source.jobGrades, roles: source.roles, groups: source.groups, templates: source.templates,
    deliveryChannels: source.deliveryChannels, flash,
    formHtml: form => workflowFormDesigner(form, directories),
    bindForm: (root, form, change) => bindWorkflowFormDesigner(root, form, change, directories),
    onSave: async (definition, { publish }) => {
      const saved = await api(target(selected.kind), { method: 'PUT', data: { ...definition, publish } });
      definitions.set(saved.kind, saved);
      if (publish) void syncWorkflowCatalog();
      return saved;
    },
    onPreview: preview,
  }) : null;

  let content;
  if (editor) {
    content = head('审批流程设计', '', '<div class="wm-toolbar">' + linkBtn('返回模板库', route({})) +
      action('版本记录', 'versions', selected.kind, '', 'history') + '</div>') + editor.html;
  } else {
    const toolbar = view ? '' : '<div class="wm-toolbar">' +
      action('导入 JSON', 'import', '', '', 'in') + action('新建流程', 'create', '', 'primary', 'add') + '</div>';
    const missing = !view && params.kind ? '<div class="wm-page-message">' +
      errorBlock(selected?.archived ? '该流程已在回收站，可恢复后继续编辑。' : '找不到该流程，或当前账号无权管理。') + '</div>' : '';
    const filters = view === 'assignments' ? '' : '<div class="wm-filters">' +
      field('搜索', input('wm-search', '', 'type="search" data-wm-filter placeholder="按流程名称搜索"')) +
      field('分类', select('wm-category', categories, '', '全部分类', 'data-wm-filter')) +
      (view ? '' : field('状态', select('wm-state', stateItems, '', '全部状态', 'data-wm-filter'))) +
      (!view && admin ? action('重置预制模板', 'reset-all', '', 'small') : '') + '</div>';
    content = head('审批流程管理', '', toolbar) + missing + navigation(view, admin) +
      (assignments ? assignmentPanels(assignments, source) : `<section class="panel wm-list">${filters}<div data-wm-list>${listing(rows, view === 'archived')}</div></section>`);
  }

  return { html: '<div class="wm-page" data-wm-page><div data-wm-error></div>' + content + '</div>', bind };

  function bind(root) {
    const page = root.querySelector('[data-wm-page]');
    editor?.bind(page);
    bindActions(page);
    page.querySelector('.wm-filters')?.addEventListener('input', filter);

    function filter() {
      const name = page.querySelector('[name="wm-search"]').value.trim().toLowerCase();
      const category = page.querySelector('[name="wm-category"]').value;
      const state = page.querySelector('[name="wm-state"]')?.value;
      const matched = rows.filter(item => (!name || item.name.toLowerCase().includes(name)) &&
        (!category || item.category === category) && (!state || stateOf(item) === state));
      page.querySelector('[data-wm-list]').innerHTML = listing(matched, view === 'archived');
    }
  }

  function bindActions(root) {
    root.addEventListener('click', event => {
      const button = event.target.closest('[data-wm-action]');
      if (!button || button.disabled) return;
      const errorBox = root.querySelector('[data-wm-error], .form-error');
      if (errorBox) errorBox.textContent = '';
      const { wmAction: name, wmId: id, wmVersion: version } = button.dataset;
      const definition = definitions.get(id);
      button.disabled = true;
      Promise.resolve().then(() => dispatch(name, id, definition, Number(version)))
        .catch(error => { if (errorBox) errorBox.innerHTML = errorBlock(error.message); })
        .finally(() => { button.disabled = false; });
    });
  }

  function dispatch(name, id, definition, version) {
    switch (name) {
      case 'create': return create();
      case 'clone': return create(definition);
      case 'details': return details(definition);
      case 'versions': return history(definition);
      case 'export': return download(definition);
      case 'import': return importJson();
      case 'reset-all': return resetAll();
      case 'group': return groupForm(id);
      case 'archive': case 'restore': case 'enable': case 'disable': case 'reset': case 'rollback':
        return changeTemplate(definition, name, version);
    }
  }

  function details(definition) {
    const { kind } = definition;
    const buttons = [action('版本记录', 'versions', kind, '', 'history'), action('导出 JSON', 'export', kind, '', 'out')];
    if (definition.archived) buttons.push(action('恢复流程', 'restore', kind));
    else {
      buttons.push(action('复制为新流程', 'clone', kind));
      if (definition.published) buttons.push(action(definition.enabled ? '停用流程' : '启用流程', definition.enabled ? 'disable' : 'enable', kind));
      if (definition.preset) buttons.push(action('重置为预制模板', 'reset', kind));
      buttons.push(action('移入回收站', 'archive', kind, 'danger small'));
    }
    const form = showModal(definition.name, '<div class="wm-detail-meta"><span>' + escape(definition.category) + '</span>' +
      templateStatus(definition) + (definition.published ? `<span>已发布 ${escape(formatVersion(definition))}</span>` : '') + '</div>' +
      '<div class="wm-toolbar">' + buttons.join('') + '</div>', close());
    bindActions(form);
  }

  function create(sourceDefinition) {
    const form = showModal(sourceDefinition ? '复制为新流程' : '新建审批流程', '<div class="form-grid">' +
      field('流程名称', input('name', sourceDefinition ? (sourceDefinition.name.slice(0, 95) + '（副本）') : '', 'required maxlength="100"')) +
      field('分类', select('category', categories, sourceDefinition?.category, '请选择', 'required')) +
      field('流程图标（选填）', '<input type="file" name="iconFile" accept="image/jpeg,image/png,image/webp">', 'full') + '</div>', cancel() + submit('创建并设计'));
    form.onsubmit = event => submitForm(form, event, async values => {
      const data = { name: values.get('name'), category: values.get('category'), ...(sourceDefinition && { source: sourceDefinition.kind }) };
      const file = values.get('iconFile');
      if (file?.size) data.iconImage = await prepareAvatar(file);
      const saved = await api(endpoint, { method: 'POST', data });
      closeDialog();
      flash('流程草稿已创建');
      go({ kind: saved.kind });
    });
  }

  function importJson() {
    const form = showModal('导入流程定义', '<div class="stack">' + field('流程 JSON 文件', '<input type="file" name="file" accept=".json,application/json" required>') +
      '<p class="wm-muted">导入后生成新草稿，可继续编辑和发布。</p></div>', cancel() + submit('导入并设计'));
    form.onsubmit = event => submitForm(form, event, async values => {
      const file = values.get('file');
      if (!file?.size || file.size > 256 * 1024) throw new Error('请选择 256 KB 以内的 JSON 文件。');
      const text = (await file.text()).replace(/^\uFEFF/, '');
      let document;
      try { document = JSON.parse(text); }
      catch { throw new Error('文件不是有效的 JSON。'); }
      const definition = document?.definition ?? document;
      if (!definition?.form || !Array.isArray(definition.nodes)) throw new Error('文件中没有有效的流程定义。');
      const saved = await api(endpoint, { method: 'POST', data: { definition } });
      closeDialog();
      flash('流程已导入为草稿');
      go({ kind: saved.kind });
    });
  }

  async function history(definition) {
    const { items } = await api(target(definition.kind) + '/versions');
    const content = items.length ? '<ol class="wm-versions">' + items.map(item => {
      const current = definition.published && item.revision === definition.revision;
      const rollback = definition.archived ? '' : btn('载入为草稿', `data-wm-action="rollback" data-wm-id="${escape(definition.kind)}" data-wm-version="${Number(item.revision)}"`, 'small');
      return '<li><div class="wm-version-heading"><div><strong>V' + Number(item.revision) + '</strong>' +
        (current ? ' <span class="wm-status" data-state="enabled">当前发布版</span>' : '') +
        (item.publishedAt ? `<small class="wm-muted">${escape(time(item.publishedAt))}</small>` : '') +
        '</div>' + rollback + '</div>' + versionContent(item.definition) + '</li>';
    }).join('') + '</ol>' : empty('该流程发布后会在此显示版本记录。');
    const form = showModal(definition.name + '版本记录', content, close());
    bindActions(form);
  }

  function confirm(title, message, button, handler) {
    const form = showModal(title, `<p>${escape(message)}</p>`, cancel() + submit(button));
    form.onsubmit = event => submitForm(form, event, async () => handler());
  }

  function changeTemplate(definition, name, version) {
    const label = `「${definition.name}」`;
    const commands = {
      archive: ['移入回收站', `${label}将停止接受新申请，可从回收站恢复。`, '流程已移入回收站'],
      restore: ['恢复流程', `${label}将返回模板库。已发布流程可在模板库重新启用。`, '流程已恢复'],
      enable: ['启用流程', `${label}将开放给符合发起范围的员工。`, '流程已启用'],
      disable: ['停用流程', `${label}将停止接受新申请，已提交申请仍可处理。`, '流程已停用'],
      reset: ['重置预制模板', `系统默认配置将替换${label}的草稿。`, '预制模板已载入草稿'],
      rollback: ['载入历史版本', `${label}的 V${version} 将替换当前草稿，可编辑后重新发布。`, '历史版本已载入草稿'],
    };
    const [title, message, result] = commands[name];
    confirm(title, message, title, async () => {
      await api(target(definition.kind) + '/action', { method: 'POST', data: { action: name, ...(name === 'rollback' ? { revision: version } : {}) } });
      if (['archive','restore','enable','disable'].includes(name)) void syncWorkflowCatalog();
      closeDialog();
      flash(result);
      if (name === 'reset' || name === 'rollback') go({ kind: definition.kind });
      else await render();
    });
  }

  function resetAll() {
    confirm('重置全部预制模板', '系统默认配置将替换全部预制模板的草稿，并将已归档的预制模板带回模板库。', '重置全部', async () => {
      await api(endpoint + '/reset-all', { method: 'POST' });
      void syncWorkflowCatalog();
      closeDialog();
      flash('预制模板已重置为默认草稿');
      await render();
    });
  }

  function assignmentSubmit(form, payload) {
    form.onsubmit = event => submitForm(form, event, async values => {
      await api(endpoint + '/assignments', { method: 'PUT', data: payload(values) });
      closeDialog();
      flash('审批人员关系已保存');
      await render();
    });
  }

  function groupForm(id) {
    const existing = assignments.groups.find(item => String(item.id) === id);
    const selected = (existing?.members ?? []).map(id => ({id,label:labelOf(source.accounts,id)}));
    const form = showModal(existing ? '编辑审批组' : '新增审批组', '<div class="stack">' +
      field('审批组名称', input('name', existing?.name, 'required maxlength="60"')) +
      organizationPeoplePicker({name:'members',label:'审批组成员',selected,multiple:true}) +
      '</div>', cancel() + submit('保存审批组'));
    bindOrganizationPeoplePickers(form);
    assignmentSubmit(form, values => {
      const members = values.getAll('members').map(Number);
      if (!members.length) throw new Error('请至少选择一位审批组成员。');
      return { type: 'group', ...(existing && { id: existing.id }), name: values.get('name'), members };
    });
  }

  function preview(definition) {
    const initialOrganization = session.user?.primaryOrgId && orgUnits.length ? 'org:' + session.user.primaryOrgId : session.user?.organizationBranchId ?? 'group';
    const initiator = session.user;
    const people = source.accounts.map(account => ({ id: account.id, name: account.name, label: account.name + ' · ' + account.username }));
    const initiatorId = initiator.id;
    if (!people.some(person => String(person.id) === String(initiatorId))) {
      people.unshift({ id: initiatorId, name: initiator.name, label: initiator.name + '（当前账号）' });
    }
    const body = '<div class="stack"><div class="form-grid">' +
      field('模拟发起人', select('_previewInitiator', people, initiatorId)) +
      field('模拟发起部门', select('_previewOrganization', organizations, initialOrganization)) + '</div>' +
      '<section class="wm-preview-input"><h3>' + escape(definition.form.name) + '</h3>' +
      workflowFormFields(definition.form, { ...directories, preview: true, initiator }) + '</section><section data-wm-preview aria-live="polite"></section></div>';
    const form = showModal('预览测试', body, close() + submit('运行测试'));
    const getInitiator = () => people.find(person => String(person.id) === form.elements._previewInitiator.value);
    bindWorkflowFormFields(form, definition.form, getInitiator);
    form.onsubmit = event => submitForm(form, event, async values => {
      const resultBox = form.querySelector('[data-wm-preview]');
      resultBox.textContent = '';
      const result = await api(target(definition.kind) + '/preview', { method: 'POST', data: {
        ...definition, values: readWorkflowForm(form, definition.form, getInitiator()), initiatorId: values.get('_previewInitiator'),
        organization: values.get('_previewOrganization'),
      } });
      resultBox.innerHTML = '<h3>测试路径</h3>' + (result.steps?.length ? '<ol class="wm-preview-steps">' + result.steps.map(step =>
        `<li><span class="wm-status" data-state="${step.kind === 'end' ? 'enabled' : 'draft'}">${escape(nodeLabels[step.kind] ?? '节点')}</span><strong>${escape(step.name)}</strong></li>`).join('') + '</ol>' : empty('没有可显示的流程节点。'));
    });
  }
}
