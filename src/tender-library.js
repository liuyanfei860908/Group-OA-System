import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import multer from 'multer';
import { branchIds, hasBranch } from './branch-scope.js';
import { HttpError } from './errors.js';
import { readHostContract } from './host-storage.js';
import { tenderId, tenderPagination } from './tender-projects.js';
import { readCertificateProof, readCertificateWithAi, resolveCertificateFields } from './company-certificate-reader.js';
import { cleanTenderAnalysis } from './tender-workflow.js';

const supplierKinds = ['supplier_performance','supplier','report'];
const kinds = ['performance','company','company_other',...supplierKinds];
const fields = ['subtype','category','model','issuer','identifier','project','partyA','partyB','signedDate','amount','description'];
const maxProofSize=20 * 1024 * 1024;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: maxProofSize+1, files: 1, fields: 0, parts: 2 } }).single('file');
const uploadDraft = multer({ storage: multer.memoryStorage(), limits: {
  fileSize: maxProofSize+1, files: 5, fields: 1, fieldSize: 16384, parts: 7,
} }).array('files', 5);
const formats = {
  '.pdf': ['application/pdf','255044462d'], '.png': ['image/png','89504e470d0a1a0a'],
  '.jpg': ['image/jpeg','ffd8ff'], '.jpeg': ['image/jpeg','ffd8ff'],
};
function proofSizeError() { return new HttpError(413,'原件超过单份 20 MB 上限，请压缩后重新选择。'); }
const id = value => tenderId(value, '资料编号无效。');
const denied = () => new HttpError(404, '资料不存在或当前账号无权使用。');
const can = (user, permission) => user.permissions.includes(permission);
const admin = user => can(user, 'system.admin');
const groupManager = user => admin(user) || (branchIds(user) === null && can(user, 'tender.library'));
const actor = user => [groupManager(user), branchIds(user), can(user, 'tender.sensitive')];
const maintainScope = '($1 OR r.branch_id=ANY($2::integer[]))';
const useScope = "(r.branch_id IS NOT DISTINCT FROM $1::integer OR $1=ANY(r.grant_branches) OR r.supplier_id IS NOT NULL)";
const sensitiveScope = '(NOT r.sensitive OR $3)';
export async function tenderProposalReviewNotice(db, user) {
  if (!can(user, 'tender.library')) return null;
  const { rows: [notice] } = await db.query(`SELECT 'library-proposals' AS category, count(*)::integer AS count,
    max(r.submitted_at) AS latest FROM tender_library_proposals r
    WHERE ${maintainScope} AND ${sensitiveScope} AND r.status='pending' AND r.submitted_by<>$4`, [...actor(user),user.id]);
  return notice;
}
export function tenderProposalReviewInbox(user, completed) {
  if (!can(user, 'tender.library')) return { sql:'', values:[] };
  const source = `tender_library_proposals r LEFT JOIN branches b ON b.id=r.branch_id
    JOIN tender_drafts d ON d.id=r.draft_id LEFT JOIN tender_lots l ON l.id=d.lot_id
    LEFT JOIN tender_projects p ON p.id=COALESCE(l.project_id,d.project_id)`;
  const scope = `${maintainScope} AND ${sensitiveScope}`;
  const sql = completed
    ? `SELECT 'library-proposals' AS kind,r.id,r.id AS record_id,'' AS number,r.title,p.name AS project_name,
        b.name AS branch_name,NULL::numeric AS amount,r.reviewed_at AS occurred_at,r.status AS result,r.decision_note AS reason,
        false AS available FROM ${source} WHERE ${scope} AND r.reviewed_by=$4 AND r.status IN ('approved','rejected')`
    : `SELECT 'library-proposals' AS kind,r.id,r.submitted_at AS updated_at,'' AS number,r.title,
        p.name AS project_name,b.name AS branch_name,NULL::numeric AS amount
        FROM ${source} WHERE ${scope} AND r.status='pending' AND r.submitted_by<>$4`;
  return { sql,values:[...actor(user),user.id] };
}
const today = "(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Shanghai')::date";
const available = `r.deleted_at IS NULL AND v.status='published' AND (s.id IS NULL OR s.active) AND (v.valid_from IS NULL OR v.valid_from <= ${today})
  AND (v.valid_to IS NULL OR v.valid_to >= ${today})`;
const sources = `tender_library_records r JOIN tender_library_versions v ON v.record_id=r.id
  LEFT JOIN branches b ON b.id=r.branch_id LEFT JOIN supplier_catalog s ON s.id=r.supplier_id`;
const columns = `r.id AS "recordId",r.kind,r.sensitive,r.branch_id AS "branchId",b.name AS "branchName",
  r.supplier_id AS "supplierId",s.name AS "supplierName",r.contract_id AS "contractId",
  v.id AS "versionId",v.number,v.status,v.title,v.details,v.company_type_id AS "companyTypeId",v.valid_from::text AS "validFrom",v.valid_to::text AS "validTo",
  (SELECT COALESCE(jsonb_agg(jsonb_build_object('id',f.id,'name',f.filename,'digest',f.digest) ORDER BY f.id),'[]')
   FROM tender_library_files f WHERE f.version_id=v.id) AS files`;
const contractSource = `contracts c JOIN projects p ON p.id=c.project_id
  LEFT JOIN LATERAL (SELECT CASE WHEN count(*)=1 THEN min(id) END AS id FROM branches
    WHERE active AND deleted_at IS NULL AND btrim(name)=btrim(c.party_b)) signer ON true`;
const contractEligible = "c.type='upstream' AND c.status='approved' AND c.deleted_at IS NULL";
const contractData = `c.id,c.name,c.number,c.party_a AS "partyA",c.party_b AS "partyB",c.signed_date::text AS "signedDate",
  c.amount,p.name AS project,signer.id AS "branchId"`;

const contractProofs = "kind='contracts' AND lower(original_name) ~ '[.](pdf|jpe?g|png)$'";

