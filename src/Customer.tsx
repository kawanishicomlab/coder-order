import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, ApiError, timeOf, yen, type Category, type Item, type TableState } from './api.ts'
import { Dialog, Icon, Sheet, Stepper, useToast } from './ui.tsx'

type Line = { code: number; optionIds: number[]; quantity: number }
type Tab = 'menu' | 'code' | 'cart' | 'bill'

const lineKey = (l: Line) => `${l.code}:${[...l.optionIds].sort((a, b) => a - b).join(',')}`
const chosen = (item: Item, optionIds: number[]) =>
  item.optionGroups.flatMap((g) => g.options).filter((o) => optionIds.includes(o.id))
const unitPrice = (item: Item, optionIds: number[]) =>
  item.price + chosen(item, optionIds).reduce((sum, o) => sum + o.price, 0)

// randomUUID は http の LAN 内アクセスでは使えないため getRandomValues で作る
const newKey = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')

function ItemSheet({ item, onAdd, onClose }: { item: Item; onAdd: (line: Line) => void; onClose: () => void }) {
  // 必須の単一選択は先頭を初期選択にしておく
  const [optionIds, setOptionIds] = useState(() =>
    item.optionGroups.filter((g) => g.min === 1 && g.max === 1).map((g) => g.options[0].id),
  )
  const [quantity, setQuantity] = useState(1)

  const toggle = (groupId: number, optionId: number) => {
    const group = item.optionGroups.find((g) => g.id === groupId)!
    const inGroup = group.options.map((o) => o.id)
    if (group.max === 1) {
      const rest = optionIds.filter((id) => !inGroup.includes(id))
      const deselect = optionIds.includes(optionId) && group.min === 0
      setOptionIds(deselect ? rest : [...rest, optionId])
    } else if (optionIds.includes(optionId)) {
      setOptionIds(optionIds.filter((id) => id !== optionId))
    } else if (optionIds.filter((id) => inGroup.includes(id)).length < group.max) {
      setOptionIds([...optionIds, optionId])
    }
  }
  const valid = item.optionGroups.every((g) => {
    const n = g.options.filter((o) => optionIds.includes(o.id)).length
    return n >= g.min && n <= g.max
  })

  return (
    <Sheet label={item.name} onClose={onClose}>
      <div className="sheet-head">
        <span className="code">{item.code}</span>
        <h2>{item.name}</h2>
        <span className="price">{yen(item.price)}</span>
      </div>
      {item.description && <p className="muted">{item.description}</p>}
      {item.optionGroups.map((g) => (
        <fieldset key={g.id}>
          <legend>
            {g.name}
            <span className={g.min > 0 ? 'tag need' : 'tag'}>
              {g.min > 0 ? '必須' : g.max > 1 ? `${g.max}つまで` : '任意'}
            </span>
          </legend>
          <div className="chips">
            {g.options.map((o) => (
              <button
                key={o.id}
                className={optionIds.includes(o.id) ? 'chip on' : 'chip'}
                aria-pressed={optionIds.includes(o.id)}
                onClick={() => toggle(g.id, o.id)}
              >
                {o.name}
                {o.price > 0 && <small>+{yen(o.price)}</small>}
              </button>
            ))}
          </div>
        </fieldset>
      ))}
      <div className="sheet-foot">
        <Stepper value={quantity} max={item.stock ?? 99} onChange={setQuantity} label={item.name} />
        <button className="primary" disabled={!valid} onClick={() => onAdd({ code: item.code, optionIds, quantity })}>
          <span>カートに入れる</span>
          <b>{yen(unitPrice(item, optionIds) * quantity)}</b>
        </button>
      </div>
    </Sheet>
  )
}

