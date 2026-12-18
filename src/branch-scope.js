export const branchIds = user => user.branchIds !== undefined ? user.branchIds : user.branchId == null ? null : [user.branchId];
export const hasBranch = (user, id) => branchIds(user) === null || branchIds(user).includes(id);

export const storedBranchIds = alias => `COALESCE(${alias}.branch_ids, CASE WHEN ${alias}.branch_id IS NOT NULL THEN ARRAY[${alias}.branch_id] END)`;

export function activeBranchIds(alias) {
  const stored = storedBranchIds(alias);
  return `(CASE WHEN ${stored} IS NOT NULL THEN ARRAY(SELECT branch.id FROM branches branch
    WHERE branch.id=ANY(${stored}) AND branch.active AND branch.deleted_at IS NULL ORDER BY branch.id) END)`;
}
