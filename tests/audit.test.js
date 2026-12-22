import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import express from 'express';
import { randomUUID } from 'node:crypto';
import { initializeDatabase, bootstrapAdmin, recoverExpiredAdmin, audit, transaction } from '../src/platform.js';
import { cleanWorkflowUploads, mountWorkflows } from '../src/workflows.js';
import { readDashboard, saveLedger } from '../src/ledger.js';
import { createApp } from '../src/server.js';

test('审查回归（仅限空白独立库）',{skip:process.env.PGDATABASE!=='oa_audit_test'},async t=>{
  const pool=new pg.Pool();
  t.after(()=>pool.end());
  const one=async(sql,args)=>(await pool.query(sql,args)).rows[0];
  assert.equal((await one("SELECT to_regclass('public.users') AS existing")).existing,null);
  await initializeDatabase(pool);
  const password='T!a7'+randomUUID(), replacement='X!b8'+randomUUID();
  await bootstrapAdmin(pool,{username:'auditadmin',password});
  const {id}=await one("SELECT id FROM users WHERE username='auditadmin'");
  const person=async name=>(await one("INSERT INTO users(username,name,password_hash) VALUES($1,$1,'disabled') RETURNING id",[name])).id;
  const a=await person('first'), b=await person('second');
  async function serve(app){
    const server=app.listen(0,'127.0.0.1');
    await new Promise(resolve=>server.once('listening',resolve));
    t.after(()=>{app.emit('shutdown');server.close();server.closeAllConnections();});
    return 'http://127.0.0.1:'+server.address().port+'/api';
  }
  await t.test('会签冻结金额并保留审批版本，附件只清理超期无引用项',async()=>{
    const app=express();
    app.use(express.json(),(req,res,next)=>{
      req.user={id:Number(req.get('actor')),name:'审核人',permissions:[],workflowAccess:{approve:['payment']}};
      next();
    });
    mountWorkflows(app,{pool,transaction,audit,identity:Number});
    app.use((err,req,res,next)=>res.status(err.status||500).json({error:err.message}));
    const base=await serve(app);
    const plan=[{id:'all',kind:'approval',grantKind:'payment',mode:'all',name:'会签',dependsOn:[],reviewers:[a,b],fieldPermissions:{amount:'edit'}}];
    await pool.query("INSERT INTO workflow_templates(kind,revision,nodes) VALUES('payment',1,'[]') ON CONFLICT DO NOTHING");
    const {id:request}=await one(`INSERT INTO workflow_requests(client_key,kind,applicant_id,applicant_name,title,description,form_data,form_schema,template_revision,nodes,execution)
      VALUES(gen_random_uuid(),'payment',$1,'发起人','测试','','{"amount":100}','{"fields":[]}',1,'[]',$2) RETURNING id`,[id,{plan,done:[]}]);
    await pool.query("INSERT INTO workflow_tasks(request_id,node_id,grant_kind,reviewer_ids) VALUES($1,'all','payment',$2)",[request,[a,b]]);
    async function approve(actor,lockVersion,changes,status=200){
      const response=await fetch(base+'/workflows/requests/'+request+'/decision',{method:'POST',headers:{actor,'content-type':'application/json'},
        body:JSON.stringify({decision:'approve',nodeId:'all',lockVersion,changes})});
      const result=await response.json();
      assert.equal(response.status,status,result.error);
      return result;
    }
    assert.equal((await approve(a,0)).status,'pending');
    await approve(b,1,{amount:200},409);
    const result=await approve(b,1);
    assert.equal(result.status,'approved');
    assert.equal(result.history[0].approvedForm,undefined);
    const {history}=await one('SELECT history FROM workflow_requests WHERE id=$1',[request]);
    assert.deepEqual(history.map(h=>[h.version,h.approvedForm.amount]),[[1,100],[2,100]]);
    await pool.query(`INSERT INTO workflow_files(owner_id,request_id,filename,bytes,created_at)
      SELECT $1,CASE WHEN n=1 THEN $2::int END,n::text,'x',now()-CASE WHEN n=2 THEN interval '0' ELSE interval '8 days' END FROM generate_series(1,4) n`,[id,request]);
    await pool.query(`INSERT INTO attachments(kind,record_id,original_name,stored_name,mime_type,size,created_by,workflow_file_id)
      SELECT 'invoices',1,'sample',gen_random_uuid(),'text/plain',1,$1,id FROM workflow_files WHERE filename='3'`,[id]);
    assert.equal((await cleanWorkflowUploads(pool)).rowCount,1);
    assert.deepEqual((await pool.query('SELECT filename FROM workflow_files ORDER BY filename')).rows.map(r=>r.filename),['1','2','3']);
  });
  await t.test('多公司编号碰撞与投标、混合、筛选复核数量',async()=>{
    const branch=async code=>(await one('INSERT INTO branches(code,name) VALUES($1,$1) RETURNING id',[code])).id;
    const x=await branch('EAST'),y=await branch('WEST');
    const user={id,branchId:null,sectorIds:null,projectIds:null,permissions:['system.admin','business.read','project.write','contract.review','tender.review']};
    await pool.query("INSERT INTO projects(branch_id,number,name,created_by,updated_by) VALUES($1,'ｘ Ｍ－２','历史',$2,$2)",[y,id]);
    const project=await transaction(pool,db=>saveLedger(db,user,'projects',{name:'共享',branchIds:[x,y],sector:'示例板块三',customer:'客户',manager:'经理',startDate:'2025-09-12',status:'completed'},{autoNumber:true}));
    assert.equal(project.number,'XM-3');
    const tender=await one("INSERT INTO tender_projects(owner_id,responsible_id,name,status,branch_id) VALUES($1,$1,'投标','preparing',$2) RETURNING id",[a,x]);
    await pool.query("INSERT INTO tender_project_submissions(project_id,lot_ids,submitted_by) VALUES($1,'{1}',$2)",[tender.id,a]);
    const count=async filters=>(await readDashboard(pool,user,filters)).summary.reviewCount;
    assert.equal(await count(),1);
    await pool.query(`INSERT INTO contracts(project_id,number,name,type,signed_date,amount,status,created_by,updated_by)
      VALUES($1,'c','合同','upstream',current_date,100,'submitted',$2,$2)`,[project.id,a]);
    assert.equal(await count(),2);
    assert.equal(await count({projectId:String(project.id)}),1);
  });
  await t.test('共享出口正常登录、失败限流和管理员恢复',async()=>{
    const base=await serve(createApp({pool,attachmentDir:'/tmp'}));
    const login=async pwd=>(await fetch(base+'/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'auditadmin',password:pwd})})).status;
    for(let i=0;i<61;i++)assert.equal(await login(password),200);
    for(let i=0;i<8;i++)assert.equal(await login('wrong'),401);
    assert.equal(await login(password),429);
    const recover=(pw=password)=>recoverExpiredAdmin(pool,'auditadmin',pw,replacement,'TEST-1');
    assert.equal(await recover(),false);
    await pool.query("UPDATE users SET password_changed_at=now()-interval '31 days',password_never_expires=true WHERE id=$1",[id]);
    assert.equal(await recover(),false);
    await pool.query('UPDATE users SET password_never_expires=false WHERE id=$1',[id]);
    await pool.query("INSERT INTO user_roles(user_id,role) VALUES($1,'admin')",[a]);
    assert.equal(await recover(),false);
    await pool.query("DELETE FROM user_roles WHERE user_id=$1",[a]);
    assert.equal(await recover('incorrect'),false);
    assert.equal(await recover(),true);
    assert.equal((await one("SELECT count(*)::int n FROM audit_events WHERE action='admin.recovery'")).n,1);
    assert.equal((await one('SELECT count(*)::int n FROM sessions WHERE user_id=$1',[id])).n,0);
  });
});
