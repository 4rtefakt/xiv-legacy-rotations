CREATE TABLE IF NOT EXISTS config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL DEFAULT 'running', -- running | done | failed
  partition_note TEXT
);

CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL,
  kind TEXT NOT NULL, -- rankings | extract | opener | aggregate | publish-index
  encounter_id INTEGER,
  job TEXT, -- FFLogs specName
  payload TEXT, -- JSON, kind-specific
  status TEXT NOT NULL DEFAULT 'pending', -- pending | claimed | done | error
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tasks_claim ON tasks (run_id, status, kind);

-- Per-(report, fight) actor map + fight timing, shared across jobs so each
-- report is only resolved once per crawl even if 8 of its players ranked.
CREATE TABLE IF NOT EXISTS reports_cache (
  report_code TEXT NOT NULL,
  fight_id INTEGER NOT NULL,
  start_time REAL,
  end_time REAL,
  actors_json TEXT, -- [{id, name, server}]
  fetched_at TEXT,
  PRIMARY KEY (report_code, fight_id)
);

-- GCD/oGCD classification per ability id, from XIVAPI ActionCategory.
-- Static game data: cached forever once fetched.
CREATE TABLE IF NOT EXISTS ability_meta (
  id INTEGER PRIMARY KEY,
  name TEXT,
  category TEXT, -- Weaponskill | Spell | Ability | ...
  description TEXT -- tooltip text from XIVAPI, tags stripped
);

CREATE TABLE IF NOT EXISTS extracts (
  run_id INTEGER NOT NULL,
  encounter_id INTEGER NOT NULL,
  job TEXT NOT NULL,
  report_code TEXT NOT NULL,
  fight_id INTEGER NOT NULL,
  player_name TEXT NOT NULL,
  player_server TEXT,
  source_id INTEGER, -- resolved during extract
  rank INTEGER,
  percentile REAL, -- parse percentile within its partition's ranked pool
  part_id INTEGER, -- FFLogs partition the log ranked in
  patch TEXT, -- human patch label for that partition (e.g. '7.5')
  rdps REAL,
  duration_ms INTEGER,
  gear_json TEXT,
  casts_json TEXT,
  consumables_json TEXT,
  damage_json TEXT,
  rotation_json TEXT,
  opener_damage_json TEXT,
  buff_windows_json TEXT, -- party-buff windows on this player: [{a, from, to}] ms from pull
  fetched_at TEXT,
  PRIMARY KEY (run_id, encounter_id, job, report_code, fight_id, player_name)
);
