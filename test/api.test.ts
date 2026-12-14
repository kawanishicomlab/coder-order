import { applyD1Migrations, env, reset, SELF } from 'cloudflare:test'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchDataset, menuSourceUrl } from '../worker/dataset.ts'

const testEnv = env as unknown as Env & { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] }

const request = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  SELF.fetch(`http://example.com${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
const get = (path: string, cookie = '') => request('GET', path, undefined, { cookie })
const post = (path: string, body: unknown, cookie = '') => request('POST', path, body, { cookie })
const admin = (method: string, path: string, body?: unknown) =>
  request(method, `/api/admin${path}`, body, { authorization: `Bearer ${testEnv.ADMIN_TOKEN}` })
const json = async (res: Response | Promise<Response>) => (await res).json() as Promise<any>
const staffPass = (slug: string) => `staff-of-${slug}`

const curryMenu = {
  option_groups: [
    { id: 'spice', name: '辛さ', min: 1, max: 1, options: [{ name: '甘口' }, { name: '辛口' }] },
    { id: 'topping', name: 'トッピング', max: 5, options: [{ name: 'チーズ', price: 150 }] },
  ],
  menus: [
    { id: 101, name: 'チキンカレー', price_with_tax: 900, category: 'カレー', icon: '🍛', options: ['spice', 'topping'] },
    { id: 102, name: 'キーマカレー', price_with_tax: 950, category: 'カレー' },
    { id: 301, name: 'ラッシー', price_with_tax: 400, category: 'ドリンク' },
  ],
}

// ryohidaka/saizeriya-menus の saizeriya.json と同じ形
const saizeriyaStyleMenu = {
  menus: [
    {
      id: 1202,
      name: '小エビのサラダ',
      name_en: 'Shrimp Salad',
      name_zh: '小甜虾沙拉',
      price: 319,
      price_with_tax: 350,
      calorie: 192,
      salt: 1.5,
      category: 'グランド',
      category_en: 'Grand Menu',
      category_zh: '主',
      genre: 'サラダ',
      is_alcohol: false,
      icon: '🍤',
      pre_id: 'SA02',
    },
    { id: 2302, name: 'ミラノ風ドリア', price: 273, price_with_tax: 300, category: 'グランド', genre: 'ドリア&グラタン', icon: '🍛' },
  ],
  last_updated: '2026-07-20',
}

async function createStore(slug: string, menu: unknown) {
  expect((await admin('PUT', `/stores/${slug}`, { name: `${slug}店`, password: staffPass(slug) })).status).toBe(200)
  expect((await admin('PUT', `/stores/${slug}/menu`, menu)).status).toBe(200)
  const base = `/api/s/${slug}/staff`
  const login = await post(`${base}/login`, { password: staffPass(slug) })
  expect(login.status).toBe(200)
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  expect((await post(`${base}/tables`, { name: '1番卓' }, cookie)).status).toBe(201)
  const [table] = await json(get(`${base}/tables`, cookie))
  return { base, cookie, token: table.token as string, t: `/api/t/${table.token}` }
}

const optionId = async (t: string, name: string) =>
  (await json(get(`${t}/menu`))).categories
    .flatMap((c: any) => c.items)
    .flatMap((i: any) => i.optionGroups)
    .flatMap((g: any) => g.options)
    .find((o: any) => o.name === name).id as number

let curry: Awaited<ReturnType<typeof createStore>>

beforeEach(async () => {
  await reset()
  await applyD1Migrations(testEnv.DB, testEnv.TEST_MIGRATIONS)
  curry = await createStore('curry', curryMenu)
})

describe('データセット', () => {
  it('カテゴリ・商品・オプションとして取り込まれる', async () => {
    const menu = await json(get(`${curry.t}/menu`))
    expect(menu.categories.map((c: any) => c.name)).toEqual(['カレー', 'ドリンク'])
    const chicken = menu.categories[0].items[0]
    expect(chicken).toMatchObject({ code: 101, name: 'チキンカレー', price: 900, icon: '🍛', soldOut: false, stock: null })
    expect(chicken.optionGroups.map((g: any) => g.name)).toEqual(['辛さ', 'トッピング'])
    expect(chicken.optionGroups[0]).toMatchObject({ min: 1, max: 1 })
    expect(chicken.optionGroups[1]).toMatchObject({ min: 0, max: 5 })
    expect(chicken.optionGroups[1].options[0]).toMatchObject({ name: 'チーズ', price: 150 })
  })

  it('saizeriya-menus 形式をそのまま取り込める（genre で分類、税込価格、余分な列は無視）', async () => {
    const s = await createStore('saizeriya', saizeriyaStyleMenu)
    const menu = await json(get(`${s.t}/menu`))
    expect(menu.categories.map((c: any) => c.name)).toEqual(['サラダ', 'ドリア&グラタン'])
    expect(menu.categories[0].items[0]).toMatchObject({ code: 1202, name: '小エビのサラダ', price: 350, icon: '🍤' })
    expect((await post(`${s.t}/orders`, { items: [{ code: 2302, quantity: 2 }] })).status).toBe(201)
    expect((await json(get(s.t))).total).toBe(600)
  })

  it.each([
    ['menus が無い', {}, 'menus'],
    [
      '番号の重複',
      {
        menus: [
          { id: 1, name: 'a', price: 1 },
          { id: 1, name: 'b', price: 1 },
        ],
      },
      '重複',
    ],
    ['価格が無い', { menus: [{ id: 1, name: 'a' }] }, 'menus[0]'],
    ['番号が5桁', { menus: [{ id: 10000, name: 'a', price: 1 }] }, 'id'],
    ['未定義のオプション', { menus: [{ id: 1, name: 'a', price: 1, options: ['x'] }] }, 'x'],
  ])('不正なデータ（%s）は場所を示して拒否し、既存メニューを壊さない', async (_name, body, hint) => {
    const res = await admin('PUT', '/stores/curry/menu', body)
    expect(res.status).toBe(400)
    expect((await json(res)).error).toContain(hint)
    expect((await json(get(`${curry.t}/menu`))).categories).toHaveLength(2)
  })

  it('再取り込みしても在庫数と品切れは保たれ、データから消えた商品は消える', async () => {
    await post(`${curry.base}/items/301/stock`, { stock: 7 }, curry.cookie)
    await post(`${curry.base}/items/102/sold-out`, { soldOut: true }, curry.cookie)
    const next = {
      menus: [...curryMenu.menus.filter((m) => m.id !== 101), { id: 302, name: 'チャイ', price: 450, category: 'ドリンク' }],
    }
    expect((await admin('PUT', '/stores/curry/menu', next)).status).toBe(200)

    const items = (await json(get(`${curry.t}/menu`))).categories.flatMap((c: any) => c.items)
    expect(items.map((i: any) => i.code)).toEqual([102, 301, 302])
    expect(items.find((i: any) => i.code === 301).stock).toBe(7)
    expect(items.find((i: any) => i.code === 102).soldOut).toBe(true)
    expect(items.every((i: any) => i.optionGroups.length === 0)).toBe(true)
  })

  it('取得元の指定を URL に変換する', () => {
    expect(menuSourceUrl('github:ryohidaka/saizeriya-menus/saizeriya.json')).toBe(
      'https://raw.githubusercontent.com/ryohidaka/saizeriya-menus/HEAD/saizeriya.json',
    )
    expect(menuSourceUrl('github:me/shop/data/menu.json@v2')).toBe('https://raw.githubusercontent.com/me/shop/v2/data/menu.json')
    expect(menuSourceUrl('https://example.com/menu.json')).toBe('https://example.com/menu.json')
    expect(menuSourceUrl('http://example.com/menu.json')).toBeNull()
    expect(menuSourceUrl('github:me')).toBeNull()
  })

  it('GITHUB_TOKEN があれば github: の取得元にだけ付けて送る（非公開リポジトリ用）', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(curryMenu))
    const sentAuth = () => new Headers(fetchSpy.mock.lastCall![1]!.headers).get('authorization')
    try {
      expect(await fetchDataset('github:me/private/stores/curry/menu.json', 'dummy')).toHaveProperty('items')
      expect(fetchSpy.mock.lastCall![0]).toBe('https://raw.githubusercontent.com/me/private/HEAD/stores/curry/menu.json')
      expect(sentAuth()).toBe('Bearer dummy')

      await fetchDataset('github:me/public/menu.json')
      expect(sentAuth()).toBeNull()
      // 他のサーバーにトークンを渡さない
      await fetchDataset('https://example.com/menu.json', 'dummy')
      expect(sentAuth()).toBeNull()
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe('管理者', () => {
  it('トークンが無い・違うと店舗を操作できない', async () => {
    expect((await request('PUT', '/api/admin/stores/x', { name: 'x', password: staffPass('x') })).status).toBe(401)
    expect((await request('GET', '/api/admin/stores', undefined, { authorization: 'Bearer nope' })).status).toBe(401)
  })

  it('店舗一覧を取得でき、パスワードは返さない', async () => {
    await admin('PUT', '/stores/curry', { name: 'カレー店', menuSource: 'github:me/curry/menu.json' })
    const stores = await json(admin('GET', '/stores'))
    expect(stores).toEqual([
      expect.objectContaining({ slug: 'curry', name: 'カレー店', menuSource: 'github:me/curry/menu.json' }),
    ])
    expect(JSON.stringify(stores)).not.toContain('password')
    // パスワードを省略した更新では既存のパスワードが残る
    expect((await post(`${curry.base}/login`, { password: staffPass('curry') })).status).toBe(200)
  })

  it('新規店舗はパスワード必須、slug は英小文字・数字・ハイフンのみ、取得元は解釈できる形式のみ', async () => {
    expect((await admin('PUT', '/stores/new', { name: 'x' })).status).toBe(400)
    expect((await admin('PUT', '/stores/Bad_Slug', { name: 'x', password: staffPass('x') })).status).toBe(400)
    expect((await admin('PUT', '/stores/curry', { name: 'x', menuSource: 'ftp://x' })).status).toBe(400)
  })
})

describe('注文', () => {
  it('不明な卓トークンは 404', async () => {
    expect((await get('/api/t/nope')).status).toBe(404)
    expect((await post('/api/t/nope/orders', { items: [{ code: 301, quantity: 1 }] })).status).toBe(404)
  })

  it('注文するとサーバー側で価格を計算し、履歴と合計に反映される', async () => {
    const res = await post(`${curry.t}/orders`, {
      items: [
        { code: 101, quantity: 2, optionIds: [await optionId(curry.t, '辛口'), await optionId(curry.t, 'チーズ')] },
        { code: 301, quantity: 1 },
      ],
    })
    expect(res.status).toBe(201)

    const state = await json(get(curry.t))
    expect(state.store.name).toBe('curry店')
    expect(state.table.name).toBe('1番卓')
    expect(state.total).toBe((900 + 150) * 2 + 400)
    expect(state.orders).toHaveLength(1)
    expect(state.orders[0].items[0]).toMatchObject({
      name: 'チキンカレー',
      options: '辛口 / チーズ',
      unitPrice: 1050,
      quantity: 2,
    })
  })

  it('同じ key の注文を再送しても二重に入らない', async () => {
    const body = { key: 'k-1', items: [{ code: 301, quantity: 1 }] }
    expect((await post(`${curry.t}/orders`, body)).status).toBe(201)
    expect((await post(`${curry.t}/orders`, body)).status).toBe(200)
    await post(`${curry.t}/orders`, { key: 'k-2', items: [{ code: 301, quantity: 1 }] })
    expect((await json(get(curry.t))).orders).toHaveLength(2)
  })

  it.each([
    ['空の注文', async () => ({ items: [] })],
    ['存在しない番号', async () => ({ items: [{ code: 999, quantity: 1 }] })],
    ['数量が不正', async () => ({ items: [{ code: 301, quantity: 0 }] })],
    ['必須オプション未選択', async () => ({ items: [{ code: 101, quantity: 1 }] })],
    [
      '単一選択に複数指定',
      async () => ({
        items: [{ code: 101, quantity: 1, optionIds: [await optionId(curry.t, '甘口'), await optionId(curry.t, '辛口')] }],
      }),
    ],
    [
      '商品に紐づかないオプション',
      async () => ({ items: [{ code: 301, quantity: 1, optionIds: [await optionId(curry.t, 'チーズ')] }] }),
    ],
  ])('%s は 400', async (_name, body) => {
    expect((await post(`${curry.t}/orders`, await body())).status).toBe(400)
    expect((await json(get(curry.t))).orders).toHaveLength(0)
  })
})

describe('スタッフ', () => {
  it('未ログイン・パスワード違い・存在しない店舗は入れない', async () => {
    expect((await get(`${curry.base}/orders`)).status).toBe(401)
    expect((await post(`${curry.base}/login`, { password: 'wrong' })).status).toBe(401)
    expect((await post('/api/s/nope/staff/login', { password: staffPass('curry') })).status).toBe(404)
  })

  it('店舗情報を取得できる', async () => {
    expect(await json(get(`${curry.base}/store`, curry.cookie))).toMatchObject({
      slug: 'curry',
      name: 'curry店',
      menuSource: null,
    })
  })

  it('未提供の注文一覧を取得し、提供済みにして、取り消せる', async () => {
    await post(`${curry.t}/orders`, { items: [{ code: 301, quantity: 1 }] })
    const orders = await json(get(`${curry.base}/orders`, curry.cookie))
    expect(orders).toHaveLength(1)
    expect(orders[0]).toMatchObject({ tableName: '1番卓' })
    expect(orders[0].items[0]).toMatchObject({ name: 'ラッシー', quantity: 1 })

    expect((await post(`${curry.base}/orders/${orders[0].id}/served`, {}, curry.cookie)).status).toBe(200)
    expect(await json(get(`${curry.base}/orders`, curry.cookie))).toEqual([])
    await post(`${curry.base}/orders/${orders[0].id}/served`, { served: false }, curry.cookie)
    expect(await json(get(`${curry.base}/orders`, curry.cookie))).toHaveLength(1)
  })

  it('卓の明細を確認して会計すると、次の客の履歴は空から始まる', async () => {
    await post(`${curry.t}/orders`, { items: [{ code: 301, quantity: 2 }] })
    let tables = await json(get(`${curry.base}/tables`, curry.cookie))
    expect(tables[0]).toMatchObject({ name: '1番卓', total: 800 })
    const bill = await json(get(`${curry.base}/tables/${tables[0].id}/orders`, curry.cookie))
    expect(bill[0].items[0]).toMatchObject({ name: 'ラッシー', quantity: 2, unitPrice: 400 })

    expect((await post(`${curry.base}/tables/${tables[0].id}/checkout`, {}, curry.cookie)).status).toBe(200)
    tables = await json(get(`${curry.base}/tables`, curry.cookie))
    expect(tables[0].total).toBe(0)
    expect(await json(get(curry.t))).toMatchObject({ orders: [], total: 0 })
  })

  it('品切れにすると注文できない', async () => {
    expect((await post(`${curry.base}/items/301/sold-out`, { soldOut: true }, curry.cookie)).status).toBe(200)
    expect((await post(`${curry.t}/orders`, { items: [{ code: 301, quantity: 1 }] })).status).toBe(400)
  })

  it('在庫数を設定すると注文で減り、0 になると品切れになる', async () => {
    expect((await post(`${curry.base}/items/301/stock`, { stock: 3 }, curry.cookie)).status).toBe(200)

    // 同じ商品が複数行に分かれていても合算で判定し、足りなければ何も入らない
    const over = await post(`${curry.t}/orders`, {
      items: [
        { code: 301, quantity: 2 },
        { code: 301, quantity: 2 },
      ],
    })
    expect(over.status).toBe(400)
    expect((await json(over)).error).toContain('残り3')

    expect((await post(`${curry.t}/orders`, { items: [{ code: 301, quantity: 3 }] })).status).toBe(201)
    const lassi = (await json(get(`${curry.t}/menu`))).categories[1].items[0]
    expect(lassi).toMatchObject({ code: 301, stock: 0, soldOut: true })
    expect((await post(`${curry.t}/orders`, { items: [{ code: 301, quantity: 1 }] })).status).toBe(400)

    await post(`${curry.base}/items/301/stock`, { stock: null }, curry.cookie)
    expect((await post(`${curry.t}/orders`, { items: [{ code: 301, quantity: 5 }] })).status).toBe(201)
    expect((await post(`${curry.base}/items/301/stock`, { stock: -1 }, curry.cookie)).status).toBe(400)
  })
})

describe('店舗の分離', () => {
  it('他店舗の注文・卓・商品は見えず、操作もできない', async () => {
    const other = await createStore('other', saizeriyaStyleMenu)
    await post(`${curry.t}/orders`, { items: [{ code: 301, quantity: 1 }] })
    const [order] = await json(get(`${curry.base}/orders`, curry.cookie))
    const [table] = await json(get(`${curry.base}/tables`, curry.cookie))

    // other 店の cookie は curry 店では通らない
    expect((await get(`${curry.base}/orders`, other.cookie)).status).toBe(401)

    // other 店のスタッフとして curry 店の ID を指定しても何も起きない
    expect(await json(get(`${other.base}/orders`, other.cookie))).toEqual([])
    await post(`${other.base}/orders/${order.id}/served`, {}, other.cookie)
    await post(`${other.base}/tables/${table.id}/checkout`, {}, other.cookie)
    await post(`${other.base}/items/301/sold-out`, { soldOut: true }, other.cookie)
    expect(await json(get(`${other.base}/tables/${table.id}/orders`, other.cookie))).toEqual([])
    expect(await json(get(`${curry.base}/orders`, curry.cookie))).toHaveLength(1)
    expect((await json(get(curry.t))).total).toBe(400)
    expect((await post(`${curry.t}/orders`, { items: [{ code: 301, quantity: 1 }] })).status).toBe(201)

    // 他店舗の番号では注文できない
    expect((await post(`${other.t}/orders`, { items: [{ code: 301, quantity: 1 }] })).status).toBe(400)
    expect((await post(`${curry.t}/orders`, { items: [{ code: 1202, quantity: 1 }] })).status).toBe(400)
  })
})
