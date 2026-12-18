import { api } from './client.js';
import { avatarMarkup } from './avatar.js?v=company-avatar-label';
import { escape, icon, query, time } from './ui.js?v=group-video-1';
import { createNotifications } from './notifications.js?v=work-badge-1';
import { createCalls } from './chat-call.js?v=chat-call-sounds';

const kinds = [
  ['direct', '联系人', 'people'], ['group', '集团', 'people'], ['branch', '分公司', 'building']
];
const keyOf = group => group.kind + ':' + group.id;
const endpoint = group => '/chat/' + encodeURIComponent(group.kind) + '/' + encodeURIComponent(group.id);
const countLabel = count => count > 99 ? '99+' : String(count);
const denied = error => error.status === 401 || error.status === 403;
const quote = message => '<span class="chat-quote-text"><strong>' + escape(message.authorName) +
  '</strong><span>' + escape(message.body) + '</span></span>';

const emoji = ['😀','😂','🙂','😉','👍','👏','🙏','❤️','🎉','✅','👀','💪'];
const sendKeys = { enter:'回车键', space:'空格键', 'space-enter':'空格 + 回车键' };
const mediaLimit = 20 * 1024 * 1024;
const recordingFormats = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'];

let widget;

// The Android host transfers a single port to the platform origin after page load.
let badgePort, badgeValue;
if (navigator.userAgent.includes('MoumouAndroid')) {
  // A background job may have changed the launcher since our last foreground count.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && badgeValue !== 'off') badgeValue = undefined;
  });
  window.addEventListener('message', event => {
    if (event.data !== 'oa-unread' || !event.ports.length || event.source) return;
    badgePort?.close();
    badgePort = event.ports[0];
    if (badgeValue !== undefined) badgePort.postMessage(badgeValue);
  });
}

export function syncAppBadge(count) {
  const value = count === null ? 'off' : String(count);
  if (value === badgeValue) return;
  badgeValue = value;
  badgePort?.postMessage(value);
}

async function readChat(path,controller=new AbortController()) {
  const timer=setTimeout(()=>controller.abort(),10000);
  try {
    return await api(path,{cache:'no-store',signal:controller.signal});
  } finally {
    clearTimeout(timer);
  }
}

