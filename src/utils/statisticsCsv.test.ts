import test from 'node:test';
import assert from 'node:assert/strict';
import { csvCell, statisticsCsv, statisticsFilename, toCsv } from './statisticsCsv.ts';

test('CSV escaping preserves Unicode, commas, quotes and newlines', () => {
  assert.equal(csvCell('café, "quoted"\nnext'), '"café, ""quoted""\nnext"');
  assert.equal(toCsv([['label', 'value'], ['α', 2]]), 'label,value\r\nα,2\r\n');
});

test('CSV export neutralizes formula-like user labels while retaining numeric negatives', () => {
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvCell('-label'), "'-label");
  assert.equal(csvCell('  =SUM(A1)'), "'  =SUM(A1)");
  assert.equal(csvCell('＠測試'), "'＠測試");
  assert.equal(csvCell('\tvalue'), "'\tvalue");
  assert.equal(csvCell(-3), '-3');
});

test('CSV metadata distinguishes unavailable values and produces descriptive filenames', () => {
  const csv = statisticsCsv('Time allocation', '2026-12-01', '2026-12-07', [['Metric', 'Value'], ['Rate', null]], 'Past classifications are not immutable snapshots.');
  assert.match(csv, /Time allocation/);
  assert.match(csv, /Past classifications/);
  assert.match(csv, /Metric,Value/);
  assert.equal(statisticsFilename('Task estimation accuracy', '2026-12-01', '2026-12-07'), 'daymark-task-estimation-accuracy-2026-12-01-to-2026-12-07.csv');
});
