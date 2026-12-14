export type Option = { id: number; name: string; price: number }
export type OptionGroup = { id: number; name: string; min: number; max: number; options: Option[] }
export type Item = {
  code: number
  name: string
  description: string
  icon: string
  price: number
  soldOut: boolean
  stock: number | null
  optionGroups: OptionGroup[]
}
export type Category = { id: number; name: string; items: Item[] }
export type OrderItem = { name: string; options: string; unitPrice: number; quantity: number }
export type Order = { id: number; tableName: string; createdAt: string; served: boolean; items: OrderItem[] }
export type TableState = { store: { name: string }; table: { name: string }; orders: Order[]; total: number }
export type StaffTable = { id: number; name: string; token: string; total: number }

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? '通信に失敗しました')
  return data as T
}

export const yen = (n: number) => `¥${n.toLocaleString('ja-JP')}`

export type StoreInfo = { slug: string; name: string; menuSource: string | null; menuSyncedAt: string | null }

export const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })
