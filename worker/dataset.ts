// 店舗ごとのメニューデータセット（menu.json）の検証と D1 への取り込み。形式は docs/dataset.md を参照

type DatasetGroup = { key: string; name: string; min: number; max: number; options: { name: string; price: number }[] }
type DatasetItem = {
  code: number
  name: string
  description: string
  icon: string
  price: number
  category: string
  groups: string[]
}
export type Dataset = { categories: string[]; groups: DatasetGroup[]; items: DatasetItem[] }

const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= max
const isCount = (v: unknown, max: number) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max

// 人が手で編集するデータなので、どこが悪いかを返す
export function parseDataset(raw: unknown): Dataset | { error: string } {
  if (!isObject(raw) || !Array.isArray(raw.menus) || raw.menus.length === 0) {
    return { error: 'menus（商品の配列）がありません' }
  }
  if (raw.menus.length > 1000) return { error: 'menus は 1000 件までです' }

  const groups: DatasetGroup[] = []
  for (const [n, g] of (Array.isArray(raw.option_groups) ? raw.option_groups : []).entries()) {
    const at = `option_groups[${n}]`
    if (!isObject(g) || !isText(g.id, 40)) return { error: `${at}: id（文字列）が必要です` }
    if (groups.some((x) => x.key === g.id)) return { error: `${at}: id「${g.id}」が重複しています` }
    if (!isText(g.name, 40)) return { error: `${at}: name が必要です` }
    if (!Array.isArray(g.options) || g.options.length === 0 || g.options.length > 50) {
      return { error: `${at}: options（選択肢の配列）が必要です` }
    }
    const options = []
    for (const [k, o] of g.options.entries()) {
      if (!isObject(o) || !isText(o.name, 40)) return { error: `${at}.options[${k}]: name が必要です` }
      if (o.price !== undefined && !isCount(o.price, 1_000_000)) {
        return { error: `${at}.options[${k}]: price は 0 以上の整数（税込・円）にしてください` }
      }
      options.push({ name: o.name.trim(), price: o.price ?? 0 })
    }
    const min = g.min ?? 0
    const max = g.max ?? 1
    if (!isCount(min, options.length) || !isCount(max, 50) || max < 1 || min > max) {
      return { error: `${at}: min / max は 0 ≦ min ≦ max、min ≦ 選択肢の数 にしてください` }
    }
    groups.push({ key: g.id, name: g.name.trim(), min, max, options })
  }

  const categories: string[] = []
  const items: DatasetItem[] = []
  const codes = new Set<number>()
  for (const [n, m] of raw.menus.entries()) {
    const at = `menus[${n}]`
    if (!isObject(m)) return { error: `${at}: オブジェクトではありません` }
    // 番号入力が4桁までのため
    if (!Number.isInteger(m.id) || m.id < 1 || m.id > 9999) return { error: `${at}: id は 1〜9999 の整数（注文番号）にしてください` }
    if (codes.has(m.id)) return { error: `${at}: id ${m.id} が重複しています` }
    codes.add(m.id)
    if (!isText(m.name, 80)) return { error: `${at} (id ${m.id}): name が必要です` }
    const price = m.price_with_tax ?? m.price
    if (!isCount(price, 1_000_000)) {
      return { error: `${at} (id ${m.id}): price_with_tax（税込・円の整数）が必要です` }
    }
    // saizeriya-menus では category が「グランド」等の大分類、genre が「サラダ」等の売り場なので genre を優先する
    const category = isText(m.genre, 40) ? m.genre.trim() : isText(m.category, 40) ? m.category.trim() : 'メニュー'
    if (!categories.includes(category)) categories.push(category)
    const itemGroups: unknown[] = m.options ?? []
    if (!Array.isArray(itemGroups)) return { error: `${at} (id ${m.id}): options は option_groups の id の配列にしてください` }
    for (const key of itemGroups) {
      if (!groups.some((g) => g.key === key)) {
        return { error: `${at} (id ${m.id}): options の「${key}」が option_groups にありません` }
      }
    }
    items.push({
      code: m.id,
      name: m.name.trim(),
      description: typeof m.description === 'string' ? m.description.slice(0, 200) : '',
      icon: typeof m.icon === 'string' ? m.icon.slice(0, 16) : '',
      price,
      category,
      groups: [...new Set(itemGroups as string[])],
    })
  }
  return { categories, groups, items }
}

