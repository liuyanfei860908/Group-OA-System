import multer from 'multer';
import { basename, extname } from 'node:path';
import { activeBranchIds, branchIds, hasBranch } from './branch-scope.js';
import { HttpError } from './errors.js';

const statuses = {
  planned: '拟投标', preparing: '标书编制中', submitted: '已投标', opened: '已开标',
  won: '已中标', lost: '未中标', withdrawn: '已放弃',
};
const columns = `p.id, p.name, p.status,p.tender_number AS "tenderNumber",p.tenderer,p.tenderer_id AS "tendererId",
  p.default_maker_id AS "defaultMakerId",default_maker.name AS "defaultMakerName",p.deadline_at AS "deadlineAt",p.opening_at AS "openingAt", COALESCE(platform.label, p.platform) AS platform, COALESCE(computer.label, p.computer) AS computer,
  p.platform_id AS "platformId", p.computer_id AS "computerId", p.opening_date::text AS "openingDate",
  p.responsible_id AS "responsibleId", u.name AS "responsibleName", p.owner_id AS "ownerId", owner.name AS "ownerName",
  p.branch_id AS "branchId", b.name AS "branchName", p.revision`;
const source = `tender_projects p JOIN users u ON u.id = p.responsible_id
  JOIN users owner ON owner.id = p.owner_id LEFT JOIN users default_maker ON default_maker.id=p.default_maker_id LEFT JOIN branches b ON b.id = p.branch_id
  LEFT JOIN data_dictionaries platform ON platform.id = p.platform_id
  LEFT JOIN data_dictionaries computer ON computer.id = p.computer_id`;
const reviewSource = `LEFT JOIN LATERAL (
    SELECT count(*)::int AS total, count(*) FILTER (WHERE review_status='approved') AS approved,
      bool_or(review_status IN ('approved','returned')) AS reviewed, bool_or(review_status='returned') AS returned
    FROM tender_lots WHERE project_id=p.id
  ) lot_state ON true
  LEFT JOIN LATERAL (
    SELECT id, status, revision, is_deletion FROM tender_project_submissions WHERE project_id=p.id ORDER BY id DESC LIMIT 1
  ) latest ON true
  LEFT JOIN LATERAL (
    SELECT status FROM tender_project_submissions WHERE project_id=p.id AND NOT is_deletion ORDER BY id DESC LIMIT 1
  ) last_review ON true`;
const reviewColumns = `lot_state.total AS "lotCount",
  CASE WHEN latest.status='submitted' THEN jsonb_build_object('id',latest.id,'revision',latest.revision,'isDeletion',latest.is_deletion) END AS "pendingReview",
  COALESCE(lot_state.reviewed,false) OR EXISTS (SELECT FROM tender_project_submissions
    WHERE project_id=p.id AND NOT is_deletion AND status IN ('approved','returned')) AS "requiresDeletionReview",
  CASE WHEN latest.status='submitted' THEN CASE WHEN latest.is_deletion THEN 'deletion_pending' ELSE 'submitted' END
       WHEN latest.is_deletion AND latest.status='returned' THEN 'deletion_returned'
       WHEN lot_state.total>0 AND lot_state.approved=lot_state.total THEN 'approved'
       WHEN last_review.status='withdrawn' THEN 'withdrawn'
       WHEN lot_state.returned OR last_review.status='returned' THEN 'returned'
       WHEN lot_state.approved>0 THEN 'partial'
       ELSE 'draft' END AS "reviewStatus"`;
const dictionaryFields = [
  ['platform', 'tender_platforms', '投标平台'],
  ['computer', 'tender_computers', '投标电脑'],
  ['tenderer', 'contractors', '招标人'],
];
const staffRoles = {
  tender_project: ['admin', 'tender', 'tender_project'],
  tender_maker: ['admin', 'tender', 'tender_maker'],
};
const projectActorBranches = activeBranchIds('actor');
const actorCanUseProjectBranch = `EXISTS (SELECT FROM users actor WHERE actor.id=$2
  AND (${projectActorBranches} IS NULL OR p.branch_id=ANY(${projectActorBranches})))`;
const staffBranches = activeBranchIds('u');
export const projectScope = `p.deleted_at IS NULL AND ($1::boolean OR ($2 IN (p.owner_id,p.responsible_id)
  AND (p.branch_id IS NULL OR ${actorCanUseProjectBranch})))`;
export const projectActor = user => [user.permissions.includes('system.admin'), user.id];

export async function readTenderProject(db, user, id, lock = false) {
  const { rows: [item] } = await db.query(`SELECT ${columns} FROM ${source} WHERE ${projectScope} AND p.id = $3` + (lock ? ' FOR SHARE OF p' : ''),
    [...projectActor(user), id]);
  if (!item) throw new HttpError(404, '投标立项不存在或当前账号无权查看。');
  return item;
}

export function tenderId(value, label, status = 400) {
  const digits = String(value);
  if (!/^[1-9]\d{0,9}$/.test(digits) || Number(digits) > 2147483647) throw new HttpError(status, label);
  return Number(digits);
}

export function tenderPagination(value) {
  const page = Number(value ?? 1);
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000000) throw new HttpError(400, '无效页码。');
  const size = 25;
  return { parameters: [size + 1, (page - 1) * size], result: rows => ({ page, hasMore: rows.length > size, items: rows.slice(0, size) }) };
}

function openingDate(value) {
  if (value === '' || value == null) return null;
  const date = new Date(typeof value === 'string' ? value : NaN);
  if (typeof value !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value) ||
      Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new HttpError(400, '请选择有效的开标日期。');
  return value;
}

const staffScope = `u.active AND u.deleted_at IS NULL AND ($1::boolean OR ${staffBranches} && $2::integer[])
  AND (${staffBranches} IS NULL OR cardinality(${staffBranches})>0)`;
const staffSource = 'users u LEFT JOIN branches b ON b.id = u.branch_id';

