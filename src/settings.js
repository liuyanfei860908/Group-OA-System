import { registerDesktopRelease } from './desktop-releases.js';
import { hostDirectoryBytes } from './host-storage.js';
import { join } from 'node:path';
import { readFile, statfs, readdir, lstat } from 'node:fs/promises';
import { HttpError } from './errors.js';
import { organizationLock } from './organization-directory.js';

const releaseDate = new Date((await readFile(new URL('./software-release-at.txt', import.meta.url), 'utf8')).trim());
const dateParts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
}).formatToParts(releaseDate).map(({ type, value }) => [type, value]));
const { year, month, day, hour, minute, second } = dateParts;
let softwareVersion = `V${year}${month}${day}.${hour}${minute}${second}`;

export async function initializeDesktopRelease(pool) {
  softwareVersion = await registerDesktopRelease(pool);
}

async function testSoftwareMode(db, lock = '') {
  const { rows: [settings] } = await db.query(`SELECT test_software_mode FROM system_settings WHERE id = 1 ${lock}`);
  return settings.test_software_mode;
}

export function mountSoftwareVersion(app, pool) {
  app.get('/api/software-version', async (_req, res) => {
    res.json({ testMode: await testSoftwareMode(pool), version: softwareVersion });
  });
}

const settingsMenuPages = ['settings', 'themes', 'storage', 'dictionaries', 'branches', 'workflow-settings',
  'audit', 'backup', 'agent-cli'];

export async function readSettingsMenuOrder(db) {
  const { rows: [settings] } = await db.query(`SELECT settings_menu_order FROM system_settings WHERE id=1`);
  const saved = settings.settings_menu_order.map(page => page === 'tender-models' ? 'agent-cli' : page)
    .filter(page => settingsMenuPages.includes(page));
  return [...new Set([...saved, ...settingsMenuPages])];
}

// Stored codes still encode the settings for compatibility with existing contracts and imports.
const contractRuleColumns = `CASE WHEN contract_kind = 'upstream' THEN 'upstream'
    WHEN contract_kind IN ('supply', 'subcontract') THEN 'downstream' END AS "contractKind",
  CASE contract_kind WHEN 'upstream' THEN CASE WHEN upstream_party_b_manual THEN 'manual' ELSE 'branch' END
    WHEN 'supply' THEN 'supplier' WHEN 'subcontract' THEN 'manual' END AS "partyBMode"`;
const dictionaryColumns = `id, category, code, label, active, sort_order AS "sortOrder",
  ${contractRuleColumns}, contract_kind_label AS "contractKindLabel", organization_structure AS "organizationStructure"`;
const dictionaryCodePrefixes = { receipt_types: 'HK-', contractors: 'ZB-', tender_platforms: 'TP-', tender_computers: 'TC-', company_certificate_types: 'CT-',
  position_names: 'PN-', job_grades: 'JG-' };
const legacyPartyBModes = { supply: 'supplier', subcontract: 'manual' };
const organizationTypeCodes = ['company', 'branch_department', 'group_department'];
export const originalContractTypeLabels = Object.freeze({ upstream: '对上总包', supply: '对下供应', subcontract: '对下分包' });

export function normalizeDirectory(value, label = '附件目录') {
  if (value === '') return '';
  if (typeof value !== 'string' || !value.startsWith('/') || /[\\\p{Cc}]/u.test(value) || !value.isWellFormed()) {
    throw new HttpError(400, '请输入部署主机上的绝对目录路径。');
  }
  const parts = value.split('/').filter(Boolean);
  const directory = '/' + parts.join('/');
  if (!parts.length || parts.some(part => part === '.' || part === '..')) {
    throw new HttpError(400, label + '须为主机上的具体文件夹，路径中不能使用 . 或 ..。');
  }
  if (Buffer.byteLength(directory) >= 4096 || parts.some(part => Buffer.byteLength(part) > 255)) {
    throw new HttpError(400, label + '路径过长。');
  }
  return directory;
}

const storageFields = {
  contractDirectory: 'contract_directory', invoiceDirectory: 'invoice_directory', projectDirectory: 'project_directory', tenderDirectory: 'tender_directory',
};
const attachmentStorage = { contracts: 'contractDirectory', changes: 'contractDirectory', invoices: 'invoiceDirectory', projects: 'projectDirectory', tenders: 'tenderDirectory' };
const storageColumns = Object.entries(storageFields).map(([key, column]) => column + ' AS "' + key + '"').join(', ');

