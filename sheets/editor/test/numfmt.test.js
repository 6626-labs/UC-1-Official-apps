// Number format rendering, compared with what Excel shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatValue, formatText, general, changeDecimals, isDateFormat } from '../src/engine/numfmt.js';
import { parseInput } from '../src/engine/core.js';

const cases = [
  [0.333333333333, 'General', '0.333333333'],
  [1234567890123, 'General', '1.23457E+12'],
  [123.456789012, 'General', '123.456789'],
  [-0.5, 'General', '-0.5'],
  [1234.5, '#,##0.00', '1,234.50'],
  [1234.5, '#,##0', '1,235'],
  [-1234.5, '#,##0.00', '-1,234.50'],
  [0.1234, '0.00%', '12.34%'],
  [5, '0%', '500%'],
  [1234567, '0.00E+00', '1.23E+06'],
  [0.000123, '0.0E+0', '1.2E-4'],
  [12345, '##0.0E+0', '12.3E+3'],
  [1.5, '# ?/?', '1 1/2'],
  [0.75, '# ?/?', '3/4'],
  [3.125, '# ?/8', '3 1/8'],
  [-1234.5, '#,##0.00;[Red](#,##0.00)', '(1,234.50)'],
  [0, '#,##0.00;(#,##0.00);"zero"', 'zero'],
  [1234.5, '"$"#,##0.00', '$1,234.50'],
  [-5, '"$"#,##0.00;[Red]-"$"#,##0.00', '-$5.00'],
  [1234567, '#,##0,', '1,235'],
  [1234567, '0.0,,"M"', '1.2M'],
  [12, '000', '012'],
  [5.5, '0.00 "kg"', '5.50 kg'],
  [0.5, '#.##', '.5'],
  [2, '#.##', '2.'],
  [46362, 'yyyy-mm-dd', '2026-12-06'],
  [46362, 'm/d/yyyy', '12/6/2026'],
  [46362, 'mmm d, yyyy', 'Dec 6, 2026'],
  [46362, 'dddd', 'Sunday'],
  [46362, 'mmmmm', 'D'],
  [46362.75, 'h:mm AM/PM', '6:00 PM'],
  [46362.75, 'hh:mm:ss', '18:00:00'],
  [0.5, 'h:mm:ss.00', '12:00:00.00'],
  [1.25, '[h]:mm', '30:00'],
  [0.0034722222, '[mm]:ss', '05:00'],
  [46362.5, 'm/d/yyyy h:mm', '12/6/2026 12:00'],
  [150, '[>=100]"big";[<0]"neg";"small"', 'big'],
  [5, '[>=100]"big";[<0]"neg";"small"', 'small'],
  [1234.56, '[$€-x-euro2] #,##0.00', '€ 1,234.56'],
];

test('number formats render like Excel', () => {
  for (const [v, f, want] of cases) assert.equal(formatText(v, f), want, `${v} with ${f}`);
});

test('accounting fill, colours and text sections', () => {
  const acc = '_("$"* #,##0.00_);_("$"* (#,##0.00);_("$"* "-"??_);_(@_)';
  const a = formatValue(1234.5, acc);
  assert.equal(a.fill.left, ' $');
  assert.equal(a.fill.right, '1,234.50 ');
  assert.equal(formatValue(-3, acc).fill.right, '(3.00)');
  assert.equal(formatValue(0, acc).fill.right.trim(), '-');
  assert.equal(formatValue(-1, '0;[Red]0').color, '#ff0000');
  assert.equal(formatText('abc', '0;0;0;"<"@">"'), '<abc>');
  assert.equal(formatText('abc', '0.00'), 'abc');
  assert.equal(formatText(true, '0'), 'TRUE');
});

test('helpers', () => {
  assert.equal(general(1e-10), '1E-10');
  assert.equal(changeDecimals('#,##0.00', 1), '#,##0.000');
  assert.equal(changeDecimals('0.0%', -1), '0%');
  assert.equal(changeDecimals('General', 1, 3.5), '0.00');
  assert.ok(isDateFormat('d-mmm-yy'));
  assert.ok(!isDateFormat('#,##0'));
  assert.deepEqual(parseInput('$1,234.50'), { v: 1234.5, fmt: '"$"#,##0.00' });
  assert.deepEqual(parseInput('12%'), { v: 0.12, fmt: '0%' });
  assert.equal(parseInput('2026-12-06').v, 46362);
  assert.equal(parseInput('12/6/2026').fmt, 'm/d/yyyy');
  assert.equal(parseInput('6 Dec 2026').v, 46362);
  assert.equal(parseInput('9:30 PM').v, 0.8958333333333334);
  assert.equal(parseInput("'123").v, '123');
  assert.equal(parseInput('(42)').v, -42);
  assert.equal(parseInput('1 1/2').v, 1.5);
  assert.equal(parseInput('hello').v, 'hello');
  assert.equal(parseInput('TRUE').v, true);
});
