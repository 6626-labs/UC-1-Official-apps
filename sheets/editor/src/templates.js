// Templates for a new workbook.
import { Book } from './engine/book.js';
import { dateToSerial } from './engine/core.js';
import { fromRange } from './editor/charts.js';

function builder(name, sheetName = 'Sheet 1') {
  const b = Book.blank(sheetName);
  b.begin();
  const S = (st) => b.internStyle(st);
  const at = (sh) => (addr, v, st = {}) => {
    const m = /^([A-Z]+)(\d+)$/.exec(addr);
    const c = [...m[1]].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0) - 1, r = +m[2] - 1;
    const isF = typeof v === 'string' && v.startsWith('=');
    b.setCell(sh, r, c, { v: isF ? null : v, f: isF ? v.slice(1) : null, s: Object.keys(st).length ? S(st) : 0, n: null });
  };
  return { b, S, at, sh: b.sheets[0], done: () => { b.commit({ noUndo: true }); b.undoStack = []; b.resetTracking(); return b; } };
}
const money = '"$"#,##0.00;-"$"#,##0.00';
const money0 = '"$"#,##0;-"$"#,##0';
const head = { b: true, fc: '#ffffff', bg: '#2f5597' };
const title = { fs: 20, b: true, fc: '#1d1d1f' };
const sub = { fc: '#6e6e73' };
const total = { b: true, bt: 'thin #2f5597', bb: 'double #2f5597' };
const widths = (b, sh, list) => { sh.colW = new Map(list.map((w, i) => [i, w])); sh.rowH.set(0, 36); sh.layoutVersion++; };