async function storageSettings(db, lock = '') {
  const { rows: [settings] } = await db.query(`SELECT ${storageColumns} FROM system_settings WHERE id = 1 ${lock}`);
  return Object.fromEntries(Object.keys(storageFields).map(key => [key, normalizeDirectory(settings?.[key] ?? '')]));
}

export async function getAttachmentDirectory(db, kind) {
  const key = attachmentStorage[kind];
  return key ? (await storageSettings(db, 'FOR SHARE'))[key] : '';
}

export async function projectSectorId(db, sector, previous) {
  if (sector === previous?.sector) return previous.sectorId;
  if (!sector) return null;
  const { rows: [item] } = await db.query(`SELECT id FROM data_dictionaries
    WHERE category = 'sectors' AND label = $1 AND active FOR SHARE`, [sector]);
  if (!item) throw new HttpError(400, '请选择已启用的行业板块。');
  return item.id;
}

export async function dictionaryOptions(db, sectorIds = null) {
  const { rows } = await db.query(`SELECT id, category, code, label, active,
    ${contractRuleColumns}, contract_kind_label AS "contractKindLabel", organization_structure AS "organizationStructure"
    FROM data_dictionaries WHERE deleted_at IS NULL AND (active OR category IN ('contract_types', 'organization_types'))
    ORDER BY sort_order, id`);
  return {
    sectors: rows.filter(row => row.category === 'sectors' && (sectorIds === null || sectorIds.includes(row.id))).map(row => row.label),
    contractTypes: rows.filter(row => row.category === 'contract_types')
      .map(({ code, label, active, contractKind, contractKindLabel, partyBMode }) =>
        ({ id: code, label, active, contractKind, contractKindLabel, partyBMode })),
    receiptTypes: rows.filter(row => row.category === 'receipt_types').map(({ id, label }) => ({ id, label })),
    contractors: rows.filter(row => row.category === 'contractors').map(row => row.label),
    organizationTypes: rows.filter(row => row.category === 'organization_types')
      .map(({ code, label, active, organizationStructure }) => ({ id: code, label, active, organizationStructure })),
    positionNames: rows.filter(row => row.category === 'position_names').map(({ id, label }) => ({ id, label })),
    jobGrades: rows.filter(row => row.category === 'job_grades').map(({ id, label }) => ({ id, label })),
  };
}

async function archiveUnusedGradePositions(db, grade) {
  const { rows: posts } = await db.query(`SELECT p.id, (EXISTS (
      SELECT 1 FROM users u WHERE u.job_post_id=p.id AND u.deleted_at IS NULL
    ) OR EXISTS (
      SELECT 1 FROM org_affiliations a JOIN users u ON u.id=a.user_id
      WHERE a.post_id=p.id AND u.deleted_at IS NULL
    )) AS assigned FROM org_positions p WHERE p.job_grade_id=$1 FOR UPDATE OF p`, [grade.id]);
  if (posts.some(post => post.assigned)) {
    throw new HttpError(409, '仍有人员使用该职级，请先调整其主岗或兼职岗位。');
  }

  const gradeRules = [grade.id, grade.label].map(value => ({ assignment: { mode: 'grades', values: [value] } }));
  const postRules = posts.flatMap(({ id }) => [
    { assignment: { mode: 'positions', values: [id] } },
    { recipientSelection: { mode: 'positions', values: [id] } },
  ]);
  const matches = [...gradeRules, ...postRules].map(rule => JSON.stringify([rule]));
  const { rowCount } = await db.query(`WITH current_workflows AS (
      SELECT nodes FROM workflow_templates WHERE deleted_at IS NULL
      UNION ALL
      SELECT draft->'nodes' FROM workflow_templates WHERE deleted_at IS NULL AND draft IS NOT NULL
      UNION ALL
      SELECT definition->'nodes' FROM workflow_requests r
      CROSS JOIN LATERAL (
        SELECT r.source_definition AS definition
        UNION ALL SELECT value FROM jsonb_each(CASE
          WHEN jsonb_typeof(r.source_definition->'childDefinitions')='object' THEN r.source_definition->'childDefinitions'
          ELSE '{}'::jsonb END)
      ) snapshots
      WHERE r.status IN ('pending','returned','withdrawn') AND r.source_definition IS NOT NULL
    ) SELECT 1 FROM current_workflows WHERE nodes @> ANY($1::jsonb[]) LIMIT 1`, [matches]);
  if (rowCount) throw new HttpError(409, '仍有审批流程使用该职级或关联岗位，请先调整相关审批。');

  if (posts.length) {
    await db.query(`UPDATE org_positions SET active=false, deleted_at=now(), updated_at=now()
      WHERE id=ANY($1::int[]) AND deleted_at IS NULL`, [posts.map(post => post.id)]);
  }
}

