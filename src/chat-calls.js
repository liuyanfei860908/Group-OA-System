import { createHmac } from 'node:crypto';
import { activeBranchIds } from './branch-scope.js';
import { HttpError } from './errors.js';

const active = `expires_at > now() AND (answer IS NULL OR
  (caller_seen > now() - interval '95 seconds' AND callee_seen > now() - interval '95 seconds'))`;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function iceServers(userId) {
  const stun = process.env.CHAT_STUN_URL ?? 'stun:stun.cloudflare.com:3478,stun:stun.cloudflare.com:443';
  const stunUrls = stun.split(',').map(url=>url.trim()).filter(Boolean);
  const servers = stunUrls.length ? [{ urls:stunUrls }] : [];
  const urls = process.env.CHAT_TURN_URLS?.split(',').map(url => url.trim()).filter(Boolean);
  const secret = process.env.CHAT_TURN_SECRET;
  if (urls?.length && secret) {
    const username = Math.floor(Date.now() / 1000 + 3600) + ':' + userId;
    servers.push({ urls, username, credential: createHmac('sha1', secret).update(username).digest('base64') });
  }
  return servers;
}

export function sdp(value) {
  if (typeof value !== 'string' || !value.startsWith('v=0\r\n') ||
      value.length > 32768 || value.includes('\0') || !value.isWellFormed()) {
    throw new HttpError(400, '视频通话连接信息无效。');
  }
  return value;
}

export async function members(db, kind, groupId, excludeId, { only = null, search = '', includeReaders = false } = {}) {
  const allowed = activeBranchIds('u');
  const { rows } = await db.query(`SELECT u.id,u.name${includeReaders ? ',u.username' : ''} FROM users u
    CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id=u.id AND role='admin') AS admin) role
    WHERE u.active AND u.deleted_at IS NULL AND NOT u.must_change_password AND u.id<>$3
      AND (${allowed} IS NULL OR cardinality(${allowed}) > 0)
      AND COALESCE(u.chat_access->>$1,CASE WHEN role.admin THEN 'write' END)=ANY($6::text[])
      AND (role.admin OR ${allowed} IS NULL OR $1='group' OR ($1='branch' AND $2=ANY(${allowed})))
      AND ($4::integer IS NULL OR u.id=$4)
      AND ($5='' OR strpos(lower(u.name),lower($5))>0 OR strpos(lower(u.username),lower($5))>0)
    ORDER BY u.name,u.id LIMIT $7`, [kind, groupId, excludeId, only, search,
    includeReaders ? ['read', 'write'] : ['write'], includeReaders ? 20 : 100]);
  return rows;
}

async function checkParticipants(db, resolveGroup, req, call) {
  const { kind, group_id: id } = call;
  try {
    await resolveGroup(db, { user:req.user, params:{ kind, id:String(id) } }, true);
  } catch (error) {
    if ([403,404].includes(error.status)) return false;
    throw error;
  }
  const other = call.caller_id === req.user.id ? call.callee_id : call.caller_id;
  return (await members(db, kind, id, req.user.id, { only:other })).length > 0;
}

