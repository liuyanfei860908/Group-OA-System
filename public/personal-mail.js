import { api } from './client.js';
import { btn, empty, escape, field, icon, input, linkBtn, routeUrl, select, time } from './ui.js?v=mail';

const root='/personal-mail';
const folders={inbox:'收件箱',unread:'未读邮件',starred:'星标邮件',sent:'已发送',drafts:'草稿箱',trash:'已删除',junk:'垃圾箱'};
const paths={
  inbox:'M3 13l3-9h12l3 9v7H3z M3 13h5l2 3h4l2-3h5',
  unread:'M3 6h11M21 11v8H3V6l9 7 5-4 M22 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  starred:'M12 2l3 6.5 7 1-5 5 1.2 7-6.2-3.4-6.2 3.4 1.2-7-5-5 7-1Z',
  sent:'M3 20 12 3l9 17-9-4z M12 16v-5',
  drafts:'M4 3h16v18H4z M8 8h8M8 13h4',
  trash:'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7',
  junk:'M12 2l9 4v6q0 6-9 10-9-4-9-10V6zM12 7v5m0 4v.1',
  forward:'M3 19q1-12 11-11V3l8 8-8 8v-5q-6-1-11 5Z',
  refresh:'M21 10a9 9 0 1 0-2 8M21 4v6h-6',
  write:'M20 13v7H4V4h8M10 14l1-4 8-8 3 3-8 8z'
};
const glyph=key=>'<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+paths[key]+'"/></svg>';
const mailTab=(folder,page=1,q='')=>routeUrl('personal-space',{kind:'mail',folder,page,q});
const button=(name,title,style='small')=>btn(title,'data-action="mail-'+name+'"',style);

export async function mailboxPage(params) {
  const {account}=await api(root);
  const folder=Object.hasOwn(folders,params.folder)?params.folder:'inbox';
  const q=params.q || '';
  const nav=Object.entries(folders).map(([key,label])=>'<a href="'+escape(mailTab(key))+'"'+
    (key===folder?' aria-current="page"':'')+'>'+glyph(key)+label+'</a>').join('');
  const tools=account?'<form class="mail-search" role="search">'+icon('search')+input('q',q,'type="search" maxlength="100" aria-label="搜索邮件" placeholder="搜索当前文件夹的主题或联系人"')+
    '<button type="submit">搜索</button></form><div class="mail-account"><span title="'+escape(account.address)+'">'+escape(account.address)+'</span>'+
    button('bind','重新绑定','plain small')+button('unbind','解绑','plain small danger')+'</div>':'';
  const content=account?'<div data-inbox data-binding="'+escape(account.binding)+'" data-folder="'+folder+'" data-page="'+(Number(params.page)||1)+'">'+empty('正在收取邮件…')+'</div>':
    '<div class="mail-welcome">'+icon('mail')+'<h2>接入你的日常邮箱</h2><p>支持 QQ、163、126、腾讯企业邮箱和阿里企业邮箱</p>'+
    button('bind','绑定邮箱','primary')+'<small>仅本人可见，绑定不会更改人员档案中的联系邮箱。</small></div>';
  return '<section class="mail-desk"><div class="mail-brand">'+icon('mail')+'个人邮箱</div><div class="mail-tools">'+tools+'</div>'+
    '<div class="mail-side"><button type="button" class="btn primary" data-action="mail-'+(account?'write':'bind')+'">'+glyph('write')+'写信</button>'+
    '<nav aria-label="邮件文件夹">'+nav+'</nav></div><div class="panel mail-main">'+content+'</div></section>';
}

function toolbar(folder,total) {
  const tool=(key,label)=>'<button type="button" class="btn small" data-action="mail-'+key+'" disabled>'+glyph(key)+label+'</button>';
  return '<div class="mail-bar"><input type="checkbox" aria-label="全选本页" data-all><h2>'+folders[folder]+' <small>'+total+'</small></h2>'+
    '<button class="mail-icon" type="button" data-action="mail-refresh" aria-label="刷新" title="刷新">'+glyph('refresh')+'</button>'+
    '<div class="button-group">'+(folder==='trash'?'':tool('trash','删除'))+tool('forward','转发')+
    (folder==='junk'||folder==='trash'?tool('inbox','移回收件箱'):tool('junk','移至垃圾箱'))+
    '<select data-mark aria-label="标记为" disabled><option value="">标记为</option><option value="read">已读</option><option value="unread">未读</option><option value="star">星标</option><option value="unstar">取消星标</option></select></div></div>';
}

