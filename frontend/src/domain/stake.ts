import type { EntryRow } from '@/data/types'

export const MODULE = 'stake'
export const ENTITY = '支撑桩'
export const NAME = '支撑桩'
export const OPERATION_TERM = "确认支撑桩"
export const FIELDS = ["桩体编号", "安装日期", "桩体材质", "桩脚分区", "牵绳分区", "是否需要更换", "登记编号", "负责人", "附注", "复检触发单"]
export const REQUIRED_FIELDS = ["桩体编号", "安装日期", "桩体材质"]
export const READONLY_FIELDS = ["复检触发单"]
export const CUSTOM_ACTIONS = ["申请大风复检"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"确认支撑桩": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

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
