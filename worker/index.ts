import { Hono, type Context } from 'hono'
import { getSignedCookie, setSignedCookie } from 'hono/cookie'
import { fetchDataset, importDataset, menuSourceUrl, parseDataset } from './dataset.ts'
export { KitchenHub } from './hub.ts'

// GITHUB_TOKEN は非公開リポジトリのメニューを同期するときだけ設定する secret
type App = { Bindings: Env & { GITHUB_TOKEN?: string } }
type Store = {
  id: number
  slug: string
  name: string
  password_hash: string
  menu_source: string | null
  menu_synced_at: string | null
}

type MenuOption = { id: number; name: string; price: number }
type MenuOptionGroup = { id: number; name: string; min: number; max: number; options: MenuOption[] }
type MenuItem = {
  code: number
  name: string
  description: string
  icon: string
  price: number
  soldOut: boolean
  stock: number | null
  optionGroups: MenuOptionGroup[]
}
type MenuCategory = { id: number; name: string; items: MenuItem[] }

async function loadMenu(db: D1Database, storeId: number): Promise<MenuCategory[]> {
  const [categories, items, links, options] = await db.batch<any>([
    db.prepare('SELECT id, name FROM categories WHERE store_id = ? ORDER BY sort, id').bind(storeId),
    db
      .prepare(
        `SELECT id, code, category_id, name, description, icon, price, sold_out, stock
         FROM items WHERE store_id = ? ORDER BY sort, code`,
      )
      .bind(storeId),
    db
      .prepare(
        `SELECT l.item_id, g.id, g.name, g.min_select, g.max_select
         FROM item_option_groups l JOIN option_groups g ON g.id = l.group_id
         WHERE g.store_id = ? ORDER BY g.id`,
      )
      .bind(storeId),
    db
      .prepare(
        `SELECT o.id, o.group_id, o.name, o.price
         FROM options o JOIN option_groups g ON g.id = o.group_id
         WHERE g.store_id = ? ORDER BY o.sort, o.id`,
      )
      .bind(storeId),
  ])
  const groupsByItem = Map.groupBy(links.results, (l) => l.item_id)
  const optionsByGroup = Map.groupBy(options.results, (o) => o.group_id)
  const itemsByCategory = Map.groupBy(items.results, (i) => i.category_id)
  return categories.results.map((c) => ({
    id: c.id,
    name: c.name,
    items: (itemsByCategory.get(c.id) ?? []).map((i) => ({
      code: i.code,
      name: i.name,
      description: i.description,
      icon: i.icon,
      price: i.price,
      soldOut: i.sold_out === 1 || i.stock === 0,
      stock: i.stock,
      optionGroups: (groupsByItem.get(i.id) ?? []).map((g) => ({
        id: g.id,
        name: g.name,
        min: g.min_select,
        max: g.max_select,
        options: (optionsByGroup.get(g.id) ?? []).map((o) => ({ id: o.id, name: o.name, price: o.price })),
      })),
    })),
  }))
}

// 注文1行を検証し、注文時点の名前・オプション表記・単価を確定する
function resolveLine(menu: MenuCategory[], line: any) {
  const item = menu.flatMap((c) => c.items).find((i) => i.code === line?.code)
  if (!item) return { error: `番号 ${line?.code} のメニューはありません` }
  if (item.soldOut) return { error: `${item.name} は品切れです` }
  if (!Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 99) {
    return { error: '数量が正しくありません' }
  }
  const optionIds: unknown[] = line.optionIds ?? []
  if (!Array.isArray(optionIds) || new Set(optionIds).size !== optionIds.length) {
    return { error: 'オプションの指定が正しくありません' }
  }
  const chosen: MenuOption[] = []
  for (const group of item.optionGroups) {
    const picked = group.options.filter((o) => optionIds.includes(o.id))
    if (picked.length < group.min || picked.length > group.max) {
      return { error: `${item.name} の「${group.name}」を選び直してください` }
    }
    chosen.push(...picked)
  }
  if (chosen.length !== optionIds.length) return { error: 'オプションの指定が正しくありません' }
  return {
    code: item.code,
    name: item.name,
    options: chosen.map((o) => o.name).join(' / '),
    unitPrice: item.price + chosen.reduce((sum, o) => sum + o.price, 0),
    quantity: line.quantity as number,
  }
}

