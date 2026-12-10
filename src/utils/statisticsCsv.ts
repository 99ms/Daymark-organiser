export type CsvValue = string | number | boolean | null | undefined;

/** Escape a value for RFC 4180-style CSV and neutralize spreadsheet formulas in labels. */
export function csvCell(value: CsvValue) {
  if (value === null || value === undefined) return '';
  const raw = String(value);
  const safe = typeof value === 'string' && /^(?:\s*[=+\-@＝＋－＠]|[\t\r\n])/.test(raw) ? "'" + raw : raw;
  return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

export function toCsv(rows: readonly (readonly CsvValue[])[]) {
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export function statisticsCsv(report: string, from: string, through: string, rows: readonly (readonly CsvValue[])[], limitation: string) {
  return toCsv([
    ['Daymark Organiser Statistics', report],
    ['Date range', `${from} through ${through}`],
    ['Units', 'Durations are seconds unless a column says otherwise. Rates are percentages.'],
    ['Historical limitations', limitation],
    [],
    ...rows,
  ]);
}

export function statisticsFilename(report: string, from: string, through: string) {
  const safe = report.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `daymark-${safe}-${from}-to-${through}.csv`;
}

export function downloadStatisticsCsv(report: string, from: string, through: string, csv: string) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  link.href = url;
  link.download = statisticsFilename(report, from, through);
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
