export const orgKey = value => typeof value === 'string' && /^org:[1-9]\d{0,9}$/.test(value) &&
  Number(value.slice(4)) <= 2147483647;

export const activeDirectoryAccount = alias =>
  `${alias}.active AND ${alias}.deleted_at IS NULL AND ${alias}.employment_status='employed'
    AND org_unit_active(${alias}.primary_org_id)`;

export async function organizationContext(db, unitId, branchId) {
  const { rows } = await db.query(`WITH RECURSIVE ancestry AS (
    SELECT id,parent_id,0 AS depth FROM org_units
    WHERE id=COALESCE($1::int,(SELECT id FROM org_units WHERE branch_id=$2 OR (kind='group' AND $2 IS NULL)))
    UNION ALL
    SELECT p.id,p.parent_id,a.depth+1 FROM org_units p JOIN ancestry a ON p.id=a.parent_id
  ) SELECT id FROM ancestry ORDER BY depth`, [unitId ?? null, branchId ?? null]);
  return { branch:branchId ?? 'group', units:rows.map(row => 'org:' + row.id) };
}

export async function workflowDirectoryPeople(db, selection) {
  if (selection.mode === 'organizations') {
    const units = selection.values.filter(orgKey).map(key => Number(key.slice(4)));
    const legacy = selection.values.filter(value => !orgKey(value)).map(String);
    const { rows } = await db.query(`WITH RECURSIVE supported(id) AS (
      SELECT id FROM org_units WHERE id=ANY($1::int[]) AND org_unit_active(id)
      UNION
      SELECT o.id FROM org_units o JOIN supported s ON o.parent_id=s.id WHERE o.active AND o.deleted_at IS NULL
    )
    SELECT u.id FROM users u WHERE ${activeDirectoryAccount('u')} AND (
      COALESCE(u.organization_branch_id::text,'group')=ANY($2::text[])
      OR u.primary_org_id IN (SELECT id FROM supported)
      OR ($3 AND EXISTS (SELECT FROM org_affiliations a JOIN supported s ON s.id=a.org_id WHERE a.user_id=u.id)))
      ORDER BY u.id`, [units,legacy,selection.includeAffiliations === true]);
    return rows.map(row => row.id);
  }
  const byGrade = selection.mode === 'grades';
  const includeAffiliations = selection.includeAffiliations === true;
  const match = byGrade ? '(p.job_grade_id=ANY($1::int[]) OR p.grade=ANY($3::text[]))' : 'p.id=ANY($1::int[])';
  const params = byGrade ? [selection.values.filter(Number.isInteger), includeAffiliations,
    selection.values.filter(value => typeof value === 'string')] : [selection.values, includeAffiliations];
  const { rows } = await db.query(`SELECT u.id FROM users u WHERE ${activeDirectoryAccount('u')} AND EXISTS (
    SELECT FROM org_positions p WHERE p.active AND p.deleted_at IS NULL AND ${match}
      AND (p.org_id IS NULL OR org_unit_active(p.org_id))
      AND (p.id=u.job_post_id OR ($2 AND EXISTS (SELECT FROM org_affiliations a
        WHERE a.user_id=u.id AND a.post_id=p.id AND org_unit_active(a.org_id))))) ORDER BY u.id`,
  params);
  return rows.map(row => row.id);
}