async function loadOrders(db: D1Database, where: string, ...params: unknown[]) {
  const { results } = await db
    .prepare(
      `SELECT o.id, o.created_at, o.served_at, t.name AS table_name,
              oi.name, oi.options, oi.unit_price, oi.quantity
       FROM orders o
       JOIN sessions s ON s.id = o.session_id
       JOIN tables t ON t.id = s.table_id
       JOIN order_items oi ON oi.order_id = o.id
       WHERE ${where} ORDER BY o.id, oi.id`,
    )
    .bind(...params)
    .all<any>()
  const orders = new Map<number, any>()
  for (const r of results) {
    if (!orders.has(r.id)) {
      orders.set(r.id, {
        id: r.id,
        tableName: r.table_name,
        createdAt: `${r.created_at.replace(' ', 'T')}Z`,
        served: r.served_at !== null,
        items: [],
      })
    }
    orders.get(r.id).items.push({
      name: r.name,
      options: r.options,
      unitPrice: r.unit_price,
      quantity: r.quantity,
    })
  }
  return [...orders.values()]
}

// 厨房画面への通知は店舗ごとの Durable Object に分ける
const hub = (env: Env, storeId: number) => env.HUB.getByName(`store:${storeId}`)
const notify = (c: Pick<Context<App>, 'env' | 'executionCtx'>, storeId: number) =>
  c.executionCtx.waitUntil(hub(c.env, storeId).notify())

const hex = (bytes: ArrayBuffer | Uint8Array) =>
  [...new Uint8Array(bytes as ArrayBuffer)].map((b) => b.toString(16).padStart(2, '0')).join('')

async function hashPassword(password: string, salt = hex(crypto.getRandomValues(new Uint8Array(16)))) {
  const text = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', text.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: text.encode(salt), iterations: 100_000 },
    key,
    256,
  )
  return `${salt}:${hex(bits)}`
}

const app = new Hono<App>()

// ---- 客（卓の QR に埋め込まれた token で卓と店舗が決まる） ----

type TableRow = { id: number; name: string; store_id: number; store_name: string }
const table = new Hono<App & { Variables: { table: TableRow } }>()

table.use(async (c, next) => {
  const row = await c.env.DB.prepare(
    `SELECT t.id, t.name, t.store_id, s.name AS store_name
     FROM tables t JOIN stores s ON s.id = t.store_id WHERE t.token = ?`,
  )
    .bind(c.req.param('token'))
    .first<TableRow>()
  if (!row) return c.json({ error: 'QRコードを読み取り直してください' }, 404)
  c.set('table', row)
  await next()
})

table.get('/', async (c) => {
  const t = c.get('table')
  const orders = await loadOrders(c.env.DB, 's.table_id = ? AND s.closed_at IS NULL', t.id)
  const total = orders.flatMap((o) => o.items).reduce((sum, i) => sum + i.unitPrice * i.quantity, 0)
  return c.json({ store: { name: t.store_name }, table: { name: t.name }, orders, total })
})

table.get('/menu', async (c) => c.json({ categories: await loadMenu(c.env.DB, c.get('table').store_id) }))

