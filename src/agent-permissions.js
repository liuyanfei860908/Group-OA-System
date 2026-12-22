// Each selectable operation has a stable grant. Only fixed routes below can be dispatched.
// A grant without a route is used by a named tool or as an additional check.
const definitions = [];
const admin = 'system.admin', business = 'business.read', manager = user => user.permissions.includes(admin) ||
  (user.organizationActive!==false && user.permissions.includes('workflow.manage'));
const any = (...keys) => user => keys.some(key=>user.permissions.includes(key));
const org = any('organization.company','organization.department');
const review = any('contract.review','finance.review','tender.review','tender.library');
const tender = 'tender.project', make = 'tender.write', library = 'tender.library';
const flow = (user,action) => user.organizationActive===false ? [] : user.workflowAccess?.[action] ?? [];

function group(module, title, permission, prefix='') {
  return (action,label,method,path,allowed=permission,upload=0) => {
    definitions.push({module,title,action,key:module+'.'+action,label,allowed,method,
      path:method ? prefix+path : undefined,upload});
  };
}
const overview = group('overview','经营与工作提醒');
overview('options','基础资料与表单选项');
overview('dashboard','经营总览',null,null,business);
overview('notifications','工作提醒');
overview('weather','按坐标查询天气','POST','local-weather',any(business,'news.publish'));
overview('pending','筛选待复核台账','GET','reviews',any('contract.review','finance.review'));
overview('reviews','待复核记录',null,null,review);
overview('reviewed','已复核记录',null,null,review);
overview('archive','归档或恢复已复核记录','PUT','reviews/history/:key/:id/archive',review);
overview('news','查看集团动态','GET','group-news',any(business,'news.publish'));
overview('publish','发布集团动态','POST','group-news','news.publish');
overview('remove','撤下集团动态','DELETE','group-news/:id','news.publish');
overview('attachment','下载可见台账附件','GET','attachments/:id',business);

for (const [kind,title,role,remove] of [
  ['projects','项目','project','project.delete'],['contracts','合同','contract','contract.delete'],
  ['changes','合同变更','contract'],['invoices','发票','finance','invoice.delete'],['payments','收付款','finance','payment.delete']
]) {
  const write = role+'.write';
  const ledger = group(kind,title+'台账',write);
  const path = 'ledger/'+kind+'/:id/';
  ledger('read','列表与详情',null,null,business);
  ledger('history','操作历史','GET',path+'history',business);
  ledger('attachments','查看附件列表','GET',path+'attachments',business);
  ledger('attach','上传附件','POST',path+'attachments',write,20);
  ledger('create','新增');
  ledger('update','编辑');
  if (kind!=='projects') {
    ledger('reviewers','查看可选复核人');
    ledger('submit','提交复核');
    ledger('reassign','调整复核人','PUT',path+'reviewer');
    ledger('review','复核通过或退回','POST',path+'review',role+'.review');
  }
  if (kind==='contracts') {
    ledger('withdraw','撤回待复核合同','POST',path+'withdraw');
    ledger('supplier','调整供应商','PUT',path+'supplier');
  }
  if (kind==='invoices') ledger('preview','识别发票','POST','invoice-import/preview',write,20);
  if (remove) {
    ledger('impact','预览删除影响','GET',path+'delete-preview',remove);
    ledger('delete','删除及关联清理','DELETE','ledger/'+kind+'/:id',remove);
  }
  const importer = [write,'data.import'];
  ledger('template','下载导入模板','GET','excel/'+kind+'/template',importer);
  ledger('precheck','预检导入','POST','excel/'+kind+'/precheck',importer,5);
  ledger('import',kind==='projects'?'确认批量导入':'批量导入并提交（须选提交复核）','POST','excel/'+kind+'/confirm',importer);
  ledger('export','导出','GET','excel/'+kind+'/export',[business,'business.export']);
}
const suppliers = group('suppliers','供应商与签约方','contract.write');
suppliers('read','查询供应商',null,null,business);
suppliers('create','新增供应商','POST','suppliers');
suppliers('update','编辑供应商','PUT','suppliers/:id');
suppliers('delete','删除供应商','DELETE','suppliers/:id');
suppliers('catalog','查看签约方字典');
suppliers('catalog_create','新增签约方','POST','admin/supplier-catalog',admin);
suppliers('catalog_update','编辑签约方','PUT','admin/supplier-catalog/:id',admin);
suppliers('catalog_delete','删除签约方','DELETE','admin/supplier-catalog/:id',admin);

