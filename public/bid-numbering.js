const digits='零一二三四五六七八九';
function chinese(n){
  if(n<10)return digits[n];
  const unit=n>=1000?1000:n>=100?100:10;
  const head=(unit===10&&n<20?'':digits[Math.floor(n/unit)])+({10:'十',100:'百',1000:'千'})[unit];
  const rest=n%unit;
  if(!rest)return head;
  const connector=(rest<unit/10?'零':'')+(rest>=10&&rest<20?'一':'');
  return head+connector+chinese(rest);
}

function parse(text){
  const m=/^(第|附表|附件|格式|[（(])?([零〇一二三四五六七八九十百千]+|[0-9０-９]+(?:[.．][0-9０-９]+)*)([章节篇卷册]|部分)?([、.．:：)）]?)$/.exec(text.trim());
  if(!m)return;
  const [,prefix='',body,unit='',end]=m;
  const cn=!/^[0-9０-９]/.test(body);
  let path;
  if(cn){
    let value=0,part=0;
    for(const char of body.replaceAll('〇','零')){
      const scale={十:10,百:100,千:1000}[char];
      if(scale){value+=(part||1)*scale;part=0;}
      else part=digits.indexOf(char);
    }
    value+=part;
    if(value>9999||chinese(value)!==body.replaceAll('〇','零'))return;
    path=[value];
  }else{
    path=body.normalize('NFKC').split('.').map(Number);
    if(path.some(n=>!Number.isSafeInteger(n)))return;
  }
  function format(values){
    let index=0;
    const value=cn?chinese(values[0]):body.replace(/[0-9０-９]+/g,token=>{
      const number=String(values[index++]).padStart(/^[0０]/.test(token)?token.length:1,'0');
      return /[０-９]/.test(token)?number.replace(/\d/g,d=>String.fromCharCode(0xff10+Number(d))):number;
    });
    return prefix+value+unit+end;
  }
  return {path,format,cn,group:/^(附表|附件|格式)$/.test(prefix)?prefix:unit};
}

// Keep the imported numbers intact until the user explicitly edits one.
// Each nested decimal prefix follows its own former parent, including hidden rows.
export function renumber(rows,index,value){
  const result=rows.map(r=>r.number);
  const anchor=rows[index],start=parse(value);
  result[index]=value;
  if(!start)return result;
  const level=Number(anchor.level),original=parse(anchor.number);
  let sequence=start.path.at(-1),before=original?.path,after=start.path;
  for(let i=index+1;i<rows.length;i++){
    const row=rows[i],depth=Number(row.level);
    if(row.volume!==anchor.volume||depth<level)break;
    const current=parse(row.number);
    if(depth===level){
      before=current?.path;
      if(!current)continue;
      if(current.group!==(original?.group??start.group))break;
      const style=current.cn===start.cn&&current.path.length===start.path.length?current:start;
      if(++sequence>(style.cn?9999:Number.MAX_SAFE_INTEGER))break;
      after=[...start.path.slice(0,-1),sequence];
      result[i]=style.format(after);
    }else if(before&&current&&current.path.length>before.length&&before.every((n,j)=>current.path[j]===n)){
      const tail=current.path.slice(before.length);
      result[i]=after.length===before.length?current.format([...after,...tail]):[...after,...tail].join('.');
    }
  }
  return result;
}

