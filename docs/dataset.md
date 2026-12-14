# メニューデータセットの形式

店舗のメニューは 1 つの JSON ファイル（`menu.json`）で管理する。
[ryohidaka/saizeriya-menus](https://github.com/ryohidaka/saizeriya-menus) の `saizeriya.json` と同じ形で、
そのファイルはそのまま取り込める。

店舗ごとにリポジトリを分けてもよいし、1 つのリポジトリに複数店舗のファイルを置いてもよい。
システム側は店舗ごとに「取得元」を 1 つ持ち、そこから同期する。

## 最小の例

```json
{
  "menus": [
    { "id": 101, "name": "チキンカレー", "price_with_tax": 900, "category": "カレー" },
    { "id": 301, "name": "ラッシー", "price_with_tax": 400, "category": "ドリンク" }
  ]
}
```

## `menus[]`（必須）

| キー | 必須 | 内容 |
| --- | --- | --- |
| `id` | ○ | 注文番号。1〜9999 の整数で、店舗内で重複しないこと。紙のメニューに印字する番号 |
| `name` | ○ | 品名 |
| `price_with_tax` | ○ | 税込価格（円・整数）。無ければ `price` を使う |
| `genre` / `category` | | 画面上の分類。`genre` があればそれを、無ければ `category` を使う。どちらも無ければ「メニュー」 |
| `description` | | 説明文 |
| `icon` | | 絵文字 1 つ。一覧に表示する |
| `options` | | 付けられるオプションの `option_groups[].id` の配列 |

上記以外のキー（`name_en`、`calorie`、`is_alcohol` など）は書いてあってもよく、今は使わない。
分類と商品は、ファイルに書かれた順に表示される。

## `option_groups[]`（任意）

辛さ・ライスの量・トッピングのように、注文時に選ばせる項目。saizeriya-menus には無い、このシステム独自の拡張。

```json
{
  "option_groups": [
    { "id": "spice", "name": "辛さ", "min": 1, "max": 1, "options": [{ "name": "甘口" }, { "name": "辛口" }] },
    { "id": "topping", "name": "トッピング", "max": 5, "options": [{ "name": "チーズ", "price": 150 }] }
  ],
  "menus": [
    { "id": 101, "name": "チキンカレー", "price_with_tax": 900, "category": "カレー", "options": ["spice", "topping"] }
  ]
}
```

| キー | 必須 | 内容 |
| --- | --- | --- |
| `id` | ○ | `menus[].options` から参照する名前 |
| `name` | ○ | 画面に出す見出し |
| `min` | | 最低いくつ選ぶか。既定は 0（任意）。1 にすると必須 |
| `max` | | 最大いくつ選べるか。既定は 1 |
| `options[].name` | ○ | 選択肢の名前 |
| `options[].price` | | 追加料金（税込・円）。既定は 0 |

## 取得元の書き方

| 書き方 | 意味 |
| --- | --- |
| `github:owner/repo/menu.json` | GitHub リポジトリの既定ブランチにあるファイル |
| `github:owner/repo/stores/shibuya/menu.json@v3` | パスとブランチ・タグを指定 |
| `https://example.com/menu.json` | 任意の https の URL |

非公開リポジトリから取得するには、そのリポジトリの Contents を読める GitHub のトークン
（fine-grained なら対象リポジトリだけに絞った Contents: Read-only）を secret `GITHUB_TOKEN` に設定する。
トークンは `github:` の取得元にだけ送られ、`https://` の取得元には送られない。

トークンを使わない場合は `PUT /api/admin/stores/<slug>/menu` に JSON を直接送る
（`scripts/setup-store.mjs --menu`）。

## 同期の動き

- 取り込みは検証に通ったときだけ行われ、1 件でも不正なら何も変わらない。エラーには `menus[12] (id 204): ...` のように場所が出る
- 商品は注文番号で突き合わせる。**品切れと在庫数は店舗側の状態なので同期しても変わらない**
- データセットから消えた番号の商品は消える。過去の注文履歴は注文時点の品名と価格を持っているので影響しない
