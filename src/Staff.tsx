import QRCode from 'qrcode'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  api,
  ApiError,
  timeOf,
  yen,
  type Category,
  type Item,
  type Order,
  type StaffTable,
  type StoreInfo,
} from './api.ts'
import { Dialog, Icon, useToast } from './ui.tsx'

type Tab = 'orders' | 'tables' | 'menu' | 'qr'

function Qr({ url }: { url: string }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    QRCode.toDataURL(url, { width: 480, margin: 1 }).then(setSrc)
  }, [url])
  return src ? <img src={src} alt="" /> : null
}

function Login({ base, onDone }: { base: string; onDone: () => void }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  return (
    <form
      className="center login"
      onSubmit={(e) => {
        e.preventDefault()
        api(`${base}/login`, { password }).then(onDone, (err: Error) => setError(err.message))
      }}
    >
      <h1>スタッフログイン</h1>
      <input
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder="パスワード"
        aria-label="パスワード"
        autoFocus
      />
      <button className="primary" disabled={!password}>
        ログイン
      </button>
      {error && <p className="alert">{error}</p>}
    </form>
  )
}

function chime(ctx: AudioContext) {
  for (const [freq, at] of [
    [880, 0],
    [1175, 0.18],
  ]) {
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.frequency.value = freq
    gain.gain.setValueAtTime(0.25, ctx.currentTime + at)
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + at + 0.4)
    osc.connect(gain).connect(ctx.destination)
    osc.start(ctx.currentTime + at)
    osc.stop(ctx.currentTime + at + 0.4)
  }
}

