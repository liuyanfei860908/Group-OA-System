import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { initializeDatabase, bootstrapAdmin } from '../src/platform.js';
import { createApp } from '../src/server.js';

test('独立测试库：单浏览器和单 App 会话、扫码、顶替通知及并发', {skip:process.env.PGDATABASE !== 'oa_session_test', timeout:30000}, async t => {
  const pool = new pg.Pool();
  t.after(() => pool.end());
  assert.equal((await pool.query("SELECT to_regclass('public.users') AS existing")).rows[0].existing, null);
  await initializeDatabase(pool);
  const username = 'sessiontest';
  const passwd = () => 'Aa9!' + randomBytes(12).toString('hex');
  let password = passwd();
  await bootstrapAdmin(pool,{username,password});
  const app=createApp({pool,attachmentDir:'/tmp'});
  const server=app.listen(0,'127.0.0.1');
  await new Promise(r=>server.once('listening',r));
  t.after(()=>{app.emit('shutdown');server.close();server.closeAllConnections();});
  const base='http://127.0.0.1:'+server.address().port+'/api';
  function device(agent) {
    let cookie='';
    return async (path,body,status=200) => {
      const response=await fetch(base+path,{method:body?'POST':'GET',
        headers:{cookie,'User-Agent':agent,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
      assert.equal(response.status,status,path);
      for(const raw of response.headers.getSetCookie()) {
        if(raw.startsWith('oa_session=') || raw.startsWith('oa_qr_login=') && !cookie) cookie=raw.split(';')[0];
      }
      return path.endsWith('/events') ? response : response.json();
    };
  }
  const desktop=device('Desktop'), mobile=device('Mozilla/5.0 Android Mobile');
  const app1=device('Mobile MoumouAndroid/7'), app2=device('Mobile MoumouAndroid/8');
  const login=d=>d('/login',{username,password});
  const replaced=async d=>assert.equal((await d('/me',null,401)).code,'SESSION_REPLACED');
  await login(desktop);
  const next=passwd();
  await desktop('/password',{currentPassword:password,newPassword:next});
  password=next;
  await login(app1);
  await desktop('/me');
  const stream=await desktop('/workflows/catalog/events');
  await mobile('/login',{username,password:'wrong'},401);
  await desktop('/me');
  await login(mobile);
  assert.match(await stream.text(),/event: session-replaced/);
  await replaced(desktop);
  await app1('/me');
  await login(app2);
  await replaced(app1);
  await mobile('/me');
  const qr=device('Desktop');
  const {id}=await qr('/login/qr',{},201);
  await app2('/login/qr/approve',{id});
  await qr('/login/qr/redeem',{id});
  await replaced(mobile);
  await qr('/me');
  await app2('/me');
  await pool.query('UPDATE sessions SET client_type=NULL WHERE expires_at>now()');
  await qr('/me');
  await app2('/me');
  const a=device('Desktop'), b=device('Mobile');
  await Promise.all([login(a),login(b)]);
  await replaced(qr);
  await app2('/me');
  assert.deepEqual((await pool.query("SELECT client_type FROM sessions WHERE expires_at>now() ORDER BY client_type")).rows.map(x=>x.client_type),['app','browser']);
  await app2('/logout',{});
  assert.equal((await app2('/me',null,401)).code,undefined);
});
