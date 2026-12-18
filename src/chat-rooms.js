import { HttpError } from './errors.js';
import { iceServers, members, sdp } from './chat-calls.js';
import { checkDirectThread } from './chat-direct.js';

const roomId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const active = "state IN ('joined','invited') AND seen_at > now()-interval '80 seconds'";
const ownerPresent = `r.kind<>'project' AND r.expires_at>now() AND EXISTS (
  SELECT 1 FROM chat_room_members owner WHERE owner.room_id=r.id AND owner.user_id=r.creator_id AND ${active})`;

function integer(value) {
  return Number.isInteger(value) && value > 0 && value <= 2147483647;
}

function invitees(value) {
  if (!Array.isArray(value) || !value.length || value.length>3 ||
      value.some(id=>!integer(id)) || new Set(value).size!==value.length) {
    throw new HttpError(400,'请选择一到三位群成员。');
  }
  return value;
}

function signalPayload(value) {
  const { type, description, candidates } = value ?? {};
  if (['offer','answer'].includes(type)) return {type,description:sdp(description)};
  if (type!=='ice' || !Array.isArray(candidates) || !candidates.length || candidates.length>20) {
    throw new HttpError(400,'无效的通话信令。');
  }
  return {type,candidates:candidates.map(item=>{
    const {candidate,sdpMid,sdpMLineIndex} = item ?? {};
    if (typeof candidate!=='string' || !candidate.startsWith('candidate:') || candidate.length>1200 ||
        typeof sdpMid!=='string' || sdpMid.length>40 ||
        !Number.isInteger(sdpMLineIndex) || sdpMLineIndex<0 || sdpMLineIndex>4) {
      throw new HttpError(400,'无效的网络候选地址。');
    }
    return {candidate,sdpMid,sdpMLineIndex};
  })};
}

