import { api } from './client.js';
import { escape, icon } from './ui.js';

const countLabel=count=>count>99 ? '99+' : String(count);
const reviewLinks=categories=>categories.map(([id,label,url])=>
  '<a class="notification-row" href="'+escape(url)+'"><span>'+escape(label)+'</span><span data-review-count="'+escape(id)+'"></span></a>').join('');
const tones={
  chat:[[0,0.14,540],[0.16,0.22,790]],
  review:[[0,0.18,390],[0.25,0.14,390],[0.45,0.23,560]],
  online:[[0,0.10,620,230],[0.15,0.11,590,210]],
};
const callTones={
  incoming:[[0,0.19,740],[0.24,0.31,988]],
  outgoing:[[0,0.45,460],[0.57,0.45,460]],
  hangup:[[0,0.10,660],[0.12,0.17,390]],
};

export function createNotifications(user,canChat,reviewCategories,{openChat,closeChat,syncAppBadge}) {
  const node=document.createElement('div');
  node.className='notification-controls';
  node.innerHTML=`<div class="notification-entry">
    <button type="button" class="btn notification-toggle" id="chat-toggle" aria-label="消息提醒"
      aria-controls="notification-menu" aria-expanded="false">
      <span class="notification-glyph" aria-hidden="true">${icon('check')}</span>
      <span class="notification-ticker"><span data-notification-label></span></span>
      <span class="chat-count" data-notification-count hidden></span>
    </button>
    <section class="notification-menu" id="notification-menu" aria-label="消息提醒" hidden>
      ${canChat ? '<button type="button" class="notification-row" data-notification-chat><span>TMIS 消息</span><span data-chat-count></span></button>' : ''}
      ${reviewLinks(reviewCategories)}
      <p class="notification-note" data-notification-status role="status" hidden></p>
    </section>
  </div>
  <label class="notification-quiet">
    <input class="software-switch" type="checkbox" role="switch" aria-label="免打扰" data-notification-quiet>
    <span>免打扰</span>
  </label>`;

  const get=selector=>node.querySelector(selector);
  const button=get('#chat-toggle');
  const menu=get('#notification-menu');
  const quiet=get('[data-notification-quiet]');
  const label=get('[data-notification-label]');
  const badge=get('[data-notification-count]');
  const status=get('[data-notification-status]');
  const reducedMotion=window.matchMedia('(prefers-reduced-motion: reduce)');
  let muted=Boolean(user.notificationsMuted);
  let chatReady=!canChat, workTotal;
  let unread=0, reviews=new Map(), active, chatSeen, reviewSeen;
  let audio, output, nextTone=0, pending, saving=false, disposed=false;
  let callTone, callOutput, callTimer;

  function unlockAudio() {
    if (muted || disposed) return;
    const Context=window.AudioContext || window.webkitAudioContext;
    if (!Context) return;
    try {
      if (!audio) {
        audio=new Context();
        output=audio.createGain();
        output.connect(audio.destination);
      }
      if (audio.state==='suspended') void audio.resume().then(playCallTone).catch(()=>{});
    } catch { /* Browsers can disable audio playback. */ }
  }

  function playTones(pattern, start, destination) {
    for (const [offset,length,frequency,endFrequency] of pattern) {
      const at=start+offset;
      const oscillator=audio.createOscillator();
      const envelope=audio.createGain();
      oscillator.type='triangle';
      oscillator.frequency.setValueAtTime(frequency,at);
      if (endFrequency) oscillator.frequency.exponentialRampToValueAtTime(endFrequency,at+0.045);
      envelope.gain.setValueAtTime(0.001,at);
      envelope.gain.exponentialRampToValueAtTime(0.15,at+(endFrequency ? 0.008 : 0.025));
      envelope.gain.exponentialRampToValueAtTime(0.001,at+length);
      oscillator.connect(envelope);
      envelope.connect(destination);
      oscillator.onended=()=>{ oscillator.disconnect(); envelope.disconnect(); };
      oscillator.start(at);
      oscillator.stop(at+length);
    }
  }

  function ring(type) {
    if (muted || document.hidden || audio?.state!=='running') return;
    const start=Math.max(audio.currentTime+0.025,nextTone);
    playTones(tones[type],start,output);
    const [end,length]=tones[type].at(-1);
    nextTone=start+end+length+0.19;
  }

  function stopCallTone() {
    clearTimeout(callTimer);
    callOutput?.disconnect();
    callOutput=undefined;
  }

  function playCallTone() {
    if (!callTone || callOutput || muted || disposed || audio?.state!=='running') return;
    const type=callTone;
    callOutput=audio.createGain();
    callOutput.connect(audio.destination);
    function pulse() {
      if (audio.state==='running') playTones(callTones[type],audio.currentTime+0.025,callOutput);
      callTimer=setTimeout(type==='hangup' ? stopCallTone : pulse,
        type==='hangup' ? 350 : type==='incoming' ? 2200 : 3200);
    }
    if (type==='hangup') callTone=undefined;
    pulse();
  }

  function setCallTone(type) {
    if (type===callTone && type!=='hangup') return;
    stopCallTone();
    callTone=type==='hangup' && (muted || audio?.state!=='running') ? undefined : type;
    if (callTone && callTone!=='hangup') unlockAudio();
    playCallTone();
  }

  function setMuted(value) {
    const changed=muted!==value;
    muted=value;
    quiet.checked=value;
    if (changed) {
      if (value) stopCallTone();
      else playCallTone();
    }
    if (output) {
      output.gain.value=value ? 0 : 1;
      if (value && changed) {
        // Disconnect this batch so switching back on cannot replay muted tones.
        output.disconnect();
        output=audio.createGain();
        output.connect(audio.destination);
        nextTone=0;
      }
    }
  }

  function hint(message='') {
    status.textContent=message;
    status.hidden=!message;
  }

  const reviewCount=()=>reviewCategories.reduce((sum,[id])=>sum+(reviews.get(id)?.count ?? 0),0);
  const available=()=>[...(unread ? ['chat'] : []),...(reviewCount() ? ['review'] : [])];

  function render() {
    // The launcher shows the sum, independent of the rotating header label.
    const combined = unread + (workTotal ?? 0);
    if (combined > 0 || (chatReady && workTotal !== undefined)) syncAppBadge(combined);
    const types=available();
    if (!types.includes(active)) active=types[0];
    const total=reviewCount();
    const kind=active ?? (canChat ? 'idle' : 'review');
    const text={chat:'TMIS 消息',review:'工作待办',idle:'工作消息'}[kind];
    const count=kind==='chat' ? unread : kind==='review' ? total : 0;
    if (label.textContent!==text) {
      label.textContent=text;
      if (label.animate && !reducedMotion.matches) {
        label.getAnimations().forEach(animation=>animation.cancel());
        label.animate([{transform:'translateY(75%)',opacity:0},{transform:'translateY(0)',opacity:1}],{duration:240,easing:'ease-out'});
      }
    }
    button.dataset.notificationType=kind;
    badge.hidden=!count;
    badge.textContent=countLabel(count);
    button.setAttribute('aria-label', ['消息提醒',canChat ? 'TMIS 消息 '+unread+' 条未读' : '',
      reviewCategories.length ? '工作待办 '+total+' 项' : ''].filter(Boolean).join('，'));
    if (canChat) get('[data-chat-count]').textContent=unread ? countLabel(unread)+' 条未读' : '进入会话';
    for (const [id] of reviewCategories) {
      const count=reviews.get(id)?.count || 0;
      const counter=get('[data-review-count="'+id+'"]');
      counter.closest('.notification-row').classList.toggle('has-pending',count>0);
      counter.textContent=count ? countLabel(count)+' 项待办' : '暂无待办';
    }
  }

  function updateChat(count,latest) {
    chatReady=true;
    unread=count;
    if (latest!==undefined) {
      const newest=BigInt(latest || 0);
      if (chatSeen!==undefined && newest>chatSeen) ring('chat');
      if (chatSeen===undefined || newest>chatSeen) chatSeen=newest;
    }
    render();
  }

  function updateReviewCategories(categories) {
    if (JSON.stringify(categories)===JSON.stringify(reviewCategories)) return;
    reviewCategories = categories;
    menu.querySelectorAll('[data-review-count]').forEach(item=>item.closest('a').remove());
    status.insertAdjacentHTML('beforebegin',reviewLinks(categories));
    render();
    void refresh();
  }

  async function refresh() {
    if (disposed || pending || saving || document.hidden) return;
    const controller=new AbortController();
    pending=controller;
    try {
      const result=await api('/notifications',{signal:controller.signal});
      if (controller.signal.aborted) return;
      setMuted(result.muted);
      const newest=Math.max(0,...result.reviews.map(row=>Date.parse(row.latest) || 0));
      if (reviewSeen!==undefined && newest>reviewSeen) ring('review');
      reviewSeen=Math.max(reviewSeen || 0,newest);
      workTotal=result.reviews.reduce((sum,row)=>sum+row.count,0);
      reviews=new Map(result.reviews.map(row=>[row.category,row]));
      hint();
      render();
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error.status===401) {
        workTotal=undefined;
        unread=0;
        syncAppBadge(null);
      }
      hint(error.status===401 ? '登录已失效' : '无法刷新消息提醒');
    } finally {
      if (pending===controller) pending=undefined;
    }
  }

  function setOpen(open,focus=false) {
    menu.hidden=!open;
    button.setAttribute('aria-expanded',String(open));
    if (open) menu.querySelector('.notification-row')?.focus();
    else if (focus) button.focus();
  }

  button.onclick=()=>{
    if (menu.hidden) {
      closeChat();
      void refresh();
    }
    setOpen(menu.hidden);
  };
  if (canChat) get('[data-notification-chat]').onclick=()=>{
    setOpen(false);
    openChat();
  };
  menu.addEventListener('click',event=>{
    if (event.target.closest('a')) setOpen(false);
  });
  quiet.onchange=async()=>{
    const previous=muted;
    const value=quiet.checked;
    saving=true;
    quiet.disabled=true;
    pending?.abort();
    pending=undefined;
    setMuted(value);
    if (!value) unlockAudio();
    try {
      const {muted:saved}=await api('/notifications/settings',{method:'PUT',data:{muted:value}});
      if (!disposed) setMuted(saved);
    } catch(error) {
      if (!disposed) {
        setMuted(previous);
        setOpen(true);
        hint(error.message);
      }
    } finally {
      saving=false;
      quiet.disabled=false;
    }
  };

  const outside=event=>{ if (!node.contains(event.target)) setOpen(false); };
  const escapeMenu=event=>{ if (event.key==='Escape' && !menu.hidden) setOpen(false,true); };
  document.addEventListener('pointerdown',outside);
  document.addEventListener('keydown',escapeMenu);
  document.addEventListener('click',unlockAudio,true);
  document.addEventListener('keydown',unlockAudio,true);
  const rotate=setInterval(()=>{
    const types=available();
    if (types.length<2 || document.hidden || !menu.hidden || button.matches(':hover, :focus-visible')) return;
    active=types[(types.indexOf(active)+1)%types.length];
    render();
  },4000);
  setMuted(muted);
  render();

  return { node,button,refresh,updateChat,updateReviewCategories,setCallTone,contactOnline:()=>ring('online'),destroy() {
    disposed=true;
    pending?.abort();
    clearInterval(rotate);
    stopCallTone();
    document.removeEventListener('pointerdown',outside);
    document.removeEventListener('keydown',escapeMenu);
    document.removeEventListener('click',unlockAudio,true);
    document.removeEventListener('keydown',unlockAudio,true);
    if (audio) void audio.close().catch(()=>{});
    node.remove();
  }};
}
