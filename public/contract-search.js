import { api } from './client.js';
import { escape, input, query } from './ui.js';

export function contractSearchField(value, changes = false, showSupplier = true) {
  const supplier = showSupplier ? '、供应商' : '';
  return '<div class="field contract-search"><label for="contract-search">' + (changes ? '搜索变更合同' : '搜索合同') + '</label>' +
    input('q', value, 'id="contract-search" type="search" maxlength="200" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="contract-matches" placeholder="' +
      (changes ? '输入变更名称、主合同' + supplier + '等' : '输入合同' + supplier + '、日期或金额等') + '"') +
    '<div class="contract-popup" hidden><div id="contract-matches" role="listbox" aria-label="匹配的合同"></div>' +
    '<div class="match-note" role="status"></div></div></div>';
}

export function bindContractSearch(search) {
  const popup = search.nextElementSibling;
  const list = popup.querySelector('[role="listbox"]');
  const note = popup.querySelector('[role="status"]');
  let timer, controller, active = -1;

  function close() {
    clearTimeout(timer);
    controller?.abort();
    active = -1;
    popup.hidden = true;
    search.setAttribute('aria-expanded', 'false');
    search.removeAttribute('aria-activedescendant');
  }

  async function load() {
    const request = new AbortController();
    controller = request;
    const filters = Object.fromEntries(new FormData(search.form));
    const kind = filters.view === 'changes' ? 'changes' : 'contracts';
    try {
      const { items, total } = await api('/ledger/' + kind + query({ ...filters, pageSize: 8 }), { signal: request.signal });
      if (request.signal.aborted || !search.isConnected) return;
      list.innerHTML = items.map(row => '<a id="contract-match-' + row.id + '" role="option" aria-selected="false" tabindex="-1" href="#' + kind + '/' + row.id + '">' +
        '<strong>' + escape(row.name) + '</strong><small>' + escape([row.number, row.projectName, row.branchName].join(' · ')) + '</small></a>').join('');
      note.textContent = total > items.length ? '共 ' + total + ' 份匹配合同，点击「查询」查看全部。' : total ? '' : '没有匹配的合同';
    } catch (error) {
      if (request.signal.aborted || !search.isConnected) return;
      list.replaceChildren();
      note.textContent = error.message;
    }
    popup.hidden = false;
    search.setAttribute('aria-expanded', 'true');
  }

  function schedule(event) {
    close();
    if (search.value.trim() && !event.isComposing) timer = setTimeout(load, 180);
  }
  search.addEventListener('input', schedule);
  search.addEventListener('compositionstart', close);
  search.addEventListener('compositionend', schedule);
  search.addEventListener('focus', schedule);
  search.addEventListener('blur', close);
  search.form.addEventListener('submit', close);
  list.addEventListener('mousedown', event => event.preventDefault());
  search.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && !popup.hidden) {
      event.preventDefault();
      close();
    } else if (!popup.hidden && list.children.length) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        list.children[active]?.setAttribute('aria-selected', 'false');
        active = event.key === 'ArrowDown' ? Math.min(active + 1, list.children.length - 1) :
          (active < 0 ? list.children.length - 1 : Math.max(0, active - 1));
        const option = list.children[active];
        option.setAttribute('aria-selected', 'true');
        search.setAttribute('aria-activedescendant', option.id);
        option.scrollIntoView({ block: 'nearest' });
      } else if (event.key === 'Enter' && active >= 0) {
        event.preventDefault();
        list.children[active].click();
      }
    }
  });
}