table.post('/orders', async (c) => {
  const body = await c.req.json<any>().catch(() => null)
  if (!Array.isArray(body?.items) || body.items.length === 0 || body.items.length > 50) {
    return c.json({ error: '注文内容が空です' }, 400)
  }
  const { id: tableId, store_id: storeId } = c.get('table')
  const menu = await loadMenu(c.env.DB, storeId)
  const lines = []
  for (const raw of body.items) {
    const line = resolveLine(menu, raw)
    if ('error' in line) return c.json({ error: line.error }, 400)
    lines.push(line)
  }
  // 同じ商品が複数行に分かれていても合算して在庫と比べる
  const needed = new Map<number, number>()
  for (const l of lines) needed.set(l.code, (needed.get(l.code) ?? 0) + l.quantity)
  const stocked = menu.flatMap((cat) => cat.items).filter((i) => i.stock !== null && needed.has(i.code))
  const short = stocked.find((i) => needed.get(i.code)! > i.stock!)
  if (short) return c.json({ error: `${short.name} は残り${short.stock}点です` }, 400)

  const db = c.env.DB
  const key = typeof body.key === 'string' && body.key.length <= 64 ? body.key : null
  const duplicate = () => c.json({ ok: true })
  if (key && (await db.prepare('SELECT 1 FROM orders WHERE client_key = ?').bind(key).first())) {
    return duplicate()
  }
  // batch は1トランザクションなので、MAX(id) は直前に作った注文を指す
  const statements = [
    db
      .prepare(
        `INSERT INTO sessions (table_id) SELECT ?1
         WHERE NOT EXISTS (SELECT 1 FROM sessions WHERE table_id = ?1 AND closed_at IS NULL)`,
      )
      .bind(tableId),
    db
      .prepare(
        'INSERT INTO orders (session_id, client_key) SELECT id, ? FROM sessions WHERE table_id = ? AND closed_at IS NULL',
      )
      .bind(key, tableId),
    ...lines.map((l) =>
      db
        .prepare(
          `INSERT INTO order_items (order_id, item_code, name, options, unit_price, quantity)
           VALUES ((SELECT MAX(id) FROM orders), ?, ?, ?, ?, ?)`,
        )
        .bind(l.code, l.name, l.options, l.unitPrice, l.quantity),
    ),
    ...stocked.map((i) =>
      db
        .prepare('UPDATE items SET stock = stock - ? WHERE store_id = ? AND code = ?')
        .bind(needed.get(i.code), storeId, i.code),
    ),
  ]
  try {
    await db.batch(statements)
  } catch (e) {
    // 同じ key の再送が同時に届いた場合。先着の1件だけが入っている
    if (key && String(e).includes('UNIQUE')) return duplicate()
    // 確認から確定までの間に他の卓が先に注文し、在庫が足りなくなった場合
    if (String(e).includes('CHECK')) {
      return c.json({ error: '品切れになった商品があります。カートをご確認ください' }, 400)
    }
    throw e
  }
  notify(c, storeId)
  return c.json({ ok: true }, 201)
})

app.route('/api/t/:token', table)

// ---- スタッフ（店舗ごとのパスワードでログイン。以降の操作はすべて自店舗に限定する） ----

const staff = new Hono<App & { Variables: { store: Store } }>()
const COOKIE = 'staff'

staff.use(async (c, next) => {
  const store = await c.env.DB.prepare('SELECT * FROM stores WHERE slug = ?').bind(c.req.param('slug')).first<Store>()
  if (!store) return c.json({ error: '店舗が見つかりません' }, 404)
  c.set('store', store)
  await next()
})

staff.post('/login', async (c) => {
  const store = c.get('store')
  const body = await c.req.json<any>().catch(() => null)
  const salt = store.password_hash.split(':')[0]
  if (typeof body?.password !== 'string' || (await hashPassword(body.password, salt)) !== store.password_hash) {
    return c.json({ error: 'パスワードが違います' }, 401)
  }
  // path を店舗ごとに分けることで、cookie が他店舗の API に送られないようにする
  await setSignedCookie(c, COOKIE, String(store.id), c.env.SESSION_SECRET, {
    path: `/api/s/${store.slug}/`,
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    maxAge: 60 * 60 * 24 * 30,
  })
  return c.json({ ok: true })
})

