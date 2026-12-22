import multer from 'multer';
import { basename } from 'node:path';
import { HttpError } from './errors.js';
import { sendAvatar } from './avatar.js';
import { branchIds } from './branch-scope.js';
import { sendOrganizationAvatar } from './organization-avatar.js';
import { members, mountChatCalls } from './chat-calls.js';
import { mountChatRooms } from './chat-rooms.js';
import { directContacts, resolveDirectContact } from './chat-direct.js';

const pageSize = 40;
const upload=multer({storage:multer.memoryStorage(),limits:{files:1,fileSize:20*1024*1024,fields:5,fieldSize:16384,parts:7}}).single('file');
const voiceFormats=[
  ['audio/webm', '1a45dfa3',0,'webm'],['audio/ogg','4f676753',0,'ogg'],
  ['audio/mp4','66747970',4,'m4a'],['audio/wav','57415645',8,'wav'],
];
const lockNamespaces = { group: 68104100, branch: 68104101, direct: 68104103 };
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const branchScope = 'b.active AND b.deleted_at IS NULL AND ($1::integer[] IS NULL OR b.id = ANY($1))';
const branches = `FROM branches b WHERE ${branchScope}`;
const messageColumns = `m.id::text AS id, m.author_id AS "authorId", m.author_name AS "authorName",
  m.body, m.created_at AS "createdAt", (author.avatar_jpeg IS NOT NULL AND author.deleted_at IS NULL) AS "authorHasAvatar",
  CASE WHEN attachment.message_id IS NOT NULL THEN json_build_object(
    'kind',attachment.media_kind,'name',attachment.filename,'size',octet_length(attachment.document),'durationMs',attachment.duration_ms
  ) END AS attachment,
  CASE WHEN r.id IS NOT NULL THEN json_build_object(
    'id', r.id::text, 'authorName', r.author_name, 'body', r.body
  ) END AS reply`;
const messageJoins = `JOIN users author ON author.id = m.author_id
  LEFT JOIN chat_messages r ON r.kind = m.kind AND r.group_id = m.group_id AND r.id = m.reply_to
  LEFT JOIN chat_attachments attachment ON (attachment.kind,attachment.group_id,attachment.message_id)=(m.kind,m.group_id,m.id)`;

function canRead(mode) {
  return mode === 'read' || mode === 'write';
}

function messageId(value) {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value) || BigInt(value) > 9223372036854775807n) {
    throw new HttpError(400, '无效消息编号。');
  }
  return value;
}

async function resolveGroup(db, req, sending = false, create = false) {
  const { kind, id: rawId } = req.params;
  if (kind === 'project') throw new HttpError(404, '工作群不存在。');
  const id = /^[0-9]{1,10}$/.test(rawId) ? Number(rawId) : -1;
  if (!Object.hasOwn(lockNamespaces, kind) || id > 2147483647 || (kind === 'group' ? id !== 0 : id < 1)) {
    throw new HttpError(400, '无效工作群编号。');
  }
  if (kind==='direct') return resolveDirectContact(db,req.user,id,create);
  const mode = req.user.chatAccess?.[kind];
  const canSend = mode === 'write';
  if (!canRead(mode) || (sending && !canSend)) throw new HttpError(403, '没有执行此操作的权限。');
  if (kind === 'branch') {
    const { rowCount } = await db.query(`SELECT 1 ${branches} AND b.id = $2`, [branchIds(req.user), id]);
    if (!rowCount) throw new HttpError(404, '工作群不存在。');
  }
  return { kind, id, canSend };
}

function receiveMedia(req,res,next) {
  if (!req.is('multipart/form-data')) return next();
  upload(req,res,error=>next(error ? new HttpError(error.code==='LIMIT_FILE_SIZE'?413:400,'请选择一份 20 MB 以内的文件。') : undefined));
}