export function mountChatRooms(app,{pool,transaction,resolveGroup}) {
  const checkScope=(db,req,room)=>room.kind==='direct' ? checkDirectThread(db,req.user,room.group_id) : resolveGroup(db,{
    user:req.user,params:{kind:room.kind,id:String(room.group_id)},
  },true);

  async function loadRoom(db,req,{lock=false}={}) {
    const id=req.params.roomId;
    if (!roomId.test(id)) throw new HttpError(404,'通话已结束。');
    const {rows:[room]}=await db.query(`SELECT r.*,m.state FROM chat_rooms r
      JOIN chat_room_members m ON m.room_id=r.id AND m.user_id=$2 AND ${active}
      WHERE r.id=$1 AND ${ownerPresent} ${lock ? 'FOR UPDATE OF r' : ''}`,[id,req.user.id]);
    if (!room) throw new HttpError(404,'通话已结束。');
    await checkScope(db,req,room);
    return room;
  }

  async function addMembers(db,req,room,ids) {
    if (room.kind==='direct') {
      const {peerId}=await checkDirectThread(db,req.user,room.group_id);
      if (ids.length!==1 || ids[0]!==peerId) throw new HttpError(403,'仅可邀请当前私聊联系人。');
    } else {
      const available=await Promise.all(ids.map(async id=>(await members(db,room.kind,room.group_id,req.user.id,{only:id})).length));
      if (available.some(count=>!count)) throw new HttpError(404,'有成员已退出群聊或当前无法接听。');
    }
    const {rows:[{count}]}=await db.query(`SELECT count(*)::integer AS count FROM chat_room_members
      WHERE room_id=$1 AND ${active} AND NOT(user_id=ANY($2))`,[room.id,ids]);
    if (count+ids.length>4) throw new HttpError(409,'每场视频通话最多 4 位成员。');
    const conflicts=await db.query(`SELECT 1 FROM chat_room_members m
      JOIN chat_rooms r ON r.id=m.room_id WHERE m.user_id=ANY($1)
        AND r.id<>$2 AND ${active} AND ${ownerPresent}
      UNION ALL
      SELECT 1 FROM chat_calls WHERE (caller_id=ANY($1) OR callee_id=ANY($1))
        AND kind<>'project' AND expires_at>now() LIMIT 1`,[ids,room.id]);
    if (conflicts.rowCount) throw new HttpError(409,'有成员正在其他通话中。');
    await db.query(`INSERT INTO chat_room_members (room_id,user_id,state)
      SELECT $1,v,'invited' FROM unnest($2::integer[]) v
      ON CONFLICT (room_id,user_id) DO UPDATE SET state='invited',seen_at=now()
      WHERE chat_room_members.state='left' OR (chat_room_members.state='invited' AND chat_room_members.seen_at<=now()-interval '80 seconds')`,[room.id,ids]);
  }

  app.get('/api/chat/rooms',async (req,res)=>{
    if (!Object.values(req.user.chatAccess ?? {}).includes('write')) return res.json({invitation:null});
    const {rows:[invite]}=await pool.query(`SELECT r.id,r.kind,r.group_id,r.group_call AS "groupCall",r.audio_only AS "audioOnly",
      u.name AS "name" FROM chat_room_members m JOIN chat_rooms r ON r.id=m.room_id
      JOIN users u ON u.id=r.creator_id
      WHERE m.user_id=$1 AND m.state='invited' AND ${active} AND ${ownerPresent}
      ORDER BY m.seen_at DESC LIMIT 1`,[req.user.id]);
    if (!invite) return res.json({invitation:null});
    try { await checkScope(pool,req,invite); }
    catch(error) {
      if ([403,404].includes(error.status)) return res.json({invitation:null});
      throw error;
    }
    res.json({invitation:invite});
  });

  app.post('/api/chat/:kind/:id/rooms',async (req,res)=>{
    const { id, users, audioOnly }=req.body ?? {};
    const ids=invitees(users);
    if (typeof id!=='string' || !roomId.test(id)) throw new HttpError(400,'无效的通话编号。');
    await transaction(pool,async db=>{
      const scope=await resolveGroup(db,req,true,true);
      await db.query('SELECT pg_advisory_xact_lock(68104112)');
      await db.query(`DELETE FROM chat_rooms r WHERE NOT (${ownerPresent})`);
      const busy=await db.query(`SELECT 1 FROM chat_rooms r JOIN chat_room_members m ON m.room_id=r.id
        WHERE m.user_id=$1 AND r.id<>$2 AND ${active} AND ${ownerPresent}`,[req.user.id,id]);
      if (busy.rowCount) throw new HttpError(409,'你正在其他通话中。');
      const {rows:[room]}=await db.query(`INSERT INTO chat_rooms (id,kind,group_id,creator_id,group_call,audio_only)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING *`,[id,scope.kind,scope.id,req.user.id,ids.length>1,audioOnly===true]);
      if (!room) {
        const existing=await db.query('SELECT 1 FROM chat_rooms WHERE id=$1 AND creator_id=$2',[id,req.user.id]);
        if (!existing.rowCount) throw new HttpError(409,'此通话编号已被使用。');
        return;
      }
      await db.query("INSERT INTO chat_room_members (room_id,user_id,state) VALUES ($1,$2,'joined')",[id,req.user.id]);
      await addMembers(db,req,room,ids);
    });
    res.status(201).json({id});
  });

  app.get('/api/chat/rooms/:roomId',async (req,res)=>{
    const room=await loadRoom(pool,req);
    if (req.query.heartbeat==='1' && room.state==='joined') {
      await pool.query(`UPDATE chat_room_members SET seen_at=now() WHERE room_id=$1 AND user_id=$2
        AND state='joined' AND seen_at<now()-interval '10 seconds'`,[room.id,req.user.id]);
    }
    const cursor=typeof req.query.after==='string' && /^\\d{1,10}$/.test(req.query.after) &&
      Number(req.query.after)<=2147483647 ? Number(req.query.after) : 0;
    const [people,signal]=await Promise.all([
      pool.query(`SELECT m.user_id AS id,u.name,m.state FROM chat_room_members m JOIN users u ON u.id=m.user_id
        WHERE m.room_id=$1 AND ${active} ORDER BY state DESC,user_id`,[room.id]),
      room.state==='joined' ? pool.query(`SELECT s.id,s.sender_id AS "senderId",s.payload FROM chat_room_signals s
        JOIN chat_room_members m ON m.room_id=s.room_id AND m.user_id=s.sender_id AND m.state='joined'
        WHERE s.room_id=$1 AND s.recipient_id=$2 AND s.id>$3 ORDER BY s.id LIMIT 100`,[room.id,req.user.id,cursor]) : {rows:[]},
    ]);
    res.json({ state:room.state,groupCall:room.group_call,people:people.rows,signals:signal.rows,
      ...(req.query.config==='1' && room.state==='joined' ? {iceServers:iceServers(req.user.id)} : {}) });
  });

  app.put('/api/chat/rooms/:roomId',async (req,res)=>{
    const {action,users}=req.body ?? {};
    if (!['join','leave','invite'].includes(action)) throw new HttpError(400,'无效的通话操作。');
    await transaction(pool,async db=>{
      if (action==='invite') await db.query('SELECT pg_advisory_xact_lock(68104112)');
      const room=await loadRoom(db,req,{lock:true});
      const owner=room.creator_id===req.user.id;
      if (action==='leave') {
        if (owner) await db.query('DELETE FROM chat_rooms WHERE id=$1',[room.id]);
        else {
          await db.query("UPDATE chat_room_members SET state='left' WHERE room_id=$1 AND user_id=$2",[room.id,req.user.id]);
          await db.query('DELETE FROM chat_room_signals WHERE room_id=$1 AND (sender_id=$2 OR recipient_id=$2)',[room.id,req.user.id]);
        }
      } else if (action==='join') {
        if (room.state!=='invited') throw new HttpError(409,'此来电已在其他窗口接听。');
        await db.query("UPDATE chat_room_members SET state='joined',seen_at=now() WHERE room_id=$1 AND user_id=$2",[room.id,req.user.id]);
      } else {
        if (!owner || !room.group_call) throw new HttpError(403,'仅群视频发起人可以邀请更多成员。');
        await addMembers(db,req,room,invitees(users));
      }
    });
    res.json({ok:true});
  });

  app.post('/api/chat/rooms/:roomId/signals',async (req,res)=>{
    const {recipientId,payload}=req.body ?? {};
    if (!integer(recipientId) || recipientId===req.user.id) throw new HttpError(400,'请选择通话成员。');
    const value=signalPayload(payload);
    await transaction(pool,async db=>{
      const room=await loadRoom(db,req,{lock:true});
      const {rows:[peer]}=await db.query(`SELECT state FROM chat_room_members WHERE room_id=$1 AND user_id=$2 AND ${active}`,
        [room.id,recipientId]);
      if (room.state!=='joined' || peer?.state!=='joined') throw new HttpError(409,'对方已退出通话。');
      const {rows:[{count}]}=await db.query(`SELECT count(*)::integer AS count FROM chat_room_signals
        WHERE room_id=$1 AND sender_id=$2 AND recipient_id=$3`,[room.id,req.user.id,recipientId]);
      if (count>=40) throw new HttpError(429,'通话信令过多，请重新发起通话。');
      await db.query('INSERT INTO chat_room_signals (room_id,sender_id,recipient_id,payload) VALUES ($1,$2,$3,$4)',
        [room.id,req.user.id,recipientId,value]);
    });
    res.status(201).json({ok:true});
  });
}