function dictionaryFields(input, previous) {
  const value = { active: true, sortOrder: 0, ...previous, ...input };
  const { category, active, sortOrder } = value;
  const automaticCode = typeof category === 'string' && Object.hasOwn(dictionaryCodePrefixes, category);
  const generateCode = !previous && automaticCode;
  const code = typeof value.code === 'string' ? value.code.trim() : '';
  const label = typeof value.label === 'string' ? value.label.trim().toWellFormed() : '';
  if (!['sectors', 'contract_types', 'organization_types'].includes(category) && !automaticCode) throw new HttpError(400, '请选择有效的字典类别。');
  const builtInStructure = organizationTypeCodes.includes(code) ? code : null;
  const organizationStructure = category === 'organization_types' ? value.organizationStructure ?? builtInStructure : null;
  if (category === 'organization_types') {
    if ((organizationStructure !== null && !organizationTypeCodes.includes(organizationStructure)) ||
        (builtInStructure && organizationStructure !== builtInStructure)) {
      throw new HttpError(400, '请选择有效的适用层级。');
    }
    if (previous && organizationStructure !== previous.organizationStructure) throw new HttpError(400, '已登记组织类型的适用层级固定。');
  }
  if (!generateCode && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(code)) throw new HttpError(400, '编码须以字母或数字开头，最多 40 位，仅接受字母、数字、下划线和连字符。');
  const labelLimit = category === 'position_names' ? 120 : category === 'job_grades' ? 80 : 100;
  if (!label || label.length > labelLimit || /\p{Cc}/u.test(label)) throw new HttpError(400, '名称长度须为 1–' + labelLimit + ' 个字符。');
  if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 99999) throw new HttpError(400, '排序须为 0–99999 的整数。');
  if (typeof active !== 'boolean') throw new HttpError(400, '请选择启用状态。');
  if (previous && (category !== previous.category || code !== previous.code)) throw new HttpError(400, '已登记的字典类别和编码固定。');
  const legacyMode = typeof value.contractKind === 'string' && Object.hasOwn(legacyPartyBModes, value.contractKind)
    ? legacyPartyBModes[value.contractKind] : null;
  const contractKind = category === 'contract_types' ? (legacyMode ? 'downstream' : value.contractKind) : null;
  if (category === 'contract_types' && contractKind !== 'upstream' && contractKind !== 'downstream') {
    throw new HttpError(400, '请选择合同适用的核算规则。');
  }
  if (previous && contractKind !== previous.contractKind) throw new HttpError(400, '已登记合同类型的核算规则固定。');
  const partyBMode = input?.partyBMode ?? legacyMode ?? previous?.partyBMode ?? (contractKind === 'downstream' ? 'supplier' : 'branch');
  let kindCode = contractKind;
  if (contractKind === 'upstream' && partyBMode != null && partyBMode !== 'branch' && partyBMode !== 'manual') {
    throw new HttpError(400, '请选择对上合同的乙方填写方式。');
  }
  if (contractKind === 'downstream') {
    if (partyBMode !== 'supplier' && partyBMode !== 'manual') throw new HttpError(400, '请选择乙方填写方式。');
    kindCode = partyBMode === 'supplier' ? 'supply' : 'subcontract';
  }
  let contractKindLabel = null;
  if (category === 'contract_types' && value.contractKindLabel != null) {
    const name = typeof value.contractKindLabel === 'string' ? value.contractKindLabel.trim() : null;
    if (name === null || name.length > 100 || /\p{Cc}/u.test(name)) {
      throw new HttpError(400, '核算类型名称最多 100 个字符，请输入单行文字。');
    }
    contractKindLabel = name.toWellFormed() || null;
  }
  if (category === 'contract_types' && Object.entries(originalContractTypeLabels)
    .some(([id, originalLabel]) => id !== code && (label === id || label === originalLabel))) {
    throw new HttpError(400, '名称与其他合同类型的编码或原始名称冲突。');
  }
  const upstreamPartyBManual = contractKind === 'upstream' && partyBMode === 'manual';
  return { category, code, label, active, sortOrder, kindCode, contractKindLabel, upstreamPartyBManual, organizationStructure };
}

