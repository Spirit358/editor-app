// SQLite database (built into Node, no separate database server to run).

import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.js";

mkdirSync(config.dataDir, { recursive: true });
export const db = new DatabaseSync(join(config.dataDir, "orders.db"));

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 3000;

CREATE TABLE IF NOT EXISTS customers (
  phone TEXT PRIMARY KEY, name TEXT NOT NULL, address TEXT, postcode TEXT, updated_at INTEGER NOT NULL
);
-- The columns are for searching; "data" holds the whole order.
CREATE TABLE IF NOT EXISTS orders (
  ref TEXT PRIMARY KEY, phone TEXT, status TEXT NOT NULL, date TEXT NOT NULL, collection_date TEXT,
  source TEXT, created_at INTEGER NOT NULL, data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS orders_phone ON orders(phone);
CREATE INDEX IF NOT EXISTS orders_date ON orders(date);
CREATE INDEX IF NOT EXISTS orders_created ON orders(created_at);
CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY, channel TEXT NOT NULL, twilio_sid TEXT, phone TEXT, started_at INTEGER NOT NULL, ended_at INTEGER,
  outcome TEXT, order_ref TEXT, quoted REAL, summary TEXT, input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0, llm_usd REAL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS calls_started ON calls(started_at);
CREATE TABLE IF NOT EXISTS call_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, call_id TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT, data TEXT
);
CREATE INDEX IF NOT EXISTS call_events_call ON call_events(call_id);
-- Messages for the office: call-back requests the assistant took, and callers it put through.
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, call_id TEXT, phone TEXT, kind TEXT NOT NULL, topic TEXT, summary TEXT,
  urgent INTEGER NOT NULL DEFAULT 0, done INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
`);
