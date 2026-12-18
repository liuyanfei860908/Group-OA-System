import { api, session } from './client.js';
import { avatarEditor, avatarMarkup, bindAvatarEditor } from './avatar.js?v=company-avatar-label';
import {
  btn, details, empty, errorBlock, escape, field, head, icon, input, passwordField, linkBtn, list, options,
  ordinary, pair, query, routeUrl, select, table,
} from './ui.js';

export const groupAvatarSource = organization => organization?.avatarRevision == null
  ? '' : '/api/organization/avatar?v=' + Number(organization.avatarRevision);

export const branchAvatarSource = branch => branch.avatarRevision == null
  ? '' : '/api/admin/branches/' + Number(branch.id) + '/avatar?v=' + Number(branch.avatarRevision);

function branchesByParent(items) {
  const children = new Map();
  for (const item of items) {
    const siblings = children.get(item.parentId) ?? [];
    siblings.push(item);
    children.set(item.parentId, siblings);
  }
  return children;
}

export function organizationParents(items, organization, excludedId) {
  const children = branchesByParent(items);
  function options(parent, prefix) {
    return (children.get(parent) ?? []).flatMap(item => {
      if (item.id === excludedId) return [];
      const name = prefix + item.name + (item.active ? '' : '（停用）');
      return [{ id: item.id, name }, ...options(item.id, name + ' › ')];
    });
  }
  return [{ id: 'group', name: organization.name }, ...options(null, '')];
}

const departmentType = unit => unit.companyBranchId == null ? 'group_department' : 'branch_department';
const unitStructure = unit => unit.kind === 'department' ? departmentType(unit) : unit.kind;
const unitTypeCode = unit => unit.organizationTypeCode ?? unitStructure(unit);
const sharedDepartmentType = (code, structure) => code === 'branch_department' || structure === null;
const isFlexibleDepartment = unit => unit.kind === 'department' && unit.organizationTypeId != null &&
  sharedDepartmentType(unit.organizationTypeCode, unit.organizationStructure);
const statuses = { employed: '在职', inactive: '停用', resigned: '离职' };
const series = { management: '管理岗', technical: '技术岗', functional: '职能岗' };
const leaderKinds = { primary: '正职负责人', deputy: '副职负责人' };
const views = { tree: '组织架构', people: '人员信息', posts: '组织岗位配置', roles: '角色权限' };
const apiPath = '/organization';
const url = params => routeUrl('branches', params);
const idOf = value => /^\d+$/.test(String(value ?? '')) ? Number(value) : null;
const submit = label => '<button type="submit" class="btn primary">' + escape(label) + '</button>';
const cancel = () => btn('取消', 'data-action="close"');
const attrs = (action, id) => 'data-org-action="' + action + '"' + (id == null ? '' : ' data-id="' + escape(id) + '"');
const smallAction = (label, action, id, extra = '') => btn(label, attrs(action, id), 'text small ' + extra);
const flag = (label, style) => '<span class="badge ' + style + '">' + escape(label) + '</span>';
const unitFlag = unit => unit.active ? (unit.effectiveActive === false ? flag('上级停用', 'returned') : flag('启用', 'active')) : flag('停用', 'returned');
const personFlag = person => flag(statuses[person.status] ?? person.status, person.status === 'employed' ? 'active' : 'returned');
const formGrid = body => '<div class="form-grid">' + body + '</div>';
const unitIcon = unit => icon(unit.kind === 'department' ? 'folder' : 'building');
const unitAvatar = unit => unit.avatarRevision == null ? '' :
  '/api/organization/units/' + Number(unit.id) + '/avatar?v=' + Number(unit.avatarRevision);
const personAvatar = person => person.hasAvatar ? '/api/organization/people/' + Number(person.id) + '/avatar' +
  query({ v: person.id === session.user?.id ? session.user.avatarVersion : undefined }) : '';
const read = (path, filters = {}) => api(apiPath + path + query(filters));
const write = (path, method, data) => api(apiPath + path, { method, data });

function treeGroups(items) {
  const itemIds = new Set(items.map(item => item.id));
  return branchesByParent(items.map(item => itemIds.has(item.parentId) ? item : { ...item, parentId: null }));
}

function treeOptions(items, include = () => true) {
  const grouped = treeGroups(items);
  function flatten(id, depth) {
    return (grouped.get(id) ?? []).flatMap(item => [
      ...(include(item) ? [{ ...item, label: '　'.repeat(depth) + item.name + (item.effectiveActive === false ? '（停用）' : '') }] : []),
      ...flatten(item.id, depth + 1),
    ]);
  }
  return flatten(null, 0);
}

function organizationPath(units, id) {
  const names = [];
  for (let unit = units.get(id); unit; unit = units.get(unit.parentId)) names.push(unit.name);
  return names.reverse().join(' / ');
}

function pickerTree(items) {
  const grouped = treeGroups(items);
  function branch(id) {
    const children = grouped.get(id);
    if (!children?.length) return '';
    return '<ul class="org-picker-tree">' + children.map(item => {
      const choice = '<button type="button" class="org-picker-scope" data-picker-unit="' + escape(item.id) +
        '" data-label="' + escape(item.name) + '">' + escape(item.name) + '</button>';
      return '<li>' + (grouped.has(item.id) ? '<details><summary>' + escape(item.name) + '</summary>' +
        choice + branch(item.id) + '</details>' : choice) + '</li>';
    }).join('') + '</ul>';
  }
  return '<button type="button" class="org-picker-scope" data-picker-unit="" data-label="全部可见组织">全部可见组织</button>' + branch(null);
}

function pages(result, params) {
  if (!result.total) return '';
  const page = Number(result.page || 1);
  const last = Math.max(1, Math.ceil(result.total / result.pageSize));
  return '<div class="org-pager"><span>共 ' + Number(result.total) + ' 条 · 第 ' + page + ' / ' + last + ' 页</span><div class="button-group">' +
    (page > 1 ? linkBtn('上一页', url({ ...params, page: page - 1 }), 'small') : '') +
    (page < last ? linkBtn('下一页', url({ ...params, page: page + 1 }), 'small') : '') + '</div></div>';
}

export function organizationPeoplePicker({ name, label, selected = [], multiple = false, orgId, postId, excludeId, transferTo }) {
  return '<div class="org-person-picker" data-org-picker data-name="' + escape(name) + '" data-multiple="' + multiple +
    '" data-org-id="' + escape(orgId) + '" data-post-id="' + escape(postId) + '" data-exclude-id="' + escape(excludeId) +
    '" data-transfer-to="' + escape(transferTo) + '">' +
    '<details><summary>' + escape(label) + '<span data-picker-summary></span></summary><div class="org-picker-body">' +
    '<ul class="org-picker-selected" aria-label="已选人员"></ul>' +
    '<div class="org-picker-filters"><details class="org-picker-org"><summary>组织<span data-picker-org-label>全部可见组织</span></summary>' +
    '<div class="org-picker-org-tree" data-picker-org></div></details>' +
    '<label class="field"><span>人员搜索</span><input type="search" placeholder="姓名、工号或账号" maxlength="100" data-picker-q></label>' +
    '<button type="button" class="btn small" data-picker-search>搜索</button></div><div data-picker-results aria-live="polite"></div></div></details>' +
    '<div data-picker-values>' + selected.filter(item => item?.id != null).map(item =>
      '<input type="hidden" name="' + escape(name) + '" value="' + escape(item.id) + '" data-label="' + escape(item.label ?? item.name) + '">').join('') +
    '</div></div>';
}

