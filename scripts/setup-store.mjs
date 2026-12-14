#!/usr/bin/env node
// 店舗を登録（または更新）し、メニューを取り込み、卓を用意して URL を表示する。
//
//   ADMIN_TOKEN=... STORE_PASSWORD=... node scripts/setup-store.mjs <slug> --name <店名> \
//     [--menu <menu.json> | --source github:owner/repo/menu.json[@ref]] [--tables <数>] [--url <サーバー>]
//
// --menu   手元の JSON をそのまま取り込む
// --source 取得元として登録し、そこから同期する（以後はスタッフ画面の「最新のメニューに同期」で更新できる）
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: 'string' },
    menu: { type: 'string' },
    source: { type: 'string' },
    tables: { type: 'string', default: '0' },
    url: { type: 'string', default: 'http://localhost:5173' },
  },
})
const slug = positionals[0]
const { ADMIN_TOKEN, STORE_PASSWORD } = process.env
if (!slug || !opt.name || !ADMIN_TOKEN || !STORE_PASSWORD) {
  console.error('使い方: ADMIN_TOKEN=... STORE_PASSWORD=... node scripts/setup-store.mjs <slug> --name <店名> [--menu file | --source github:...] [--tables n] [--url url]')
  process.exit(1)
}

async function call(method, path, body, headers = {}) {
  const res = await fetch(`${opt.url}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    console.error(`${method} ${path} → ${res.status}: ${data.error ?? ''}`)
    process.exit(1)
  }
  return { data, res }
}
const admin = (method, path, body) => call(method, `/admin${path}`, body, { authorization: `Bearer ${ADMIN_TOKEN}` })

await admin('PUT', `/stores/${slug}`, { name: opt.name, password: STORE_PASSWORD, menuSource: opt.source })
console.log(`店舗「${opt.name}」(${slug}) を登録しました`)

if (opt.menu) {
  const { data } = await admin('PUT', `/stores/${slug}/menu`, JSON.parse(await readFile(opt.menu, 'utf8')))
  console.log(`メニューを取り込みました: ${data.categories} カテゴリ / ${data.items} 品`)
}

const staff = `/s/${slug}/staff`
const login = await call('POST', `${staff}/login`, { password: STORE_PASSWORD })
const cookie = login.res.headers.getSetCookie()[0].split(';')[0]

if (opt.source) {
  const { data } = await call('POST', `${staff}/menu/sync`, {}, { cookie })
  console.log(`${opt.source} から同期しました: ${data.categories} カテゴリ / ${data.items} 品`)
}

let tables = (await call('GET', `${staff}/tables`, undefined, { cookie })).data
for (let n = tables.length + 1; n <= Number(opt.tables); n++) {
  await call('POST', `${staff}/tables`, { name: `${n}番卓` }, { cookie })
}
tables = (await call('GET', `${staff}/tables`, undefined, { cookie })).data

console.log(`\nスタッフ画面: ${opt.url}${staff}`)
for (const t of tables) console.log(`${t.name}: ${opt.url}/t/${t.token}`)
