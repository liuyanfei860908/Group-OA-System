import {api} from './client.js';
import {btn,escape,field,input,time} from './ui.js';

const dateLabel = () => new Date().toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'long'});
const stamp = item => escape(item.author) + '　·　' + escape(time(item.publishedAt));
const megaphone = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9h5l12-5v16L8 15H3zM8 9v6m-3 0 2 6h3l-2-6"/></svg>';

// 城市边界来自 https://geo.datav.aliyun.com/areas_v3/bound/100000_full_city.json，精确坐标仅在浏览器内匹配。
async function weatherPlace({longitude:x,latitude:y}) {
  const response = await fetch('/weather-cities.json?v=1',{cache:'force-cache'});
  const cities = await response.json();
  for (const [name,west,south,east,north,rings] of cities) {
    if (x<west || x>east || y<south || y>north) continue;
    let inside = false;
    for (const ring of rings) {
      for (let i=0,j=ring.length-1;i<ring.length;j=i++) {
        const [ax,ay]=ring[i], [bx,by]=ring[j];
        if ((ay>y)!==(by>y) && x<ax+(bx-ax)*(y-ay)/(by-ay)) inside=!inside;
      }
    }
    if (inside) return name;
  }
  return '';
}

function weatherSymbol(code) {
  return /thunder/.test(code) ? ['⛈','雷雨'] : /snow/.test(code) ? ['❄','雪'] :
    /sleet/.test(code) ? ['🌨','雨夹雪'] : /rain/.test(code) ? ['🌧','雨'] : /fog/.test(code) ? ['🌫','雾'] :
    /clearsky/.test(code) ? [code.endsWith('night')?'🌙':'☀️','晴'] :
    /partlycloudy|fair/.test(code) ? ['⛅','多云'] : ['☁️','阴'];
}

function weatherDays(hours) {
  const now = new Date();
  return ['今天','明天','后天'].map((label,offset)=>{
    const date = new Date(now);
    date.setDate(now.getDate()+offset);
    const samples = hours.filter(h=>Number.isFinite(h.temperature) && new Date(h.time).toDateString()===date.toDateString());
    if (!samples.length) return {label,range:'暂无预报',symbol:'—',description:''};
    const noonDistance = h=>Math.abs(new Date(h.time).getHours()-12);
    const current = offset ? samples.reduce((a,b)=>noonDistance(a)<=noonDistance(b)?a:b) :
      samples.findLast(h=>Date.parse(h.time)<=now.getTime()) || samples[0];
    const temps = samples.map(h=>h.temperature);
    const low=Math.round(Math.min(...temps)), high=Math.round(Math.max(...temps));
    const range = low===high ? low+'°' : low+'° ～ '+high+'°';
    const [symbol,description] = weatherSymbol(current.symbol || '');
    const wind = ['北','东北','东','东南','南','西南','西','西北'][Math.round(current.direction/45)%8];
    const details = [];
    if (Number.isFinite(current.wind)) details.push((wind || '')+'风 '+current.wind+' m/s');
    if (Number.isFinite(current.humidity)) details.push('湿度 '+Math.round(current.humidity)+'%');
    return {label,range,symbol,description,details:details.join('　'),temperature:Math.round(current.temperature)+'°C'};
  });
}

function weatherCard() {
  return '<div class="local-weather"><div class="weather-tools">'+dateLabel()+
    '　<a href="https://api.met.no/" target="_blank" rel="noopener noreferrer">MET Norway</a> · '+
    '<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>'+
    '<button type="button" data-locate title="刷新天气" aria-label="刷新天气"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 10a9 9 0 1 0-2 8M21 4v6h-6"/></svg></button>'+
    '<button type="button" data-weather-mode><svg viewBox="0 0 24 24" aria-hidden="true"><path/></svg></button></div>'+
    '<div data-forecast></div></div>';
}