export async function loadInbox(list,flash) {
  const {binding,page,folder}=list.dataset;
  const search=list.closest('.mail-desk').querySelector('form');
  const q=new URLSearchParams(location.hash.split('?')[1]).get('q') || '';
  search.onsubmit=e=>{e.preventDefault();location.hash=mailTab(folder,1,search.elements.q.value.trim());};
  try {
    const data=await api(root+'/inbox?'+new URLSearchParams({binding,page,folder,q}));
    if (!list.isConnected) return;
    const groups=new Map();
    const today=new Date(), yesterday=new Date();
    yesterday.setDate(today.getDate()-1);
    for (const m of data.items) {
      const date=new Date(m.date).toDateString();
      const day=date===today.toDateString()?'今天':date===yesterday.toDateString()?'昨天':'更早';
      if (!groups.has(day)) groups.set(day,[]);
      groups.get(day).push(m);
    }
    const row=m=>'<li class="mail-item"><input type="checkbox" data-pick value="'+escape(m.id)+'" aria-label="选择 '+escape(m.subject)+'">'+
      '<button type="button" class="mail-icon" data-action="mail-'+(m.starred?'unstar':'star')+'" data-id="'+escape(m.id)+'" aria-pressed="'+!!m.starred+'" aria-label="'+(m.starred?'取消星标':'添加星标')+'">'+glyph('starred')+'</button>'+
      '<button type="button" class="mail-row'+(m.unread?' is-unread':'')+'" data-action="mail-read" data-id="'+escape(m.id)+'">'+
      '<span>'+escape(m.from || '未知联系人')+'</span><span>'+escape(m.subject || '无主题')+'</span><small>'+escape(time(m.date))+'</small></button></li>';
    const rows=Array.from(groups,([day,items])=>'<h3>'+day+'（'+items.length+' 封）</h3><ul>'+items.map(row).join('')+'</ul>').join('');
    list.innerHTML=toolbar(folder,data.total)+(rows || empty(q?'没有匹配的邮件':'暂无邮件'))+
      (data.page>1 || data.hasMore?'<div class="pagination">第 '+data.page+' 页<div class="button-group">'+
        (data.page>1?linkBtn('上一页',mailTab(folder,data.page-1,q),'small'):'')+
        (data.hasMore?linkBtn('下一页',mailTab(folder,data.page+1,q),'small'):'')+'</div></div>':'');
    const all=list.querySelector('[data-all]'), picks=[...list.querySelectorAll('[data-pick]')];
    all.disabled=!picks.length;
    list.onchange=e=>{
      if (e.target===all) for (const pick of picks) pick.checked=all.checked;
      const count=picks.filter(p=>p.checked).length;
      all.checked=count===picks.length;
      all.indeterminate=count>0 && !all.checked;
      for (const el of list.querySelectorAll('.mail-bar .button-group > *')) el.disabled=!count || (el.dataset.action==='mail-forward' && count!==1);
      if (e.target.matches('[data-mark]')) {
        const value=e.target.value;
        e.target.value='';
        if (value) updateMail(list,value,flash).catch(err=>flash(err.message));
      }
    };
  } catch (err) {list.onchange=null;list.innerHTML=toolbar(folder,'')+empty(err.message);list.querySelector('[data-all]').disabled=true;}
}

async function updateMail(list,action,flash,id) {
  const {folder,binding}=list.dataset;
  const ids=id?[id]:[...list.querySelectorAll('[data-pick]:checked')].map(p=>p.value);
  if (!ids.length || list.inert) return;
  if (['trash','junk','inbox'].includes(action) &&
      !confirm('将选中的 '+ids.length+' 封邮件移至「'+folders[action]+'」？此操作将同步至原邮箱。')) return;
  list.inert=true;
  try {
    await api(root+'/actions?'+new URLSearchParams({binding,folder}),{method:'POST',data:{ids,action}});
    await loadInbox(list,flash);
  } finally {list.inert=false;}
}

