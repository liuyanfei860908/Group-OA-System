import { btn, escape } from './ui.js';

let activeClose;

export function closeConfirmPopover() {
  activeClose?.();
}

export function openConfirmPopover(target, { title, description, label, pending = false }) {
  const pop = document.createElement('div');
  pop.className = 'ledger-confirm';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-labelledby', 'ledger-confirm-title');
  pop.innerHTML = '<strong id="ledger-confirm-title">' + escape(title) + '</strong>' +
    '<div role="status">' + escape(description) + '</div><footer>' +
    btn('取消', '', 'small') + btn(label, pending ? 'disabled' : '', 'small danger') + '</footer>';
  const preview = pop.querySelector('[role="status"]');
  const [cancelButton, confirm] = pop.querySelectorAll('button');
  const events = new AbortController();
  const { signal } = events;
  function close() {
    events.abort();
    pop.remove();
    if (activeClose === close) activeClose = undefined;
  }
  function cancelPrompt() {
    close();
    target.focus({preventScroll:true});
  }
  closeConfirmPopover();
  activeClose = close;
  document.body.append(pop);
  cancelButton.onclick = cancelPrompt;
  document.addEventListener('click', event => {
    if (!pop.contains(event.target)) close();
  }, {capture:true, signal});
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      cancelPrompt();
    }
  }, {signal});
  window.addEventListener('resize', close, {signal});
  document.addEventListener('scroll', event => {
    if (!pop.contains(event.target)) close();
  }, {capture:true, signal});
  function position() {
    const rect = target.getBoundingClientRect();
    const center = rect.left + rect.width / 2;
    const left = Math.max(10, Math.min(center - pop.offsetWidth / 2, innerWidth - pop.offsetWidth - 10));
    const above = rect.top > innerHeight - rect.bottom;
    pop.classList.toggle('above', above);
    pop.style.left = left + 'px';
    pop.style.setProperty('--tip', Math.max(14, Math.min(center - left, pop.offsetWidth - 14)) + 'px');
    pop.style.maxHeight = Math.max(0, (above ? rect.top : innerHeight - rect.bottom) - 20) + 'px';
    pop.style.top = (above ? rect.top - pop.offsetHeight - 10 : rect.bottom + 10) + 'px';
  }
  position();
  cancelButton.focus({preventScroll:true});
  return { preview, cancelButton, confirm, signal, close, position };
}
