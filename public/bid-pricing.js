import {api} from './client.js';
import {escape as esc,btn,linkBtn} from './ui.js';

export const delivery=['收货人','交货状态','交货条件','交货期'];
export const costs=['材料费','人工费','机械加工费','水电费','管理费','利税','运杂费'];
export const detailHeaders=[...delivery,...costs,'备注/来源'];
export const heading=s=>String(s).normalize('NFKC').replace(/人民币|[\s()元%]/g,'').replaceAll('增值税','税');
const maxRows=3000;

function check(ok,message){
  if(!ok)throw new Error(message);
}

// 页内核算、Excel 和最终保存使用相同的列映射与整数运算。
export function priceColumns(headers){
  check(Array.isArray(headers)&&headers.length>=3&&headers.length<=48&&headers.every(h=>typeof h==='string'&&h.trim()&&h.length<=100),'请确认报价表头（3 至 48 列）。');
  const keys=headers.map(heading);
  check(new Set(keys).size===keys.length,'报价表头重复，请区分含税与不含税列。');
  const find=re=>keys.findIndex(k=>re.test(k));
  const name=find(/^(?:物资|设备|货物|产品|材料|项目|品目|商品)?名称$|^品名$|^项目$/);
  const qty=find(/^(需求|采购|投标|供货|招标)?数量/);
  const factory=find(/出厂单价/), freight=find(/运杂费单价|运输单价|运费单价/);
  const rate=find(/税率/),proof=find(/抵扣凭证/);
  const isNet=k=>/不含税|未税|除税/.test(k);
  const isUnit=k=>/单价/.test(k)&&!/出厂|运费|运杂|运输|成本/.test(k);
  const isAmount=k=>/合价|总价|金额|合计/.test(k)&&!/税额|成本/.test(k);
  const unit=keys.findIndex(k=>isUnit(k)&&!isNet(k)), amount=keys.findIndex(k=>isAmount(k)&&!isNet(k));
  const net=keys.findIndex(k=>isUnit(k)&&isNet(k)), netAmount=keys.findIndex(k=>isAmount(k)&&isNet(k));
  check(name>=0&&qty>=0&&unit>=0&&amount>=0,'报价表须包含名称、数量、单价和总价或合价。');
  check((net>=0)===(netAmount>=0),'不含税单价、总价须成对出现。');
  const split=factory>=0&&freight>=0;
  const derived=[amount,...(net>=0?[netAmount]:[]),...(split?[unit]:[])];
  return {name,qty,unit,amount,factory,freight,rate,proof,net,netAmount,split,derived};
}

const money=cents=>cents/100n+'.'+String(cents%100n).padStart(2,'0');
function scaled(text,label){
  const v=text.replace(/^(\d{1,3}(,\d{3})+)(\.\d+)?$/,s=>s.replaceAll(',',''));
  check(/^\d{1,13}(\.\d{1,6})?$/.test(v),label+'请填非负数字，最多 6 位小数。');
  const [a,b='']=v.split('.');
  return BigInt(a+b.padEnd(6,'0'));
}
const cents=(v,label)=>(scaled(v,label)+5000n)/10000n;
export const asMoney=(text,label)=>money(cents(text,label));
function cells(input,headers,label){
  check(Array.isArray(input)&&input.length<=headers.length,label+'列数与表头不符。');
  return headers.map((h,j)=>{
    const v=input[j]??'';
    check(['string','number'].includes(typeof v)&&String(v).length<=1000&&!/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(v),label+h+'格式不符或超过 1000 字。');
    return String(v).trim();
  });
}
export function computeRows({headers,rows,details=[]}){
  const c=priceColumns(headers);
  check(Array.isArray(rows)&&rows.length&&rows.length<=maxRows,'请输入 1 至 3000 行报价。');
  check(Array.isArray(details)&&details.length<=rows.length,'附表与报价行数不符。');
  const missing=new Set(), items=[], extra=[];
  let sum=0n, netSum=0n;
  for(let i=0;i<rows.length;i++){
    const label='第 '+(i+1)+' 行',r=cells(rows[i],headers,label),d=cells(details[i]??[],detailHeaders,label);
    const at=j=>label+headers[j];
    check(r[c.name],label+'请填写物资名称。');
    const qty=scaled(r[c.qty],at(c.qty));
    check(qty>0n,label+'数量必须大于零。');
    r[c.qty]=r[c.qty].replaceAll(',','');
    function amount(j,expected){
      const x=r[j]===''&&expected!==undefined?expected:cents(r[j],at(j));
      if(expected!==undefined&&x!==expected)throw new Error(at(j)+'不符，应为 '+money(expected)+' 元。');
      r[j]=money(x);
      return x;
    }
    const unit=amount(c.unit,c.split?amount(c.factory)+amount(c.freight):undefined);
    const extend=x=>(qty*x+500000n)/1000000n;
    sum+=amount(c.amount,extend(unit));
    if(c.net>=0){
      const net=amount(c.net);
      check(net<=unit,label+'不含税单价不能超过含税单价。');
      netSum+=amount(c.netAmount,extend(net));
    }
    check(sum<10n**15n,'总价超出 Excel 可精确表达的范围。');
    if(c.rate>=0&&r[c.rate]){
      const rate=r[c.rate].replace(/[％%]$/,'').trim();
      check(scaled(rate,at(c.rate))<=100000000n,label+'税率不能超过 100%。');
      r[c.rate]=rate+'%';
    }
    for(const j of [c.rate,c.proof])if(j>=0&&!r[j])missing.add(headers[j]);
    delivery.forEach((h,j)=>{if(!d[j])missing.add(h);});
    let cost=0n,complete=true;
    for(let j=delivery.length;j<detailHeaders.length-1;j++){
      if(!d[j]){complete=false;continue;}
      const value=cents(d[j],label+detailHeaders[j]);
      cost+=value;
      d[j]=money(value);
    }
    if(c.split&&d.at(-2))check(d.at(-2)===r[c.freight],label+'运杂费与报价表不符。');
    if(!complete)missing.add('物资报价成本分析表');
    else{
      check(cost===unit,label+'各项成本及利税、运杂费合计与到站单价不符。');
    }
    items.push(r);
    extra.push(d);
  }
  return {headers,rows:items,details:extra,total:money(sum),...(c.net>=0?{net:money(netSum),tax:money(sum-netSum)}:{}),missing:[...missing]};
}