export const TEMPLATES = [
  { id: 'blank', name: 'Blank', desc: 'An empty workbook.', make: () => Book.blank('Sheet 1') },
  {
    id: 'budget', name: 'Budget', desc: 'Monthly income and expenses with totals and a chart.',
    make() {
      const { b, at, sh, done } = builder('Budget', 'Budget');
      const s = at(sh);
      s('A1', 'Monthly budget', title); s('A2', 'Planned and actual amounts. Change the blue cells.', sub);
      ['Category', 'Planned', 'Actual', 'Difference'].forEach((t, i) => s(String.fromCharCode(65 + i) + '4', t, { ...head, ha: i ? 'right' : undefined }));
      s('A5', 'Income', { b: true });
      const inc = [['Salary', 5200, 5200], ['Freelance', 800, 1150], ['Other income', 100, 40]];
      inc.forEach(([n, p, a], i) => { const r = 6 + i; s('A' + r, n); s('B' + r, p, { nf: money, fc: '#1f4e9c' }); s('C' + r, a, { nf: money, fc: '#1f4e9c' }); s('D' + r, `=C${r}-B${r}`, { nf: money }); });
      s('A9', 'Total income', total); s('B9', '=SUM(B6:B8)', { ...total, nf: money }); s('C9', '=SUM(C6:C8)', { ...total, nf: money }); s('D9', '=C9-B9', { ...total, nf: money });
      s('A11', 'Expenses', { b: true });
      const ex = [['Rent', 1800, 1800], ['Groceries', 600, 655.4], ['Utilities', 220, 198.75], ['Transport', 250, 231], ['Insurance', 180, 180], ['Dining out', 200, 268.2], ['Savings', 1000, 1000], ['Other', 300, 142.6]];
      ex.forEach(([n, p, a], i) => { const r = 12 + i; s('A' + r, n); s('B' + r, p, { nf: money, fc: '#1f4e9c' }); s('C' + r, a, { nf: money, fc: '#1f4e9c' }); s('D' + r, `=B${r}-C${r}`, { nf: money + ';[Red]-"$"#,##0.00' }); });
      s('A20', 'Total expenses', total); s('B20', '=SUM(B12:B19)', { ...total, nf: money }); s('C20', '=SUM(C12:C19)', { ...total, nf: money }); s('D20', '=B20-C20', { ...total, nf: money });
      s('A22', 'Left over', { b: true, fs: 13 }); s('B22', '=B9-B20', { b: true, nf: money }); s('C22', '=C9-C20', { b: true, nf: money, fs: 13 });
      widths(b, sh, [170, 110, 110, 110]);
      sh.frozen = { r: 4, c: 0 };
      sh.cf = [{ ranges: [{ r1: 11, c1: 3, r2: 18, c2: 3 }], type: 'cell', op: 'lt', a: '0', style: { bg: '#ffc7ce', fc: '#9c0006' } }];
      const spec = fromRange(b, sh, { r1: 10, c1: 0, r2: 18, c2: 2 }, false);
      sh.charts = [{ id: 'c1', type: 'bar', x: 520, y: 60, w: 460, h: 330, title: 'Expenses: planned and actual', legend: 'bottom', grid: true, ...spec, cats: "Budget!$A$12:$A$19", series: [{ name: 'Budget!$B$4', ref: 'Budget!$B$12:$B$19' }, { name: 'Budget!$C$4', ref: 'Budget!$C$12:$C$19' }] }];
      return done();
    },
  },
  {
    id: 'invoice', name: 'Invoice', desc: 'An invoice with line items, tax and a total due.',
    make() {
      const { b, at, sh, done } = builder('Invoice', 'Invoice');
      const s = at(sh);
      s('A1', 'INVOICE', { fs: 26, b: true, fc: '#2f5597' });
      s('A3', 'Your company', { b: true }); s('A4', '123 Main Street'); s('A5', 'City, Province A1B 2C3'); s('A6', 'hello@example.com', sub);
      s('E3', 'Invoice no.', { b: true, ha: 'right' }); s('F3', 'INV-0042', { ha: 'right' });
      s('E4', 'Date', { b: true, ha: 'right' }); s('F4', '=TODAY()', { nf: 'mmm d, yyyy', ha: 'right' });
      s('E5', 'Due', { b: true, ha: 'right' }); s('F5', '=F4+30', { nf: 'mmm d, yyyy', ha: 'right' });
      s('A8', 'Bill to', { b: true, fc: '#2f5597' }); s('A9', 'Customer name'); s('A10', 'Customer address');
      ['Description', '', '', 'Quantity', 'Unit price', 'Amount'].forEach((t, i) => s(String.fromCharCode(65 + i) + '12', t, { ...head, ha: i >= 3 ? 'right' : undefined }));
      const items = [['Design work', 12, 85], ['Development', 30, 95], ['Hosting (12 months)', 1, 240], ['', null, null], ['', null, null], ['', null, null]];
      items.forEach(([d, q, p], i) => { const r = 13 + i; s('A' + r, d || null); if (q != null) s('D' + r, q, { ha: 'right' }); if (p != null) s('E' + r, p, { nf: money }); s('F' + r, `=IF(D${r}="","",D${r}*E${r})`, { nf: money, bb: 'thin #d9d9d9' }); });
      sh.merges = items.map((_, i) => ({ r1: 12 + i, c1: 0, r2: 12 + i, c2: 2 }));
      s('E20', 'Subtotal', { ha: 'right' }); s('F20', '=SUM(F13:F18)', { nf: money });
      s('D21', 'Tax rate', { ha: 'right', fc: '#6e6e73' }); s('E21', 0.13, { nf: '0%', ha: 'right' }); s('F21', '=F20*E21', { nf: money });
      s('E22', 'Total due', { b: true, ha: 'right', fs: 13 }); s('F22', '=F20+F21', { b: true, nf: money, fs: 13, bt: 'thin #2f5597', bb: 'double #2f5597' });
      s('A25', 'Thank you for your business. Payment within 30 days.', sub);
      widths(b, sh, [150, 80, 80, 90, 110, 120]);
      sh.gridlines = false;
      return done();
    },
  },
  {
    id: 'expenses', name: 'Expense report', desc: 'Expenses by date and category with a summary.',
    make() {
      const { b, at, sh, done } = builder('Expense report', 'Expenses');
      const s = at(sh);
      s('A1', 'Expense report', title); s('A2', 'Employee: Your name · Period: this month', sub);
      ['Date', 'Description', 'Category', 'Payment', 'Amount'].forEach((t, i) => s(String.fromCharCode(65 + i) + '4', t, { ...head, ha: i === 4 ? 'right' : undefined }));
      const y = new Date().getFullYear(), m = new Date().getMonth() + 1;
      const rows = [[2, 'Taxi to client', 'Travel', 'Card', 38.5], [3, 'Lunch with client', 'Meals', 'Card', 64.2], [5, 'Train tickets', 'Travel', 'Card', 129], [8, 'Hotel, 2 nights', 'Lodging', 'Card', 412.8], [9, 'Printer paper', 'Supplies', 'Cash', 18.99], [12, 'Conference fee', 'Training', 'Transfer', 350], [15, 'Dinner', 'Meals', 'Card', 47.35]];
      rows.forEach(([d, desc, cat, pay, amt], i) => { const r = 5 + i; s('A' + r, dateToSerial(y, m, d), { nf: 'mmm d, yyyy' }); s('B' + r, desc); s('C' + r, cat); s('D' + r, pay); s('E' + r, amt, { nf: money }); });
      s('D13', 'Total', { b: true, ha: 'right' }); s('E13', '=SUBTOTAL(9,E5:E12)', { ...total, nf: money });
      s('G4', 'Category', head); s('H4', 'Total', { ...head, ha: 'right' });
      ['Travel', 'Meals', 'Lodging', 'Supplies', 'Training'].forEach((c, i) => { s('G' + (5 + i), c); s('H' + (5 + i), `=SUMIFS($E$5:$E$12,$C$5:$C$12,G${5 + i})`, { nf: money }); });
      widths(b, sh, [110, 200, 100, 90, 100, 30, 110, 100]);
      sh.dv = [{ ranges: [{ r1: 4, c1: 2, r2: 200, c2: 2 }], type: 'list', list: 'Travel, Meals, Lodging, Supplies, Training, Other', dropdown: true, allowBlank: true, errorStyle: 'warning', errorMsg: 'Pick a category from the list.' }];
      sh.filter = { r1: 3, c1: 0, r2: 11, c2: 4, cols: {} };
      sh.frozen = { r: 4, c: 0 };
      sh.charts = [{ id: 'c1', type: 'donut', x: 780, y: 60, w: 340, h: 280, title: 'By category', legend: 'right', cats: 'Expenses!$G$5:$G$9', series: [{ name: 'Expenses!$H$4', ref: 'Expenses!$H$5:$H$9' }] }];
      return done();
    },
  },
  {
    id: 'tracker', name: 'Project tracker', desc: 'Tasks with owners, dates, status and progress.',
    make() {
      const { b, at, sh, done } = builder('Project tracker', 'Tasks');
      const s = at(sh);
      s('A1', 'Project tracker', title); s('A2', '=COUNTIF(E5:E30,"Done")&" of "&COUNTA(A5:A30)&" tasks done"', sub);
      ['Task', 'Owner', 'Start', 'Due', 'Status', 'Progress', 'Days left'].forEach((t, i) => s(String.fromCharCode(65 + i) + '4', t, head));
      const today = Math.floor((Date.now() - Date.UTC(1899, 11, 30)) / 86400000);
      const tasks = [['Kick-off meeting', 'Alex', -10, -9, 'Done', 1], ['Requirements', 'Sam', -9, -2, 'Done', 1], ['Design', 'Lee', -3, 5, 'In progress', 0.6], ['Build', 'Alex', 2, 20, 'Not started', 0], ['Testing', 'Sam', 15, 25, 'Not started', 0], ['Launch', 'Lee', 26, 28, 'Not started', 0]];
      tasks.forEach(([t, o, st, du, stat, p], i) => { const r = 5 + i; s('A' + r, t); s('B' + r, o); s('C' + r, today + st, { nf: 'mmm d' }); s('D' + r, today + du, { nf: 'mmm d' }); s('E' + r, stat); s('F' + r, p, { nf: '0%' }); s('G' + r, `=IF(E${r}="Done","",D${r}-TODAY())`, { nf: '0' }); });
      widths(b, sh, [200, 90, 80, 80, 110, 90, 80]);
      sh.dv = [{ ranges: [{ r1: 4, c1: 4, r2: 100, c2: 4 }], type: 'list', list: 'Not started, In progress, Blocked, Done', dropdown: true, allowBlank: true }];
      sh.cf = [
        { ranges: [{ r1: 4, c1: 4, r2: 100, c2: 4 }], type: 'text', op: 'contains', text: 'Done', style: { bg: '#c6efce', fc: '#006100' } },
        { ranges: [{ r1: 4, c1: 4, r2: 100, c2: 4 }], type: 'text', op: 'contains', text: 'Blocked', style: { bg: '#ffc7ce', fc: '#9c0006' } },
        { ranges: [{ r1: 4, c1: 4, r2: 100, c2: 4 }], type: 'text', op: 'contains', text: 'In progress', style: { bg: '#ffeb9c', fc: '#9c5700' } },
        { ranges: [{ r1: 4, c1: 5, r2: 100, c2: 5 }], type: 'bar', color: '#34c759' },
        { ranges: [{ r1: 4, c1: 6, r2: 100, c2: 6 }], type: 'cell', op: 'lt', a: '0', style: { fc: '#d70015', b: true } },
      ];
      sh.frozen = { r: 4, c: 1 };
      return done();
    },
  },
  {
    id: 'loan', name: 'Loan calculator', desc: 'Monthly payment and a full amortisation schedule.',
    make() {
      const { b, at, sh, done } = builder('Loan calculator', 'Loan');
      const s = at(sh);
      const input = { fc: '#1f4e9c', bg: '#eef4ff', bb: 'thin #9db3e0' };
      s('A1', 'Loan calculator', title); s('A2', 'Change the blue cells.', sub);
      s('A4', 'Loan amount'); s('B4', 250000, { ...input, nf: money0 });
      s('A5', 'Annual interest rate'); s('B5', 0.0549, { ...input, nf: '0.00%' });
      s('A6', 'Term in years'); s('B6', 25, input);
      s('A7', 'Payments per year'); s('B7', 12, input);
      s('A9', 'Payment', { b: true }); s('B9', '=-PMT(B5/B7,B6*B7,B4)', { b: true, nf: money, fs: 13 });
      s('A10', 'Total paid'); s('B10', '=B9*B6*B7', { nf: money });
      s('A11', 'Total interest'); s('B11', '=B10-B4', { nf: money });
      ['No.', 'Payment', 'Principal', 'Interest', 'Balance'].forEach((t, i) => s(String.fromCharCode(68 + i) + '4', t, { ...head, ha: 'right' }));
      s('D5', '=SEQUENCE(B6*B7)');
      s('E5', '=IF(D5:D304="","",$B$9)', { nf: money });
      s('F5', '=IF(D5:D304="","",-PPMT($B$5/$B$7,D5:D304,$B$6*$B$7,$B$4))', { nf: money });
      s('G5', '=IF(D5:D304="","",-IPMT($B$5/$B$7,D5:D304,$B$6*$B$7,$B$4))', { nf: money });
      s('H5', '=IF(D5:D304="","",$B$4+CUMPRINC($B$5/$B$7,$B$6*$B$7,$B$4,1,D5:D304,0))', { nf: money });
      widths(b, sh, [160, 120, 24, 60, 100, 100, 100, 120]);
      sh.frozen = { r: 4, c: 0 };
      return done();
    },
  },
  {
    id: 'sales', name: 'Sales dashboard', desc: 'Monthly sales by region with totals, growth and charts.',
    make() {
      const { b, at, sh, done } = builder('Sales dashboard', 'Dashboard');
      const s = at(sh);
      s('A1', 'Sales dashboard', title); s('A2', '="Updated "&TEXT(TODAY(),"mmmm d, yyyy")', sub);
      ['Month', 'North', 'South', 'East', 'West', 'Total', 'Growth'].forEach((t, i) => s(String.fromCharCode(65 + i) + '4', t, { ...head, ha: i ? 'right' : undefined }));
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const base = [42000, 38000, 51000, 33000];
      months.forEach((mo, i) => {
        const r = 5 + i;
        s('A' + r, mo);
        base.forEach((v, k) => s(String.fromCharCode(66 + k) + r, Math.round(v * (1 + i * 0.03 + Math.sin(i + k) * 0.08)), { nf: money0 }));
        s('F' + r, `=SUM(B${r}:E${r})`, { nf: money0, b: true });
        s('G' + r, i ? `=F${r}/F${r - 1}-1` : '', { nf: '0.0%;[Red]-0.0%' });
      });
      s('A17', 'Total', total); ['B', 'C', 'D', 'E', 'F'].forEach((c) => s(c + '17', `=SUM(${c}5:${c}16)`, { ...total, nf: money0 }));
      s('I4', 'Key figures', { b: true, fs: 13 });
      s('I5', 'Year total'); s('J5', '=F17', { nf: money0, b: true });
      s('I6', 'Best month'); s('J6', '=INDEX(A5:A16,MATCH(MAX(F5:F16),F5:F16,0))', { b: true });
      s('I7', 'Best region'); s('J7', '=INDEX(B4:E4,MATCH(MAX(B17:E17),B17:E17,0))', { b: true });
      s('I8', 'Average month'); s('J8', '=AVERAGE(F5:F16)', { nf: money0 });
      widths(b, sh, [70, 95, 95, 95, 95, 105, 75, 24, 110, 110]);
      sh.cf = [{ ranges: [{ r1: 4, c1: 5, r2: 15, c2: 5 }], type: 'scale', colors: ['#ffffff', '#63be7b'] }];
      sh.charts = [
        { id: 'c1', type: 'column', stacked: true, x: 40, y: 400, w: 520, h: 300, title: 'Sales by region', legend: 'bottom', grid: true, cats: 'Dashboard!$A$5:$A$16', series: ['B', 'C', 'D', 'E'].map((c) => ({ name: `Dashboard!$${c}$4`, ref: `Dashboard!$${c}$5:$${c}$16` })) },
        { id: 'c2', type: 'line', x: 580, y: 400, w: 420, h: 300, title: 'Monthly total', legend: 'none', grid: true, cats: 'Dashboard!$A$5:$A$16', series: [{ name: 'Dashboard!$F$4', ref: 'Dashboard!$F$5:$F$16' }] },
      ];
      sh.frozen = { r: 4, c: 1 };
      return done();
    },
  },
];
