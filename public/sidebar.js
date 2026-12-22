const desktop = matchMedia(navigator.userAgent.includes('MoumouAndroid') ? 'not all' : '(min-width: 701px)');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const easing = 'cubic-bezier(.2,.75,.25,1)';
const primary = 'nav > [data-nav-item] > .nav-link';
const controls = primary + '.nav-toggle';

export function bindSidebar(bar, user, expanded, previous) {
  const shell = bar.parentElement;
  const handle = bar.nextElementSibling;
  const fold = bar.querySelector('.nav-collapse');
  const indicator = bar.querySelector('.nav-indicator');
  const events = new AbortController();
  const {signal} = events;
  const key = 'oa-sidebar:' + user;
  let compact = false, width = 0, popup, origin;
  // A pending page request can rebuild the shell after another menu was opened.
  let browsing = previous?.hash === location.hash ? previous.browsing : null;
  let menuHash = previous?.hash;
  try {
    const prefs = JSON.parse(localStorage.getItem(key));
    compact = prefs?.compact === true;
    width = Number(prefs?.width) || 0;
  } catch {}
  function save() {
    try { localStorage.setItem(key,JSON.stringify({compact,width})); } catch {}
  }
  const rail = () => compact && desktop.matches;
  const tooltip = bar.querySelector('.nav-tooltip');
  let labelMotion;
  function hideLabel() {
    labelMotion?.cancel();
    tooltip.hidden = true;
  }
  function fadeLabel() {
    if (tooltip.hidden || reduced.matches) return hideLabel();
    const opacity = Number(getComputedStyle(tooltip).opacity);
    if (!opacity) return hideLabel();
    labelMotion?.cancel();
    labelMotion = tooltip.animate([{opacity},{opacity:0}],{duration:150*opacity,easing:'ease-out'});
    labelMotion.onfinish = hideLabel;
  }
  function showLabel(event) {
    const link = event.target;
    if (!rail() || popup || event.buttons || event.pointerType === 'touch' || !link.matches(primary)) return;
    if (event.type === 'focusin' && !link.matches(':focus-visible')) return;
    const box = link.getBoundingClientRect();
    labelMotion?.cancel();
    tooltip.textContent = link.querySelector('.nav-name').textContent;
    tooltip.style.top = Math.max(24,Math.min(innerHeight-24,box.top+box.height/2))+'px';
    tooltip.hidden = false;
    if (!reduced.matches) labelMotion = tooltip.animate([{opacity:0},{opacity:1}],
      {delay:100,duration:200,easing:'ease-out',fill:'backwards'});
  }
  bar.addEventListener('pointerenter',showLabel,true);
  bar.addEventListener('pointerleave',event => {
    if (event.target.matches(primary)) fadeLabel();
  },true);
  bar.addEventListener('focusin',showLabel);
  bar.addEventListener('focusout',fadeLabel);
  bar.addEventListener('pointerdown',hideLabel);
  bar.addEventListener('scroll',hideLabel);
  window.addEventListener('blur',hideLabel,{signal});

  function position() {
    // A menu button changes the browsing target without changing the page.
    const target = popup?.previousElementSibling || (browsing && bar.querySelector(browsing));
    const selected = target && !target.closest('[inert]') && target.getClientRects().length ? target : null;
    const last = bar.querySelector('.nav-browsing');
    if (last !== selected) {
      last?.classList.remove('nav-browsing');
      selected?.classList.add('nav-browsing');
    }
    const current = selected || [...bar.querySelectorAll('.nav-link.active,.nav-toggle.current')].reverse()
      .find(link => !link.closest('.nav-flyout,[inert]') && link.getClientRects().length);
    indicator.hidden = !current;
    if (!current) return;
    const box = current.getBoundingClientRect();
    const bounds = bar.getBoundingClientRect();
    indicator.style.width = box.width+'px';
    indicator.style.height = box.height+'px';
    indicator.style.transform = 'translate('+(box.left-bounds.left)+'px,'+(box.top-bounds.top+bar.scrollTop)+'px)';
    if (origin && !reduced.matches && desktop.matches) {
      const dx = origin.left-box.left, dy = origin.top-box.top;
      if (dx || dy) indicator.animate([
        {transform:indicator.style.transform+' translate('+dx+'px,'+dy+'px) scale('+origin.width/box.width+','+origin.height/box.height+')'},
        {transform:indicator.style.transform}
      ],{duration:260,easing});
    }
    origin = null;
  }
  function closePopup(focus=false) {
    if (!popup) return;
    const button = popup.previousElementSibling;
    popup.hidden = true;
    popup.classList.remove('nav-flyout');
    popup.style.removeProperty('top');
    button.setAttribute('aria-expanded','false');
    popup = null;
    position();
    if (focus) button.focus({preventScroll:true});
  }
  function placePopup() {
    if (!popup) return;
    const box = popup.previousElementSibling.getBoundingClientRect();
    popup.style.top = Math.max(10,Math.min(box.top,innerHeight-popup.offsetHeight-10))+'px';
  }
  function sync() {
    hideLabel();
    if (popup && !popup.isConnected) popup = null;
    for (const link of bar.querySelectorAll(primary)) {
      link.title = !rail() && link.hasAttribute('data-sort-label') ? '左键长按拖动排序，或按 Alt + 上下方向键' : '';
      if (!link.matches(controls)) continue;
      const menu = link.nextElementSibling;
      if (menu.dataset.open == null) menu.dataset.open = String(!menu.hidden);
      const open = rail() ? menu === popup : menu.dataset.open === 'true';
      menu.getAnimations().forEach(animation => animation.cancel());
      menu.inert = menu.hidden = !open;
      link.setAttribute('aria-expanded',String(open));
    }
    position();
  }
  function resize(value) {
    const max = Math.min(360,Math.floor(innerWidth*.36));
    width = value ? Math.round(Math.max(186,Math.min(max,value))) : 0;
    if (width) shell.style.setProperty('--nav-width',width+'px');
    else shell.style.removeProperty('--nav-width');
    handle.setAttribute('aria-valuemin','186');
    handle.setAttribute('aria-valuemax',max);
    handle.setAttribute('aria-valuenow',width || (innerWidth<=1080 ? 186 : Math.round(Math.max(200,Math.min(innerWidth*.15,236)))));
  }
  function layout() {
    closePopup();
    shell.classList.toggle('nav-compact',rail());
    fold.title = rail() ? '展开侧边栏' : '收起侧边栏';
    fold.setAttribute('aria-label',fold.title);
    fold.setAttribute('aria-expanded',String(!rail()));
    bar.querySelector('.brand').inert = rail();
    if (desktop.matches) {
      bar.classList.remove('open');
      resize(width);
    }
    sync();
  }
  fold.onclick = () => {
    browsing = null;
    compact = !compact;
    layout();
    save();
  };
  handle.onpointerdown = e => {
    if (e.button !== 0) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    shell.classList.add('nav-resizing');
    const start = bar.offsetWidth;
    handle.onpointermove = move => resize(start+move.clientX-e.clientX);
  };
  handle.onlostpointercapture = () => {
    handle.onpointermove = null;
    shell.classList.remove('nav-resizing');
    save();
  };
  handle.ondblclick = () => { resize(0); save(); };
  handle.onkeydown = e => {
    if (!['ArrowLeft','ArrowRight','Home','End'].includes(e.key)) return;
    e.preventDefault();
    resize(e.key==='Home'?186:e.key==='End'?360:(width || bar.offsetWidth)+(e.key==='ArrowLeft'?-12:12));
    save();
  };

  function accordion(button,open) {
    const menu = button.nextElementSibling;
    const start = menu.getBoundingClientRect().height;
    menu.getAnimations().forEach(animation => animation.cancel());
    expanded.set(button.dataset.kind,open);
    menu.dataset.open = String(open);
    button.setAttribute('aria-expanded',String(open));
    menu.inert = !open;
    menu.hidden = false;
    if (reduced.matches) { menu.hidden = !open; return; }
    const end = open ? menu.scrollHeight : 0;
    const motion = menu.animate([{height:start+'px'},{height:end+'px'}],{duration:240,easing});
    motion.onfinish = () => { menu.hidden = !open; position(); };
    if (open) [...menu.children].forEach((row,i) => {
      row.animate([{opacity:0,transform:'translateY(-5px)'},{opacity:1,transform:'none'}],
        {duration:160,delay:Math.min(i,6)*24,fill:'backwards',easing});
    });
  }
  function toggle(button) {
    const menu = button.nextElementSibling;
    if (rail() && button.matches(controls)) {
      hideLabel();
      const closing = popup === menu;
      closePopup();
      if (closing) return;
      popup = menu;
      menu.dataset.title = button.querySelector('.nav-name').textContent;
      menu.inert = menu.hidden = false;
      menu.classList.add('nav-flyout');
      button.setAttribute('aria-expanded','true');
      placePopup();
      position();
      if (!reduced.matches) menu.animate([{opacity:0,transform:'translateX(-8px)'},{opacity:1,transform:'none'}],{duration:175,easing});
      return;
    }
    const open = button.getAttribute('aria-expanded') !== 'true';
    if (!rail()) {
      select(button);
      menuHash = location.hash;
    }
    if (open) {
      for (const sibling of button.parentElement.parentElement.querySelectorAll(':scope > [data-nav-item] > .nav-toggle[aria-expanded=true]')) {
        if (sibling !== button) accordion(sibling,false);
      }
    }
    accordion(button,open);
    position();
  }
  function select(item) {
    browsing = item.dataset.kind ? '.nav-toggle[data-kind="'+CSS.escape(item.dataset.kind)+'"]' :
      'a.nav-link[href="'+CSS.escape(item.getAttribute('href'))+'"]';
    if (!indicator.hidden) origin = indicator.getBoundingClientRect();
    indicator.getAnimations().forEach(animation => animation.cancel());
  }
  document.addEventListener('keydown',e => {
    if (e.key !== 'Escape') return;
    if (!bar.querySelector('.sorting')) closePopup(true);
    hideLabel();
  },{signal});
  function dismiss(e) {
    if (popup && !popup.parentElement.contains(e.target)) closePopup();
  }
  document.addEventListener('pointerdown',dismiss,{signal});
  document.addEventListener('focusin',dismiss,{signal});
  bar.addEventListener('click',event => {
    const link = event.target.closest('a.nav-link');
    if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    // Keep the destination highlighted while the new page is loading.
    menuHash = undefined;
    select(popup?.previousElementSibling || link);
    if (!popup) return position();
    for (const sibling of popup.parentElement.parentElement.querySelectorAll(controls)) {
      const selected = sibling.nextElementSibling === popup;
      expanded.set(sibling.dataset.kind,selected);
      sibling.nextElementSibling.dataset.open = String(selected);
    }
    closePopup(true);
  });
  bar.addEventListener('scroll',placePopup);
  bar.addEventListener('nav-order',sync);
  window.addEventListener('resize',layout,{signal});
  const observer = new ResizeObserver(() => { position(); placePopup(); });
  observer.observe(bar);
  observer.observe(bar.querySelector('[data-nav-groups]'));
  layout();
  requestAnimationFrame(() => shell.classList.add('nav-ready'));
  origin = previous?.rect;
  return {sync,toggle,destroy() {
    events.abort();
    observer.disconnect();
    const rect = indicator.getClientRects().length ? indicator.getBoundingClientRect() : null;
    return {rect,hash:menuHash,browsing};
  }};
}
