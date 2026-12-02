import type { EntryRow } from '@/data/types'

export const MODULE = 'windcheck'
export const ENTITY = '复检触发单'
export const NAME = '大风复检触发单'
export const OPERATION_TERM = "办结检查"
export const FIELDS = [
  "触发单号",
  "关联桩体",
  "桩体材质",
  "观测时段",
  "触发部件",
  "受检部件",
  "采用实测",
  "原实测快照",
  "办理班组",
  "复检结论",
  "登记编号",
  "负责人",
  "附注",
]
export const REQUIRED_FIELDS = ["触发单号", "关联桩体", "观测时段", "触发部件"]
export const READONLY_FIELDS = FIELDS.slice(0, 8)
export const STATUS_ORDER = ["待领取", "办理中", "已办结"]
export const ACTION_RULES: Record<string, string> = {}
export const CUSTOM_ACTIONS = ["领取检查", "办结检查"]

// 按桩体材质判定的大风支撑复检门槛（蒲福风级，达到即触发）。
export const MATERIAL_THRESHOLDS: Array<{ keyword: string; material: string; threshold: number }> = [
  { keyword: "竹", material: "竹桩", threshold: 7 },
  { keyword: "钢", material: "钢桩", threshold: 9 },
]

// 支撑桩上受风部件 → 桩记录里对应分区字段。
export const PART_ZONE_FIELDS: Array<{ part: string; zoneField: string }> = [
  { part: "桩脚", zoneField: "桩脚分区" },
  { part: "牵绳", zoneField: "牵绳分区" },
]

export type PartEvaluation = {
  part: string
  zone: string
  threshold: number | null
  eligible: boolean
  adoptedId: number | null
  adoptedCode: string
  adoptedLevel: number | null
  reason: string
}

export type StakeEvaluation = {
  stakeId: number
  stakeCode: string
  material: string
  threshold: number | null
  shift: string
  parts: PartEvaluation[]
  eligibleParts: PartEvaluation[]
  eligible: boolean
  reason: string
}

/** 从「8级」「 8 」等写法里解析阵风等级；空白或非数字一律按无效（null）处理。 */
export function parseGust(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  if (!text) return null
  const matched = text.match(/\d+/)
  if (!matched) return null
  return Number(matched[0])
}

/** 材质含「竹」按竹桩 7 级、含「钢」按钢桩 9 级；识别不出不给门槛。 */
export function materialThreshold(material: string): { label: string; threshold: number } | null {
  const text = String(material ?? '').trim()
  if (!text) return null
  const hit = MATERIAL_THRESHOLDS.find((item) => text.includes(item.keyword))
  return hit ? { label: hit.material, threshold: hit.threshold } : null
}

/** 当前班次：气候记录里最新的观测时段；同一班只采用该时段实测。 */
export function currentShift(climateRows: EntryRow[]): string | null {
  const shifts = climateRows.map((row) => String(row["观测时段"] ?? '').trim()).filter(Boolean)
  if (!shifts.length) return null
  return shifts.reduce((latest, item) => (item > latest ? item : latest))
}

function coversPart(record: EntryRow, part: string): boolean {
  const coverage = String(record["覆盖部件"] ?? '').trim()
  if (!coverage) return false
  return coverage.includes("全部") || coverage.includes(part)
}

function stakePartZones(stake: EntryRow): Array<{ part: string; zone: string }> {
  return PART_ZONE_FIELDS.map(({ part, zoneField }) => ({
    part,
    zone: String(stake[zoneField] ?? '').trim(),
  })).filter((item) => item.zone)
}

/**
 * 评估一根桩在指定时段能否触发大风复检。
 * 有效实测必须同时满足：同一观测时段、阵风风级非空白、覆盖该受检部件、等级达到材质门槛。
 */
