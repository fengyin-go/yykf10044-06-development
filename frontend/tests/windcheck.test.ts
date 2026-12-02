// 端到端校验：大风支撑复检门槛、复检触发单派工/领取/办结与气候记录回写。
// 通过 esbuild 打包后由 node 运行，数据层在无 window 环境下走内存缓存，同进程内可复现刷新效果。
import { strict as assert } from 'node:assert'

import {
  createEntry,
  exportEntries,
  listEntries,
  resetModule,
  runAction,
  updateEntry,
} from '@/api/local-service'
import { listRows, saveRows } from '@/data/local-store'
import * as wind from '@/domain/windcheck'
import type { EntryRow } from '@/data/types'

let passed = 0
function check(name: string, fn: () => void) {
  fn()
  passed += 1
  console.log(`✓ ${name}`)
}

function row(key: string, id: number): EntryRow {
  const found = listRows(key).find((item) => Number(item.id) === id)
  if (!found) throw new Error(`${key}#${id} 不存在`)
  return found
}

function ticketRows(): EntryRow[] {
  return listRows('windcheck')
}

// 回到播种数据，模拟首次打开。
resetModule('climate')
resetModule('stake')
saveRows('windcheck', [])

const shift = '2026-12-02 午班'

// --- 播种数据核对 ---
check('播种：F6 初报 8 级、N8 独立 8 级、E4 留空、E3 属别时段', () => {
  assert.equal(String(row('climate', 1)['登记编号']), 'F6')
  assert.equal(String(row('climate', 1)['阵风风级']), '8级')
  assert.equal(String(row('climate', 2)['登记编号']), 'N8')
  assert.equal(String(row('climate', 3)['阵风风级']).trim(), '')
  assert.equal(String(row('climate', 4)['观测时段']), '2026-12-01 午班')
  assert.equal(wind.currentShift(listRows('climate')), shift)
})

// --- 更正前评估：F6 仍是 8 级时，跨界竹桩桩脚、牵绳都达标（仅核对评估函数，不派单） ---
check('更正前：F6=8 级时跨界竹桩两个部件均达竹桩 7 级门槛', () => {
  const eval0 = wind.evaluateStake(row('stake', 1), listRows('climate'), shift)
  assert.equal(eval0.eligible, true)
  assert.deepEqual(eval0.eligibleParts.map((p) => p.part), ['桩脚', '牵绳'])
  assert.equal(eval0.eligibleParts[0].adoptedCode, 'F6')
  assert.equal(eval0.eligibleParts[1].adoptedCode, 'N8')
})

// --- 在气候记录列表页更正 F6：8 级 -> 6 级，刷新支撑桩待办 ---
check('更正 F6 为 6 级后保存成功，状态与其余字段不变', () => {
  const f6 = row('climate', 1)
  const result = updateEntry('climate', 1, {
    ...Object.fromEntries(
      ['记录日期', '阵风风级', '观测时段', '观测分区', '覆盖部件', '最高温度', '最低温度', '降雨量毫米', '登记编号', '负责人', '附注', '复检回写'].map((f) => [f, String(f6[f] ?? '')]),
    ),
    阵风风级: '6级',
    附注: '核实后南区实际阵风6级',
  })
  assert.equal(result.ok, true, result.message)
  assert.equal(String(row('climate', 1)['阵风风级']), '6级')
  assert.equal(String(row('climate', 1)['status']), '待确认')
  // 刷新支撑桩待办：此时还没有任何触发单，派生列显示 —
  const todo = listEntries('stake')
  assert.equal(todo.items.find((r) => Number(r.id) === 1)!['复检触发单'], '—')
})

