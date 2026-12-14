# coder-order

卓の QR コードを読み取ってスマホから注文する、飲食店向けのオーダーシステム。複数店舗に対応し、
メニューは店舗ごとのデータセット（JSON）から取り込む。
Cloudflare Workers (Hono) + D1 + Durable Objects、フロントは React + Vite。

## 画面

- `/t/<token>` 客用。メニューから選ぶ／メニュー番号を入力する／注文履歴と合計を見る
- `/s/<slug>/staff` 店舗スタッフ用。未提供の注文（リアルタイム更新）、会計、在庫・品切れ、メニュー同期、卓の追加と QR 印刷

## メニューデータ

メニューは 1 店舗 1 ファイルの JSON で、GitHub リポジトリなどに置いて管理する。
形式は [docs/dataset.md](docs/dataset.md)、例は [datasets/curry-sample/menu.json](datasets/curry-sample/menu.json)。
[ryohidaka/saizeriya-menus](https://github.com/ryohidaka/saizeriya-menus) の `saizeriya.json` はそのまま取り込める。

店舗には取得元（`github:owner/repo/menu.json` など）を 1 つ登録でき、リポジトリを更新したあと
スタッフ画面の「最新のメニューに同期」を押すと反映される。品切れと在庫数は同期しても変わらない。

## 開発

```sh
pnpm install
cp .dev.vars.example .dev.vars   # ADMIN_TOKEN と SESSION_SECRET を設定
pnpm db:migrate                  # ローカル D1 に schema を適用
pnpm dev
pnpm test
```

別の端末で店舗を登録する。`ADMIN_TOKEN` は `.dev.vars` と同じ値、`STORE_PASSWORD` はその店舗のスタッフ用パスワード。

```sh
# サンプルのカレー店（手元の JSON を取り込む）
ADMIN_TOKEN=... STORE_PASSWORD=... pnpm store:setup curry --name "カレー店" \
  --menu datasets/curry-sample/menu.json --tables 4

# サイゼリヤのメニューで試す（GitHub から同期する）
ADMIN_TOKEN=... STORE_PASSWORD=... pnpm store:setup saizeriya-test --name "サイゼリヤメニュー（テスト用）" \
  --source github:ryohidaka/saizeriya-menus/saizeriya.json --tables 2
```

実行するとスタッフ画面と各卓の URL が表示される。

> saizeriya-menus は非公式のデータセットで、商品情報の著作権は株式会社サイゼリヤに帰属する。
> 動作確認用にとどめ、このデータを載せた店舗を公開環境で運用しないこと。

## デプロイ

```sh
pnpm exec wrangler d1 create coder-order      # 出力された database_id を wrangler.jsonc に書く
pnpm exec wrangler d1 migrations apply DB --remote
pnpm exec wrangler secret put ADMIN_TOKEN     # 店舗を登録する運営者用。長いランダムな値にする
pnpm exec wrangler secret put SESSION_SECRET  # スタッフのログイン cookie の署名用
pnpm exec wrangler secret put GITHUB_TOKEN    # 任意。非公開リポジトリのメニューを同期する場合だけ
pnpm run deploy
```

店舗の登録は開発時と同じスクリプトに `--url https://<デプロイ先>` を付けて行う。

## 店舗の情報を置く場所

このリポジトリには店舗に依存しないコードとサンプルだけを置く。実店舗の情報は店舗ごとのメニューリポジトリ
（非公開でよい）にまとめ、`menu.json` のほか、卓数や運用上のメモなどその店舗だけの情報もそこに置く。

```sh
ADMIN_TOKEN=... STORE_PASSWORD=... pnpm store:setup <slug> --name "<店名>" \
  --source github:<owner>/<店舗のリポジトリ>/menu.json --tables <卓数> --url https://<デプロイ先>
```

非公開のリポジトリから同期するには `GITHUB_TOKEN` が必要（[docs/dataset.md](docs/dataset.md)）。
fine-grained トークン 1 つに、店舗が増えるたびにそのリポジトリを追加していけばよい。
`ADMIN_TOKEN`・`SESSION_SECRET`・`GITHUB_TOKEN`・店舗のパスワードはどのリポジトリにも置かない。

## 管理 API

`Authorization: Bearer <ADMIN_TOKEN>` が必要。

| メソッド | パス | 内容 |
| --- | --- | --- |
| `GET` | `/api/admin/stores` | 店舗一覧 |
| `PUT` | `/api/admin/stores/<slug>` | 店舗の作成・更新。`{ name, password, menuSource }` |
| `PUT` | `/api/admin/stores/<slug>/menu` | データセットの JSON を直接取り込む |

## ライセンス

[AGPL-3.0](LICENSE)