const workflow = group('workflow','流程与待办',undefined,'workflows/');
workflow('catalog','流程目录');
workflow('form','申请表单与我的申请');
workflow('lookup','关联台账选项');
workflow('inbox','待审批列表');
workflow('request','申请详情');
workflow('messages','流程消息');
workflow('mark','标记流程消息已读','PUT','messages/read');
workflow('upload','上传附件',null,null,user=>flow(user,'apply').length>0 || flow(user,'approve').length>0);
workflow('download','下载附件','GET','files/:id');
workflow('data','审批数据','GET','data');
workflow('export','导出审批数据','GET','data/export',manager);
const templates = group('templates','审批流程管理',manager,'workflows/templates');
templates('list','查看模板','GET','');
templates('create','新建模板','POST','');
templates('edit','保存草稿','PUT','/:key');
templates('publish','发布模板','PUT','/:key');
templates('preview','预演流程','POST','/:key/preview');
templates('versions','版本列表','GET','/:key/versions');
for (const [action,label] of Object.entries({enable:'启用',disable:'停用',archive:'归档',restore:'恢复',reset:'重置',rollback:'回滚'}))
  templates(action,label,'POST','/:key/action');
templates('reset_all','重置全部预制模板','POST','/reset-all',admin);
templates('assignments','查看审批人员关系','GET','/assignments',admin);
templates('assign','修改审批人员关系','PUT','/assignments',admin);

const projects = group('bids','投标立项与审批',tender,'tenders/');
projects('options','立项选项','GET','projects/options',any(tender,make));
projects('staff','候选人员','GET','projects/staff',any(tender,make));
projects('list','立项列表','GET','projects');
projects('get','立项详情','GET','projects/:id');
projects('create','新建立项','POST','projects');
projects('update','编辑立项','PUT','projects/:id');
projects('add_lot','新增标段','POST','projects/:id/lots');
projects('edit_lot','编辑标段','PUT','lots/:id');
projects('outcome','登记结果','POST','lots/:id/outcome');
projects('upload','上传标段文件','POST','lots/:id/files',tender,20);
projects('download','下载标段文件','GET','lots/:id/files/:subId',any(tender,make,'tender.review'));
projects('submit','提交立项审批','POST','projects/:id/submit');
projects('withdraw','撤回立项','POST','reviews/:id/withdraw');
projects('reviews','待审立项','GET','reviews','tender.review');
projects('review','立项审批详情','GET','reviews/:id','tender.review');
projects('approve','通过立项','POST','reviews/:id/approve','tender.review');
projects('return','退回立项','POST','reviews/:id/return','tender.review');