// --- 试领/试派：四根桩 ---
check('跨界竹桩 STAK-1001：桩脚 6 级不达标，牵绳经 N8 8 级达标，可派单且只含牵绳', () => {
  const result = runAction('stake', 1, '申请大风复检')
  assert.equal(result.ok, true, result.message)
  const ticket = ticketRows().find((t) => String(t['关联桩体']) === 'STAK-1001')
  assert.ok(ticket, '应生成触发单')
  assert.equal(String(ticket!['触发部件']), '牵绳')
  assert.equal(String(ticket!['受检部件']), '牵绳')
  assert.equal(String(ticket!['采用实测']), 'N8')
  assert.equal(String(ticket!['观测时段']), shift)
  assert.equal(String(ticket!['status']), '待领取')
  assert.match(String(ticket!['原实测快照']), /N8 实测阵风8级/)
  assert.doesNotMatch(String(ticket!['原实测快照']), /F6/)
})

check('同一根桩本轮只可有一张未办完的检查：重复申请被拒', () => {
  const again = runAction('stake', 1, '申请大风复检')
  assert.equal(again.ok, false)
  assert.match(again.message, /只可有一张未办完/)
  assert.equal(ticketRows().filter((t) => String(t['关联桩体']) === 'STAK-1001').length, 1)
})

check('北区独立竹桩 STAK-1002：N8 8 级达 7 级门槛，可派单', () => {
  const result = runAction('stake', 2, '申请大风复检')
  assert.equal(result.ok, true, result.message)
  const ticket = ticketRows().find((t) => String(t['关联桩体']) === 'STAK-1002')
  assert.ok(ticket)
  assert.equal(String(ticket!['触发部件']), '桩脚、牵绳')
  assert.equal(String(ticket!['采用实测']), 'N8')
})

check('北区钢桩 STAK-1003：8 级未达钢桩 9 级门槛，不能领', () => {
  const result = runAction('stake', 3, '申请大风复检')
  assert.equal(result.ok, false)
  assert.match(result.message, /未达.*9级门槛/)
  assert.equal(ticketRows().some((t) => String(t['关联桩体']) === 'STAK-1003'), false)
})

check('东区竹桩 STAK-1004：同班 E4 空白、E3 属别时段，均不得当实测，不能领', () => {
  const result = runAction('stake', 4, '申请大风复检')
  assert.equal(result.ok, false)
  assert.match(result.message, /留空|空白/)
  assert.equal(ticketRows().some((t) => String(t['关联桩体']) === 'STAK-1004'), false)
})

// --- 支撑桩待办派生列：凭实际生成的触发单显示 ---
check('刷新支撑桩待办：有单的桩显示实际触发单号与状态，无单的桩显示 —', () => {
  const todo = listEntries('stake')
  const ref1 = String(todo.items.find((r) => Number(r.id) === 1)!['复检触发单'])
  const ref2 = String(todo.items.find((r) => Number(r.id) === 2)!['复检触发单'])
  const ref3 = String(todo.items.find((r) => Number(r.id) === 3)!['复检触发单'])
  assert.match(ref1, /WIND-\d+（待领取，查：牵绳）/)
  assert.match(ref2, /WIND-\d+（待领取，查：桩脚、牵绳）/)
  assert.equal(ref3, '—')
})

// --- 班组领取：只有待领取的单可领 ---
const ticket1001 = ticketRows().find((t) => String(t['关联桩体']) === 'STAK-1001')!
check('班组领取跨界桩触发单后进入办理中，并登记办理班组', () => {
  const result = runAction('windcheck', Number(ticket1001.id), '领取检查')
  assert.equal(result.ok, true, result.message)
  const got = row('windcheck', Number(ticket1001.id))
  assert.equal(String(got['status']), '办理中')
  assert.equal(String(got['办理班组']), '现场班组')
})

check('已领取的单不能重复领取', () => {
  const dup = runAction('windcheck', Number(ticket1001.id), '领取检查')
  assert.equal(dup.ok, false)
})

check('未领取的单不能直接办结', () => {
  const ticket1002 = ticketRows().find((t) => String(t['关联桩体']) === 'STAK-1002')!
  assert.equal(String(ticket1002.status), '待领取')
  const result = runAction('windcheck', Number(ticket1002.id), '办结检查', { 受检部件: '桩脚、牵绳', 复检结论: '正常' })
  assert.equal(result.ok, false)
  assert.match(result.message, /领取后才能办结/)
})

