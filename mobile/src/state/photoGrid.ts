// Split items into rows of `perRow` for a grid rendered via FlatList/SectionList rows.
export function chunkRows<T>(items: T[], perRow: number): T[][] {
  if (perRow < 1) return [items.slice()];
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += perRow) {
    rows.push(items.slice(i, i + perRow));
  }
  return rows;
}
