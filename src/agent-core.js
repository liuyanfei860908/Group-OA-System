import { routes } from './agent-permissions.js';
import { HttpError } from './errors.js';

const ledgers = ['projects','contracts','changes','invoices','payments'];
const kind = { type:'string', enum:ledgers, description:'项目、合同、变更、发票、收付款台账' };
const reviewKind = { ...kind, enum:ledgers.slice(1) };
const id = { type:'integer', minimum:1, maximum:2147483647, description:'OA 记录 ID' };
const key = { type:'string', pattern:'^[a-z][a-z0-9-]{0,62}$', description:'从 oa_workflows 选取流程 kind' };
const query = { type:'object', description:'查询参数，如 q、page、pageSize、projectId、branchId、status、direction 或 dateFrom、dateTo。按各接口支持的字段筛选。' };
const data = { type:'object', description:'完整业务字段，先核对 oa_options、记录详情或流程表单。' };
const file = { type:'object', description:'附件名和纯 Base64 内容。不接受本地路径或 URL。',
  properties:{name:{type:'string'},base64:{type:'string'}}, required:['name','base64'], additionalProperties:false };
const confirm = { type:'boolean', const:true, description:'向用户展示写入内容并获得确认后才可传 true' };

const operations = new Map();
function define(name, description, method, route, properties={}, required=[], scope='read') {
  const write = scope !== 'read';
  const inputSchema = { type:'object', additionalProperties:false,
    properties:write ? {...properties,confirm} : properties, required:write ? [...required,'confirm'] : required };
  const tool = { name:'oa_'+name, description, inputSchema,
    annotations:{ readOnlyHint:!write, destructiveHint:method==='PUT', idempotentHint:!write, openWorldHint:false } };
  operations.set(tool.name,{tool,method,route,scope});
}

for (const [name,description,path] of [
  ['uuid','为新流程申请生成 clientKey，重试须保留原值','agent/uuid'],
  ['whoami','核对当前授权账号、数据范围、写入授权和令牌到期时间','agent/me'],
  ['options','查询可用分公司、业务字典与表单选项','options'],
  ['dashboard','查询已复核数据的经营总览与趋势','dashboard'],
  ['notifications','汇总当前账号的待审批、待复核和工作提醒','notifications'],
  ['inbox','列出待本人审批的流程，只读','workflows/inbox'],
  ['reviews','查询待复核业务，只读','reviews/pending'],
  ['reviewed','查看已复核记录','reviews/history'],
  ['suppliers','查询可见供应商','suppliers'],
  ['supplier_catalog','查询签约供应商字典','supplier-catalog'],
  ['workflows','列出 OA 流程编号和启用状态','workflows/catalog'],
  ['messages','查询流程消息','workflows/messages']
]) define(name,description,'GET',()=>path,{query});

define('list','按条件分页查询台账，返回记录及 ID','GET',a=>'ledger/'+a.kind,{kind,query},['kind']);
define('get','按 ID 查看台账详情','GET',a=>'ledger/'+a.kind+'/'+a.id,{kind,id},['kind','id']);
define('reviewers','查询可选复核人，query 中传 projectId、contractId 或 id','GET',
  a=>'ledger/'+a.kind+'/reviewers',{kind:reviewKind,query},['kind','query']);
define('form','获取流程表单、可否申请及本人历史申请。核对 configured 和 canApply。','GET',
  a=>'workflows/applications/'+a.key,{key,query},['key']);
define('request','查看本人可见的流程申请详情与状态','GET',a=>'workflows/requests/'+a.id,{id},['id']);
define('lookup','查询流程表单引用选项，可按项目或关键词筛选','GET',a=>'workflows/ledger-options/'+a.kind,
  {kind:{type:'string',enum:['projects','contracts','downstream-contracts','payment-types']},query},['kind']);

define('create','新建台账。项目需分公司、名称、板块等。合同与变更须附原件。发票和款项需 contractId、date、amount。非项目可传 status 为 draft 或 submitted。','POST',
  a=>a.file ? ({contracts:'contract-import/confirm',changes:'contract-import/confirm',invoices:'invoice-import/confirm',payments:'receipts'})[a.kind] : 'ledger/'+a.kind,
  {kind,data,file},['kind','data'],'ledgerWrite');
define('update','编辑台账，请先查询详情再传完整内容。非项目仅限草稿及退回记录。','PUT',
  a=>'ledger/'+a.kind+'/'+a.id,{kind,id,data},['kind','id','data'],'ledgerWrite');
define('submit','将台账草稿送交复核，data 可指定 reviewerId。','POST',
  a=>'ledger/'+a.kind+'/'+a.id+'/submit',{kind:reviewKind,id,data},['kind','id'],'ledgerWrite');