async function dictionaryValue(db, body, original, [field, category, label]) {
  const previous = { id: original?.[field + 'Id'] ?? null, label: original?.[field] ?? '' };
  const selected = body[field + 'Id'];
  if (selected === undefined) {
    if (body[field] === undefined || body[field] === previous.label) return previous;
    throw new HttpError(400, '请从数据字典选择' + label + '。');
  }
  if (selected === 'legacy' && previous.id === null && previous.label) return previous;
  if (selected === null || selected === '') return { id: null, label: '' };
  const id = tenderId(selected, '请选择有效的' + label + '。');
  const { rows: [entry] } = await db.query(`SELECT id, label FROM data_dictionaries
    WHERE id = $1 AND category = $2 AND deleted_at IS NULL AND (active OR id = $3) FOR SHARE`, [id, category, previous.id]);
  if (!entry) throw new HttpError(400, '请选择已启用的' + label + '。');
  return entry;
}

const reviews = { draft: '草稿', submitted: '待审批', returned: '已退回', approved: '已通过' };
const bondStates = { none: '无需保证金', pending: '待办理', paid: '已办理', refunded: '已退回', forfeited: '已扣除' };
const results = { pending: '待定', won: '已中标', lost: '未中标', withdrawn: '已放弃', cancelled: '流标' };
const lotColumns = `l.id, l.project_id AS "projectId", l.name,l.number,l.maker_id AS "makerOverrideId",COALESCE(l.maker_id,lp.default_maker_id) AS "makerId", maker.name AS "makerName",
  l.deadline_at AS "deadlineOverrideAt",l.opening_at AS "openingOverrideAt",
  COALESCE(l.deadline_at,lp.deadline_at) AS "deadlineAt",COALESCE(l.opening_at,lp.opening_at) AS "openingAt",
  l.platform_id AS "platformId",lf.label AS platform,l.bond_deadline_at AS "bondDeadlineAt", l.bond_required AS "bondRequired",l.bond_proof_required AS "bondProofRequired",
  l.computer_id AS "computerId",lc.label AS computer,l.bond_method AS "bondMethod", l.bond_amount AS "bondAmount", l.bond_terms AS "bondTerms", l.bond_status AS "bondStatus", l.bond_evidence AS "bondEvidence",
  l.receipt, l.result, l.result_notes AS "resultNotes", l.review_status AS "reviewStatus", l.review_note AS "reviewNote",
  COALESCE((SELECT jsonb_agg(jsonb_build_object('id',f.id,'kind',f.kind,'name',f.filename) ORDER BY f.id)
    FROM tender_lot_files f WHERE f.lot_id=l.id),'[]') AS files, l.submitted_by AS "submittedBy", l.revision`;
const lotSource = `tender_lots l JOIN tender_projects lp ON lp.id=l.project_id
  LEFT JOIN users maker ON maker.id=COALESCE(l.maker_id,lp.default_maker_id)
  LEFT JOIN data_dictionaries lf ON lf.id=l.platform_id LEFT JOIN data_dictionaries lc ON lc.id=l.computer_id`;
const reviewActor = user => [user.permissions.includes('system.admin'), branchIds(user), user.id];
const reviewerBranchScope = '($1::boolean OR $2::integer[] IS NULL OR p.branch_id=ANY($2))';
const reviewerScope = `p.deleted_at IS NULL AND ${reviewerBranchScope} AND $3<>s.submitted_by`;
const makerScope = `p.deleted_at IS NULL AND ($1::boolean OR
  (COALESCE(l.maker_id,p.default_maker_id)=$2 AND ${actorCanUseProjectBranch}))`;

export async function assertApprovedLot(db, user, lotId, lock = false) {
  if (!user.permissions.includes('tender.write')) throw new HttpError(403,'当前账号未获标书制作权限。');
  const id = tenderId(lotId, '请选择已通过审批的标段。');
  const { rows: [item] } = await db.query(`SELECT l.id, l.name,l.number,l.project_id AS "projectId",COALESCE(l.maker_id,p.default_maker_id) AS "makerId",
    p.tender_number AS "tenderNumber",p.tenderer,COALESCE(l.platform_id,p.platform_id) AS "platformId",
    COALESCE(l.computer_id,p.computer_id) AS "computerId",
    COALESCE((SELECT label FROM data_dictionaries WHERE id=COALESCE(l.platform_id,p.platform_id)),p.platform) AS platform,
    COALESCE((SELECT label FROM data_dictionaries WHERE id=COALESCE(l.computer_id,p.computer_id)),p.computer) AS computer,
    p.branch_id AS "branchId", p.name AS "projectName",p.revision AS "projectRevision",(SELECT name FROM branches WHERE id=p.branch_id) AS "branchName",COALESCE(l.deadline_at,p.deadline_at) AS "deadlineAt",COALESCE(l.opening_at,p.opening_at) AS "openingAt",l.bond_deadline_at AS "bondDeadlineAt",l.revision
    FROM tender_lots l JOIN tender_projects p ON p.id=l.project_id
    WHERE ${makerScope} AND l.id=$3 AND l.review_status='approved'` + (lock ? ' FOR SHARE OF p,l' : ''), [...projectActor(user), id]);
  if (!item) throw new HttpError(403, '仅可为已通过审批且分配给本人的标段制作标书。');
  return item;
}

function checkRevision(value, revision) {
  if (tenderId(value, '请刷新页面后重试。') !== revision) throw new HttpError(409, '记录已更新，请刷新页面后重试。');
}

function timestamp(value, label) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/.test(value) ||
      !Number.isFinite(Date.parse(value))) throw new HttpError(400, '请选择有效的' + label + '。');
  openingDate(value.slice(0, 10));
  return new Date(value).toISOString();
}

const iso = value => value instanceof Date ? value.toISOString() : value ?? null;
function checkSchedule(deadline, opening) {
  if (deadline && opening && Date.parse(deadline)>Date.parse(opening)) throw new HttpError(400,'投标截止时间不能晚于开标时间。');
}
function optionalId(value, label) {
  return value == null || value === '' ? null : tenderId(value,label);
}

function amount(value) {
  if (value == null || value === '') return null;
  if (!/^\d{1,14}(\.\d{1,2})?$/.test(String(value))) throw new HttpError(400, '保证金金额最多保留两位小数。');
  const [whole, decimal = ''] = String(value).split('.');
  return String(BigInt(whole)) + '.' + decimal.padEnd(2, '0');
}

