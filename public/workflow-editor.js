import { btn, escape, field, icon, input, list, select } from './ui.js';
import { conditionOperators } from './workflow-fields.js';
import { prepareAvatar } from './avatar.js?v=workflow-icon';

const kinds = {
  start: { name: '开始节点', summary: '设置流程发起范围', icon: 'in', group: '基础节点' },
  end: { name: '结束节点', summary: '记录流程结果与归档通知', icon: 'out', group: '基础节点' },
  approval: { name: '人工审批', summary: '由指定人员审核申请', icon: 'check', group: '审批核心' },
  cc: { name: '抄送节点', summary: '通知相关人员知晓', icon: 'people', group: '审批核心' },
  condition: { name: '条件分支', summary: '按表单数据决定下一步', icon: 'swap', group: '流程控制' },
  parallel: { name: '并行分支', summary: '完成各分支后汇合', icon: 'grid', group: '流程控制' },
  subflow: { name: '子流程', summary: '运行另一个已发布流程', icon: 'folder', group: '流程控制' },
};

const editableKeys = ['name', 'category', 'icon', 'iconImage', 'nodes', 'form', 'initiator', 'channels'];
const zoomLevels = [.1, .25, .5, .75, 1, 1.25, 1.5, 1.75, 2];
const width = 168;
const height = 62;
const maxX = 1120;
const maxY = 1600;
const coord = (value, max) => Math.max(0, Math.min(max, Math.round(value)));
const nameOf = node => node?.name || kinds[node?.kind]?.name || '未连接';
const edgeKey = (id, index = -1) => id + ':' + index;
const isValueFree = operator => operator === 'empty' || operator === 'notEmpty';
const branchLabels = { ...conditionOperators, empty: '为空', notEmpty: '不为空' };
const startModes = { all: '全员', users: '指定人员', organizations: '指定组织', roles: '指定角色' };
const action = (label, value, className, glyph) => btn(label, 'data-we-action="' + value + '"', className, glyph);
const attributes = key => 'data-we-property="' + key + '"';

function comparisonOperators(type) {
  if (['number', 'date', 'time'].includes(type)) return ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'empty', 'notEmpty'];
  if (['text', 'textarea', 'phone', 'address'].includes(type)) return ['eq', 'ne', 'contains', 'empty', 'notEmpty'];
  if (type === 'checkbox') return ['contains', 'empty', 'notEmpty'];
  if (['file', 'image', 'dateRange', 'detail', 'ledgerProject', 'ledgerContract', 'paymentContract', 'paymentType'].includes(type)) return ['empty', 'notEmpty'];
  return ['eq', 'ne', 'empty', 'notEmpty'];
}

function comparisonOptions(item) {
  if (!Array.isArray(item?.options) || !['select', 'radio', 'checkbox'].includes(item.type)) return null;
  return item.options.map(option => typeof option === 'string' ? { id: option, label: option } :
    { id: option.value ?? option.id, label: option.label ?? option.value });
}

function nodeGlyph(kind) {
  return '<span class="we-glyph" data-kind="' + kind + '">' + icon(kinds[kind].icon) + '</span>';
}

function paletteMarkup() {
  return ['基础节点', '审批核心', '流程控制'].map(group => '<section class="we-palette-group">' +
    '<h3>' + group + '</h3>' +
    Object.entries(kinds).filter(([, kind]) => kind.group === group).map(([key, kind]) =>
      '<button type="button" class="we-palette-item" data-we-component="' + key + '" draggable="' + (key !== 'start') + '"' +
      (key === 'start' ? ' title="每个流程只能有一个开始节点，点击定位"' : '') + '>' +
      nodeGlyph(key) + '<span><strong>' + kind.name + '</strong><small>' + kind.summary + '</small></span></button>').join('') + '</section>').join('');
}

function allEdges(nodes) {
  return nodes.flatMap(node => node.kind === 'end' ? [] : [
    { id: edgeKey(node.id), source: node.id, target: node.next, index: -1,
      label: node.kind === 'condition' ? '默认' : node.kind === 'parallel' ? '汇合' : '' },
    ...(node.rules ?? []).map((rule, index) => ({
      id: edgeKey(node.id, index), source: node.id, target: rule.target, index, label: '条件 ' + (index + 1),
    })),
    ...(node.branches ?? []).map((target, index) => ({
      id: edgeKey(node.id, index), source: node.id, target, index, label: '分支 ' + (index + 1),
    })),
  ]);
}

function connector(x, y, toX, toY, bend = 0) {
  const curve = Math.max(30, Math.min(112, Math.abs(toX - x) / 2));
  return 'M' + x + ',' + y + ' C' + (x + curve) + ',' + (y + bend) + ' ' +
    (toX - curve) + ',' + (toY + bend) + ' ' + toX + ',' + toY;
}

function layoutNodes(nodes) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const outbound = new Map();
  const incoming = new Map(nodes.map(node => [node.id, 0]));
  for (const edge of allEdges(nodes).filter(edge => byId.has(edge.target))) {
    if (!outbound.has(edge.source)) outbound.set(edge.source, new Set());
    if (outbound.get(edge.source).has(edge.target)) continue;
    outbound.get(edge.source).add(edge.target);
    incoming.set(edge.target, incoming.get(edge.target) + 1);
  }
  const queue = nodes.filter(node => !incoming.get(node.id));
  const depths = new Map(queue.map(node => [node.id, 0]));
  for (const node of queue) {
    for (const target of outbound.get(node.id) ?? []) {
      depths.set(target, Math.max(depths.get(target) ?? 0, depths.get(node.id) + 1));
      incoming.set(target, incoming.get(target) - 1);
      if (!incoming.get(target)) queue.push(byId.get(target));
    }
  }
  const used = new Map();
  for (const node of [...queue, ...nodes.filter(node => incoming.get(node.id))]) {
    const depth = depths.get(node.id) ?? 0;
    let column = depth % 6;
    const band = Math.floor(depth / 6);
    let placement = Math.max(used.get(column) ?? 0, band);
    if (placement > 17) {
      column = Array.from({ length: 6 }, (_, index) => index).sort((a, b) => (used.get(a) ?? 0) - (used.get(b) ?? 0))[0];
      placement = used.get(column) ?? 0;
    }
    used.set(column, placement + 1);
    node.x = 28 + column * 204;
    node.y = coord(48 + placement * 90, maxY);
  }
}