const drafts = group('drafts','标书制作',make,'tenders/');
drafts('lots','标段选项','GET','lots/options');
drafts('dashboard','标段总览','GET','lots/dashboard');
drafts('workspace','打开或创建工作区','POST','lots/:id/workspace');
drafts('models','查看可用模型','GET','models');
drafts('list','草稿列表','GET','drafts');
const studio = group('studio','标书素材与编排',make,'tenders/drafts/:id/');
studio('sources','来源文件列表','GET','sources');
studio('source','下载来源','GET','sources/:subId');
studio('text','查看来源正文','GET','sources/:subId/text');
studio('preview','解析来源','POST','sources/preview',make,20);
studio('upload','上传来源','POST','sources',make,20);
studio('chapterWorkspace','查看章节工作稿','GET','bid');
studio('chapterOutline','确认目录','PUT','bid/outline');
studio('chapterSave','保存章节','PUT','bid/chapter');
studio('chapterUpload','上传章节材料','POST','bid/files',make,20);
studio('chapterFile','下载章节材料','GET','bid/files/:subId');
studio('chapterCite','引用标库材料','POST','bid/cite');
studio('quoteSheet','读取报价表','GET','bid/price');
studio('quoteImport','预检报价表','POST','bid/price/import',make,20);
studio('quoteSave','确认报价','PUT','bid/price');
studio('candidates','查询可引用资料','GET','library');
studio('recommend','查看推荐资料','GET','library/recommend');
studio('proposal','查询入库建议','GET','materials/files/:subId/library-proposal');
studio('propose','提交入库建议','POST','materials/files/:subId/library-proposal');
const archives = group('archives','标书检查与归档',any(tender,make),'tenders/');
archives('chapterChecks','查看成稿核验结果','GET','drafts/:id/bid/check',make);
archives('chapterPreview','生成成稿预览','POST','drafts/:id/bid/check',make);
archives('outputs','查看归档文件列表','GET','archives/:id/outputs');
archives('output','下载归档文件','GET','archives/:id/outputs/:subId');
archives('list','存档列表','GET','archives');
archives('get','存档详情','GET','archives/:id');
archives('export','导出标书','GET','archives/:id/export');
archives('download','下载存档材料','GET','archives/:id/files/:key/:subId');

const proofs = group('library','标书知识库',library,'tenders/library');
proofs('sensitive','允许使用敏感原件（须另选操作）',null,null,'tender.sensitive');
proofs('options','资料选项','GET','/options');
proofs('contracts','可用合同','GET','/contracts');
proofs('preview','识别证书','POST','/certificate-preview',library,20);
proofs('list','查询资料','GET','');
proofs('create','新增资料','POST','',library,-20);
proofs('proposals','入库建议列表','GET','/proposals');
proofs('proposal_file','下载建议文件','GET','/proposals/:id/file');
proofs('decision','审批入库建议','POST','/proposals/:id/decision',library,-20);
proofs('version','创建版本','POST','/:id/versions');
proofs('delete','删除资料','DELETE','/:id');
proofs('grants','配置使用权限','PUT','/:id/grants');
proofs('get','查看版本','GET','/:id/versions/:subId');
proofs('edit','编辑版本','PUT','/:id/versions/:subId');
proofs('attach','上传原件','POST','/:id/versions/:subId/files',library,20);
proofs('detach','删除原件','DELETE','/:id/versions/:subId/files/:fileId');
proofs('import','导入资料','POST','/:id/versions/:subId/import');
proofs('publish','发布资料','POST','/:id/versions/:subId/publish');
proofs('file','下载资料','GET','/files/:id',any(make,library));

const directory = group('directory','组织架构与岗位','organization.company','organization/');
directory('avatar','组织头像','GET','units/:id/avatar',org);
directory('tree','组织树','GET','tree',org);
directory('unit','组织详情','GET','units/:id',org);
directory('create','新增组织','POST','units');
directory('edit','编辑组织','PUT','units/:id');
directory('move','调整组织','PUT','units/:id/move');
directory('delete','删除组织','DELETE','units/:id');
directory('posts','岗位列表','GET','posts',org);
directory('new_post','新增岗位','POST','posts');
directory('edit_post','编辑岗位','PUT','posts/:id');
directory('delete_post','删除岗位','DELETE','posts/:id');
directory('audit','组织操作记录','GET','audit',org);
const people = group('people','人员管理',org,'organization/');
people('avatar','查看人员头像','GET','people/:id/avatar');
people('list','人员列表','GET','people');
people('get','人员详情','GET','people/:id');
people('selector','人员选择器','GET','selector');
people('create','新增人员及账号','POST','people');
people('edit','编辑档案与任职状态','PUT','people/:id');
people('assign','调整人员归属','POST','units/:id/people');
people('bulk','批量调整人员','POST','people/bulk');
people('template','下载导入模板','GET','people/template');
people('import','导入人员','POST','people/import',org,5);
people('export','导出人员','GET','people/export');

