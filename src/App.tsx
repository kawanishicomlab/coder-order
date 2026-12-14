import Customer from './Customer.tsx'
import Staff from './Staff.tsx'

export default function App() {
  const token = location.pathname.match(/^\/t\/([^/]+)/)?.[1]
  if (token) return <Customer token={token} />
  const slug = location.pathname.match(/^\/s\/([^/]+)\/staff/)?.[1]
  if (slug) return <Staff slug={slug} />
  return (
    <main className="center">
      <p>テーブルの QR コードを読み取ってご注文ください。</p>
    </main>
  )
}