function receiveDraft(req,res,next) {
  if (!req.is('multipart/form-data')) return next();
  uploadDraft(req,res,error=>{
    if (error?.code==='LIMIT_FILE_SIZE') return next(proofSizeError());
    if (error?.code==='LIMIT_FILE_COUNT') return next(new HttpError(413,'一次最多导入 5 份原件。'));
    if (error) return next(new HttpError(400,'上传请求格式无效，请重新选择原件。'));
    try { req.body=JSON.parse(req.body.metadata); }
    catch { return next(new HttpError(400,'资料信息格式无效。')); }
    if (!req.body || typeof req.body!=='object' || Array.isArray(req.body)) return next(new HttpError(400,'资料信息格式无效。'));
    next();
  });
}

export function sendTenderProof(req,res,file) {
  const preview=req.query.preview==='1';
  if (preview && !Object.values(formats).some(([mime])=>mime===file.mime_type)) {
    throw new HttpError(415,'此原件暂不支持在线预览，请下载查看。');
  }
  res.attachment(file.filename);
  if (preview) {
    res.set({
      'Content-Disposition':res.get('Content-Disposition').replace(/^attachment/,'inline'),
      'Content-Security-Policy':"default-src 'none'; frame-ancestors 'self'",
      'X-Frame-Options':'SAMEORIGIN',
    });
  }
  res.set('Cache-Control','private, no-store').type(file.mime_type).send(file.document);
}

function text(value, max, required = false) {
  if (value == null && !required) return '';
  if (typeof value !== 'string' || value.length > max || value.includes('\0') || (required && !value.trim())) {
    throw new HttpError(400, '请核对资料字段，必填项不能为空，长度上限为 ' + max + ' 字。');
  }
  return value.trim();
}

// Only static SQL expressions are interpolated. User terms stay in bound arrays.
function searchPatterns(value) {
  const terms = text(value,160).normalize('NFKC').split(/[\s,、]+/).filter(Boolean);
  return [...new Set(terms)].map(term => {
    const compact = term.replace(/[-‐‑–—]/g,'');
    return '%' + (compact || term).replace(/[\\%_]/g,'\\$&') + '%';
  });
}

function matches(expression, parameter) {
  return `(cardinality(${parameter}::text[])=0 OR
    regexp_replace(normalize(coalesce(${expression},''),NFKC),'[[:space:]‐‑–—-]+','','g')
    ILIKE ALL(${parameter}::text[]))`;
}

const librarySearch = `concat_ws('|',v.title,s.name,coalesce(b.name,CASE WHEN s.name IS NULL THEN '集团' END),
  ${fields.map(key=>"v.details->>'"+key+"'").join(',')},
  (SELECT string_agg(f.filename,'|') FROM tender_library_files f WHERE f.version_id=v.id))`;

function date(value) {
  if (value == null || value === '') return null;
  const parsed = new Date(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10) !== value || value.startsWith('0000')) {
    throw new HttpError(400, '请选择有效的日期。');
  }
  return value;
}

async function companyType(db,body,previous) {
  if (body.companyTypeId===undefined || (body.companyTypeId==='' && !previous?.company_type_id)) {
    return {id:previous?.company_type_id ?? null,label:previous?.details.subtype};
  }
  if (body.companyTypeId==null || body.companyTypeId==='') return {id:null};
  const {rows:[type]}=await db.query(`SELECT id,label,deleted_at FROM data_dictionaries WHERE id=$1 AND category='company_certificate_types'
    AND ((active AND deleted_at IS NULL) OR id=$2) FOR SHARE`,[id(body.companyTypeId),previous?.company_type_id ?? null]);
  if (!type) throw new HttpError(400,'请选择有效的公司资质资料类型。');
  return {id:type.id,label:type.deleted_at ? previous?.details.subtype || type.label : type.label};
}

function versionData(body, kind, sensitive, {contract, branchName, previous, type} = {}) {
  const details = {};
  for (const key of fields) {
    if (kind === 'performance' && ['identifier','partyB'].includes(key)) continue;
    if (kind==='company' && ['subtype','issuer'].includes(key)) continue;
    const value = contract?.[key] ?? body.details?.[key];
    if (value != null && value !== '') details[key] = text(String(value), key === 'description' ? 2000 : 200);
  }
  if (kind === 'report' && (!details.category || !details.model)) throw new HttpError(400, '请填写产品类别和型号。');
  if (kind === 'performance') {
    const number=contract?.number ?? previous?.details.identifier;
    if (number) details.identifier=number;
    details.partyB=contract?.partyB || branchName || previous?.details.partyB;
  }
  if (kind==='company') {
    if (type.label) details.subtype=type.label;
    if (previous?.details.issuer) details.issuer=previous.details.issuer;
  }
  if (identityProof([body.title,details.subtype,body.details?.subtype].join(' ')) && !sensitive) throw new HttpError(400, '身份证明需要标为敏感资料。');
  const from = kind === 'performance' ? previous?.valid_from ?? null : date(body.validFrom);
  const to = kind === 'performance' ? previous?.valid_to ?? null : date(body.validTo);
  if (from && to && from > to) throw new HttpError(400, '有效期截止日期不能早于起始日期。');
  return [text(body.title ?? contract?.name,180,true),details,from,to,type?.id ?? null];
}

async function record(db, user, value, lock = false) {
  const { rows: [item] } = await db.query(`SELECT r.* FROM tender_library_records r WHERE ${maintainScope} AND ${sensitiveScope} AND r.id=$4 AND r.deleted_at IS NULL` +
    (lock ? ' FOR UPDATE' : ''), [...actor(user), id(value)]);
  if (!item) throw denied();
  return item;
}

async function checkBranch(db, user, value) {
  if (value == null || value === '') {
    if (!admin(user) && branchIds(user) !== null) throw denied();
    return null;
  }
  const branch = id(value);
  if (!groupManager(user) && !hasBranch(user, branch)) throw denied();
  const { rows:[unit] } = await db.query('SELECT id,name FROM branches WHERE id=$1 AND active AND deleted_at IS NULL FOR SHARE', [branch]);
  if (!unit) throw new HttpError(400, '请选择在用分公司。');
  return unit;
}

async function getContract(db, user, value) {
  const { rows: [item] } = await db.query(`SELECT ${contractData} FROM ${contractSource} WHERE ${contractEligible} AND c.id=$1
    AND ($2 OR signer.id=ANY($3::integer[])) AND ($4::integer[] IS NULL OR p.sector_id=ANY($4))
    AND ($5::int[] IS NULL OR p.id=ANY($5)) FOR SHARE OF c,p`,
    [id(value),groupManager(user),branchIds(user),user.sectorIds,user.projectIds]);
  if (!item) throw denied();
  return item;
}

function identityProof(name) {
  return /身份证|身分證|identity.?card|identity.?document|id.?card/i.test(name);
}

function proofFormat(name,bytes) {
  if (!bytes?.length) throw new HttpError(400,'原件为空，请重新选择文件。');
  if (bytes.length>maxProofSize) throw proofSizeError();
  const suffix=extname(name).toLowerCase();
  const matches=extension=>{
    const signature=Buffer.from(formats[extension][1],'hex');
    return bytes.subarray(0,signature.length).equals(signature);
  };
  const extension=Object.hasOwn(formats,suffix) && (matches(suffix) ? suffix : Object.keys(formats).find(matches));
  if (!extension) throw new HttpError(400,'原件格式无法识别，请选择有效的 PDF、PNG 或 JPG 文件。');
  return {extension,mime:formats[extension][0]};
}

async function saveProof(db,version,sensitive,name,bytes,attachmentId=null) {
  if (!sensitive && identityProof(name)) throw new HttpError(400,'身份证明原件只能保存到标记为敏感的资料档案。');
  const {extension,mime}=proofFormat(name,bytes);
  const suffix=extname(name);
  const outputSuffix=suffix.toLowerCase()===extension ? suffix : extension;
  const filename=basename(name,suffix).replace(/[\p{Cc}]/gu,'').slice(0,180-outputSuffix.length).toWellFormed()+outputSuffix;
  const digest = createHash('sha256').update(bytes).digest('hex');
  const { rows: [existing] } = await db.query('SELECT id,filename AS name FROM tender_library_files WHERE version_id=$1 AND digest=$2',[version,digest]);
  if (existing) return existing;
  const { rows: [usage] } = await db.query('SELECT count(*)::int AS n, COALESCE(sum(octet_length(document)),0) AS size FROM tender_library_files WHERE version_id=$1',[version]);
  if (usage.n >= 60 || Number(usage.size)+bytes.length > 200*1024*1024) throw new HttpError(413,'每个版本最多 60 个原件，共 200 MB。');
  const { rows: [file] } = await db.query(`INSERT INTO tender_library_files(version_id,filename,mime_type,digest,document,source_attachment_id)
    VALUES($1,$2,$3,$4,$5,$6) RETURNING id,filename AS name`,[version,filename,mime,digest,bytes,attachmentId]);
  return file;
}

function uploadedProofName(raw) {
  const decoded=Buffer.from(raw,'latin1').toString('utf8');
  return /^[\x00-\xff]+$/.test(raw) && !decoded.includes('\ufffd') ? decoded : raw;
}

function saveUpload(db, version, sensitive, file) {
  return saveProof(db,version,sensitive,uploadedProofName(file.originalname),file.buffer);
}

export async function assertLibrarySnapshotAccess(db,user,draftId,fileId = null) {
  if (can(user,'tender.sensitive')) return;
  const { rowCount } = await db.query(`SELECT FROM tender_material_files WHERE draft_id=$1
    AND ($2::integer IS NULL OR id=$2) AND library_sensitive LIMIT 1`,[draftId,fileId]);
  if (rowCount) throw new HttpError(403,'当前账号无权读取引用的敏感原件。');
}

export async function bidLibrary(db, user, lot, fileIds = null) {
  const {rows}=await db.query(`SELECT ${columns} FROM ${sources} WHERE ${useScope}
    AND (NOT r.sensitive OR $2) AND ${available}
    AND (v.valid_to IS NULL OR v.valid_to>=GREATEST(current_date,$3::date))
    AND ($4::integer[] IS NULL OR EXISTS(SELECT FROM tender_library_files f WHERE f.version_id=v.id AND f.id=ANY($4)))
    ORDER BY v.id FOR SHARE OF r,v`,[lot.branchId,can(user,'tender.sensitive'),lot.deadlineAt,fileIds]);
  return rows.filter(row=>row.files.length);
}