const personal = group('personal','个人空间',undefined,'personal-space/');
personal('profile','查看个人资料','GET','profile');
personal('edit_profile','修改头像、手机与邮箱','PATCH','profile');
for (const [kind,label] of Object.entries({files:'文件',notes:'笔记',tasks:'任务'})) {
  personal(kind,'查看'+label+'列表','GET',kind);
  if (kind!=='files') {
    personal(kind+'_get','阅读'+label,'GET',kind+'/:id');
    personal(kind+'_create','新增'+label,'POST',kind);
    personal(kind+'_edit','编辑'+label,'PUT',kind+'/:id');
  }
  personal(kind+'_delete','删除'+label,'DELETE',kind+'/:id');
}
personal('download','下载文件','GET','files/:id/download');
personal('upload','上传文件','POST','files',undefined,20);
personal('complete','变更任务完成状态','PATCH','tasks/:id');
const mail = group('mail','个人邮箱',undefined,'personal-mail');
mail('account','查看绑定信息','GET','');
mail('bind','绑定邮箱','PUT','');
mail('unbind','解绑邮箱','DELETE','');
mail('inbox','查询邮件列表','GET','/inbox');
mail('message','查看邮件','GET','/messages/:key');
mail('download','下载附件','GET','/messages/:key/files/:index');
mail('save','保存附件到个人空间','POST','/messages/:key/files/:index/save');
mail('send','发送邮件','POST','/send',undefined,-10);
for (const [action,label] of Object.entries({read:'标为已读',unread:'标为未读',star:'加星',unstar:'取消星标',trash:'移入回收站',junk:'移入垃圾箱',inbox:'移回收件箱'}))
  mail('mark_'+action,label,'POST','/actions');
const chat = group('chat','工作聊天',undefined,'chat/');
const canChat = user=>Object.values(user.chatAccess).includes('write');
chat('groups','会话列表与未读数','GET','groups',user=>Object.values(user.chatAccess).some(s=>s==='read'||s==='write'));
const calls = group('calls','音视频通话',canChat,'chat/');
chat('preferences','发送偏好','PUT','preferences');
for (const [kind,label] of Object.entries({group:'集团群',branch:'分公司群',direct:'私聊'})) {
  const read = user => kind==='direct' ? canChat(user) : ['read','write'].includes(user.chatAccess[kind]);
  const send = user => kind==='direct' ? canChat(user) : user.chatAccess[kind]==='write';
  const path = kind+(kind==='group'?'/0/':'/:id/');
  if (kind!=='direct') {
    calls(kind+'_members',label+'可呼叫成员','GET',path+'call-members',send);
    calls(kind+'_call',label+'发起单人通话','POST',path+'calls',send);
  }
  calls(kind+'_room',label+'创建通话房间','POST',path+'rooms',send);
  chat(kind+'_avatar',label+'成员头像','GET',path+'avatars/:subId',read);
  chat(kind+'_messages',label+'消息','GET',path+'messages',read);
  chat(kind+'_file',label+'附件','GET',path+'attachments/:subId',read);
  if (kind!=='direct') chat(kind+'_members',label+'成员','GET',path+'mention-members',read);
  chat(kind+'_read',label+'标已读','PUT',path+'read',read);
  chat(kind+'_send',label+'发送消息','POST',path+'messages',send,-20);
}
calls('current','查询当前通话','GET','calls');
calls('connection','获取通话连接信息','GET','calls/:key/connection');
calls('accept','接听','PUT','calls/:key');
calls('end','挂断','PUT','calls/:key');
calls('rooms','查看邀请','GET','rooms');
calls('room','查看房间状态','GET','rooms/:key');
calls('join','加入房间','PUT','rooms/:key');
calls('leave','离开房间','PUT','rooms/:key');
calls('invite','邀请参会','PUT','rooms/:key');
calls('signal','发送通话信令','POST','rooms/:key/signals');
const prefs = group('preferences','个人设置');
prefs('avatar','查看本人头像','GET','avatar');
prefs('company_avatar','查看集团头像','GET','organization/avatar');
prefs('themes','查看主题','GET','themes');
prefs('theme','设置主题','PUT','themes');
prefs('sidebar','调整菜单顺序','PUT','me/sidebar-order');
prefs('notifications','设置消息提醒','PUT','notifications/settings');