export default function Staff({ slug }: { slug: string }) {
  const base = `/s/${slug}/staff`
  const [authed, setAuthed] = useState<boolean>()
  const [missing, setMissing] = useState(false)
  const [store, setStore] = useState<StoreInfo>()
  const [syncing, setSyncing] = useState(false)
  const [tab, setTab] = useState<Tab>('orders')
  const [orders, setOrders] = useState<Order[]>([])
  const [tables, setTables] = useState<StaffTable[]>([])
  const [menu, setMenu] = useState<Category[]>([])
  const [now, setNow] = useState(Date.now)
  const [live, setLive] = useState(false)
  const [sound, setSound] = useState(false)
  const [bill, setBill] = useState<{ table: StaffTable; orders: Order[] }>()
  const [checkout, setCheckout] = useState(false)
  const [newTable, setNewTable] = useState('')
  const [stockEdit, setStockEdit] = useState<{ item: Item; value: string }>()
  const [toast, showToast] = useToast()
  const audio = useRef<AudioContext>(undefined)
  const lastOrderId = useRef<number>(undefined)

  const load = useCallback(async () => {
    try {
      const [o, t, m, s] = await Promise.all([
        api<Order[]>(`${base}/orders`),
        api<StaffTable[]>(`${base}/tables`),
        api<{ categories: Category[] }>(`${base}/menu`),
        api<StoreInfo>(`${base}/store`),
      ])
      const newest = Math.max(0, ...o.map((x) => x.id))
      if (lastOrderId.current !== undefined && newest > lastOrderId.current && audio.current) chime(audio.current)
      lastOrderId.current = Math.max(newest, lastOrderId.current ?? 0)
      setOrders(o)
      setTables(t)
      setMenu(m.categories)
      setStore(s)
      document.title = `スタッフ | ${s.name}`
      setAuthed(true)
      setNow(Date.now())
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setAuthed(false)
      if (e instanceof ApiError && e.status === 404) setMissing(true)
    }
  }, [base])

  useEffect(() => {
    load()
  }, [load])

  // 新規注文は WebSocket で即時に、取りこぼし対策として30秒ごとにも取り直す
  useEffect(() => {
    if (!authed) return
    let ws: WebSocket | undefined
    let closed = false
    let retry: ReturnType<typeof setTimeout>
    const connect = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api${base}/ws`)
      ws.onopen = () => {
        setLive(true)
        load()
      }
      ws.onmessage = load
      ws.onclose = () => {
        setLive(false)
        if (!closed) retry = setTimeout(connect, 3000)
      }
    }
    connect()
    const timer = setInterval(load, 30000)
    return () => {
      closed = true
      clearTimeout(retry)
      clearInterval(timer)
      ws?.close()
    }
  }, [authed, load, base])

  if (missing) return <main className="center">この店舗は登録されていません。</main>
  if (authed === undefined) {
    return (
      <main className="center">
        <div className="spinner" aria-label="読み込み中" />
      </main>
    )
  }
  if (!authed) return <Login base={base} onDone={load} />

  const act = (path: string, body: unknown = {}) =>
    api(path, body).then(load, (e: Error) => showToast(e.message))
  const minutesAgo = (iso: string) => Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000))

  const serve = async (o: Order) => {
    await act(`${base}/orders/${o.id}/served`)
    showToast(`${o.tableName} を提供済みにしました`, {
      label: '元に戻す',
      run: () => act(`${base}/orders/${o.id}/served`, { served: false }),
    })
  }
  const openBill = async (table: StaffTable) =>
    setBill({ table, orders: await api<Order[]>(`${base}/tables/${table.id}/orders`) })
  const toggleSound = () => {
    if (!sound) {
      audio.current ??= new AudioContext()
      audio.current.resume()
      chime(audio.current)
    }
    setSound(!sound)
    if (sound) {
      audio.current?.close()
      audio.current = undefined
    }
  }

  const tabs: [Tab, string][] = [
    ['orders', `注文${orders.length > 0 ? `（${orders.length}）` : ''}`],
    ['tables', '卓・会計'],
    ['menu', '在庫・品切れ'],
    ['qr', 'QR'],
  ]

  return (
    <div className="staff">
      <header className="top no-print">
        <h1>{store?.name} スタッフ</h1>
        <span className={live ? 'status live' : 'status'}>{live ? '接続中' : '再接続中…'}</span>
        <button className={sound ? 'sound on' : 'sound'} onClick={toggleSound} aria-pressed={sound}>
          通知音 {sound ? 'ON' : 'OFF'}
        </button>
      </header>
      <nav className="staff-tabs no-print">
        {tabs.map(([id, label]) => (
          <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </nav>

      {tab === 'orders' && (
        <section className="tickets">
          {orders.length === 0 && (
            <div className="empty">
              <div className="empty-icon">{Icon.check}</div>
              <p>未提供の注文はありません</p>
            </div>
          )}
          {orders.map((o) => {
            const minutes = minutesAgo(o.createdAt)
            return (
              <article key={o.id} className={minutes >= 10 ? 'card ticket late' : 'card ticket'}>
                <div className="card-head">
                  <b className="ticket-table">{o.tableName}</b>
                  <span className="ticket-time">
                    {timeOf(o.createdAt)}
                    <b>{minutes}分</b>
                  </span>
                </div>
                <ul className="lines">
                  {o.items.map((i, k) => (
                    <li key={k}>
                      <div className="line-body">
                        <b>{i.name}</b>
                        {i.options && <small>{i.options}</small>}
                      </div>
                      <b className="qty">× {i.quantity}</b>
                    </li>
                  ))}
                </ul>
                <button className="primary wide" onClick={() => serve(o)}>
                  提供済みにする
                </button>
              </article>
            )
          })}
        </section>
      )}

      {tab === 'tables' && (
        <section className="page">
          <ul className="card lines">
            {tables.map((t) => (
              <li key={t.id}>
                <button className="row-button" onClick={() => openBill(t)}>
                  <b>{t.name}</b>
                  <span className={t.total > 0 ? 'tag wait' : 'tag'}>{t.total > 0 ? '利用中' : '空席'}</span>
                  <span className="price">{yen(t.total)}</span>
                  {Icon.chevron}
                </button>
              </li>
            ))}
          </ul>
          <form
            className="add-table"
            onSubmit={(e) => {
              e.preventDefault()
              act(`${base}/tables`, { name: newTable }).then(() => setNewTable(''))
            }}
          >
            <input value={newTable} onChange={(e) => setNewTable(e.target.value)} placeholder="卓名（例: 3番卓）" aria-label="追加する卓名" />
            <button className="ghost" disabled={!newTable.trim()}>
              卓を追加
            </button>
          </form>
        </section>
      )}

      {tab === 'menu' && (
        <section className="page">
          {store?.menuSource && (
            <div className="card sync">
              <div className="line-body">
                <b>メニューデータ</b>
                <small>{store.menuSource}</small>
                <small>最終同期:{' '}
                  {store.menuSyncedAt
                    ? new Date(`${store.menuSyncedAt.replace(' ', 'T')}Z`).toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' })
                    : '未同期'}
                </small>
              </div>
              <button
                className="ghost"
                disabled={syncing}
                onClick={async () => {
                  setSyncing(true)
                  try {
                    const r = await api<{ items: number }>(`${base}/menu/sync`, {})
                    showToast(`メニューを同期しました（${r.items}品）`)
                  } catch (e) {
                    showToast((e as Error).message)
                  }
                  setSyncing(false)
                  load()
                }}
              >
                {syncing ? '同期中…' : '最新のメニューに同期'}
              </button>
            </div>
          )}
          {menu.map((c) => (
            <div key={c.id} className="menu-section">
              <h2>{c.name}</h2>
              <ul className="card lines">
                {c.items.map((i) => (
                  <li key={i.code}>
                    <div className="row-button">
                      <span className="code">{i.code}</span>
                      <b>{i.name}</b>
                      {i.soldOut && <span className="tag need">品切れ中</span>}
                      <button
                        className="stock"
                        onClick={() => {
                          setStockEdit({ item: i, value: i.stock === null ? '' : String(i.stock) })
                        }}
                      >
                        {i.stock === null ? '在庫数を設定' : `残り ${i.stock}`}
                      </button>
                      <input
                        type="checkbox"
                        className="switch"
                        checked={i.soldOut}
                        disabled={i.stock === 0}
                        onChange={(e) => act(`${base}/items/${i.code}/sold-out`, { soldOut: e.target.checked })}
                        aria-label={`${i.name}を品切れにする`}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      )}

      {tab === 'qr' && (
        <section className="page">
          <button className="primary no-print" onClick={() => print()}>
            QR コードを印刷する
          </button>
          <div className="qr-grid">
            {tables.map((t) => (
              <div key={t.id} className="qr-card">
                <span className="qr-shop">{store?.name}</span>
                <b>{t.name}</b>
                <Qr url={`${location.origin}/t/${t.token}`} />
                <span>
                  スマートフォンで読み取って
                  <br />
                  ご注文ください
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {toast}

      {stockEdit && (
        <Dialog label="在庫数の設定" onClose={() => setStockEdit(undefined)}>
          <h2>{stockEdit.item.name} の残り数</h2>
          <p className="muted">注文が入るたびに自動で減り、0 になると品切れになります。</p>
          <input
            className="stock-input"
            type="number"
            inputMode="numeric"
            min={0}
            value={stockEdit.value}
            onChange={(e) => setStockEdit({ ...stockEdit, value: e.target.value })}
            placeholder="数えない"
            aria-label="残り数"
            autoFocus
          />
          <div className="actions">
            <button
              className="ghost"
              onClick={() => {
                act(`${base}/items/${stockEdit.item.code}/stock`, { stock: null })
                setStockEdit(undefined)
              }}
            >
              数えない
            </button>
            <button
              className="primary"
              disabled={!/^\d+$/.test(stockEdit.value)}
              onClick={() => {
                act(`${base}/items/${stockEdit.item.code}/stock`, { stock: Number(stockEdit.value) })
                setStockEdit(undefined)
              }}
            >
              保存する
            </button>
          </div>
        </Dialog>
      )}

      {bill && !checkout && (
        <Dialog label={`${bill.table.name}の明細`} onClose={() => setBill(undefined)}>
          <h2>{bill.table.name}</h2>
          {bill.orders.length === 0 ? (
            <p className="muted">注文はありません</p>
          ) : (
            <ul className="lines compact">
              {bill.orders
                .flatMap((o) => o.items)
                .map((i, k) => (
                  <li key={k}>
                    <div className="line-body">
                      <span>
                        {i.name} <span className="muted">× {i.quantity}</span>
                      </span>
                      {i.options && <small>{i.options}</small>}
                    </div>
                    <span className="price">{yen(i.unitPrice * i.quantity)}</span>
                  </li>
                ))}
            </ul>
          )}
          <div className="sum total">
            <span>合計（税込）</span>
            <b>{yen(bill.table.total)}</b>
          </div>
          <div className="actions">
            <button className="ghost" onClick={() => setBill(undefined)}>
              閉じる
            </button>
            <button className="primary" disabled={bill.orders.length === 0} onClick={() => setCheckout(true)}>
              会計済みにする
            </button>
          </div>
        </Dialog>
      )}

      {bill && checkout && (
        <Dialog label="会計の確認" onClose={() => setCheckout(false)}>
          <h2>
            {bill.table.name} を {yen(bill.table.total)} で会計済みにしますか？
          </h2>
          <p className="muted">この卓の注文履歴がリセットされ、次のお客様が使えるようになります。</p>
          <div className="actions">
            <button className="ghost" onClick={() => setCheckout(false)}>
              戻る
            </button>
            <button
              className="primary"
              onClick={async () => {
                await act(`${base}/tables/${bill.table.id}/checkout`)
                showToast(`${bill.table.name} を会計済みにしました`)
                setCheckout(false)
                setBill(undefined)
              }}
            >
              会計済みにする
            </button>
          </div>
        </Dialog>
      )}
    </div>
  )
}