// 'github:owner/repo/path/to/menu.json[@ref]' または https の URL
export function menuSourceUrl(source: string): string | null {
  const github = source.match(/^github:([\w.-]+)\/([\w.-]+)\/([^@\s]+)(?:@([\w./-]+))?$/)
  if (github) {
    const [, owner, repo, path, ref] = github
    return `https://raw.githubusercontent.com/${owner}/${repo}/${ref ?? 'HEAD'}/${path}`
  }
  try {
    return new URL(source).protocol === 'https:' ? source : null
  } catch {
    return null
  }
}

// githubToken は非公開リポジトリ用。GitHub 以外の取得元には送らない
export async function fetchDataset(source: string, githubToken?: string): Promise<Dataset | { error: string }> {
  const url = menuSourceUrl(source)
  if (!url) return { error: 'メニューの取得元の形式が正しくありません' }
  const headers: Record<string, string> = { accept: 'application/json' }
  if (githubToken && source.startsWith('github:')) headers.authorization = `Bearer ${githubToken}`
  const res = await fetch(url, { headers }).catch(() => null)
  if (!res?.ok) return { error: `メニューデータを取得できませんでした（${res?.status ?? '接続失敗'}）` }
  const raw = await res.json().catch(() => null)
  if (raw === null) return { error: 'メニューデータが JSON として読めません' }
  return parseDataset(raw)
}

// 店舗のメニューをデータセットの内容に置き換える。1トランザクションなので途中で失敗しても元のまま残る。
// 商品は (store_id, code) で upsert し、店舗側の状態である品切れ・在庫数は引き継ぐ
export async function importDataset(db: D1Database, storeId: number, data: Dataset) {
  const syncId = Date.now()
  const storeGroups = 'SELECT id FROM option_groups WHERE store_id = ?'
  await db.batch([
    db.prepare(`DELETE FROM item_option_groups WHERE group_id IN (${storeGroups})`).bind(storeId),
    db.prepare(`DELETE FROM options WHERE group_id IN (${storeGroups})`).bind(storeId),
    db.prepare('DELETE FROM option_groups WHERE store_id = ?').bind(storeId),
    db.prepare('DELETE FROM categories WHERE store_id = ?').bind(storeId),
    ...data.categories.map((name, sort) =>
      db.prepare('INSERT INTO categories (store_id, name, sort) VALUES (?, ?, ?)').bind(storeId, name, sort),
    ),
    ...data.groups.flatMap((g) => [
      db
        .prepare('INSERT INTO option_groups (store_id, key, name, min_select, max_select) VALUES (?, ?, ?, ?, ?)')
        .bind(storeId, g.key, g.name, g.min, g.max),
      ...g.options.map((o, sort) =>
        db
          .prepare(`INSERT INTO options (group_id, name, price, sort) VALUES ((${storeGroups} AND key = ?), ?, ?, ?)`)
          .bind(storeId, g.key, o.name, o.price, sort),
      ),
    ]),
    ...data.items.map((i, sort) =>
      db
        .prepare(
          `INSERT INTO items (store_id, code, category_id, name, description, icon, price, sort, sync_id)
           VALUES (?1, ?2, (SELECT id FROM categories WHERE store_id = ?1 AND name = ?3), ?4, ?5, ?6, ?7, ?8, ?9)
           ON CONFLICT (store_id, code) DO UPDATE SET
             category_id = excluded.category_id, name = excluded.name, description = excluded.description,
             icon = excluded.icon, price = excluded.price, sort = excluded.sort, sync_id = excluded.sync_id`,
        )
        .bind(storeId, i.code, i.category, i.name, i.description, i.icon, i.price, sort, syncId),
    ),
    db.prepare('DELETE FROM items WHERE store_id = ? AND sync_id != ?').bind(storeId, syncId),
    ...data.items.flatMap((i) =>
      i.groups.map((key) =>
        db
          .prepare(
            `INSERT INTO item_option_groups (item_id, group_id)
             SELECT i.id, g.id FROM items i, option_groups g
             WHERE i.store_id = ?1 AND i.code = ?2 AND g.store_id = ?1 AND g.key = ?3`,
          )
          .bind(storeId, i.code, key),
      ),
    ),
    db.prepare("UPDATE stores SET menu_synced_at = datetime('now') WHERE id = ?").bind(storeId),
  ])
  return { categories: data.categories.length, items: data.items.length }
}