export function mountTenderLibrary(app,{pool,permit,transaction,audit,ownedDraft,assertApprovedLot,attachmentDir}) {
  const base='/api/tenders/library';
  const gate = permission => (req,_res,next) => { permit(req.user,permission); next(); };
  const manage = gate('tender.library');
  const make = gate('tender.write');
  const change = (req, fn) => transaction(pool,db => fn(db,req.user));
  const log = (db,req,action,entityId,details = {}) => audit(db,req.user,'tender.library-'+action,'tender-library',entityId,details);
  const checkDraft = async (req,db,lock = false) => {
    const draft = await ownedDraft(req,db,lock);
    const lot = await assertApprovedLot(db,req.user,draft.lotId,lock);
    return {draft,lot};
  };

  async function copyContractProofs(db,contractId,sensitive,versionId) {
    const {rows}=await db.query(`SELECT id,original_name,stored_name,directory FROM attachments
      WHERE record_id=$1 AND ${contractProofs} ORDER BY id`,[contractId]);
    if (!rows.length) throw new HttpError(404,'合同尚无 PDF、PNG 或 JPEG 原件，可从本地导入。');
    for (const file of rows) {
      const host=file.directory ? await readHostContract(file.directory,file.stored_name).catch(()=>null) : null;
      const bytes=host ?? await readFile(join(attachmentDir,file.stored_name)).catch(()=>{ throw new HttpError(409,'合同原件无法读取，可改为从本地导入。'); });
      await saveProof(db,versionId,sensitive,file.original_name,bytes,file.id);
    }
    return rows.length;
  }

  app.get(base+'/options',manage,async (req,res) => {
    const [branches,suppliers,companyTypes] = await Promise.all([
      pool.query('SELECT id,name FROM branches WHERE active AND deleted_at IS NULL ORDER BY name,id'),
      pool.query(`SELECT c.id,c.name FROM supplier_catalog c WHERE c.active AND ($1 OR $2::integer[] IS NULL OR EXISTS
        (SELECT FROM suppliers s WHERE s.catalog_id=c.id AND s.active AND s.branch_id=ANY($2))) ORDER BY c.name,c.id`,[admin(req.user),branchIds(req.user)]),
      pool.query("SELECT id,label FROM data_dictionaries WHERE category='company_certificate_types' AND active AND deleted_at IS NULL ORDER BY sort_order,id"),
    ]);
    res.json({branches:branches.rows,suppliers:suppliers.rows,companyTypes:companyTypes.rows});
  });

  const recognizing=new Map();
  app.post(base+'/certificate-preview',manage,(req,_res,next)=>{
    if (recognizing.has(req.user.id) || recognizing.size>=3) throw new HttpError(429,'识别正在处理中，请稍后重试。');
    const job={started:false};
    recognizing.set(req.user.id,job);
    const cleanup=()=>{
      if (!job.started && recognizing.get(req.user.id)===job) recognizing.delete(req.user.id);
    };
    _res.once('finish',cleanup);
    _res.once('close',cleanup);
    next();
  },receiveDraft,async (req,res)=>{
    if (res.destroyed) return;
    recognizing.get(req.user.id).started=true;
    const cancel=new AbortController();
    const abort=()=>cancel.abort();
    res.once('close',abort);
    try {
      if (!req.files?.length) throw new HttpError(400,'请选择证书原件。');
      const ai=req.body.ai===true;
      if (ai && (req.body.sensitive===true || req.files.some(file=>identityProof(uploadedProofName(file.originalname))))) {
        throw new HttpError(400,'敏感原件仅支持本地识别。');
      }
      const files=req.files.map(file=>({...proofFormat(file.originalname,file.buffer),buffer:file.buffer}));
      const typeId=req.body?.companyTypeId;
      const {rows:[type]}=typeId ? await pool.query(
        "SELECT code FROM data_dictionaries WHERE id=$1 AND category='company_certificate_types'",[id(typeId)]) : {rows:[]};
      const preferred=type ? type.code==='CT-LICENCE' ? 'credit' : 'number' : undefined;
      const results=[];
      let unreadable=0;
      for (const {buffer,extension} of files) {
        if (res.destroyed) return;
        const result=ai ? await readCertificateWithAi(pool,attachmentDir,buffer,extension,cancel.signal) :
          await readCertificateProof(buffer,extension,preferred).catch(()=>null);
        if (result) results.push(result);
        else unreadable++;
      }
      if (!res.destroyed) res.json({...resolveCertificateFields(results,preferred),unreadable});
    } catch (error) {
      if (!cancel.signal.aborted) throw error;
    } finally {
      res.off('close',abort);
      recognizing.delete(req.user.id);
    }
  });

  app.get(base+'/contracts',manage,async (req,res) => {
    const paging=tenderPagination(req.query.page);
    const { rows }=await pool.query(`SELECT ${contractData},
      (SELECT count(*)::int FROM attachments WHERE record_id=c.id AND ${contractProofs}) AS "proofCount"
      FROM ${contractSource} WHERE ${contractEligible}
      AND ($1 OR signer.id=ANY($2::integer[])) AND ($3::integer[] IS NULL OR p.sector_id=ANY($3))
      AND ($7::int[] IS NULL OR p.id=ANY($7))
      AND NOT EXISTS (SELECT FROM tender_library_records r WHERE r.contract_id=c.id AND r.deleted_at IS NULL)
      AND ${matches("concat_ws('|',c.name,c.number,c.party_a,c.party_b,p.name,p.number)",'$4')}
      ORDER BY signer.id NULLS FIRST,c.signed_date DESC,c.id DESC LIMIT $5 OFFSET $6`,
      [groupManager(req.user),branchIds(req.user),req.user.sectorIds,searchPatterns(req.query.q),...paging.parameters,req.user.projectIds]);
    res.json(paging.result(rows));
  });

  app.get(base,manage,async (req,res) => {
    const paging=tenderPagination(req.query.page);
    const {rows}=await pool.query(`SELECT ${columns},r.grant_branches AS grants FROM ${sources}
      WHERE ${maintainScope} AND ${sensitiveScope} AND r.deleted_at IS NULL AND ($4='' OR kind=$4) AND ${matches(librarySearch,'$5')}
      ORDER BY r.id DESC,v.number DESC LIMIT $6 OFFSET $7`,[...actor(req.user),text(req.query.kind,24),searchPatterns(req.query.q),...paging.parameters]);
    res.json(paging.result(rows));
  });

  async function createRecord(db,req,body) {
    const user=req.user;
    if (!kinds.includes(body.kind) || (body.contractId && body.kind!=='performance')) throw new HttpError(400,'请选择有效的资料分类。');
    const sensitive=body.sensitive===true;
    if (sensitive) permit(req.user,'tender.sensitive');
    const contract=body.contractId ? await getContract(db,user,body.contractId) : null;
    const branch=await checkBranch(db,user,contract?.branchId ?? body.branchId ?? user.branchId);
    if (body.kind==='performance' && branch==null) throw new HttpError(400,'请先确认业绩的签约分公司。');
    const supplier=supplierKinds.includes(body.kind) ? id(body.supplierId) : null;
    if (supplier) {
      const {rowCount}=await db.query(`SELECT FROM supplier_catalog c WHERE c.id=$1 AND c.active AND
        ($2 OR $3::integer[] IS NULL OR EXISTS (SELECT FROM suppliers s WHERE s.catalog_id=c.id AND s.active AND s.branch_id=ANY($3))) FOR SHARE OF c`,
        [supplier,admin(user),branchIds(user)]);
      if (!rowCount) throw new HttpError(400,'请选择可用的供应商。');
    }
    const {rows:[saved]}=await db.query(`INSERT INTO tender_library_records(kind,branch_id,supplier_id,contract_id,sensitive,created_by)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (contract_id) WHERE deleted_at IS NULL DO NOTHING RETURNING id`,[body.kind,branch?.id,supplier,contract?.id,sensitive,user.id]);
    if (!saved) throw new HttpError(409,'该合同已导入资料库。');
    const type=body.kind==='company' ? await companyType(db,body) : null;
    const {rows:[version]}=await db.query(`INSERT INTO tender_library_versions(record_id,number,created_by,title,details,valid_from,valid_to,company_type_id)
      VALUES($1,1,$2,$3,$4,$5,$6,$7) RETURNING id`,[saved.id,user.id,...versionData(body,body.kind,sensitive,{contract,branchName:branch?.name,type})]);
    await log(db,req,'create',saved.id,{versionId:version.id,contractId:contract?.id});
    return {recordId:saved.id,versionId:version.id};
  }
  app.post(base,manage,receiveDraft,async (req,res) => {
    const body=req.body ?? {};
    const item=await change(req,async db=>{
      const saved=await createRecord(db,req,body);
      for (const file of req.files ?? []) await saveUpload(db,saved.versionId,body.sensitive===true,file);
      if (body.copyContractProofs===true && body.contractId) {
        const count=await copyContractProofs(db,id(body.contractId),body.sensitive===true,saved.versionId);
        await log(db,req,'import-files',saved.recordId,{versionId:saved.versionId,count});
      }
      return saved;
    });
    res.status(201).json(item);
  });

  const proposalPath='/api/tenders/drafts/:draftId/materials/files/:fileId/library-proposal';
  const proposalSelect=`r.id,r.title,r.kind,r.note,r.sensitive,r.filename,r.status,r.branch_id AS "branchId",
    r.submitted_at AS "submittedAt",r.decision_note AS "decisionNote",r.version_id AS "versionId"`;

  app.get(proposalPath,make,async (req,res)=>{
    const {draft}=await checkDraft(req,pool);
    const {rows:[proposal]}=await pool.query(`SELECT ${proposalSelect} FROM tender_library_proposals r
      WHERE draft_id=$1 AND file_id=$2 AND (NOT sensitive OR $3)`,[draft.id,id(req.params.fileId),can(req.user,'tender.sensitive')]);
    res.json({proposal:proposal ?? null});
  });
  app.post(proposalPath,make,async (req,res)=>{
    const body=req.body ?? {};
    const saved=await change(req,async (db,user)=>{
      const {draft,lot}=await checkDraft(req,db,true);
      const fileId=id(req.params.fileId);
      const {rows:[file]}=await db.query('SELECT id,filename,library_sensitive,library_provenance FROM tender_material_files WHERE draft_id=$1 AND id=$2',[draft.id,fileId]);
      if (!file || file.library_provenance) throw new HttpError(400,'请选择本标包的一份外部补件。');
      const title=text(body.title,180,true);
      const sensitive=file.library_sensitive || body.sensitive===true || identityProof(file.filename+' '+title);
      if (sensitive) permit(user,'tender.sensitive');
      if (!kinds.includes(body.kind)) throw new HttpError(400,'请选择申请入库的资料分类。');
      const {rows:[existing]}=await db.query('SELECT id,status,sensitive FROM tender_library_proposals WHERE draft_id=$1 AND file_id=$2',[draft.id,fileId]);
      if (existing) {
        if (existing.sensitive) permit(user,'tender.sensitive');
        return {...existing,revision:draft.revision,created:false};
      }
      if (id(body.revision)!==draft.revision) throw new HttpError(409,'工作稿已更新，请重新打开后申请入库。');
      const {rows:[proposal]}=await db.query(`INSERT INTO tender_library_proposals
        (draft_id,file_id,branch_id,kind,title,note,sensitive,filename,mime_type,digest,document,submitted_by)
        SELECT draft_id,id,$3,$4,$5,$6,$7,filename,mime_type,digest,document,$8 FROM tender_material_files
        WHERE draft_id=$1 AND id=$2 RETURNING id,status`,[draft.id,fileId,lot.branchId,body.kind,title,text(body.note,2000),sensitive,user.id]);
      let revision=draft.revision;
      if (sensitive && !file.library_sensitive) {
        await db.query('UPDATE tender_material_files SET library_sensitive=true WHERE id=$1',[fileId]);
        const updated=await db.query('UPDATE tender_drafts SET revision=revision+1,updated_at=now() WHERE id=$1 RETURNING revision',[draft.id]);
        revision=updated.rows[0].revision;
      }
      await log(db,req,'propose',null,{proposalId:proposal.id,draftId:draft.id,fileId});
      return {...proposal,revision,created:true};
    });
    res.status(saved.created ? 201 : 200).json(saved);
  });
  app.get(base+'/proposals',manage,async(req,res)=>{
    const paging=tenderPagination(req.query.page);
    const state=req.query.status ?? 'pending';
    if (!['pending','approved','rejected'].includes(state)) throw new HttpError(400,'请选择有效的审核状态。');
    const {rows}=await pool.query(`SELECT ${proposalSelect},u.name AS "submitter",b.name AS "branchName"
      FROM tender_library_proposals r JOIN users u ON u.id=r.submitted_by LEFT JOIN branches b ON b.id=r.branch_id
      WHERE ${maintainScope} AND ${sensitiveScope} AND r.status=$4 AND (r.status<>'pending' OR r.submitted_by<>$8) AND ($5::int IS NULL OR r.id=$5) ORDER BY r.id DESC LIMIT $6 OFFSET $7`,
      [...actor(req.user),state,req.query.proposalId === undefined ? null : id(req.query.proposalId),...paging.parameters,req.user.id]);
    res.json(paging.result(rows));
  });
  app.get(base+'/proposals/:proposalId/file',manage,async(req,res)=>{
    const {rows:[file]}=await pool.query(`SELECT filename,mime_type,document FROM tender_library_proposals r
      WHERE ${maintainScope} AND ${sensitiveScope} AND id=$4 AND (r.status<>'pending' OR r.submitted_by<>$5)`,[...actor(req.user),id(req.params.proposalId),req.user.id]);
    if (!file) throw denied();
    await log(pool,req,req.query.preview==='1'?'proposal-preview':'proposal-download',null,{proposalId:id(req.params.proposalId)});
    sendTenderProof(req,res,file);
  });
  app.post(base+'/proposals/:proposalId/decision',manage,receiveDraft,async(req,res)=>{
    const body=req.body ?? {};
    if (!['approved','rejected'].includes(body.status)) throw new HttpError(400,'请选择审核结果。');
    const reason=text(body.reason,2000,body.status==='rejected');
    const result=await change(req,async(db,user)=>{
      const {rows:[proposal]}=await db.query(`SELECT ${proposalSelect},r.draft_id,r.file_id FROM tender_library_proposals r
        WHERE ${maintainScope} AND ${sensitiveScope} AND r.id=$4 AND r.submitted_by<>$5 FOR UPDATE`,[...actor(user),id(req.params.proposalId),user.id]);
      if (!proposal) throw denied();
      if (proposal.status!=='pending') {
        if (proposal.status===body.status) return proposal;
        throw new HttpError(409,'这份申请已处理，请刷新。');
      }
      let versionId=null;
      if (body.status==='approved') {
        const item=await createRecord(db,req,{...body,kind:proposal.kind,title:body.title ?? proposal.title,
          contractId:null,branchId:proposal.branchId,sensitive:proposal.sensitive || body.sensitive===true});
        versionId=item.versionId;
        await db.query(`INSERT INTO tender_library_files(version_id,filename,mime_type,digest,document)
          SELECT $1,filename,mime_type,digest,document FROM tender_library_proposals WHERE id=$2`,[versionId,proposal.id]);
        for (const file of req.files ?? []) await saveUpload(db,versionId,proposal.sensitive || body.sensitive===true,file);
      }
      if (body.status==='approved' && body.sensitive===true && !proposal.sensitive) {
        await db.query('SELECT FROM tender_drafts WHERE id=$1 FOR UPDATE',[proposal.draft_id]);
        const tagged=await db.query('UPDATE tender_material_files SET library_sensitive=true WHERE id=$1 AND draft_id=$2 AND NOT library_sensitive',
          [proposal.file_id,proposal.draft_id]);
        if (tagged.rowCount) await db.query('UPDATE tender_drafts SET revision=revision+1,updated_at=now() WHERE id=$1',[proposal.draft_id]);
      }
      const {rows:[saved]}=await db.query(`UPDATE tender_library_proposals SET status=$2,reviewed_by=$3,reviewed_at=now(),
        decision_note=$4,version_id=$5,sensitive=(sensitive OR $6) WHERE id=$1 RETURNING id,status,version_id AS "versionId"`,
        [proposal.id,body.status,user.id,reason,versionId,body.status==='approved' && body.sensitive===true]);
      await log(db,req,'proposal-review',null,{proposalId:proposal.id,status:saved.status,versionId});
      return saved;
    });
    res.json(result);
  });

  app.post(base+'/:recordId/versions',manage,async (req,res) => {
    const result=await change(req,async (db,user) => {
      const r=await record(db,user,req.params.recordId,true);
      const {rows:[last]}=await db.query('SELECT * FROM tender_library_versions WHERE record_id=$1 ORDER BY number DESC LIMIT 1',[r.id]);
      if (last.status==='draft') throw new HttpError(409,'请先处理当前草稿。');
      const {rows:[v]}=await db.query(`INSERT INTO tender_library_versions(record_id,number,created_by,title,details,valid_from,valid_to,company_type_id)
        SELECT record_id,number+1,$2,title,details,valid_from,valid_to,company_type_id FROM tender_library_versions WHERE id=$1 RETURNING id`,[last.id,user.id]);
      await db.query(`INSERT INTO tender_library_files(version_id,filename,mime_type,digest,document,source_attachment_id)
        SELECT $2,filename,mime_type,digest,document,source_attachment_id FROM tender_library_files WHERE version_id=$1`,[last.id,v.id]);
      await log(db,req,'revise',r.id,{versionId:v.id});
      return {versionId:v.id};
    });
    res.status(201).json(result);
  });

  app.delete(base+'/:recordId',manage,async (req,res) => {
    await change(req,async db=>{
      const item=await record(db,req.user,req.params.recordId,true);
      await db.query('UPDATE tender_library_records SET deleted_at=now() WHERE id=$1',[item.id]);
      await log(db,req,'delete',item.id);
    });
    res.json({ok:true});
  });

  app.put(base+'/:recordId/grants',manage,async (req,res) => {
    const grants=req.body?.branches;
    if (!Array.isArray(grants) || grants.length>1000) throw new HttpError(400,'请选择授权分公司。');
    const branches=[...new Set(grants.map(id))];
    await change(req,async (db,user) => {
      const r=await record(db,user,req.params.recordId,true);
      const {rowCount}=await db.query('SELECT FROM branches WHERE active AND deleted_at IS NULL AND id=ANY($1::integer[]) FOR SHARE',[branches]);
      if (rowCount!==branches.length) throw new HttpError(400,'请选择在用分公司。');
      await db.query('UPDATE tender_library_records SET grant_branches=$1 WHERE id=$2',[branches,r.id]);
      await log(db,req,'grant',r.id,{branches});
    });
    res.json({ok:true});
  });

  const editVersion=async (req,db) => {
    const r=await record(db,req.user,req.params.recordId,true);
    const {rows:[v]}=await db.query('SELECT id,status,details,valid_from::text,valid_to::text,company_type_id FROM tender_library_versions WHERE record_id=$1 AND id=$2',[r.id,id(req.params.versionId)]);
    if (!v) throw denied();
    if (v.status!=='draft') throw new HttpError(409,'仅草稿版本可以编辑。');
    return {r,v};
  };
  const versionPath=base+'/:recordId/versions/:versionId';

  app.get(versionPath,manage,async (req,res) => {
    const {rows:[item]}=await pool.query(`SELECT ${columns},r.grant_branches AS grants FROM ${sources}
      WHERE ${maintainScope} AND ${sensitiveScope} AND r.deleted_at IS NULL AND r.id=$4 AND v.id=$5`,
      [...actor(req.user),id(req.params.recordId),id(req.params.versionId)]);
    if (!item) throw denied();
    res.json(item);
  });

  app.put(versionPath,manage,async (req,res) => {
    await change(req,async (db,user) => {
      const {r,v}=await editVersion(req,db);
      const contract=r.contract_id ? await getContract(db,user,r.contract_id) : null;
      const branchName=r.kind==='performance' && !contract
        ? (await db.query('SELECT name FROM branches WHERE id=$1',[r.branch_id])).rows[0]?.name : null;
      const type=r.kind==='company' ? await companyType(db,req.body ?? {},v) : null;
      await db.query('UPDATE tender_library_versions SET title=$2,details=$3,valid_from=$4,valid_to=$5,company_type_id=$6 WHERE id=$1',
        [v.id,...versionData(req.body ?? {},r.kind,r.sensitive,{contract,branchName,previous:v,type})]);
      await log(db,req,'edit',r.id,{versionId:v.id});
    });
    res.json({ok:true});
  });
  app.post(versionPath+'/files',manage,async (req,_res,next) => {
    await record(pool,req.user,req.params.recordId);
    next();
  },(req,res,next) => upload(req,res,error => next(error?.code==='LIMIT_FILE_SIZE' ? proofSizeError() :
    error ? new HttpError(400,'请选择一份资料原件。') : undefined)),async (req,res) => {
    const value=await change(req,async db => {
      const {r,v}=await editVersion(req,db);
      if (!req.file) throw new HttpError(400,'请选择资料原件。');
      const file=await saveUpload(db,v.id,r.sensitive,req.file);
      await log(db,req,'upload',r.id,{versionId:v.id,fileId:file.id});
      return file;
    });
    res.status(201).json(value);
  });
  app.delete(versionPath+'/files/:fileId',manage,async (req,res) => {
    await change(req,async db => {
      const {r,v}=await editVersion(req,db);
      const fileId=id(req.params.fileId);
      const {rowCount}=await db.query('DELETE FROM tender_library_files WHERE version_id=$1 AND id=$2',[v.id,fileId]);
      if (!rowCount) throw denied();
      await log(db,req,'remove-file',r.id,{versionId:v.id,fileId});
    });
    res.json({ok:true});
  });
  app.post(versionPath+'/import',manage,async (req,res) => {
    const count=await change(req,async db => {
      const {r,v}=await editVersion(req,db);
      if (!r.contract_id) throw new HttpError(400,'本条资料没有关联合同。');
      const count=await copyContractProofs(db,r.contract_id,r.sensitive,v.id);
      await log(db,req,'import-files',r.id,{versionId:v.id,count});
      return count;
    });
    res.json({count});
  });
  app.post(versionPath+'/publish',manage,async (req,res) => {
    await change(req,async db => {
      const {r,v}=await editVersion(req,db);
      if (!(await db.query('SELECT FROM tender_library_files WHERE version_id=$1 LIMIT 1',[v.id])).rowCount) throw new HttpError(400,'请先上传或导入证明原件。');
      await db.query("UPDATE tender_library_versions SET status='superseded' WHERE record_id=$1 AND status='published'",[r.id]);
      await db.query("UPDATE tender_library_versions SET status='published',published_at=now() WHERE id=$1",[v.id]);
      await log(db,req,'publish',r.id,{versionId:v.id});
    });
    res.json({ok:true});
  });
  const candidatePath='/api/tenders/drafts/:draftId/library';
  const eligible = useScope + ' AND (NOT r.sensitive OR $2) AND ' + available;

  app.get(candidatePath+'/recommend',make,async(req,res)=>{
    const {draft,lot}=await checkDraft(req,pool);
    const {rows}=await pool.query(`SELECT ${columns} FROM ${sources} WHERE ${eligible}
      AND (v.valid_to IS NULL OR v.valid_to>=GREATEST(current_date,$3::date))
      AND (v.valid_from IS NULL OR v.valid_from<=current_date)`,[lot.branchId,can(req.user,'tender.sensitive'),lot.deadlineAt]);
    const records=rows.filter(r=>r.files.length).map(r=>({...r,index:[r.title,r.supplierName,...Object.values(r.details||{})].join(' ').toLowerCase()}));
    res.json((draft.analysis?.items||[]).flatMap(item=>{
      const words=new Set((item.material+' '+item.requirement).toLowerCase().match(/[a-z0-9-]{3,}|[一-龥](?=[一-龥])/g));
      const terms=[...new Set([...((item.material+' '+item.requirement).matchAll(/(?=([一-龥]{2}))/g))].map(m=>m[1]).concat([...words].filter(w=>w.length>2)))];
      return records.map(r=>{
        const matches=terms.filter(t=>r.index.includes(t));
        const same=r.branchId===lot.branchId;
        return {key:item.key,label:item.id+' '+item.requirement,title:r.title,files:r.files,reason:[r.branchName||r.supplierName,...matches.slice(0,4)].filter(Boolean).join(' · '),score:matches.length?(matches.length+(same?2:0)):0};
      }).filter(r=>r.score).sort((a,b)=>b.score-a.score).slice(0,3);
    }));
  });

  app.get(candidatePath,make,async (req,res) => {
    const {lot}=await checkDraft(req,pool);
    const paging=tenderPagination(req.query.page);
    const q=req.query;
    const {rows}=await pool.query(`SELECT ${columns} FROM ${sources} WHERE ${eligible}
      AND ($3='' OR r.kind=$3) AND ${matches(librarySearch,'$4')}
      AND ${matches("v.details->>'category'",'$5')} AND ${matches("v.details->>'model'",'$6')}
      AND ${matches('s.name','$7')}
      ORDER BY r.kind,v.title,v.id LIMIT $8 OFFSET $9`,[lot.branchId,can(req.user,'tender.sensitive'),
      text(q.kind,24),searchPatterns(q.q),searchPatterns(q.category),searchPatterns(q.model),searchPatterns(q.supplier),...paging.parameters]);
    res.json(paging.result(rows));
  });

  app.get(base+'/files/:fileId',async (req,res) => {
    let scope,params;
    if (req.query.draftId) {
      permit(req.user,'tender.write');
      const draft=await ownedDraft(req,pool,false,id(req.query.draftId));
      const lot=await assertApprovedLot(pool,req.user,draft.lotId);
      scope=eligible+' AND f.id=$3';
      params=[lot.branchId,can(req.user,'tender.sensitive'),id(req.params.fileId)];
    } else {
      permit(req.user,'tender.library');
      scope=maintainScope+' AND '+sensitiveScope+' AND r.deleted_at IS NULL AND f.id=$4';
      params=[...actor(req.user),id(req.params.fileId)];
    }
    const {rows:[file]}=await pool.query(`SELECT f.filename,f.mime_type,f.document,r.id AS "recordId"
      FROM ${sources} JOIN tender_library_files f ON f.version_id=v.id WHERE ${scope}`,params);
    if (!file) throw denied();
    await log(pool,req,req.query.preview==='1'?'preview':'download',file.recordId,{fileId:id(req.params.fileId)});
    sendTenderProof(req,res,file);
  });

  app.post(candidatePath+'/:itemKey/cite',make,async (req,res) => {
    const selection=req.body?.fileIds;
    if (!Array.isArray(selection) || !selection.length || selection.length>60) throw new HttpError(400,'请选择 1 至 60 份证明原件。');
    const fileIds=[...new Set(selection.map(id))];
    const data=await change(req,async (db,user) => {
      const {draft,lot}=await checkDraft(req,db,true);
      const key=req.params.itemKey;
      const item=draft.analysis && cleanTenderAnalysis(draft.analysis,draft.requirements).items.find(entry=>entry.key===key);
      if (!item) throw new HttpError(409,'招标要点已更新，请重新打开标书。');
      if (id(req.body.revision)!==draft.revision) throw new HttpError(409,'标书版本已更新，请重新打开后引用。');
      const {rows}=await db.query(`SELECT r.id AS "recordId",r.kind,r.sensitive,r.branch_id AS "branchId",b.name AS "branchName",
        r.supplier_id AS "supplierId",s.name AS "supplierName",r.contract_id AS "contractId",v.id AS "versionId",v.number,v.title,v.details,
        v.valid_from::text AS "validFrom",v.valid_to::text AS "validTo",f.id AS "fileId",f.filename,f.digest,f.source_attachment_id AS "attachmentId",
        octet_length(f.document) AS bytes FROM ${sources} JOIN tender_library_files f ON f.version_id=v.id
        WHERE ${eligible} AND f.id=ANY($3::integer[]) ORDER BY r.id,f.id FOR SHARE OF r,v,f`,
        [lot.branchId,can(user,'tender.sensitive'),fileIds]);
      if (rows.length!==fileIds.length) throw new HttpError(409,'所选资料已失效、已换版或当前标包无权使用，请重新选择。');
      const {rows:[usage]}=await db.query(`SELECT count(*)::int AS n,COALESCE(sum(octet_length(document)),0) AS size
        FROM tender_material_files WHERE draft_id=$1`,[draft.id]);
      const {rows:existing}=await db.query('SELECT id,digest,library_provenance FROM tender_material_files WHERE draft_id=$1 AND item_key=$2',[draft.id,key]);
      const digests=new Map(existing.map(file=>[file.digest,file.library_provenance?.fileId]));
      const add=[];
      for (const file of rows) {
        if (!digests.has(file.digest)) add.push(file);
        else if (digests.get(file.digest)!==file.fileId) throw new HttpError(409,'同一要点已选入内容相同、来源不同的原件，请核对后引用。');
        digests.set(file.digest,file.fileId);
      }
      if (!add.length) return {revision:draft.revision,files:0};
      if (usage.n+add.length>60 || Number(usage.size)+add.reduce((sum,file)=>sum+file.bytes,0)>200*1024*1024) {
        throw new HttpError(413,'每份标书最多 60 个补件，共 200 MB。');
      }
      await db.query(`INSERT INTO tender_materials(draft_id,item_key,requirement) VALUES($1,$2,$3)
        ON CONFLICT(draft_id,item_key) DO UPDATE SET confirmed=false`,[draft.id,key,item.requirement]);
      for (const file of add) {
        await db.query(`INSERT INTO tender_material_files(draft_id,item_key,filename,mime_type,digest,document,library_provenance,library_sensitive)
          SELECT $1,$2,filename,mime_type,digest,document,$3,$4 FROM tender_library_files WHERE id=$5`,
          [draft.id,key,{...file,citedForBranchId:lot.branchId},file.sensitive,file.fileId]);
      }
      const {rows:[updated]}=await db.query('UPDATE tender_drafts SET revision=revision+1,updated_at=now() WHERE id=$1 RETURNING revision',[draft.id]);
      await log(db,req,'cite',null,{draftId:draft.id,itemKey:key,fileIds:add.map(file=>file.fileId),revision:updated.revision});
      return {revision:updated.revision,files:add.length};
    });
    res.json(data);
  });
}
