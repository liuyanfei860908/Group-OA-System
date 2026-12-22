import {test} from 'node:test';
import assert from 'node:assert/strict';
import {renumber} from '../public/bid-numbering.js';

const rows=items=>items.map(([number,level=1,volume=''])=>({number,level,volume}));
test('改第二个同号章节，后续父章顺排，多级数字前缀随动，独立括号编号不变',()=>{
  const list=rows([['一、'],['二、'],['二、'],['三、'],['四、'],['五、'],['六、'],['6.1',2],['6.1.1',3],['6.2',2],['七、'],['（一）',2],['（二）',2],['一、',1,'另册']]);
  assert.deepEqual(renumber(list,2,'三、'),['一、','二、','三、','四、','五、','六、','七、','7.1','7.1.1','7.2','八、','（一）','（二）','一、']);
  assert.equal(list[2].number,'二、');
});
test('修改子级止于下个父章，保留下属数字和前导零',()=>{
  const list=rows([['六、'],['6.01',2],['6.01.1',3],['6.02',2],['6.02.09',3],['七、'],['7.01',2]]);
  assert.deepEqual(renumber(list,1,'6.09'),['六、','6.09','6.09.1','6.10','6.10.09','七、','7.01']);
  assert.deepEqual(renumber(rows([['（一）',2],['（二）',2],['二、']]),0,'（九）'),['（九）','（十）','二、']);
});
test('支持中文跨位、全角数字，保留未编号与自定义项，单独的附件编号不串号',()=>{
  for(const [value,next] of [['九','十'],['十','十一'],['十九','二十'],['九十九','一百'],['一百','一百零一'],['一百零九','一百一十'],['一千零九','一千零一十']]){
    assert.deepEqual(renumber(rows([['第一章'],['第二章']]),0,'第'+value+'章'),['第'+value+'章','第'+next+'章']);
  }
  assert.deepEqual(renumber(rows([['１．'],['２．'],['附件一'],['附件二']]),0,'９．'),['９．','１０．','附件一','附件二']);
  const list=rows([['1.'],[''],['附录 A'],['2.']]);
  assert.deepEqual(renumber(list,0,'3.'),['3.','','附录 A','4.']);
  assert.deepEqual(renumber(list,0,'自定义'),['自定义','','附录 A','2.']);
  assert.deepEqual(renumber(list,0,''),['','','附录 A','2.']);
});

