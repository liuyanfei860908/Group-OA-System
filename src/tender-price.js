import ExcelJS from 'exceljs';
import {HttpError} from './errors.js';

function decimal(x, digits, label) {
  const v=String(x??'').trim();
  if (!/^\d{1,12}(\.\d+)?$/.test(v) || (v.split('.')[1]?.length||0)>digits)
    throw new HttpError(400,label+'请填非负数字，最多 '+digits+' 位小数。');
  const [n,d='']=v.split('.');
  return BigInt(n+d.padEnd(digits,'0'));
}
const round=(x,y)=>(x+y/2n)/y;
const money=x=>x/100n+'.'+String(x%100n).padStart(2,'0');
export function capital(cents) {
  const digits='零壹贰叁肆伍陆柒捌玖';
  let n=cents/100n, result='', gap=false;
  if (!n) result='零';
  const s=String(n);
  for(let i=0;i<s.length;i++){
    const p=s.length-i-1;
    if(s[i]!=='0'){
      if(gap) result+='零';
      result+=digits[s[i]]+['','拾','佰','仟'][p%4];
      gap=false;
    }else gap=!!result;
    if(p%4===0 && Number(s.slice(Math.max(0,i-3),i+1))) result+=['','万','亿','兆'][p/4];
  }
  const j=Number(cents/10n%10n), f=Number(cents%10n);
  return result+'元'+(j?digits[j]+'角':f&&n?'零':'')+(f?digits[f]+'分':j?'':'整');
}
export function calculate(input) {
  if(!Array.isArray(input?.rows)||!input.rows.length||input.rows.length>3000) throw new HttpError(400,'请输入 1 至 3000 行报价。');
  const seen=new Set(), inclusive=input.inclusive!==false;
  let total=0n, net=0n;
  const rows=input.rows.map((r,i)=>{
    const label='第 '+(i+1)+' 行', [name,model,unit]=['name','model','unit'].map(k=>String(r[k]??'').trim());
    const key=JSON.stringify([name,model,unit]);
    if(!name||seen.has(key)||[name,model,unit].some(x=>x.length>200||/[|\r\n]/.test(x))) throw new HttpError(400,label+'名称缺失、格式错误或重复报价。');
    seen.add(key);
    const qty=decimal(r.qty,4,label+'数量'),price=decimal(r.price,6,label+'单价'),rate=decimal(r.rate,2,label+'税率');
    if(!qty||rate>10000n) throw new HttpError(400,label+'数量须大于零，税率须在 0 至 100 之间。');
    const base=round(qty*price,100000000n);
    const gross=inclusive?base:round(base*(10000n+rate),10000n);
    net+=inclusive?round(base*10000n,10000n+rate):base;
    total+=gross;
    if(total>=10n**18n) throw new HttpError(400,'总价超出范围。');
    if(r.expected && decimal(r.expected,2,label+'含税合计')!==gross) throw new HttpError(400,label+'含税合计不符，应为 '+money(gross));
    return {name,model,unit,qty:String(r.qty),price:String(r.price),rate:String(r.rate),amount:money(gross)};
  });
  const limit=String(input.limit??'').trim();
  if(limit&&total>decimal(limit,2,'最高限价')) throw new HttpError(400,'报价超过最高限价。');
  return {rows,inclusive,limit,total:money(total),net:money(net),tax:money(total-net),capital:capital(total)};
}
export async function importPrice(bytes){
  const book=new ExcelJS.Workbook();
  await book.xlsx.load(bytes);
  const sheet=book.worksheets[0], rows=[];
  if(!sheet||sheet.rowCount>3001) throw new HttpError(400,'请使用首个工作表，最多 3000 行明细。');
  const keys=['name','model','unit','qty','price','rate','expected'];
  const headers=['名称','型号','单位','数量','单价','税率','含税合计'];
  const cols=headers.map(h=>sheet.getRow(1).values.findIndex(v=>String(v).trim().replace('产品名称','名称').replace('税率(%)','税率')===h));
  if([0,3,4,5].some(i=>cols[i]<1)) throw new HttpError(400,'第一行须含名称、数量、单价、税率。');
  sheet.eachRow((row,i)=>{
    if(i===1)return;
    const item={};
    cols.forEach((c,k)=>{
      if(c<1)return;
      const cell=row.getCell(c);
      if(cell.formula) throw new HttpError(400,'请将第 '+i+' 行公式粘贴为数值后导入。');
      item[keys[k]]=k===5&&cell.numFmt?.includes('%')&&typeof cell.value==='number'?String(Number((cell.value*100).toFixed(6))):cell.text.trim().replace(/%$/,'');
    });
    if(Object.values(item).some(Boolean))rows.push(item);
  });
  return rows;
}
export function priceText(q){
  return ['## 报价一览表','投标总价（含税）：'+q.total+' 元（人民币'+q.capital+'）','不含税金额：'+q.net+' 元　税额：'+q.tax+' 元','## 分项报价表',
    '|名称|型号|单位|数量|'+(q.inclusive?'含税':'未税')+'单价|税率|含税合计|','|---|---|---|---|---|---|---|',
    ...q.rows.map(r=>'|'+[r.name,r.model,r.unit,r.qty,r.price,r.rate+'%',r.amount].join('|')+'|')].join('\n');
}
