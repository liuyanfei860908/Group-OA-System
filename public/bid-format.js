// The same vocabulary drives the editor, AI suggestions and the server validator.
export const sections={title:'封面标题',heading1:'一级标题',heading2:'二级标题',heading3:'三级及以下',body:'正文',table:'表格文字'};
export const fonts=['宋体','黑体','仿宋','楷体','微软雅黑','等线','Noto Serif CJK SC','Noto Sans CJK SC'];
export const sizes={42:'初号',36:'小初',26:'一号',24:'小一',22:'二号',18:'小二',16:'三号',15:'小三',14:'四号',12:'小四','10.5':'五号',9:'小五','7.5':'六号'};
export const alignments={both:'两端对齐',left:'左对齐',center:'居中',right:'右对齐'};
export const lineModes={multiple:'倍数',exact:'固定值（磅）'};

function style(font,size,bold,align,before,after,indent=0,line=1.5){
  return {font,size,bold,align,before,after,indent,lineMode:'multiple',line};
}
const standard={
  name:'标准投标书',
  title:style('黑体',26,true,'center',120,24),
  heading1:style('黑体',16,true,'center',12,12),
  heading2:style('黑体',14,true,'left',10,6),
  heading3:style('黑体',12,true,'left',6,3),
  body:style('宋体',12,false,'both',0,0,2),
  table:style('宋体',10.5,false,'center',0,0,0,1)
};
export const presets=[standard,{
  ...standard,name:'技术方案',heading1:style('黑体',18,true,'left',12,8),
  heading2:style('黑体',15,true,'left',10,6),
  heading3:style('黑体',14,true,'left',6,6),
  body:style('宋体',12,false,'both',0,6,2)
},{
  ...standard,name:'紧凑商务版',title:style('黑体',22,true,'center',108,18),
  heading1:style('黑体',15,true,'center',6,6),
  body:style('宋体',10.5,false,'both',0,3,2,1.25),
  table:style('宋体',9,false,'center',0,0,0,1)
}];

export function validateFormat(input){
  const range=(v,min,max)=>Number.isFinite(v)&&v>=min&&v<=max;
  if(typeof input?.name!=='string'||!input.name.trim()||input.name.length>40||/[\x00-\x1f]/.test(input.name))
    throw new Error('请填写 1 至 40 字的模板名称。');
  const format={name:input.name.trim()};
  for(const [key,label] of Object.entries(sections)){
    const {font,size,bold,align,before,after,indent,lineMode,line}=input[key]||{};
    if(!fonts.includes(font)||!range(size,6,72)||!Number.isInteger(size*2)||typeof bold!=='boolean')
      throw new Error(label+'请使用可选字体，字号为 6 至 72 磅，可填半磅。');
    if(!Object.hasOwn(alignments,align)||!range(before,0,180)||!range(after,0,180)||!range(indent,0,8))
      throw new Error(label+'请核对对齐方式、段前段后（0 至 180 磅）及首行缩进（0 至 8 字符）。');
    if(!(lineMode==='multiple'?range(line,1,4):lineMode==='exact'&&range(line,6,120)))
      throw new Error(label+'行距应为 1 至 4 倍，或固定 6 至 120 磅。');
    format[key]={font,size,bold,align,before,after,indent,lineMode,line};
  }
  return format;
}
