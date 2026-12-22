import { effectiveScopes, permissionCatalog } from './agent-permissions.js';
import { workflowCatalog } from './workflow-definitions.js';
import { prepareMcp } from './mcp.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { HttpError } from './errors.js';
import { activeDirectoryAccount } from './organization-workflow.js';
import { activeBranchIds } from './branch-scope.js';

// Closed list of method + path pairs. New web endpoints never become CLI permissions implicitly.
export function agentScope(method, path) {
  if (method === 'GET') {
    if (['/agent/me', '/agent/uuid', '/options', '/dashboard', '/notifications', '/reviews/pending', '/reviews/history',
      '/workflows/catalog', '/workflows/inbox', '/workflows/messages', '/suppliers', '/supplier-catalog'].includes(path)
      || /^\/ledger\/(projects|contracts|changes|invoices|payments)(\/([1-9]\d*|reviewers))?$/.test(path)
      || /^\/workflows\/(applications\/[a-z][a-z0-9-]{0,62}|requests\/[1-9]\d*|ledger-options\/(projects|contracts|downstream-contracts|payment-types))$/.test(path)) return 'read';
  }
  if (method === 'POST') {
    if (['/contract-import/confirm', '/invoice-import/confirm', '/receipts'].includes(path)
      || /^\/ledger\/(projects|invoices|payments)$/.test(path)
      || /^\/ledger\/(contracts|changes|invoices|payments)\/[1-9]\d*\/submit$/.test(path)) return 'ledgerWrite';
    if (/^\/workflows\/(files|applications\/[a-z][a-z0-9-]{0,62})$/.test(path)) return 'workflowApply';
  }
  if (method === 'PUT' && /^\/ledger\/(projects|contracts|changes|invoices|payments)\/[1-9]\d*$/.test(path)) return 'ledgerWrite';
  return null;
}

export function mountAgentAccess(app, { pool, userColumns, passwordExpiry, sessionUser, digest, audit }) {
  app.use('/api', async (req, res, next) => {
    const header = req.get('Authorization');
    const mcp = req.path === '/mcp';
    if (!mcp && header === undefined) return next();
    if (mcp && !header) {
      res.set('WWW-Authenticate','Bearer realm="OA MCP"');
      throw new HttpError(401,'请提供 OA 智能体令牌。');
    }
    const token = /^Bearer (oa_[A-Za-z0-9_-]{43})$/i.exec(header)?.[1];
    if (!token || req.get('Cookie')) throw new HttpError(401, '请单独使用智能体令牌。');
    const { rows: [row] } = await pool.query(`SELECT ${userColumns}, ${activeBranchIds('u')} AS "allowedBranchIds",
      t.id AS "tokenId", t.label, t.scopes, t.ledger_write AS "ledgerWrite", t.workflow_apply AS "workflowApply", t.expires_at AS "expiresAt"
      FROM agent_tokens t JOIN users u ON u.id=t.user_id LEFT JOIN branches b ON b.id=u.branch_id
      WHERE t.token_hash=$1 AND t.revoked_at IS NULL AND t.expires_at>now()
        AND ${activeDirectoryAccount('u')} AND NOT u.must_change_password AND COALESCE(${passwordExpiry}>now(),true)`, [digest(token)]);
    if (!row || row.allowedBranchIds?.length === 0) throw new HttpError(401, '智能体令牌或账号已失效。');
    const user = sessionUser(row);
    user.agentTokenId = row.tokenId;
    if (row.scopes !== null) {
      row.grants = effectiveScopes(user,row.scopes);
      if (!row.grants.has('library.sensitive')) user.permissions = user.permissions.filter(p=>p!=='tender.sensitive');
    }
    if (mcp && !await prepareMcp(req,res,row,tool=>audit(pool,user,'agent.denied','agent_tokens',row.tokenId,{tool}))) return;
    // Granular tokens only enter business routes via the validated MCP registry.
    const scope = agentScope(req.method, req.path);
    const allowed = row.grants ? mcp || (req.method==='GET' && ['/agent/me','/agent/uuid'].includes(req.path)) :
      scope && (scope==='read' || row[scope]);
    if (!allowed) {
      await audit(pool, user, 'agent.denied', 'agent_tokens', row.tokenId, { method:req.method, scope });
      throw new HttpError(403, '智能体未获授权执行此操作。');
    }
    const used = await pool.query('UPDATE agent_tokens SET last_used_at=now() WHERE id=$1 AND revoked_at IS NULL AND expires_at>now()', [row.tokenId]);
    if (!used.rowCount) throw new HttpError(401, '智能体令牌已失效。');
    await audit(pool, user, 'agent.access', 'agent_tokens', row.tokenId, { method:req.method, path:req.path, ...(mcp && {tool:req.mcpTool,action:req.mcpAction}) });
    if (req.path === '/agent/uuid') return res.json({clientKey:randomUUID()});
    if (req.path === '/agent/me') {
      const { id, username, name, branchIds, sectorIds, projectIds, workflowAccess } = user;
      if (row.grants) return res.json({id,username,name,branchIds,sectorIds,projectIds,
        tokenId:row.tokenId,label:row.label,expiresAt:row.expiresAt,scopes:[...row.grants]});
      return res.json({ id, username, name, branchIds, sectorIds, projectIds, apply:workflowAccess?.apply ?? [],
        tokenId:row.tokenId, label:row.label, expiresAt:row.expiresAt, ledgerWrite:row.ledgerWrite,
        workflowApply:row.workflowApply, permissions:user.permissions.filter(key =>
          key === 'business.read' || (row.ledgerWrite && ['project.write','contract.write','finance.write'].includes(key))) });
    }
    if (row.grants) {
      user.agentScopes = [...row.grants];
      // The workflow engine checks the actual record and active node (including subflows).
      if (req.method!=='GET' && req.path.startsWith('/workflows/requests/')) {
        user.workflowAccess = Object.fromEntries(['apply','approve'].map(action=>[action,
          (user.workflowAccess?.[action] ?? []).filter(kind=>row.grants.has(action+':'+kind))]));
      }
    }
    req.user = user;
    next();
  });
}

