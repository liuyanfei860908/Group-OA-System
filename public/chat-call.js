import { api } from './client.js';
import { icon, query } from './ui.js';

const videoLimits = { width:{ideal:480,max:640},height:{ideal:270,max:360},frameRate:{ideal:12,max:15} };
const maxPeople = 4;
const stopStream = stream => stream?.getTracks().forEach(track=>track.stop());

export function createCalls(node,token,user,setCallTone) {
  const modal=document.createElement('dialog');
  modal.className='chat-call';
  modal.setAttribute('aria-labelledby','chat-call-title');
  modal.innerHTML=`<header class="chat-call-head">
      <h3 id="chat-call-title">视频通话</h3>
      <div class="chat-call-window-actions">
        <button type="button" class="chat-icon-btn" data-minimize aria-label="最小化通话" title="最小化" hidden>−</button>
        <button type="button" class="chat-icon-btn" data-close aria-label="关闭通话">×</button>
      </div>
    </header>
    <form id="chat-call-member-form" class="chat-call-select" hidden>
      <label class="field"><span>查找群成员</span><input type="search" name="search" maxlength="80" placeholder="输入姓名或账号"></label>
      <fieldset><legend>选择群成员</legend><div class="chat-call-members"></div></fieldset>
      <p class="chat-call-selection" aria-live="polite"></p>
    </form>
    <div class="chat-call-stage" hidden>
      <div class="chat-call-people"></div>
      <video data-local autoplay playsinline muted aria-label="本机画面" hidden></video>
    </div>
    <p class="chat-call-status" role="status"></p>
    <div class="chat-call-actions">
      <button type="button" class="btn small" data-mic hidden>关闭麦克风</button>
      <button type="button" class="btn small" data-camera hidden>关闭摄像头</button>
      <button type="button" class="btn small" data-invite hidden>添加成员</button>
      <button type="submit" class="btn primary small" form="chat-call-member-form" data-start hidden disabled>呼叫</button>
      <button type="button" class="btn chat-call-action chat-call-answer" data-accept aria-label="接听" title="接听" hidden>${icon('phone')}</button>
      <button type="button" class="btn small" data-end>取消</button>
    </div>`;
  const dock=document.createElement('div');
  dock.className='chat-call-dock';
  dock.hidden=true;
  dock.setAttribute('role','group');
  dock.setAttribute('aria-label','已最小化的通话');
  dock.innerHTML=`<span class="chat-call-dock-status" role="status"></span>
    <button type="button" class="btn small" data-restore aria-label="恢复通话窗口">恢复</button>
    <button type="button" class="btn small" data-dock-end></button>`;
  document.body.append(modal,dock);
  const get=selector=>modal.querySelector(selector);
  const form=get('form'), list=get('.chat-call-members'), search=form.elements.search;
  const stage=get('.chat-call-stage'), people=get('.chat-call-people'), local=get('[data-local]');
  const start=get('[data-start]'), accept=get('[data-accept]'), end=get('[data-end]');
  const mic=get('[data-mic]'), camera=get('[data-camera]'), invite=get('[data-invite]');
  const title=get('h3'), selectionStatus=get('.chat-call-selection');
  const feedback=get('[role="status"]');
  const minimize=get('[data-minimize]');
  const restore=dock.querySelector('[data-restore]');
  const dockEnd=dock.querySelector('[data-dock-end]');
  const dockStatus=dock.querySelector('[role="status"]');
  const request=(url,options)=>api(url,{signal:AbortSignal.timeout(10000),...options});
  const roomUrl=call=>'/chat/rooms/'+call.id;
  let current, selection, destroyed, polling, pollTimer, searchTimer, memberRequest;
  const status=value=>{
    feedback.textContent=value;
    if (!dock.hidden) {
      dockStatus.textContent=value;
      dockStatus.title=value;
    }
  };
  const callLabel=(audioOnly,group)=> (group ? '群' : '')+(audioOnly ? '语音' : '视频')+(group ? '' : '通话');

  function display() {
    if (!modal.open && modal.isConnected) {
      dock.hidden=true;
      modal.showModal();
    }
  }

  function minimizeCall() {
    if (!current?.joined || !current.registered || !modal.open) return;
    restore.hidden=false;
    setEndButton(dockEnd,'挂断',true);
    dock.hidden=false;
    status(feedback.textContent || title.textContent);
    modal.close();
    restore.focus({preventScroll:true});
  }

  function setEndButton(button,label,phone) {
    button.classList.toggle('chat-call-action',phone);
    button.classList.toggle('chat-call-hangup',phone);
    button.setAttribute('aria-label',label);
    button.title=label;
    if (phone) {
      if (!button.firstElementChild) button.innerHTML=icon('phone');
    } else button.textContent=label;
  }

  function setEnd(label,phone=false) {
    setEndButton(end,label,phone);
  }

  function closePeer(link) {
    clearTimeout(link.iceTimer);
    clearTimeout(link.connectTimer);
    link.peer?.close();
    if (link.video) link.video.srcObject=null;
  }

  function closeSelection() {
    selection=undefined;
    clearTimeout(searchTimer);
    memberRequest?.abort();
    form.hidden=start.hidden=true;
  }

  function finish(reason='',notify=true,playSound=true) {
    const call=current;
    const wasMinimized=!dock.hidden && !!call;
    current=undefined;
    closeSelection();
    if (call) {
      setCallTone(playSound && call.registered && !destroyed ? 'hangup' : undefined);
      clearTimeout(call.setupTimer);
      if (notify && call.registered) {
        void request(roomUrl(call),{method:'PUT',keepalive:true,data:{action:'leave'}}).catch(()=>{});
      }
      for (const link of call.links.values()) closePeer(link);
      stopStream(call.stream);
    }
    local.srcObject=null;
    stage.hidden=local.hidden=mic.hidden=camera.hidden=invite.hidden=accept.hidden=minimize.hidden=true;
    people.replaceChildren();
    modal.classList.remove('chat-call-wide');
    setEnd('关闭');
    if (wasMinimized && reason) {
      const hadFocus=dock.contains(document.activeElement);
      restore.hidden=true;
      setEndButton(dockEnd,'关闭',false);
      status(reason);
      if (hadFocus) dockEnd.focus({preventScroll:true});
      return;
    }
    dock.hidden=true;
    status(reason);
    if (!reason) modal.close();
  }

  function errorText(error) {
    if (error.name==='NotAllowedError') return '请允许访问摄像头和麦克风后重试。';
    if (['NotReadableError','NotFoundError'].includes(error.name)) return '摄像头或麦克风不可用。';
    return error.status ? error.message : '通话连接失败，请重试。';
  }

  function updateSelection() {
    if (!selection) return;
    const count=selection.ids.size;
    selectionStatus.textContent=count ?
      '已选 '+count+' 人'+(selection.add ? '' : count===1 ? ' · 一对一'+(selection.audioOnly ? '语音' : '视频') : ' · '+callLabel(selection.audioOnly,true)) :
      '最多可选 '+selection.limit+' 位成员';
    start.disabled=!count || selection.submitting;
    for (const checkbox of list.querySelectorAll('input')) {
      checkbox.disabled=selection.submitting || (!checkbox.checked && count>=selection.limit);
    }
  }

  async function listMembers(state) {
    memberRequest?.abort();
    const controller=new AbortController();
    memberRequest=controller;
    const timer=setTimeout(()=>controller.abort(),10000);
    const value=search.value;
    try {
      const result=await request(state.path+'/call-members'+query({q:value}),{signal:controller.signal});
      if (selection!==state || memberRequest!==controller || search.value!==value) return;
      list.replaceChildren();
      for (const person of result.members) {
        if (state.excluded.has(person.id)) continue;
        const label=document.createElement('label');
        const input=document.createElement('input');
        input.type='checkbox';
        input.value=person.id;
        input.checked=state.ids.has(person.id);
        label.append(input,document.createTextNode(person.name));
        list.append(label);
      }
      status(list.children.length ? '' : '没有可选成员。');
      updateSelection();
    } catch(error) {
      if (selection===state && memberRequest===controller) {
        status(error.status ? error.message : '群成员加载失败，请修改搜索条件后重试。');
      }
    } finally { clearTimeout(timer); }
  }

  function selectPeople(path,call,audioOnly=false) {
    const state=selection={path,audioOnly,add:!!call,ids:new Set(),excluded:new Set(call?.people.map(p=>p.id) ?? []),
      limit:maxPeople-(call?.people.length ?? 1)};
    form.hidden=start.hidden=false;
    start.textContent=call ? '发送邀请' : '呼叫';
    setEnd('取消');
    list.replaceChildren();
    search.value='';
    status('正在加载群成员…');
    updateSelection();
    display();
    search.focus();
    void listMembers(state);
  }

  function open(path,audioOnly=false,contact) {
    if (destroyed) return;
    if (current) { display(); return; }
    title.textContent=callLabel(audioOnly,false);
    if (contact) {
      display();
      void startCall({path,audioOnly,ids:new Set([contact.id]),name:contact.name});
    } else selectPeople(path,undefined,audioOnly);
  }

  search.addEventListener('input',()=>{
    clearTimeout(searchTimer);
    searchTimer=setTimeout(()=>{ if (selection) void listMembers(selection); },250);
  });
  list.addEventListener('change',event=>{
    if (!selection || event.target.type!=='checkbox') return;
    const id=Number(event.target.value);
    if (event.target.checked && selection.ids.size<selection.limit) selection.ids.add(id);
    else selection.ids.delete(id);
    updateSelection();
  });

  const makeCall=(data)=>({...data,people:[],links:new Map(),cursor:0,lastSignal:Date.now()});
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    const state=selection;
    if (!state?.ids.size || state.submitting) return;
    state.submitting=true;
    updateSelection();
    if (state.add) {
      try {
        await request(roomUrl(current),{method:'PUT',data:{action:'invite',users:[...state.ids]}});
        if (selection===state) { closeSelection(); setEnd('挂断',true); status('已发送邀请'); }
      } catch(error) {
        if (selection===state) { state.submitting=false; updateSelection(); status(errorText(error)); }
      }
      return;
    }
    await startCall(state);
  });

  async function startCall(state) {
    const call=current=makeCall({id:token(),path:state.path,owner:true,joined:true,audioOnly:state.audioOnly,groupCall:state.ids.size>1});
    closeSelection();
    title.textContent=callLabel(call.audioOnly,call.groupCall);
    setEnd('取消呼叫',true);
    status(state.name ? '正在呼叫 '+state.name+'…' : '正在发送邀请…');
    try {
      await request(call.path+'/rooms',{method:'POST',data:{id:call.id,users:[...state.ids],audioOnly:call.audioOnly}});
      call.registered=true;
      if (current!==call) {
        void request(roomUrl(call),{method:'PUT',data:{action:'leave'}}).catch(()=>{});
        return;
      }
      minimize.hidden=false;
      status('等待对方接听…');
      setCallTone('outgoing');
      void pollSoon();
    } catch(error) {
      if (current===call) finish(errorText(error));
    }
  }

  accept.addEventListener('click',async ()=>{
    const call=current;
    if (!call || call.joining) return;
    call.joining=true;
    setCallTone();
    accept.hidden=true;
    setEnd('挂断',true);
    status('正在接听…');
    try {
      await request(roomUrl(call),{method:'PUT',data:{action:'join'}});
      if (current!==call) return;
      call.joined=true;
      minimize.hidden=false;
      void pollSoon();
    } catch(error) {
      if (current===call) finish(errorText(error),error.status!==409);
    }
  });

  function signal(call,link,payload) {
    return request(roomUrl(call)+'/signals',{method:'POST',data:{recipientId:link.id,payload}});
  }

  function linkError(call,link) {
    if (current!==call || call.links.get(link.id)!==link || link.failed) return;
    link.failed=true;
    closePeer(link);
    link.tile.classList.add('is-unavailable');
    link.label.textContent=link.name+' · 连接失败';
    if ([...call.links.values()].every(item=>item.failed) && !call.people.some(person=>person.state==='invited')) {
      finish('音视频连接失败，请检查双方网络后重新呼叫。');
    } else {
      status('有成员的视频连接失败');
    }
  }

  function scheduleIce(call,link) {
    if (link.iceTimer || !link.candidates.length || link.failed || current!==call) return;
    link.iceTimer=setTimeout(async ()=>{
      const candidates=link.candidates.splice(0,20);
      try { await signal(call,link,{type:'ice',candidates}); }
      catch(error) { if (error.status!==409) linkError(call,link); }
      finally { link.iceTimer=null; scheduleIce(call,link); }
    },180);
  }

  function addPeer(call,person) {
    const tile=document.createElement('div');
    tile.className='chat-call-person';
    tile.dataset.user=person.id;
    const placeholder=document.createElement('span');
    placeholder.className='chat-call-initial';
    placeholder.textContent=[...person.name][0] ?? '?';
    const video=document.createElement(call.audioOnly ? 'audio' : 'video');
    video.autoplay=true;
    video.playsInline=true;
    video.setAttribute('aria-label',person.name+(call.audioOnly ? '的通话声音' : '的视频画面'));
    const label=document.createElement('span');
    label.className='chat-call-name';
    label.textContent=person.name+' · 连接中';
    tile.append(placeholder,video,label);
    people.append(tile);
    const peer=new RTCPeerConnection({iceServers:call.iceServers,bundlePolicy:'max-bundle'});
    const link={id:person.id,name:person.name,tile,video,label,peer,candidates:[],pendingIce:[]};
    call.links.set(person.id,link);
    const audio=call.stream.getAudioTracks()[0];
    if (audio) peer.addTrack(audio,call.stream);
    if (call.videoTrack) {
      const sender=link.camera=peer.addTrack(call.videoTrack,call.stream);
      const parameters=sender.getParameters();
      if (parameters.encodings?.length) {
        parameters.encodings[0].maxBitrate=320000;
        parameters.encodings[0].maxFramerate=15;
        void sender.setParameters(parameters).catch(()=>{});
      }
    }
    peer.onicecandidate=event=>{
      if (!event.candidate || current!==call || link.failed) return;
      link.candidates.push(event.candidate.toJSON());
      scheduleIce(call,link);
    };
    const remote=new MediaStream();
    peer.ontrack=event=>{
      if (current!==call) return;
      const track=event.track;
      remote.addTrack(track);
      if (!video.srcObject) video.srcObject=remote;
      if (track.kind==='video') {
        track.onunmute=()=>tile.classList.add('has-stream');
        track.onmute=()=>tile.classList.remove('has-stream');
        if (!track.muted) tile.classList.add('has-stream');
      }
      void video.play().catch(error=>{
        if (error.name==='NotAllowedError') {
          video.controls=true;
          tile.classList.add('needs-play');
        }
      });
    };
    peer.onconnectionstatechange=()=>{
      if (current!==call || link.failed) return;
      if (peer.connectionState==='connected') {
        link.connected=true;
        clearTimeout(link.connectTimer);
        label.textContent=person.name;
        status(callLabel(call.audioOnly,false)+'中');
      }
      if (peer.connectionState==='failed') linkError(call,link);
    };
    link.connectTimer=setTimeout(()=>{ if (!link.connected) linkError(call,link); },21000);
    if (user.id<person.id) {
      void (async ()=>{
        await peer.setLocalDescription(await peer.createOffer());
        await signal(call,link,{type:'offer',description:peer.localDescription.sdp});
      })().catch(()=>linkError(call,link));
    }
  }

  async function applySignal(call,entry) {
    const link=call.links.get(entry.senderId);
    if (!link || link.failed) return;
    const {type,description,candidates}=entry.payload;
    try {
      if (type==='ice') link.pendingIce.push(...candidates);
      else {
        if (link.peer.remoteDescription) return;
        await link.peer.setRemoteDescription({type,sdp:description});
        if (type==='offer') {
          await link.peer.setLocalDescription(await link.peer.createAnswer());
          await signal(call,link,{type:'answer',description:link.peer.localDescription.sdp});
        }
      }
      if (link.peer.remoteDescription) {
        for (const candidate of link.pendingIce.splice(0)) {
          await link.peer.addIceCandidate(candidate).catch(()=>{});
        }
      }
    } catch { linkError(call,link); }
  }

  async function capture(call) {
    if (call.capturing || call.stream) return;
    call.capturing=true;
    status(call.audioOnly ? '正在开启麦克风…' : '正在开启摄像头和麦克风…');
    call.setupTimer=setTimeout(()=>{
      if (current===call && !call.stream) finish('设备启动超时，请检查权限后重试。');
    },22000);
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) {
        finish('当前浏览器不支持视频通话，请使用支持摄像头的浏览器打开。');
        return;
      }
      const stream=await navigator.mediaDevices.getUserMedia({audio:true,video:call.audioOnly ? false : videoLimits});
      if (current!==call) { stopStream(stream); return; }
      clearTimeout(call.setupTimer);
      call.stream=stream;
      call.videoTrack=stream.getVideoTracks()[0];
      if (!call.audioOnly) local.srcObject=stream;
      local.hidden=camera.hidden=call.audioOnly;
      mic.hidden=false;
      mic.textContent='关闭麦克风';
      camera.textContent='关闭摄像头';
      showStage(call);
      status('正在连接音视频…');
      void pollSoon();
    } catch(error) {
      if (current===call) finish(errorText(error));
    }
  }

  function showStage(call) {
    stage.dataset.group=String(!!call.groupCall);
    stage.hidden=false;
    modal.classList.add('chat-call-wide');
    invite.hidden=!call.owner || !call.groupCall || call.people.length>=maxPeople || !!selection;
    setEnd('挂断',true);
  }

  async function syncRoom(call) {
    const {people:present,signals,state,iceServers}=await request(roomUrl(call)+query({
      after:call.cursor,config:call.iceServers ? undefined : 1,heartbeat:call.joined ? 1 : undefined,
    }));
    if (current!==call) return;
    if (!call.owner && !call.joined && state==='joined' && !call.joining) {
      finish('此来电已在其他窗口接听。',false,false);
      return;
    }
    if (!call.joined) return;
    call.people=present;
    call.lastSignal=Date.now();
    if (iceServers) call.iceServers=iceServers;
    const others=present.filter(person=>person.id!==user.id);
    if (!others.length && call.owner) { finish('对方未接听或通话已结束。'); return; }
    const joined=others.filter(person=>person.state==='joined');
    if (call.owner && joined.length) setCallTone();
    const waiting=others.filter(person=>person.state==='invited');
    if (!joined.length && call.owner && !call.stream && !selection) {
      status(waiting.map(person=>person.name).join('、')+' · 等待接听');
    }
    for (const [id,link] of call.links) {
      if (joined.some(person=>person.id===id)) continue;
      closePeer(link);
      link.tile.remove();
      call.links.delete(id);
    }
    if (!joined.length && call.stream) {
      stopStream(call.stream);
      call.stream=null;
      call.capturing=false;
      local.srcObject=null;
      local.hidden=mic.hidden=camera.hidden=true;
      stage.hidden=true;
      modal.classList.remove('chat-call-wide');
    }
    if (!joined.length) {
      invite.hidden=!call.owner || !call.groupCall || call.people.length>=maxPeople || !!selection;
      return;
    }
    if (call.links.size && !waiting.length && [...call.links.values()].every(link=>link.failed) && joined.every(person=>call.links.has(person.id))) {
      finish('音视频连接失败，请检查双方网络后重新呼叫。');
      return;
    }
    if (!call.stream) { void capture(call); return; }
    for (const person of joined) if (!call.links.has(person.id)) addPeer(call,person);
    if (!selection) showStage(call);
    for (const entry of signals) {
      if (current!==call) return;
      await applySignal(call,entry);
      call.cursor=entry.id;
    }
    if (call.groupCall && waiting.length && !selection && [...call.links.values()].some(link=>link.connected)) {
      status('等待 '+waiting.map(person=>person.name).join('、')+' 接听');
    }
  }

  async function pollSoon() {
    clearTimeout(pollTimer);
    if (destroyed || polling) return;
    polling=true;
    const call=current;
    try {
      if (!node.isConnected || document.hidden && !call) return;
      if (call?.registered) await syncRoom(call);
      else if (!call) {
        const {invitation}=await request('/chat/rooms');
        if (destroyed || current || !invitation) return;
        closeSelection();
        current=makeCall({...invitation,registered:true});
        const label=callLabel(invitation.audioOnly,invitation.groupCall);
        title.textContent=label+'邀请';
        accept.hidden=false;
        setEnd('拒绝',true);
        status(invitation.name+' 邀请你加入'+label);
        display();
        setCallTone('incoming');
      }
    } catch(error) {
      if (call && current===call && ([401,403,404].includes(error.status) || Date.now()-call.lastSignal>35000)) {
        finish(error.status===404 ? '通话已结束。' : '通话连接已中断。',false);
      }
    } finally {
      polling=false;
      if (!destroyed) {
        const ready=current?.links.size && [...current.links.values()].every(link=>link.connected || link.failed);
        pollTimer=setTimeout(pollSoon,current ? ready ? 2400 : 800 : 4200);
      }
    }
  }

  function close() {
    if (selection?.add && current) { closeSelection(); setEnd('挂断',true); return; }
    finish();
  }

  end.addEventListener('click',close);
  get('[data-close]').addEventListener('click',close);
  minimize.addEventListener('click',minimizeCall);
  restore.addEventListener('click',display);
  dockEnd.addEventListener('click',()=>finish());
  invite.addEventListener('click',()=>{ if (current?.owner) selectPeople(current.path,current,current.audioOnly); });
  mic.addEventListener('click',()=>{
    const audio=current?.stream?.getAudioTracks()[0];
    if (!audio) return;
    audio.enabled=!audio.enabled;
    mic.textContent=audio.enabled ? '关闭麦克风' : '开启麦克风';
  });
  camera.addEventListener('click',async ()=>{
    const call=current;
    if (!call?.stream || camera.disabled) return;
    camera.disabled=true;
    try {
      const track=call.stream.getVideoTracks()[0];
      if (!local.hidden) {
        local.hidden=true;
        track?.stop();
        if (track) call.stream.removeTrack(track);
        await Promise.allSettled([...call.links.values()].map(link=>link.camera?.replaceTrack(null)));
      } else {
        const stream=await navigator.mediaDevices.getUserMedia({video:videoLimits});
        if (current!==call) { stopStream(stream); return; }
        const replacement=stream.getVideoTracks()[0];
        call.stream.addTrack(replacement);
        call.videoTrack=replacement;
        await Promise.allSettled([...call.links.values()].map(link=>link.camera?.replaceTrack(replacement)));
        local.hidden=false;
      }
      camera.textContent=local.hidden ? '开启摄像头' : '关闭摄像头';
    } catch(error) { if (current===call) status(errorText(error)); }
    finally { camera.disabled=false; }
  });
  modal.addEventListener('cancel',event=>{event.preventDefault();close();});
  document.addEventListener('visibilitychange',pollSoon);
  window.addEventListener('pagehide',finishOnExit);
  function finishOnExit() { if (current) finish('',true,false); }
  void pollSoon();
  return {
    open,
    modalOpen:()=>modal.open,
    contains:target=>modal.contains(target) || dock.contains(target),
    destroy() {
      destroyed=true;
      finish();
      clearTimeout(pollTimer);
      document.removeEventListener('visibilitychange',pollSoon);
      window.removeEventListener('pagehide',finishOnExit);
      modal.remove();
      dock.remove();
    }
  };
}
