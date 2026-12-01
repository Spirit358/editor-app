// SQLite database (built into Node, no separate database server to run).

import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.js";

mkdirSync(config.dataDir, { recursive: true });
export const db = new DatabaseSync(join(config.dataDir, "taxi.db"));

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 3000;

CREATE TABLE IF NOT EXISTS customers (
  phone TEXT PRIMARY KEY, name TEXT NOT NULL, notes TEXT, saved TEXT NOT NULL DEFAULT '[]'
);
-- Addresses resolved from outside the built-in list (postcode lookups, dispatch system saved places).
CREATE TABLE IF NOT EXISTS addresses (
  id TEXT PRIMARY KEY, label TEXT NOT NULL, area TEXT, postcode TEXT, district TEXT,
  lat REAL NOT NULL, lng REAL NOT NULL, needs_house INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS bookings (
  ref TEXT PRIMARY KEY, phone TEXT, passenger_name TEXT, pickup TEXT NOT NULL, dropoff TEXT NOT NULL,
  pickup_time TEXT NOT NULL, pickup_at INTEGER, vehicle_type TEXT, passengers INTEGER, payment TEXT, fare REAL,
  notes TEXT, status TEXT NOT NULL, driver TEXT, eta_at INTEGER, created_at INTEGER NOT NULL, source TEXT, call_id TEXT
);
CREATE INDEX IF NOT EXISTS bookings_phone ON bookings(phone);
CREATE INDEX IF NOT EXISTS bookings_created ON bookings(created_at);
CREATE TABLE IF NOT EXISTS calls (
  id TEXT PRIMARY KEY, channel TEXT NOT NULL, twilio_sid TEXT, phone TEXT, started_at INTEGER NOT NULL, ended_at INTEGER,
  outcome TEXT, booking_ref TEXT, input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0, llm_usd REAL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS calls_started ON calls(started_at);
CREATE TABLE IF NOT EXISTS call_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, call_id TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT, data TEXT
);
CREATE INDEX IF NOT EXISTS call_events_call ON call_events(call_id);
CREATE TABLE IF NOT EXISTS handoffs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, call_id TEXT, phone TEXT, reason TEXT, summary TEXT, at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS lost_property (
  id INTEGER PRIMARY KEY AUTOINCREMENT, call_id TEXT, phone TEXT, description TEXT, journey TEXT, at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
`);