function MenuTab({
  menu,
  count,
  onPick,
  onQuick,
}: {
  menu: Category[]
  count: (code: number) => number
  onPick: (item: Item) => void
  onQuick: (item: Item, quantity: number) => void
}) {
  const [active, setActive] = useState(menu[0]?.id)
  const chips = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        const top = entries.find((e) => e.isIntersecting)
        if (top) setActive(Number((top.target as HTMLElement).dataset.id))
      },
      { rootMargin: '-64px 0px -70% 0px' },
    )
    document.querySelectorAll('.menu-section').forEach((el) => observer.observe(el))
    return () => observer.disconnect()
  }, [menu.length])

  useEffect(() => {
    chips.current?.querySelector('.on')?.scrollIntoView({ inline: 'center', block: 'nearest' })
  }, [active])

  return (
    <>
      <div className="category-bar" ref={chips}>
        {menu.map((c) => (
          <button
            key={c.id}
            className={c.id === active ? 'on' : ''}
            onClick={() => document.getElementById(`cat-${c.id}`)?.scrollIntoView({ behavior: 'smooth' })}
          >
            {c.name}
          </button>
        ))}
      </div>
      {menu.map((c) => (
        <section key={c.id} id={`cat-${c.id}`} data-id={c.id} className="menu-section">
          <h2>{c.name}</h2>
          <ul className="items">
            {c.items.map((i) => {
              const n = count(i.code)
              const simple = i.optionGroups.length === 0
              return (
                <li key={i.code} className={i.soldOut ? 'item sold-out' : 'item'}>
                  <span className="item-icon" aria-hidden="true">
                    {i.icon}
                  </span>
                  <div className="item-body">
                    <b>{i.name}</b>
                    {i.description && <small>{i.description}</small>}
                    <span className="item-meta">
                      <span className="price">{yen(i.price)}</span>
                      <span className="code">{i.code}</span>
                      {!i.soldOut && i.stock !== null && i.stock <= 5 && <span className="tag need few">残り{i.stock}</span>}
                    </span>
                  </div>
                  {i.soldOut ? (
                    <span className="tag need">品切れ</span>
                  ) : simple && n > 0 ? (
                    <Stepper value={n} min={0} max={i.stock ?? 99} onChange={(q) => onQuick(i, q)} label={i.name} />
                  ) : (
                    <button
                      className="add"
                      onClick={() => (simple ? onQuick(i, 1) : onPick(i))}
                      aria-label={`${i.name}を${simple ? 'カートに入れる' : '選ぶ'}`}
                    >
                      {simple ? '＋' : '選ぶ'}
                      {n > 0 && <span className="badge">{n}</span>}
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </>
  )
}

function CodeTab({ items, onPick, onQuick }: { items: Map<number, Item>; onPick: (item: Item) => void; onQuick: (item: Item, quantity: number) => void }) {
  const [code, setCode] = useState('')
  const [quantity, setQuantity] = useState(1)
  const item = items.get(Number(code))
  const press = (next: string) => {
    setCode(next)
    setQuantity(1)
  }
  return (
    <section className="pad">
      <p className="muted">メニュー表の番号を入力してください</p>
      <div className={code ? 'pad-display' : 'pad-display empty'} aria-live="polite">
        {code || '番号'}
      </div>
      <div className="pad-result">
        {item ? (
          <div className={item.soldOut ? 'item sold-out' : 'item'}>
            <div className="item-body">
              <b>{item.name}</b>
              <span className="price">{yen(item.price)}</span>
            </div>
            {item.soldOut ? (
              <span className="tag need">品切れ</span>
            ) : (
              item.optionGroups.length === 0 && <Stepper value={quantity} max={item.stock ?? 99} onChange={setQuantity} label={item.name} />
            )}
          </div>
        ) : (
          code && <p className="muted">この番号のメニューはありません</p>
        )}
      </div>
      <div className="pad-keys">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <button key={d} onClick={() => press((code + d).slice(0, 4))}>
            {d}
          </button>
        ))}
        <button className="sub" onClick={() => press('')}>
          クリア
        </button>
        <button onClick={() => press((code + '0').slice(0, 4))}>0</button>
        <button className="sub" onClick={() => press(code.slice(0, -1))} aria-label="1文字消す">
          ⌫
        </button>
      </div>
      <button
        className="primary wide"
        disabled={!item || item.soldOut}
        onClick={() => {
          if (item!.optionGroups.length === 0) onQuick(item!, quantity)
          else onPick(item!)
          press('')
        }}
      >
        {item && item.optionGroups.length > 0 ? '辛さなどを選ぶ' : 'カートに入れる'}
      </button>
    </section>
  )
}

function Order({ token, menu, state, reload }: { token: string; menu: Category[]; state: TableState; reload: () => Promise<void> }) {
  const storageKey = `cart:${token}`
  const [tab, setTab] = useState<Tab>('menu')
  const [cart, setCartState] = useState<Line[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    } catch {
      return []
    }
  })
  const [picking, setPicking] = useState<Item>()
  const [confirming, setConfirming] = useState(false)
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const [done, setDone] = useState(false)
  const [paying, setPaying] = useState(false)
  const [toast, showToast] = useToast()
  // カートの中身が変わるまで同じ key を使い、再送しても二重注文にならないようにする
  const orderKey = useRef(newKey())

  const items = useMemo(() => new Map(menu.flatMap((c) => c.items).map((i) => [i.code, i])), [menu])
  const lines = cart.flatMap((l) => {
    const item = items.get(l.code)
    // メニュー更新で無くなった商品・オプションを含む行は捨てる
    const known = item?.optionGroups.flatMap((g) => g.options.map((o) => o.id)) ?? []
    return item && l.optionIds.every((id) => known.includes(id)) ? [{ ...l, item }] : []
  })
  const cartCount = lines.reduce((n, l) => n + l.quantity, 0)
  const cartTotal = lines.reduce((n, l) => n + unitPrice(l.item, l.optionIds) * l.quantity, 0)
  const hasSoldOut = lines.some((l) => l.item.soldOut)

  const setCart = (next: Line[]) => {
    orderKey.current = newKey()
    setCartState(next)
    localStorage.setItem(storageKey, JSON.stringify(next))
  }
  const setQuantity = (key: string, quantity: number) =>
    setCart(cart.flatMap((l) => (lineKey(l) !== key ? [l] : quantity > 0 ? [{ ...l, quantity }] : [])))
  const add = (line: Line) => {
    const same = cart.find((l) => lineKey(l) === lineKey(line))
    if (same) setQuantity(lineKey(same), Math.min(99, same.quantity + line.quantity))
    else setCart([...cart, line])
    setPicking(undefined)
    showToast(`${items.get(line.code)!.name} をカートに入れました`)
  }
  // オプションのない商品は一覧から直接数量を変えられる
  const quick = (item: Item, quantity: number) => {
    const key = lineKey({ code: item.code, optionIds: [], quantity })
    if (cart.some((l) => lineKey(l) === key)) setQuantity(key, quantity)
    else add({ code: item.code, optionIds: [], quantity })
  }
  const go = (next: Tab) => {
    setTab(next)
    scrollTo(0, 0)
  }

  const send = async () => {
    setSending(true)
    setSendError('')
    try {
      await api(`/t/${token}/orders`, {
        key: orderKey.current,
        items: lines.map((l) => ({ code: l.code, quantity: l.quantity, optionIds: l.optionIds })),
      })
      setCart([])
      setConfirming(false)
      setDone(true)
    } catch (e) {
      setSendError(e instanceof ApiError ? e.message : '通信できませんでした。電波の良い場所でもう一度お試しください。')
    } finally {
      setSending(false)
      reload()
    }
  }

  const tabs: [Tab, string, React.ReactNode][] = [
    ['menu', 'メニュー', Icon.menu],
    ['code', '番号で注文', Icon.keypad],
    ['cart', 'カート', Icon.cart],
    ['bill', '履歴・会計', Icon.receipt],
  ]

  return (
    <div className="customer">
      <header className="top">
        <h1>{state.store.name}</h1>
        <span className="table-pill">{state.table.name}</span>
      </header>

      <main>
        {tab === 'menu' && (
          <MenuTab
            menu={menu}
            count={(code) => lines.filter((l) => l.code === code).reduce((n, l) => n + l.quantity, 0)}
            onPick={setPicking}
            onQuick={quick}
          />
        )}

        {tab === 'code' && <CodeTab items={items} onPick={setPicking} onQuick={quick} />}

        {tab === 'cart' && (
          <section className="page">
            <h2>カート</h2>
            {lines.length === 0 ? (
              <div className="empty">
                <div className="empty-icon">{Icon.cart}</div>
                <p>カートは空です</p>
                <button className="ghost" onClick={() => go('menu')}>
                  メニューを見る
                </button>
              </div>
            ) : (
              <>
                <ul className="card lines">
                  {lines.map((l) => (
                    <li key={lineKey(l)}>
                      <div className="line-body">
                        <b>{l.item.name}</b>
                        {l.optionIds.length > 0 && (
                          <small>
                            {chosen(l.item, l.optionIds)
                              .map((o) => o.name)
                              .join(' / ')}
                          </small>
                        )}
                        {l.item.soldOut ? (
                          <span className="tag need">品切れのため削除してください</span>
                        ) : (
                          <span className="price">{yen(unitPrice(l.item, l.optionIds) * l.quantity)}</span>
                        )}
                      </div>
                      <Stepper value={l.quantity} min={0} max={l.item.stock ?? 99} onChange={(q) => setQuantity(lineKey(l), q)} label={l.item.name} />
                    </li>
                  ))}
                </ul>
                <div className="sum">
                  <span>小計（税込）</span>
                  <b>{yen(cartTotal)}</b>
                </div>
                <button className="primary wide" disabled={hasSoldOut} onClick={() => setConfirming(true)}>
                  注文内容を確認する
                </button>
                <p className="hint">まだ注文は送信されていません</p>
              </>
            )}
          </section>
        )}

        {tab === 'bill' && (
          <section className="page">
            <h2>注文履歴</h2>
            {state.orders.length === 0 ? (
              <div className="empty">
                <div className="empty-icon">{Icon.receipt}</div>
                <p>まだ注文はありません</p>
              </div>
            ) : (
              <>
                {state.orders.map((o, n) => (
                  <div key={o.id} className="card">
                    <div className="card-head">
                      <b>
                        {n + 1}回目 <span className="muted">{timeOf(o.createdAt)}</span>
                      </b>
                      <span className={o.served ? 'tag ok' : 'tag wait'}>{o.served ? '提供済み' : '調理中'}</span>
                    </div>
                    <ul className="lines">
                      {o.items.map((i, k) => (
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
                  </div>
                ))}
                <div className="sum total">
                  <span>合計（税込）</span>
                  <b>{yen(state.total)}</b>
                </div>
                <button className="primary wide" onClick={() => setPaying(true)}>
                  お会計に進む
                </button>
              </>
            )}
          </section>
        )}
      </main>

      {cartCount > 0 && (tab === 'menu' || tab === 'code') && (
        <button className="cart-bar" onClick={() => go('cart')}>
          <span className="badge">{cartCount}</span>
          <span>カートを見る</span>
          <b>{yen(cartTotal)}</b>
        </button>
      )}

      <nav className="bottom-nav">
        {tabs.map(([id, label, icon]) => (
          <button key={id} className={tab === id ? 'on' : ''} aria-current={tab === id} onClick={() => go(id)}>
            <span className="nav-icon">
              {icon}
              {id === 'cart' && cartCount > 0 && <span className="badge" key={cartCount}>{cartCount}</span>}
            </span>
            {label}
          </button>
        ))}
      </nav>

      {toast}

      {picking && <ItemSheet item={picking} onAdd={add} onClose={() => setPicking(undefined)} />}

      {confirming && (
        <Dialog label="注文の確認" onClose={() => !sending && setConfirming(false)}>
          <h2>この内容で注文しますか？</h2>
          <ul className="lines compact">
            {lines.map((l) => (
              <li key={lineKey(l)}>
                <div className="line-body">
                  <span>{l.item.name}</span>
                  {l.optionIds.length > 0 && (
                    <small>
                      {chosen(l.item, l.optionIds)
                        .map((o) => o.name)
                        .join(' / ')}
                    </small>
                  )}
                </div>
                <b>× {l.quantity}</b>
              </li>
            ))}
          </ul>
          <div className="sum">
            <span>{cartCount}点</span>
            <b>{yen(cartTotal)}</b>
          </div>
          {sendError && <p className="alert">{sendError}</p>}
          <div className="actions">
            <button className="ghost" disabled={sending} onClick={() => setConfirming(false)}>
              戻る
            </button>
            <button className="primary" disabled={sending} onClick={send}>
              {sending ? '送信中…' : sendError ? 'もう一度送信' : '注文する'}
            </button>
          </div>
        </Dialog>
      )}

      {done && (
        <Dialog label="注文完了" onClose={() => setDone(false)}>
          <div className="done-mark">{Icon.check}</div>
          <h2>ご注文を承りました</h2>
          <p className="muted">お料理ができるまで少々お待ちください</p>
          <div className="actions">
            <button
              className="ghost"
              onClick={() => {
                setDone(false)
                go('bill')
              }}
            >
              履歴を見る
            </button>
            <button
              className="primary"
              onClick={() => {
                setDone(false)
                go('menu')
              }}
            >
              続けて注文する
            </button>
          </div>
        </Dialog>
      )}

      {paying && (
        <Dialog label="お会計" onClose={() => setPaying(false)}>
          <p className="muted">この画面をレジでお見せください</p>
          <div className="pay-table">{state.table.name}</div>
          <div className="pay-total">{yen(state.total)}</div>
          <p className="muted">（税込）</p>
          <button className="ghost wide" onClick={() => setPaying(false)}>
            閉じる
          </button>
        </Dialog>
      )}
    </div>
  )
}

export default function Customer({ token }: { token: string }) {
  const [data, setData] = useState<{ menu: Category[]; state: TableState }>()
  const [error, setError] = useState<{ message: string; retry: boolean }>()
  const [offline, setOffline] = useState(!navigator.onLine)

  const loaded = useRef(false)
  const load = useCallback(async () => {
    try {
      const [m, state] = await Promise.all([api<{ categories: Category[] }>(`/t/${token}/menu`), api<TableState>(`/t/${token}`)])
      loaded.current = true
      setData({ menu: m.categories, state })
      document.title = `ご注文 | ${state.store.name}`
      setError(undefined)
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        setData(undefined)
        setError({ message: 'この QR コードは使えません。テーブルの QR コードを読み取り直してください。', retry: false })
      } else if (!loaded.current) {
        // 表示済みのメニューがあれば、一時的な通信失敗では画面を壊さない
        setError({ message: '通信できませんでした。', retry: true })
      }
    }
  }, [token])

  // 品切れや提供状況、同じ卓の他の人の注文を反映するため定期的に取り直す
  useEffect(() => {
    load()
    const refresh = () => document.visibilityState === 'visible' && load()
    const timer = setInterval(refresh, 15000)
    const net = () => {
      setOffline(!navigator.onLine)
      refresh()
    }
    document.addEventListener('visibilitychange', refresh)
    addEventListener('online', net)
    addEventListener('offline', net)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
      removeEventListener('online', net)
      removeEventListener('offline', net)
    }
  }, [load])

  if (error) {
    return (
      <main className="center">
        <p>{error.message}</p>
        {error.retry && (
          <button className="primary" onClick={load}>
            再読み込み
          </button>
        )}
      </main>
    )
  }
  if (!data) {
    return (
      <main className="center">
        <div className="spinner" aria-label="読み込み中" />
      </main>
    )
  }
  return (
    <>
      {offline && <div className="offline">オフラインです。電波の良い場所でご利用ください。</div>}
      <Order token={token} menu={data.menu} state={data.state} reload={load} />
    </>
  )
}