export function mountPricing(root,{price,headers,url,revision,beforeSave,onSaved,onError}){
  const h=price?.headers?.length?price.headers:headers;
  let c;
  try{c=priceColumns(h);}catch(e){root.textContent=e.message;return;}
  const path=url.replace(/^\/api(?=\/)/,'');
  const empty=cols=>cols.map(()=>'');
  let rows=price?.rows?.length?price.rows.map(r=>r.slice()):[empty(h)];
  let details=rows.map((_,i)=>price?.details?.[i]?.slice()??empty(detailHeaders));
  let extra=false,dirty=false,preview=null,page=0;
  const size=40;
  const action=(label,key,style='')=>btn(label,'data-quote="'+key+'"','small '+style);
  root.innerHTML='<div class="button-group">'+linkBtn('下载 Excel 模板',url+'?blank=1','small','out')+
    action('导入 Excel 预览','import')+'<input type="file" accept=".xlsx" hidden>'+
    (price?.rows?.length?linkBtn('下载已确认报价',url,'small','out'):'')+'</div>'+
    '<p class="secondary">可从 Excel 复制多行，选中起始格粘贴。单价和金额四舍五入到分。'+
    (c.split?'到站单价由出厂单价加运杂费单价计算。':'')+
    '总价可留空，已有金额将与核算结果比对。交货信息及成本在第二个工作表按相同行序填写。'+(c.rate>=0?'税率按百分数填写，如 13%。':'')+'</p>'+
    '<div class="button-group">'+action('投标物资报价表','main')+action('交货信息与成本','details')+'</div>'+
    '<p class="secondary" data-note></p><div class="table-wrap bid-scroll"><table><thead></thead><tbody></tbody></table></div>'+
    '<div class="button-group">'+action('增加一行','add')+action('上一页','prev')+'<span data-page></span>'+action('下一页','next')+'</div>'+
    '<p role="status" data-result></p><div class="button-group">'+action('核算预览','check')+action('确认并保存报价','save','primary')+'</div>';
  const find=s=>root.querySelector(s);
  const button=key=>find('[data-quote="'+key+'"]');
  const status=find('[data-result]'),file=find('input[type=file]');
  const show=(p,label)=>{
    status.textContent=label+' · '+p.rows.length+' 项 · 合计 '+p.total+' 元'+(p.capital?'（人民币'+p.capital+'）':'')+
      (p.net?' · 不含税 '+p.net+' 元 · 税额 '+p.tax+' 元':'')+
      (p.formulas?' · 检测到 '+p.formulas+' 个公式，使用缓存值或根据已填数据重算，请核对。':'')+
      (p.missing?.length?' · 待补充：'+p.missing.join('、'):'');
  };
  function changed(message='有未确认的更改，请先核算预览。'){
    dirty=true;preview=null;
    button('save').disabled=true;
    status.textContent=message;
  }
  function render(){
    const cols=extra?detailHeaders:h, start=page*size;
    button('main').setAttribute('aria-pressed',String(!extra));
    button('details').setAttribute('aria-pressed',String(extra));
    button('prev').disabled=!page;
    button('next').disabled=start+size>=rows.length;
    button('add').disabled=extra||rows.length>=maxRows;
    find('[data-page]').textContent=(page+1)+' / '+Math.ceil(rows.length/size)+' 页，共 '+rows.length+' 行';
    find('[data-note]').textContent=extra?'按报价行填写。材料费至运杂费均为每单位金额（元），合计应等于到站单价。没有该费用时填 0，未核实请留空。':'明细行按原顺序保留，同名物资可分开报价。';
    find('thead').innerHTML='<tr><th>行号</th>'+(extra?'<th>物资名称</th>':'')+cols.map(k=>'<th>'+esc(k)+'</th>').join('')+(extra?'':'<th>操作</th>')+'</tr>';
    find('tbody').innerHTML=rows.slice(start,start+size).map((r,n)=>{
      const i=start+n;
      return '<tr><th>'+(i+1)+'</th>'+(extra?'<td>'+esc(r[c.name])+'</td>':'')+
        cols.map((k,j)=>'<td><input data-row="'+i+'" data-col="'+j+'" aria-label="第 '+(i+1)+' 行'+esc(k)+'" value="'+esc((extra?details[i]:r)[j])+'" size="14" maxlength="1000"></td>').join('')+
        (extra?'':'<td>'+action('删除','del-'+i)+'</td>')+'</tr>';
    }).join('');
  }
  function update(i,j,v){
    if(extra){details[i][j]=v;return;}
    const row=rows[i];
    row[j]=v;
    if(c.split&&(j===c.factory||j===c.freight))row[c.unit]='';
    if(j===c.qty||j===c.unit||(c.split&&(j===c.factory||j===c.freight)))row[c.amount]='';
    if(c.net>=0&&(j===c.qty||j===c.net))row[c.netAmount]='';
  }
  function report(e){
    status.textContent=e.message;
    onError?.(e.message);
  }
  function accept(p,label){
    preview=p;
    rows=p.rows.map(r=>r.slice());
    details=p.details.map(d=>d.slice());
    button('save').disabled=false;
    show(p,label);
    render();
  }
  const table=find('table');
  table.oninput=({target:t})=>{
    const i=Number(t.dataset.row);
    update(i,Number(t.dataset.col),t.value);
    if(!extra)for(const j of c.derived)find('[data-row="'+i+'"][data-col="'+j+'"]').value=rows[i][j];
    changed();
  };
  table.onpaste=e=>{
    const text=e.clipboardData.getData('text/plain').replace(/\r\n?/g,'\n');
    if(!e.target.matches('input')||!text.match(/[\t\n]/))return;
    e.preventDefault();
    const i=Number(e.target.dataset.row),j=Number(e.target.dataset.col);
    const values=text.replace(/\n+$/,'').split('\n').map(s=>s.split('\t'));
    if(values.length+i>(extra?rows.length:maxRows)||values.some(r=>r.length+j>(extra?detailHeaders:h).length))
      return report(new Error('粘贴内容超出表格范围，请核对起始行列。'));
    if(/(^|[\t\n])"[^"]*\n/.test(text))return report(new Error('单元格中含换行，请改用 Excel 导入。'));
    values.forEach((r,n)=>{
      if(i+n===rows.length){rows.push(empty(h));details.push(empty(detailHeaders));}
      r.forEach((v,k)=>update(i+n,j+k,v));
      // 自定义列顺序可能将合价放到单价前，粘贴的金额仍须交由预览核对。
      if(!extra)for(const col of c.derived)if(col>=j&&col<j+r.length)rows[i+n][col]=r[col-j];
    });
    changed('已粘贴 '+values.length+' 行，请核算预览后确认。');
    render();
  };
  async function request(work){
    root.inert=true;
    try{await work();}catch(e){report(e);}finally{root.inert=false;}
  }
  file.onchange=()=>{
    const workbook=file.files[0];
    file.value='';
    if(!workbook||dirty&&!confirm('将用导入结果替换当前未确认的编辑，继续吗？'))return;
    const data=new FormData();
    data.set('file',workbook);
    request(async()=>{
      const p=await api(path+'/import',{method:'POST',data});
      dirty=true;extra=false;page=0;
      accept(p,'导入预览，尚未保存');
    });
  };
  root.onclick=e=>{
    const key=e.target.closest('[data-quote]')?.dataset.quote;
    if(!key)return;
    e.preventDefault();
    if(key==='import')return file.click();
    if(key==='save'&&preview)return request(async()=>{
      const result=await beforeSave?.();
      if(result===false)return;
      const current=typeof result==='number'?result:result?.revision;
      if(Number.isInteger(current))revision=current;
      await api(path,{method:'PUT',data:{revision,headers:h,rows:preview.rows,details:preview.details}});
      dirty=false;
      await onSaved();
    });
    if(key==='check'){
      try{accept(computeRows({headers:h,rows,details}),'核算预览，尚未保存');}
      catch(err){report(err);}
      return;
    }
    if(key==='main'||key==='details')extra=key==='details';
    if(key==='prev')page--;
    if(key==='next')page++;
    if(key==='add'){
      rows.push(empty(h));details.push(empty(detailHeaders));page=Math.floor((rows.length-1)/size);changed();
    }
    if(key.startsWith('del-')){
      const n=Number(key.slice(4));
      if((rows[n].some(Boolean)||details[n].some(Boolean))&&!confirm('删除第 '+(n+1)+' 行及关联的交货与成本信息？'))return;
      rows.splice(n,1);details.splice(n,1);
      if(!rows.length){rows.push(empty(h));details.push(empty(detailHeaders));}
      page=Math.min(page,Math.floor((rows.length-1)/size));
      changed();
    }
    render();
  };
  if(price?.rows?.length)show(price,'已确认');
  button('save').disabled=true;
  render();
  return {isDirty:()=>dirty};
}