function messageToken() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function createChat(user,reviewCategories) {
  const userId=String(user.id);
  const canChat=Object.values(user.chatAccess ?? {}).some(mode=>mode==='read' || mode==='write');
  const node = document.createElement('div');
  node.className = 'chat-widget';
  node.innerHTML = `
    <button type="button" class="btn chat-restore" data-chat-restore aria-controls="chat-panel" aria-label="恢复聊天窗口" hidden>
      TMIS 聊天<span class="chat-count" hidden></span><span>恢复</span>
    </button>
    <section class="chat-panel" id="chat-panel" aria-labelledby="chat-title" data-mobile-view="groups" hidden>
      <header class="chat-panel-head">
        <h2 id="chat-title">TMIS 工作聊天</h2>
        <button type="button" class="chat-icon-btn" data-chat-minimize aria-label="最小化聊天窗口" title="最小化">−</button>
        <button type="button" class="chat-icon-btn" data-chat-close aria-label="关闭工作消息">${icon('close')}</button>
      </header>
      <div class="chat-layout">
        <nav class="chat-groups" aria-label="工作会话" tabindex="-1">
          <label class="chat-contact-filter" hidden>${icon('search')}<input type="search" aria-label="查找联系人" placeholder="查找联系人"></label>
          <div class="chat-groups-content"><p class="chat-empty" role="status">正在加载会话…</p></div>
        </nav>
        <section class="chat-thread" aria-label="会话内容">
          <header class="chat-thread-head">
            <button type="button" class="btn text small chat-back" data-chat-back>会话列表</button>
            <div class="chat-thread-heading"><h3 class="chat-thread-title">工作会话</h3><p class="chat-thread-subtitle" hidden></p></div>
            <div class="chat-call-menu-wrap" hidden>
              <button type="button" class="chat-icon-btn" data-chat-call-menu aria-label="通话" title="通话" aria-expanded="false" aria-controls="chat-call-options">${icon('phone')}</button>
              <div id="chat-call-options" class="chat-call-options" hidden>
                <button type="button" data-call-type="audio">${icon('phone')} 语音通话</button>
                <button type="button" data-call-type="video">${icon('video')} 视频通话</button>
              </div>
            </div>
          </header>
          <div class="chat-timeline">
            <div class="chat-scroll" role="region" aria-label="消息记录" tabindex="0">
              <div class="chat-history" hidden>
                <button type="button" class="btn text small" data-chat-history>加载更早消息</button>
              </div>
              <div class="chat-messages"><p class="chat-empty">请选择工作会话</p></div>
            </div>
            <button type="button" class="btn small chat-latest" data-chat-latest hidden>查看新消息</button>
          </div>
          <div class="chat-feedback" role="status" hidden></div>
          <div class="chat-read-only" hidden>此会话仅可查看消息</div>
          <form class="chat-form" hidden>
            <div class="chat-draft-quote" hidden>
              <div class="chat-draft-quote-text"></div>
              <button type="button" class="chat-icon-btn" data-chat-cancel aria-label="取消回复">${icon('close')}</button>
            </div>
            <div class="chat-draft-media" hidden>
              <span></span>
              <button type="button" class="chat-icon-btn" data-chat-remove-file aria-label="移除附件">${icon('close')}</button>
            </div>
            <label class="chat-sr-only" for="chat-message">消息内容</label>
            <div class="chat-mentions" hidden>
              <div id="chat-mention-list" role="listbox" aria-label="可提及的群成员"></div>
              <p class="chat-mention-status" role="status" hidden></p>
            </div>
            <textarea rows="2" id="chat-message" aria-describedby="chat-length" placeholder="输入消息"></textarea>
            <div class="chat-voice-composer" hidden>
              <button type="button" class="btn" data-chat-hold>按住说话</button>
              <span class="chat-voice-hint" role="status"></span>
            </div>
            <div id="chat-emojis" class="chat-emojis" hidden>${emoji.map(value => `<button type="button" data-emoji="${value}">${value}</button>`).join('')}</div>
            <div class="chat-composer-footer">
              <div class="chat-tools" aria-label="消息类型">
                <button type="button" class="chat-icon-btn" data-chat-emoji aria-label="表情" title="表情" aria-expanded="false" aria-controls="chat-emojis">${icon('smile')}</button>
                <button type="button" class="chat-icon-btn" data-chat-file aria-label="文件" title="文件">${icon('folder')}</button>
                <button type="button" class="chat-icon-btn" data-chat-record aria-label="语音" title="语音" aria-pressed="false">${icon('mic')}</button>
                <input type="file" data-chat-picker hidden>
              </div>
              <div class="chat-send-row">
                <span id="chat-length" class="chat-length" aria-live="polite" hidden>消息最多 2000 个字符</span>
                <div class="chat-send-control">
                  <button type="submit" class="btn primary small" data-chat-send>发送</button>
                  <details class="chat-send-shortcut">
                    <summary class="chat-send-toggle">${icon('down')}</summary>
                    <div class="chat-send-options" role="group" aria-label="发送快捷键">
                      ${Object.entries(sendKeys).map(([value,label]) =>
                        `<button type="button" data-send-key="${value}" aria-pressed="false">${label}</button>`).join('')}
                    </div>
                  </details>
                </div>
              </div>
            </div>
          </form>
        </section>
      </div>
    </section>`;

  const get = selector => node.querySelector(selector);
  const notifications=createNotifications(user,canChat,reviewCategories,{
    syncAppBadge,
    openChat:()=>setOpen(true),closeChat:()=>{ if (!panel.hidden) setOpen(false); },
  });
  node.prepend(notifications.node);
  const panel = get('#chat-panel');
  const restore = get('[data-chat-restore]');
  const badge = restore.querySelector('.chat-count');
  const groupList = get('.chat-groups');
  const groupContent = get('.chat-groups-content');
  const contactSearch = get('.chat-contact-filter input');
  const title = get('.chat-thread-title');
  const subtitle = get('.chat-thread-subtitle');
  const scroll = get('.chat-scroll');
  const messages = get('.chat-messages');
  const history = get('[data-chat-history]');
  const latest = get('[data-chat-latest]');
  const feedback = get('.chat-feedback');
  const readOnly = get('.chat-read-only');
  const form = get('.chat-form');
  const input = get('#chat-message');
  const mentionMenu = get('.chat-mentions');
  const mentionList = get('#chat-mention-list');
  const mentionStatus = get('.chat-mention-status');
  const lengthWarning = get('#chat-length');
  const sendButton = get('[data-chat-send]');
  const shortcut = get('.chat-send-shortcut');
  const shortcutToggle = get('.chat-send-toggle');
  const shortcutChoices = Array.from(shortcut.querySelectorAll('[data-send-key]'));
  let sendKey = Object.hasOwn(sendKeys,user.chatSendKey) ? user.chatSendKey : 'enter';
  let spacePress;
  renderShortcut();
  const draftQuote = get('.chat-draft-quote');
  const media = get('.chat-draft-media');
  const emojis = get('#chat-emojis');
  const emojiButton = get('[data-chat-emoji]');
  const record = get('[data-chat-record]');
  const hold = get('[data-chat-hold]');
  const voiceBox = get('.chat-voice-composer');
  const voiceHint = get('.chat-voice-hint');
  let voiceMode = false;
  const fileButton = get('[data-chat-file]');
  const picker = get('[data-chat-picker]');
  const callToggle=get('[data-chat-call-menu]');
  const callMenu=get('#chat-call-options');
  const setCallMenu=open=>{
    callMenu.hidden=!open;
    callToggle.setAttribute('aria-expanded',String(open));
  };
  const calls = Object.values(user.chatAccess ?? {}).includes('write') ? createCalls(node,messageToken,user,notifications.setCallTone) : null;

  let recording;
  let picking;
  const mobile = window.matchMedia('(max-width: 620px)');
  const drafts = new Map();
  let groups = [];
  let groupRequest;
  let groupController;
  let groupError = '';
  let groupsLoaded = false;
  let lastGroupsMarkup;
  let current;
  let selectDefault = false;
  let destroyed = false;
  let mention;

  const threadShown = thread => !destroyed && !!thread && current === thread && !panel.hidden &&
    (!mobile.matches || panel.dataset.mobileView === 'thread');
  const threadVisible = thread => threadShown(thread) && !document.hidden && node.isConnected;
  const atBottom = () => scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 12;

  function renderGroups() {
    let markup = '';
    const hasContacts = groups.some(group=>group.kind==='direct');
    contactSearch.parentElement.hidden = !hasContacts;
    if (!hasContacts) contactSearch.value = '';
    const search = contactSearch.value.trim().toLocaleLowerCase();
    for (const [kind, label, glyph] of kinds) {
      if (search && kind!=='direct') continue;
      const rows = groups.filter(group => group.kind === kind &&
        (!search || [group.name,group.subtitle].some(text=>text?.toLocaleLowerCase().includes(search))));
      if (!rows.length) continue;
      markup += '<div class="chat-group-section"><h3>' + label + '</h3>' + rows.map(group =>
        '<button type="button" class="chat-group' + (kind==='direct' ? ' chat-contact' : '') + '" data-chat-group="' + escape(keyOf(group)) + '"' +
        (current?.key === keyOf(group) ? ' aria-current="true"' : '') + '>' +
        (kind==='direct' ? avatarMarkup(group.name,group.hasAvatar ? '/api'+endpoint(group)+'/avatars/'+group.id : '') :
          group.avatarRevision == null ? '<span class="chat-group-icon">' + icon(glyph) + '</span>' :
          avatarMarkup(group.name, (kind === 'group' ? '/api/organization/avatar' : '/api' + endpoint(group) + '/avatar') +
            '?v=' + group.avatarRevision)) + '<span class="chat-group-label"><strong>' +
        escape(group.name) + '</strong>' + (kind==='direct' ? '<small class="chat-contact-state' + (group.online ? ' is-online' : '') + '">' +
          (group.online ? '在线' : '离线') + '</small>' : '') +
        '</span>' + (group.unread ? '<span class="chat-count" aria-hidden="true">' + escape(countLabel(group.unread)) +
        '</span><span class="chat-sr-only">' + escape(group.unread) + ' 条未读</span>' : '') + '</button>'
      ).join('') + '</div>';
    }
    if (!markup) {
      markup = '<p class="chat-empty" role="status">' +
        escape(search ? '没有找到联系人' : groupError || (groupsLoaded ? '当前没有可用会话' : '正在加载会话…')) + '</p>' +
        (groupError ? '<button type="button" class="btn text small chat-retry" data-chat-retry>重试</button>' : '');
    }
    if (lastGroupsMarkup === markup) return;
    const focused = document.activeElement?.dataset.chatGroup;
    const previousTop = groupList.scrollTop;
    groupContent.innerHTML = markup;
    groupList.scrollTop = previousTop;
    lastGroupsMarkup = markup;
    if (focused) Array.from(groupList.querySelectorAll('[data-chat-group]'))
      .find(button => button.dataset.chatGroup === focused)?.focus({ preventScroll: true });
  }

  contactSearch.addEventListener('input',renderGroups);

  function closeMentions() {
    if (!mention) return;
    clearTimeout(mention.timer);
    mention.controller.abort();
    mention = undefined;
    mentionMenu.hidden = true;
    input.removeAttribute('aria-activedescendant');
  }

  function highlightMention(index) {
    mention.index = index;
    Array.from(mentionList.children).forEach((option, position) => {
      option.setAttribute('aria-selected', String(position === index));
    });
    const option = mentionList.children[index];
    input.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest' });
  }

  function updateMentions() {
    if (document.activeElement !== input || form.hidden || input.hidden || input.readOnly ||
        input.selectionStart !== input.selectionEnd || current?.group.kind === 'direct') return closeMentions();
    const end = input.selectionStart;
    const match = input.value.slice(0, end).match(/(?<![\w.@＠+\-])[@＠]([^\s@＠，。！？、：；()（）]{0,64})$/u);
    if (!match) return closeMentions();
    const q = match[1];
    const start = end - q.length - 1;
    if (mention?.thread === current && mention.start === start && mention.q === q) return;
    closeMentions();
    const lookup = mention = { thread: current, start, end, q, controller: new AbortController(), members: [] };
    mentionList.replaceChildren();
    mentionStatus.textContent = '正在查找群成员…';
    mentionStatus.hidden = false;
    mentionMenu.hidden = false;
    lookup.timer = setTimeout(async () => {
      try {
        const result = await readChat(endpoint(lookup.thread.group) + '/mention-members' + query({ q }), lookup.controller);
        if (mention !== lookup) return;
        lookup.members = result.members;
        mentionList.innerHTML = lookup.members.map(({ name, username }, index) =>
          `<button type="button" role="option" tabindex="-1" id="chat-mention-${index}" data-mention="${index}" aria-selected="false">` +
          `<strong>${escape(name)}</strong><small>${escape(username)}</small></button>`).join('');
        mentionStatus.hidden = lookup.members.length > 0;
        if (lookup.members.length) highlightMention(0);
        else mentionStatus.textContent = '没有找到群成员';
      } catch {
        if (mention === lookup) mentionStatus.textContent = '群成员加载失败，请重新输入 @';
      }
    }, 130);
  }

  function chooseMention(index) {
    const member = mention?.members[index];
    if (!member || mention.thread !== current) return;
    const { start, end } = mention;
    closeMentions();
    input.focus({ preventScroll: true });
    input.setRangeText('@' + member.name + (/^\s/.test(input.value.slice(end)) ? '' : ' '), start, end, 'end');
    input.dispatchEvent(new Event('input'));
    closeMentions();
  }

  mentionMenu.addEventListener('mousedown', event => {
    if (event.target.closest('[data-mention]')) event.preventDefault();
  });
  mentionMenu.addEventListener('click', event => {
    const option = event.target.closest('[data-mention]');
    if (option) chooseMention(Number(option.dataset.mention));
  });

  function updateSendButton(draft) {
    const value = input.value.trim();
    const tooLong = [...value].length > 2000;
    lengthWarning.hidden = !tooLong;
    input.setAttribute('aria-invalid', String(tooLong));
    sendButton.disabled = !!draft?.sending || !!recording || (!draft?.pendingVoice && (tooLong || (!value && !draft?.file)));
  }

  function renderComposer(thread, resetInput = false) {
    const draft = drafts.get(thread?.key);
    form.hidden = !thread?.loaded || !thread.group.canSend;
    if (resetInput || form.hidden || panel.hidden || voiceMode || draft?.sending) closeMentions();
    readOnly.hidden = !thread?.loaded || thread.group.canSend;
    if (resetInput) input.value = draft?.body ?? '';
    input.readOnly = !!draft?.sending;
    updateSendButton(draft);
    sendButton.textContent = draft?.sending ? '发送中…' : '发送';
    draftQuote.hidden = !draft?.reply;
    get('.chat-draft-quote-text').innerHTML = draft?.reply ? quote(draft.reply) : '';
    const pendingVoice=draft?.pendingVoice;
    media.hidden = !draft?.file && !pendingVoice;
    media.firstElementChild.textContent = pendingVoice ? '语音消息 · 待重试' : draft?.file?.name ?? '';
    input.hidden = voiceMode;
    if (thread?.group.kind === 'group' || thread?.group.kind === 'branch') {
      input.setAttribute('aria-autocomplete', 'list');
      input.setAttribute('aria-controls', mentionList.id);
    } else {
      input.removeAttribute('aria-autocomplete');
      input.removeAttribute('aria-controls');
    }
    voiceBox.hidden = !voiceMode;
    const hideSend = voiceMode && !pendingVoice;
    get('.chat-send-row').hidden = hideSend;
    if (form.hidden || hideSend) shortcut.open = false;
    hold.disabled = !!draft?.sending || !!pendingVoice;
    record.setAttribute('aria-pressed',String(voiceMode));
    const recordName=voiceMode ? '键盘' : '语音';
    if (record.title!==recordName) {
      record.title=recordName;
      record.setAttribute('aria-label',recordName);
      record.innerHTML=icon(voiceMode ? 'keyboard' : 'mic');
    }
    callToggle.parentElement.hidden=!calls || !thread?.group.canSend;
    if (callToggle.parentElement.hidden) setCallMenu(false);
    get('[data-chat-remove-file]').disabled = !!draft?.sending;
    fileButton.disabled = !!draft?.sending || !!recording;
    record.disabled = !!draft?.sending || !!recording;
    emojiButton.disabled = !!draft?.sending;
  }

  function messageContent(thread,item) {
    if (!item.attachment) return '<p>' + escape(item.body) + '</p>';
    const {kind,name,size,durationMs} = item.attachment;
    const voice = kind === 'voice';
    const url = '/api' + endpoint(thread.group) + '/attachments/' + encodeURIComponent(item.id);
    const caption = item.body === (voice ? '[语音消息]' : '[文件] ' + name) ? '' : '<p>' + escape(item.body) + '</p>';
    const content = voice ? '<button type="button" class="chat-voice-bubble" data-play-voice="' + escape(item.id) +
      '" aria-label="播放语音"><span class="chat-voice-wave" aria-hidden="true"><i></i><i></i><i></i><i></i></span>' +
      '<span>' + (durationMs ? Math.max(1,Math.round(durationMs/1000)) + ' 秒' : '语音') + '</span></button>' +
      '<audio preload="none" data-chat-audio="' + escape(thread.key + ':' + item.id) +
      '" src="' + escape(url) + '?play=1"></audio>' :
      '<a download href="' + escape(url) + '">' + escape(name) + ' <small>' + (size / 1048576 >= 1 ?
        (size / 1048576).toFixed(1) + ' MB' : Math.max(1,Math.round(size / 1024)) + ' KB') + '</small></a>';
    return caption + '<div class="chat-message-media">' + content + '</div>';
  }

  function renderMessages(thread) {
    const entries = thread?.items ?? [];
    const focused = document.activeElement?.dataset.chatReply;
    const players = new Map(Array.from(messages.querySelectorAll('audio'), audio => [audio.dataset.chatAudio,audio]));
    messages.innerHTML = entries.length ? entries.map(item =>
      (item.id===thread.unreadAnchor ? '<div class="chat-unread-line" data-chat-unread-anchor>以下是未读消息</div>' : '')+
      '<article class="chat-message' + (String(item.authorId) === userId ? ' chat-mine' : '') + '">' +
      '<div class="chat-message-meta">' + avatarMarkup(item.authorName, item.authorHasAvatar ?
        '/api' + endpoint(thread.group) + '/avatars/' + encodeURIComponent(item.authorId) : '') +
      '<strong>' + escape(item.authorName) + '</strong><time datetime="' +
      escape(item.createdAt) + '">' + escape(time(item.createdAt)) + '</time></div>' +
      '<div class="chat-message-body">' + (item.reply ? '<blockquote class="chat-quote">' + quote(item.reply) + '</blockquote>' : '') +
      messageContent(thread,item) + '</div>' +
      (thread.group.canSend ? '<button type="button" class="chat-reply" data-chat-reply="' + escape(item.id) + '">' +
      '回复<span class="chat-sr-only">' + escape(item.authorName) + '的消息</span></button>' : '') + '</article>'
    ).join('') : '<p class="chat-empty">' +
      (thread ? (thread.loaded ? '暂无消息' : '正在加载消息…') : '请选择工作会话') + '</p>';
    for (const player of messages.querySelectorAll('audio')) {
      const previous = players.get(player.dataset.chatAudio);
      if (!previous) continue;
      player.replaceWith(previous);
      if (!previous.paused) voicePlaying(previous,true);
      players.delete(player.dataset.chatAudio);
    }
    for (const player of players.values()) player.pause();
    history.parentElement.hidden = !thread?.hasMore;
    if (focused) Array.from(messages.querySelectorAll('[data-chat-reply]'))
      .find(button => button.dataset.chatReply === focused)?.focus({ preventScroll: true });
  }

  function voicePlaying(audio,playing) {
    const button=audio.previousElementSibling;
    if (!button?.dataset.playVoice) return;
    button.classList.toggle('is-playing',playing);
    button.setAttribute('aria-label',playing ? '暂停语音' : '播放语音');
  }

  function notice(text = '') {
    feedback.textContent = text;
    feedback.hidden = !text;
  }

  function renderHeading(thread) {
    title.textContent = thread?.group.name ?? '工作会话';
    subtitle.textContent = thread?.group.subtitle ?? '';
    subtitle.hidden = !subtitle.textContent;
  }

  function choose(group, jumpToUnread = false) {
    selectDefault = false;
    if (group && current?.key === keyOf(group) && !(jumpToUnread && group.firstUnreadId)) return;
    stopRecording(true);
    showEmoji(false);
    setCallMenu(false);
    closeShortcut();
    current = group ? { key: keyOf(group), group, items: [], unreadAnchor:group.firstUnreadId } : undefined;
    renderGroups();
    renderHeading(current);
    renderMessages(current);
    renderComposer(current, true);
    history.disabled = false;
    latest.hidden = true;
    notice();
  }

  function applyGroups(next, unread,latest) {
    const available = new Map(next.map(group => [keyOf(group), group]));
    const contactCameOnline = groups.some(group =>
      group.kind === 'direct' && group.online === false && available.get(keyOf(group))?.online === true);
    groups = next;
    for (const key of drafts.keys()) if (!available.get(key)?.canSend) drafts.delete(key);
    if (current) {
      const group = available.get(current.key);
      if (group) {
        const permissionChanged = group.canSend !== current.group.canSend;
        current.group = group;
        renderHeading(current);
        if (permissionChanged) {
          if (!group.canSend) stopRecording(true);
          renderMessages(current);
          renderComposer(current, true);
        }
      } else {
        panel.dataset.mobileView = 'groups';
        choose();
      }
    }
    badge.hidden = !unread;
    badge.textContent = unread ? countLabel(unread) : '';
    notifications.updateChat(unread,latest);
    if (contactCameOnline) notifications.contactOnline();
    if (selectDefault) {
      selectDefault=false;
      const unreadGroup=groups.reduce((selected,group)=>group.latestUnreadId &&
        (!selected || BigInt(group.latestUnreadId)>BigInt(selected.latestUnreadId)) ? group : selected,null);
      if (unreadGroup) {
        choose(unreadGroup,true);
        panel.dataset.mobileView='thread';
      } else if (!current && !mobile.matches && groups.length) choose(groups[0]);
    }
    renderGroups();
  }

  function refreshGroups() {
    if (groupRequest || destroyed) return groupRequest;
    const controller = new AbortController();
    groupController = controller;
    groupRequest = readChat('/chat/groups',controller).then(result => {
      if (controller.signal.aborted) return;
      groupsLoaded = true;
      groupError = '';
      applyGroups([...result.groups,...(result.contacts ?? [])],result.unread,result.latestUnreadId);
    }).catch(error => {
      if (groupController!==controller) return;
      groupError = denied(error) ? '当前账号无法访问工作消息' : '会话加载失败，请重试';
      if (denied(error)) applyGroups([], 0);
      renderGroups();
    }).finally(() => {
      if (groupController === controller) {
        groupController = undefined;
        groupRequest = undefined;
      }
    });
    return groupRequest;
  }

  function cancelGroupsRequest() {
    groupController?.abort();
    groupController = undefined;
    groupRequest = undefined;
  }

  function removeScope(thread, error) {
    if (destroyed) return;
    if (error.status === 401) {
      cancelGroupsRequest();
      groupError = '当前账号无法访问工作消息';
      applyGroups([], 0);
      return;
    }
    drafts.delete(thread.key);
    const remaining = groups.filter(group => keyOf(group) !== thread.key);
    if (remaining.length === groups.length) return;
    cancelGroupsRequest();
    applyGroups(remaining, remaining.reduce((sum, group) => sum + group.unread, 0));
    void refreshGroups();
  }

  async function markRead(thread) {
    const messageId = thread?.items.at(-1)?.id;
    if (!threadVisible(thread) || !messageId || thread.reading || thread.readThrough === messageId ||
        thread.fetching || !atBottom()) return;
    thread.reading = true;
    try {
      await api(endpoint(thread.group) + '/read', { method: 'PUT', data: { messageId } });
      thread.readThrough = messageId;
      await groupRequest;
      void refreshGroups();
    } catch (error) {
      if (denied(error) || error.status === 404) removeScope(thread, error);
    } finally {
      thread.reading = false;
    }
  }

  async function fetchMessages(thread) {
    const items = [];
    let after = thread.items.at(-1)?.id;
    const latestPage = !after;
    const initial = !thread.loaded;
    const from=initial ? thread.unreadAnchor : undefined;
    try {
      let result;
      do {
        result = await readChat(endpoint(thread.group)+'/messages'+query({after,from}));
        if (!threadVisible(thread)) return;
        items.push(...result.items);
        after = items.at(-1)?.id;
      } while (!latestPage && !thread.unreadAnchor && result.hasMore && result.items.length);

      const permissionChanged = result.canSend !== thread.group.canSend;
      if (permissionChanged) {
        thread.group = { ...thread.group, canSend: result.canSend };
        if (!result.canSend) {
          stopRecording(true);
          drafts.delete(thread.key);
        }
      }
      if (latestPage) thread.hasMore = from ? result.hasOlder : result.hasMore;
      thread.loaded = true;
      if (initial || items.length || permissionChanged) {
        const follow = initial ? !from : atBottom();
        const previousTop = scroll.scrollTop;
        thread.items.push(...items);
        renderMessages(thread);
        const anchor=from && messages.querySelector('[data-chat-unread-anchor]');
        scroll.scrollTop = anchor ? scroll.scrollTop+anchor.getBoundingClientRect().top-scroll.getBoundingClientRect().top-8 :
          follow ? scroll.scrollHeight : previousTop;
        if (follow) latest.hidden = !result.hasMore || latestPage;
        else if (items.length) latest.hidden = false;
        if (initial || permissionChanged) renderComposer(thread, true);
      }
    } catch (error) {
      if (denied(error) || error.status === 404) removeScope(thread, error);
      else if (threadVisible(thread) && initial) {
        thread.loaded=false;
        thread.items=[];
        messages.innerHTML = '<p class="chat-empty">消息加载失败</p><button type="button" class="btn text small chat-retry" data-chat-retry>重试</button>';
      }
    }
  }

  async function refreshMessages(thread) {
    if (!threadVisible(thread)) return;
    if (thread.fetching) return thread.fetching;
    thread.fetching = fetchMessages(thread);
    try { await thread.fetching; }
    finally { thread.fetching=undefined; }
    void markRead(thread);
  }

  async function refresh() {
    if (destroyed || document.hidden) return;
    void notifications.refresh();
    if (!canChat) return;
    const thread=current;
    const selecting=selectDefault;
    if (thread && !selecting) void refreshMessages(thread);
    await refreshGroups();
    if (selecting || current!==thread) void refreshMessages(current);
  }

  async function loadOlder(thread) {
    if (!threadVisible(thread) || !thread.hasMore || thread.loadingOlder) return;
    thread.loadingOlder = true;
    history.disabled = true;
    try {
      const result = await readChat(endpoint(thread.group)+'/messages'+query({before:thread.items[0].id}));
      if (!threadShown(thread)) return;
      const previousHeight = scroll.scrollHeight;
      const previousTop = scroll.scrollTop;
      thread.items.unshift(...result.items);
      thread.hasMore = result.hasMore;
      renderMessages(thread);
      scroll.scrollTop = previousTop + scroll.scrollHeight - previousHeight;
      if (!thread.hasMore && document.activeElement === history) scroll.focus({ preventScroll: true });
      notice();
    } catch (error) {
      if (denied(error) || error.status === 404) removeScope(thread, error);
      else if (threadShown(thread)) notice('历史消息加载失败，请重试');
    } finally {
      thread.loadingOlder = false;
      if (current === thread) history.disabled = false;
    }
  }

  async function send(event) {
    event.preventDefault();
    const thread = current;
    const draft = drafts.get(thread?.key);
    const voice = draft?.pendingVoice;
    const body = voice ? '' : draft?.body?.trim() ?? '';
    const file = voice?.file ?? draft?.file;
    if (!threadVisible(thread) || !thread.group.canSend || !draft || (!body && !file) ||
        [...body].length > 2000 || draft.sending || recording) return;
    const replyTo = draft.reply?.id ?? null;
    const request = draft.retry?.body === body && draft.retry.replyTo === replyTo && draft.retry.file === file ? draft.retry :
      { body, replyTo, clientId: messageToken(), file };
    let data = request;
    if (file) {
      data = new FormData();
      data.append('clientId',request.clientId);
      if (replyTo) data.append('replyTo',replyTo);
      if (body) data.append('body',body);
      data.append('mediaKind',voice ? 'voice' : draft.mediaKind);
      if (voice) data.append('durationMs',String(voice.duration));
      data.append('file',file);
    }
    draft.retry = request;
    draft.sending = true;
    renderComposer(thread);
    notice();
    try {
      const { item } = await api(endpoint(thread.group) + '/messages', { method: 'POST', data, signal:AbortSignal.timeout(120000) });
      if (drafts.get(thread.key) === draft) {
        if (voice) {
          delete draft.pendingVoice;
          delete draft.reply;
          delete draft.retry;
        } else drafts.delete(thread.key);
      }
      if (!destroyed && current?.key === thread.key) renderComposer(current, true);
      if (!threadShown(thread)) return;
      scroll.scrollTop = scroll.scrollHeight;
      await refreshMessages(thread);
      if (item && !thread.items.some(message => message.id === item.id)) await refreshMessages(thread);
    } catch (error) {
      if (error.status === 401) removeScope(thread, error);
      else if (error.status === 403) {
        drafts.delete(thread.key);
        if (!destroyed && current?.key === thread.key) {
          current.group = { ...current.group, canSend: false };
          renderMessages(current);
          renderComposer(current, true);
        }
        cancelGroupsRequest();
        void refresh();
      }
      if (threadShown(thread)) notice(error.status ? error.message : '发送失败，请重试');
    } finally {
      draft.sending = false;
      if (!destroyed && current?.key === thread.key) renderComposer(current);
    }
  }

  function setOpen(open, restoreFocus = false, minimize = false) {
    const restoring = open && !restore.hidden;
    restore.hidden = !minimize;
    panel.hidden = !open;
    if (!open) {
      stopRecording(true);
      showEmoji(false);
      setCallMenu(false);
      closeShortcut();
      renderComposer(current);
      messages.querySelectorAll('audio').forEach(player => player.pause());
    }
    selectDefault = open && !(restoring && current);
    if (open) {
      get('[data-chat-close]').focus();
      void refresh();
    } else if (minimize) restore.focus({preventScroll:true});
    else if (restoreFocus) notifications.button.focus();
  }

  node.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button === restore) setOpen(true);
    else if (button.hasAttribute('data-chat-minimize')) setOpen(false, false, true);
    else if (button.hasAttribute('data-chat-close')) setOpen(false, true);
    else if (button.dataset.chatGroup) {
      const group = groups.find(entry => keyOf(entry) === button.dataset.chatGroup);
      if (!group) return;
      choose(group,true);
      panel.dataset.mobileView = 'thread';
      if (mobile.matches) get('[data-chat-back]').focus();
      else get('[aria-current="true"]')?.focus({ preventScroll: true });
      void refreshMessages(current);
    } else if (button.hasAttribute('data-chat-back')) {
      stopRecording(true);
      showEmoji(false);
      setCallMenu(false);
      closeShortcut();
      renderComposer(current);
      panel.dataset.mobileView = 'groups';
      (get('[aria-current="true"]') ?? groupList).focus({ preventScroll: true });
    } else if (button === latest) {
      scroll.scrollTop = scroll.scrollHeight;
      scroll.focus({ preventScroll: true });
    } else if (button === history) void loadOlder(current);
    else if (button.hasAttribute('data-chat-retry')) void refresh();
    else if (button===callToggle) setCallMenu(callMenu.hidden);
    else if (button.dataset.callType && current?.group.canSend) {
      setCallMenu(false);
      stopRecording(true);
      const group = current.group;
      calls?.open(endpoint(group),button.dataset.callType==='audio',group.kind==='direct' ? group : undefined);
    } else if (button.dataset.playVoice) {
      const audio=button.nextElementSibling;
      if (!audio.paused) audio.pause();
      else {
        messages.querySelectorAll('audio').forEach(other=>{if (audio!==other) other.pause();});
        void audio.play().catch(()=>notice('语音播放失败，请重试。'));
      }
    } else if (current?.group.canSend && !drafts.get(current.key)?.sending) {
      const draft = drafts.get(current.key) ?? { body: input.value };
      if (button === emojiButton) { showEmoji(emojis.hidden); return; }
      if (button.dataset.emoji) {
        input.setRangeText(button.dataset.emoji,input.selectionStart,input.selectionEnd,'end');
        input.dispatchEvent(new Event('input'));
        showEmoji(false);
        input.focus();
        return;
      }
      if (button === record) {
        voiceMode=!voiceMode;
        showEmoji(false);
        renderComposer(current);
        (voiceMode ? hold : input).focus();
        return;
      }
      if (button === fileButton) {
        picking = current;
        picker.click();
        return;
      }
      if (button.hasAttribute('data-chat-remove-file')) {
        if (draft.pendingVoice) delete draft.pendingVoice;
        else {
          delete draft.file;
          delete draft.mediaKind;
        }
        renderComposer(current);
        return;
      }
      if (!button.dataset.chatReply && !button.hasAttribute('data-chat-cancel')) return;
      draft.reply = current.items.find(item => item.id === button.dataset.chatReply);
      drafts.set(current.key, draft);
      renderComposer(current);
      input.focus();
    }
  });
  function showEmoji(open) {
    emojis.hidden = !open;
    emojiButton.setAttribute('aria-expanded', String(open));
  }

  function stageMedia(thread,file,kind) {
    if (!threadShown(thread) || !thread.group.canSend) return;
    if (!file.size || file.size > mediaLimit) { notice('请选择一份 20 MB 以内的非空文件。'); return; }
    const draft = drafts.get(thread.key) ?? {body:input.value};
    if (draft.sending) return;
    draft.file = file;
    draft.mediaKind = kind;
    drafts.set(thread.key,draft);
    notice();
    renderComposer(thread);
  }

  picker.addEventListener('change', () => {
    if (picker.files[0]) stageMedia(picking,picker.files[0],'file');
    picker.value = '';
    picking = undefined;
  });

  const captureFeedback = (text,cancel=false) => {
    voiceHint.textContent=text;
    voiceBox.classList.toggle('is-cancel',cancel);
    hold.textContent = cancel ? '松开取消' : recording ? '松开发送' : '按住说话';
  };

  function stopRecording(discard = false) {
    const state = recording;
    if (!state) return;
    clearTimeout(state.timer);
    if (discard || !state.recorder) recording = undefined;
    if (state.recorder?.state === 'recording') state.recorder.stop();
    state.stream?.getTracks().forEach(track => track.stop());
    if (!recording) { captureFeedback(discard ? '' : '允许麦克风权限后，请再按住说话。'); renderComposer(current); }
  }

  async function startRecording(gesture) {
    if (recording || !threadShown(current) || !current.group.canSend || hold.disabled) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      notice('请使用支持麦克风录音的浏览器，通过 HTTPS 打开平台。');
      return;
    }
    const state = recording = {thread:current,...gesture};
    notice();
    renderComposer(current);
    captureFeedback('正在启用麦克风…');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({audio:true});
      if (recording!==state) { stream.getTracks().forEach(track=>track.stop()); return; }
      state.stream=stream;
      const mimeType=recordingFormats.find(type=>MediaRecorder.isTypeSupported(type));
      const recorder=state.recorder=new MediaRecorder(stream,{audioBitsPerSecond:32000,...(mimeType ? {mimeType} : {})});
      const chunks=[];
      recorder.ondataavailable=event=>{ if (event.data.size) chunks.push(event.data); };
      recorder.onstop=()=>{
        if (recording!==state) return;
        recording=undefined;
        captureFeedback('');
        if (!threadShown(state.thread)) return;
        const duration=Math.min(60000,Math.round(performance.now()-state.started));
        const file=new File(chunks,'语音消息',{type:recorder.mimeType});
        if (duration<350 || !file.size) { captureFeedback('说话时间太短，请重新录制。'); renderComposer(current); return; }
        const draft=drafts.get(state.thread.key) ?? {body:input.value};
        draft.pendingVoice={file,duration};
        drafts.set(state.thread.key,draft);
        renderComposer(current);
        form.requestSubmit(sendButton);
      };
      recorder.onerror=()=>{
        if (recording!==state) return;
        stopRecording(true);
        notice('录音失败，请重试。');
      };
      recorder.start();
      state.started=performance.now();
      state.timer=setTimeout(()=>stopRecording(state.cancel),60000);
      captureFeedback(state.pointerId==null ? '正在录音 · 松开发送' : '正在录音 · 上滑取消',state.cancel);
    } catch(error) {
      if (recording!==state) return;
      stopRecording(true);
      notice(error.name==='NotAllowedError' ? '请允许访问麦克风后重试。' : '麦克风不可用，请重试。');
    }
  }

  hold.addEventListener('pointerdown',event=>{
    if (event.button!==0 || !event.isPrimary || recording) return;
    event.preventDefault();
    hold.setPointerCapture(event.pointerId);
    void startRecording({pointerId:event.pointerId,y:event.clientY});
  });
  hold.addEventListener('pointermove',event=>{
    if (recording?.pointerId!==event.pointerId || recording.gestureEnded) return;
    recording.cancel=event.clientY<recording.y-48;
    captureFeedback(recording.cancel ? '松开手指，取消发送' : '松开发送 · 上滑取消',recording.cancel);
  });
  hold.addEventListener('pointerup',event=>{
    if (recording?.pointerId!==event.pointerId) return;
    recording.gestureEnded=true;
    stopRecording(recording.cancel || event.clientY<recording.y-48);
  });
  for (const name of ['pointercancel','lostpointercapture']) {
    hold.addEventListener(name,event=>{
      if (recording?.pointerId===event.pointerId && !recording.gestureEnded) stopRecording(true);
    });
  }
  hold.addEventListener('contextmenu',event=>event.preventDefault());
  hold.addEventListener('keydown',event=>{
    if (event.isComposing || ![' ','Enter'].includes(event.key)) return;
    event.preventDefault();
    if (!event.repeat) void startRecording({key:event.key});
  });
  hold.addEventListener('keyup',event=>{
    if (recording?.key!==event.key) return;
    event.preventDefault();
    stopRecording();
  });
  hold.addEventListener('blur',()=>{ if (recording?.key) stopRecording(true); });
  for (const event of ['play','pause','ended']) {
    messages.addEventListener(event,e=>{ if (e.target.matches('audio')) voicePlaying(e.target,event==='play'); },true);
  }

  function renderShortcut() {
    const label = '发送快捷键（当前：' + sendKeys[sendKey] + '）';
    shortcutToggle.title = label;
    shortcutToggle.setAttribute('aria-label',label);
    for (const choice of shortcutChoices) {
      choice.setAttribute('aria-pressed',String(choice.dataset.sendKey===sendKey));
    }
  }

  function closeShortcut(restoreFocus = false) {
    if (!shortcut.open) return;
    shortcut.open = false;
    if (restoreFocus) shortcutToggle.focus({preventScroll:true});
  }

  shortcut.addEventListener('click',async event => {
    const choice = event.target.closest('[data-send-key]');
    if (!choice || choice.disabled) return;
    const next = choice.dataset.sendKey;
    if (next===sendKey) { closeShortcut(true); return; }
    for (const option of shortcutChoices) option.disabled = true;
    try {
      const result = await api('/chat/preferences',{
        method:'PUT',data:{chatSendKey:next},signal:AbortSignal.timeout(10000)
      });
      sendKey = user.chatSendKey = result.chatSendKey;
      renderShortcut();
      closeShortcut(true);
    } catch (error) {
      closeShortcut(true);
      notice(error.status ? error.message : '发送快捷键保存失败，请重试。');
    } finally {
      for (const option of shortcutChoices) option.disabled = false;
    }
  });

  input.addEventListener('keydown',event => {
    if (event.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      spacePress = undefined;
      return;
    }
    if (mention && ['Escape', 'Enter', 'ArrowDown', 'ArrowUp', ' '].includes(event.key)) {
      spacePress = undefined;
      if (event.key === ' ') return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') closeMentions();
      else if (event.key === 'Enter') chooseMention(mention.index);
      else if (mention.members.length) {
        const length = mention.members.length;
        const offset = event.key === 'ArrowDown' ? 1 : -1;
        highlightMention((mention.index + offset + length) % length);
      }
      return;
    }
    if (sendKey === 'space-enter' && event.code === 'Space') {
      if (event.repeat) event.preventDefault();
      else spacePress = { value:input.value,start:input.selectionStart,end:input.selectionEnd };
      return;
    }
    const chord = sendKey === 'space-enter' && event.key === 'Enter' && spacePress;
    const trigger = chord || (sendKey === 'enter' && event.key === 'Enter') || (sendKey === 'space' && event.key === ' ');
    spacePress = undefined;
    if (!trigger || sendButton.disabled) return;
    event.preventDefault();
    if (event.repeat) return;
    if (chord) {
      const {value,start,end} = chord;
      if (input.value === value.slice(0,start) + ' ' + value.slice(end)) {
        input.value = value;
        input.dispatchEvent(new Event('input'));
      }
    }
    if (!sendButton.disabled) form.requestSubmit(sendButton);
  });
  input.addEventListener('keyup',event => {
    if (event.code === 'Space') spacePress = undefined;
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) updateMentions();
  });
  input.addEventListener('click', updateMentions);
  input.addEventListener('blur',() => { spacePress = undefined; closeMentions(); });
  input.addEventListener('compositionstart',() => { spacePress = undefined; closeMentions(); });
  input.addEventListener('compositionend', updateMentions);
  form.addEventListener('submit', send);
  input.addEventListener('input', event => {
    if (!current?.group.canSend) return;
    const draft = drafts.get(current.key) ?? {};
    draft.body = input.value;
    drafts.set(current.key, draft);
    updateSendButton(draft);
    if (!event.isComposing) updateMentions();
  });
  scroll.addEventListener('scroll', () => {
    if (atBottom()) latest.hidden = true;
    void markRead(current);
  });

  const onPointerDown = event => {
    if (!shortcut.contains(event.target)) closeShortcut();
    if (!panel.hidden && !node.contains(event.target) && !calls?.contains(event.target)) setOpen(false);
    else if (!callToggle.parentElement.contains(event.target)) setCallMenu(false);
  };
  const onKeyDown = event => {
    if (event.key !== 'Escape' || panel.hidden || calls?.modalOpen()) return;
    if (shortcut.open) { closeShortcut(true); return; }
    if (!callMenu.hidden) { setCallMenu(false); callToggle.focus(); return; }
    if (!emojis.hidden) { showEmoji(false); emojiButton.focus(); return; }
    setOpen(false, node.contains(document.activeElement));
  };
  document.addEventListener('pointerdown', onPointerDown);
  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('visibilitychange', refresh);
  mobile.addEventListener('change', refresh);
  const timer = setInterval(refresh, 6500);

  void refresh();
  return {
    node,
    userId,
    updateReviewCategories: notifications.updateReviewCategories,
    destroy() {
      destroyed = true;
      stopRecording(true);
      closeMentions();
      calls?.destroy();
      notifications.destroy();
      cancelGroupsRequest();
      clearInterval(timer);
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('visibilitychange', refresh);
      mobile.removeEventListener('change', refresh);
      drafts.clear();
      node.remove();
    }
  };
}

export function mountChat(slot,user,reviewCategories) {
  if (!slot || !user?.id) return unmountChat();
  const userId = String(user.id);
  if (!widget || widget.userId !== userId) {
    unmountChat();
    widget = createChat(user,reviewCategories);
  } else widget.updateReviewCategories(reviewCategories);
  if (widget.node.parentElement !== slot) slot.append(widget.node);
}

export function unmountChat() {
  widget?.destroy();
  widget = undefined;
}