check('待领取单可正常领取', () => {
  const ticket1002 = ticketRows().find((t) => String(t['关联桩体']) === 'STAK-1002')!
  const ok = runAction('windcheck', Number(ticket1002.id), '领取检查')
  assert.equal(ok.ok, true)
})

// --- 办结跨界桩：回写气候记录，原实测快照存档 ---
check('办结跨界桩检查：N8 记录回写采用时段/风力/受检部件，F6 不被回写', () => {
  const result = runAction('windcheck', Number(ticket1001.id), '办结检查', {
    受检部件: '牵绳',
    复检结论: '牵绳锚固正常，桩身无松动',
  })
  assert.equal(result.ok, true, result.message)
  const n8 = row('climate', 2)
  assert.match(String(n8['复检回写']), new RegExp(`触发单${String(ticket1001['触发单号'])}`))
  assert.match(String(n8['复检回写']), /时段2026-12-02 午班/)
  assert.match(String(n8['复检回写']), /采用阵风8级/)
  assert.match(String(n8['复检回写']), /受检部件牵绳/)
  const f6 = row('climate', 1)
  assert.equal(String(f6['复检回写']).trim(), '')
  const done = row('windcheck', Number(ticket1001.id))
  assert.equal(String(done['status']), '已办结')
  assert.equal(done['pending'], false)
  assert.match(String(done['原实测快照']), /N8 实测阵风8级/)
})

check('事后更正 N8 为 5 级：已办检查的原实测快照与回写均不被改写', () => {
  const n8 = row('climate', 2)
  const result = updateEntry('climate', 2, {
    ...Object.fromEntries(
      ['记录日期', '阵风风级', '观测时段', '观测分区', '覆盖部件', '最高温度', '最低温度', '降雨量毫米', '登记编号', '负责人', '附注', '复检回写'].map((f) => [f, String(n8[f] ?? '')]),
    ),
    阵风风级: '5级',
  })
  assert.equal(result.ok, true)
  const done = row('windcheck', Number(ticket1001.id))
  assert.match(String(done['原实测快照']), /实测阵风8级/)
  assert.match(String(row('climate', 2)['复检回写']), /采用阵风8级/)
})

check('已办结后该桩同班不能再次派单（原出工依据已存档）', () => {
  const result = runAction('stake', 1, '申请大风复检')
  assert.equal(result.ok, false)
  assert.match(result.message, /已办结|不再重复派单/)
})

// --- 模块管控 ---
check('复检触发单不可手工登记、不可更正（只由业务动作生成与流转）', () => {
  const created = createEntry('windcheck', { 触发单号: 'WIND-X' } as Record<string, string>)
  assert.equal(created.ok, false)
  const edited = updateEntry('windcheck', Number(ticket1001.id), { 复检结论: '篡改' } as Record<string, string>)
  assert.equal(edited.ok, false)
})

check('阵风风级允许留空登记（留空即空白实测，不能触发复检）；导出 CSV 带新增列', () => {
  const before = listRows('climate').length
  const created = createEntry('climate', {
    记录日期: '2026-12-02', 阵风风级: '', 观测时段: shift, 观测分区: '西区',
  })
  assert.equal(created.ok, true, created.message)
  assert.equal(listRows('climate').length, before + 1)
  assert.equal(String(listRows('climate').at(-1)!['阵风风级']), '')
  const csv = exportEntries('climate')
  assert.ok(csv.content.includes('阵风风级') && csv.content.includes('复检回写'))
})

