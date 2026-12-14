import { DurableObject } from 'cloudflare:workers'

// 厨房画面へ「注文が変わった」ことだけを通知する。中身はクライアントが API で取り直す
export class KitchenHub extends DurableObject<Env> {
  fetch() {
    const { 0: client, 1: server } = new WebSocketPair()
    this.ctx.acceptWebSocket(server)
    return new Response(null, { status: 101, webSocket: client })
  }

  notify() {
    for (const ws of this.ctx.getWebSockets()) ws.send('orders')
  }
}