staff.use(async (c, next) => {
  const signed = c.env.SESSION_SECRET && (await getSignedCookie(c, c.env.SESSION_SECRET, COOKIE))
  if (signed !== String(c.get('store').id)) return c.json({ error: 'ログインが必要です' }, 401)
  await next()
})

staff.get('/store', (c) => {
  const s = c.get('store')
  return c.json({ slug: s.slug, name: s.name, menuSource: s.menu_source, menuSyncedAt: s.menu_synced_at })
})

staff.get('/ws', (c) => {
  if (c.req.header('upgrade') !== 'websocket') return c.text('WebSocket only', 426)
  return hub(c.env, c.get('store').id).fetch(c.req.raw)
})

staff.get('/menu', async (c) => c.json({ categories: await loadMenu(c.env.DB, c.get('store').id) }))

staff.post('/menu/sync', async (c) => {
  const store = c.get('store')
  if (!store.menu_source) return c.json({ error: 'メニューの取得元が設定されていません' }, 400)
  const data = await fetchDataset(store.menu_source, c.env.GITHUB_TOKEN)
  if ('error' in data) return c.json({ error: data.error }, 400)
  return c.json(await importDataset(c.env.DB, store.id, data))
})

staff.get('/orders', async (c) =>
  c.json(await loadOrders(c.env.DB, 't.store_id = ? AND o.served_at IS NULL', c.get('store').id)),
)

staff.post('/orders/:id/served', async (c) => {
  const body = await c.req.json<any>().catch(() => null)
  const ownOrder = `id = ? AND session_id IN (
    SELECT s.id FROM sessions s JOIN tables t ON t.id = s.table_id WHERE t.store_id = ?)`
  await c.env.DB.prepare(
    body?.served === false
      ? `UPDATE orders SET served_at = NULL WHERE ${ownOrder}`
      : `UPDATE orders SET served_at = datetime('now') WHERE served_at IS NULL AND ${ownOrder}`,
  )
    .bind(c.req.param('id'), c.get('store').id)
    .run()
  notify(c, c.get('store').id)
  return c.json({ ok: true })
})

staff.get('/tables', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT t.id, t.name, t.token, COALESCE(SUM(oi.unit_price * oi.quantity), 0) AS total
     FROM tables t
     LEFT JOIN sessions s ON s.table_id = t.id AND s.closed_at IS NULL
     LEFT JOIN orders o ON o.session_id = s.id
     LEFT JOIN order_items oi ON oi.order_id = o.id
     WHERE t.store_id = ?
     GROUP BY t.id ORDER BY t.id`,
  )
    .bind(c.get('store').id)
    .all()
  return c.json(results)
})

staff.get('/tables/:id/orders', async (c) =>
  c.json(
    await loadOrders(
      c.env.DB,
      's.table_id = ? AND t.store_id = ? AND s.closed_at IS NULL',
      c.req.param('id'),
      c.get('store').id,
    ),
  ),
)

staff.post('/tables', async (c) => {
  const body = await c.req.json<any>().catch(() => null)
  const name = typeof body?.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > 30) return c.json({ error: '卓名を入力してください' }, 400)
  const token = hex(crypto.getRandomValues(new Uint8Array(16)))
  await c.env.DB.prepare('INSERT INTO tables (store_id, name, token) VALUES (?, ?, ?)')
    .bind(c.get('store').id, name, token)
    .run()
  return c.json({ ok: true }, 201)
})

staff.post('/tables/:id/checkout', async (c) => {
  await c.env.DB.prepare(
    `UPDATE sessions SET closed_at = datetime('now')
     WHERE closed_at IS NULL AND table_id = (SELECT id FROM tables WHERE id = ? AND store_id = ?)`,
  )
    .bind(c.req.param('id'), c.get('store').id)
    .run()
  notify(c, c.get('store').id)
  return c.json({ ok: true })
})

staff.post('/items/:code/stock', async (c) => {
  const stock = (await c.req.json<any>().catch(() => null))?.stock
  if (stock !== null && !(Number.isInteger(stock) && stock >= 0 && stock <= 9999)) {
    return c.json({ error: '在庫数が正しくありません' }, 400)
  }
  await c.env.DB.prepare('UPDATE items SET stock = ? WHERE store_id = ? AND code = ?')
    .bind(stock, c.get('store').id, c.req.param('code'))
    .run()
  return c.json({ ok: true })
})

staff.post('/items/:code/sold-out', async (c) => {
  const body = await c.req.json<any>().catch(() => null)
  await c.env.DB.prepare('UPDATE items SET sold_out = ? WHERE store_id = ? AND code = ?')
    .bind(body?.soldOut ? 1 : 0, c.get('store').id, c.req.param('code'))
    .run()
  return c.json({ ok: true })
})

app.route('/api/s/:slug/staff', staff)

// ---- 管理者（店舗の登録とメニューデータの取り込み。ADMIN_TOKEN を持つ運営者だけが使う） ----

const admin = new Hono<App>()

admin.use(async (c, next) => {
  if (!c.env.ADMIN_TOKEN || c.req.header('authorization') !== `Bearer ${c.env.ADMIN_TOKEN}`) {
    return c.json({ error: '管理者トークンが必要です' }, 401)
  }
  await next()
})

admin.get('/stores', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT slug, name, menu_source AS menuSource, menu_synced_at AS menuSyncedAt FROM stores ORDER BY id`,
  ).all()
  return c.json(results)
})

