import { escape, field, select, money, empty, typeNames, linkBtn } from './ui.js?v=project-ledger-1';

const dimensions = {
  branch:'分公司', project:'项目', contract:'合同', contractor:'总包', supplier:'供应商',
  sector:'业务板块', type:'合同类型', payment:'收付款类型', progress:'结算进度', direction:'业务方向'
};
const presets = [
  ['集团 / 分公司', ['branch']],
  ['项目 / 合同', ['project','contract']],
  ['总包 / 供应商', ['contractor','supplier']]
];
const measures = {
  contractAmount:['合同额','对上合同额','对下合同额'],
  invoiceAmount:['累计票据','已开票','已收票'],
  paidAmount:['累计收付款','已回款','已付款'],
  balance:['合同余额','应收余额','应付余额'],
  count:['合同数','对上合同','对下合同']
};
const cents = value => Math.round(Number(value) * 100);
function progress(row) {
  if (cents(row.balance) < 0) return '超额结算';
  if (!cents(row.balance)) return '已结清';
  return cents(row.paidAmount) > 0 ? '部分结算' : '未结算';
}

// Keep IDs separate from display names, including repeated project and contract names.
function describe(row) {
  const up = row.direction === 'upstream';
  const supplier = up ? '' : row.supplier || '未关联供应商';
  const labels = {
    branch:row.branchName, project:row.projectName + ' · ' + row.projectNumber,
    contract:row.name + ' · ' + row.number, contractor:row.contractor || '未关联总包',
    supplier, sector:row.sector || '未分类', type:row.typeLabel || typeNames[row.type] || row.type,
    progress:progress(row), direction:up ? '对上' : '对下'
  };
  const keys = {...labels, branch:String(row.branchId), project:String(row.projectId), contract:String(row.id),
    supplier:up ? '' : row.supplierKey ? 'id:' + row.supplierKey : 'name:' + supplier};
  return {row, labels, keys, side:up ? 0 : 1};
}

// A supplier belongs to a downstream contract. Its contractor is a grouping key, not another contract to count.
function partySide(axes, filters) {
  if (axes.includes('supplier') || filters.supplier) return 1;
  if (axes.includes('contractor') || filters.contractor) return 0;
  return null;
}

function matches(item, criteria) {
  return criteria.every(([key,value]) => key === 'payment'
    ? item.row.paymentsByType.some(part => (part.label || '未分类') === value)
    : item.keys[key] === value);
}

function classify(source, axes, filters, metric) {
  const totals = [0,0], groups = new Map(), records = new Set();
  const byPayment = axes.includes('payment') || filters.payment;
  const criteria = Object.entries(filters);
  const required = partySide(axes, filters);
  for (const item of source) {
    if ((required !== null && item.side !== required) || !matches(item, criteria)) continue;
    const {row, labels, keys, side} = item;
    for (const part of byPayment ? row.paymentsByType : [null]) {
      if (part) keys.payment = labels.payment = part.label || '未分类';
      if (filters.payment && keys.payment !== filters.payment) continue;
      const id = JSON.stringify(axes.map(key => keys[key]));
      if (!groups.has(id)) groups.set(id, {
        parts:axes.length ? axes.map(key => labels[key]) : ['筛选合计'], sums:[0,0], rows:[]
      });
      const group = groups.get(id);
      const amount = part ? cents(part.amount) : metric === 'count' ? 1 : cents(row[metric]);
      totals[side] += amount;
      group.sums[side] += amount;
      group.rows.push(row);
      records.add(row);
    }
  }
  const size = g => Math.abs(g.sums[0]) + Math.abs(g.sums[1]);
  return {totals, records:[...records], groups:[...groups.values()].sort((a,b) => size(b)-size(a))};
}

const limit = 6;
const exact = value => money(value/100) + ' 元';
function wan(value) {
  if (value && Math.abs(value) < 10000) return (value/1000000).toFixed(6).replace(/0+$/, '');
  return money(value/1000000);
}