export function bindOrganizationPeoplePickers(root) {
  for (const picker of root.querySelectorAll('[data-org-picker]:not([data-picker-bound])')) {
    picker.dataset.pickerBound = '';
    const { name, multiple, orgId, postId, excludeId, transferTo } = picker.dataset;
    const disclosure = picker.querySelector('details');
    const scope = picker.querySelector('[data-picker-org]');
    const search = picker.querySelector('[data-picker-q]');
    const results = picker.querySelector('[data-picker-results]');
    const values = picker.querySelector('[data-picker-values]');
    const chosen = new Map([...values.children].map(item => [item.value, item.dataset.label]));
    let page = 1;
    let request = 0;
    let initialized = false;
    let chosenOrg = orgId;

    function updateSelection() {
      values.innerHTML = [...chosen].map(([id, label]) => '<input type="hidden" name="' + escape(name) +
        '" value="' + escape(id) + '" data-label="' + escape(label) + '">').join('');
      picker.querySelector('[data-picker-summary]').textContent = [...chosen.values()].join('、') || '请选择';
      picker.querySelector('.org-picker-selected').innerHTML = [...chosen].map(([id, label]) =>
        '<li><button type="button" class="btn small" data-picker-remove="' + escape(id) + '" aria-label="移除 ' +
        escape(label) + '">' + escape(label) + ' ' + icon('close') + '</button></li>').join('');
      for (const button of results.querySelectorAll('[data-picker-add]')) {
        button.setAttribute('aria-pressed', String(chosen.has(button.dataset.pickerAdd)));
      }
    }

    async function load() {
      const sequence = ++request;
      results.innerHTML = '<p class="org-muted">正在加载人员…</p>';
      try {
        const data = await read('/selector', { orgId: chosenOrg, postId, transferTo, q: search.value.trim(), page });
        if (sequence !== request) return;
        if (!initialized) {
          scope.innerHTML = pickerTree(data.units);
          picker.querySelector('[data-picker-org-label]').textContent =
            data.units.find(item => String(item.id) === chosenOrg)?.name ?? '全部可见组织';
          initialized = true;
        }
        const people = data.items.filter(item => String(item.id) !== excludeId);
        results.innerHTML = (people.length ? '<ul class="org-picker-results">' + people.map(item => {
          const affiliation = [item.username, item.orgName, item.postName].filter(Boolean).join(' · ');
          return '<li><button type="button" class="org-picker-option" data-picker-add="' + escape(item.id) + '" data-label="' +
            escape(item.name) + '" aria-pressed="false">' + ordinary(item.name) +
            (affiliation ? '<span class="org-picker-affiliation"> · ' + escape(affiliation) + '</span>' : '') + '</button></li>';
        }).join('') + '</ul>' : empty('未找到人员')) +
          '<div class="button-group">' +
          (page > 1 ? btn('上一页', 'data-picker-page="-1"', 'small') : '') +
          (page * data.pageSize < data.total ? btn('下一页', 'data-picker-page="1"', 'small') : '') + '</div>';
        updateSelection();
      } catch (error) {
        if (sequence === request) results.innerHTML = errorBlock(error.message);
      }
    }

    updateSelection();
    disclosure.addEventListener('toggle', () => { if (disclosure.open && !initialized) void load(); });
    const again = () => { page = 1; void load(); };
    search.addEventListener('keydown', event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      again();
    });
    picker.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button) return;
      const { pickerAdd, pickerRemove, pickerPage, pickerUnit, label } = button.dataset;
      if (button.hasAttribute('data-picker-search')) return again();
      if (pickerUnit != null) {
        chosenOrg = pickerUnit;
        picker.querySelector('[data-picker-org-label]').textContent = label;
        scope.closest('details').open = false;
        return again();
      }
      if (pickerPage) {
        page += Number(pickerPage);
        return void load();
      }
      if (pickerRemove) chosen.delete(pickerRemove);
      else if (pickerAdd) {
        const alreadyChosen = chosen.has(pickerAdd);
        if (multiple !== 'true') chosen.clear();
        if (alreadyChosen) chosen.delete(pickerAdd);
        else chosen.set(pickerAdd, label);
      } else return;
      updateSelection();
    });
  }
}

const treeExpansion = new Map();
const mountedTrees = new WeakMap();