export function mountSettings(app, { pool, transaction, audit, checkHostDirectory, listHostDirectories, attachmentDir }) {
  app.get('/api/admin/desktop-releases', async (_req,res) => {
    const {rows:items} = await pool.query(`SELECT version,published_at AS "publishedAt",notes,backfilled,
      version=$1 AS current FROM desktop_releases ORDER BY (version=$1) DESC,published_at DESC`,[softwareVersion]);
    res.json({items});
  });

  app.put('/api/admin/software-version', async (req, res) => {
    const { testMode } = req.body ?? {};
    if (typeof testMode !== 'boolean') throw new HttpError(400, '请选择测试版软件开关状态。');
    await transaction(pool, async db => {
      const previous = await testSoftwareMode(db, 'FOR UPDATE');
      if (testMode === previous) return;
      await db.query('UPDATE system_settings SET test_software_mode = $1 WHERE id = 1', [testMode]);
      await audit(db, req.user, 'settings.software-version', 'system_settings', 1, { previous, testMode });
    });
    res.json({ testMode, version: softwareVersion });
  });

  app.get('/api/admin/settings', async (_req, res) => {
    res.json(await storageSettings(pool));
  });

  app.get('/api/admin/storage-capacity', async (_req, res) => {
    const { bsize, blocks, bavail } = await statfs(attachmentDir);
    const settings = await storageSettings(pool);
    const {rows} = await pool.query('SELECT kind, sum(size) AS bytes FROM attachments GROUP BY kind');
    const usage = {};
    for (const {kind,bytes} of rows) {
      const key = attachmentStorage[kind];
      if (key) usage[key] = (usage[key] || 0) + Number(bytes);
    }
    await Promise.all(Object.entries(settings).map(async ([key,directory]) => {
      try {
        if (directory) usage[key] = await hostDirectoryBytes(directory);
        else if (key === 'tenderDirectory') {
          const folder = join(attachmentDir,'tenders');
          usage[key] = 0;
          const files = await readdir(folder).catch(error => {
            if (error.code === 'ENOENT') return [];
            throw error;
          });
          for (const file of files) usage[key] += (await lstat(join(folder,file))).blocks * 512;
        } else usage[key] ??= 0;
      } catch { usage[key] = null; }
    }));
    res.json({ totalBytes: blocks * bsize, availableBytes: bavail * bsize, usage });
  });

  app.put('/api/admin/settings', async (req, res) => {
    const body = req.body ?? {};
    const changes = Object.keys(storageFields).filter(key => Object.hasOwn(body, key)).map(key => [key, normalizeDirectory(body[key])]);
    if (!changes.length) throw new HttpError(400, '请选择要保存的存储目录。');
    await Promise.all(changes.filter(([, directory]) => directory).map(([, directory]) => checkHostDirectory(directory)));
    const current = await transaction(pool, async db => {
      const previous = await storageSettings(db, 'FOR UPDATE');
      const expected = { contractDirectory: body.previousContractDirectory, ...body.previous };
      for (const [key] of changes) {
        if (expected[key] !== undefined && previous[key] !== expected[key]) {
          throw new HttpError(409, '存储目录已变更，请刷新后重试。');
        }
      }
      const columns = changes.map(([key], index) => storageFields[key] + ' = $' + (index + 1)).join(', ');
      const { rows: [saved] } = await db.query(`UPDATE system_settings SET ${columns} WHERE id = 1 RETURNING ${storageColumns}`,
        changes.map(([, directory]) => directory));
      await audit(db, req.user, 'settings.update', 'system_settings', 1, { previous, current: saved });
      return saved;
    });
    res.json(current);
  });

  app.get('/api/admin/backup', async (_req, res) => {
    const { rows: [config] } = await pool.query(`SELECT enabled,to_char(daily_time,'HH24:MI') AS time,
      directory,next_run_at AS "nextRunAt",last_started_at AS "lastStartedAt",last_finished_at AS "lastFinishedAt",
      last_result AS "lastResult",last_message AS "lastMessage",
      COALESCE(heartbeat_at >= now()-interval '3 minutes',false) AS "workerOnline"
      FROM backup_schedule WHERE id=1`);
    res.json(config);
  });

  app.put('/api/admin/backup', async (req, res) => {
    const {enabled,time} = req.body ?? {};
    if (typeof enabled !== 'boolean' || typeof time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))
      throw new HttpError(400,'请选择启用状态和有效的每日备份时间。');
    const directory = normalizeDirectory(req.body.directory, '备份目录');
    if (enabled && !directory) throw new HttpError(400,'启用自动备份前请选择备份目录。');
    await transaction(pool, async db => {
      const {rows:[previous]} = await db.query("SELECT enabled,directory,to_char(daily_time,'HH24:MI') AS time FROM backup_schedule WHERE id=1 FOR UPDATE");
      if (directory && (enabled || directory !== previous.directory)) await checkHostDirectory(directory);
      await db.query(`UPDATE backup_schedule SET enabled=$1,daily_time=$2,directory=$3,next_run_at=
        CASE WHEN NOT $1 THEN NULL WHEN enabled AND daily_time=$2 AND next_run_at IS NOT NULL THEN next_run_at
        ELSE next_daily_backup($2,now()) END WHERE id=1`,[enabled,time,directory]);
      await audit(db,req.user,'backup.configure','system_settings',1,{previous,enabled,time,directory});
    });
    res.json({ok:true});
  });

  app.get('/api/admin/storage-directories', async (req, res) => {
    const path = req.query.path ?? '';
    res.json(await listHostDirectories(path === '/' ? '/' : normalizeDirectory(path)));
  });

  app.get('/api/admin/dictionaries', async (_req, res) => {
    const { rows } = await pool.query(`SELECT ${dictionaryColumns} FROM data_dictionaries WHERE deleted_at IS NULL ORDER BY category, sort_order, id`);
    res.json({ items: rows });
  });

  async function saveDictionary(req, res) {
    const id = req.params.id === undefined ? null : Number(req.params.id);
    if (id !== null && (!/^\d+$/.test(req.params.id) || !Number.isInteger(id) || id < 1 || id > 2147483647)) {
      throw new HttpError(400, '无效字典编号。');
    }

    const item = await transaction(pool, async db => {
      let previous;
      if (id !== null) {
        const found = await db.query(`SELECT ${dictionaryColumns} FROM data_dictionaries WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
        previous = found.rows[0];
        if (!previous) throw new HttpError(404, '字典条目不存在。');
      }
      const { category, code, label, active, sortOrder, kindCode, contractKindLabel, upstreamPartyBManual, organizationStructure } =
        dictionaryFields(req.body, previous);
      if (category === 'contract_types') {
        const { rowCount } = await db.query(`SELECT id FROM data_dictionaries WHERE category = 'contract_types'
          AND id IS DISTINCT FROM $1 AND (code = $2 OR label = $3)`, [id, label, code]);
        if (rowCount) throw new HttpError(409, '编码或名称与其他合同类型冲突。');
      }
      let result;
      if (id !== null) {
        result = await db.query(`UPDATE data_dictionaries
          SET label = $1, active = $2, sort_order = $3, contract_kind = $4, contract_kind_label = $5, upstream_party_b_manual = $6
          WHERE id = $7 RETURNING ${dictionaryColumns}`, [label, active, sortOrder, kindCode, contractKindLabel, upstreamPartyBManual, id]);
      } else if (Object.hasOwn(dictionaryCodePrefixes, category)) {
        // Skip numbers already used by entries with manually assigned codes.
        do {
          result = await db.query(`INSERT INTO data_dictionaries (id, category, code, label, active, sort_order)
            SELECT id, $1, $2::text || id, $3, $4::boolean, $5::int
            FROM (SELECT nextval(pg_get_serial_sequence('data_dictionaries', 'id'))::int AS id) AS candidate
            ON CONFLICT (category, code) DO NOTHING RETURNING ${dictionaryColumns}`,
          [category, dictionaryCodePrefixes[category], label, active, sortOrder]);
        } while (!result.rowCount);
      } else {
        result = await db.query(`INSERT INTO data_dictionaries
          (category, code, label, active, sort_order, contract_kind, contract_kind_label, upstream_party_b_manual, organization_structure)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
          ON CONFLICT (category, code) DO UPDATE SET label=EXCLUDED.label, active=EXCLUDED.active,
            sort_order=EXCLUDED.sort_order, deleted_at=NULL
          WHERE EXCLUDED.category='organization_types' AND data_dictionaries.deleted_at IS NOT NULL
            AND (EXCLUDED.organization_structure IS NULL
              OR EXCLUDED.organization_structure=data_dictionaries.organization_structure)
          RETURNING ${dictionaryColumns}`,
          [category, code, label, active, sortOrder, kindCode, contractKindLabel, upstreamPartyBManual, organizationStructure]);
        if (!result.rowCount) throw new HttpError(409, '该类别中已存在相同的字典编码，或原组织类型的适用层级不同。');
      }
      const saved = result.rows[0];
      if (previous && previous.label !== label) {
        if (category === 'position_names') await db.query('UPDATE org_positions SET name=$1 WHERE position_name_id=$2', [label, id]);
        if (category === 'job_grades') await db.query('UPDATE org_positions SET grade=$1 WHERE job_grade_id=$2', [label, id]);
      }
      await audit(db, req.user, previous ? 'dictionary.update' : 'dictionary.create', 'data_dictionaries', saved.id,
        { ...(previous ? { previous } : {}), current: saved });
      return saved;
    }).catch(error => {
      if (error.code === '23505') throw new HttpError(409, '该类别中已存在相同的字典编码或名称。');
      throw error;
    });
    res.status(id === null ? 201 : 200).json(item);
  }

  app.delete('/api/admin/dictionaries/:id', async (req, res) => {
    const id = Number(req.params.id);
    if (!/^\d+$/.test(req.params.id) || !Number.isSafeInteger(id) || id < 1 || id > 2147483647) throw new HttpError(400, '无效字典编号。');
    await transaction(pool, async db => {
      await db.query(organizationLock);
      const { rows: [item] } = await db.query(`SELECT ${dictionaryColumns} FROM data_dictionaries WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
      if (!item) throw new HttpError(404, '字典条目不存在。');
      let keepHistory = false;
      if (item.category === 'organization_types') {
        const { rows: references } = await db.query(`SELECT id, name, org_unit_active(id) AS "effectiveActive"
          FROM org_units WHERE organization_type_id=$2 OR (deleted_at IS NULL AND organization_type_id IS NULL AND $1=CASE
            WHEN kind='company' THEN 'company'
            WHEN kind='department' AND company_branch_id IS NULL THEN 'group_department'
            WHEN kind='department' THEN 'branch_department' END) ORDER BY sort_order,id`, [item.code, id]);
        const active = references.filter(unit => unit.effectiveActive);
        if (active.length) {
          const names = active.slice(0, 3).map(unit => unit.name).join('、');
          throw new HttpError(409, `还有 ${active.length} 个启用的组织使用此类型（${names}${active.length > 3 ? '等' : ''}）。请先为这些组织更换类型或停用组织。`);
        }
        keepHistory = references.length > 0;
        if (keepHistory) {
          await db.query('UPDATE org_units SET organization_type_id=$1 WHERE id=ANY($2::int[]) AND organization_type_id IS NULL',
            [id, references.map(unit => unit.id)]);
        }
      }
      if (item.category === 'contract_types') {
        const { rowCount } = await db.query('SELECT 1 FROM contracts WHERE contract_type_id IS NULL AND type=$1 LIMIT 1', [item.code]);
        if (rowCount) throw new HttpError(409, '该类型已有合同引用，请在编辑中将其停用。');
      }
      if (item.category === 'job_grades') {
        await archiveUnusedGradePositions(db, item);
        keepHistory = true;
      }
      try {
        if (keepHistory) {
          await db.query('UPDATE data_dictionaries SET active=false, deleted_at=now() WHERE id = $1', [id]);
        } else if (item.category === 'company_certificate_types' && !item.active) {
          await db.query('UPDATE data_dictionaries SET deleted_at = now() WHERE id = $1', [id]);
        } else {
          await db.query('DELETE FROM data_dictionaries WHERE id = $1', [id]);
        }
      } catch (error) {
        if (error.code === '23503' && item.category === 'receipt_types') {
          throw new HttpError(409, '该类型已有收付款引用，请在编辑中停用。');
        }
        if (error.code === '23503' && item.category === 'contract_types') {
          throw new HttpError(409, '该类型已有合同引用，请在编辑中将其停用。');
        }
        if (error.code === '23503' && item.category === 'company_certificate_types') {
          throw new HttpError(409, '该资料类型已有公司资质引用，请先停用后再删除。');
        }
        if (error.code === '23503' && ['tender_platforms', 'tender_computers'].includes(item.category)) {
          throw new HttpError(409, '该字典项已有投标立项引用，请在编辑中将其停用。');
        }
        if (error.code === '23503' && item.category === 'position_names') {
          throw new HttpError(409, '该字典项已有岗位引用，可在编辑中停用。');
        }
        throw error;
      }
      await audit(db, req.user, 'dictionary.delete', 'data_dictionaries', id, item);
    });
    res.json({ ok: true });
  });
  app.post('/api/admin/dictionaries', saveDictionary);
  app.put('/api/admin/dictionaries/:id', saveDictionary);
}