define('upload','上传流程附件，最多 10 MB，返回供表单引用的文件 ID。','POST',()=>'workflows/files',
  {file},['file'],'workflowApply');
define('apply','发起流程。先查 oa_form，用 oa_uuid 生成 clientKey，传 clientKey（UUID）、title、description、formData 和可选 chosen。重试必须复用相同编号及内容。','POST',
  a=>'workflows/applications/'+a.key,{key,data},['key','data'],'workflowApply');

const aliases = {
  options:'overview.options',dashboard:'overview.dashboard',notifications:'overview.notifications',
  reviews:'overview.reviews',reviewed:'overview.reviewed',suppliers:'suppliers.read',supplier_catalog:'suppliers.catalog',
  workflows:'workflow.catalog',messages:'workflow.messages',inbox:'workflow.inbox',request:'workflow.request',
  form:'workflow.form',lookup:'workflow.lookup',upload:'workflow.upload'
};
const routeFields = {id,subId:id,fileId:id,index:{...id,minimum:0},key:{type:'string',pattern:'^[A-Za-z0-9_-]{1,128}$'}};
const parameters = path => Array.from(path.matchAll(/:(\w+)/g),match=>match[1]);

// Discovery and invocation use the same filtered schemas. Legacy tokens retain the original tool set.
function registry(token) {
  const grants = token.grants;
  if (!grants) return new Map([...operations].filter(([,op])=>op.scope==='read' || token[op.scope]));
  const result = new Map();
  for (const [name,op] of operations) {
    const short = name.slice(3);
    if (['uuid','whoami'].includes(short) || grants.has(aliases[short])) result.set(name,op);
    if (!['list','get','reviewers','create','update','submit','apply'].includes(short)) continue;
    const schema = op.tool.inputSchema;
    const field = short==='apply' ? 'key' : 'kind';
    const action = ['list','get'].includes(short) ? 'read' : short;
    const choices = field==='key' ? [...grants].filter(k=>k.startsWith('apply:')).map(k=>k.slice(6)) :
      schema.properties.kind.enum.filter(k=>grants.has(k+'.'+action));
    if (choices.length) result.set(name,{...op,tool:{...op.tool,inputSchema:{...schema,properties:{
      ...schema.properties,[field]:{...schema.properties[field],enum:choices}
    }}}});
  }
  const selected = routes.filter(item=>grants.has(item.key));
  const request = 'workflows/requests/:id/';
  const workflow = (action,label,suffix) => selected.push({module:'workflow',title:'流程',action,label,
    key:'workflow.'+action,method:'POST',path:request+suffix});
  if (result.has('oa_apply')) {
    workflow('resubmit','重新提交本人申请','resubmit');
    workflow('withdraw','撤回本人申请','decision');
  }
  if ([...grants].some(k=>k.startsWith('approve:')))
    workflow('decision','审批，data 传 decision（approve/return/transfer/addsign）、lockVersion、nodeId、comment 等','decision');
  // Group related actions to keep the tool count manageable even for administrators.
  for (const route of selected) {
    const write = route.method!=='GET';
    const name = 'oa_'+route.module+(write?'_write':'_read');
    if (!result.has(name)) {
      const properties = {action:{type:'string',enum:[]},query,...(write && {data,confirm})};
      const tool = {name,description:route.title+'。按操作传入所列参数，业务字段放入 data，查询条件放入 query。',
        inputSchema:{type:'object',additionalProperties:false,properties,required:write?['action','confirm']:['action']},
        annotations:{readOnlyHint:!write,destructiveHint:write,idempotentHint:!write,openWorldHint:['mail','chat','calls','services','drafts','overview'].includes(route.module)}};
      result.set(name,{tool,actions:new Map()});
    }
    const {tool,actions} = result.get(name);
    actions.set(route.action,route);
    const fields = parameters(route.path);
    const props = tool.inputSchema.properties;
    props.action.enum.push(route.action);
    for (const field of fields) props[field]=routeFields[field];
    if (route.upload) props.file=file;
    if (route.module==='studio' && write) props.revision={...id,minimum:0};
    if (route.upload) fields.push((route.upload<0?'可选':'')+'file ≤ '+Math.abs(route.upload)+'MB');
    tool.description+='\n'+route.action+' '+route.label+(fields.length?' ('+fields.join(', ')+')':'');
  }
  return result;
}

export function availableTools(token) {
  return [...registry(token).values()].map(op=>op.tool);
}