// --- 规则单元测试：空白/别时段/不覆盖部件/未知材质/缺分区 ---
function syntheticClimate(overrides: Array<Partial<EntryRow>>): EntryRow[] {
  return overrides.map((item, index) => ({
    id: index + 1,
    status: '已确认',
    pending: false,
    abnormal: false,
    记录日期: '2026-12-02',
    阵风风级: '8级',
    观测时段: shift,
    观测分区: '南区',
    覆盖部件: '桩脚、牵绳',
    登记编号: `C${index + 1}`,
    ...item,
  })) as EntryRow[]
}
const bambooStake = {
  id: 99,
  status: '已确认',
  pending: false,
  abnormal: false,
  桩体编号: 'STAK-T',
  桩体材质: '竹桩',
  桩脚分区: '南区',
  牵绳分区: '北区',
} as EntryRow

check('空白阵风、非数字阵风都按无效实测处理', () => {
  const rows = syntheticClimate([{ 阵风风级: '' }, { 阵风风级: '八级（无数字）' }])
  const evalResult = wind.evaluateStake(bambooStake, rows, shift)
  assert.equal(evalResult.eligible, false)
  assert.match(evalResult.reason, /空白|留空/)
  assert.equal(wind.parseGust(''), null)
  assert.equal(wind.parseGust('  9级 '), 9)
})

check('别时段记录不能跨时段采用', () => {
  const rows = syntheticClimate([{ 观测时段: '2026-12-01 午班', 观测分区: '南区' }])
  const evalResult = wind.evaluateStake(bambooStake, rows, shift)
  assert.equal(evalResult.eligible, false)
  assert.match(evalResult.parts[0].reason, /别时段|没有实测/)
})

check('不覆盖相关部件的记录不得当该部件实测', () => {
  const rows = syntheticClimate([{ 覆盖部件: '桩脚', 观测分区: '北区' }])
  const evalResult = wind.evaluateStake(bambooStake, rows, shift)
  const guy = evalResult.parts.find((p) => p.part === '牵绳')!
  assert.equal(guy.eligible, false)
  assert.match(guy.reason, /未覆盖牵绳/)
})

check('覆盖部件为「全部」时视为覆盖桩脚与牵绳', () => {
  const rows = syntheticClimate([
    { 观测分区: '南区', 覆盖部件: '全部' },
    { 观测分区: '北区', 覆盖部件: '全部' },
  ])
  const evalResult = wind.evaluateStake(bambooStake, rows, shift)
  assert.equal(evalResult.eligible, true)
  assert.equal(evalResult.eligibleParts.length, 2)
})

check('识别不出材质的桩不设门槛，不能派单；缺少分区的桩给出明确原因', () => {
  const unknown = wind.evaluateStake({ ...bambooStake, 桩体材质: '木桩' }, syntheticClimate([]), shift)
  assert.equal(unknown.eligible, false)
  assert.match(unknown.reason, /没有大风复检门槛/)
  const noZone = wind.evaluateStake({ ...bambooStake, 桩脚分区: '', 牵绳分区: '' }, syntheticClimate([]), shift)
  assert.equal(noZone.eligible, false)
  assert.match(noZone.reason, /未登记桩脚分区|无法匹配/)
})

check('门槛取值：竹桩 7 级、钢桩 9 级', () => {
  assert.equal(wind.materialThreshold('竹桩')?.threshold, 7)
  assert.equal(wind.materialThreshold('镀锌钢桩')?.threshold, 9)
  assert.equal(wind.materialThreshold('木桩'), null)
})

check('多笔同班独立实测取最高有效等级判定', () => {
  const rows = syntheticClimate([
    { 登记编号: 'C1', 阵风风级: '6级', 观测分区: '南区' },
    { 登记编号: 'C2', 阵风风级: '8级', 观测分区: '南区' },
  ])
  const evalResult = wind.evaluateStake(bambooStake, rows, shift)
  const foot = evalResult.parts.find((p) => p.part === '桩脚')!
  assert.equal(foot.eligible, true)
  assert.equal(foot.adoptedCode, 'C2')
  assert.equal(foot.adoptedLevel, 8)
})

console.log(`\n全部 ${passed} 项校验通过`)
