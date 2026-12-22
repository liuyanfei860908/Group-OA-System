import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seal, callModel, enabledTenderModels, mountTenderModels } from '../src/tender-models.js';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'oa-model-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const rows = await Promise.all(['glm','doubao','deepseek','qwen'].map(async provider => ({
    provider, model: provider + '-demo', enabled: true, credential: await seal(dir, provider, 'mock-' + provider),
  })));
  const pool = { query: async (_, args) => ({ rows: args ? rows.filter(r => r.provider === args[0]) : rows }) };
  return { rows, pool, dir };
}

test('原配置保持各自地址，多模型可共用方舟且凭据独立', async t => {
  const { rows, pool, dir } = await fixture(t);
  const requests = [];
  t.mock.method(globalThis,'fetch',async (url, options) => {
    requests.push([new URL(url).hostname, options.headers.Authorization, JSON.parse(options.body).model]);
    return Response.json({choices:[{message:{content:'OK'}}]});
  });
  for (const row of rows) await callModel(pool,dir,row.provider,[]);
  assert.deepEqual(requests.map(x => x[0]), ['open.bigmodel.cn','ark.cn-beijing.volces.com','api.deepseek.com','dashscope.aliyuncs.com']);
  requests.length = 0;
  for (const row of rows) {
    row.platform = 'doubao';
    await callModel(pool,dir,row.provider,[],{vision:true});
    assert.deepEqual(requests.at(-1), ['ark.cn-beijing.volces.com','Bearer mock-'+row.provider,row.model]);
  }
  assert.equal((await enabledTenderModels(pool)).filter(r => r.label.includes('火山方舟')).length,4);
});

test('区分欠费、密钥、权限、开通、模型与限流，不泄露原始响应', async t => {
  const { pool, dir } = await fixture(t);
  let reply;
  t.mock.method(globalThis,'fetch',async () => reply);
  for (const [status,code,expected] of [[403,'AccountOverdueError','欠费'],[401,'AuthenticationError','密钥'],[403,'AccessDenied','授权'],[403,'OperationDenied.ServiceNotOpen','未开通'],[404,'ModelNotFound','未找到模型'],[429,'','请求受限'],[402,'','余额'],[400,'1211','未找到模型'],[429,'1113','余额']]) {
    reply = Response.json({error:{code,message:'secret'}},{status});
    await assert.rejects(callModel(pool,dir,'glm',[]), e => e.message.includes(expected) && !e.message.includes('secret'));
  }
});

test('禁止自定义地址以及跨平台沿用密钥',async t => {
  const { pool,dir,rows } = await fixture(t);
  rows[0].platform='glm';
  let put;
  mountTenderModels({get(){},post(){},put(_,fn){put=fn;}},{pool,attachmentDir:dir,transaction:(db,fn)=>fn(db)});
  for (const platform of ['https://example.invalid','doubao']) {
    await assert.rejects(put({params:{provider:'glm'},body:{model:'glm-demo',enabled:true,platform}}), {status:400});
  }
});