export function mountAgentAdmin(app, { pool, transaction, identity, text, digest, audit, passwordExpiry, sessionUser, userColumns }) {
  const path = '/api/admin/agent-tokens';
  const eligible = `${activeDirectoryAccount('u')} AND NOT u.must_change_password AND COALESCE(${passwordExpiry}>now(),true)
    AND COALESCE(cardinality(${activeBranchIds('u')}),1)>0`;
  app.get(path, async (_req, res) => {
    const { rows:users } = await pool.query(`SELECT u.id,u.username,u.name FROM users u WHERE ${eligible} ORDER BY u.name,u.id`);
    const { rows:items } = await pool.query(`SELECT t.id,t.label,t.scopes,t.user_id AS "userId",u.username,u.name,
      t.ledger_write AS "ledgerWrite",t.workflow_apply AS "workflowApply",t.expires_at AS "expiresAt",
      t.last_used_at AS "lastUsedAt",t.revoked_at AS "revokedAt",t.expires_at<=now() AS expired,issuer.name AS issuer
      FROM agent_tokens t JOIN users u ON u.id=t.user_id JOIN users issuer ON issuer.id=t.created_by ORDER BY t.id DESC`);
    const labels = Object.fromEntries(permissionCatalog({permissions:[],chatAccess:{}},await workflowCatalog(pool))
      .map(item=>[item.key,item.title+' · '+item.label]));
    res.json({ users, items, labels });
  });
  async function catalog(db,userId,lock=false) {
    const { rows:[account] } = await db.query(`SELECT ${userColumns}, ${activeBranchIds('u')} AS "allowedBranchIds"
      FROM users u LEFT JOIN branches b ON b.id=u.branch_id WHERE u.id=$1 AND ${eligible} ${lock?'FOR SHARE OF u':''}`,[userId]);
    if (!account) throw new HttpError(400, '请选择已启用且已完成改密的有效账号。');
    return permissionCatalog(sessionUser(account),await workflowCatalog(db));
  }
  app.get(path+'/permissions/:id',async (req,res)=>{
    res.json({items:await catalog(pool,identity(req.params.id))});
  });
  app.post(path, async (req, res) => {
    const { days, scopes } = req.body ?? {};
    const label = text(req.body?.label, '令牌名称', 64);
    const userId = identity(req.body?.userId);
    if (!Number.isInteger(days) || days < 1 || days > 90) throw new HttpError(400,'请指定 1 至 90 天有效期。');
    if (!Array.isArray(scopes) || !scopes.length || scopes.length!==new Set(scopes).size ||
      'ledgerWrite' in req.body || 'workflowApply' in req.body)
      throw new HttpError(400,'请逐项选择令牌权限，至少选择一项。');
    const token = 'oa_' + randomBytes(32).toString('base64url');
    const item = await transaction(pool, async db => {
      const choices = await catalog(db,userId,true);
      const enabled = new Set(choices.filter(item=>item.enabled).map(item=>item.key));
      if (!scopes.every(key=>enabled.has(key))) throw new HttpError(403,'所选权限无效或超出账号当前权限，请刷新后重试。');
      const { rows:[created] } = await db.query(`INSERT INTO agent_tokens(user_id,label,token_hash,scopes,created_by,expires_at)
        VALUES($1,$2,$3,$4,$5,now()+$6::int*interval '24 hours') RETURNING id,expires_at AS "expiresAt"`,
        [userId,label,digest(token),scopes,req.user.id,days]);
      await audit(db,req.user,'agent.issue','agent_tokens',created.id,{userId,label,days,scopes});
      return created;
    });
    res.status(201).json({ ...item, token });
  });
  app.delete(path+'/:id/record', async (req,res) => {
    const id = identity(req.params.id);
    await transaction(pool, async db => {
      const { rows:[item] } = await db.query(`DELETE FROM agent_tokens WHERE id=$1 AND revoked_at IS NOT NULL
        RETURNING user_id AS "userId",label,revoked_at AS "revokedAt"`,[id]);
      if (!item) {
        const existing = await db.query('SELECT 1 FROM agent_tokens WHERE id=$1',[id]);
        if (!existing.rowCount) throw new HttpError(404,'令牌记录不存在。');
        throw new HttpError(409,'请先撤销令牌，再删除记录。');
      }
      await audit(db,req.user,'agent.delete','agent_tokens',id,item);
    });
    res.json({ok:true});
  });
  app.delete(path+'/:id', async (req,res) => {
    const id = identity(req.params.id);
    await transaction(pool, async db => {
      const { rows:[item] } = await db.query('UPDATE agent_tokens SET revoked_at=now() WHERE id=$1 AND revoked_at IS NULL RETURNING user_id AS "userId",label',[id]);
      if (!item) throw new HttpError(404,'令牌不存在或已撤销。');
      await audit(db,req.user,'agent.revoke','agent_tokens',id,item);
    });
    res.json({ok:true});
  });
}