function renderSummary(root, {summary,url}, cutoff, records, filtered, byPayment) {
  const count = filtered ? new Set(records.map(row => row.projectId)).size : summary.projectCount;
  const link = (kind,side,content,title) => filtered
    ? `<button type="button" data-summary-side="${side}" title="${title} · 查看匹配合同">${content}</button>`
    : `<a href="${escape(url(kind,side))}" title="${title}">${content}</a>`;
  const card = side => {
    const up = side === 'upstream';
    const rows = filtered ? records.filter(row => row.direction === side) : [];
    const total = (key,field) => filtered ? rows.reduce((sum,row) => sum+cents(row[key]),0) : cents(summary[field]);
    const amount = total('contractAmount',side+'Contract');
    const paid = total('paidAmount',up?'receipts':'payments');
    const rate = amount > 0 ? paid/amount*100 : null;
    const item = (label,value,kind) => link(kind,side,`<span>${label}</span><strong>${wan(value)}</strong>`,exact(value));
    return `<article class="card">
      <header><b>${up?'对上 · 客户':'对下 · 供应商 / 分包商'}</b><small>万元</small></header>
      ${filtered && !rows.length ? '<span class="secondary">暂无匹配合同</span>' : `
      <div class="sum-main">${item('合同额',amount,'contracts')}</div>
      <div class="sum-values">${item(up?'累计回款':'累计付款',paid,'payments')}
        ${item(up?'已开发票':'已收发票',total('invoiceAmount',side+'Invoice'),'invoices')}
        ${item('合同余额',total('balance',side+'Balance'),'contracts')}</div>
      <div class="sum-rate">${up?'回款':'付款'}进度
        <span aria-hidden="true"><progress max="100" value="${Math.max(0,Math.min(100,rate))}"></progress></span>
        <b>${rate === null?'—':rate.toFixed(2)+'%'}</b></div>`}
    </article>`;
  };
  root.innerHTML = `<article class="card sum-project">
    <header><b>项目概况</b></header>
    ${link('projects','',`<span>${filtered?'匹配':'管理'}项目</span><strong>${count} 个</strong>`,'查看项目')}
    <b>已复核合同 ${filtered ? records.length : summary.contractCount} 份</b>
    <small>${filtered?'按分析筛选':'截至 '+escape(cutoff)}</small>
  </article>` + card('upstream') + card('downstream') +
    (filtered ? `<small class="sum-note">概况与合同经营分析联动，趋势和分公司收付沿用页面筛选。${byPayment?'概况按匹配合同去重后全额累计，图表只计匹配流水。':''}</small>` : '');
}

function followUp(records) {
  const projects = new Map();
  for (const row of records) {
    if (row.direction !== 'upstream') continue;
    const amounts = [row.contractAmount,row.paidAmount,row.balance].map(cents);
    if (!projects.has(row.projectId)) projects.set(row.projectId,{row, amounts:[0,0,0]});
    amounts.forEach((value,i) => { projects.get(row.projectId).amounts[i] += value; });
  }
  const pending = [...projects.values()].filter(p => p.amounts[2] > 0).sort((a,b) => b.amounts[2]-a.amounts[2]);
  const cells = (values,side) => values.map((v,i) =>
    `<span title="${exact(v)}"><small>${['合同额',side ? '累计付款':'累计回款','合同余额'][i]}</small><strong>${wan(v)}</strong></span>`).join('');
  return projects.size ? `<details class="ins-follow">
      <summary>待跟进（万元） · ${pending.length} 个项目 <span>对上余额合计大于零，仅提示核对回款，不代表逾期</span></summary>
      <div>${pending.map(({row,amounts}) => `<button class="ins-line" data-project="${escape(row.projectId)}" title="按此项目筛选">
        <b>${escape(row.projectName)} · ${escape(row.projectNumber)}</b>${cells(amounts,0)}</button>`).join('')}</div>
    </details>` : '';
}

