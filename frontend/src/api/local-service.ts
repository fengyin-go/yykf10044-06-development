import { MODULE_BY_KEY } from '@/data/modules'
import { allRows, listRows, resetRows, saveRows } from '@/data/local-store'
import type { ActionResult, EntryRow, ModuleMeta, OverviewResult, PageResult } from '@/data/types'
import { domainFor } from '@/domain'
import * as windcheckDomain from '@/domain/windcheck'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) {
    throw new Error(`没有登记名为 ${key} 的业务模块`)
  }
  return meta
}

function isCustomAction(meta: ModuleMeta, action: string): boolean {
  return (meta.customActions ?? []).includes(action)
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (pairs.length === 0) {
    return rows
  }
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

/** 支撑桩待办里挂上实际生成的复检触发单，班组凭此领取实际桩体检查。 */
function withTriggerRefs(rows: EntryRow[]): EntryRow[] {
  const tickets = listRows('windcheck')
  return rows.map((row) => {
    const stakeCode = String(row["桩体编号"] ?? '')
    const mine = tickets.filter((ticket) => String(ticket["关联桩体"] ?? '') === stakeCode)
    if (!mine.length) return { ...row, 复检触发单: '—' }
    const text = mine
      .map((ticket) => `${String(ticket["触发单号"])}（${String(ticket.status)}，查：${String(ticket["受检部件"] ?? '')}）`)
      .join('；')
    return { ...row, 复检触发单: text }
  })
}

export function listEntries(key: string, filters: Record<string, string> = {}): PageResult {
  const source = key === 'stake' ? withTriggerRefs(listRows(key)) : listRows(key)
  const matched = filterRows(source, filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  if (meta.creatable === false) {
    return { ok: false, message: `${meta.entity}由业务动作生成，不支持手工登记` }
  }
  const missing = domainFor(key).validate(values)
  if (missing.length) {
    return { ok: false, message: `缺少必填字段：${missing.join('、')}` }
  }
  const rows = listRows(key)
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  saveRows(key, [...rows, entry])
  return { ok: true, message: `${meta.entity}已登记` }
}

/** 列表页更正（如把 F6 初报 8 级核实改为 6 级）；只读/派生字段保留原值，状态不变。 */
export function updateEntry(key: string, id: number, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  if (meta.editable === false) {
    return { ok: false, message: `${meta.entity}为存档单据，不允许更正` }
  }
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }
  const readonly = new Set(meta.readonlyFields ?? [])
  const patch = Object.fromEntries(
    meta.fields
      .filter((field) => !readonly.has(field))
      .map((field) => [field, values[field]?.trim() ?? '']),
  )
  const checkValues = { ...Object.fromEntries(meta.fields.map((field) => [field, ''])), ...rows[index], ...patch }
  const missing = domainFor(key).validate(checkValues as Record<string, string>)
  if (missing.length) {
    return { ok: false, message: `缺少必填字段：${missing.join('、')}` }
  }
  const next = [...rows]
  next[index] = { ...rows[index], ...patch }
  saveRows(key, next)
  return { ok: true, message: `${meta.entity}已更正` }
}

/** 工长对单根桩申请本轮大风复检：按材质门槛与同班有效实测判定，命中即生成复检触发单。 */
function applyStakeRecheck(stakeId: number): ActionResult {
  const stakes = listRows('stake')
  const stake = stakes.find((row) => Number(row.id) === stakeId)
  if (!stake) return { ok: false, message: `没有找到编号为 ${stakeId} 的支撑桩` }
  const climate = listRows('climate')
  const shift = windcheckDomain.currentShift(climate)
  if (!shift) return { ok: false, message: '气候记录里还没有任何观测时段，无法判定本轮大风复检' }

  const tickets = listRows('windcheck')
  const stakeCode = String(stake["桩体编号"] ?? '')
  const openTicket = tickets.find(
    (ticket) =>
      String(ticket["关联桩体"] ?? '') === stakeCode &&
      String(ticket["观测时段"] ?? '') === shift &&
      ticket.status !== '已办结',
  )
  if (openTicket) {
    return {
      ok: false,
      message: `该桩在${shift}已有未办结触发单 ${String(openTicket["触发单号"])}，同一根桩本轮只可有一张未办完的检查`,
    }
  }
  const anyTicket = tickets.some(
    (ticket) => String(ticket["关联桩体"] ?? '') === stakeCode && String(ticket["观测时段"] ?? '') === shift,
  )
  if (anyTicket) {
    return { ok: false, message: `该桩在${shift}的检查已办结，原实测依据已存档，本轮不再重复派单` }
  }

  const evaluation = windcheckDomain.evaluateStake(stake, climate, shift)
  if (!evaluation.eligible) {
    return { ok: false, message: `未达到大风复检门槛：${evaluation.reason}` }
  }

  const nextId = Math.max(0, ...tickets.map((row) => Number(row.id) || 0)) + 1
  const serial = String(nextId).padStart(4, '0')
  const draft = windcheckDomain.ticketDraft(evaluation)
  const ticket: EntryRow = {
    id: nextId,
    触发单号: `WIND-${serial}`,
    ...draft,
    status: '待领取',
    pending: true,
    abnormal: false,
  }
  saveRows('windcheck', [...tickets, ticket])
  return {
    ok: true,
    message: `已生成复检触发单 ${String(ticket["触发单号"])}（${shift}，受检部件：${String(ticket["受检部件"])}，采用实测：${String(ticket["采用实测"])}）`,
  }
}

/** 班组领取触发单：只有待领取的单可领，领到后记录办理班组。 */
function applyClaim(id: number): ActionResult {
  const rows = listRows('windcheck')
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) return { ok: false, message: `没有找到编号为 ${id} 的复检触发单` }
  const ticket = rows[index]
  if (ticket.status !== '待领取') {
    return { ok: false, message: `触发单 ${String(ticket["触发单号"])} 当前为「${String(ticket.status)}」，只有待领取的单可以领取` }
  }
  const next = [...rows]
  next[index] = { ...ticket, 办理班组: '现场班组', status: '办理中', pending: true, abnormal: false }
  saveRows('windcheck', next)
  return { ok: true, message: `已领取触发单 ${String(ticket["触发单号"])}，请按受检部件（${String(ticket["受检部件"])}）现场检查` }
}

