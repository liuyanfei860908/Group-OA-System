import { mailboxPage } from './personal-mail.js?v=mail-save';
import { api } from './client.js';
import { avatarEditor } from './avatar.js?v=company-avatar-label';
import { btn, empty, escape, field, head, icon, input, linkBtn, panel, routeUrl, time } from './ui.js?v=mail';

export const personalSpaceSections = {
  files: { title: '个人文件', item: '文件', create: '上传文件', icon: 'folder' },
  notes: { title: '个人笔记', item: '笔记', create: '新建笔记', icon: 'file' },
  tasks: { title: '个人待办', item: '待办', create: '新建待办', icon: 'check' },
};

function sizeLabel(bytes) {
  return bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB';
}

export async function personalSpacePage(params, home) {
  const kind = params.kind === 'mail' || Object.hasOwn(personalSpaceSections, params.kind) ? params.kind : 'files';
  const section = personalSpaceSections[kind];
  const tab = (value, number) => routeUrl('personal-space', { kind: value, page: number > 1 ? number : '' });
  const sections = '<nav class="personal-space-tabs" aria-label="个人空间分类">' +
    Object.entries({ ...personalSpaceSections, mail:{title:'个人邮箱',icon:'mail'} }).map(([value, entry]) => '<a class="btn ' + (kind === value ? 'active' : '') +
      '" href="' + escape(tab(value)) + '"' + (kind === value ? ' aria-current="page"' : '') + '>' + icon(entry.icon) + entry.title + '</a>').join('') +
    '</nav>';
  const actions = linkBtn('返回主页', routeUrl(home), 'small primary') +
    btn('编辑个人资料', 'data-action="personal-space-profile"', 'small', 'people') +
    btn('退出登录', 'data-action="logout"', 'small', 'logout');
  const header = '<div class="personal-space">' + head('个人空间', '个人文件、笔记、待办和邮箱仅本人可见。', actions) + sections;
  if (kind === 'mail') return header + await mailboxPage(params) + '</div>';
  const { items, page, hasMore } = await api('/personal-space/' + kind + '?page=' + encodeURIComponent(params.page ?? 1));
  const create = btn(section.create, 'data-action="personal-space-edit" data-kind="' + kind + '"', 'primary small', kind === 'files' ? 'out' : 'add');
  const rows = items.map(item => {
    const attributes = ' data-kind="' + kind + '" data-id="' + Number(item.id) + '"';
    const edit = kind === 'files'
      ? linkBtn('下载', '/api/personal-space/files/' + Number(item.id) + '/download', 'small')
      : btn('编辑', 'data-action="personal-space-edit"' + attributes, 'small');
    const status = kind === 'tasks' ? '<span class="badge ' + (item.completed ? 'completed' : 'submitted') + '">' +
      (item.completed ? '已完成' : '待处理') + '</span>' : '';
    const toggle = kind === 'tasks' ? btn(item.completed ? '重新打开' : '标记完成',
      'data-action="personal-space-status" data-completed="' + !item.completed + '"' + attributes, 'small') : '';
    const remove = btn('删除', 'data-action="personal-space-delete" data-name="' + escape(item.title) + '"' + attributes, 'danger small');
    const meta = (kind === 'files' ? sizeLabel(item.size) + ' · ' : '') + time(item.updatedAt);
    return '<li class="personal-space-row"><div class="personal-space-item"><div class="personal-space-name">' +
      '<strong>' + escape(item.title) + '</strong>' + status + '</div>' +
      (item.excerpt ? '<p class="personal-space-excerpt">' + escape(item.excerpt) + '</p>' : '') +
      '<small>' + escape(meta) + '</small></div><div class="button-group">' + toggle + edit + remove + '</div></li>';
  }).join('');
  const pagination = page > 1 || hasMore ? '<div class="pagination"><span>第 ' + page + ' 页</span><div class="button-group">' +
    (page > 1 ? linkBtn('上一页', tab(kind, page - 1), 'small') : '') +
    (hasMore ? linkBtn('下一页', tab(kind, page + 1), 'small') : '') + '</div></div>' : '';
  return header +
    panel(section.title, rows ? '<ul class="personal-space-list">' + rows + '</ul>' + pagination :
      empty('暂无' + section.item) + pagination, create) + '</div>';
}

export function personalProfileEditor(person, avatarSource) {
  return '<div class="stack"><p class="secondary">头像、手机号和邮箱保存后同步到人员信息。</p>' +
    avatarEditor(person, { source: avatarSource }) + '<div class="form-grid">' +
    field('手机号', input('phone', person.phone, 'type="tel" maxlength="32" autocomplete="tel"')) +
    field('邮箱', input('email', person.email, 'type="email" maxlength="160" autocomplete="email"')) + '</div></div>';
}

export function personalSpaceEditor(kind, entry) {
  if (kind === 'files') return field('选择文件', '<input type="file" name="file" required>') + '<small>单份文件最大 20 MB。</small>';
  return field('标题', input('title', entry.title, 'required maxlength="120"')) +
    field(kind === 'notes' ? '正文' : '说明', '<textarea name="body" maxlength="20000" rows="6">' + escape(entry.body) + '</textarea>');
}
