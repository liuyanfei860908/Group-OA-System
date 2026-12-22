import ExcelJS from 'exceljs';
import {HttpError} from './errors.js';
import {capital} from './tender-price.js';
import {computeRows,priceColumns,delivery,detailHeaders,heading,asMoney} from '../public/bid-pricing.js';

const invalid=message=>new HttpError(400,message);
function columns(headers){
  try{return priceColumns(headers);}catch(e){throw invalid(e.message);}
}

export function calculateBidPrice(input){
  let price;
  try{price=computeRows(input??{});}catch(e){throw invalid(e.message);}
  return {...price,capital:capital(BigInt(price.total.replace('.','')))};
}

const quoteTitle='投标物资报价表', sideTitle='描述与成本录入';
const identifiers=/^(物资序号|序号|项目编号|项目简称|规格型号|标准或图号|计量单位|单位|交货地点)$/;
function pick(price,c){
  return price.headers.map((h,i)=>[i,h]).filter(([i,h])=>i===c.name||i===c.qty||identifiers.test(heading(h))).map(([i])=>i);
}
function totals(price,c){
  const row=price.headers.map(()=>'');
  row[c.name]='合计';
  row[c.amount]=price.total;
  if(c.net>=0)row[c.netAmount]=price.net;
  return row;
}

export function priceTables(price){
  if(!price?.rows?.length)return [];
  const {headers,rows,details}=price, c=columns(headers), idx=pick(price,c);
  const shared=row=>idx.map(j=>row[j]);
  const description=[],analysis=[];
  rows.forEach((r,i)=>{
    const d=details?.[i]??detailHeaders.map(()=>'');
    description.push([...shared(r),...d.slice(0,delivery.length)]);
    analysis.push([...shared(r),...d.slice(delivery.length,-1),r[c.unit],d.at(-1)]);
  });
  return [
    {title:quoteTitle,headers,rows:[...rows,totals(price,c)]},
    {title:'物资描述表',headers:[...shared(headers),...delivery],rows:description},
    {title:'物资报价成本分析表',headers:[...shared(headers),...detailHeaders.slice(delivery.length,-1),headers[c.unit],'备注/来源'],rows:analysis}
  ];
}

function worksheet(book,title,headers,rows,numeric){
  const sheet=book.addWorksheet(title,{
    views:[{state:'frozen',ySplit:1,xSplit:1}],
    pageSetup:{orientation:'landscape',paperSize:9,fitToPage:true,fitToHeight:0,fitToWidth:1,printTitlesRow:'1:1'}
  });
  sheet.columns=headers.map((header,j)=>({header,width:Math.max(14,Math.min(32,header.length*2+4)),
    style:{numFmt:numeric.get(j)??'@',alignment:{vertical:'middle',wrapText:true}}}));
  const bar=sheet.getRow(1);
  bar.height=36;
  bar.eachCell(cell=>{
    cell.font={bold:true,color:{argb:'FFFFFFFF'}};
    cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF235278'}};
    cell.alignment={horizontal:'center',vertical:'middle',wrapText:true};
  });
  for(const row of rows)sheet.addRow(row.map((v,j)=>{
    if(!numeric.has(j)||v==='')return v;
    if(v.endsWith('%'))return Number(v.slice(0,-1))/100;
    return v.replace(/\D/g,'').length>15?v:Number(v);
  }));
  return sheet;
}

export async function writeBidPrice(price,{blank=false,title}={}){
  const headers=price?.headers,c=columns(headers);
  const book=new ExcelJS.Workbook();
  book.title=title||quoteTitle;
  const numeric=new Map([c.factory,c.freight,c.unit,c.amount,c.net,c.netAmount].filter(j=>j>=0).map(j=>[j,'0.00']));
  numeric.set(c.qty,'General');
  if(c.rate>=0)numeric.set(c.rate,'0.00%');
  const q=blank?{headers,rows:[]}:calculateBidPrice(price);
  const table=worksheet(book,quoteTitle,headers,q.rows,numeric);
  for(const j of c.derived)table.getCell(1,j+1).note='可留空，导入后按本行单价及数量自动核算。如填写，将校验金额。';
  if(!blank){
    const summary=table.addRow(totals(q,c).map((v,j)=>v&&numeric.has(j)?Number(v):v));
    summary.font={bold:true};
    table.addRow(['人民币大写',q.capital]);
    table.mergeCells(table.rowCount,2,table.rowCount,headers.length);
  }
  const idx=pick(q,c);
  const supplemental=worksheet(book,sideTitle,[...idx.map(j=>headers[j]),...detailHeaders],
    q.rows.map((r,i)=>[...idx.map(j=>r[j]),...q.details[i]]),
    new Map(detailHeaders.slice(delivery.length,-1).map((_,i)=>[idx.length+delivery.length+i,'0.00'])));
  supplemental.getCell(1,1).note='按首表相同顺序选填交货与成本数据。左边的物资信息可留空，如填写须与首表一致。每项成本按一件物资的含税报价分解，无此项时请明确填写 0。';
  return Buffer.from(await book.xlsx.writeBuffer());
}