export function evaluateStake(stake: EntryRow, climateRows: EntryRow[], shift: string): StakeEvaluation {
  const stakeCode = String(stake["桩体编号"] ?? '')
  const material = String(stake["桩体材质"] ?? '').trim()
  const thresholdInfo = materialThreshold(material)
  const threshold = thresholdInfo?.threshold ?? null
  const parts: PartEvaluation[] = []

  for (const { part, zone } of stakePartZones(stake)) {
    const base: PartEvaluation = {
      part,
      zone,
      threshold,
      eligible: false,
      adoptedId: null,
      adoptedCode: '',
      adoptedLevel: null,
      reason: '',
    }
    if (threshold === null) {
      parts.push({ ...base, reason: `桩体材质「${material || '未填'}」未设大风复检门槛` })
      continue
    }
    const sameShift = climateRows.filter(
      (row) => String(row["观测时段"] ?? '').trim() === shift && String(row["观测分区"] ?? '').trim() === zone,
    )
    if (!sameShift.length) {
      const otherShift = climateRows.some((row) => String(row["观测分区"] ?? '').trim() === zone)
      parts.push({
        ...base,
        reason: otherShift
          ? `该时段${zone}没有实测，仅有别时段记录，不能跨时段采用`
          : `该时段${zone}没有任何实测记录`,
      })
      continue
    }
    const measured = sameShift.filter((row) => parseGust(row["阵风风级"]) !== null)
    if (!measured.length) {
      parts.push({ ...base, reason: `同班${zone}观测的阵风风级留空，属空白实测，不能作为实测依据` })
      continue
    }
    const covering = measured.filter((row) => coversPart(row, part))
    if (!covering.length) {
      const scopes = measured.map((row) => String(row["覆盖部件"] ?? '').trim() || '未注明部件').join('、')
      parts.push({ ...base, reason: `同班${zone}实测未覆盖${part}（记录覆盖：${scopes}），不能作为该部件实测依据` })
      continue
    }
    const strongest = covering.reduce((best, row) => {
      const level = parseGust(row["阵风风级"]) as number
      const bestLevel = parseGust(best["阵风风级"]) as number
      return level > bestLevel ? row : best
    })
    const level = parseGust(strongest["阵风风级"]) as number
    const code = String(strongest["登记编号"] ?? '')
    if (level < threshold) {
      parts.push({ ...base, adoptedId: Number(strongest.id), adoptedCode: code, adoptedLevel: level, reason: `${zone}同班有效实测最高${level}级，未达${material}${threshold}级门槛` })
      continue
    }
    parts.push({
      ...base,
      eligible: true,
      adoptedId: Number(strongest.id),
      adoptedCode: code,
      adoptedLevel: level,
      reason: `${zone}同班实测${level}级，达到${material}${threshold}级门槛`,
    })
  }

  const eligibleParts = parts.filter((part) => part.eligible)
  let reason: string
  if (threshold === null) {
    reason = `桩体材质「${material || '未填'}」没有大风复检门槛，不能派单`
  } else if (!parts.length) {
    reason = '该桩未登记桩脚分区或牵绳分区，无法匹配实测覆盖范围'
  } else if (eligibleParts.length) {
    reason = eligibleParts.map((part) => part.reason).join('；')
  } else {
    reason = parts.map((part) => `${part.part}：${part.reason}`).join('；')
  }

  return {
    stakeId: Number(stake.id),
    stakeCode,
    material,
    threshold,
    shift,
    parts,
    eligibleParts,
    eligible: eligibleParts.length > 0,
    reason,
  }
}

/** 评估当前班次所有桩，返回可派单与不可派单结果。 */
export function evaluateAll(stakes: EntryRow[], climateRows: EntryRow[]): {
  shift: string | null
  evaluations: StakeEvaluation[]
} {
  const shift = currentShift(climateRows)
  if (!shift) return { shift: null, evaluations: [] }
  return { shift, evaluations: stakes.map((stake) => evaluateStake(stake, climateRows, shift)) }
}

/** 由评估结果组装一张新触发单的字段值（不含 id 与触发单号，单号由数据层生成）。 */
export function ticketDraft(evaluation: StakeEvaluation): Record<string, string> {
  const adopted = evaluation.eligibleParts
    .map((part) => ({ id: part.adoptedId as number, code: part.adoptedCode }))
    .filter((item, index, array) => array.findIndex((other) => other.id === item.id) === index)
  const snapshot = evaluation.eligibleParts
    .map((part) => {
      const materialLabel = materialThreshold(evaluation.material)?.label ?? evaluation.material
      return `[${evaluation.shift}] ${part.part}@${part.zone}：采用 ${part.adoptedCode} 实测阵风${part.adoptedLevel}级（${materialLabel}门槛${part.threshold}级）`
    })
    .join('；')
  const parts = evaluation.eligibleParts.map((part) => part.part)
  return {
    关联桩体: evaluation.stakeCode,
    桩体材质: evaluation.material,
    观测时段: evaluation.shift,
    触发部件: parts.join('、'),
    受检部件: parts.join('、'),
    采用实测: adopted.map((item) => item.code).join('、'),
    原实测快照: snapshot,
    办理班组: '',
    复检结论: '',
    登记编号: '',
    负责人: '',
    附注: '',
  }
}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