function rings(groups, records, metric, sides, start) {
  const visible = groups.slice(start,start+limit);
  const data = visible.map((group,i) => ({name:group.parts.join(' / '), values:group.sums.map(Math.abs), index:start+i}));
  const totals = [0,1].map(side => groups.reduce((sum,g)=>sum+Math.abs(g.sums[side]),0));
  if (groups.length > visible.length) data.push({name:'其他页合计', values:[0,1].map(side =>
    totals[side]-visible.reduce((sum,g)=>sum+Math.abs(g.sums[side]),0))});
  const shares = data.map(d => sides.map(side => totals[side] ? d.values[side]/totals[side]*100 : null));
  const percent = n => n == null ? '—' : n > 0 && n < .1 ? '＜0.1%' : n.toFixed(1)+'%';
  const circles = sides.map((side,j) => {
    const radius = sides.length === 1 ? 78 : [82,60][side];
    let offset = 0;
    const circle = `<circle cx="100" cy="100" r="${radius}" fill="none" stroke-width="15" pathLength="100"`;
    return circle + ' class="ins-track"/>' + data.map(({name,index},i) => {
      const length = shares[i][j];
      if (!length) return '';
      const from = offset;
      offset += length;
      const value = index == null ? null : groups[index].sums[side];
      const amount = value == null ? '' : ' · '+(metric==='count' ? value+' 份' : exact(value));
      return `${circle} ${index == null ? '' : 'data-arc="'+index+'"'} data-color="${i}" stroke-dasharray="${length - Math.min(length*.05,.55)} 100"
        stroke-dashoffset="-${from}" transform="rotate(-90 100 100)"><title>${escape(name)} · ${measures[metric][side+1]} · ${percent(length)}${amount}</title></circle>`;
    }).join('');
  }).join('');
  const legend = data.map(({name,index},i) => {
    const label = `<span class="ins-dot" data-color="${i}"></span><span>${escape(name)}</span>` +
      sides.map((side,j)=>`<b>${side?'下':'上'} ${percent(shares[i][j])}</b>`).join('');
    return index == null ? '<div class="ins-category">'+label+'</div>' :
      `<button class="ins-category" data-row="${index}" aria-expanded="false" aria-controls="ins-detail">${label}</button>`;
  }).join('');
  return `<div class="ins-ring"><svg viewBox="0 0 200 200" aria-hidden="true"><circle class="ins-orbit" cx="100" cy="100" r="96" fill="none" stroke-dasharray="1 5"/>${circles}</svg>
    <div><strong>${records.length}</strong>份合同<br>${new Set(records.map(r=>r.projectId)).size} 个项目</div></div>
    <div class="ins-legend">${legend}</div>`;
}

