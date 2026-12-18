export const workflowDetailLimit = 100;

export function calculationSources(calculation) {
  return calculation.type === 'sum' ? calculation.fields : [calculation.field].filter(Boolean);
}

function sum(values) {
  const numbers = values.filter(Number.isFinite);
  if (numbers.length) return numbers.reduce((total, number) => total + Math.round(number * 10000), 0) / 10000;
}

export function calculateWorkflowNumber(calculation, read) {
  if (calculation.type === 'sum') return sum(calculation.fields.map(read));
  const rows = read(calculation.field);
  if (!Array.isArray(rows) || !rows.some(row => row.category && Number.isFinite(row.amount))) return;
  return sum(rows.filter(row => row.category && (!calculation.category || row.category === calculation.category))
    .map(row => row.amount)) ?? 0;
}
