import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {calculateBidPrice,readBidPrice,writeBidPrice,priceTables} from '../src/bid-pricing.js';

const basic=['物资序号','项目编号','项目简称','物资名称','规格型号','标准或图号','计量单位'];
const end=['发站','交货地点','运距（km）'];
const dual=[...basic,'数量','到站单价（元）不含税','到站单价（元）含税','总价（元）不含税','总价（元）含税','承诺增值税税率','是否提供增值税抵扣凭证',...end];
const split=[...basic,'需求数量','出厂单价（元）','运杂费单价（元）','到站单价（元）','合价（元）',...end];
const line=['001','T01','示例','示例物资','A-01','','件'];
const delivery=['张三','完好','现场交货','合同签订后十天'];
const detail=[...delivery,'6','1','2','0','0','1.01','0.50','试算'];
async function template(headers){
  const b=new ExcelJS.Workbook();
  await b.xlsx.load(await writeBidPrice({headers},{blank:true}));
  return b;
}
test('武宜双层列分别核算，保留重复物资、承诺和抵扣信息',async()=>{
  const rows=[1,2].map(i=>[...line,'1.5','10','11.30','','','13%','是','甲地','试验站'+i,'100']);
  const q=calculateBidPrice({headers:dual,rows});
  assert.equal(q.total,'33.90');
  assert.equal(q.net,'30.00');
  assert.equal(q.capital,'叁拾叁元玖角');
  assert.deepEqual(q.rows[1].slice(10,14),['15.00','16.95','13%','是']);
  assert.equal(priceTables(q)[1].rows[1][8],'试验站2');
  const b=await writeBidPrice(q,{title:'示例报价'});
  assert.deepEqual(await readBidPrice(b,dual),{...q,formulas:0});
});
test('新白广逐项四舍五入到分，关联实际成本与交货字段，重新导入报表',async()=>{
  const q=calculateBidPrice({headers:split,rows:[[...line,'1.5','10.005','0.50']],details:[detail]});
  assert.deepEqual(q.rows[0].slice(8,12),['10.01','0.50','10.51','15.77']);
  assert.equal(q.total,'15.77');
  assert.deepEqual(q.missing,[]);
  const t=priceTables(q);
  assert.deepEqual(t.map(o=>o.title),['投标物资报价表','物资描述表','物资报价成本分析表']);
  assert.deepEqual(t[1].rows[0].slice(-4),delivery);
  assert.equal(t[2].rows[0].at(-1),'试算');
  assert.equal(t[0].rows.at(-1)[11],'15.77');
  assert.deepEqual(await readBidPrice(await writeBidPrice(q),split),{...q,formulas:0});
});
test('拒绝不一致的手填到站单价、合价、税率、成本或缺失价格；不虚构成本',()=>{
  function calc(r,details){return calculateBidPrice({headers:split,rows:[[...line,...r]],details});}
  assert.throws(()=>calc(['1','2','1','2']),/到站单价.*3.00/);
  assert.throws(()=>calc(['1','2','1','','4']),/合价.*3.00/);
  assert.throws(()=>calc(['1','2','1'],[detail]),/运杂费/);
  assert.throws(()=>calc(['1','2','0.5'],[detail]),/成本/);
  assert.throws(()=>calc(['1','2','']),/运杂费/);
  assert.throws(()=>calc(['0','2','1']),/数量/);
  assert.throws(()=>calculateBidPrice({headers:dual,rows:[[...line,'1','1','2','','','101%']]}),/税率/);
  const q=calc(['1','2','1']);
  assert.ok(q.missing.includes('物资报价成本分析表'));
  assert.ok(q.details[0].every(v=>v===''));
  assert.equal(priceTables(q)[2].rows[0].at(-3),'');
});
test('空模板支持缓存值和未缓存的衍生公式，核实公式结果，不执行缺少缓存的单价公式',async()=>{
  const b=await template(split),s=b.worksheets[0];
  assert.deepEqual(s.getRow(1).values.slice(1),split);
  assert.equal(s.rowCount,1);
  s.addRow([...line,2,{formula:'2+1',result:3},0.5,{formula:'I2+J2'},{formula:'H2*K2',result:7}]);
  const read=async()=>readBidPrice(await b.xlsx.writeBuffer(),split);
  const q=await read();
  assert.equal(q.total,'7.00');
  assert.equal(q.formulas,3);
  s.getCell('L2').value={formula:'H2*K2',result:8};
  await assert.rejects(read(),/合价.*7.00/);
  s.getCell('I2').value={formula:'2+1'};
  await assert.rejects(read(),/I2.*没有缓存/);
});
test('自定义顺序与表头、错误汇总及描述错行',async()=>{
  const headers=['名称','单价','数量','总价','备注'];
  const b=await template(headers),s=b.worksheets[0];
  s.getRow(1).values=['备注','名称','数量','总价','单价'];
  s.addRow(['=示例','物资',1,'',1.005]);
  const read=async()=>readBidPrice(await b.xlsx.writeBuffer(),headers);
  assert.deepEqual((await read()).rows[0],['物资','1.01','1','1.01','=示例']);
  s.addRow(['','合计','',2,'']);
  await assert.rejects(read(),/合计与明细/);
  s.getCell('D3').value=1.01;
  b.worksheets[1].addRow(['另一项']);
  await assert.rejects(read(),/不对应/);
  await assert.rejects(readBidPrice(Buffer.from('bad'),headers),/有效/);
});

test('原 Excel 横向合并的含税与不含税列，跳过公式说明行',async()=>{
  const b=new ExcelJS.Workbook(), s=b.addWorksheet('原表');
  s.addRow(['报价清单']);
  s.addRow([...basic,'数量','到站单价（元）','','总价（元）','',...dual.slice(12)]);
  s.mergeCells('I2:J2');s.mergeCells('K2:L2');
  for(const addr of ['I3','K3'])s.getCell(addr).value='不含税';
  for(const addr of ['J3','L3'])s.getCell(addr).value='含税';
  s.getCell('H4').value='1';
  s.getCell('K4').value='4=1×2';
  s.addRow([...line,2,100,113,'','','13%','是']);
  const q=await readBidPrice(await b.xlsx.writeBuffer(),dual);
  assert.equal(q.total,'226.00');
  assert.equal(q.net,'200.00');
});
