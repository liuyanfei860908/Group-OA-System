import {api,session} from './client.js';

let saving=false;

const sections=new Map([['工作台','workbench'],['业务台账','ledgers'],['系统管理','system']]);
const itemKey=node=>node.dataset.navItem;
function prepare(list,group,rows){
  list.dataset.sortGroup=group;
  const saved=session.options.sidebarOrder?.[group]||[];
  const byId=new Map();
  for(const [row,label,key] of rows){
    row.dataset.navItem=key;
    byId.set(key,row);
    if(rows.length>1){
      label.dataset.sortLabel='';
      label.draggable=false;
      label.title='左键长按拖动排序，或按 Alt + 上下方向键';
      if(label.tagName==='H2')label.tabIndex=0;
    }
  }
  // Never construct a link from preferences. Ignore unavailable siblings.
  let cursor=list.firstElementChild;
  for(const id of saved){
    const node=byId.get(id);
    if(!node)continue;
    if(cursor!==node)list.insertBefore(node,cursor);
    cursor=node.nextElementSibling;
  }
}

export function refreshSidebarOrder(sidebar){
  const groups=sidebar.querySelector('[data-nav-groups]');
  const rows=[];
  for(const wrapper of groups.children){
    const section=wrapper.matches('section')?wrapper:wrapper.querySelector('section');
    if(!section)continue;
    const heading=section.querySelector('h2');
    const key=sections.get(heading.textContent);
    rows.push([wrapper,heading,key]);
    const nav=section.querySelector('nav');
    prepare(nav,key,[...nav.children].map(row=>[row,row.firstElementChild,itemKey(row)]));
    for(const menu of nav.querySelectorAll('ul.nav-submenu')){
      prepare(menu,menu.id,[...menu.children].map(row=>{
        const label=row.firstElementChild;
        return [row,label,label.dataset.kind||label.getAttribute('href')];
      }));
    }
  }
  prepare(groups,'sections',rows);
  sidebar.dispatchEvent(new Event('nav-order'));
}