function value(cell,derived=false,rate=false){
  const formula=cell.type===ExcelJS.ValueType.Formula;
  const raw=formula?cell.result:cell.value;
  if(formula&&raw==null){
    if(derived)return '';
    throw invalid(cell.address+' 公式没有缓存结果，请先在 Excel 重新计算并保存或粘贴为数值。');
  }
  if(raw?.error)throw invalid(cell.address+' 公式或单元格错误。');
  if(raw instanceof Date)return raw.toISOString().slice(0,10);
  if(typeof raw==='number'){
    if(rate&&cell.numFmt?.includes('%'))return Number((raw*100).toFixed(6))+'%';
    return String(formula?Number(raw.toFixed(6)):raw);
  }
  return String(raw?.richText?.map(t=>t.text).join('')??raw?.text??raw??'').trim();
}

function mapping(sheet,headers){
  if(!sheet||sheet.rowCount>3040||sheet.columnCount>128)throw invalid('请使用报价模板，每表最多 3000 行明细、128 列。');
  for(let i=1;i<=Math.min(20,sheet.rowCount);i++){
    const names=sheet.getRow(i).values.map(v=>heading(v?.richText?.map(t=>t.text).join('')??v));
    // 原表可能将“到站单价”“总价”横向合并，下一行再区分不含税、含税。
    const second=i<sheet.rowCount?sheet.getRow(i+1).values:[];
    const merged=names.map((k,j)=>/^(?:不含税|含税)$/.test(heading(second[j]))?k+heading(second[j]):k);
    for(const cells of [merged,names]){
      const cols=headers.map(h=>cells.indexOf(heading(h)));
      if(cols.some(v=>v<1))continue;
      if(cols.some(j=>cells.lastIndexOf(cells[j])!==j))throw invalid('Excel 存在重复列名，请核实表头。');
      let start=i+1;
      if(cells===merged&&cols.some(j=>merged[j]!==names[j]))start++;
      if(start<=sheet.rowCount){
        const example=sheet.getRow(start).values;
        if(example.some(v=>/^\d+\s*=\s*\d+\s*[×*+]\s*\d+$/.test(String(v)))&&
          example.every(v=>/^[\d\s=×*+]*$/.test(String(v??''))))start++;
      }
      return {start,cols};
    }
  }
  throw invalid(sheet.name+' 前 20 行未找到完整表头，请下载当前报价模板填写。');
}

export async function readBidPrice(buffer,headers){
  const c=columns(headers),book=new ExcelJS.Workbook();
  try{await book.xlsx.load(buffer);}catch{throw invalid('请上传未加密的有效 .xlsx 工作簿。');}
  const sheet=book.getWorksheet(quoteTitle)??book.worksheets[0];
  const {start,cols}=mapping(sheet,headers), rows=[],details=[],positions=[];
  let total,formulas=0;
  for(let i=start;i<=sheet.rowCount;i++){
    const row=sheet.getRow(i);
    if(total&&row.getCell(1).value==='人民币大写')continue;
    const r=cols.map((col,j)=>{
      const cell=row.getCell(col);
      if(cell.type===ExcelJS.ValueType.Formula)formulas++;
      return value(cell,c.derived.includes(j),c.rate===j);
    });
    if(!r.some(Boolean))continue;
    if([r[0],r[c.name]].some(s=>/^(总计|合计|投标总价)$/.test(s))&&!r[c.qty]){
      if(total)throw invalid('发现多个报价合计，请核实。');
      total=r;
      continue;
    }
    positions.push(i-start);
    rows.push(r);
  }
  const side=book.getWorksheet(sideTitle);
  if(side){
    const idx=pick({headers},c), map=mapping(side,[...idx.map(j=>headers[j]),...detailHeaders]);
    const refs=new Map(positions.map((v,i)=>[v,i]));
    for(let i=map.start;i<=side.rowCount;i++){
      const r=map.cols.map(j=>{
        const cell=side.getRow(i).getCell(j);
        if(cell.type===ExcelJS.ValueType.Formula)formulas++;
        return value(cell);
      });
      if(!r.some(Boolean))continue;
      const n=refs.get(i-map.start);
      if(n===undefined||idx.some((j,k)=>r[k]&&r[k]!==rows[n][j]))throw invalid(sideTitle+'第 '+i+' 行与报价表不对应，请核实顺序和物资信息。');
      details[n]=r.slice(idx.length);
    }
  }
  const result=calculateBidPrice({headers,rows,details});
  if(total){
    for(const j of [c.amount,c.netAmount]){
      if(j<0||!total[j])continue;
      let declared;
      try{declared=asMoney(total[j],headers[j]+'合计');}catch(e){throw invalid(e.message);}
      if(declared!==(j===c.amount?result.total:result.net))throw invalid(headers[j]+'合计与明细核算结果不一致。');
    }
  }
  return {...result,formulas};
}