async function recordLot(db, audit, user, project, id, action, note = '') {
  const { rows: [event] } = await db.query(`INSERT INTO tender_lot_history
    (lot_id,revision,action,actor_id,actor_name,note,snapshot)
    SELECT l.id,l.revision,$2,$3,$4,$5,jsonb_build_object('lot',to_jsonb(l),'project',to_jsonb(p),
      'files', ARRAY(SELECT f.id FROM tender_lot_files f WHERE f.lot_id=l.id ORDER BY f.id))
    FROM tender_lots l JOIN tender_projects p ON p.id=l.project_id WHERE l.id=$1 RETURNING revision`,
  [id, action, user.id, user.name, note]);
  await audit(db, user, 'tender-lot.' + action, 'tender-lots', id, { projectId: project.id, revision: event.revision, note }, project.branchId);
}

async function activeStaff(db, user, branchId, id, role) {
  const { rowCount } = await db.query(`SELECT u.id FROM ${staffSource} WHERE ${staffScope} AND u.id=$3
    AND (${staffBranches} IS NULL OR $4::int IS NULL OR $4=ANY(${staffBranches}))
    AND EXISTS (SELECT FROM user_roles r WHERE r.user_id=u.id AND r.role=ANY($5::text[])) FOR SHARE OF u`,
  [branchIds(user) === null, branchIds(user), id, branchId,staffRoles[role]]);
  if (!rowCount) throw new HttpError(400, role === 'tender_project' ?
    '请选择在权限范围内且具有投标立项权限的负责人。' : '请选择在权限范围内且具有标书制作权限的制作员。');
}

async function lockProject(db, user, projectId) {
  await db.query('SELECT id FROM tender_projects WHERE id=$1 FOR UPDATE', [projectId]);
  return readTenderProject(db, user, projectId);
}

export async function tenderReviewNotice(db,user) {
  if (!user.permissions.includes('tender.review')) return null;
  const {rows:[notice]}=await db.query(`SELECT 'tenders' AS category,count(*)::integer AS count,max(s.submitted_at) AS latest
    FROM ${submissionSource} WHERE ${reviewerScope} AND s.status='submitted'`,reviewActor(user));
  return notice;
}

export function tenderReviewInbox(user, completed) {
  if (!user.permissions.includes('tender.review')) return { sql:'', values:[] };
  const title = "CASE WHEN s.is_deletion THEN '删除立项 · ' || p.name ELSE p.name END";
  const sql = completed
    ? `SELECT 'tenders' AS kind,s.id AS id,p.id AS record_id,p.tender_number AS number,${title} AS title,
        p.name AS project_name,b.name AS branch_name,NULL::numeric AS amount,s.decided_at AS occurred_at,
        s.status AS result,s.reason,false AS available FROM ${submissionSource}
        WHERE ${reviewerBranchScope} AND s.decided_by=$3 AND s.status IN ('approved','returned')`
    : `SELECT 'tenders' AS kind,s.id,s.submitted_at AS updated_at,p.tender_number AS number,${title} AS title,
        p.name AS project_name,b.name AS branch_name,NULL::numeric AS amount FROM ${submissionSource}
        WHERE ${reviewerScope} AND s.status='submitted'`;
  return { sql,values:reviewActor(user) };
}