function requireInput(ok,message) {
  if (!ok) throw new HttpError(400,message);
}
const isObject = value => value !== null && typeof value==='object' && !Array.isArray(value);
function validate(input, schema) {
  requireInput(isObject(input) && schema.required.every(k=>Object.hasOwn(input,k)), '缺少必填参数，请检查工具定义和写入确认。');
  for (const [name,value] of Object.entries(input)) {
    requireInput(Object.hasOwn(schema.properties,name),'存在未声明的工具参数。');
    const field = schema.properties[name];
    const valid = field.type==='integer' ? Number.isInteger(value) && value>=field.minimum && value<=field.maximum :
      field.type==='object' ? isObject(value) : typeof value === field.type;
    requireInput(valid && (!field.enum || field.enum.includes(value)) && (!field.pattern || new RegExp(field.pattern).test(value)) &&
      (field.const === undefined || field.const === value), '工具参数无效：'+name);
    if (field.properties) validate(value,field);
  }
}

// Both adapters resolve through this registry. No client-supplied URL, verb or filesystem path.
export function resolveOperation(name, args, token) {
  const op = registry(token).get(name);
  if (!op) {
    if (!operations.has(name) && !routes.some(r=>name==='oa_'+r.module+'_read' || name==='oa_'+r.module+'_write'))
      throw new HttpError(400,'未知 OA 工具。');
    throw new HttpError(403,'令牌未获此项操作授权。');
  }
  const schema = op.tool.inputSchema;
  if (isObject(args)) for (const field of ['kind','key','action']) {
    const choices = schema.properties[field]?.enum;
    if (token.grants && choices && typeof args[field]==='string' && !choices.includes(args[field]))
      throw new HttpError(403,'令牌未获此项操作授权。');
  }
  validate(args,schema);
  const route = op.actions?.get(args.action);
  const {kind,query={},file} = args;
  const data = {...args.data};
  requireInput(Object.values(query).every(v=>['string','number','boolean'].includes(typeof v)), '查询参数必须为简单值。');
  requireInput(Buffer.byteLength(JSON.stringify(data)) <= (file ? 32768 : 262144), '业务数据过大。');
  if (route) {
    const fields = parameters(route.path);
    requireInput(fields.every(field=>Object.hasOwn(args,field)) && Object.keys(routeFields).every(field=>
      !Object.hasOwn(args,field) || fields.includes(field)), '请按操作说明提供对应编号。');
    requireInput(route.upload ? route.upload<0 || file : !file,'请检查此操作的附件要求。');
    if (route.module==='templates') {
      requireInput(!args.key || !['assignments','reset-all'].includes(args.key.toLowerCase()),'无效模板编号。');
      if (route.path.endsWith('/action')) data.action=route.action;
      if (route.method==='PUT') data.publish=route.action==='publish';
    }
    if (route.module==='calls' && route.method==='PUT') data.action=route.action;
    if (route.action==='import' && ledgers.includes(route.module) && route.module!=='projects' &&
      !token.grants.has(route.module+'.submit')) throw new HttpError(403,'批量导入还需授予提交复核权限。');
    if (route.module==='mail' && route.path.endsWith('/actions')) data.action=route.action.slice(5);
    if (route.key==='workflow.withdraw') data.decision='withdraw';
    if (route.key==='workflow.decision') requireInput(['approve','return','transfer','addsign'].includes(data.decision),'请指定审批操作。');
    if (route.key==='people.edit' && ['password','passwordNeverExpires','avatarData'].some(k=>Object.hasOwn(data,k)) &&
      !token.grants.has('accounts.update')) throw new HttpError(403,'未授予账号编辑权限。');
  }
  if (token.grants && ['oa_create','oa_update'].includes(name) && data.status==='submitted' &&
    !token.grants.has(kind+'.submit')) throw new HttpError(403,'未授予提交复核权限。');
  if (name==='oa_create') {
    if (['contracts','changes'].includes(kind)) {
      requireInput(file,'新建合同或变更须上传原件。');
      data.documentKind = kind==='contracts' ? 'main' : 'change';
    }
    if (file) requireInput(kind!=='projects' && (kind!=='payments' || data.financeScope==='upstream'),'此台账不支持该附件。');
  }
  const path = route ? route.path.replace(/:(\w+)/g,(_,field)=>args[field]) : op.route(args);
  const result = { method:route?.method ?? op.method, path:'/'+path, query:new URLSearchParams(query).toString(), data,
    action:route?.key, revision:args.revision };
  if (file) {
    const max = (route ? Math.abs(route.upload) : name==='oa_upload' ? 10 : 20)*1024*1024;
    requireInput(/^[^/\\\x00-\x1f\x7f]{1,180}$/.test(file.name) && file.base64.length<=4*Math.ceil(max/3),
      '请检查附件名称或大小。');
    const buffer = Buffer.from(file.base64,'base64');
    requireInput(buffer.length>0 && buffer.length<=max && buffer.toString('base64')===file.base64,'无效的 Base64 附件或附件超限。');
    result.file = {originalname:file.name,buffer,size:buffer.length,mimetype:'application/octet-stream'};
    if (name==='oa_create') result.data={record:JSON.stringify(data)};
  }
  return result;
}