export function mountChatCalls(app, { pool, transaction, resolveGroup }) {
  app.get('/api/chat/:kind/:id/call-members', async (req,res) => {
    const {kind,id} = await resolveGroup(pool,req,true);
    const search = typeof req.query.q === 'string' ? req.query.q.trim().slice(0,80) : '';
    res.json({ members:await members(pool,kind,id,req.user.id,{search}), iceServers:iceServers(req.user.id) });
  });

  app.get('/api/chat/calls', async (req,res) => {
    if (!Object.values(req.user.chatAccess ?? {}).includes('write')) return res.json({ call:null });
    const { rows:[call] } = await pool.query(`SELECT c.*,caller.name AS caller_name,callee.name AS callee_name
      FROM chat_calls c JOIN users caller ON c.caller_id=caller.id JOIN users callee ON c.callee_id=callee.id
      WHERE (caller_id=$1 OR callee_id=$1) AND c.kind<>'project' AND ${active} ORDER BY expires_at DESC LIMIT 1`, [req.user.id]);
    if (!call || !await checkParticipants(pool,resolveGroup,req,call)) return res.json({ call:null });
    const outgoing = req.user.id === call.caller_id;
    if (req.query.current === call.id) {
      await pool.query(`UPDATE chat_calls SET ${outgoing ? 'caller_seen' : 'callee_seen'}=now() WHERE id=$1`,[call.id]);
    }
    res.json({ call:{
      id:call.id, outgoing, name:outgoing ? call.callee_name : call.caller_name,
      offer:!outgoing && !call.answer ? call.offer : undefined,
      answer:outgoing ? call.answer : undefined, accepted:!!call.answer,
    } });
  });

  app.post('/api/chat/:kind/:id/calls', async (req,res) => {
    const { calleeId, callId, offer: value } = req.body ?? {};
    if (!Number.isInteger(calleeId) || calleeId < 1 || calleeId > 2147483647 ||
        typeof callId !== 'string' || !uuid.test(callId)) throw new HttpError(400,'请选择群成员。');
    const offer = sdp(value);
    await transaction(pool,async db => {
      const { kind,id } = await resolveGroup(db,req,true);
      await db.query('SELECT pg_advisory_xact_lock(68104111,$1),pg_advisory_xact_lock(68104111,$2)',
        [Math.min(req.user.id,calleeId),Math.max(req.user.id,calleeId)]);
      if (!(await members(db,kind,id,req.user.id,{only:calleeId})).length) throw new HttpError(404,'此成员当前无法接听。');
      await db.query(`DELETE FROM chat_calls WHERE NOT (${active})`);
      const { rows:[busy] } = await db.query(`SELECT id,caller_id,callee_id,kind,group_id FROM chat_calls
        WHERE (caller_id=ANY($1) OR callee_id=ANY($1)) AND kind<>'project' AND ${active} LIMIT 1`,[[req.user.id,calleeId]]);
      if (busy?.id === callId && busy.caller_id === req.user.id && busy.callee_id === calleeId &&
          busy.kind === kind && busy.group_id === id) return;
      if (busy) throw new HttpError(409,'你或对方正在通话，请稍后再试。');
      await db.query('INSERT INTO chat_calls (id,kind,group_id,caller_id,callee_id,offer) VALUES ($1,$2,$3,$4,$5,$6)',
        [callId,kind,id,req.user.id,calleeId,offer]);
    });
    res.status(201).json({ id:callId });
  });

  app.get('/api/chat/calls/:callId/connection',async (req,res) => {
    if (!uuid.test(req.params.callId)) throw new HttpError(404,'来电已结束。');
    const { rows:[call] } = await pool.query(`SELECT * FROM chat_calls WHERE id=$1 AND callee_id=$2
      AND answer IS NULL AND ${active}`,[req.params.callId,req.user.id]);
    if (!call || !await checkParticipants(pool,resolveGroup,req,call)) throw new HttpError(404,'来电已结束。');
    res.json({ iceServers:iceServers(req.user.id) });
  });

  app.put('/api/chat/calls/:callId',async (req,res) => {
    const { callId } = req.params;
    const { action, answer: value } = req.body ?? {};
    if (!uuid.test(callId) || !['accept','end'].includes(action)) throw new HttpError(400,'无效通话操作。');
    if (action==='end') {
      await pool.query('DELETE FROM chat_calls WHERE id=$1 AND (caller_id=$2 OR callee_id=$2)',[callId,req.user.id]);
      return res.json({ ok:true });
    }
    const answer=sdp(value);
    await transaction(pool,async db => {
      const { rows:[call] } = await db.query(`SELECT * FROM chat_calls WHERE id=$1 AND callee_id=$2 AND ${active} FOR UPDATE`,[callId,req.user.id]);
      if (!call || !await checkParticipants(db,resolveGroup,req,call)) throw new HttpError(404,'来电已结束。');
      if (call.answer && call.answer!==answer) throw new HttpError(409,'此来电已在其他窗口接听。');
      if (!call.answer) {
        await db.query(`UPDATE chat_calls SET answer=$2,callee_seen=now(),expires_at=now()+interval '12 hours' WHERE id=$1`,[callId,answer]);
      }
    });
    res.json({ ok:true });
  });
}
