import { escape } from './ui.js';

const avatarSize = 256;
const maxSourceBytes = 8 * 1024 * 1024;
const avatarPresets = [
  '短发女孩', '圆框眼镜', '卷发笑脸', '蓝衣青年', '马尾女孩', '暖色毛衣', '长发圆框', '休闲衬衫', '蓝色外套', '银发长者',
  '小狐狸', '小企鹅', '小兔子', '柴犬', '大熊猫', '虎斑猫', '棕熊', '猫头鹰', '小松鼠', '北极熊',
];
const buildingPresets = [
  '玻璃总部', '研发中心', '数据中心', '双塔园区', '智慧工厂',
  '数字展馆', '通信大楼', '创新园区', '未来商务楼', '算力中心',
];

export function avatarMarkup(name, source) {
  const initial = [...String(name ?? '').trim()][0] ?? '人';
  return '<span class="avatar" aria-hidden="true">' + escape(initial) +
    (source ? '<img class="avatar-image" alt="" src="' + escape(source) + '">' : '') + '</span>';
}

document.addEventListener('error', event => {
  if (event.target instanceof HTMLImageElement && event.target.classList.contains('avatar-image')) {
    event.target.hidden = true;
  }
}, true);

export function avatarEditor(account, {
  source = account.hasAvatar ? '/api/admin/users/' + Number(account.id) + '/avatar' : '',
  organization = false,
} = {}) {
  const presetLabel = organization ? '建筑头像' : '卡通头像';
  const filenames = organization ? 'building-' : 'cartoon-';
  const presets = (organization ? buildingPresets : avatarPresets).map((name, index) =>
    '<button class="account-avatar-preset" type="button" data-avatar-preset="' + (index + 1) +
    '" aria-label="' + escape(name) + '" title="' + escape(name) + '" aria-pressed="false"><img src="/avatars/' + filenames + String(index + 1).padStart(2, '0') + '.jpg' +
    '" alt="" loading="lazy" width="40" height="40"></button>').join('');
  const upload = organization ? '' : '<label class="btn small account-avatar-upload"><span>选择图片</span>' +
    '<input type="file" data-avatar-file accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" aria-label="选择头像图片" aria-describedby="avatar-hint"></label>';
  return '<div class="account-avatar-editor"' + (organization ? ' data-organization-avatar' : '') + '>' + avatarMarkup(account.name, source) +
    '<div class="account-avatar-fields"><strong>头像（选填）</strong>' +
    '<div class="account-avatar-actions">' + upload +
    '<button type="button" class="btn small" data-avatar-toggle aria-controls="account-avatar-presets" aria-expanded="false">' +
    (organization ? '设置公司头像' : presetLabel) + '</button>' +
    '<button type="button" class="btn text small" data-avatar-remove' + (source ? '' : ' hidden') + '>移除</button></div>' +
    (organization ? '' : '<small id="avatar-hint">JPG、PNG、WebP <span>· 最大 8 MB</span></small>') +
    '<p class="account-avatar-status" role="status" hidden></p></div>' +
    '<div id="account-avatar-presets" class="account-avatar-presets" role="group" aria-label="系统内置' + presetLabel + '" hidden>' +
    presets + '</div></div>';
}

export async function prepareAvatar(file) {
  const supported = ['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || /\.(?:jpe?g|png|webp)$/i.test(file.name);
  if (!file.size || file.size > maxSourceBytes || !supported) {
    throw new Error('请选择 8 MB 以内的 JPG、PNG 或 WebP 图片。');
  }
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error('图片无法读取，请重新选择。');
  });
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = avatarSize;
    const context = canvas.getContext('2d');
    const edge = Math.min(bitmap.width, bitmap.height);
    context.fillStyle = '#fff';
    context.fillRect(0, 0, avatarSize, avatarSize);
    context.drawImage(bitmap, (bitmap.width - edge) / 2, (bitmap.height - edge) / 2, edge, edge,
      0, 0, avatarSize, avatarSize);
    return canvas.toDataURL('image/jpeg', .88);
  } finally {
    bitmap.close();
  }
}

export function bindAvatarEditor(form) {
  const panel = form.querySelector('.account-avatar-editor');
  const preview = panel.querySelector('.avatar');
  const file = panel.querySelector('[data-avatar-file]');
  const remove = panel.querySelector('[data-avatar-remove]');
  const status = panel.querySelector('.account-avatar-status');
  const toggle = panel.querySelector('[data-avatar-toggle]');
  const presets = panel.querySelector('.account-avatar-presets');
  const organization = panel.hasAttribute('data-organization-avatar');
  let data;
  let pending;
  let failure;

  function showStatus(text = '') {
    status.textContent = text;
    status.hidden = !text;
  }
  function setPresets(open) {
    presets.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  }

  function showPreview(source, selectedPreset) {
    preview.querySelector('img')?.remove();
    const image = new Image();
    image.alt = '';
    image.className = 'avatar-image';
    image.src = source;
    preview.append(image);
    presets.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
    selectedPreset?.setAttribute('aria-pressed', 'true');
    remove.hidden = false;
    showStatus();
  }

  function selectAvatar(imageSource, selectedPreset) {
    remove.hidden = false;
    failure = undefined;
    showStatus('正在读取图片…');
    const request = imageSource.then(prepareAvatar).then(source => {
      if (pending !== request) return;
      data = { avatarData: source };
      showPreview(source, selectedPreset);
    }).catch(error => {
      if (pending !== request) return;
      failure = error;
      showStatus(error.message);
    }).finally(() => {
      if (pending === request) pending = undefined;
    });
    pending = request;
  }

  if (file) file.onchange = () => {
    if (file.files[0]) selectAvatar(Promise.resolve(file.files[0]));
  };
  toggle.onclick = () => {
    setPresets(presets.hidden);
    if (!presets.hidden) presets.scrollIntoView({block:'nearest'});
  };
  presets.onclick = event => {
    const selected = event.target.closest('[data-avatar-preset]');
    if (!selected) return;
    if (file) file.value = '';
    setPresets(false);
    toggle.focus({preventScroll:true});
    const source = selected.querySelector('img').src;
    if (organization) {
      pending = failure = undefined;
      data = { avatarPreset: Number(selected.dataset.avatarPreset) };
      showPreview(source, selected);
      return;
    }
    const imageSource = fetch(source, {signal:AbortSignal.timeout(10000)})
      .then(response => {
        if (!response.ok) throw new Error('卡通头像加载失败，请重新选择。');
        return response.blob();
      }).catch(() => { throw new Error('卡通头像加载失败，请重新选择。'); });
    selectAvatar(imageSource, selected);
  };
  form.addEventListener('click', event => {
    if (!panel.contains(event.target)) setPresets(false);
  });
  panel.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || presets.hidden) return;
    event.preventDefault();
    setPresets(false);
    toggle.focus({preventScroll:true});
  });
  remove.onclick = () => {
    data = organization ? { avatarPreset: null } : { avatarData: null };
    pending = failure = undefined;
    if (file) file.value = '';
    preview.querySelector('img')?.remove();
    presets.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
    remove.hidden = true;
    showStatus();
  };
  return async () => {
    while (pending) await pending;
    if (failure) throw failure;
    return data;
  };
}