/** 办结检查：回写气候记录（采用的观测时段、风力、受检部件），触发单原实测快照保持不变。 */
function applyComplete(id: number, values: Record<string, string> = {}): ActionResult {
  const rows = listRows('windcheck')
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) return { ok: false, message: `没有找到编号为 ${id} 的复检触发单` }
  const ticket = rows[index]
  if (ticket.status !== '办理中') {
    return { ok: false, message: `触发单 ${String(ticket["触发单号"])} 当前为「${String(ticket.status)}」，领取后才能办结` }
  }
  const checkedParts = values["受检部件"]?.trim() || String(ticket["受检部件"] ?? '')
  const conclusion = values["复检结论"]?.trim() || '检查完成，支撑正常'
  const updated: EntryRow = {
    ...ticket,
    受检部件: checkedParts,
    复检结论: conclusion,
    status: '已办结',
    pending: false,
    abnormal: false,
  }
  saveRows('windcheck', [...rows.slice(0, index), updated, ...rows.slice(index + 1)])

  // 把本次采用的观测与受检部件回写到对应气候记录；后来更正不会改写已存档的出工依据。
  const climateRows = listRows('climate')
  const adoptedCodes = String(ticket["采用实测"] ?? '').split('、').map((item) => item.trim()).filter(Boolean)
  const shift = String(ticket["观测时段"] ?? '')
  const nextClimate = climateRows.map((row) => {
    if (!adoptedCodes.includes(String(row["登记编号"] ?? ''))) return row
    const gust = String(row["阵风风级"] ?? '').trim()
    const note = `已支撑复检：触发单${String(ticket["触发单号"])}，时段${shift}，采用阵风${gust || '空白'}，受检部件${checkedParts}`
    const previous = String(row["复检回写"] ?? '').trim()
    return { ...row, 复检回写: previous ? `${previous}；${note}` : note }
  })
  saveRows('climate', nextClimate)
  return { ok: true, message: `触发单 ${String(ticket["触发单号"])} 已办结，采用观测与受检部件已回写气候记录` }
}

export function runAction(key: string, id: number, action: string, values: Record<string, string> = {}): ActionResult {
  const meta = moduleMeta(key)
  if (isCustomAction(meta, action)) {
    if (key === 'stake' && action === '申请大风复检') return applyStakeRecheck(id)
    if (key === 'windcheck' && action === '领取检查') return applyClaim(id)
    if (key === 'windcheck' && action === '办结检查') return applyComplete(id, values)
    return { ok: false, message: `${meta.entity}的「${action}」暂未开通` }
  }
  const target = domainFor(key).actionTarget(action)
  if (!target) {
    return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  }
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = rows[index][hold.match_field]
    if (!link || listRows(hold.source).some(row => row[hold.match_field] === link && row.status === hold.source_status)) {
      return { ok: false, message: hold.message }
    }
  }
  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const updated: EntryRow = {
    ...rows[index],
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
  }
  const next = [...rows]
  next[index] = updated
  saveRows(key, next)
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  return listEntries(key)
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(
  key: string,
  filters: Record<string, string> = {},
): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listEntries(key, filters).items, {})) {
    lines.push([row.id, ...meta.fields.map((field) => row[field] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `﻿${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}
