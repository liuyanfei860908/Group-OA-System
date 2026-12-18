import { HttpError } from './errors.js';
import { activeBranchIds, branchIds } from './branch-scope.js';

export async function directContacts(db,user,only=null) {
  const access=['group','branch'].map(kind=>user.chatAccess?.[kind]==='write');
  if (!access.some(Boolean)) return [];
  const allowed = activeBranchIds('u');
  const {rows}=await db.query(`SELECT 'direct'::text AS kind,u.id,u.name,
      COALESCE(organization.name,'集团') AS subtitle,u.avatar_jpeg IS NOT NULL AS "hasAvatar",
      EXISTS (SELECT 1 FROM sessions s WHERE s.user_id=u.id AND s.expires_at>now()
        AND s.chat_seen_at>now()-interval '90 seconds') AS online,
      t.id AS "threadId",incoming.unread,incoming.first::text AS "firstUnreadId",incoming.latest::text AS "latestUnreadId",true AS "canSend"
    FROM users u
    LEFT JOIN branches organization ON organization.id=u.organization_branch_id
    CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM user_roles WHERE user_id=u.id AND role='admin') AS admin) role
    LEFT JOIN chat_direct_threads t ON t.user_low=LEAST(u.id,$1) AND t.user_high=GREATEST(u.id,$1)
    LEFT JOIN chat_read_markers marker ON marker.user_id=$1 AND marker.kind='direct' AND marker.group_id=t.id
    CROSS JOIN LATERAL (
      SELECT count(*)::integer AS unread,min(m.id) AS first,max(m.id) AS latest FROM chat_messages m
      WHERE m.kind='direct' AND m.group_id=t.id AND m.author_id<>$1 AND m.id>COALESCE(marker.message_id,0)
    ) incoming
    WHERE u.id<>$1 AND u.active AND u.deleted_at IS NULL AND NOT u.must_change_password
      AND (${allowed} IS NULL OR cardinality(${allowed}) > 0)
      AND ($5::integer IS NULL OR u.id=$5)
      AND (
        ($3 AND COALESCE(u.chat_access->>'group',CASE WHEN role.admin THEN 'write' END)='write')
        OR ($4 AND COALESCE(u.chat_access->>'branch',CASE WHEN role.admin THEN 'write' END)='write'
          AND EXISTS (SELECT 1 FROM branches scope WHERE scope.active AND scope.deleted_at IS NULL
            AND ($2::integer[] IS NULL OR scope.id=ANY($2))
            AND (role.admin OR ${allowed} IS NULL OR scope.id=ANY(${allowed}))))
      ) ORDER BY (incoming.unread>0) DESC,u.name,u.id`,[user.id,branchIds(user),...access,only]);
  return rows;
}

export async function resolveDirectContact(db,user,peerId,create=false) {
  const [contact]=await directContacts(db,user,peerId);
  if (!contact) throw new HttpError(404,'联系人不存在或当前账号无权发起私聊。');
  let id=contact.threadId;
  if (create && id===null) {
    const pair=[Math.min(user.id,peerId),Math.max(user.id,peerId)];
    await db.query('INSERT INTO chat_direct_threads (user_low,user_high) VALUES ($1,$2) ON CONFLICT DO NOTHING',pair);
    const {rows:[thread]}=await db.query('SELECT id FROM chat_direct_threads WHERE user_low=$1 AND user_high=$2',pair);
    id=thread.id;
  }
  return {kind:'direct',id,peerId,canSend:true};
}

export async function checkDirectThread(db,user,threadId) {
  const {rows:[thread]}=await db.query(`SELECT CASE WHEN user_low=$2 THEN user_high ELSE user_low END AS "peerId"
    FROM chat_direct_threads WHERE id=$1 AND (user_low=$2 OR user_high=$2)`,[threadId,user.id]);
  if (!thread) throw new HttpError(404,'私聊不存在。');
  return resolveDirectContact(db,user,thread.peerId);
}
