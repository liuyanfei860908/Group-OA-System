import {bidPage,archivePage} from './bid-workbench.js';
import {dashboard} from './tender-studio.js?v=chapter-2';
import { api, has } from './client.js';
import { escape, field, head, input, linkBtn, ordinary, query, routeUrl, select, table, time } from './ui.js';

export const tenderMenu = { dashboard:'标项概览',projects: '投标立项', ai: '标书制标', library:'标库资料' };
export const tenderRoute = (view, id = '', params = {}) => routeUrl('tenders' + (id ? '/' + Number(id) : ''),
  { view: view === 'ai' ? 'make' : view, ...params });
const tenderTabs = { make: '制作工作台', export: '工作稿', archive: '最终归档' };
function submit(label, value, primary = true, disabled = false) {
  return '<button class="btn' + (primary ? ' primary' : '') + '" type="submit" value="' + value + '"' +
    (disabled ? ' disabled' : '') + '>' + label + '</button>';
}

function pages(view, { page, hasMore }) {
  const links = (page > 1 ? linkBtn('上一页', tenderRoute(view, '', { page: page - 1 }), 'small') : '') +
    (hasMore ? linkBtn('下一页', tenderRoute(view, '', { page: page + 1 }), 'small') : '');
  return links ? '<div class="pagination"><span>第 ' + Number(page) + ' 页</span><div class="button-group">' + links + '</div></div>' : '';
}

async function tenderFilesPage(view, page) {
  const archive = view === 'archive';
  const result = await api('/tenders/' + (archive ? 'archives' : 'drafts') + query({ page }));
  const columns = [
    ['标书名称', item => ordinary(item.title)], ['关联立项', item => ordinary(item.projectName)],
    ['版本', item => '第 ' + Number(item.revision) + ' 版'],
    [archive ? '存档时间' : '最近保存', item => time(archive ? item.archivedAt : item.updatedAt)],
    ['操作', item => {
      if (archive) {
        return linkBtn('归档文件',tenderRoute('archive','',{archiveId:item.id}),'small primary');
      }
      return linkBtn(item.lotId ? '继续制作' : '关联标包',tenderRoute('make',item.id),'small');
    }],
  ];
  return '<section class="panel">' + table(columns, result.items, archive ? '暂无已存档标书' : '暂无已保存标书') +
    pages(view, result) + '</section>';
}

export async function tenderPage(view, id, params) {
  if (view==='archive' && params.archiveId) {
    return archivePage(Number(params.archiveId),tenderRoute('archive'));
  }
  if(view==='dashboard')return head(tenderMenu.dashboard)+await dashboard();
  const intro = {};
  const heading = head(tenderMenu.ai, intro[view] ?? '', view === 'make' && id ? linkBtn('新建标书', tenderRoute('make'), '', 'add') : '') +
    '<nav class="tabs" aria-label="标书制标">' + Object.entries(tenderTabs).filter(([key])=>has('tender.write') || key==='archive').map(([key, label]) =>
      '<a class="tab' + (key === view ? ' active" aria-current="page' : '') + '" href="' + escape(tenderRoute(key)) + '">' +
      escape(label) + '</a>').join('') + '</nav>';
  if (view === 'export' || view === 'archive') return heading + await tenderFilesPage(view, params.page);

  if(id)return bidPage(heading,Number(id),params);
  const {items}=await api('/tenders/lots/options');
  return heading+'<form id="tender-start" class="panel exchange-card"><h2>从已批准的标包开始</h2><div class="form-error"></div>'+
    (items.length ? field('已批准标包',select('lotId',items,params.lotId,'请选择标包','required'))+
      '<div>'+submit('进入制作','start')+'</div>' : '<p>暂无已批准且分配给你的标包。</p>')+'</form>';
}

export async function tenderModelsPage() {
  const { items, platforms } = await api('/admin/tender-models');
  const html = '<div class="stack">' + items.map(model => '<form class="panel exchange-card" data-tender-provider="' + escape(model.id) + '">' +
      '<h2>' + escape(model.label) + '</h2><div class="form-error"></div>' +
      field('接入平台', select('platform', platforms, model.platform)) +
      '<p class="secondary" data-endpoint style="overflow-wrap:anywhere"></p>' +
      field('模型 ID', input('model', model.model, 'required maxlength="160"')) +
      field('API 密钥', input('key', '', 'type="password" autocomplete="new-password" maxlength="512" ' +
        (model.hasKey ? 'placeholder="已配置，留空保留现有密钥"' : 'placeholder="填写服务商控制台创建的 API 密钥" required'))) +
      field('启用状态', select('enabled', [{ id: 'true', label: '启用' }, { id: 'false', label: '停用' }], String(model.enabled))) +
      '<div class="button-group">' + submit('保存配置', 'save') + submit('测试已保存配置', 'test', false, !model.hasKey) +
      '</div><p class="secondary" role="status" hidden></p></form>').join('') + '</div>';
  return { html, bind(root) {
    for (const form of root.querySelectorAll('[data-tender-provider]')) {
      const model = items.find(item => item.id === form.dataset.tenderProvider);
      const { platform, key } = form.elements;
      const refresh = () => {
        const target = platforms.find(item => item.id === platform.value);
        form.querySelector('[data-endpoint]').textContent = '接口地址 · ' + target.url;
        form.elements.model.placeholder = platform.value === model.id ? model.example : '填写该平台的模型 ID 或接入点 ID';
        key.required = !model.hasKey || platform.value !== model.platform;
        key.placeholder = key.required ? '请填写' + target.label + '的 API 密钥' : '已配置，留空保留现有密钥';
      };
      platform.onchange = () => {
        key.value = '';
        refresh();
      };
      form.oninput = () => {
        form.querySelector('.form-error').replaceChildren();
        form.querySelector('[role="status"]').hidden = true;
      };
      const remember = () => {
        form.dataset.saved = modelSettings(form);
      };
      remember();
      form.addEventListener('model-saved', () => {
        remember();
        model.hasKey = true;
        model.platform = platform.value;
        refresh();
      });
      refresh();
    }
  } };
}

function modelSettings(form) {
  return JSON.stringify(['platform','model','enabled'].map(name => form.elements[name].value));
}

export async function submitTenderModel(form, values, intent) {
  const path = '/admin/tender-models/' + form.dataset.tenderProvider;
  const status = form.querySelector('[role="status"]');
  status.hidden = false;
  const controls = form.querySelectorAll('input,select');
  controls.forEach(control => { control.disabled = true; });
  status.textContent = intent === 'test' ? '正在测试模型连接…' : '正在保存配置…';
  try {
    if (intent === 'test') {
      if (values.get('key') || modelSettings(form) !== form.dataset.saved)
        throw new Error('配置有改动，请先保存再测试。');
      await api(path + '/test', { method: 'POST' });
      status.textContent = '连接成功，模型已返回测试结果。';
    } else {
      await api(path, { method: 'PUT', data: {
        platform: values.get('platform'), model: values.get('model').trim(), enabled: values.get('enabled') === 'true', key: values.get('key').trim() || undefined,
      } });
      form.elements.key.value = '';
      form.elements.model.value = values.get('model').trim();
      form.dispatchEvent(new Event('model-saved'));
      form.querySelector('button[value="test"]').disabled = false;
      status.textContent = '配置已保存。';
    }
  } catch (error) {
    status.hidden = true;
    throw error;
  } finally {
    controls.forEach(control => { control.disabled = false; });
  }
}
