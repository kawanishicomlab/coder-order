CREATE TABLE stores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  -- メニューデータの取得元（例: github:owner/repo/menu.json）
  menu_source TEXT,
  menu_synced_at TEXT
);

-- メニュー系のテーブルは店舗ごとにデータセットから丸ごと作り直すため、相互の外部キーは張らない
CREATE TABLE categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX categories_store ON categories(store_id);

-- code は紙メニューに印字する注文番号。sold_out と stock は店舗側の状態で、メニュー同期では上書きしない
CREATE TABLE items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  code INTEGER NOT NULL,
  category_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT '',
  price INTEGER NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  sold_out INTEGER NOT NULL DEFAULT 0,
  -- 残り数。NULL は数えない商品。CHECK により同時注文でもマイナスにならない
  stock INTEGER CHECK (stock IS NULL OR stock >= 0),
  sync_id INTEGER NOT NULL DEFAULT 0,
  UNIQUE (store_id, code)
);

-- 辛さ・ライス量・トッピングなど。min_select=1,max_select=1 なら必須の単一選択
CREATE TABLE option_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  min_select INTEGER NOT NULL DEFAULT 0,
  max_select INTEGER NOT NULL DEFAULT 1,
  UNIQUE (store_id, key)
);

CREATE TABLE options (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  price INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX options_group ON options(group_id);

CREATE TABLE item_option_groups (
  item_id INTEGER NOT NULL,
  group_id INTEGER NOT NULL,
  PRIMARY KEY (item_id, group_id)
);

CREATE TABLE tables (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_id INTEGER NOT NULL REFERENCES stores(id),
  name TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE
);
CREATE INDEX tables_store ON tables(store_id);

-- 来店〜会計の1単位。卓ごとに open なものは高々1つ
CREATE TABLE sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  table_id INTEGER NOT NULL REFERENCES tables(id),
  opened_at TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at TEXT
);
CREATE UNIQUE INDEX sessions_one_open ON sessions(table_id) WHERE closed_at IS NULL;

CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  served_at TEXT,
  -- 通信の再送で同じ注文が二重に入らないよう、端末が発行するキーで一意にする
  client_key TEXT UNIQUE
);
CREATE INDEX orders_session ON orders(session_id);

-- 名前・価格は注文時点のスナップショット
CREATE TABLE order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  item_code INTEGER NOT NULL,
  name TEXT NOT NULL,
  options TEXT NOT NULL DEFAULT '',
  unit_price INTEGER NOT NULL,
  quantity INTEGER NOT NULL
);
CREATE INDEX order_items_order ON order_items(order_id);
