import { query } from './ui.js';

export const session = { user: null, options: { branches: [], sectors: [], roles: [] } };
export const has = permission => session.user?.permissions.includes(permission);

export async function api(path, options = {}) {
  const actor = session.user;
  const { data, headers, ...request } = options;
  const isFile = data instanceof FormData;
  const response = await fetch('/api' + path, {
    headers: { Accept: 'application/json', ...(!isFile && data ? { 'Content-Type': 'application/json' } : {}), ...headers },
    ...request,
    ...(data ? { body: isFile ? data : JSON.stringify(data) } : {})
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error || (response.status >= 500 ? '服务暂时不可用，请稍后重试' : '操作失败'));
    error.status = response.status;
    error.details = result;
    if (response.status === 401 && result.code === 'SESSION_REPLACED' && actor === session.user) {
      session.exitReason = error.message;
      if (actor) document.dispatchEvent(new Event('session-replaced'));
    }
    throw error;
  }
  return result;
}

export const ledger = (kind, filters) => api('/ledger/' + kind + query(filters ?? {}));
export async function choices(kind, filters = {}) {
  const first = await ledger(kind, { ...filters, page: 1, pageSize: 100 });
  const items = [...first.items];
  if (items.length && items.length < first.total) {
    for (let page = 2; page <= Math.ceil(first.total / first.pageSize); page++) {
      const result = await ledger(kind, { ...filters, page, pageSize: 100 });
      items.push(...result.items);
    }
  }
  return items;
}

export async function refreshOptions() {
  session.options = await api('/options');
}