function attachmentData(file,kind) {
  if (!file?.buffer.length) throw new HttpError(400,'请选择要发送的文件。');
  if (kind==='voice') {
    const type=voiceFormats.find(([,signature,offset])=>file.buffer.subarray(offset,offset+signature.length/2).equals(Buffer.from(signature,'hex')));
    if (!type) throw new HttpError(415,'无法播放这份语音，请重新录制。');
    return {kind,name:'语音消息.'+type[3],mime:type[0]};
  }
  if (kind!=='file') throw new HttpError(400,'无效消息类型。');
  const raw=file.originalname;
  const decoded=Buffer.from(raw,'latin1').toString('utf8');
  const name=basename(/^[\x00-\xff]+$/.test(raw) && !decoded.includes('\ufffd') ? decoded : raw)
    .replace(/[\p{Cc}]/gu,'').slice(0,180).toWellFormed();
  return {kind,name:name || '附件',mime:'application/octet-stream'};
}

export function mountChat(app, { pool, transaction, workNotices }) {
  mountChatCalls(app, { pool, transaction, resolveGroup });
  mountChatRooms(app, { pool, transaction, resolveGroup });

  app.put('/api/chat/preferences',async (req,res) => {
    const {chatSendKey} = req.body ?? {};
    if (!['enter','space','space-enter'].includes(chatSendKey)) throw new HttpError(400,'请选择有效的发送快捷键。');
    await pool.query('UPDATE users SET chat_send_key=$2 WHERE id=$1',[req.user.id,chatSendKey]);
    res.json({chatSendKey});
  });
  app.get(['/api/chat/groups', '/api/chat/unread'], async (req, res) => {
    // Android 1.0.5 reads the combined launcher count from this existing endpoint.
    const countOnly = req.path === '/api/chat/unread';
    const pending = countOnly
      ? (await workNotices(pool, req.user)).reduce((sum, item) => sum + item.count, 0)
      : 0;
    const { id, chatAccess = {} } = req.user;
    const access = [chatAccess.group, chatAccess.branch].map(canRead);
    if (!access.some(Boolean)) return res.json(countOnly ? { unread: pending } : { groups: [], unread: 0, latestUnreadId: null });
    if (!countOnly) await pool.query(`UPDATE sessions SET chat_seen_at=now() WHERE token_hash=$1 AND expires_at>now()
      AND (chat_seen_at IS NULL OR chat_seen_at<now()-interval '30 seconds')`,[req.sessionHash]);

    const groupsPromise = pool.query(`WITH accessible_groups AS (
      SELECT 'group'::text AS kind, 0 AS id, name || '工作群' AS name, '全集团'::text AS subtitle,
        CASE WHEN avatar_preset IS NOT NULL THEN avatar_revision END AS "avatarRevision"
      FROM group_organization
      WHERE $2::boolean
      UNION ALL
      SELECT 'branch', b.id, b.name, b.code, CASE WHEN b.avatar_preset IS NOT NULL THEN b.avatar_revision END ${branches} AND $3::boolean
    )
    SELECT g.*, incoming.unread, incoming.first::text AS "firstUnreadId", incoming.latest::text AS "latestUnreadId"
    FROM accessible_groups g
    LEFT JOIN chat_read_markers r ON r.user_id = $4 AND r.kind = g.kind AND r.group_id = g.id
    CROSS JOIN LATERAL (
      SELECT count(*)::integer AS unread,min(m.id) AS first,max(m.id) AS latest FROM chat_messages m
      WHERE m.kind = g.kind AND m.group_id = g.id
        AND m.id > COALESCE(r.message_id, 0) AND m.author_id <> $4
    ) incoming
    ORDER BY (g.kind = 'group') DESC, g.name, g.id`,
    [branchIds(req.user), ...access, id]);
    const [{rows}, direct] = await Promise.all([groupsPromise,directContacts(pool,req.user)]);
    let latest=0n;
    const groups = rows.map(group=>{
      const {latestUnreadId}=group;
      if (latestUnreadId && BigInt(latestUnreadId)>latest) latest=BigInt(latestUnreadId);
      return { ...group, canSend:chatAccess[group.kind] === 'write' };
    });
    const contacts = direct.map(({threadId,...contact})=>{
      const {latestUnreadId}=contact;
      if (latestUnreadId && BigInt(latestUnreadId)>latest) latest=BigInt(latestUnreadId);
      return contact;
    });
    const unread = [...groups,...contacts].reduce((total, group) => total+group.unread,0);
    if (countOnly) return res.json({ unread: unread + pending });
    res.json({groups, ...(contacts.length ? {contacts} : {}), unread, latestUnreadId:latest ? String(latest) : null});
  });

  app.get('/api/chat/:kind/:id/avatar', async (req, res) => {
    if (req.params.kind !== 'branch') throw new HttpError(404, '暂无头像。');
    const { id } = await resolveGroup(pool, req);
    const { rows: [branch] } = await pool.query('SELECT avatar_preset FROM branches WHERE id = $1 AND active AND deleted_at IS NULL', [id]);
    await sendOrganizationAvatar(res, branch?.avatar_preset);
  });

  app.get('/api/chat/:kind/:id/mention-members', async (req, res) => {
    if (req.params.kind === 'direct') throw new HttpError(404, '仅工作群支持选择成员。');
    const { kind, id } = await resolveGroup(pool, req, true);
    const search = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
    res.json({ members: await members(pool, kind, id, req.user.id, { search, includeReaders: true }) });
  });

  app.get('/api/chat/:kind/:id/messages', async (req, res) => {
    const { kind, id, canSend } = await resolveGroup(pool, req);
    const { before, after, from } = req.query;
    if ([before,after,from].filter(value=>value!==undefined).length>1) throw new HttpError(400, '每次只能使用一个消息游标。');
    const selected=before ?? after ?? from;
    const cursor=selected===undefined ? null : messageId(selected);
    const newer=after!==undefined || from!==undefined;
    const comparison=from!==undefined ? '>=' : newer ? '>' : '<';
    const { rows } = await pool.query(`SELECT ${messageColumns}
      FROM chat_messages m ${messageJoins}
      WHERE m.kind = $1 AND m.group_id = $2 AND ($3::bigint IS NULL OR m.id ${comparison} $3)
      ORDER BY m.id ${newer ? 'ASC' : 'DESC'} LIMIT $4`, [kind, id, cursor, pageSize + 1]);
    const items = rows.slice(0, pageSize);
    const hasOlder=from!==undefined ? (await pool.query(`SELECT EXISTS (SELECT 1 FROM chat_messages
      WHERE kind=$1 AND group_id=$2 AND id<$3) AS exists`,[kind,id,cursor])).rows[0].exists : undefined;
    res.json({ items: newer ? items : items.reverse(), hasMore: rows.length > pageSize, canSend, ...(from!==undefined ? {hasOlder} : {}) });
  });

  app.post('/api/chat/:kind/:id/messages',async (req,_res,next)=>{
    req.chatGroup=await resolveGroup(pool,req,true);
    next();
  },receiveMedia,async (req,res)=>{
    const {kind}=req.chatGroup;
    const {body:caption,replyTo,clientId,mediaKind,durationMs}=req.body ?? {};
    const attachment=req.file || req.is('multipart/form-data') ? attachmentData(req.file,mediaKind) : null;
    const fallback=attachment?.kind==='voice' ? '[语音消息]' : attachment ? '[文件] '+attachment.name : '';
    const body=attachment && (caption==null || typeof caption==='string' && !caption.trim()) ? fallback : caption;
    if (typeof body !== 'string' || !body.trim() || !body.isWellFormed() || body.includes('\0') || [...body].length > 2000) {
      throw new HttpError(400, '消息不能为空且最多为 2000 个字符。');
    }
    if (typeof clientId !== 'string' || !uuidPattern.test(clientId)) throw new HttpError(400, '无效消息发送编号。');
    const reply = replyTo == null || replyTo==='' ? null : messageId(replyTo);

    const { item, replay } = await transaction(pool, async db => {
      const {id}=kind==='direct' ? await resolveGroup(db,req,true,true) : req.chatGroup;
      // Assign message IDs in commit order within the same group.
      await db.query('SELECT pg_advisory_xact_lock($1, $2)', [lockNamespaces[kind], id]);
      const { rows: [existing] } = await db.query(`SELECT ${messageColumns}
        FROM chat_messages m ${messageJoins}
        WHERE m.kind = $1 AND m.group_id = $2 AND m.author_id = $3 AND m.client_id = $4`,
      [kind, id, req.user.id, clientId]);
      if (existing) return { item: existing, replay: true };

      const { rows:[saved] } = await db.query(`INSERT INTO chat_messages (kind, group_id, author_id, author_name, body, reply_to, client_id)
        SELECT $1, $2, $3, $4, $5, $6, $7
        WHERE $6::bigint IS NULL OR EXISTS (
          SELECT 1 FROM chat_messages WHERE kind = $1 AND group_id = $2 AND id = $6
        )
        RETURNING id`,[kind,id,req.user.id,req.user.name,body,reply,clientId]);
      if (!saved) throw new HttpError(400,'回复的消息不在当前会话中。');
      if (attachment) {
        const duration = attachment.kind==='voice' && /^\d{1,5}$/.test(durationMs) && Number(durationMs)<=60000 ? Number(durationMs) : null;
        await db.query(`INSERT INTO chat_attachments
          (kind,group_id,message_id,media_kind,filename,mime_type,document,duration_ms) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [kind,id,saved.id,attachment.kind,attachment.name,attachment.mime,req.file.buffer,duration]);
      }
      const {rows:[item]}=await db.query(`SELECT ${messageColumns} FROM chat_messages m ${messageJoins}
        WHERE m.kind=$1 AND m.group_id=$2 AND m.id=$3`,[kind,id,saved.id]);
      return {item,replay:false};
    });
    res.status(replay ? 200 : 201).json({ item });
  });

  app.get('/api/chat/:kind/:id/attachments/:messageId',async (req,res)=>{
    const {kind,id}=await resolveGroup(pool,req);
    const {rows:[file]}=await pool.query(`SELECT filename,mime_type,media_kind,document FROM chat_attachments
      WHERE kind=$1 AND group_id=$2 AND message_id=$3`,[kind,id,messageId(req.params.messageId)]);
    if (!file) throw new HttpError(404,'消息原件不存在。');
    res.attachment(file.filename);
    if (file.media_kind==='voice' && req.query.play==='1') res.set('Content-Disposition','inline');
    res.type(file.mime_type).send(file.document);
  });

  app.get('/api/chat/:kind/:id/avatars/:authorId', async (req, res) => {
    const { kind, id, peerId } = await resolveGroup(pool, req);
    const authorId = Number(req.params.authorId);
    if (!/^[1-9]\d{0,9}$/.test(req.params.authorId) || authorId > 2147483647) throw new HttpError(404, '暂无头像。');
    const { rows: [author] } = await pool.query(`SELECT u.avatar_jpeg FROM users u WHERE u.id = $3 AND u.deleted_at IS NULL
      AND (u.id=$4 OR EXISTS (SELECT 1 FROM chat_messages WHERE kind = $1 AND group_id = $2 AND author_id = u.id))`, [kind, id, authorId, peerId ?? null]);
    sendAvatar(res, author?.avatar_jpeg);
  });

  app.put('/api/chat/:kind/:id/read', async (req, res) => {
    const { kind, id } = await resolveGroup(pool, req);
    const cursor = messageId(req.body?.messageId);
    const { rowCount } = await pool.query(`INSERT INTO chat_read_markers (user_id, kind, group_id, message_id)
      SELECT $1, kind, group_id, id FROM chat_messages WHERE kind = $2 AND group_id = $3 AND id = $4
      ON CONFLICT (user_id, kind, group_id) DO UPDATE SET message_id = GREATEST(
        chat_read_markers.message_id, EXCLUDED.message_id
      )`, [req.user.id, kind, id, cursor]);
    if (!rowCount) throw new HttpError(404, '消息不存在。');
    res.json({ ok: true });
  });
}