const accounts = group('accounts','公司与账号管理',admin,'admin/');
accounts('organization','集团信息设置','PUT','organization');
accounts('branches','查看分公司','GET','branches');
accounts('branch_create','新增分公司','POST','branches');
accounts('branch_update','修改分公司','PUT','branches/:id');
accounts('branch_delete','删除分公司','DELETE','branches/:id');
accounts('branch_avatar','查看分公司头像','GET','branches/:id/avatar');
accounts('user_avatar','查看账号头像','GET','users/:id/avatar');
accounts('users','账号列表','GET','users');
accounts('user','账号详情','GET','users/:id');
accounts('create','新建账号并授权','POST','users');
accounts('update','编辑账号与重置密码','PUT','users/:id');
accounts('permissions','调整账号权限与范围','PATCH','users/:id');
accounts('delete','删除账号','DELETE','users/:id');
const system = group('system','系统设置与数据字典',admin,'admin/');
system('settings','查看系统设置','GET','settings');
system('update','修改系统设置与存储路径','PUT','settings');
system('capacity','存储容量','GET','storage-capacity');
system('directories','存储目录','GET','storage-directories');
system('backup','查看备份计划','GET','backup');
system('configure_backup','修改备份计划','PUT','backup');
system('dictionaries','查看数据字典','GET','dictionaries');
system('create','新增字典项','POST','dictionaries');
system('edit','编辑字典项','PUT','dictionaries/:id');
system('delete','删除字典项','DELETE','dictionaries/:id');
system('themes','查看系统主题','GET','themes');
system('theme','修改系统主题','PUT','themes');
const services = group('services','版本、审计与接入管理',admin,'admin/');
services('desktop','电脑端版本记录','GET','desktop-releases');
services('android','安卓版本记录','GET','android-releases');
services('publish','发布安卓安装包','POST','android-releases',admin,20);
services('mode','切换系统测试模式','PUT','software-version');
services('audit','查看系统操作记录','GET','audit');
services('delete','删除操作记录','DELETE','audit/:id');
services('models','查看模型配置','GET','tender-models');
services('model','配置模型与密钥','PUT','tender-models/:key');
services('test','测试模型连接','POST','tender-models/:key/test');
services('tokens','查看令牌记录','GET','agent-tokens');
services('revoke','撤销令牌','DELETE','agent-tokens/:id');
services('remove','删除已撤销令牌记录','DELETE','agent-tokens/:id/record');

export function permissionCatalog(user,workflows) {
  const items = definitions.map(({key,title,label,allowed}) => {
    const enabled = typeof allowed==='function' ? allowed(user) :
      !allowed || [allowed].flat().every(role=>user.permissions.includes(role));
    return {key,title,label,enabled};
  });
  for (const [action,title] of [['apply','流程申请（含撤回与重新提交）'],['approve','流程审批（含退回、转交与加签）']]) {
    const kinds = flow(user,action);
    for (const {kind,name} of workflows) items.push({key:action+':'+kind,title,label:name || kind,enabled:kinds.includes(kind)});
  }
  return items;
}

export function effectiveScopes(user,scopes) {
  const enabled = new Set(permissionCatalog(user,[]).filter(item=>item.enabled).map(item=>item.key));
  for (const action of ['apply','approve']) for (const kind of flow(user,action)) enabled.add(action+':'+kind);
  return new Set(scopes.filter(key=>enabled.has(key)));
}

export const routes = definitions.filter(item=>item.method);