export async function mailAction(target,{showModal,closeDialog,submitForm,flash,navigate}) {
  const {action,id}=target.dataset;
  const list=document.querySelector('[data-inbox]');
  const query='?binding='+list?.dataset.binding+'&folder='+list?.dataset.folder;
  const submit=title=>btn('取消','data-action="close"')+'<button class="btn primary" type="submit">'+title+'</button>';
  if (action==='mail-refresh') return loadInbox(list,flash);
  if (['mail-star','mail-unstar','mail-junk','mail-inbox','mail-trash'].includes(action))
    return updateMail(list,action.slice(5),flash,id);
  if (action==='mail-bind') {
    const {providers,account}=await api(root);
    if (!target.isConnected) return;
    const form=showModal(account?'重新绑定邮箱':'绑定邮箱',
      field('邮箱服务商',select('provider',providers,account?.provider,'请选择邮箱服务商','required'))+
      field('邮箱地址',input('address',account?.address,'type="email" required maxlength="254" autocomplete="off"'))+
      field('客户端授权码',input('pass','','type="password" required maxlength="256" autocomplete="new-password"'))+
      '<p class="secondary">请在邮箱网页版设置中开启 IMAP 和 SMTP，生成客户端授权码。请勿输入 OA 登录密码。</p>'+
      '<small>授权码将加密保存。验证收发连接时不会发送邮件。'+(account?'验证通过后替换当前绑定。':'')+'</small>',submit('验证并绑定'));
    form.onsubmit=e=>submitForm(form,e,async data=>{
      await api(root,{method:'PUT',data:Object.fromEntries(data)});
      form.reset();closeDialog();flash('邮箱已绑定');navigate('personal-space?kind=mail');
    });
    return;
  }
  if (action==='mail-unbind') {
    if (!confirm('确认解除绑定并删除保存的授权码？原邮箱里的邮件将保留。')) return;
    await api(root,{method:'DELETE',data:{binding:list.dataset.binding}});
    flash('邮箱已解绑');return navigate('personal-space?kind=mail');
  }
  function compose(mail,forward=false) {
    const subject=forward?'转发：'+(mail.subject || '无主题'):mail?( /^re:/i.test(mail.subject)?mail.subject:'Re: '+(mail.subject || '无主题')):'';
    const form=showModal(forward?'转发邮件':mail?'回复邮件':'写信',
      field('收件人',input('to',forward?'':mail?.replyTo,'type="email" required maxlength="254" placeholder="收件人邮箱"'))+
      field('主题',input('subject',subject.slice(0,200),'required maxlength="200"'))+
      field('正文','<textarea name="text" rows="9" maxlength="30000" required></textarea>')+
      (forward?'<small>仅转发正文，如需附件请下载后重新添加。</small>':'')+
      field('附件（最多 5 个，合计 10 MB）','<input type="file" name="files" multiple>'),submit('发送'));
    if (forward) form.elements.text.value='\n\n---------- 转发邮件 ----------\n发件人：'+mail.from+'\n主题：'+(mail.subject||'')+'\n\n'+mail.text;
    form.onsubmit=e=>submitForm(form,e,async data=>{
      const files=[...form.elements.files.files];
      if (files.length>5 || files.reduce((n,f)=>n+f.size,0)>10485760) throw new Error('最多 5 个附件，合计不超过 10 MB。');
      if (!files.length) data.delete('files');
      if (!forward && mail?.messageId) data.set('reply',mail.messageId);
      await api(root+'/send'+query,{method:'POST',data});
      closeDialog();flash('邮件已提交至发信服务器');
    });
  }
  if (action==='mail-write') return compose();
  if (action==='mail-read' || action==='mail-forward') {
    const messageId=id || list.querySelector('[data-pick]:checked').value;
    const path=root+'/messages/'+messageId;
    const mail=await api(path+query);
    if (!target.isConnected) return;
    list.querySelector('.mail-row[data-id="'+messageId+'"]')?.classList.remove('is-unread');
    if (action==='mail-forward') return compose(mail,true);
    const form=showModal(mail.subject || '无主题','<div class="mail-content"><strong>'+escape(mail.from)+'</strong>'+
      '<div class="secondary">'+escape(time(mail.date))+'</div><p class="prewrap">'+escape(mail.text || '（无文字正文）')+'</p>'+
      mail.attachments.map((f,i)=>'<div class="mail-attachment"><span>'+escape(f.name)+' · '+Math.ceil(f.size/1024)+' KB</span>'+
        '<div class="button-group">'+linkBtn('仅下载','/api'+path+'/files/'+i+query,'small')+
        btn('下载并转存到个人文件','data-save-file="'+i+'"','small primary')+'</div></div>').join('')+'</div>',btn('回复','data-mail-reply','primary'));
    for (const save of form.querySelectorAll('[data-save-file]')) {
      save.onclick=async()=>{
        save.disabled=true;
        save.textContent='正在转存…';
        try {
          const saved=await api(path+'/files/'+save.dataset.saveFile+'/save'+query,{method:'POST',data:{}});
          const download=save.previousElementSibling;
          download.href='/api/personal-space/files/'+saved.id+'/download';
          download.textContent='再次下载';
          save.textContent='已转存到个人文件';
          flash('附件已保存到个人空间的个人文件');
          if (save.isConnected) download.click();
        } catch (error) {
          save.disabled=false;
          save.textContent='下载并转存到个人文件';
          flash('转存未完成，仍可选择仅下载。'+error.message);
        }
      };
    }
    form.querySelector('[data-mail-reply]').onclick=()=>compose(mail);
  }
}