export function bindInsights(root, contracts, details, branchUrl, overview) {
  const source = contracts.map(describe);
  let axes = ['branch'], filters = {}, preferred = 'contractAmount', expanded = false;
  function choices(key) {
    const values = new Map();
    const criteria = Object.entries(filters).filter(([name]) => name !== key);
    const required = partySide([...axes,key],filters);
    for (const item of source) {
      if ((required !== null && item.side !== required) || !matches(item, criteria)) continue;
      if (key === 'payment') {
        for (const part of item.row.paymentsByType) values.set(part.label || '未分类',part.label || '未分类');
      } else values.set(item.keys[key],item.labels[key]);
    }
    if (filters[key] && !values.has(filters[key])) {
      const selected = source.find(item => item.keys[key] === filters[key]);
      values.set(filters[key], selected?.labels[key] ?? filters[key]);
    }
    return [...values].map(([id,label]) => ({id,label})).sort((a,b) => a.label.localeCompare(b.label,'zh-CN'));
  }
  let active = -1, page = 0, result;
  function drill(side = '') {
    const rows = side ? result.records.filter(row => row.direction === side) : active < 0 ? result.records : result.groups[active].rows;
    const target = root.querySelector('.ins-detail');
    target.innerHTML = rows.length ? `<details ${active >= 0 ? 'open' : ''}><summary>${side ? (side === 'upstream'?'对上':'对下') : active < 0 ? '查看筛选结果' : escape(result.groups[active].parts.join(' / '))} · ${rows.length} 份合同明细</summary><div></div></details>` : '';
    const fold = target.querySelector('details');
    if (!fold) return;
    const populate = () => {
      if (fold.open && !fold.lastElementChild.hasChildNodes()) {
        const link = active >= 0 && axes.length === 1 && axes[0] === 'branch' && !Object.keys(filters).length
          ? linkBtn('分公司经营明细',branchUrl(rows[0].branchId),'small') : '';
        const paymentLabel = side ? null : filters.payment || (active >= 0 && axes.includes('payment') && result.groups[active].parts[axes.indexOf('payment')]);
        fold.lastElementChild.innerHTML = link + '<p class="ins-note">明细金额单位为元，精确到分。</p>' + details(rows, paymentLabel);
      }
    };
    fold.ontoggle = () => {
      if (fold.isConnected && active >= 0) {
        root.querySelectorAll('[data-row]').forEach(row=>row.setAttribute('aria-expanded',fold.open && +row.dataset.row === active));
      }
      populate();
    };
    populate();
  }
  function draw() {
    const byPayment = axes.includes('payment') || filters.payment;
    const metric = byPayment ? 'paidAmount' : preferred;
    result = classify(source,axes,filters,metric);
    const {groups, totals, records} = result;
    const sides = [0,1].filter(side => records.some(row => row.direction === (side ? 'downstream' : 'upstream')));
    const single = sides.length === 1;
    const caption = single ? measures[metric][sides[0]+1] : '对上 / 对下';
    const moneyText = v => metric === 'count' ? v + ' 份' : wan(v) + ' 万元';
    const max = groups.reduce((value,g) => Math.max(value,...g.sums.map(Math.abs)),1);
    const pages = Math.ceil(groups.length/limit);
    const start = page*limit;
    const controls = `<div class="ins-toolbar">
      <h2>合同经营分析</h2>
      <div class="ins-presets">${presets.map(([name,keys],i) => `<button data-preset-index="${i}" aria-pressed="${axes.join() === keys.join()}">${name}</button>`).join('')}</div>
      <button class="btn small" data-filter-toggle aria-expanded="${expanded}">组合筛选${Object.keys(filters).length ? ' · '+Object.keys(filters).length : ''}</button>
      <button class="btn small text" data-reset-view>重置</button></div>
      ${expanded ? '<div class="ins-filter">'+Object.entries(dimensions).map(([key,label]) =>
        field(label,select(key,choices(key),filters[key],'全部'+label))).join('')+'</div>' : ''}
      <div class="ins-axes"><b>分类统计</b>${Object.entries(dimensions).map(([key,title]) =>
        `<button data-axis="${key}" aria-pressed="${axes.includes(key)}">${axes.includes(key) ? (axes.indexOf(key)+1)+' · ' : ''}${title}</button>`).join('')}</div>
      <div class="ins-metrics"><b>分析指标</b>${Object.entries(measures).map(([key,[title]]) =>
        `<button data-measure="${key}" aria-pressed="${key === metric}" ${byPayment && key !== metric ? 'disabled' : ''}>${title}</button>`).join('')}<span class="ins-date">已复核 · 截至 ${escape(root.dataset.cutoff)}</span></div>`;
    const path = axes.map(key => dimensions[key]).join(' → ') || '筛选合计';
    const hint = byPayment ? '按已复核流水分类，冲回已扣减。取消收付款类型分组及筛选后可切换指标。' :
      '选择条形、环段或图例查看明细。';
    const scope = partySide(axes,filters);
    const note = scope === 1 ? '仅统计对下合同，按关联的上游合同识别总包。' : scope === 0 ? '仅统计对上合同。' : '';
    const filtered = Boolean(byPayment || scope !== null || Object.keys(filters).length);
    if (overview) renderSummary(root.parentElement.querySelector('.overview-summary'),overview,root.dataset.cutoff,records,filtered,byPayment);
    const share = `<section class="ins-share" aria-label="分类占比">
      ${rings(groups,records,metric,sides,start)}
      ${sides.map(side => `<div class="ins-total" data-side="${side}"><span>${single ? '' : side ? '内环 · ' : '外环 · '}${measures[metric][side+1]}</span><strong title="${metric==='count'?moneyText(totals[side]):exact(totals[side])}">${moneyText(totals[side])}</strong></div>`).join('')}
      <small>编号颜色对应环图类别，各方向按绝对值占比，分母为零显示 —</small>
      </section>`;
    const chart = `<div class="ins-plot"><section class="ins-rank" data-size="${Math.min(groups.length,6)}">
      <div class="ins-heading"><b>${measures[metric][0]} · ${groups.length} 类</b>
      <span class="legend">${single ? caption : '<span><i></i>对上</span><span><i class="teal"></i>对下</span>'}${metric==='count'?'（份）':'（万元）'}</span></div>
      ${groups.slice(start,start+limit).map(({parts,sums},i) => {
        const index = start+i;
        const name = parts.join(' / ');
        const labels = parts.map(part => '<span>'+escape(part)+'</span>').join('');
        const amounts = sides.map(side=>measures[metric][side+1]+' '+(metric==='count'?moneyText(sums[side]):exact(sums[side]))).join(' / ');
        return `<button class="ins-row" data-row="${index}" aria-expanded="false" aria-controls="ins-detail" aria-label="${escape(name)} · ${amounts}" title="${escape(name)} · ${amounts}">
          <span class="ins-key" data-color="${i}">${index+1}</span><span class="ins-name">${labels}</span>
          <strong>${sides.map(side=>`<span data-side="${side}">${single ? '' : side ? '下 ' : '上 '}${metric==='count'?sums[side]:wan(sums[side])}</span>`).join('')}</strong>
          <svg viewBox="0 0 600 ${single ? 8 : 16}" preserveAspectRatio="none" aria-hidden="true">${sides.map((side,index) =>
            `<rect y="${index*9}" width="600" height="6" rx="3" class="ins-track"/><rect y="${index*9}" width="${Math.abs(sums[side])/max*600}" height="6" rx="3" fill="url(#ins-${side})"/>`).join('')}</svg></button>`;
      }).join('')}
      ${pages>1 ? `<div class="ins-pages"><button class="btn small" data-page="-1" ${page?'':'disabled'}>上一页</button>${page+1} / ${pages}<button class="btn small" data-page="1" ${page+1<pages?'':'disabled'}>下一页</button></div>` : ''}
      </section>${share}</div>` + followUp(records);
    root.innerHTML = controls + `<div class="ins-scope"><b aria-live="polite">当前分组　${path}</b>
      <details><summary>统计口径</summary><p>对上为客户回款，对下为供应商或分包商付款。仅统计已复核合同，变更、票据和收付款累计至截止日。余额为含变更合同额减累计实收付。</p></details>
      <p>${note}${hint}${byPayment?' 上方概况按匹配合同去重后全额累计。':''} 金额以万元展示，悬停查看精确值，明细以元展示。</p></div>` + (!expanded && Object.keys(filters).length ?
      '<p class="ins-note">'+Object.entries(filters).map(([key,id]) => dimensions[key]+' · '+escape(choices(key).find(o=>o.id===id)?.label)).join('　')+'</p>' : '') + `
      <svg width="0" height="0" aria-hidden="true" class="ins-def"><defs>
      <linearGradient id="ins-0"><stop stop-color="var(--chart-in)"/><stop offset="1" stop-color="var(--rise-end)"/></linearGradient>
      <linearGradient id="ins-1"><stop stop-color="var(--chart-out)"/><stop offset="1" stop-color="var(--pay-end)"/></linearGradient>
      </defs></svg>` + (groups.length ? chart : empty(filters.direction && scope !== null && filters.direction !== ['对上','对下'][scope] ? '业务方向与分类冲突，请清除业务方向筛选。' : '当前条件下暂无已复核数据，请调整筛选条件')) + `<div class="ins-detail" id="ins-detail"></div>`;
    drill();
  }
  function highlight(element) {
    const target = element?.closest?.('[data-row],[data-arc]');
    const index = target ? Number(target.dataset.row ?? target.dataset.arc) : active;
    for (const node of root.querySelectorAll('[data-row],[data-arc]')) {
      const match = Number(node.dataset.row ?? node.dataset.arc) === index;
      node.classList.toggle('ins-highlight',match);
      node.classList.toggle('ins-muted',index >= 0 && !match);
    }
  }
  if (overview) root.parentElement.querySelector('.overview-summary').onclick = e => {
    const button = e.target.closest('[data-summary-side]');
    if (!button) return;
    const side = button.dataset.summarySide;
    active = -1;
    highlight();
    root.querySelectorAll('[data-row]').forEach(row => row.setAttribute('aria-expanded','false'));
    drill(side);
    const fold = root.querySelector('.ins-detail details');
    if (fold) {
      fold.open = true;
      fold.querySelector('summary').focus();
    } else root.querySelector('[data-filter-toggle]').focus();
  };
  root.onmouseover = e => highlight(e.target);
  root.addEventListener('focusin',e => highlight(e.target));
  root.onmouseleave = () => highlight();
  root.addEventListener('focusout',e => highlight(e.relatedTarget));
  root.onchange = e => {
    if (!e.target.matches('.ins-filter select')) return;
    const {name,value} = e.target;
    if (value) filters[name] = value;
    else delete filters[name];
    page = 0; active = -1; draw();
    root.querySelector('[name="'+name+'"]').focus({preventScroll:true});
  };
  root.onclick = e => {
    const button = e.target.closest('button,[data-arc]');
    if (!button) return;
    const d = button.dataset;
    if (d.row != null || d.arc != null) {
      const index = Number(d.row ?? d.arc);
      active = active === index && root.querySelector('.ins-detail details[open]') ? -1 : index;
      highlight();
      root.querySelectorAll('[data-row]').forEach(row=>row.setAttribute('aria-expanded',+row.dataset.row === active));
      drill();
      if (active >= 0) root.querySelector('.ins-detail').scrollIntoView({block:'nearest'});
      return;
    }
    if (d.project) {
      filters.project = d.project;
      page = 0; active = -1; draw();
      root.querySelector('[data-filter-toggle]').focus();
      return;
    }
    if (d.presetIndex != null) axes = [...presets[d.presetIndex][1]];
    else if (d.axis) axes = axes.includes(d.axis) ? axes.filter(k=>k!==d.axis) : [...axes,d.axis];
    else if (d.measure) preferred = d.measure;
    else if ('filterToggle' in d) expanded = !expanded;
    else if ('resetView' in d) { axes = ['branch']; filters = {}; preferred = 'contractAmount'; expanded = false; }
    else if (!d.page) return;
    page = d.page ? page+Number(d.page) : 0;
    active = -1;
    draw();
    const key = button.getAttributeNames().find(name=>name.startsWith('data-'));
    const next = root.querySelector('['+key+'="'+button.getAttribute(key)+'"]');
    (next?.disabled ? root.querySelector('.ins-pages button:enabled') : next)?.focus({preventScroll:true});
  };
  draw();
}
