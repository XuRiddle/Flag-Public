const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
function load(name) {
  const file = path.resolve(__dirname, '../src', name + '.ts'), exports = {};
  const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  new Function('exports', 'require', code)(exports, name => name.startsWith('.') ? load(name) : require(name));
  return exports;
}
const calendar = load('calendar');
const item = (id, date, scheduledAt, other = {}) => ({ id, sessionDate: date, scheduledAt, name: id, sessionType: 'TRAINING', trainingPeriod: 'WEEKDAY', status: 'OPEN', ...other });

test('月历固定六周并从周一开始，闰日、跨年和周日边界保持正确', () => {
  const february = calendar.calendarRange('2028-02-29', 'month');
  assert.equal(february.days.length, 42); assert.equal(february.from, '2028-01-31');
  assert.ok(february.days.includes('2028-02-29'));
  assert.equal(calendar.calendarRange('2027-01-03', 'week').from, '2026-12-28');
  assert.equal(calendar.calendarRange('2027-01-03', 'week').to, '2027-01-03');
  assert.deepEqual(calendar.calendarRange('2026-10-19', 'day').days, ['2026-10-19']);
});
test('月份切换不溢出月底，所有日期运算与本机时区无关', () => {
  assert.equal(calendar.shiftMonths('2026-03-31', -1), '2026-02-28');
  assert.equal(calendar.shiftMonths('2028-01-31', 1), '2028-02-29');
  assert.equal(calendar.shiftMonths('2026-12-31', 1), '2027-01-31');
  assert.equal(calendar.shiftDays('2026-12-31', 1), '2027-01-01');
  assert.equal(calendar.calendarToday(new Date('2026-10-18T16:01:00Z')), '2026-10-19');
  assert.equal(calendar.calendarMinutes(item('a', '', '2026-10-18T23:15:00Z')), 435);
  assert.equal(calendar.calendarMinutes(item('b', '', null)), null);
});
test('同日同时间不同场次完整保留，待定时间放在最后，午夜集合不误归为待定', () => {
  const items = [item('untimed', '2026-10-19', null), item('b', '2026-10-19', '2026-10-19T10:00:00Z'),
    item('a', '2026-10-19', '2026-10-19T10:00:00Z'), item('midnight', '2026-10-19', '2026-10-18T16:00:00Z')];
  assert.deepEqual(calendar.groupCalendar(items).get('2026-10-19').map(i => i.id), ['midnight', 'a', 'b', 'untimed']);
  assert.equal(calendar.calendarMinutes(items[3]), 0);
});
test('日历分类、搜索和取消筛选可组合，关闭与封账历史仍然可见', () => {
  const items = [item('普通晨练', '2026-10-10', null, { status: 'CLOSED', finalizedAt: '2026-10-11' }),
    item('备赛', '2026-10-19', null, { targetGroupId: 'g', targetGroupName: '市赛组' }),
    item('任务', '2026-10-20', null, { sessionType: 'TASK', status: 'CANCELLED' })];
  assert.deepEqual(calendar.filterCalendar(items, ['training', 'special', 'task'], '', false).map(i => i.id), ['普通晨练', '备赛']);
  assert.deepEqual(calendar.filterCalendar(items, ['special'], ' 市赛 ', false).map(i => i.id), ['备赛']);
  assert.deepEqual(calendar.filterCalendar(items, ['task'], '', true).map(i => i.id), ['任务']);
  assert.equal(calendar.filterCalendar(items, [], '', true).length, 0);
  assert.equal(calendar.calendarStatus(items[0]), '已封账'); assert.equal(calendar.calendarStatus(items[2]), '已取消');
});

const timed = (id, start, end) => item(id, '2026-10-19', `2026-10-19T${start}:00+08:00`, {
  endsAt: end ? `2026-10-19T${end}:00+08:00` : null,
});
test('非整点训练按分钟定位，半小时与两小时高度成比例，短场次保留真实时段', () => {
  const blocks = calendar.layoutCalendarDay([timed('a', '06:45', '07:15'), timed('b', '08:20', '10:20'), timed('c', '23:58', '23:59')]);
  assert.deepEqual(blocks.map(b => [b.start, b.end]), [[405, 435], [500, 620], [1438, 1439]]);
  assert.equal(calendar.calendarBlockStyle(blocks[0]).top, '540px');
  assert.equal(calendar.calendarBlockStyle(blocks[0]).height, '39px');
  assert.equal(calendar.calendarBlockStyle(blocks[1]).height, '159px');
  assert.ok(blocks.every(b => b.hasEnd && b.columns === 1));
});
test('重叠及链式交叠分列，相接场次复用列，独立时段恢复整列宽度', () => {
  const blocks = calendar.layoutCalendarDay([timed('c', '09:45', '10:15'), timed('b', '09:30', '10:30'),
    timed('a', '09:00', '10:00'), timed('d', '10:30', '11:00'), timed('e', '11:00', '12:00')]);
  assert.deepEqual(blocks.map(b => [b.session.id, b.column, b.columns]), [['a',0,3], ['b',1,3], ['c',2,3], ['d',0,1], ['e',0,1]]);
  const adjacent = calendar.layoutCalendarDay([timed('a', '06:00', '06:30'), timed('b', '06:30', '07:00')]);
  assert.ok(adjacent.every(b => b.columns === 1));
  assert.deepEqual(calendar.layoutCalendarDay([...blocks.map(b => b.session)].reverse()), blocks);
});
test('缺少结束时间的历史场次标记待定，未定开始时间仍在待定栏，午夜不丢失', () => {
  const blocks = calendar.layoutCalendarDay([timed('old', '00:00'), timed('last', '23:59'), item('unknown', '2026-10-19', null)]);
  assert.equal(blocks.length, 2); assert.equal(blocks[0].start, 0);
  assert.ok(blocks.every(b => !b.hasEnd)); assert.equal(blocks[1].end, 1440);
  assert.equal(calendar.calendarEndMinutes(blocks[0].session), null);
  const lastStyle = calendar.calendarBlockStyle(blocks[1]);
  assert.ok(parseFloat(lastStyle.top) + parseFloat(lastStyle.height) <= 24 * calendar.calendarHourHeight);
});

test('日期之外的时段说明统一显示起止时间，历史结束未知可明确标注', () => {
  const { sessionTimeLabel } = load('training-schedule');
  assert.equal(sessionTimeLabel(timed('a','06:45','08:20')), '06:45–08:20');
  assert.equal(sessionTimeLabel(timed('old','00:00')), '00:00');
  assert.equal(sessionTimeLabel(timed('old','00:00'), true), '00:00 · 结束待定');
  assert.equal(sessionTimeLabel({ scheduledAt: null, endsAt: null }), '时间待定');
});
test('密集排期中任意两个实际重叠的场次均不会占用同一列', () => {
  const clock = minute => `${String(Math.floor(minute/60)).padStart(2,'0')}:${String(minute%60).padStart(2,'0')}`;
  const blocks = calendar.layoutCalendarDay(Array.from({length:80}, (_,i) => {
    const start = 360 + (i * 47) % 700; return timed(String(i), clock(start), clock(start + 10 + (i * 29) % 180));
  }));
  for (let i=0;i<blocks.length;i++) for (let j=i+1;j<blocks.length;j++) {
    if (blocks[i].start < blocks[j].end && blocks[j].start < blocks[i].end) {
      assert.notEqual(blocks[i].column, blocks[j].column);
      assert.equal(blocks[i].columns, blocks[j].columns);
    }
  }
});