export function mountTenderProjects(app, { pool, transaction, audit, text, permit }) {
  const base = '/api/tenders';
  const projectWrite = (req, _res, next) => { permit(req.user, 'tender.project'); next(); };
  const make = (req, _res, next) => { permit(req.user, 'tender.write'); next(); };
  const viewOptions = (req, _res, next) => {
    if (!req.user.permissions.includes('tender.write')) permit(req.user,'tender.project');
    next();
  };
  const review = (req, _res, next) => { permit(req.user, 'tender.review'); next(); };
  app.get(base + '/projects/options', viewOptions, async (req, res) => {
    const { rows: items } = await pool.query(`SELECT p.id, p.name FROM tender_projects p WHERE ${projectScope} ORDER BY p.name, p.id`, projectActor(req.user));
    res.json({ items });
  });
  app.get(base + '/lots/options', make, async (req, res) => {
    const { rows: items } = await pool.query(`SELECT l.id,p.id AS "projectId",p.name || ' · ' || l.name AS label
      FROM tender_lots l JOIN tender_projects p ON p.id=l.project_id
      WHERE ${makerScope} AND l.review_status='approved' ORDER BY p.name,l.name,l.id`, projectActor(req.user));
    res.json({ items });
  });
  app.get(base + '/lots/dashboard', make, async (req, res) => {
    const { rows: items } = await pool.query(`SELECT l.id,p.id AS "projectId",p.name || ' · ' || l.name AS label,
      COALESCE(l.deadline_at,p.deadline_at) AS deadline,l.result,d.id AS draft,
      jsonb_array_length(d.analysis->'items') AS clauses,
      (SELECT count(*)::int FROM jsonb_array_elements(d.analysis->'items') item WHERE item->>'type'='disqualification'
        AND position('['||(item->>'id')||']' in d.content)=0) AS risks,
      (SELECT count(*)::int FROM jsonb_array_elements(d.analysis->'items') item WHERE item->>'required'='true'
        AND NOT EXISTS(SELECT 1 FROM tender_materials m WHERE m.draft_id=d.id AND m.item_key=item->>'key' AND m.confirmed AND m.confirmed_branch_id=p.branch_id)) AS missing, d.content<>'' AS written,
      (SELECT count(*) FROM tender_materials m WHERE m.draft_id=d.id AND m.confirmed AND m.confirmed_branch_id=p.branch_id AND EXISTS
      (SELECT FROM jsonb_array_elements(d.analysis->'items') i WHERE i->>'key'=m.item_key))::int AS confirmed,
      EXISTS(SELECT FROM tender_archives a WHERE a.draft_id=d.id AND a.revision=d.revision) AS archived
      FROM tender_lots l JOIN tender_projects p ON p.id=l.project_id LEFT JOIN tender_drafts d ON d.lot_id=l.id
      WHERE ${makerScope} AND l.review_status='approved' ORDER BY p.name,l.name,l.id`, projectActor(req.user));
    res.json({ items });
  });
  app.get(base + '/projects/staff', viewOptions, async (req, res) => {
    const [{ rows: items }, { rows: dictionaries }, { rows: branches }] = await Promise.all([
      pool.query(`SELECT u.id, u.name, b.name AS "branchName",u.branch_id AS "branchId",${staffBranches} AS "branchIds",organization.name AS "organizationName",
        ARRAY(SELECT role FROM user_roles WHERE user_id=u.id) AS roles FROM ${staffSource}
        LEFT JOIN branches organization ON organization.id=u.organization_branch_id
        WHERE ${staffScope} AND EXISTS (SELECT FROM user_roles r WHERE r.user_id=u.id AND
          r.role=ANY($3::text[])) ORDER BY organization.name NULLS FIRST,u.name,u.id`,
        [branchIds(req.user) === null,branchIds(req.user),[...new Set(Object.values(staffRoles).flat())]]),
      pool.query(`SELECT id,category,label FROM data_dictionaries WHERE active AND deleted_at IS NULL AND category=ANY($1::text[])
        ORDER BY sort_order,id`, [dictionaryFields.map(([, category]) => category)]),
      pool.query('SELECT id,name FROM branches WHERE active AND deleted_at IS NULL AND ($1::integer[] IS NULL OR id=ANY($1)) ORDER BY name,id', [branchIds(req.user)]),
    ]);
    const options = Object.fromEntries(dictionaryFields.map(([field, category]) =>
      [field, dictionaries.filter(item => item.category === category).map(({ id, label }) => ({ id, label }))]));
    res.json({ items: items.map(person => ({ ...person,
      canLead: person.roles.some(role => staffRoles.tender_project.includes(role)),
      canMake: person.roles.some(role => staffRoles.tender_maker.includes(role)),
    })), statuses, options, branches });
  });
  app.get(base + '/projects', projectWrite, async (req, res) => {
    const paging = tenderPagination(req.query.page);
    const { rows } = await pool.query(`SELECT ${columns}, ${reviewColumns} FROM ${source} ${reviewSource}
      WHERE ${projectScope} ORDER BY p.id DESC LIMIT $3 OFFSET $4`, [...projectActor(req.user), ...paging.parameters]);
    res.json({ ...paging.result(rows), statuses });
  });
  app.param('tenderProjectId', (_req, _res, next, value) => {
    tenderId(value, '投标立项不存在。', 404);
    next();
  });
  app.get(base + '/projects/:tenderProjectId', projectWrite, async (req, res) => {
    const {rows:[project]}=await pool.query(`SELECT ${columns}, ${reviewColumns} FROM ${source} ${reviewSource}
      WHERE ${projectScope} AND p.id=$3`,[...projectActor(req.user),req.params.tenderProjectId]);
    if (!project) throw new HttpError(404,'投标立项不存在或当前账号无权查看。');
    const { rows: lots } = await pool.query(`SELECT ${lotColumns} FROM ${lotSource} WHERE l.project_id=$1 ORDER BY l.id`, [project.id]);
    const { rows: submissions } = await pool.query(`SELECT ${submissionColumns} FROM ${submissionSource} WHERE p.id=$1 ORDER BY s.id DESC`, [project.id]);
    res.json({ ...project, lots, submissions, reviews, bondStates, results });
  });
  async function saveProject(req, res) {
    const body = req.body ?? {};
    const id = req.params.tenderProjectId;
    const responsible = tenderId(body.responsibleId, '请选择投标负责人。');
    const projectName = text(body.name, '项目名称', 160);
    if (!Object.hasOwn(statuses, body.status)) throw new HttpError(400, '请选择有效的投标状态。');
    const saved = await transaction(pool, async db => {
      const original = id ? await lockProject(db, req.user, id) : null;
      if (original) {
        checkRevision(body.revision, original.revision);
        await requireNoPending(db,id);
      }
      const branch = body.branchId === undefined ? original?.branchId ?? req.user.branchId : tenderId(body.branchId, '请选择投标单位。');
      if (!hasBranch(req.user, branch)) throw new HttpError(403, '无权使用所选投标单位。');
      if (branch !== original?.branchId && branch != null) {
        const result = await db.query('SELECT id FROM branches WHERE id=$1 AND active AND deleted_at IS NULL FOR SHARE', [branch]);
        if (!result.rowCount) throw new HttpError(400, '请选择在用投标单位。');
      }
      if (original?.responsibleId !== responsible || branch !== original?.branchId) await activeStaff(db,req.user,branch,responsible,'tender_project');
      const platform = await dictionaryValue(db, body, original, dictionaryFields[0]);
      const computer = await dictionaryValue(db, body, original, dictionaryFields[1]);
      const opensOn = body.openingDate === undefined ? original?.openingDate ?? null : openingDate(body.openingDate);
      const tenderNumber = text(body.tenderNumber ?? original?.tenderNumber,'招标编号',160,true);
      const tenderer = await dictionaryValue(db, body, original, dictionaryFields[2]);
      const maker = optionalId(body.defaultMakerId === undefined ? original?.defaultMakerId : body.defaultMakerId,'请选择默认制作员。');
      if (maker && (maker !== original?.defaultMakerId || branch !== original?.branchId)) await activeStaff(db,req.user,branch,maker,'tender_maker');
      const deadline = body.deadlineAt === undefined ? iso(original?.deadlineAt) : timestamp(body.deadlineAt,'默认投标截止时间');
      const opening = body.openingAt === undefined ? iso(original?.openingAt) : timestamp(body.openingAt,'默认开标时间');
      checkSchedule(deadline,opening);
      const values = [projectName,body.status,responsible,platform.label,computer.label,opensOn,platform.id,computer.id,branch,
        tenderNumber,tenderer.label,maker,deadline,opening,tenderer.id];
      const sharedChanged = original && (original.name !== projectName || original.responsibleId !== responsible || original.branchId !== branch ||
        original.tenderNumber !== tenderNumber || original.tenderer !== tenderer.label || original.tendererId !== tenderer.id || original.openingDate !== opensOn);
      const defaultsChanged = original && [original.defaultMakerId!==maker,iso(original.deadlineAt)!==deadline,
        iso(original.openingAt)!==opening,original.platformId!==platform.id || original.platform!==platform.label,
        original.computerId!==computer.id || original.computer!==computer.label];
      const changed = original && (sharedChanged || defaultsChanged.some(Boolean));
      if (changed && original.branchId !== branch) {
        const { rows } = await db.query('SELECT DISTINCT maker_id FROM tender_lots WHERE project_id=$1 AND maker_id IS NOT NULL',[id]);
        for (const lot of rows) await activeStaff(db,req.user,branch,lot.maker_id,'tender_maker');
      }
      const { rows: [project] } = id ? await db.query(`UPDATE tender_projects SET name=$1,status=$2,responsible_id=$3,
        platform=$4,computer=$5,opening_date=$6,platform_id=$7,computer_id=$8,branch_id=$9,tender_number=$10,tenderer=$11,
        default_maker_id=$12,deadline_at=$13,opening_at=$14,tenderer_id=$15,revision=revision+1 WHERE id=$16 RETURNING id,revision`, [...values,id])
        : await db.query(`INSERT INTO tender_projects (name,status,responsible_id,platform,computer,opening_date,platform_id,computer_id,branch_id,
          tender_number,tenderer,default_maker_id,deadline_at,opening_at,tenderer_id,owner_id)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id,revision`, [...values,req.user.id]);
      if (changed) {
        const invalid = await db.query(`SELECT FROM tender_lots WHERE project_id=$1 AND
          COALESCE(deadline_at,$2::timestamptz)>COALESCE(opening_at,$3::timestamptz) LIMIT 1`,[id,deadline,opening]);
        if (invalid.rowCount) throw new HttpError(400,'项目默认时间与已有标段的截止或开标时间冲突。');
        const { rows } = await db.query(`UPDATE tender_lots SET review_status='draft',submitted_by=NULL,review_note='',revision=revision+1
          WHERE project_id=$1 AND ($2 OR ($3 AND maker_id IS NULL) OR ($4 AND deadline_at IS NULL) OR ($5 AND opening_at IS NULL)
          OR ($6 AND platform_id IS NULL) OR ($7 AND computer_id IS NULL)) RETURNING id`, [id,sharedChanged,...defaultsChanged]);
        for (const lot of rows) await recordLot(db,audit,req.user,{ id,branchId:branch },lot.id,'amend','项目基础信息已变更');
      }
      if (!id && body.singleLot) {
        if (typeof body.singleLot !== 'object' || Array.isArray(body.singleLot)) throw new HttpError(400,'请填写有效的默认标包信息。');
        const fullProject=await readTenderProject(db,req.user,project.id);
        await persistLot(db,req.user,fullProject,null,{...body.singleLot,name:body.singleLot.name || '默认标包'});
        project.revision++;
      }
      await audit(db,req.user,id ? 'tender-project.update' : 'tender-project.create','tender-projects',project.id,
        { revision:project.revision,status:body.status,responsibleId:responsible },branch);
      return project;
    });
    res.status(id ? 200 : 201).json(saved);
  }
  app.post(base + '/projects',projectWrite,saveProject);
  app.put(base + '/projects/:tenderProjectId',projectWrite,saveProject);
  for (const method of ['delete','post']) {
    const reviewDeletion=method==='post';
    app[method](base+'/projects/:tenderProjectId'+(reviewDeletion?'/deletion-requests':''),projectWrite,async (req,res)=>{
      const id=req.params.tenderProjectId;
      const result=await transaction(pool,async db=>{
        const project=await lockProject(db,req.user,id);
        checkRevision(req.body?.revision,project.revision);
        const {rows:[state]}=await db.query(`SELECT ${reviewColumns} FROM tender_projects p ${reviewSource} WHERE p.id=$1`,[id]);
        if (state.pendingReview) throw new HttpError(409,'请先撤回或完成当前复核。');
        if (!reviewDeletion) {
          if (state.requiresDeletionReview) throw new HttpError(409,'该立项已经复核，请提交删除复核请求。');
          await deleteProject(db,audit,req.user,project);
          return {ok:true};
        }
        if (!state.requiresDeletionReview) throw new HttpError(409,'该立项尚未复核，可直接删除。');
        await requireReviewer(db,req.user,project.branchId);
        const reason=text(req.body?.reason,'删除原因',2000,true);
        const {rows:[request]}=await db.query(`INSERT INTO tender_project_submissions
          (project_id,lot_ids,submitted_by,is_deletion,request_reason)
          VALUES ($1,ARRAY(SELECT id FROM tender_lots WHERE project_id=$1 ORDER BY id),$2,true,$3) RETURNING id,revision`,[id,req.user.id,reason]);
        await db.query('UPDATE tender_projects SET revision=revision+1 WHERE id=$1',[id]);
        await audit(db,req.user,'tender-project.delete-request','tender-projects',id,{submissionId:request.id,reason},project.branchId);
        return request;
      });
      res.status(reviewDeletion?201:200).json(result);
    });
  }
  app.param('lotId', (_req, _res, next, value) => { tenderId(value,'标段不存在。',404); next(); });
  async function lotProject(db, user, id) {
    const { rows: [lot] } = await db.query('SELECT project_id FROM tender_lots WHERE id=$1', [id]);
    if (!lot) throw new HttpError(404,'标段不存在。');
    return lockProject(db,user,lot.project_id);
  }
  async function readLot(db, id) {
    const { rows: [lot] } = await db.query(`SELECT ${lotColumns} FROM ${lotSource} WHERE l.id=$1`,[id]);
    return lot;
  }
  async function saveLot(req,res) {
    const id = req.params.lotId;
    const body = req.body ?? {};
    const item = await transaction(pool, async db => {
      const project = id ? await lotProject(db,req.user,id) : await lockProject(db,req.user,req.params.tenderProjectId);
      return persistLot(db,req.user,project,id,body);
    });
    res.status(id ? 200 : 201).json(item);
  }
  async function persistLot(db,user,project,id,body) {
      await requireNoPending(db,project.id);
      const original = id ? await readLot(db,id) : null;
      if (original) checkRevision(body.revision,original.revision);
      if (original?.reviewStatus === 'submitted') throw new HttpError(409,'请先撤回本次审批，再修改标段。');
      const name = text(body.name,'标段名称',160);
      const number = text(body.number ?? original?.number,'标包编号',120,true);
      const maker = optionalId(body.makerId === undefined ? original?.makerOverrideId : body.makerId,'请选择标书制作员。');
      if (maker && maker !== original?.makerOverrideId) await activeStaff(db,user,project.branchId,maker,'tender_maker');
      const opens = body.openingAt === undefined ? iso(original?.openingOverrideAt) : timestamp(body.openingAt,'开标时间');
      const deadline = body.deadlineAt === undefined ? iso(original?.deadlineOverrideAt) : timestamp(body.deadlineAt,'投标截止时间');
      checkSchedule(deadline || project.deadlineAt,opens || project.openingAt);
      const required = body.bondRequired ?? original?.bondRequired ?? false;
      if (typeof required !== 'boolean') throw new HttpError(400,'请选择是否需要投标保证金。');
      const proofRequired = required && (body.bondProofRequired ?? original?.bondProofRequired ?? false);
      if (typeof proofRequired !== 'boolean') throw new HttpError(400,'请选择是否需随标附保证金凭证。');
      const bondAmount = required ? amount(body.bondAmount === undefined ? original?.bondAmount : body.bondAmount) : null;
      const terms = required ? text(body.bondTerms ?? original?.bondTerms,'保证金要求',2000,true) : '';
      const method = required ? text(body.bondMethod ?? original?.bondMethod,'保证金缴纳形式',160,true) : '';
      const computer = await dictionaryValue(db,body,original,dictionaryFields[1]);
      const platform = await dictionaryValue(db,body,original,dictionaryFields[0]);
      const bondDeadline = required ? (body.bondDeadlineAt === undefined ? iso(original?.bondDeadlineAt) :
        timestamp(body.bondDeadlineAt,'保证金办理截止时间')) : null;
      const values = [name,maker,deadline,opens,required,bondAmount,terms,method,computer.id,proofRequired,number,platform.id,bondDeadline];
      if (original && original.name === name && original.makerOverrideId === maker &&
          iso(original.deadlineOverrideAt) === deadline && iso(original.openingOverrideAt) === opens && original.number === number &&
          original.platformId === platform.id && iso(original.bondDeadlineAt) === bondDeadline &&
          original.bondRequired === required && original.bondProofRequired === proofRequired && original.bondAmount === bondAmount && original.bondTerms === terms &&
          original.bondMethod === method && original.computerId === computer.id) return original;
      const { rows: [lot] } = id ? await db.query(`UPDATE tender_lots SET name=$1,maker_id=$2,deadline_at=$3,opening_at=$4,
        bond_status=CASE WHEN NOT $5 THEN 'none' WHEN NOT bond_required THEN 'pending' ELSE bond_status END,
        bond_evidence=CASE WHEN $5 THEN bond_evidence ELSE '' END,bond_required=$5,bond_amount=$6,bond_terms=$7,bond_method=$8,computer_id=$9,bond_proof_required=$10,
        number=$11,platform_id=$12,bond_deadline_at=$13,review_status='draft',submitted_by=NULL,review_note='',revision=revision+1 WHERE id=$14 RETURNING id`, [...values,id])
        : await db.query(`INSERT INTO tender_lots (name,maker_id,deadline_at,opening_at,bond_required,bond_amount,bond_terms,bond_method,
          computer_id,bond_proof_required,number,platform_id,bond_deadline_at,project_id,bond_status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,CASE WHEN $5 THEN 'pending' ELSE 'none' END) RETURNING id`, [...values,project.id]);
      await db.query('UPDATE tender_projects SET revision=revision+1 WHERE id=$1',[project.id]);
      await recordLot(db,audit,user,project,lot.id,id ? 'amend' : 'create');
      return readLot(db,lot.id);
  }
  app.post(base + '/projects/:tenderProjectId/lots',projectWrite,saveLot);
  app.put(base + '/lots/:lotId',projectWrite,saveLot);
  app.post(base + '/lots/:lotId/outcome',projectWrite,async (req,res) => {
    const id=req.params.lotId;
    const body=req.body ?? {};
    const item=await transaction(pool,async db => {
      const project=await lotProject(db,req.user,id);
      const original=await readLot(db,id);
      checkRevision(body.revision,original.revision);
      await requireNoPending(db,project.id);
      if (original.reviewStatus !== 'approved') throw new HttpError(409,'标段通过审批后可登记执行情况。');
      const state=body.bondStatus ?? original.bondStatus;
      const result=body.result ?? original.result;
      if (!Object.hasOwn(bondStates,state) || (original.bondRequired ? state === 'none' : state !== 'none')) throw new HttpError(400,'请选择适用的保证金状态。');
      if (!Object.hasOwn(results,result)) throw new HttpError(400,'请选择投标结果。');
      const evidence=text(body.bondEvidence ?? original.bondEvidence,'保证金凭证',2000,true);
      const receipt=text(body.receipt ?? original.receipt,'递交回执',2000,true);
      const notes=text(body.resultNotes ?? original.resultNotes,'结果说明',2000,true);
      await db.query(`UPDATE tender_lots SET bond_status=$2,bond_evidence=$3,receipt=$4,result=$5,result_notes=$6,
        revision=revision+1 WHERE id=$1`,[id,state,evidence,receipt,result,notes]);
      await recordLot(db,audit,req.user,project,id,'outcome');
      return readLot(db,id);
    });
    res.json(item);
  });
  const upload = multer({storage:multer.memoryStorage(),limits:{fileSize:20*1024*1024,files:1,fields:2,parts:4}}).single('file');
  const filePath = base + '/lots/:lotId/files';
  app.post(filePath,projectWrite,(req,res,next)=>upload(req,res,error=>{
    if (error?.code === 'LIMIT_FILE_SIZE') return next(new HttpError(413,'单个凭证文件最多 20 MB。'));
    next(error ? new HttpError(400,'请选择一个凭证文件。') : undefined);
  }),async(req,res)=>{
    const file=req.file;
    if (!file?.size || !['bond','receipt','result'].includes(req.body?.kind)) throw new HttpError(400,'请选择凭证类型并上传原件。');
    const decoded=Buffer.from(file.originalname,'latin1').toString('utf8');
    const filename=basename(decoded.includes('\ufffd') ? file.originalname : decoded).replace(/[\p{Cc}]/gu,'').slice(0,180).toWellFormed();
    let mime=file.mimetype;
    if (req.body.kind==='bond') {
      const formats={'.pdf':['application/pdf','255044462d'],'.jpg':['image/jpeg','ffd8ff'],'.jpeg':['image/jpeg','ffd8ff'],
        '.png':['image/png','89504e470d0a1a0a']};
      const format=formats[extname(filename).toLowerCase()];
      if (!format || !file.buffer.subarray(0,format[1].length/2).equals(Buffer.from(format[1],'hex'))) {
        throw new HttpError(400,'保证金凭证请上传 PDF、JPG 或 PNG 原件。');
      }
      mime=format[0];
    }
    const saved=await transaction(pool,async db=>{
      const lotId=req.params.lotId;
      const project=await lotProject(db,req.user,lotId);
      const lot=await readLot(db,lotId);
      checkRevision(req.body.revision,lot.revision);
      await requireNoPending(db,project.id);
      if (lot.reviewStatus==='submitted') throw new HttpError(409,'审批中不能更改标段凭证。');
      if (req.body.kind==='bond' && !lot.bondRequired) throw new HttpError(400,'该标段无需投标保证金。');
      const {rows:[item]}=await db.query(`INSERT INTO tender_lot_files(lot_id,kind,filename,mime_type,document,created_by)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,filename AS name`,[lotId,req.body.kind,filename || '凭证原件',mime,file.buffer,req.user.id]);
      await db.query('UPDATE tender_lots SET revision=revision+1 WHERE id=$1',[lotId]);
      await db.query('UPDATE tender_projects SET revision=revision+1 WHERE id=$1',[project.id]);
      await recordLot(db,audit,req.user,project,lotId,'upload',filename);
      return item;
    });
    res.status(201).json(saved);
  });
  app.get(filePath+'/:fileId',async(req,res)=>{
    const id=tenderId(req.params.fileId,'凭证不存在。',404);
    const u=req.user;
    const {rows:[file]}=await pool.query(`SELECT f.filename,f.mime_type,f.document FROM tender_lot_files f
      JOIN tender_lots l ON l.id=f.lot_id JOIN tender_projects p ON p.id=l.project_id
      WHERE p.deleted_at IS NULL AND f.lot_id=$1 AND f.id=$2 AND ($3::boolean OR (
        ($4::integer[] IS NULL OR p.branch_id=ANY($4)) AND (
          ($6::boolean AND $5 IN (p.owner_id,p.responsible_id)) OR ($7::boolean AND $5=COALESCE(l.maker_id,p.default_maker_id) AND l.review_status='approved') OR
          ($8::boolean AND EXISTS (SELECT FROM tender_project_submissions s
            WHERE s.project_id=p.id AND l.id=ANY(s.lot_ids) AND s.status='submitted' AND $5<>s.submitted_by)))))`,
      [req.params.lotId,id,u.permissions.includes('system.admin'),branchIds(u),u.id,u.permissions.includes('tender.project'),
        u.permissions.includes('tender.write'),u.permissions.includes('tender.review')]);
    if (!file) throw new HttpError(404,'凭证不存在或当前账号无权查看。');
    res.attachment(file.filename).type('application/octet-stream').send(file.document);
  });
  app.post(base + '/projects/:tenderProjectId/submit',projectWrite,async (req,res) => {
    const submission=await transaction(pool,async db => {
      const project=await lockProject(db,req.user,req.params.tenderProjectId);
      checkRevision(req.body?.revision,project.revision);
      await requireNoPending(db,project.id);
      if (!project.branchId) throw new HttpError(400,'请先选择投标单位。');
      const selected=req.body?.lotIds;
      if (selected != null && (!Array.isArray(selected) || !selected.length)) throw new HttpError(400,'请选择需要审批的标段。');
      const ids=selected?.map(id => tenderId(id,'请选择有效标段。')) ?? null;
      const { rows: lots }=await db.query(`SELECT ${lotColumns} FROM ${lotSource} WHERE l.project_id=$1
        AND l.review_status IN ('draft','returned') AND ($2::int[] IS NULL OR l.id=ANY($2)) ORDER BY l.id`,[project.id,ids]);
      if (ids) {
        const { rows: [scope] }=await db.query(`SELECT count(*)::int AS total,bool_or(review_status='approved') AS approved
          FROM tender_lots WHERE project_id=$1`,[project.id]);
        if (!scope.approved && ids.length !== scope.total) throw new HttpError(400,'首次立项须同时提交全部标段。');
      }
      if (!lots.length || (ids && ids.length !== lots.length)) throw new HttpError(409,'请选择本项目待提交的标段。');
      if (lots.some(lot => !lot.makerId)) throw new HttpError(400,'请为各标包指定有效的制作员或选择项目默认制作员。');
      if (lots.some(lot => !lot.openingAt || !lot.deadlineAt || (lot.bondRequired && (!lot.bondMethod || lot.bondAmount == null)))) {
        throw new HttpError(400,'请补全各标段的截止、开标时间及所需保证金的金额和缴纳形式。');
      }
      await activeStaff(db,req.user,project.branchId,project.responsibleId,'tender_project');
      for (const maker of new Set(lots.map(lot=>lot.makerId))) await activeStaff(db,req.user,project.branchId,maker,'tender_maker');
      await requireReviewer(db,req.user,project.branchId);
      const lotIds=lots.map(lot => lot.id);
      const { rows: [batch] }=await db.query(`INSERT INTO tender_project_submissions(project_id,lot_ids,submitted_by)
        VALUES ($1,$2,$3) RETURNING id,revision`,[project.id,lotIds,req.user.id]);
      await db.query(`UPDATE tender_lots SET review_status='submitted',submitted_by=$2,review_note='',revision=revision+1 WHERE id=ANY($1)`,[lotIds,req.user.id]);
      await db.query('UPDATE tender_projects SET revision=revision+1 WHERE id=$1',[project.id]);
      for (const lot of lots) await recordLot(db,audit,req.user,project,lot.id,'submit');
      await audit(db,req.user,'tender-project.submit','tender-projects',project.id,{ submissionId:batch.id,lotIds },project.branchId);
      return batch;
    });
    res.status(201).json(submission);
  });
  app.get(base + '/reviews',review,async (req,res) => {
    const paging=tenderPagination(req.query.page);
    const { rows }=await pool.query(`SELECT ${submissionColumns} FROM ${submissionSource}
      WHERE ${reviewerScope} AND s.status='submitted' ORDER BY s.id LIMIT $4 OFFSET $5`,[...reviewActor(req.user),...paging.parameters]);
    res.json(paging.result(rows));
  });
  app.param('submissionId',(_req,_res,next,id) => { tenderId(id,'审批单不存在。',404); next(); });
  app.get(base + '/reviews/:submissionId',review,async (req,res) => {
    const { rows: [batch] }=await pool.query(`SELECT ${submissionColumns} FROM ${submissionSource} WHERE ${reviewerScope}
      AND s.id=$4 AND s.status='submitted'`,[...reviewActor(req.user),req.params.submissionId]);
    if (!batch) throw new HttpError(404,'待审批项目不存在或无权查看。');
    const { rows: lots }=await pool.query(`SELECT ${lotColumns} FROM ${lotSource} WHERE l.id=ANY($1) ORDER BY l.id`,[batch.lotIds]);
    res.json({ ...batch,lots,reviews,bondStates,results });
  });
  for (const action of ['approve','return','withdraw']) {
    app.post(base + '/reviews/:submissionId/' + action,action === 'withdraw' ? projectWrite : review,async (req,res) => {
      const id=req.params.submissionId;
      const result=await transaction(pool,async db => {
        const { rows: [ref] }=await db.query('SELECT project_id FROM tender_project_submissions WHERE id=$1',[id]);
        if (!ref) throw new HttpError(404,'审批单不存在。');
        await db.query('SELECT id FROM tender_projects WHERE id=$1 FOR UPDATE',[ref.project_id]);
        const actor=action === 'withdraw' ? projectActor(req.user) : reviewActor(req.user);
        const scope=action === 'withdraw' ? projectScope : reviewerScope;
        const { rows: [batch] }=await db.query(`SELECT ${submissionColumns} FROM ${submissionSource} WHERE ${scope} AND s.id=$${actor.length+1}`,[...actor,id]);
        if (!batch) throw new HttpError(403,'没有处理此审批单的权限。');
        checkRevision(req.body?.revision,batch.revision);
        if (batch.status !== 'submitted') throw new HttpError(409,'该审批单已处理。');
        const reason=text(req.body?.reason,'审批意见',2000,action !== 'return');
        const status={ approve:'approved',return:'returned',withdraw:'withdrawn' }[action];
        await db.query(`UPDATE tender_project_submissions SET status=$2,reason=$3,decided_by=$4,decided_at=now(),revision=revision+1 WHERE id=$1`,[id,status,reason,req.user.id]);
        if (batch.isDeletion && action==='approve') {
          await deleteProject(db,audit,req.user,{id:batch.projectId,branchId:batch.branchId},batch.id);
        } else {
          await db.query('UPDATE tender_projects SET revision=revision+1 WHERE id=$1',[batch.projectId]);
        }
        if (!batch.isDeletion) {
          await db.query(`UPDATE tender_lots SET review_status=$2,review_note=$3,revision=revision+1 WHERE id=ANY($1)`,[batch.lotIds,action==='withdraw'?'draft':status,reason]);
          for (const lotId of batch.lotIds) await recordLot(db,audit,req.user,{id:batch.projectId,branchId:batch.branchId},lotId,action,reason);
        }
        await audit(db,req.user,'tender-project.'+(batch.isDeletion?'delete-request.':'')+action,'tender-projects',batch.projectId,{submissionId:id,lotIds:batch.lotIds,reason},batch.branchId);
        return { id:batch.id,status,revision:batch.revision+1 };
      });
      res.json(result);
    });
  }
}
const submissionColumns=`s.id,s.project_id AS "projectId",p.name AS "projectName",p.branch_id AS "branchId",b.name AS "branchName",
  u.name AS "responsibleName",owner.name AS "ownerName",s.lot_ids AS "lotIds",s.status,s.revision,s.is_deletion AS "isDeletion",s.request_reason AS "requestReason",
  COALESCE(platform.label,p.platform) AS platform,COALESCE(computer.label,p.computer) AS computer,
  p.tender_number AS "tenderNumber",p.tenderer,actor.name AS "submitterName",s.submitted_at AS "submittedAt",decider.name AS "deciderName",s.decided_at AS "decidedAt",s.reason`;