export async function organizationPage(params = {}, actions) {
  const view = Object.hasOwn(views, params.view) ? params.view : 'tree';
  const { companyId, orgId, postId, status, q, page } = params;
  const treeFilters = { companyId: idOf(companyId), q: view === 'tree' ? q : '' };
  const tree = await read('/tree', treeFilters);
  const { items: roots, rootId, level, companies = [] } = tree;
  const group = level === 'group';
  const company = level === 'company';
  const canManageStructure = group || company;
  const typeCatalog = session.options.organizationTypes ?? [];
  const enabledTypes = typeCatalog.filter(type => type.active);
  const typeLabels = new Map(typeCatalog.map(type => [type.id, type.label]));
  const unitTypeLabel = unit => unit.kind === 'group' ? '集团' :
    unit.organizationTypeLabel ?? typeLabels.get(unitTypeCode(unit)) ?? (unit.kind === 'company' ? '分/子公司' : '部门');
  const tabKeys = ['tree', 'people'];
  if (group) tabKeys.push('roles');
  const activeView = tabKeys.includes(view) || (view === 'posts' && canManageStructure) ? view : 'tree';
  const unitId = idOf(orgId) ?? (activeView === 'tree' && (q || companyId) ? roots[0]?.id : rootId);
  const roleCatalog = group ? session.options.roles : [];
  const role = roleCatalog.find(item => item.id === params.role)?.id;
  const roleNames = new Map(roleCatalog.map(item => [item.id,item.label]));
  const personRoles = person => (person.roles ?? []).map(role => roleNames.get(role)).filter(Boolean).join('、');
  const branchCatalog = group ? session.options.branches : [];
  const permissionBranch = group && params.permissionBranch === 'group' ? 'group' :
    branchCatalog.find(item => String(item.id) === params.permissionBranch)?.id;
  const permissionSector = group ? idOf(params.permissionSector) : undefined;
  const peopleFilters = { companyId, orgId, status, postId, role, permissionBranch, permissionSector, q, page };
  const [current, people, directory, postDirectory] = await Promise.all([
    activeView === 'tree' && unitId ? read('/units/' + unitId) : null,
    activeView === 'tree' && unitId ? read('/people', { orgId: unitId, exact: 'true' }) :
      activeView === 'people' ? read('/people', peopleFilters) : null,
    activeView === 'people' || activeView === 'posts' ? read('/selector', { includeInactive: 'true' }) : null,
    activeView === 'people' || activeView === 'posts' ? read('/posts') : null,
  ]);

  const currentUnit = current?.unit;
  const peopleUnits = new Map((directory?.units ?? (currentUnit ? [...current.ancestors, currentUnit] : []))
    .map(unit => [unit.id, unit]));
  const personOrganization = person => organizationPath(peopleUnits, person.orgId) || person.orgName;
  const expansionKey = JSON.stringify([session.user.id, treeFilters.companyId]);
  const treeKey = JSON.stringify([expansionKey, q || '']);
  const previousTree = document.querySelector('[data-org-tree]');
  const previous = mountedTrees.get(previousTree);
  const sameTree = previous?.key === treeKey;
  const expanded = new Set(treeExpansion.get(expansionKey) ?? [Number(rootId)]);
  for (const unit of current?.ancestors ?? []) expanded.add(Number(unit.id));
  const indexed = new Map((current?.ancestors ?? []).map(item => [Number(item.id), item]));
  const loaded = new Map(sameTree && previous.unitId !== unitId ? previous.loaded : []);
  if (currentUnit) loaded.set(currentUnit.id, current.children);
  const branchErrors = new Map();
  async function loadChildren(id) {
    if (!loaded.has(id)) loaded.set(id, (await read('/tree', { parentId: id, companyId })).items);
    return loaded.get(id);
  }
  async function loadOpenBranches(items) {
    await Promise.all(items.filter(item => item.hasChildren && expanded.has(item.id)).map(async item => {
      try {
        await loadOpenBranches(await loadChildren(item.id));
      } catch (error) {
        branchErrors.set(item.id, error.message);
      }
    }));
  }
  if (activeView === 'tree' && !q) await loadOpenBranches(roots);
  const canEditUnit = unit => group || (company && unit.kind === 'department');
  const canMoveUnit = unit => unit.kind !== 'group' && canEditUnit(unit);
  const canAddChild = unit => unit.effectiveActive !== false && (group || (company && unit.kind !== 'group'));
  const canAssignPeople = Boolean(currentUnit && (group || (company && currentUnit.kind === 'department')));

  function unitHref(unit) {
    return url({ companyId, q, orgId: unit.id });
  }

  function treeNodes(items, nested = false) {
    return '<ul class="org-tree-list' + (nested ? ' org-tree-children' : '') + '">' + items.map(item => {
      indexed.set(Number(item.id), item);
      const open = !q && expanded.has(Number(item.id));
      const children = open && item.hasChildren && loaded.get(item.id);
      const branchError = open && branchErrors.get(item.id);
      const toggle = !q && item.hasChildren ?
        '<button type="button" class="org-tree-toggle" ' + attrs('expand', item.id) + ' aria-expanded="' + open +
        '" aria-label="' + (open ? '收起' : '展开') + escape(item.name) + '">' + icon('right') + '</button>' :
        '<span class="org-tree-spacer"></span>';
      const active = Number(item.id) === Number(currentUnit?.id);
      return '<li><div class="org-tree-row' + (active ? ' selected' : '') + '" data-tree-node="' + Number(item.id) + '"' +
        (canMoveUnit(item) && !q ? ' draggable="true"' : '') + '>' + toggle +
        '<a class="org-tree-link" draggable="false" href="' + escape(unitHref(item)) + '"' + (active ? ' aria-current="true"' : '') + '>' +
        unitIcon(item) +
        '<span>' + escape(item.name) + '</span>' + (item.effectiveActive === false || !item.active ? '<small>停用</small>' : '') +
        '</a></div><div data-tree-branch="' + Number(item.id) + '"' + (open ? '' : ' hidden') +
        (children ? ' data-state="ready">' + treeNodes(children, true) : '>' + (branchError ? errorBlock(branchError) : '')) + '</div></li>';
    }).join('') + '</ul>';
  }

  const tabs = '<nav class="tabs org-tabs" aria-label="组织架构管理">' + tabKeys.map(key =>
    '<a class="tab' + (key === activeView ? ' active' : '') + '" href="' + escape(url({ view: key === 'tree' ? '' : key })) +
    '"' + (key === activeView ? ' aria-current="page"' : '') + '>' + escape(views[key]) + '</a>').join('') + '</nav>';
  const companiesSelect = () => field('分 / 子公司', select('companyId', companies, companyId, '全部可见公司'));
  const filterSubmit = '<div class="button-group">' + submit('筛选') +
    linkBtn('重置', url({ view: activeView === 'tree' ? '' : activeView }), 'small') + '</div>';
  const unitLink = unit => '<a href="' + escape(unitHref(unit)) + '">' + escape(unit.name) + '</a>';

  function peopleTable(rows, selectable = false) {
    if (!selectable) return table([
      ['姓名 / 登录账号', person => '<div class="account-identity">' +
        (person.hasAvatar ? avatarMarkup(person.name, personAvatar(person)) : '') +
        '<span>' + pair(person.name, person.username) + '</span></div>'],
      ['主属组织', person => ordinary(personOrganization(person))],
      ['岗位 / 职级', person => pair(person.postName, person.grade)],
      ['职务', person => ordinary(leaderKinds[person.leaderKind])],
      ['状态', personFlag],
      ['操作', person => '<div class="org-person-actions">' + smallAction('档案', 'person-view', person.id) +
        (canAssignPeople ? smallAction('移出', 'person-remove', person.id, 'danger') : '') + '</div>'],
    ], rows, '暂无符合条件的人员');

    const summary = (label, value, secondary) => value ? '<span class="org-person-mobile-label" aria-hidden="true">' +
      label + '</span><span class="org-person-summary" title="' + escape([value,secondary].filter(Boolean).join(' · ')) + '">' +
      escape(value) + '</span>' + (secondary ? '<span class="secondary">' + escape(secondary) + '</span>' : '') :
      '<span class="org-person-empty">—</span>';
    const tableMarkup = table([
      ['选择', person => '<input type="checkbox" data-org-check value="' + Number(person.id) +
        '" aria-label="选择 ' + escape(person.name) + '">', 'org-person-select'],
      ['姓名 / 登录账号', person => '<div class="account-identity">' +
        avatarMarkup(person.name, personAvatar(person)) +
        '<span><strong title="' + escape(person.name) + '">' + escape(person.name) + '</strong><span class="secondary" title="' +
        escape(person.username) + '">' + escape(person.username) + '</span></span></div>', 'org-person-identity'],
      ['工号', person => summary('工号', person.employeeNo), 'org-person-employee-no'],
      ['主属组织', person => summary('主属组织', personOrganization(person)), 'org-person-unit'],
      ['岗位 / 职级 / 职务', person => {
        const duty = [person.grade, leaderKinds[person.leaderKind]].filter(Boolean).join(' · ');
        return summary('岗位 / 职级 / 职务', person.postName || duty, person.postName ? duty : '');
      }, 'org-person-post'],
      ...(group ? [['角色', person => summary('角色', personRoles(person)), 'org-person-roles']] : []),
      ['状态', personFlag, 'org-person-status'],
      ['操作', person => '<div class="org-person-actions">' + smallAction('档案', 'person-view', person.id) +
        smallAction('调动', 'person-transfer', person.id) +
        (group && person.status !== 'resigned' ? smallAction('授权', 'person-permissions', person.id) : '') +
        '</div>', 'org-person-operation'],
    ], rows, '暂无符合条件的人员');
    return '<div class="org-people-table">' + tableMarkup + '</div>';
  }

  function organizationTree() {
    const deleteButton = unit => btn('删除', attrs('unit-delete', unit.id), 'small danger');
    const canDeleteChild = current?.children.some(canMoveUnit);
    const actions = currentUnit ?
      (canAddChild(currentUnit) ? btn('新增下级', attrs('unit-add', unitId), 'primary', 'add') : '') +
      (canEditUnit(currentUnit) ? btn('编辑', attrs('unit-edit', unitId), 'small') : '') +
      (canMoveUnit(currentUnit) ? btn('调整归属 / 排序', attrs('unit-move', unitId), 'small', 'swap') +
        btn(currentUnit.active ? '停用' : '启用', attrs('unit-status', unitId), 'small') +
        (currentUnit.deletable ? deleteButton(currentUnit) : '') : '') : '';
    const content = currentUnit ? '<div class="org-unit"><section class="panel org-unit-header">' +
      '<div class="org-unit-heading"><span class="org-unit-glyph">' + unitIcon(currentUnit) + '</span><div><h2>' +
      escape(currentUnit.name) + '</h2><p class="org-muted">' + escape(unitTypeLabel(currentUnit)) + ' · ' +
      escape(currentUnit.code) + '</p></div>' + unitFlag(currentUnit) + '</div>' +
      '<div class="button-group">' + actions + '</div></section><div class="org-unit-body"><div class="org-unit-tables">' +
      '<section class="panel"><header class="panel-head"><h2>下级组织</h2></header>' +
      table([['组织', unitLink], ['编码', unit => ordinary(unit.code)], ['类型', unit => ordinary(unitTypeLabel(unit))],
        ['排序号', unit => ordinary(unit.sortOrder)], ['状态', unitFlag],
        ...(canDeleteChild ? [['操作', unit => canMoveUnit(unit) ? deleteButton(unit) : '—', 'org-unit-delete']] : [])],
      current.children, '暂无下级组织') + '</section>' +
      '<section class="panel"><header class="panel-head"><h2>直属人员</h2>' +
      (currentUnit.effectiveActive !== false && canAssignPeople
        ? btn('添加人员', attrs('person-assign'), 'primary small', 'add') : '') + '</header>' + peopleTable(people.items) +
      (people.total > people.items.length ? '<div class="org-pager"><span>共 ' + Number(people.total) + ' 人</span></div>' : '') + '</section></div>' +
      '<aside class="panel org-unit-details" aria-label="组织详情"><header class="panel-head"><h2>组织详情</h2></header>' +
      details([['上级组织', ordinary(currentUnit.parentName)], ['排序号', ordinary(currentUnit.sortOrder)],
        ['正职负责人', ordinary(currentUnit.leaderName)], ['副职负责人', ordinary(currentUnit.deputies?.map(item => item.name).join('、'))],
        ['关联人员数', ordinary(currentUnit.personCount)]]) +
      (canMoveUnit(currentUnit) && !currentUnit.deletable ? '<p class="org-muted org-delete-note">删除前需先处理下级组织、人员、岗位和业务关联。</p>' : '') +
      '</aside></div></div>' : '<section class="panel">' + empty('请选择组织节点') + '</section>';
    return '<div class="org-layout"><aside class="panel org-tree-panel" aria-label="组织导航"><header class="panel-head"><h2>组织导航</h2></header>' +
      '<form class="org-tree-filters" data-org-filter="tree">' + (companies.length > 1 || group ? companiesSelect() : '') +
      field('组织搜索', input('q', q, 'type="search" placeholder="名称或编码" maxlength="100"')) + filterSubmit +
      '</form><p class="org-tree-hint org-muted" role="status" data-org-drag-hint>' +
      (canManageStructure && !q ? '可拖动节点调整归属与顺序。' : '') + '</p>' +
      '<div class="org-tree-scroll" data-org-tree>' + (roots.length ? treeNodes(roots) : empty('未找到组织')) +
      '</div></aside>' + content + '</div>';
  }

  function directoryView() {
    const choices = directoryChoices(companyId, orgId);
    const extraCount = [postId, role, permissionBranch, permissionSector].filter(Boolean).length;
    return '<section class="panel org-list org-people-directory"><form class="org-people-filters" data-org-filter="people">' +
      '<div class="org-people-primary">' +
      field('人员搜索', input('q', q, 'type="search" placeholder="姓名、工号或账号" maxlength="100"'), 'org-people-search') +
      (canManageStructure ? companiesSelect() : '') +
      field('组织', select('orgId', choices.units, orgId, '全部可见组织')) +
      field('状态', select('status', list(statuses), status, '全部状态')) +
      '<div class="button-group">' + submit('筛选') +
      btn('更多筛选' + (extraCount ? '（' + extraCount + '）' : ''), attrs('people-filters') +
        ' aria-controls="org-people-extra" aria-expanded="' + Boolean(extraCount) + '"', 'small', 'down') +
      linkBtn('重置', url({ view: 'people' }), 'text small') + '</div></div>' +
      '<div class="org-people-extra" id="org-people-extra"' + (extraCount ? '' : ' hidden') + '>' +
      field('岗位', select('postId', choices.posts, postId, '全部岗位')) +
      (group ? field('角色', select('role', roleCatalog, role, '全部角色')) +
        field('权限范围', select('permissionBranch', [{ id:'group', label:'集团公司' }, ...branchCatalog], permissionBranch, '全部权限范围')) +
        field('业务板块', select('permissionSector', people.permissionSectors, permissionSector, '全部业务板块')) : '') +
      '</div></form>' +
      '<div class="org-list-toolbar"><div class="button-group">' + btn('新增人员', attrs('person-add'), 'primary small', 'add') +
      btn('导入 Excel', attrs('person-import'), 'small', 'in') +
      linkBtn('导出 Excel', '/api' + apiPath + '/people/export' + query({ ...peopleFilters, page: '' }), 'small', 'out') +
      '</div><div class="button-group">' + (people.items.length ? '<label class="org-check-all"><input type="checkbox" data-org-check-all>全选本页</label>' : '') +
      btn('批量调整', attrs('person-bulk') + ' disabled', 'small') + '</div></div>' +
      peopleTable(people.items, true) + pages(people, { ...peopleFilters, view: 'people' }) + '</section>';
  }

  function directoryChoices(company, organization) {
    const byId = new Map(directory.units.map(item => [Number(item.id), item]));
    const inScope = (item, id) => !id || isBelow(item, { id }, byId);
    return {
      units: treeOptions(directory.units, item => inScope(item, company)),
      posts: postDirectory.items.flatMap(item => {
        const owner = byId.get(Number(item.orgId));
        return inScope(owner, company) && inScope(owner, organization)
          ? [{ ...item, label: [item.name, owner?.name].filter(Boolean).join(' · ') }]
          : [];
      }),
    };
  }

  function positionsView() {
    const rows = postDirectory.items.filter(item => !orgId || String(item.orgId) === orgId);
    const unitNames = new Map(directory.units.map(unit => [unit.id, unit.name]));
    return '<section class="panel org-list"><form class="org-filters" data-org-filter="posts">' +
      field('部门', select('orgId', treeOptions(directory.units, item => item.kind === 'department'), orgId, '全部部门')) + filterSubmit +
      '</form><div class="org-list-toolbar">' + btn('新增岗位', attrs('post-add'), 'primary small', 'add') +
      (group ? linkBtn('岗位与职级字典', routeUrl('dictionaries', { category: 'position_names' }), 'small', 'file') : '') + '</div>' +
      table([['岗位', row => ordinary(row.name)], ['所属部门', row => ordinary(unitNames.get(row.orgId))], ['岗位序列', row => ordinary(series[row.series])],
        ['职级', row => ordinary(row.grade)], ['默认直属上级', row => ordinary(row.defaultSupervisorName)], ['状态', row => unitFlag(row)],
        ['操作', row => smallAction('编辑', 'post-edit', row.id) + smallAction('删除', 'post-delete', row.id, 'danger')]], rows, '暂无岗位') + '</section>';
  }

  function rolesView() {
    return '<section class="panel org-list"><div class="org-list-toolbar">' +
      linkBtn('人员授权', url({ view: 'people' }), 'primary small', 'people') + '</div>' + table([
      ['角色', role => ordinary(role.label)],
      ['权限范围', role => ({
        org_company_admin: '所属分公司', org_department_admin: '主属部门',
      })[role.id] ?? (role.groupOnly ? '集团公司' : role.branchOnly ? '授权分公司' : '集团公司或授权分公司')],
      ['岗位权限', role => ordinary(role.summary)],
      ['操作', role => linkBtn('查看成员', url({ view: 'people', role: role.id }), 'text small')],
    ], roleCatalog) + '</section>';
  }

  const html = '<section class="org-workspace" data-organization-workspace>' +
    head('组织架构管理') + tabs + ({ tree: organizationTree, people: directoryView, posts: positionsView, roles: rolesView })[activeView]() + '</section>';
  const scrollTop = sameTree ? previousTree.scrollTop : 0;
  const activeLink = sameTree && previousTree.contains(document.activeElement) ?
    document.activeElement.closest('.org-tree-link') : null;
  const focusedUnit = activeLink?.parentElement.dataset.treeNode;

  async function writeUnit(path, method, data) {
    const saved = await write(path, method, data);
    loaded.clear();
    return saved;
  }

  async function refresh(message) {
    actions.closeDialog();
    actions.flash(message);
    await actions.render();
  }

  function modal(title, body, label, handle) {
    const form = actions.showModal(title, body, label ? cancel() + submit(label) : '');
    bindOrganizationPeoplePickers(form);
    if (handle) form.onsubmit = event => actions.submitForm(form, event, handle);
    return form;
  }

  const getDirectory = () => directory ?? read('/selector', { includeInactive: 'true' });
  const getPosts = () => postDirectory ?? read('/posts');
  const choose = (id, name) => id ? [{ id, name: name || '人员 ' + id }] : [];
  const activeDepartments = (items, selected, allowCurrent = false) => treeOptions(items, item =>
    item.kind === 'department' && item.effectiveActive !== false && item.active !== false ||
      allowCurrent && String(item.id) === String(selected));

  async function unitEdit(existing) {
    const branch = existing ?? {};
    const typeStructure = new Map(typeCatalog.map(type => [type.id, type.organizationStructure]));
    const { units } = existing ? { units: [] } : await getDirectory();
    const byId = new Map(units.map(unit => [unit.id, unit]));
    const typesForParent = parent => !parent || parent.effectiveActive === false ? [] :
      enabledTypes.filter(type => sharedDepartmentType(type.id, type.organizationStructure) || type.organizationStructure === departmentType(parent) ||
        (group && parent.kind === 'group' && type.organizationStructure === 'company'));
    const parents = treeOptions(units, unit => typesForParent(unit).length > 0);
    if (!existing && !parents.length) throw new Error('暂无可用的上级组织，请检查组织状态及类型。');
    const initialTypes = typesForParent(currentUnit);
    const defaultType = (types, preferred) => types.find(type => type.id === preferred)?.id ??
      types.find(type => type.organizationStructure === preferred)?.id ?? types[0]?.id;
    const initialType = defaultType(initialTypes, currentUnit.kind === 'group' ? 'company' : departmentType(currentUnit));
    const selectedType = existing ? unitTypeCode(existing) : initialType;
    const choices = existing ? typeCatalog.filter(type => (type.organizationStructure === unitStructure(existing) ||
      (existing.kind === 'department' && sharedDepartmentType(type.id, type.organizationStructure))) &&
      (type.active || type.id === selectedType)) : initialTypes;
    if (existing?.organizationTypeLabel && !choices.some(type => type.id === selectedType)) {
      choices.push({ id: selectedType, label: existing.organizationTypeLabel + '（已删除）' });
    }
    const kindInput = existing?.kind === 'group' ? '' :
      field('组织类型', select('typeCode', choices, selectedType, '请选择组织类型', 'required'));
    const showAvatar = existing ? existing.kind !== 'department' :
      group && enabledTypes.some(type => type.organizationStructure === 'company');
    const picker = organizationPeoplePicker;
    const leaderScope = branch.id ?? currentUnit.id;
    const leaders = picker({ name: 'leaderId', label: '正职负责人', selected: choose(branch.leaderId, branch.leaderName), orgId: leaderScope }) +
      picker({ name: 'deputyIds', label: '副职负责人', multiple: true, orgId: leaderScope, selected: branch.deputies ?? [] });
    const parentControl = existing ? '' :
      field('上级组织', select('parentId', parents, currentUnit.id, '请选择上级组织', 'required'));
    let avatar;
    const form = modal(existing ? '编辑组织' : '新增组织', '<div class="stack organization-editor">' +
      formGrid(field('组织名称', input('name', branch.name, 'required maxlength="120"')) +
        field('组织编码', input('code', branch.code, 'required maxlength="64"')) + parentControl + kindInput +
        (branch.kind !== 'group' ? field('排序号', input('sortOrder', branch.sortOrder ?? 0, 'type="number" min="0" step="1" required')) +
          field('状态', select('active', list({ true: '启用', false: '停用' }), branch.active === false ? 'false' : 'true')) : '')) + leaders +
      (showAvatar ? '<div data-unit-avatar' + (!existing && typeStructure.get(initialType) !== 'company' ? ' hidden' : '') + '>' +
        avatarEditor(branch, { source: unitAvatar(branch), organization: true }) + '</div>' : '') +
      '</div>', '保存', async values => {
      const data = Object.fromEntries(values);
      data.kind = existing?.kind ?? (typeStructure.get(data.typeCode) === 'company' ? 'company' : 'department');
      if (data.kind !== 'group') {
        data.sortOrder = Number(data.sortOrder);
        data.active = data.active === 'true';
      }
      if (!existing) data.parentId = idOf(data.parentId);
      data.leaderId = idOf(values.get('leaderId'));
      data.deputyIds = values.getAll('deputyIds').map(idOf);
      if (data.kind !== 'department' && avatar) Object.assign(data, await avatar());
      const saved = await writeUnit('/units' + (existing ? '/' + branch.id : ''), existing ? 'PUT' : 'POST', data);
      if (existing) return refresh('组织信息已保存');
      actions.closeDialog();
      actions.flash('组织已新增');
      actions.navigate('branches' + query({ orgId: saved.id }));
    });
    if (showAvatar) avatar = bindAvatarEditor(form);
    if (!existing) {
      const type = form.elements.typeCode;
      const parent = form.elements.parentId;
      const avatarPanel = form.querySelector('[data-unit-avatar]');
      const updateAvatar = () => {
        if (avatarPanel) avatarPanel.hidden = typeStructure.get(type.value) !== 'company';
      };
      parent.addEventListener('change', () => {
        const currentType = type.value;
        const selectedParent = byId.get(idOf(parent.value));
        const choices = typesForParent(selectedParent);
        const preferred = selectedParent?.kind === 'group' && typeStructure.get(currentType) === 'company' ? 'company' :
          selectedParent && departmentType(selectedParent);
        const nextType = choices.some(item => item.id === currentType) ? currentType : defaultType(choices, preferred);
        type.innerHTML = options(choices, nextType, '请选择组织类型');
        updateAvatar();
      });
      type.addEventListener('change', updateAvatar);
    }
  }

  function isBelow(candidate, node, units) {
    let parent = candidate;
    while (parent) {
      if (Number(parent.id) === Number(node.id)) return true;
      parent = units.get(Number(parent.parentId));
    }
    return false;
  }

  function allowedParent(node, parent, units) {
    return Boolean(parent && parent.effectiveActive !== false && !isBelow(parent, node, units) &&
      (node.kind === 'company' ? parent.kind === 'group' :
        node.kind === 'department' && (isFlexibleDepartment(node) || departmentType(node) === departmentType(parent) ||
          enabledTypes.some(type => type.id === departmentType(parent) || type.id === 'branch_department'))));
  }

  async function moveDialog(node, target, beforeId) {
    const { units } = await getDirectory();
    const all = new Map(units.map(item => [Number(item.id), item]));
    const parents = treeOptions(units, item => allowedParent(node, item, all));
    if (target) {
      if (!parents.some(item => Number(item.id) === Number(target.id))) return;
      const relative = beforeId && indexed.get(Number(beforeId));
      modal('确认调整组织', '<p>将「' + escape(node.name) + '」移动到「' + escape(target.name) +
        '」下' + (relative ? '，排在「' + escape(relative.name) + '」之前' : '，置于同级末尾') + '。</p>',
      '确认调整', async () => finishMove(node, { parentId: target.id, beforeId }));
      return;
    }
    modal('调整归属 / 排序', formGrid(field('目标上级组织', select('parentId', parents, node.parentId, '请选择目标组织', 'required')) +
      field('排序号', input('sortOrder', node.sortOrder ?? 0, 'type="number" min="0" step="1" required'))), '确认调整',
    async values => finishMove(node, { parentId: idOf(values.get('parentId')), sortOrder: Number(values.get('sortOrder')) }));
  }

  async function finishMove(node, data) {
    await writeUnit('/units/' + node.id + '/move', 'PUT', data);
    if (!companyId) return refresh('组织位置已更新');
    actions.closeDialog();
    actions.flash('组织位置已更新');
    actions.navigate('branches' + query({ orgId: node.id }));
  }

  function unitStatus() {
    const next = !currentUnit.active;
    modal(next ? '启用组织' : '停用组织', '<p>确认' + (next ? '启用' : '停用') + '「' + escape(currentUnit.name) + '」？</p>' +
      (next ? '' : '<p class="org-muted">该组织及下级组织的人员将失去对应组织权限，历史记录保留。</p>'), next ? '确认启用' : '确认停用', async () => {
        await writeUnit('/units/' + unitId, 'PUT', { active: next });
        await refresh(next ? '组织已启用' : '组织已停用');
      });
  }

  function unitDelete(unit) {
    const name = escape(unit.name);
    if (!unit.deletable) {
      modal('删除组织', '<p>「' + name + '」还有下级组织、人员、岗位或业务关联，处理后才能删除。</p>');
      return;
    }
    modal('删除组织', '<p>确认删除「' + name + '」？</p>', '确认删除', async () => {
      await writeUnit('/units/' + unit.id, 'DELETE');
      if (unit.id !== currentUnit.id) return refresh('组织已删除');
      actions.closeDialog();
      actions.flash('组织已删除');
      actions.navigate('branches' + query({ companyId: unit.kind === 'company' ? '' : companyId, orgId: unit.parentId }));
    });
  }

  function personView(person, units, posts) {
    const byId = new Map(units.map(item => [item.id, item]));
    const postNames = new Map(posts.map(item => [item.id, item.name]));
    const affiliations = person.affiliations.map(item =>
      [byId.get(item.orgId)?.name, postNames.get(item.postId)].filter(Boolean).join(' · ')).filter(Boolean).join('、');
    const profile = '<div class="org-person-record"><div class="org-record-identity">' +
      avatarMarkup(person.name, personAvatar(person)) +
      '<h3>' + escape(person.name) + '</h3>' + personFlag(person) + '</div>' +
      '<div class="org-record-groups"><section class="org-record-basic"><h3>基本信息</h3>' + details([
        ['工号', ordinary(person.employeeNo)], ['登录账号', ordinary(person.username)],
        ['手机号', ordinary(person.phone)], ['入职日期', ordinary(person.entryDate)], ['邮箱', ordinary(person.email)],
      ]) + '</section><section class="org-record-employment"><h3>组织任职</h3>' + details([
        ['主属组织', ordinary(organizationPath(byId, person.orgId) || person.orgName)],
        ['岗位', ordinary(person.postName)], ['职级', ordinary(person.grade)],
        ['直属上级', ordinary(person.supervisorName)], ['负责人属性', ordinary(leaderKinds[person.leaderKind])],
        ['兼职组织与岗位', ordinary(affiliations)],
      ]) + '</section></div>' + (group ? '<section class="org-record-permissions"><h3>角色与权限</h3>' + details([
        ['角色', ordinary(personRoles(person))],
        ['权限范围', person.branchIds === null ? '集团公司' : ordinary(person.branchIds
          .map(id => branchCatalog.find(item => item.id === id)?.name).filter(Boolean).join('、'))],
        ['密码有效期', person.passwordNeverExpires ? '长期有效' : '30 天'],
      ]) + '</section>' : '') + '</div>';
    const buttons = btn('编辑档案', attrs('record-edit'), 'primary') +
      btn('人员调动', attrs('record-transfer'), '', 'swap') +
      (group && person.status !== 'resigned' ? btn('角色/权限授权', attrs('record-permissions')) : '') +
      (group && person.id !== session.user.id ? btn('删除账号', attrs('record-delete'), 'danger') : '');
    const form = actions.showModal('人员档案', profile, buttons);
    form.querySelector('[data-org-action="record-edit"]').onclick = () => personEditor(person, units, posts);
    form.querySelector('[data-org-action="record-transfer"]').onclick = () => personEditor(person, units, posts, true);
    const permissions = form.querySelector('[data-org-action="record-permissions"]');
    if (permissions) permissions.onclick = () => actions.editPermissions(person.id).catch(error => actions.flash(error.message));
    const remove = form.querySelector('[data-org-action="record-delete"]');
    if (remove) remove.onclick = () => actions.deletePerson(person);
  }

  function postChoices(posts, id, selected) {
    return posts.filter(item => id && (item.orgId == null || String(item.orgId) === String(id)) &&
      (item.assignable || String(item.id) === String(selected)));
  }

  const positionKey = post => String(post.positionNameId ?? post.name);

  function bindPersonnelPosition(form, posts, currentPostId) {
    const { orgId, positionName, postId } = form.elements;
    const initialOrg = orgId.value;
    const available = () => postChoices(posts, orgId.value, orgId.value === initialOrg ? currentPostId : null);
    function showGrades(selected) {
      const choices = available().filter(post => positionKey(post) === positionName.value);
      const counts = new Map();
      for (const post of choices) counts.set(post.grade, (counts.get(post.grade) ?? 0) + 1);
      const grades = choices.map(post => ({ id: post.id, label: (post.grade || '未设置职级') +
        (counts.get(post.grade) > 1 ? ' · ' + [series[post.series], post.orgId == null ? '集团通用' : '本组织']
          .filter(Boolean).join(' · ') : '') }));
      if (positionName.value) {
        for (const grade of session.options.jobGrades ?? []) {
          if (!counts.has(grade.label)) grades.push({ id: 'grade:' + grade.id, label: grade.label });
        }
      }
      postId.innerHTML = options(grades, selected ?? (grades.length === 1 ? grades[0].id : ''), '请选择职级');
      postId.disabled = !positionName.value;
      postId.required = Boolean(positionName.value);
    }
    function showPositions(selected) {
      const choices = available();
      const catalog = new Map((session.options.positionNames ?? []).map(item => [String(item.id), item]));
      for (const post of choices) {
        const key = positionKey(post);
        if (!catalog.has(key)) catalog.set(key, { id: key, label: post.name });
      }
      const currentPost = choices.find(post => post.id === selected);
      positionName.innerHTML = options([...catalog.values()], currentPost ? positionKey(currentPost) : '', '请选择岗位');
      positionName.disabled = !orgId.value;
      showGrades(currentPost?.id);
    }
    showPositions(currentPostId);
    orgId.addEventListener('change', () => showPositions(null));
    positionName.addEventListener('change', () => showGrades());
  }

  function assignPeople() {
    const destination = currentUnit.id;
    const form = modal('添加人员', '<div class="stack"><p>将选中人员的主属组织调整为「' +
      escape(organizationPath(peopleUnits, destination) || currentUnit.name) +
      '」。调动会清除原岗位、直属上级和原组织负责人关系。</p>' +
      organizationPeoplePicker({ name: 'ids', label: '现有人员', multiple: true, transferTo: destination }) +
      '</div>', '确认添加', async values => {
      const ids = values.getAll('ids').map(Number);
      if (!ids.length) throw new Error('请至少选择一名现有人员。');
      const { count } = await write('/units/' + destination + '/people', 'POST', { ids });
      if (ids.includes(session.user.id)) await actions.refreshUser();
      await refresh(count ? '已添加 ' + count + ' 人' : '所选人员已在当前组织');
    });
    form.querySelector('[data-org-picker] > details').open = true;
  }

  function removeDirectPerson(person, units) {
    if (person.orgId !== currentUnit.id) throw new Error('该人员的主属组织已变更，请刷新后重新选择。');
    const byId = new Map(units.map(unit => [unit.id, unit]));
    const targets = treeOptions(units, unit => unit.effectiveActive !== false && unit.id !== currentUnit.id &&
      (group || unit.kind === 'department')).map(unit => ({ id: unit.id, label: organizationPath(byId, unit.id) }));
    if (!targets.length) return modal('移出人员', '<p>当前权限范围内没有可调入的其他组织。</p>');
    const parent = targets.find(unit => unit.id === currentUnit.parentId)?.id;
    modal('移出人员', '<div class="stack"><p>将「' + escape(person.name) + '」移出当前组织。请选择新的主属组织。</p>' +
      field('调入组织', select('orgId', targets, parent, '请选择调入组织', 'required')) +
      '<p class="org-muted">调动会清除原岗位、直属上级和原组织负责人关系，原账号保留。</p></div>',
    '确认移出', async values => {
      await write('/people/' + person.id, 'PUT', { orgId: idOf(values.get('orgId')), sourceOrgId: currentUnit.id });
      if (person.id === session.user.id) await actions.refreshUser();
      await refresh('人员已移出当前组织');
    });
  }

  function personEditor(person, units, posts, transfer = false) {
    const defaults = person ?? { orgId: idOf(orgId) ?? (group ? rootId : null), status: 'employed' };
    const byId = new Map(units.map(unit => [unit.id, unit]));
    const organizations = group && !transfer ? treeOptions(units, unit => unit.effectiveActive ||
      (person && unit.id === person.orgId)) : activeDepartments(units, defaults.orgId, Boolean(person));
    const organizationChoices = organizations.map(unit => ({ ...unit,
      label: organizationPath(byId, unit.id) + (unit.effectiveActive === false ? '（停用）' : '') }));
    const primary = formGrid(field('主属组织', select('orgId', organizationChoices, defaults.orgId,
      '请选择主属组织', person && !person.orgId && !transfer ? '' : 'required')) +
      field('岗位', select('positionName', [], '', '请选择岗位')) +
      field('职级', select('postId', [], '', '请选择职级', 'disabled')));
    const supervisor = organizationPeoplePicker({ name: 'supervisorId', label: '直属上级', excludeId: defaults.id,
      selected: transfer ? [] : choose(defaults.supervisorId, defaults.supervisorName) });
    const profile = !transfer ? formGrid(field('姓名', input('name', defaults.name, 'required maxlength="120"')) +
      field('工号', input('employeeNo', defaults.employeeNo, (person && !person.employeeNo ? '' : 'required ') + 'maxlength="80"')) +
      field('登录账号', input('username', defaults.username, person ? 'readonly' : 'required maxlength="64" autocomplete="off"')) +
      field('手机号', input('phone', defaults.phone, 'type="tel" maxlength="32"')) +
      field('邮箱', input('email', defaults.email, 'type="email" maxlength="160"')) +
      field('入职日期', input('entryDate', defaults.entryDate, 'type="date"')) +
      field('负责人属性', select('leaderKind', list(leaderKinds), defaults.leaderKind, '普通人员')) +
      field('状态', select('status', list(statuses), defaults.status))) : '';
    const managesAccount = group && !transfer;
    const password = !transfer && (!person || managesAccount) ? formGrid(
      passwordField(person ? '重置密码（选填）' : '初始密码', 'password', 'minlength="8" maxlength="128" ' +
        'autocomplete="new-password" aria-describedby="person-password-rule"' + (person ? '' : ' required'), true) +
      (managesAccount ? '<label class="account-password-setting"><input type="checkbox" class="software-switch" role="switch" name="passwordNeverExpires"' +
        (defaults.passwordNeverExpires ? ' checked' : '') + '>密码长期有效</label>' : '') +
      '<small id="person-password-rule" class="secondary full">' + (person ? '按住眼睛图标可查看本次输入的新密码，留空则保留原密码。' : '') + escape(actions.passwordRule) + '</small>') : '';
    const account = password ? '<section class="stack"><h3>账号设置</h3>' + password +
      (managesAccount ? avatarEditor(defaults) : '') + '</section>' : '';
    const affiliationsMarkup = !transfer ? '<div class="org-affiliations"><div class="button-group"><strong>兼职组织与岗位</strong>' +
      btn('新增兼职', 'data-affiliation-add', 'small', 'add') + '</div><div data-affiliation-list></div></div>' : '';
    let readAvatar;
    const form = modal(transfer ? '人员调动' : person ? '编辑人员档案' : '新增人员', '<div class="stack">' +
      (transfer ? '<p>' + escape(person.name) + ' · 当前主属组织 ' +
        escape(organizationPath(byId, person.orgId) || person.orgName) + '</p>' : '') + profile + primary + supervisor +
      '<p class="org-muted">新增或调动时，可由所选岗位自动匹配默认直属上级。</p>' + affiliationsMarkup + account + '</div>',
    transfer ? '确认调动' : '保存', async values => {
      const data = Object.fromEntries([...values].filter(([key]) => !['affiliationOrg', 'affiliationPost', 'positionName'].includes(key)));
      if (person) delete data.username;
      if (!data.password) delete data.password;
      data.orgId = idOf(data.orgId);
      if (data.postId?.startsWith('grade:')) {
        data.positionNameId = idOf(values.get('positionName'));
        data.jobGradeId = idOf(data.postId.slice('grade:'.length));
        delete data.postId;
      } else data.postId = idOf(data.postId);
      const supervisorId = idOf(values.get('supervisorId'));
      if (supervisorId || !transfer && person?.supervisorId && Number(person.orgId) === data.orgId &&
        (person.postId ?? null) === data.postId) data.supervisorId = supervisorId;
      if (!transfer) {
        if (values.has('leaderKind')) data.leaderKind = data.leaderKind || null;
        data.affiliations = [...form.querySelectorAll('[data-affiliation-row]')].map(row => ({
          orgId: idOf(row.querySelector('.org-affiliation-unit').value), postId: idOf(row.querySelector('.org-affiliation-post').value),
        }));
      }
      if (managesAccount) {
        const neverExpires = values.has('passwordNeverExpires');
        if (!person || neverExpires !== person.passwordNeverExpires) data.passwordNeverExpires = neverExpires;
        else delete data.passwordNeverExpires;
        Object.assign(data, await readAvatar());
        if (!form.closest('dialog')?.open) return;
      }
      const saved = await write('/people' + (person ? '/' + person.id : ''), person ? 'PUT' : 'POST', data);
      if (saved.id === session.user.id) await actions.refreshUser();
      await refresh(transfer ? '人员调动已保存' : '人员档案已保存');
    });
    if (managesAccount) readAvatar = bindAvatarEditor(form);
    bindPersonnelPosition(form, posts, defaults.postId);
    const leader = form.elements.leaderKind;
    if (leader) {
      const updateLeader = () => {
        leader.disabled = units.find(unit => String(unit.id) === form.elements.orgId.value)?.kind !== 'department';
        if (!leader.disabled && String(defaults.orgId) !== form.elements.orgId.value) leader.value = '';
      };
      form.elements.orgId.addEventListener('change', updateLeader);
      updateLeader();
    }

    const holder = form.querySelector('[data-affiliation-list]');
    function addAffiliation(affiliation = {}) {
      const row = document.createElement('div');
      row.className = 'org-affiliation';
      row.dataset.affiliationRow = '';
      row.innerHTML = field('兼职部门', select('affiliationOrg', activeDepartments(units, affiliation.orgId, true),
        affiliation.orgId, '请选择部门', 'class="org-affiliation-unit" required')) +
        field('兼职岗位', select('affiliationPost', postChoices(posts, affiliation.orgId, affiliation.postId),
          affiliation.postId, '请选择岗位', 'class="org-affiliation-post"')) + btn('移除', 'data-affiliation-remove', 'small');
      bindPostOptions(row.querySelector('.org-affiliation-unit'), row.querySelector('.org-affiliation-post'), posts);
      row.querySelector('[data-affiliation-remove]').onclick = () => row.remove();
      holder.append(row);
    }
    if (holder) {
      for (const affiliation of defaults.affiliations ?? []) addAffiliation(affiliation);
      form.querySelector('[data-affiliation-add]').onclick = () => addAffiliation();
    }
  }

  async function bulkDialog(ids) {
    const [source, posts] = await Promise.all([getDirectory(), getPosts()]);
    const form = modal('人员批量调整', '<div class="stack"><p>已选 ' + ids.length + ' 人。</p>' +
      formGrid(field('调整至部门', select('orgId', activeDepartments(source.units), '', '保留原部门')) +
        field('设置岗位', select('postId', posts.items.filter(item => item.assignable).map(item => ({
          ...item, label: item.name + ' · ' + (source.units.find(unit => unit.id === item.orgId)?.name ?? ''),
        })), '', '请选择岗位')) + field('状态', select('status', list({ inactive: statuses.inactive }), '', '保留原状态'))) + '</div>',
    '确认调整', async values => {
      const data = { ids };
      const target = idOf(values.get('orgId'));
      if (target) data.orgId = target;
      const post = idOf(values.get('postId'));
      if (post) data.postId = post;
      if (values.get('status')) data.status = values.get('status');
      if (Object.keys(data).length === 1) throw new Error('请选择至少一项调整。');
      await write('/people/bulk', 'POST', data);
      await refresh('人员批量调整已保存');
    });
    const postLabels = [...form.elements.postId.options].slice(1).map(option => ({ id: option.value, label: option.textContent }));
    form.elements.orgId.onchange = () => {
      const org = form.elements.orgId.value;
      const ids = new Set(posts.items.filter(item => String(item.orgId) === org).map(item => String(item.id)));
      form.elements.postId.innerHTML = options(org ? postLabels.filter(item => ids.has(item.id)) : postLabels, '', '请选择岗位');
    };
  }

  function importDialog() {
    const form = modal('导入人员 Excel', '<div class="stack">' +
      '<div>' + linkBtn('下载人员导入模板', '/api' + apiPath + '/people/template', 'small', 'out') + '</div>' +
      field('人员表格', '<input type="file" name="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required>') +
      '<div data-org-import-errors aria-live="polite"></div></div>', '导入', async values => {
      const place = form.querySelector('[data-org-import-errors]');
      place.innerHTML = '';
      try {
        const result = await write('/people/import', 'POST', values);
        await refresh('已导入 ' + Number(result.count) + ' 人');
      } catch (error) {
        if (error.details?.errors?.length) place.innerHTML = '<ol class="org-import-errors">' + error.details.errors.map(item =>
          '<li>第 ' + escape(item.row) + ' 行：' + escape(item.message) + '</li>').join('') + '</ol>';
        throw error;
      }
    });
  }

  function positionEdit(post) {
    const item = post ?? { orgId: idOf(orgId), active: true };
    const includeCurrent = (items, id, label) => id != null && !items.some(entry => entry.id === id)
      ? [...items, { id, label: label + '（已停用）' }] : items;
    const names = includeCurrent(session.options.positionNames ?? [], item.positionNameId, item.name);
    const grades = includeCurrent(session.options.jobGrades ?? [], item.jobGradeId, item.grade);
    modal(post ? '编辑岗位' : '新增岗位', '<div class="stack">' + formGrid(
      field('所属部门', select('orgId', activeDepartments(directory.units, item.orgId, Boolean(post)), item.orgId, '请选择部门', 'required')) +
      field('岗位名称', select('positionNameId', names, item.positionNameId, '请选择岗位名称', 'required')) +
      field('岗位序列', select('series', list(series), item.series, '请选择岗位序列', 'required')) +
      field('职级', select('jobGradeId', grades, item.jobGradeId, '请选择职级', 'required')) +
      field('状态', select('active', list({ true: '启用', false: '停用' }), item.active ? 'true' : 'false'))) +
      organizationPeoplePicker({ name: 'defaultSupervisorId', label: '默认直属上级', selected: choose(item.defaultSupervisorId, item.defaultSupervisorName) }) +
      '</div>', '保存', async values => {
      const data = Object.fromEntries(values);
      data.orgId = idOf(data.orgId);
      data.defaultSupervisorId = idOf(data.defaultSupervisorId);
      data.active = data.active === 'true';
      await write('/posts' + (post ? '/' + post.id : ''), post ? 'PUT' : 'POST', data);
      await refresh('岗位已保存');
    });
  }

  function bind(root) {
    const scope = root.querySelector('[data-organization-workspace]');
    const treeElement = scope.querySelector('[data-org-tree]');
    if (treeElement) {
      mountedTrees.set(treeElement, { key: treeKey, unitId, loaded });
      if (!q) treeExpansion.set(expansionKey, expanded);
      treeElement.scrollTop = scrollTop;
      if (focusedUnit) treeElement.querySelector('[data-tree-node="' + focusedUnit + '"] .org-tree-link')?.focus({ preventScroll: true });
    }
    const hint = scope.querySelector('[data-org-drag-hint]');
    const hintText = hint?.textContent ?? '';
    const selectedIds = () => [...scope.querySelectorAll('[data-org-check]:checked')].map(box => Number(box.value));
    let dragging;
    let hovered;
    let overlayPending = false;
    async function populate(id) {
      const branch = treeElement.querySelector('[data-tree-branch="' + id + '"]');
      if (!branch || branch.dataset.state === 'ready' || branch.dataset.state === 'loading') return;
      branch.dataset.state = 'loading';
      if (!loaded.has(id)) branch.innerHTML = '<p class="org-muted">加载中…</p>';
      try {
        branch.innerHTML = treeNodes(await loadChildren(id), true);
        branch.dataset.state = 'ready';
        await Promise.all(loaded.get(id).filter(item => item.hasChildren && expanded.has(Number(item.id))).map(item => populate(Number(item.id))));
      } catch (error) {
        branch.innerHTML = errorBlock(error.message);
        branch.dataset.state = 'error';
      }
    }

    const peopleFilter = scope.querySelector('[data-org-filter="people"]');
    if (peopleFilter) {
      const fields = peopleFilter.elements;
      const chosenCompany = fields.companyId;
      if (chosenCompany) chosenCompany.onchange = () => {
        const choice = directoryChoices(fields.companyId.value, fields.orgId.value);
        fields.orgId.innerHTML = options(choice.units, fields.orgId.value, '全部可见组织');
        fields.orgId.dispatchEvent(new Event('change'));
      };
      fields.orgId.onchange = () => {
        const choice = directoryChoices(chosenCompany?.value, fields.orgId.value);
        fields.postId.innerHTML = options(choice.posts, fields.postId.value, '全部岗位');
      };
    }

    scope.addEventListener('submit', event => {
      const filter = event.target.dataset.orgFilter;
      if (!filter) return;
      event.preventDefault();
      const next = Object.fromEntries(new FormData(event.target));
      actions.navigate('branches' + query({ ...next, view: filter === 'tree' ? '' : filter }));
    });

    scope.addEventListener('change', event => {
      if (!event.target.matches('[data-org-check], [data-org-check-all]')) return;
      const all = scope.querySelector('[data-org-check-all]');
      const boxes = [...scope.querySelectorAll('[data-org-check]')];
      if (event.target === all) boxes.forEach(box => { box.checked = all.checked; });
      const selected = selectedIds().length;
      all.checked = selected === boxes.length;
      all.indeterminate = selected > 0 && selected < boxes.length;
      const bulk = scope.querySelector('[data-org-action="person-bulk"]');
      bulk.disabled = !selected;
      bulk.textContent = selected ? '批量调整（' + selected + '）' : '批量调整';
    });

    scope.addEventListener('click', async event => {
      const target = event.target.closest('[data-org-action]');
      if (!target) return;
      const { orgAction, id } = target.dataset;
      const key = idOf(id);
      if (orgAction === 'people-filters') {
        const advanced = peopleFilter.querySelector('#org-people-extra');
        advanced.hidden = !advanced.hidden;
        target.setAttribute('aria-expanded', String(!advanced.hidden));
        return;
      }
      if (orgAction === 'expand') {
        const branch = treeElement.querySelector('[data-tree-branch="' + key + '"]');
        const isOpen = branch.hidden;
        branch.hidden = !isOpen;
        target.setAttribute('aria-expanded', String(isOpen));
        target.setAttribute('aria-label', (isOpen ? '收起' : '展开') + indexed.get(key).name);
        if (isOpen) {
          expanded.add(key);
          void populate(key);
        } else expanded.delete(key);
        return;
      }
      if (overlayPending) return;
      overlayPending = true;
      try {
        if (orgAction === 'unit-add' || orgAction === 'unit-edit') await unitEdit(orgAction === 'unit-edit' ? currentUnit : undefined);
        if (orgAction === 'unit-move') await moveDialog(currentUnit);
        if (orgAction === 'unit-status') unitStatus();
        if (orgAction === 'unit-delete') {
          const unit = key === currentUnit?.id ? currentUnit : current?.children.find(child => child.id === key);
          if (unit && canMoveUnit(unit)) unitDelete(unit);
        }
        if (orgAction === 'person-import') importDialog();
        if (orgAction === 'person-bulk') await bulkDialog(selectedIds());
        if (orgAction === 'person-assign') assignPeople();
        if (orgAction === 'person-remove' && canAssignPeople) {
          const [person, source] = await Promise.all([read('/people/' + key), getDirectory()]);
          removeDirectPerson(person, source.units);
        }
        if (orgAction === 'person-permissions' && group) await actions.editPermissions(key);
        if (['person-add', 'person-view', 'person-transfer'].includes(orgAction)) {
          const [person, source, posts] = await Promise.all([key ? read('/people/' + key) : null, getDirectory(), getPosts()]);
          if (orgAction === 'person-view') personView(person, source.units, posts.items);
          else personEditor(person, source.units, posts.items, orgAction === 'person-transfer');
        }
        const post = postDirectory?.items.find(item => item.id === key);
        if (orgAction === 'post-add' || orgAction === 'post-edit') positionEdit(post);
        if (orgAction === 'post-delete') modal('删除岗位', '<p>确认删除「' + escape(post.name) + '」？</p>', '确认删除', async () => {
          await write('/posts/' + key, 'DELETE');
          await refresh('岗位已删除');
        });
      } catch (error) {
        actions.flash(error.message);
      } finally {
        overlayPending = false;
      }
    });

    function clearHover() {
      if (hovered) delete hovered.dataset.dropPosition;
      hovered = undefined;
      hint.textContent = hintText;
    }

    function dropTarget(event) {
      const row = event.target.closest('[data-tree-node]');
      const node = indexed.get(idOf(row?.dataset.treeNode));
      if (!node || !dragging || node.id === dragging.id || isBelow(node, dragging, indexed)) return null;
      const rect = row.getBoundingClientRect();
      const point = (event.clientY - rect.top) / rect.height;
      const position = point < .24 ? 'before' : point > .76 ? 'after' : 'inside';
      const parent = position === 'inside' ? node : indexed.get(Number(node.parentId));
      if (!allowedParent(dragging, parent, indexed)) return null;
      const siblings = position === 'after' ? [...row.closest('li').parentElement.children].map(item =>
        indexed.get(idOf(item.firstElementChild.dataset.treeNode))).filter(item => item.id !== dragging.id) : [];
      const beforeId = position === 'before' ? node.id : position === 'after' ?
        siblings[siblings.indexOf(node) + 1]?.id ?? null : null;
      return { row, node, parent, beforeId, position };
    }

    treeElement?.addEventListener('dragstart', event => {
      const row = event.target.closest('[data-tree-node][draggable="true"]');
      if (!row || event.target !== row) {
        event.preventDefault();
        return;
      }
      dragging = indexed.get(idOf(row.dataset.treeNode));
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', String(dragging.id));
    });
    treeElement?.addEventListener('dragover', event => {
      if (!dragging) return;
      const drop = dropTarget(event);
      clearHover();
      if (!drop) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      hovered = drop.row;
      hovered.dataset.dropPosition = drop.position;
      hint.textContent = drop.position === 'inside' ? '移入「' + drop.parent.name + '」' :
        '排在「' + drop.node.name + '」' + (drop.position === 'before' ? '之前' : '之后');
    });
    treeElement?.addEventListener('dragleave', event => {
      if (!treeElement.contains(event.relatedTarget)) clearHover();
    });
    treeElement?.addEventListener('drop', async event => {
      const drop = dropTarget(event);
      if (!drop || overlayPending) return;
      event.preventDefault();
      const node = dragging;
      dragging = undefined;
      clearHover();
      overlayPending = true;
      try {
        await moveDialog(node, drop.parent, drop.beforeId);
      } catch (error) {
        actions.flash(error.message);
      } finally {
        overlayPending = false;
      }
    });
    treeElement?.addEventListener('dragend', () => { dragging = undefined; clearHover(); });
  }

  return { html, bind };
}