export function bindSidebarOrder(sidebar,flash){
  const user=session.user.id;
  refreshSidebarOrder(sidebar);
  let drag, suppressClick=false;
  const changed=()=>sidebar.dispatchEvent(new Event('nav-order'));
  function cancel(){
    if(!drag)return;
    clearTimeout(drag.timer);
    if(drag.items){
      for(const {node} of drag.items)node.style.removeProperty('translate');
      drag.row.style.removeProperty('translate');
    }
    drag.row.classList.remove('sorting');
    if(drag.label.hasPointerCapture(drag.id))drag.label.releasePointerCapture(drag.id);
    if(drag.items)changed();
    drag=null;
  }
  async function move(row,target,after,label){
    const list=row.parentElement;
    if(saving||!row.isConnected||!target||target.parentElement!==list||row===target)return;
    const old=[...list.children];
    if(after)target.after(row);else target.before(row);
    label.focus({preventScroll:true});
    changed();
    const ordered=[...list.children];
    if(ordered.every((n,i)=>n===old[i]))return;
    const group=list.dataset.sortGroup;
    const items=ordered.map(itemKey).filter(Boolean);
    const hidden=(session.options.sidebarOrder?.[group]||[]).filter(key=>!items.includes(key));
    saving=true;
    try{
      const saved=await api('/me/sidebar-order',{method:'PUT',data:{group,items:[...items,...hidden].slice(0,1000)}});
      if(session.user?.id===user){
        session.options.sidebarOrder=saved;
        const current=document.getElementById('sidebar');
        if(current&&(!row.isConnected||current!==sidebar))refreshSidebarOrder(current);
        flash('菜单顺序已保存');
      }
    }catch(error){
      if(row.isConnected){list.append(...old);changed();}
      flash(error.message);
    }finally{saving=false;}
  }
  sidebar.addEventListener('keydown',ev=>{
    if(ev.key==='Escape' && drag){ev.stopPropagation();cancel();}
    const label=ev.target.closest('[data-sort-label]');
    if(!label||!ev.altKey||drag||!['ArrowDown','ArrowUp'].includes(ev.key))return;
    ev.preventDefault();
    const row=label.closest('[data-nav-item]');
    const down=ev.key==='ArrowDown';
    const target=down?row.nextElementSibling:row.previousElementSibling;
    if(target?.dataset.navItem)void move(row,target,down,label);
  });
  function mark(x,y){
    const {row,items,scroller,startScroll,top,offset,height}=drag;
    const scroll=startScroll-scroller.scrollTop;
    const bounds=row.parentElement.getBoundingClientRect();
    const inside=x>=bounds.left-8 && x<=bounds.right+8 && y>=bounds.top-8 && y<=bounds.bottom+8;
    const delta=y-offset-top-scroll;
    drag.target=null;
    row.style.translate='0 '+(inside?delta:0)+'px';
    for(const item of items){
      const below=item.top>top;
      const crossed=inside && (below ? y>item.center+scroll : y<item.center+scroll);
      if(crossed && (below || !drag.target)){
        drag.target=item.node;
        drag.after=below;
      }
      const shift=crossed?(below?-height:height):0;
      if(item.shift===shift)continue;
      item.shift=shift;
      item.node.style.translate='0 '+shift+'px';
    }
  }
  sidebar.addEventListener('click',ev=>{
    if(!suppressClick||ev.detail===0)return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
  },true);
  sidebar.addEventListener('pointerdown',ev=>{
    suppressClick=false;
    const label=ev.target.closest('[data-sort-label]');
    if(!label||ev.pointerType!=='mouse'||ev.button!==0||saving||drag)return;
    const row=label.closest('[data-nav-item]');
    label.setPointerCapture(ev.pointerId);
    drag={row,label,id:ev.pointerId,x:ev.clientX,y:ev.clientY};
    drag.timer=setTimeout(()=>{
      if(!row.isConnected||!label.hasPointerCapture(ev.pointerId))return cancel();
      suppressClick=true;
      const scroller=row.closest('.nav-flyout')||sidebar;
      const {top,height}=row.getBoundingClientRect();
      const items=[...row.parentElement.children].filter(node=>node!==row).map(node=>{
        const rect=node.getBoundingClientRect();
        return {node,top:rect.top,center:rect.top+rect.height/2,shift:0};
      });
      Object.assign(drag,{top,height,offset:drag.y-top,scroller,startScroll:scroller.scrollTop,items});
      row.classList.add('sorting');
      requestAnimationFrame(scroll);
    },500);
    function scroll(){
      if(drag?.row!==row||!row.isConnected)return;
      const {top,bottom}=drag.scroller.getBoundingClientRect();
      const dy=drag.y<top+24?-8:drag.y>bottom-24?8:0;
      if(dy){drag.scroller.scrollTop+=dy;mark(drag.x,drag.y);}
      requestAnimationFrame(scroll);
    }
  });
  sidebar.addEventListener('pointermove',ev=>{
    if(drag?.id!==ev.pointerId)return;
    if(!suppressClick){
      if(Math.hypot(ev.clientX-drag.x,ev.clientY-drag.y)>6){cancel();suppressClick=true;}
      return;
    }
    drag.x=ev.clientX;drag.y=ev.clientY;
    mark(drag.x,drag.y);
  });
  sidebar.addEventListener('pointerup',ev=>{
    if(drag?.id!==ev.pointerId)return;
    if(!suppressClick)return cancel();
    mark(ev.clientX,ev.clientY);
    const {row,target,after,label}=drag;
    const from=row.getBoundingClientRect().top;
    cancel();
    void move(row,target,after,label);
    const dy=from-row.getBoundingClientRect().top;
    if(dy && !matchMedia('(prefers-reduced-motion: reduce)').matches){
      row.animate([{translate:'0 '+dy+'px'},{translate:'none'}],{duration:175,easing:'ease-out'});
    }
  });
  for(const type of ['pointercancel','lostpointercapture'])sidebar.addEventListener(type,ev=>{
    if(drag?.id===ev.pointerId)cancel();
  });
}