// 店舗の作成・更新。password と menuSource は省略すると既存の値を保つ
admin.put('/stores/:slug', async (c) => {
  const slug = c.req.param('slug')
  const body = await c.req.json<any>().catch(() => null)
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(slug)) {
    return c.json({ error: 'slug は英小文字・数字・ハイフンで 40 文字までにしてください' }, 400)
  }
  const name = typeof body?.name === 'string' ? body.name.trim() : ''
  if (!name || name.length > 60) return c.json({ error: 'name（店名）が必要です' }, 400)
  const source: string | null = body.menuSource ?? null
  if (source !== null && (typeof source !== 'string' || !menuSourceUrl(source))) {
    return c.json({ error: 'menuSource は github:owner/repo/path.json[@ref] か https の URL にしてください' }, 400)
  }
  const existing = await c.env.DB.prepare('SELECT id FROM stores WHERE slug = ?').bind(slug).first()
  const password = typeof body.password === 'string' && body.password.length >= 4 ? body.password : null
  if (!existing && !password) return c.json({ error: 'password（4 文字以上）が必要です' }, 400)
  const hash = password && (await hashPassword(password))
  await c.env.DB.prepare(
    existing
      ? `UPDATE stores SET name = ?2, password_hash = COALESCE(?3, password_hash), menu_source = COALESCE(?4, menu_source)
         WHERE slug = ?1`
      : 'INSERT INTO stores (slug, name, password_hash, menu_source) VALUES (?1, ?2, ?3, ?4)',
  )
    .bind(slug, name, hash, source)
    .run()
  return c.json({ ok: true })
})

// リポジトリを経由せず、データセットの JSON を直接取り込む
admin.put('/stores/:slug/menu', async (c) => {
  const store = await c.env.DB.prepare('SELECT id FROM stores WHERE slug = ?')
    .bind(c.req.param('slug'))
    .first<{ id: number }>()
  if (!store) return c.json({ error: '店舗が見つかりません' }, 404)
  const data = parseDataset(await c.req.json().catch(() => null))
  if ('error' in data) return c.json({ error: data.error }, 400)
  return c.json(await importDataset(c.env.DB, store.id, data))
})

app.route('/api/admin', admin)

export default app