const submissionSource=`${source} JOIN tender_project_submissions s ON s.project_id=p.id
  JOIN users actor ON actor.id=s.submitted_by LEFT JOIN users decider ON decider.id=s.decided_by`;
async function requireNoPending(db,projectId) {
  const { rowCount }=await db.query("SELECT FROM tender_project_submissions WHERE project_id=$1 AND status='submitted'",[projectId]);
  if (rowCount) throw new HttpError(409,'项目正在审批，请先完成或撤回本次审批。');
}

async function requireReviewer(db,user,branchId) {
  const {rowCount}=await db.query(`SELECT FROM users u JOIN user_roles r ON r.user_id=u.id
    WHERE u.active AND u.deleted_at IS NULL AND u.id<>$1
    AND (r.role='admin' OR (r.role='tender_review' AND (${staffBranches} IS NULL OR $2=ANY(${staffBranches})))) LIMIT 1`,[user.id,branchId]);
  if (!rowCount) throw new HttpError(409,'暂无可独立处理的复核员，请配置投标立项复核员。');
}

async function deleteProject(db,audit,user,project,submissionId=null) {
  await db.query('UPDATE tender_projects SET deleted_at=now(),revision=revision+1 WHERE id=$1',[project.id]);
  await audit(db,user,'tender-project.delete','tender-projects',project.id,{submissionId},project.branchId);
}