export function bindGroupNews(root,{showModal,submitForm,closeDialog,flash}) {
  const androidBuild = Number(navigator.userAgent.match(/MoumouAndroid(?:\/(\d+))?/)?.[1] || (navigator.userAgent.includes('MoumouAndroid') ? 1 : 0));
  let items=[], index=0, paused=false, rotation, request=0, weatherRequest=0, weatherDue=0;
  const live = () => root.isConnected;
  let days, placeName='', dayIndex=0, together=false;
  try {together=localStorage.getItem('oa-weather-mode')==='all';} catch {}
  function paintWeather() {
    const mode=root.querySelector('[data-weather-mode]');
    mode.title=together?'切换为三天轮播':'并排显示三天天气';
    mode.setAttribute('aria-label',mode.title);
    mode.querySelector('path').setAttribute('d',together?'M6 4l13 8-13 8Z':'M3 7h17l-4-4M21 17H4l4 4');
    const body=root.querySelector('[data-forecast]');
    const day=days[dayIndex];
    const place='<span data-weather-place>'+escape(placeName)+'</span>';
    body.innerHTML=together ? '<div class="weather-summary">'+place+'　'+(days[0].temperature?'当前 '+days[0].temperature:'')+'</div>'+
      '<div class="weather-days" title="今天显示剩余时段预报，明后天天气图标取午间预报">'+days.map(d=>'<div><b>'+d.label+' '+d.symbol+' '+d.description+'</b><div>'+d.range+'</div></div>').join('')+'</div>' :
      '<div class="weather-slide"><span aria-hidden="true">'+day.symbol+'</span><div><strong>'+place+' '+(day.temperature||'')+'</strong> '+(dayIndex && day.temperature?'午间 ':'')+day.description+
      '<div>'+day.label+' '+day.range+'　'+(day.details||'')+'</div></div></div>';
  }
  function startWeather() {
    clearInterval(rotation);
    dayIndex=0;
    paintWeather();
    if (!together) rotation=setInterval(()=>{
      if (!live() || items.length || document.hidden || root.querySelector('.weather-slide:hover')) return;
      dayIndex=(dayIndex+1)%days.length;
      paintWeather();
    },5000);
  }
  function locate(manual=false) {
    const refreshButton=root.querySelector('.local-weather [data-locate]');
    if (refreshButton) refreshButton.disabled=true;
    const id=++weatherRequest;
    weatherDue=Date.now()+900000;
    function status(message,retry=true,settings=false) {
      if (!live() || items.length || id!==weatherRequest) return;
      if (refreshButton) {
        refreshButton.disabled=false;
        if (manual) flash(message+'，仍显示上次天气');
        return;
      }
      root.innerHTML='<div class="news-location">'+dateLabel()+'　'+message+
        (settings?'　<a href="/android/location-settings">应用设置</a>':'')+
        (retry?'　<button type="button" data-locate>重新定位</button>':'')+'</div>';
    }
    if (androidBuild && androidBuild < 9) return status('请升级某某OA 至 1.0.8 或以上版本以使用定位天气',false);
    if (androidBuild && !manual && !refreshButton) {
      let enabled = false;
      try { enabled = localStorage.getItem('oa-weather-location') === 'yes'; } catch {}
      if (!enabled) {
        root.innerHTML='<div class="news-location">'+dateLabel()+
          '　<button type="button" data-locate>使用大致位置查看天气</button></div>';
        return;
      }
    }
    if (!refreshButton) status('正在获取本地天气…',false);
    if (!navigator.geolocation) return status(androidBuild?'当前应用环境不支持定位':'浏览器不支持定位',false);
    navigator.geolocation.getCurrentPosition(async ({coords})=>{
      if (!live() || items.length || id!==weatherRequest) return;
      try {
        if (androidBuild) try { localStorage.setItem('oa-weather-location','yes'); } catch {}
        const place=weatherPlace(coords).catch(()=>'');
        const {hours}=await api('/local-weather',{method:'POST',data:{
          refresh:manual,lat:Number(coords.latitude.toFixed(1)),lon:Number(coords.longitude.toFixed(1))
        }});
        if (!live() || items.length || id!==weatherRequest) return;
        days=weatherDays(hours);
        placeName='';
        root.innerHTML=weatherCard();
        startWeather();
        const name=await place;
        if (live() && !items.length && id===weatherRequest) {
          placeName=name;
          root.querySelector('[data-weather-place]').textContent=name;
        }
      } catch {status('天气暂不可用');}
    },error=>{
      if (androidBuild && error.code===1) {
        try { localStorage.removeItem('oa-weather-location'); } catch {}
        return status('请在某某OA 的应用权限中允许使用位置',true,true);
      }
      status(error.code===1?'请在浏览器中允许位置访问':androidBuild?'请检查手机定位服务后重试':'暂时无法定位');
    },{timeout:androidBuild?20000:10000,maximumAge:manual?0:300000});
  }

  function draw() {
    clearInterval(rotation);
    if (!items.length) return locate();
    ++weatherRequest;
    const many=items.length>1;
    root.innerHTML='<div class="news-line"><span>'+megaphone+'集团动态　·　<b></b></span>'+
      (many?'<div class="news-controls"><button type="button" data-step="-1" aria-label="上一条">‹</button><span></span>'+
      '<button type="button" data-step="1" aria-label="下一条">›</button><button type="button" data-pause></button></div>':'')+
      '</div><div class="news-slide"><button type="button" data-story></button><div class="news-line"><small></small><div class="news-dots"></div></div></div>';
    paint();
    if (many) rotation=setInterval(()=>{
      if (!paused && !document.hidden && !root.matches(':hover') && !root.querySelector('[data-story]:focus-visible') && !document.querySelector('dialog[open]')) advance(1);
    },5000);
  }
  function paint() {
    const item=items[index];
    root.querySelector('b').textContent=item.category;
    const title=root.querySelector('[data-story]');
    title.textContent=title.title=item.title;
    root.querySelector('small').innerHTML=stamp(item);
    if (items.length<2) return;
    root.querySelector('.news-controls span').textContent=(index+1)+' / '+items.length;
    const pause=root.querySelector('[data-pause]');
    pause.textContent=paused?'▶':'Ⅱ';
    pause.setAttribute('aria-label',paused?'继续轮播':'暂停轮播');
    if (items.length<=8) root.querySelector('.news-dots').innerHTML=items.map((_,i)=>i===index?'<i class="on"></i>':'<i></i>').join('');
  }
  function advance(step) {
    index=(index+step+items.length)%items.length;
    paint();
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
      root.querySelector('.news-slide').animate([{transform:'translateY(14px)',opacity:0},{transform:'translateY(0)',opacity:1}],{duration:420,easing:'ease-out'});
  }
  async function refresh() {
    const id=++request;
    try {
      const data=await api('/group-news');
      if (!live() || id!==request) return;
      if (root.childElementCount && items.length===data.items.length && items.every((item,i)=>data.items[i].id===item.id)) {
        if (!items.length && Date.now()>=weatherDue) locate();
        return;
      }
      items=data.items;
      index=0;
      draw();
    } catch {
      if (live() && !items.length && !root.querySelector('.local-weather')) {root.textContent='集团动态暂不可用';++weatherRequest;}
    }
  }
  root.onclick=event=>{
    const button=event.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-locate')) return locate(true);
    if (button.hasAttribute('data-weather-mode')) {
      together=!together;
      try {localStorage.setItem('oa-weather-mode',together?'all':'rotate');} catch {}
      return startWeather();
    }
    if (button.dataset.step) return advance(Number(button.dataset.step));
    if (button.hasAttribute('data-pause')) {paused=!paused;paint();return;}
    const item=items[index];
    showModal(item.title,'<p class="secondary">'+escape(item.category)+'　'+stamp(item)+'</p><p class="prewrap news-body">'+escape(item.body)+'</p>',btn('关闭','data-action="close"'));
  };
  const publish=document.querySelector('[data-news-publish]');
  if (publish) publish.onclick=()=>{
    const form=showModal('发布集团动态', '<div class="stack">'+field('分类',input('category','集团通知','required maxlength="8"'))+
      field('动态标题',input('title','','required maxlength="60"'))+field('正文','<textarea name="body" rows="5" required maxlength="2000"></textarea>')+
      '<h3>正在播出</h3><div data-active-news></div></div>',btn('取消','data-action="close"')+'<button class="btn primary" type="submit">发布动态</button>');
    const list=form.querySelector('[data-active-news]');
    function renderList() {
      list.innerHTML=items.map(item=>'<div class="row-item"><span>'+escape(item.title)+'</span>'+
        btn('撤下','data-withdraw="'+item.id+'"','danger small')+'</div>').join('') || '暂无动态';
    }
    renderList();
    list.onclick=async event=>{
      const button=event.target.closest('[data-withdraw]');
      if (!button || !confirm('确认从集团经营视图撤下这条动态？')) return;
      button.disabled=true;
      try {
        await api('/group-news/'+button.dataset.withdraw,{method:'DELETE'});
        await refresh();
        renderList();
        flash('动态已撤下');
      } catch (error) {button.disabled=false;flash(error.message);}
    };
    form.onsubmit=event=>submitForm(form,event,async values=>{
      await api('/group-news',{method:'POST',data:Object.fromEntries(values)});
      closeDialog();
      await refresh();
      flash('集团动态已发布');
    });
  };
  void refresh();
  const activeRefresh=()=>{if (!document.hidden) void refresh();};
  document.addEventListener('visibilitychange',activeRefresh);
  const poll=setInterval(activeRefresh,30000);
  return ()=>{document.removeEventListener('visibilitychange',activeRefresh);clearInterval(poll);clearInterval(rotation);++request;++weatherRequest;};
}