export function workflowEditor({
  definition, accounts = [], organizations = [], orgUnits = [], positions = [], jobGrades = [], roles = [], groups = [], templates = [], deliveryChannels = [],
  formHtml, bindForm, onSave, onPreview, flash,
}) {
  const markerId = 'we-arrow-' + crypto.randomUUID();
  const html = '<section class="panel we-editor" aria-label="流程设计器">' +
    '<header class="we-header"><div class="we-title"><span class="we-title-icon">' + icon('swap') + '</span><div>' +
    '<h2 data-we-title></h2><p data-we-status role="status"></p></div></div>' +
    '<nav class="we-tabs" aria-label="编辑视图">' +
    action('流程画布', 'flow', '', 'grid') + action('申请表单', 'form', '', 'file') +
    action('全局设置', 'settings', '', 'settings') + '</nav></header>' +
    '<div class="we-messages" data-we-messages hidden><div data-we-errors aria-live="polite"></div></div>' +
    '<div class="we-body" data-we-body>' +
    '<aside class="we-palette" aria-label="节点组件库"><h3>节点组件库</h3>' +
    '<label class="we-search">' + icon('search') + '<input type="search" autocomplete="off" placeholder="搜索节点" aria-label="搜索节点"></label>' +
    '<div class="we-palette-items">' + paletteMarkup() + '<p class="we-muted" data-we-no-results hidden>没有匹配的节点。</p></div>' +
    '<p class="we-palette-hint">拖到画布或单击添加</p></aside>' +
    '<div class="we-workspace"><div class="we-viewport" tabindex="0" aria-label="工作流画布">' +
    '<div class="we-stage"><svg class="we-lines" role="group" aria-label="连线"></svg><div class="we-cards"></div>' +
    '<div class="we-guide we-guide-x" hidden></div><div class="we-guide we-guide-y" hidden></div></div>' +
    '</div><div class="we-connection" role="status" hidden></div>' +
    '<button type="button" class="we-minimap" title="点击缩略图定位" aria-label="缩略图。按 Enter 查看全图"><svg aria-hidden="true"></svg></button>' +
    '<div class="we-zoom" aria-label="画布视图">' + action('−', 'zoom-out', 'we-zoom-button', '') +
    action('100%', 'zoom-reset', 'we-zoom-value') + action('+', 'zoom-in', 'we-zoom-button') +
    action('适应视图', 'fit', 'we-zoom-fit') + '</div></div>' +
    '<aside class="we-inspector" aria-label="属性配置"></aside></div>' +
    '<section class="we-form" aria-label="申请表单" hidden></section>' +
    '<footer class="we-footer"><div class="we-tools" aria-label="画布操作">' +
    action('撤销', 'undo', 'small') + action('重做', 'redo', 'small') +
    action('自动布局', 'layout', 'small', 'grid') + action('手形', 'hand', 'small') +
    '</div><div class="we-publish">' + action('预览测试', 'preview', 'small') +
    action('保存草稿', 'save', 'small') + action('发布流程', 'publish', 'primary small') + '</div></footer></section>';

  return { html, bind };

  function bind(container) {
    const root = container.matches('.we-editor') ? container : container.querySelector('.we-editor');
    const find = selector => root.querySelector(selector);
    const body = find('.we-body');
    const viewport = find('.we-viewport');
    const stage = find('.we-stage');
    const lines = find('.we-lines');
    const cards = find('.we-cards');
    const inspector = find('.we-inspector');
    const form = find('.we-form');
    const minimap = find('.we-minimap');
    const miniature = minimap.querySelector('svg');
    const guideX = find('.we-guide-x');
    const guideY = find('.we-guide-y');
    const errors = find('[data-we-errors]');
    const connectionLabel = find('.we-connection');
    const button = name => find('[data-we-action="' + name + '"]');
    const organizationsList = [{ id: 'group', label: '集团' }, ...organizations];
    const organizationChoices = values => orgUnits.length ? [...orgUnits,
      ...organizationsList.filter(item => values.some(value => String(value) === String(item.id))) ] : organizationsList;
    const postChoices = positions.map(post => ({id:post.id,label:[post.name,post.grade,post.organization].filter(Boolean).join(' · ')}));
    let model = structuredClone(definition);
    const reviewerOptions = () => accounts.filter(account => !model.published || !Array.isArray(account.approveKinds) ||
      account.approveKinds.includes(model.kind));
    model.initiator ??= { mode: 'all', values: [] };
    model.channels ??= [];
    model.icon ??= '';
    model.category ??= '其他';
    let saved = snapshot();
    const undo = [];
    const redo = [];
    const aligned = new Set();
    let selection = null;
    let panel = 'flow';
    let linked = null;
    let pointer = null;
    let zoom = 1;
    let view = { x: 0, y: 0 };
    let mapBounds;
    let space = false;
    let hand = false;
    let busy = false;
    let showValidation = false;
    let serverError = '';

    button('zoom-out').setAttribute('aria-label', '缩小画布');
    button('zoom-in').setAttribute('aria-label', '放大画布');
    button('zoom-reset').setAttribute('title', '还原至 100%');
    button('hand').setAttribute('title', '切换平移模式（也可按住空格拖动）');
    button('undo').setAttribute('title', '撤销（Ctrl / ⌘ + Z）');
    button('redo').setAttribute('title', '重做（Ctrl / ⌘ + Shift + Z）');

    function snapshot() {
      return JSON.stringify(Object.fromEntries(editableKeys.map(key => [key, model[key]])));
    }

    const byId = id => model.nodes.find(node => node.id === id);
    const canDelete = node => node && node.kind !== 'start' &&
      (node.kind !== 'end' || model.nodes.filter(item => item.kind === 'end').length > 1);
    function fields() {
      const items = (model.form?.fields ?? []).filter(item => !['title', 'note'].includes(item.type));
      const derivesTravelDays = model.kind === 'travel' && !items.some(item => item.key === 'days') &&
        ['startDate', 'endDate'].every(key => items.some(item => item.key === key && item.type === 'date'));
      return [
        { key: 'organization', label: '申请人所属部门', type: 'organization' }, ...items,
        ...(derivesTravelDays ? [{ key: 'days', label: '出差天数', type: 'number', step: 1 }] : []),
      ];
    }
    const graphEdges = () => allEdges(model.nodes);
    const selectedEdge = () => typeof selection === 'string' ? graphEdges().find(edge => edge.id === selection) : null;
    const selectedNode = () => byId(selection) ?? byId(selectedEdge()?.source);
    const defaultRule = target => ({ field: 'organization', operator: 'eq', value: '', target });

    function remember(before) {
      if (before === snapshot()) return;
      undo.push(before);
      if (undo.length > 20) undo.shift();
      redo.length = 0;
      serverError = '';
    }

    function update(change, renderInspector = true) {
      const before = snapshot();
      change();
      remember(before);
      render(renderInspector);
    }

    function undoOrRedo(from, to) {
      if (!from.length || busy) return;
      to.push(snapshot());
      Object.assign(model, JSON.parse(from.pop()));
      serverError = '';
      cancelLink();
      aligned.clear();
      if (!selectedNode()) selection = null;
      render();
      if (panel === 'form') drawForm();
    }

    function positionView() {
      stage.style.transform = 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + zoom + ')';
      viewport.style.backgroundSize = (20 * zoom) + 'px ' + (20 * zoom) + 'px';
      viewport.style.backgroundPosition = view.x + 'px ' + view.y + 'px';
      button('zoom-reset').textContent = Math.round(zoom * 100) + '%';
      button('zoom-in').disabled = zoom >= 2;
      button('zoom-out').disabled = zoom <= .1;
      drawMinimap();
    }

    function localPoint(clientX, clientY) {
      const rect = viewport.getBoundingClientRect();
      return { x: (clientX - rect.left - view.x) / zoom, y: (clientY - rect.top - view.y) / zoom };
    }

    function setZoom(value, x = viewport.clientWidth / 2, y = viewport.clientHeight / 2) {
      value = Math.max(.1, Math.min(2, value));
      view = { x: x - (x - view.x) * value / zoom, y: y - (y - view.y) * value / zoom };
      zoom = value;
      positionView();
    }

    function frame(nodes, max = 1) {
      if (!nodes.length || !viewport.clientWidth || !viewport.clientHeight) return;
      const left = Math.min(...nodes.map(node => node.x));
      const top = Math.min(...nodes.map(node => node.y));
      const spanX = Math.max(...nodes.map(node => node.x)) + width - left;
      const spanY = Math.max(...nodes.map(node => node.y)) + height - top;
      zoom = Math.max(.1, Math.min(max, (viewport.clientWidth - 80) / spanX, (viewport.clientHeight - 105) / spanY));
      view = {
        x: (viewport.clientWidth - spanX * zoom) / 2 - left * zoom,
        y: Math.max(42, (viewport.clientHeight - 36 - spanY * zoom) / 2) - top * zoom,
      };
      positionView();
    }

    function drawMinimap() {
      const pad = 24;
      const left = Math.min(0, ...model.nodes.map(node => node.x)) - pad;
      const top = Math.min(0, ...model.nodes.map(node => node.y)) - pad;
      const right = Math.max(210, ...model.nodes.map(node => node.x + width)) + pad;
      const bottom = Math.max(115, ...model.nodes.map(node => node.y + height)) + pad;
      mapBounds = { left, top, right, bottom };
      miniature.setAttribute('viewBox', [left, top, right - left, bottom - top].join(' '));
      miniature.innerHTML = graphEdges().map(edge => {
        const from = byId(edge.source), to = byId(edge.target);
        return from && to ? '<line x1="' + (from.x + width) + '" y1="' + (from.y + height / 2) + '"' +
          ' x2="' + to.x + '" y2="' + (to.y + height / 2) + '"></line>' : '';
      }).join('') + model.nodes.map(node => '<rect class="we-mini-node" data-kind="' + escape(node.kind) + '" x="' + node.x +
        '" y="' + node.y + '" width="' + width + '" height="' + height + '" rx="5"></rect>').join('') +
        '<rect class="we-mini-window" x="' + (-view.x / zoom) + '" y="' + (-view.y / zoom) +
        '" width="' + (viewport.clientWidth / zoom) + '" height="' + (viewport.clientHeight / zoom) + '"></rect>';
    }

    function drawLines() {
      const routes = graphEdges();
      lines.innerHTML = '<defs><marker id="' + markerId + '" markerWidth="9" markerHeight="8" refX="8" refY="4" orient="auto" markerUnits="userSpaceOnUse">' +
        '<path d="M0 0 L9 4 L0 8 Z" fill="context-stroke"></path></marker></defs>' +
        routes.map(edge => {
          const from = byId(edge.source), to = byId(edge.target);
          if (!from || !to) return '';
          const parallel = routes.filter(candidate => candidate.source === edge.source && candidate.target === edge.target);
          const offset = (parallel.indexOf(edge) - (parallel.length - 1) / 2) * 20;
          const startX = from.x + width + 6, endX = to.x - 8;
          const startY = from.y + height / 2, endY = to.y + height / 2;
          const label = nameOf(from) + ' → ' + nameOf(to) + (edge.label ? '，' + edge.label : '');
          const path = connector(startX, startY, endX, endY, offset * 1.5);
          return '<g class="we-edge" data-we-edge="' + escape(edge.id) + '" data-conditional="' + (edge.index >= 0) +
            '" tabindex="0" role="button" aria-pressed="' + (selection === edge.id) + '" aria-label="' + escape(label) + '">' +
            '<path class="we-edge-hit" d="' + path + '"></path><path class="we-edge-stroke" d="' + path + '" marker-end="url(#' + markerId + ')"></path>' +
            (edge.label ? '<text x="' + ((startX + endX) / 2) + '" y="' + ((startY + endY) / 2 - 8 + offset) + '" text-anchor="middle">' +
            edge.label + '</text>' : '') + '</g>';
        }).join('') + '<path class="we-edge-preview" marker-end="url(#' + markerId + ')" hidden></path>';
      drawLinkPreview();
    }

    function drawLinkPreview() {
      const from = byId(linked?.source);
      const path = lines.querySelector('.we-edge-preview');
      if (!path) return;
      path.toggleAttribute('hidden', !from || !linked.point);
      if (from && linked.point) path.setAttribute('d', connector(
        from.x + width + 6, from.y + height / 2, linked.point.x, linked.point.y,
      ));
    }

    function cardMarkup(node) {
      const number = node.kind === 'approval' ? (node.reviewers?.length ?? 0) : (node.recipients?.length ?? 0);
      const meta = {
        start: '开始',
        approval: node.assignment?.mode && node.assignment.mode !== 'users'
          ? '按分配规则审批' : number ? '审批人 ' + number + ' 位' : '请选择审批人',
        cc: number ? '抄送 ' + number + ' 位' : '未指定抄送对象',
        condition: (node.rules?.length ?? 0) + ' 条条件、默认路径',
        parallel: (node.branches?.length ?? 0) + ' 条并行分支',
        subflow: templates.find(template => template.kind === node.workflowKind)?.name || '请选择子流程',
        end: node.outcome === 'rejected' ? '已驳回' : '已通过',
      };
      const id = escape(node.id);
      return '<div class="we-card" data-we-node="' + id + '" data-kind="' + escape(node.kind) + '">' +
        '<button type="button" class="we-card-main" aria-label="' + escape(nameOf(node)) + '" title="拖动移动节点，按住 Shift 选择多个">' +
        nodeGlyph(node.kind) + '<span class="we-card-content"><strong>' + escape(nameOf(node)) + '</strong><small>' +
        escape(meta[node.kind]) + '</small></span></button>' +
        (node.kind !== 'start' ? '<button type="button" class="we-anchor we-anchor-in" data-we-port="in" aria-label="连入' +
          escape(nameOf(node)) + '" title="连入节点"></button>' : '') +
        (node.kind !== 'end' ? '<button type="button" class="we-anchor we-anchor-out" data-we-port="out" aria-label="从' +
          escape(nameOf(node)) + '连出" title="拖到目标节点，或点击后再选目标"></button>' : '') +
        (canDelete(node) ? '<button type="button" class="we-card-remove" data-we-remove="' + id +
          '" aria-label="删除' + escape(nameOf(node)) + '" title="删除节点">' + icon('close') + '</button>' : '') + '</div>';
    }

    function positionCard(card, node) {
      card.style.left = node.x + 'px';
      card.style.top = node.y + 'px';
    }

    function drawCards(issues) {
      cards.innerHTML = model.nodes.map(cardMarkup).join('');
      for (const card of cards.children) {
        const id = card.dataset.weNode;
        positionCard(card, byId(id));
        card.classList.toggle('we-invalid', issues.some(issue => issue.id === id) ||
          serverError.includes('「' + nameOf(byId(id)) + '」'));
      }
      markSelection();
    }

    function markSelection() {
      for (const card of cards.children) {
        const id = card.dataset.weNode;
        const selected = id === selection || aligned.has(id);
        card.querySelector('.we-card-main').setAttribute('aria-pressed', String(selected));
        card.classList.toggle('we-selected', selected);
        card.classList.toggle('we-link-source', id === linked?.source);
      }
      viewport.classList.toggle('we-linking', Boolean(linked));
      for (const element of lines.querySelectorAll('[data-we-edge]')) {
        element.setAttribute('aria-pressed', String(element.dataset.weEdge === selection));
      }
    }

    function pick(id, extend = false) {
      if (extend && byId(id)) {
        if (!aligned.size && byId(selection)) aligned.add(selection);
        if (aligned.has(id) && aligned.size > 1) {
          aligned.delete(id);
          id = [...aligned].at(-1);
        } else aligned.add(id);
      } else aligned.clear();
      selection = id;
      if (panel === 'settings') panel = 'flow';
      drawTabs();
      markSelection();
      drawInspector();
    }

    function choices(label, values, items, type) {
      const selected = new Set(values.map(String));
      const choices = [
        ...items.map(item => ({ ...item, id: item.id ?? item.key })),
        ...values.filter(id => !items.some(item => String(item.id ?? item.key) === String(id)))
          .map(id => ({ id, label: '原选项 #' + id + '（不可用）' })),
      ];
      return '<fieldset class="we-choices"><legend>' + label + '</legend><div>' +
        (choices.length ? choices.map(item => '<label><input type="checkbox" data-we-choice="' + type + '" data-id="' + escape(item.id) +
          '"' + (selected.has(String(item.id)) ? ' checked' : '') + '><span>' + escape(item.label ?? item.name) +
          (item.username ? '<small>' + escape([item.username, item.organization].filter(Boolean).join(' / ')) + '</small>' : '') +
          '</span></label>').join('') : '<p class="we-muted">' +
          (type === 'reviewers' ? '请先在账号权限中授权此流程的审批人。' : '暂无可选人员或范围。') + '</p>') + '</div></fieldset>';
    }

    const choose = (label, key, items, value, placeholder) => field(label, select(key, items, value, placeholder, attributes(key)));
    const nodeText = (label, key, value, limit) => field(label, input(key, value, 'maxlength="' + limit + '" ' + attributes(key)));
    const check = (label, key, value) => '<label class="we-check"><input type="checkbox" ' + attributes(key) +
      (value ? ' checked' : '') + '>' + label + '</label>';
    const targetChoices = node => model.nodes.filter(item => item.kind !== 'start' && item.id !== node.id)
      .map(item => ({ id: item.id, label: nameOf(item) }));

    function initiatorMarkup() {
      const { mode, values } = model.initiator;
      const sources = { users: accounts, organizations: organizationChoices(values), roles };
      return choose('发起人范围', 'initiator-mode', list(startModes), mode) +
        (mode === 'all' ? '' : choices(startModes[mode], values, sources[mode] ?? [], 'initiator'));
    }

    function globalMarkup() {
      return '<h3>流程设置</h3>' +
        nodeText('流程名称', 'flow-name', model.name, 100) +
        choose('流程分类', 'flow-category', ['人事', '财务', '行政', '其他'].map(id => ({ id, label: id })), model.category || '其他') +
        (model.iconImage ? '<div class="button-group"><img src="'+escape(model.iconImage)+'" alt="" width="32" height="32">'+
          action('移除图标','remove-icon','small')+'</div>' : '') +
        field('流程图标','<input type="file" data-we-property="flow-icon-file" accept="image/jpeg,image/png,image/webp">') +
        initiatorMarkup() + choices('外部通知', model.channels, deliveryChannels.map(id=>({
          id, label:id==='wecom'?'企业微信':'钉钉',
        })), 'channels') + '<p class="we-muted">站内消息始终启用。机器人配置完成后可勾选相应渠道。</p>';
    }

    function ruleValueInput(rule, item) {
      if (!item || isValueFree(rule.operator)) return '';
      const source = {
        organization: item.key === 'organization' ? organizationChoices([rule.value]) : organizationsList,
        org: organizationsList, person: accounts,
      }[item.type];
      const choices = source ?? comparisonOptions(item);
      if (choices) {
        return choose('比较值', 'rule-value', choices, rule.value, '请选择');
      }
      const type = ['number', 'date', 'time'].includes(item.type) ? item.type : 'text';
      return field('比较值', input('rule-value', rule.value, 'type="' + type + '" maxlength="200" ' +
        (type === 'number' ? 'step="any" ' : '') + attributes('rule-value')));
    }

    function ruleMarkup(node, index, inline = true) {
      const rule = node.rules[index];
      const available = fields();
      const item = available.find(item => item.key === rule.field);
      if (!item && rule.field) available.push({ key: rule.field, label: '已移除字段 (' + rule.field + ')' });
      const operators = comparisonOperators(item?.type).map(id => ({ id, label: branchLabels[id] }));
      return '<fieldset class="we-rule" data-we-rule="' + index + '"><legend>条件 ' + (index + 1) + '</legend>' +
        choose('判断字段', 'rule-field', available.map(item => ({ id: item.key, label: item.label })), rule.field, '请选择字段') +
        choose('比较方式', 'rule-operator', operators, rule.operator) + ruleValueInput(rule, item) +
        choose('命中后转到', 'rule-target', targetChoices(node), rule.target, '请选择下一节点') +
        '<div class="we-rule-actions">' +
        (inline && index > 0 ? btn('上移', 'data-we-reorder="' + index + '"', 'small') : '') +
        btn('删除条件', 'data-we-delete-rule="' + index + '"', 'danger small') + '</div></fieldset>';
    }

    function nodeMarkup(node) {
      let markup = '<div class="we-inspector-title">' + nodeGlyph(node.kind) + '<h3>' + kinds[node.kind].name + '</h3>' +
        (canDelete(node) ? action('删除', 'delete', 'danger small') : '') + '</div>' +
        nodeText('节点名称', 'name', nameOf(node), 80);
      if (node.kind === 'start') markup += initiatorMarkup();
      if (node.kind === 'approval') markup += approvalMarkup(node);
      if (node.kind === 'cc') {
        const mode=node.recipientSelection?.mode??'users';
        const sources={organizations:organizationChoices(node.recipientSelection?.values ?? []),roles,positions:postChoices};
        markup+=choose('抄送范围','recipient-mode',list({users:'指定人员',organizations:'指定组织',roles:'指定角色',positions:'指定岗位'}),mode)+
          (mode==='users'?choices('抄送对象',node.recipients??[],accounts,'recipients'):
            choices('抄送对象',node.recipientSelection.values,sources[mode],'recipient-scope'))+
          (['organizations','positions'].includes(mode) ? check('包含兼职人员','recipient-affiliations',node.recipientSelection.includeAffiliations) : '')+
          choose('抄送时机','timing',list({enter:'到达节点时',end:'流程结束时'}),node.timing??'enter')+
          check('允许抄送对象加签', 'allowCountersign', node.allowCountersign);
      }
      if (node.kind === 'end') markup += choose('结束状态', 'outcome', list({ approved: '审批通过', rejected: '审批驳回' }),
        node.outcome ?? 'approved') + choices('归档通知对象', node.recipients ?? [], accounts, 'recipients');
      if (node.kind === 'condition') markup += '<p class="we-muted">依次检查条件，命中首条即转入对应节点。</p>' +
        (node.rules ?? []).map((_, index) => ruleMarkup(node, index)).join('') + action('添加条件', 'add-rule', 'small', 'add');
      if (node.kind === 'parallel') markup += '<p class="we-muted">从节点锚点拉出至少两条连线，各分支应在同一节点汇合。</p>' +
        (node.branches ?? []).map((id, index) => '<div class="we-parallel-row">' +
          branchTarget(node, id, index) + btn('删除', 'data-we-delete-branch="' + index + '"', 'danger small') + '</div>').join('');
      if (node.kind === 'subflow') markup += choose('子流程模板', 'workflowKind', templates
        .filter(template => template.kind !== model.kind)
        .map(template => ({ id: template.kind, label: template.name ?? template.label })), node.workflowKind, '请选择子流程');
      if (node.kind !== 'end') markup += choose(node.kind === 'condition' ? '默认路径' : node.kind === 'parallel' ? '汇合节点' : '下一节点', 'next',
        targetChoices(node), node.next, '请选择下一节点');
      return markup;
    }

    function approvalMarkup(node) {
      const assignmentModes = { users: '指定人员', department: '部门负责人', roles: '指定角色', self: '发起人自选',
        supervisor: '直属上级', group: '审批角色组', organizations:'指定组织', positions:'指定岗位', grades:'指定职级' };
      const { mode: assigned = 'users', values = [] } = node.assignment ?? {};
      const returnTo = node.returnTo ?? 'applicant';
      const legacyGrades = assigned === 'grades' ? values.filter(value => typeof value === 'string') : [];
      const grades = [
        ...jobGrades.filter(grade => grade.active || values.includes(grade.id))
          .map(grade => ({ id: grade.id, label: grade.label + (grade.active ? '' : '（已停用）') })),
        ...legacyGrades.map(label => ({ id: 'legacy-grade:' + label, label: label + '（旧职级）' })),
      ];
      const selectedValues = assigned === 'grades' ?
        values.map(value => typeof value === 'string' ? 'legacy-grade:' + value : value) : values;
      const sources = { roles, group:groups, organizations:organizationChoices(values), positions:postChoices, grades };
      return choose('审批人类型', 'assignment-mode', list(assignmentModes), assigned) +
        (assigned === 'users' ? choices('审批人', node.reviewers ?? [], reviewerOptions(), 'reviewers') : '') +
        (sources[assigned] ? choices(assignmentModes[assigned], selectedValues, sources[assigned], 'assignees') : '') +
        (['organizations','positions','grades'].includes(assigned) ?
          check('包含兼职人员','assignment-affiliations',node.assignment.includeAffiliations) : '') +
        choose('审批方式', 'mode', list({ any: '或签（任一人同意）', all: '会签（所有人同意）' }), node.mode ?? 'any') +
        check('允许退回', 'allowReturn', node.allowReturn !== false) +
        (node.allowReturn !== false ? choose('退回目标', 'returnTo', list({
          applicant: '发起人', previous: '上一审批节点', node: '指定审批节点', end: '驳回并结束流程',
        }), returnTo) : '') +
        (node.allowReturn !== false && returnTo === 'node' ? choose('指定审批节点', 'returnTarget',
          targetChoices(node).filter(item => byId(item.id).kind === 'approval'), node.returnTarget, '请选择') : '') +
        check('允许转办', 'allowTransfer', node.allowTransfer === true) +
        check('允许加签', 'allowCountersign', node.allowCountersign === true) +
        check('允许查看后续节点', 'allowNext', node.allowNext !== false) +
        check('审批意见必填', 'requireOpinion', node.requireOpinion === true) +
        '<details class="we-advanced"><summary>超时与表单权限</summary><div>' +
        field('审批时限（小时）', input('timeoutHours', node.timeoutHours || '', 'type="number" min="1" max="8760" step="1" ' + attributes('timeoutHours'))) +
        choose('超时动作', 'timeoutAction', list({ remind: '提醒', approve: '自动通过', reject: '自动驳回' }),
          node.timeoutAction ?? (model.category === '财务' ? 'remind' : 'approve')) +
        (model.form?.fields ?? []).filter(item => !['title', 'note'].includes(item.type)).map(item =>
          field(item.label, select('field-permission', list({ ...(!item.calculation && !item.valueSource && { edit: '可编辑' }), read: '只读', hidden: '隐藏' }),
            node.fieldPermissions?.[item.key] === 'hidden' ? 'hidden' : item.calculation || item.valueSource ? 'read' : node.fieldPermissions?.[item.key] ?? 'read',
            undefined, attributes('field-permission') + ' data-field="' + escape(item.key) + '"'))).join('') +
        '</div></details>';
    }

    const branchTarget = (node, target, index) => field('分支 ' + (index + 1), select('branch-target', targetChoices(node), target,
      '请选择', attributes('branch-target') + ' data-index="' + index + '"'));

    function edgeMarkup(node, edge) {
      return '<div class="we-inspector-title">' + icon('swap') + '<h3>连线设置</h3>' + action('移除连线', 'delete', 'danger small') +
        '</div><p class="we-route"><strong>' + escape(nameOf(node)) + '</strong><span>→</span><strong>' +
        escape(nameOf(byId(edge.target))) + '</strong></p>' +
        (edge.index < 0 ? choose(edge.label || '下一节点', 'next', targetChoices(node), edge.target, '请选择下一节点') :
          node.kind === 'parallel' ? branchTarget(node, edge.target, edge.index) : ruleMarkup(node, edge.index, false));
    }

    function drawInspector() {
      const node = selectedNode(), edge = selectedEdge();
      const keepAdvanced = inspector.dataset.selection === selection && inspector.querySelector('.we-advanced[open]');
      inspector.dataset.selection = selection ?? '';
      if (aligned.size > 1) inspector.innerHTML = '<h3>对齐节点</h3><p class="we-muted">已选择 ' + aligned.size + ' 个节点</p>' +
        '<div class="we-tools">' + action('水平对齐', 'align-y', 'small') + action('垂直对齐', 'align-x', 'small') + '</div>';
      else inspector.innerHTML = edge ? edgeMarkup(node, edge) : node ? nodeMarkup(node) : globalMarkup();
      if (keepAdvanced) inspector.querySelector('.we-advanced')?.setAttribute('open', '');
    }

    function drawForm() {
      form.innerHTML = formHtml ? formHtml(structuredClone(model.form)) : '';
      bindForm?.(form, structuredClone(model.form), nextForm => {
        if (busy) return;
        const before = snapshot();
        model.form = structuredClone(nextForm);
        remember(before);
        drawStatus();
        drawValidation();
      });
    }

    function drawTabs() {
      const showForm = panel === 'form';
      body.hidden = showForm;
      form.hidden = !showForm;
      button('layout').hidden = showForm;
      button('hand').hidden = showForm;
      for (const name of ['flow', 'form', 'settings']) button(name).setAttribute('aria-pressed', String(panel === name));
    }

    function switchPanel(next) {
      cancelLink();
      panel = next;
      if (next === 'settings') {
        selection = null;
        aligned.clear();
      }
      drawTabs();
      if (next === 'form') drawForm();
      else {
        markSelection();
        drawInspector();
        positionView();
      }
    }

    function drawStatus() {
      find('[data-we-title]').textContent = model.name || '未命名流程';
      const dirty = saved !== snapshot();
      const published = model.published ?? model.revision > 0;
      const revision = published ? '已发布第 ' + model.revision + ' 版' : '尚未发布';
      const draft = dirty ? '有未保存修改' : (model.hasDraft ?? model.draftRevision > 0) ? '已保存草稿' : '';
      find('[data-we-status]').textContent = [revision, draft].filter(Boolean).join(' / ');
      button('undo').disabled = busy || !undo.length;
      button('redo').disabled = busy || !redo.length;
      for (const name of ['layout', 'preview', 'save', 'publish']) button(name).disabled = busy;
    }

    function graphIssues() {
      const issues = [];
      const add = (id, message) => issues.push({ id, message });
      const nodes = model.nodes;
      const edges = graphEdges();
      const allowedFields = new Map(fields().map(item => [item.key, item]));
      if (!model.name?.trim()) add('', '请填写流程名称。');
      if (model.initiator.mode !== 'all' && !model.initiator.values.length) add('start', '请选择允许发起流程的范围。');
      if (!byId('start')) add('', '流程缺少开始节点。');
      if (!nodes.some(node => node.kind === 'end')) add('', '流程缺少结束节点。');
      for (const node of nodes) {
        const title = '「' + nameOf(node) + '」';
        if (node.kind === 'approval') {
          const assignment = node.assignment ?? { mode: 'users' };
          if (assignment.mode === 'users' && !node.reviewers?.length) add(node.id, title + '尚未指定审批人。');
          if (['roles','group','organizations','positions','grades'].includes(assignment.mode) &&
            !assignment.values?.length) add(node.id, title + '尚未指定审批范围。');
          if (node.allowReturn !== false && node.returnTo === 'node' && !byId(node.returnTarget)) add(node.id, title + '尚未指定退回目标。');
        }
        if (node.kind === 'condition' && !node.rules?.length) add(node.id, title + '尚未添加条件。');
        if (node.kind === 'parallel' && (new Set(node.branches).size < 2 || node.branches?.includes(node.next))) {
          add(node.id, title + '须设置两条不同的分支和独立的汇合节点。');
        }
        if (node.kind === 'subflow' && !node.workflowKind) add(node.id, title + '尚未选择子流程。');
        for (const [index, rule] of (node.rules ?? []).entries()) {
          const item = allowedFields.get(rule.field);
          if (!item || !comparisonOperators(item.type).includes(rule.operator) ||
            !isValueFree(rule.operator) && !String(rule.value ?? '').trim()) {
            add(node.id, title + '的条件 ' + (index + 1) + ' 尚未配置完整。');
          } else if (!isValueFree(rule.operator) && comparisonOptions(item)?.every(option => String(option.id) !== String(rule.value))) {
            add(node.id, title + '的条件 ' + (index + 1) + ' 引用了已移除的选项「' + rule.value + '」，请重新选择比较值。');
          }
        }
      }
      for (const edge of edges) {
        if (!edge.target || edge.target === 'start' || !byId(edge.target)) {
          add(edge.source, '「' + nameOf(byId(edge.source)) + '」的' + (edge.label || '下一路径') + '未连接。');
        }
      }
      const visiting = new Set(), visited = new Set();
      function visit(id) {
        if (visiting.has(id)) {
          add(id, '「' + nameOf(byId(id)) + '」处存在循环连线。');
          return;
        }
        if (visited.has(id)) return;
        visited.add(id);
        visiting.add(id);
        for (const edge of edges) if (edge.source === id && byId(edge.target)) visit(edge.target);
        visiting.delete(id);
      }
      if (byId('start')) visit('start');
      for (const node of nodes) if (!visited.has(node.id)) add(node.id, '「' + nameOf(node) + '」未连接到开始节点。');
      return issues;
    }

    function drawValidation() {
      const issues = showValidation ? graphIssues() : [];
      const serverNode = model.nodes.find(node => serverError.includes('「' + nameOf(node) + '」'));
      errors.innerHTML = (serverError ? '<p role="alert">' + escape(serverError) +
        (serverNode ? btn('定位节点', 'data-we-jump="' + escape(serverNode.id) + '"', 'text small') : '') + '</p>' : '') +
        (issues.length ? '<details open><summary>发现 ' + issues.length + ' 项配置问题</summary><ul>' +
          issues.map(issue => '<li>' + (issue.id ? btn(issue.message, 'data-we-jump="' + escape(issue.id) + '"', 'text small') :
            escape(issue.message)) + '</li>').join('') + '</ul></details>' : '');
      find('[data-we-messages]').hidden = !(serverError || issues.length);
      return issues;
    }

    function render(renderInspector = true) {
      const issues = drawValidation();
      drawCards(issues);
      drawLines();
      if (renderInspector) drawInspector();
      drawStatus();
      positionView();
    }

    function addNode(kind, point) {
      if (kind === 'start') {
        if (byId('start')) jump('start');
        return;
      }
      if (!kinds[kind]) return;
      if (model.nodes.length >= 52) {
        serverError = '一个流程最多可包含 52 个节点。';
        drawValidation();
        return;
      }
      if (!point) {
        const origin = localPoint(viewport.getBoundingClientRect().left + viewport.clientWidth / 2,
          viewport.getBoundingClientRect().top + viewport.clientHeight / 2);
        const available = ({ x, y }) => !model.nodes.some(node =>
          Math.abs(node.x - x) < width + 18 && Math.abs(node.y - y) < height + 12);
        const candidates = Array.from({ length: 6 * 18 }, (_, slot) => ({
          x: 24 + (slot % 6) * 190, y: 30 + Math.floor(slot / 6) * 84,
        }));
        const preferred = { x: coord(origin.x - width / 2, maxX), y: coord(origin.y - height / 2, maxY) };
        point = available(preferred) ? preferred : candidates.find(available) ?? preferred;
      }
      const node = {
        id: crypto.randomUUID(), kind, name: kinds[kind].name,
        x: coord(point.x, maxX), y: coord(point.y, maxY),
        ...(kind === 'end' ? { outcome: 'approved', recipients: [] } : { next: '' }),
        ...(kind === 'approval' ? { reviewers: [], allowReturn: true, mode: 'any' } : {}),
        ...(kind === 'condition' ? { rules: [] } : {}),
        ...(kind === 'cc' ? { recipients: [], timing: 'enter' } : {}),
        ...(kind === 'parallel' ? { branches: [] } : {}),
      };
      update(() => {
        model.nodes.push(node);
        aligned.clear();
        selection = node.id;
      });
      if (view.x + (node.x + width) * zoom > viewport.clientWidth || view.x + node.x * zoom < 0 ||
        view.y + (node.y + height) * zoom > viewport.clientHeight || view.y + node.y * zoom < 0) frame([node]);
    }

    function deleteNode(node) {
      if (!canDelete(node)) return;
      cancelLink();
      update(() => {
        model.nodes = model.nodes.filter(item => item.id !== node.id);
        for (const other of model.nodes) {
          if (other.next === node.id) other.next = '';
          if (other.returnTarget === node.id) other.returnTarget = '';
          if (other.branches) other.branches = other.branches.filter(id => id !== node.id);
          for (const rule of other.rules ?? []) if (rule.target === node.id) rule.target = '';
        }
        aligned.clear();
        selection = null;
      });
    }

    function deleteSelection() {
      if (aligned.size > 1) return;
      const edge = selectedEdge();
      const node = selectedNode();
      if (!edge) {
        deleteNode(node);
        return;
      }
      update(() => {
        if (edge.index < 0) node.next = '';
        else if (node.kind === 'parallel') node.branches.splice(edge.index, 1);
        else node.rules[edge.index].target = '';
        selection = node.id;
      });
    }

    function startLink(id) {
      const from = byId(id);
      if (!from || from.kind === 'end') return;
      linked = { source: from.id };
      connectionLabel.hidden = false;
      connectionLabel.textContent = '选择「' + nameOf(from) + '」的目标节点，按 Esc 取消';
      markSelection();
    }

    function cancelLink() {
      linked = null;
      connectionLabel.hidden = true;
      markSelection();
      drawLinkPreview();
    }

    function completeLink(target) {
      const source = byId(linked?.source);
      const to = byId(target);
      if (!source || !to || target === 'start' || source.id === target) return;
      const existing = graphEdges().find(edge => edge.source === source.id && edge.target === target);
      cancelLink();
      if (existing) {
        pick(existing.id);
        return;
      }
      if (source.kind === 'condition' && source.next && source.rules?.length >= 12 && source.rules.every(rule => rule.target)) {
        serverError = '每个条件分支最多可包含 12 条条件。';
        drawValidation();
        return;
      }
      if (source.kind === 'parallel' && source.branches?.length >= 12) {
        serverError = '每个并行分支节点最多可包含 12 条分支。';
        drawValidation();
        return;
      }
      const routes = graphEdges();
      const examined = new Set();
      function returnsToSource(id) {
        if (id === source.id) return true;
        if (examined.has(id)) return false;
        examined.add(id);
        return routes.some(edge => edge.source === id && edge.target && returnsToSource(edge.target));
      }
      if (returnsToSource(target)) {
        serverError = '该连线会形成循环，请选择其他节点。';
        drawValidation();
        return;
      }
      update(() => {
        aligned.clear();
        let index = -1;
        if (source.kind === 'parallel') {
          source.branches ??= [];
          index = source.branches.length;
          source.branches.push(target);
        } else if (source.kind !== 'condition' || !source.next) source.next = target;
        else {
          source.rules ??= [];
          index = source.rules.findIndex(rule => !rule.target);
          if (index >= 0) source.rules[index].target = target;
          else {
            index = source.rules.length;
            source.rules.push(defaultRule(target));
          }
        }
        selection = edgeKey(source.id, index);
      });
    }

    function jump(id) {
      if (!byId(id)) return;
      switchPanel('flow');
      pick(id);
      frame([byId(id)]);
      viewport.focus({ preventScroll: true });
    }

    function togglePan() {
      viewport.classList.toggle('we-pan-mode', space || hand);
      button('hand').setAttribute('aria-pressed', String(hand));
    }

    function alignNode(node, x, y, useGuides) {
      const proximity = 7 / zoom;
      const nearest = (axis, value) => model.nodes
        .filter(other => other.id !== node.id && Math.abs(other[axis] - value) <= proximity)
        .sort((a, b) => Math.abs(a[axis] - value) - Math.abs(b[axis] - value))[0]?.[axis];
      const snapX = useGuides ? nearest('x', x) : undefined;
      const snapY = useGuides ? nearest('y', y) : undefined;
      node.x = coord(snapX ?? x, maxX);
      node.y = coord(snapY ?? y, maxY);
      guideX.hidden = snapX === undefined;
      guideY.hidden = snapY === undefined;
      if (snapX !== undefined) guideX.style.left = snapX + 'px';
      if (snapY !== undefined) guideY.style.top = snapY + 'px';
    }

    function pointerStart(event) {
      if (busy || ![0, 1].includes(event.button) || pointer) return;
      const target = event.target;
      if (target.closest('[data-we-remove]')) return;
      const card = target.closest('[data-we-node]');
      const port = target.closest('[data-we-port]')?.dataset.wePort;
      const id = card?.dataset.weNode;
      const edge = target.closest('[data-we-edge]');
      const coordinates = { startX: event.clientX, startY: event.clientY, id: event.pointerId };
      if (event.button === 1 || space || hand || event.pointerType === 'touch' && !card && !edge) {
        pointer = { type: 'pan', ...coordinates, x: view.x, y: view.y };
        viewport.classList.add('we-panning');
      } else if (port === 'out') {
        startLink(id);
        pointer = { type: 'link', ...coordinates };
      } else if (linked && card) {
        completeLink(id);
        return;
      } else if (card && !port) {
        const node = byId(id);
        viewport.focus({ preventScroll: true });
        pick(id, event.shiftKey);
        if (event.shiftKey) {
          event.preventDefault();
          return;
        }
        const currentCard = [...cards.children].find(item => item.dataset.weNode === id);
        pointer = { type: 'node', ...coordinates, node, card: currentCard, x: node.x, y: node.y, before: snapshot() };
      } else if (edge) {
        cancelLink();
        pick(edge.dataset.weEdge);
        edge.focus({ preventScroll: true });
        return;
      } else {
        cancelLink();
        pick(null);
        return;
      }
      viewport.setPointerCapture(event.pointerId);
      event.preventDefault();
    }

    function pointerMove(event) {
      if (pointer && pointer.id !== event.pointerId) return;
      if (linked && (!pointer || pointer.type === 'link')) {
        linked.point = localPoint(event.clientX, event.clientY);
        drawLinkPreview();
      }
      if (!pointer) return;
      const dx = event.clientX - pointer.startX, dy = event.clientY - pointer.startY;
      if (!pointer.moved && Math.hypot(dx, dy) < 4) return;
      pointer.moved = true;
      if (pointer.type === 'pan') {
        view = { x: pointer.x + dx, y: pointer.y + dy };
        positionView();
      }
      if (pointer.type === 'node') {
        const { node, card } = pointer;
        alignNode(node, pointer.x + dx / zoom, pointer.y + dy / zoom, !event.altKey);
        positionCard(card, node);
        drawLines();
        drawMinimap();
      }
    }

    function pointerEnd(event) {
      if (!pointer || pointer.id !== event.pointerId) return;
      const finished = pointer;
      pointer = null;
      viewport.classList.remove('we-panning');
      guideX.hidden = true;
      guideY.hidden = true;
      if (finished.type === 'node') {
        remember(finished.before);
        drawStatus();
      }
      if (finished.type === 'link' && event.type === 'pointerup' && finished.moved) {
        const destination = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-we-node]');
        if (destination) completeLink(destination.dataset.weNode);
      }
      if (finished.type === 'link' && event.type === 'pointercancel') cancelLink();
    }

    async function submit(publish) {
      if (busy) return;
      cancelLink();
      serverError = '';
      if (publish) showValidation = true;
      const issues = drawValidation();
      drawCards(issues);
      if (publish && issues.length) return;
      try {
        busy = true;
        drawStatus();
        body.inert = true;
        form.inert = true;
        const payload = structuredClone(model);
        for (const node of payload.nodes) if (node.kind === 'approval' && node.timeoutHours === null) node.timeoutHours = '';
        const result = await onSave(payload, { publish });
        if (result) {
          model = { ...model, ...structuredClone(result) };
          model.initiator ??= { mode: 'all', values: [] };
          model.channels ??= [];
        }
        saved = snapshot();
        showValidation = false;
        flash?.(publish ? '流程已发布' : '草稿已保存');
      } catch (error) {
        serverError = error.message || '保存流程失败，请重试。';
        if (publish) showValidation = true;
      } finally {
        busy = false;
        body.inert = false;
        form.inert = false;
        if (root.isConnected) {
          render();
          if (panel === 'form') drawForm();
        }
      }
    }

    async function preview() {
      try {
        serverError = '';
        drawValidation();
        await onPreview?.(structuredClone(model));
      } catch (error) {
        serverError = error.message || '预览流程失败，请重试。';
        drawValidation();
      }
    }

    async function runAction(name) {
      if (busy) return;
      const node = selectedNode();
      const currentZoom = Math.round(zoom * 100) / 100;
      switch (name) {
        case 'flow':
        case 'form':
        case 'settings':
          switchPanel(name);
          break;
        case 'undo':
          undoOrRedo(undo, redo);
          break;
        case 'redo':
          undoOrRedo(redo, undo);
          break;
        case 'layout':
          update(() => layoutNodes(model.nodes));
          frame(model.nodes);
          break;
        case 'fit':
          frame(model.nodes);
          break;
        case 'align-x':
        case 'align-y': {
          const axis = name.at(-1);
          if (node) update(() => {
            for (const target of model.nodes) if (aligned.has(target.id)) target[axis] = node[axis];
          });
          break;
        }
        case 'hand':
          hand = !hand;
          togglePan();
          break;
        case 'zoom-in':
          setZoom(zoomLevels.find(level => level > currentZoom) ?? 2);
          break;
        case 'zoom-out':
          setZoom(zoomLevels.findLast(level => level < currentZoom) ?? .1);
          break;
        case 'zoom-reset':
          setZoom(1);
          break;
        case 'delete':
          deleteSelection();
          break;
        case 'add-rule':
          if (node?.kind !== 'condition') break;
          if ((node.rules?.length ?? 0) < 12) update(() => (node.rules ??= []).push(defaultRule('')));
          else {
            serverError = '每个条件分支最多可包含 12 条条件。';
            drawValidation();
          }
          break;
        case 'remove-icon':
          update(() => { model.iconImage=null; },true);
          break;
        case 'save':
        case 'publish':
          await submit(name === 'publish');
          break;
        case 'preview':
          await preview();
          break;
      }
    }

    async function handleInspectorChange(event) {
      const control = event.target;
      const key = control.dataset.weProperty;
      const dataChoice = control.dataset.weChoice;
      const node = selectedNode();
      const index = control.closest('[data-we-rule]')?.dataset.weRule;
      const value = control.type === 'checkbox' ? control.checked : control.value;
      if (busy || !key && !dataChoice) return;
      if (key==='flow-icon-file') {
        if (!control.files.length) return;
        try {
          const image=await prepareAvatar(control.files[0]);
          update(() => { model.iconImage=image; },true);
        } catch (error) {
          serverError=error.message;
          drawValidation();
        }
        return;
      }
      const redraw = control.tagName === 'SELECT' || dataChoice !== undefined || key === 'allowReturn';
      update(() => {
        if (dataChoice) {
          const current = dataChoice === 'channels' ? model : dataChoice === 'initiator' ? model.initiator :
            dataChoice === 'assignees' ? node.assignment : dataChoice === 'recipient-scope' ? node.recipientSelection : node;
          const property = ['initiator','assignees','recipient-scope'].includes(dataChoice) ? 'values' : dataChoice;
          const list = current[property] ?? [];
          const id = control.dataset.id;
          const gradeChoice = dataChoice === 'assignees' && node.assignment.mode === 'grades';
          const preserveText = (dataChoice === 'initiator' && model.initiator.mode === 'roles') ||
            (dataChoice === 'assignees' && node.assignment.mode === 'roles') ||
            (dataChoice === 'recipient-scope' && node.recipientSelection.mode === 'roles');
          const normalized = gradeChoice && id.startsWith('legacy-grade:') ? id.slice('legacy-grade:'.length) :
            !preserveText && /^\d+$/.test(id) ? Number(id) : id;
          current[property] = control.checked ? [...list, normalized] :
            list.filter(item => gradeChoice ? item !== normalized : String(item) !== id);
        } else if (key.startsWith('flow-')) {
          model[key.slice(5)] = value;
        } else if (key === 'initiator-mode') {
          model.initiator = { mode: value, values: [] };
        } else if (key === 'assignment-mode') {
          node.assignment = { mode: value, values: [] };
        } else if (key === 'recipient-mode') {
          node.recipientSelection = { mode:value, values:[] };
        } else if (key === 'assignment-affiliations') {
          node.assignment.includeAffiliations = value;
        } else if (key === 'recipient-affiliations') {
          node.recipientSelection.includeAffiliations = value;
        } else if (key === 'timeoutHours') {
          node.timeoutHours = value === '' ? '' : Number(value);
        } else if (key === 'field-permission') {
          (node.fieldPermissions ??= {})[control.dataset.field] = value;
        } else if (key === 'branch-target') {
          node.branches[Number(control.dataset.index)] = value;
        } else if (key.startsWith('rule-')) {
          const rule = node.rules[index];
          rule[key.slice(5)] = value;
          if (key === 'rule-field') {
            rule.operator = comparisonOperators(fields().find(item => item.key === value)?.type)[0];
            rule.value = '';
          }
          if (key === 'rule-operator' && isValueFree(value)) rule.value = null;
          if (key === 'rule-target' && !value) selection = node.id;
        } else {
          node[key] = value;
          if (key === 'allowReturn' && !value) {
            node.returnTo = 'applicant';
            node.returnTarget = '';
          }
          if (key === 'next' && !value && selectedEdge()) selection = node.id;
        }
      }, redraw);
    }

    const actions = event => {
      const target = event.target;
      const trigger = target.closest('[data-we-action]');
      if (trigger) {
        runAction(trigger.dataset.weAction);
        return;
      }
      if (busy) return;
      const component = target.closest('[data-we-component]');
      if (component) addNode(component.dataset.weComponent);
      const jumpTo = target.closest('[data-we-jump]');
      if (jumpTo) jump(jumpTo.dataset.weJump);
      const remove = target.closest('[data-we-remove]');
      if (remove) deleteNode(byId(remove.dataset.weRemove));
      const rule = target.closest('[data-we-delete-rule]');
      const branch = target.closest('[data-we-delete-branch]');
      const reorder = target.closest('[data-we-reorder]');
      if (branch) {
        const node = selectedNode();
        update(() => node.branches.splice(Number(branch.dataset.weDeleteBranch), 1));
      }
      if (rule || reorder) {
        const node = selectedNode();
        const index = Number(rule?.dataset.weDeleteRule ?? reorder?.dataset.weReorder);
        update(() => {
          const [item] = node.rules.splice(index, 1);
          if (reorder) node.rules.splice(index - 1, 0, item);
          selection = node.id;
        });
      }
      if (!event.detail) {
        const card = target.closest('[data-we-node]');
        const port = target.closest('[data-we-port]')?.dataset.wePort;
        const edge = target.closest('[data-we-edge]');
        if (card && !remove && !trigger) {
          const id = card.dataset.weNode;
          if (port === 'out') startLink(id);
          else if (linked) completeLink(id);
          else pick(id, event.shiftKey);
        }
        if (edge) pick(edge.dataset.weEdge);
      }
    };

    function handleKey(event) {
      const target = event.target;
      if (target.matches('input, select, textarea, [contenteditable]') || busy) return;
      if (event.key === 'Escape' && linked) {
        cancelLink();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) undoOrRedo(redo, undo);
        else undoOrRedo(undo, redo);
      }
      if (event.ctrlKey && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        undoOrRedo(redo, undo);
      }
      if (panel === 'form') return;
      if (event.code === 'Space' && target === viewport) {
        event.preventDefault();
        space = true;
        togglePan();
      }
      if (event.key === 'Delete') {
        event.preventDefault();
        deleteSelection();
      }
      const card = target.closest('[data-we-node]');
      const edge = target.closest('[data-we-edge]');
      if (edge && ['Enter', ' '].includes(event.key)) {
        event.preventDefault();
        pick(edge.dataset.weEdge);
      }
      const offset = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10] }[event.key];
      if (card && offset) {
        event.preventDefault();
        const id = card.dataset.weNode;
        const node = byId(id);
        aligned.clear();
        selection = id;
        update(() => {
          node.x = coord(node.x + offset[0], maxX);
          node.y = coord(node.y + offset[1], maxY);
        });
        [...cards.children].find(item => item.dataset.weNode === id)?.querySelector('.we-card-main').focus({ preventScroll: true });
      }
    }

    root.addEventListener('click', actions);
    root.addEventListener('keydown', handleKey);
    root.addEventListener('keyup', event => {
      if (event.code === 'Space' && space) {
        space = false;
        togglePan();
      }
    });
    root.addEventListener('focusout', event => {
      if (space && !root.contains(event.relatedTarget)) {
        space = false;
        togglePan();
      }
    });
    inspector.addEventListener('change', handleInspectorChange);
    viewport.addEventListener('pointerdown', pointerStart);
    viewport.addEventListener('pointermove', pointerMove);
    viewport.addEventListener('pointerup', pointerEnd);
    viewport.addEventListener('pointercancel', pointerEnd);
    viewport.addEventListener('lostpointercapture', pointerEnd);
    viewport.addEventListener('wheel', event => {
      event.preventDefault();
      if (busy) return;
      const rect = viewport.getBoundingClientRect();
      setZoom(zoom * (event.deltaY < 0 ? 1.12 : 1 / 1.12), event.clientX - rect.left, event.clientY - rect.top);
    }, { passive: false });

    find('.we-search input').addEventListener('input', event => {
      const search = event.target.value.trim().toLowerCase();
      let show = false;
      for (const group of root.querySelectorAll('.we-palette-group')) {
        for (const item of group.querySelectorAll('.we-palette-item')) {
          item.hidden = !item.textContent.toLowerCase().includes(search);
        }
        group.hidden = !group.querySelector('.we-palette-item:not([hidden])');
        if (!group.hidden) show = true;
      }
      find('[data-we-no-results]').hidden = show;
    });
    find('.we-palette').addEventListener('dragstart', event => {
      const item = event.target.closest('[data-we-component][draggable="true"]');
      if (!item) return;
      event.dataTransfer.setData('application/x-workflow-node', item.dataset.weComponent);
      event.dataTransfer.effectAllowed = 'copy';
    });
    viewport.addEventListener('dragover', event => {
      if (!busy && event.dataTransfer.types.includes('application/x-workflow-node')) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }
    });
    viewport.addEventListener('drop', event => {
      const kind = event.dataTransfer.getData('application/x-workflow-node');
      if (!kind || busy) return;
      event.preventDefault();
      const point = localPoint(event.clientX, event.clientY);
      addNode(kind, { x: point.x - width / 2, y: point.y - height / 2 });
    });
    minimap.addEventListener('click', event => {
      if (!event.detail) {
        frame(model.nodes);
        return;
      }
      if (!mapBounds) return;
      const matrix = miniature.getScreenCTM();
      if (!matrix) return;
      const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
      const x = Math.max(mapBounds.left, Math.min(mapBounds.right, point.x));
      const y = Math.max(mapBounds.top, Math.min(mapBounds.bottom, point.y));
      view = { x: viewport.clientWidth / 2 - x * zoom, y: viewport.clientHeight / 2 - y * zoom };
      positionView();
    });

    drawTabs();
    togglePan();
    render();
    frame(model.nodes);
  }
}
