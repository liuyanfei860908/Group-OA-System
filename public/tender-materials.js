import { pickTenderLibrary, previewTenderProof, proposeTenderMaterial } from './tender-library.js';
import { api } from './client.js';
import { btn, escape, field, linkBtn, table } from './ui.js';

export function bindTenderMaterials(form) {
  const panel = form.querySelector('[data-tender-materials]');
  const list = panel.querySelector('[data-material-list]');
  const detail = panel.querySelector('[data-material-detail]');
  const extras = panel.querySelector('[data-material-extras]');
  const status = panel.querySelector('[data-material-status]');
  const edits = new Map();
  let analysis = [];
  let entries = new Map();
  let selected = '';
  let busy = false;
  const endpoint = () => '/tenders/drafts/' + Number(form.dataset.id) + '/materials';
  const relevant = () => analysis.filter(item => item.required || item.material || ['qualification', 'mandatory', 'format'].includes(item.type));
  const revisionHeaders=()=>({'X-Draft-Revision':form.dataset.revision});
  const adopt=result=>{ form.dataset.revision=result.revision; };
  const files = entry => entry?.files ?? [];

  function say(message) {
    status.textContent = message;
    status.hidden = !message;
  }

  const materialUrl = id => '/api' + endpoint() + '/files/' + Number(id);
  function fileLink(file) {
    return linkBtn(file.name, materialUrl(file.id), 'text small', 'file');
  }

  function render() {
    panel.hidden = !form.dataset.id || (!analysis.length && !entries.size);
    if (panel.hidden) return;
    const required = relevant();
    const confirmed = required.filter(item => entries.get(item.key)?.confirmed).length;
    panel.querySelector('[data-material-progress]').textContent = required.length ?
      '建议补件 ' + required.length + ' 项，已确认 ' + confirmed + ' 项。' : '可在对应要点下上传或录入相关资料。';
    panel.querySelector('[data-material-next]').disabled = !required.some(item => !entries.get(item.key)?.confirmed);
    list.innerHTML = table([
      ['要点', item => escape(item.id) + ' · ' + escape(item.requirement)],
      ['提交要求', item => (item.required?'必需 · ':'可选 · ')+escape(item.material || (required.includes(item) ? '按原文提交或核对证明材料' : '可补充依据'))],
      ['进度', item => {
        const entry = entries.get(item.key);
        return entry?.confirmed ? (entry.notes ? '已确认' : '已确认原件') :
          files(entry).length || entry?.notes ? '待确认' : '待补充';
      }],
      ['操作', item => btn(selected === item.key ? '正在处理' : '补充资料',
        'data-material-open="' + escape(item.key) + '"' + (selected === item.key ? ' aria-current="true"' : ''), 'small')],
    ], analysis, '暂无当前招标要点');
    const item = analysis.find(item => item.key === selected);
    detail.hidden = !item;
    if (item) {
      const entry = entries.get(item.key);
      const current = edits.get(item.key) ?? entry?.notes ?? '';
      detail.innerHTML = '<h3>' + escape(item.id + ' · ' + item.requirement) + '</h3>' +
        '<p>第 ' + Number(item.line) + ' 行 · ' + escape(item.quote) + '</p>' +
        btn('从标书知识库引用','data-material-library','small') + field('上传补件', '<input type="file" multiple accept=".pdf,.jpg,.jpeg,.png" data-material-input>' +
          '<small>可同时选择多份 PDF、JPG 或 PNG，单份最大 20 MB。识别文字可核对后采用。</small>') +
        (files(entry).length ? '<ul class="rows">' + files(entry).map(file => '<li class="row-item"><span>' +
          fileLink(file) + '<small class="secondary">' + (file.extracted ? '已提取文字' : file.fromLibrary ? '已引用知识库原件' : '请手动录入关键信息') + '</small></span>' +
          '<span class="button-group">' + btn('预览原件','data-material-preview="' + Number(file.id) + '"','small') + (file.extracted ? btn('采用识别文字', 'data-material-use="' + Number(file.id) + '"', 'small') : '') +
          (!file.fromLibrary ? btn('入库申请', 'data-material-propose="' + Number(file.id) + '"', 'small') : '') +
          btn('移除', 'data-material-delete="' + Number(file.id) + '"', 'small danger') + '</span></li>').join('') + '</ul>' : '') +
        field('供 AI 使用的资料说明', '<textarea data-material-notes rows="5" maxlength="3000" ' +
          'placeholder="核对后填写可引用的信息，例如证书名称、编号、有效期">' + escape(current) + '</textarea>') +
        '<label><input type="checkbox" data-material-na '+(entry?.notApplicable?'checked':'')+'> 本条不适用</label>'+
        field('不适用时填写条款依据','<input data-material-rationale maxlength="1000" value="'+escape(entry?.rationale || '')+'">')+
        '<div class="button-group">' + btn('保存说明', 'data-material-save="draft"', 'small') +
        btn('确认此项', 'data-material-save="confirmed"', 'small primary') + '</div>';
    } else detail.replaceChildren();
    const old = [...entries.values()].filter(entry => !analysis.some(item => item.key === entry.key));
    extras.hidden = !old.length;
    extras.innerHTML = old.length ? '<summary>重新分析前保存的补件（' + old.length + ' 项）</summary><ul>' +
      old.map(entry => '<li>' + escape(entry.requirement) + (entry.notes ? '<p>' + escape(entry.notes) + '</p>' : '') + ' ' + files(entry).map(fileLink).join(' ') + '</li>').join('') + '</ul>' : '';
  }

  async function refresh() {
    const { items } = await api(endpoint());
    entries = new Map(items.map(item => [item.key, item]));
  }

  async function work(task) {
    if (busy) return;
    busy = true;
    panel.setAttribute('aria-busy', 'true');
    const controls = [...panel.querySelectorAll('button:not(:disabled), input:not(:disabled)')];
    for (const control of controls) control.disabled = true;
    try {
      await task();
    } catch (error) {
      say(error.message);
    } finally {
      busy = false;
      panel.removeAttribute('aria-busy');
      for (const control of controls) control.disabled = false;
      render();
    }
  }

  function open(key) {
    selected = key;
    say('');
    render();
    detail.scrollIntoView({ block: 'nearest' });
  }

  panel.addEventListener('input', event => {
    if (event.target.matches('[data-material-notes]')) edits.set(selected, event.target.value);
  });
  panel.addEventListener('change', event => {
    if (!event.target.matches('[data-material-input]') || !event.target.files.length) return;
    const selection = [...event.target.files];
    void work(async () => {
      const failed = [];
      let completed = 0;
      for (const file of selection) {
        say('正在导入第 ' + (completed + failed.length + 1) + ' / ' + selection.length + ' 份补件…');
        const data = new FormData();
        data.set('file', file);
        try {
          adopt(await api(endpoint() + '/' + selected + '/files', { method: 'POST', data, headers:revisionHeaders() }));
          completed++;
        } catch (error) {
          failed.push(file.name + ' · ' + error.message);
        }
      }
      await refresh();
      say('已处理 ' + completed + ' 份补件。' + (failed.length ? ' 导入失败：' + failed.join('；') : ' 请核对资料说明后确认。'));
    });
  });
  panel.addEventListener('click', event => {
    const target = event.target.closest('button');
    if (!target || busy) return;
    const action = target.dataset;
    if (action.materialOpen) return open(action.materialOpen);
    if ('materialNext' in action) {
      const sequence = relevant();
      const index = sequence.findIndex(item => item.key === selected);
      const next = [...sequence.slice(index + 1), ...sequence.slice(0, index + 1)].find(item => !entries.get(item.key)?.confirmed);
      if (next) open(next.key);
      return;
    }
    if (action.materialPreview) {
      const file=files(entries.get(selected)).find(item=>item.id===Number(action.materialPreview));
      if (file) previewTenderProof(file.name,materialUrl(file.id));
      return;
    }
    if (action.materialUse) {
      const area = detail.querySelector('[data-material-notes]');
      const found = files(entries.get(selected)).find(file => file.id === Number(action.materialUse));
      const suggested = [area.value.trim(), found?.extracted].filter(Boolean).join('\n');
      if (suggested.length > 3000) {
        say('合并文字超过 3,000 字。请在说明中保留本条要求所需的信息。');
        return;
      }
      area.value = suggested;
      edits.set(selected, suggested);
      area.focus();
      return;
    }
    if (action.materialPropose) {
      const file = files(entries.get(selected)).find(entry => entry.id === Number(action.materialPropose));
      if (file) void work(async () => {
        const result = await proposeTenderMaterial(form,file);
        if (result) { adopt(result); say('入库申请已提交，可再次打开查看审核状态。'); }
      });
      return;
    }
    if ('materialLibrary' in action) {
      void work(async()=>{ const result=await pickTenderLibrary(form,selected); if(result){adopt(result);await refresh();say('已引用知识库原件。');} });
      return;
    }
    if (action.materialDelete) {
      if (!window.confirm('确定移除这份补件？')) return;
      void work(async () => {
        adopt(await api(endpoint() + '/files/' + Number(action.materialDelete), { method: 'DELETE',headers:revisionHeaders() }));
        await refresh();
        say('已移除补件，请重新核对说明。');
      });
    } else if (action.materialSave) {
      const notes = detail.querySelector('[data-material-notes]').value;
      const confirmed = action.materialSave === 'confirmed';
      void work(async () => {
        adopt(await api(endpoint() + '/' + selected, { method: 'PUT',headers:revisionHeaders(), data: { notes, confirmed,notApplicable:detail.querySelector('[data-material-na]').checked,rationale:detail.querySelector('[data-material-rationale]').value } }));
        if (edits.get(selected) === notes) edits.delete(selected);
        await refresh();
        say(confirmed ? '本项资料已确认。' : '补件说明已保存。');
      });
    }
  });
  return {
    get busy() { return busy; },
    async show(items) {
      analysis = items.filter(item => /^[a-f0-9]{64}$/.test(item.key));
      if (form.dataset.id) await refresh();
      if (!analysis.some(item => item.key === selected)) selected = '';
      render();
    },
  };
}
