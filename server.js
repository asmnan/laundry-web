import express from "express";
import Database from "better-sqlite3";
import path from "path";
import { fileURLToPath } from "url";

const app = express();
app.use(express.json());

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Serve the GUI
app.use(express.static(path.join(__dirname, "public")));

// ---- DB ----
const db = new Database("laundry.db");

// Single machine MVP (extendable later)
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  whatsapp TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS machine (
  id INTEGER PRIMARY KEY CHECK (id=1),
  status TEXT NOT NULL,               -- FREE | RUNNING
  current_whatsapp TEXT,
  started_at INTEGER,
  ends_at INTEGER
);

CREATE TABLE IF NOT EXISTS queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  whatsapp TEXT NOT NULL,
  joined_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  whatsapp TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  planned_minutes INTEGER NOT NULL,
  actual_minutes INTEGER NOT NULL,
  ended_reason TEXT NOT NULL          -- DONE | TIMEOUT
);
`);

function now() { return Date.now(); }

function initMachine() {
  const row = db.prepare("SELECT * FROM machine WHERE id=1").get();
  if (!row) {
    db.prepare(`
      INSERT INTO machine (id, status, current_whatsapp, started_at, ends_at)
      VALUES (1, 'FREE', NULL, NULL, NULL)
    `).run();
  }
}
initMachine();

function getMachine() {
  return db.prepare("SELECT * FROM machine WHERE id=1").get();
}

function setMachineFree() {
  db.prepare(`
    UPDATE machine
    SET status='FREE', current_whatsapp=NULL, started_at=NULL, ends_at=NULL
    WHERE id=1
  `).run();
}

function setMachineRunning(whatsapp, startedAt, endsAt) {
  db.prepare(`
    UPDATE machine
    SET status='RUNNING', current_whatsapp=?, started_at=?, ends_at=?
    WHERE id=1
  `).run(whatsapp, startedAt, endsAt);
}

function ensureUser(whatsapp) {
  if (!whatsapp || typeof whatsapp !== "string") return false;
  const cleaned = whatsapp.trim();
  if (!cleaned) return false;
  const row = db.prepare("SELECT whatsapp FROM users WHERE whatsapp=?").get(cleaned);
  if (!row) db.prepare("INSERT INTO users (whatsapp, created_at) VALUES (?, ?)").run(cleaned, now());
  return true;
}

function queueList() {
  return db.prepare("SELECT whatsapp, joined_at FROM queue ORDER BY joined_at ASC").all();
}

function queueHead() {
  return db.prepare("SELECT id, whatsapp, joined_at FROM queue ORDER BY joined_at ASC LIMIT 1").get();
}

function queueJoin(whatsapp) {
  const exists = db.prepare("SELECT 1 FROM queue WHERE whatsapp=?").get(whatsapp);
  if (exists) return false;
  db.prepare("INSERT INTO queue (whatsapp, joined_at) VALUES (?, ?)").run(whatsapp, now());
  return true;
}

function queueLeave(whatsapp) {
  const info = db.prepare("DELETE FROM queue WHERE whatsapp=?").run(whatsapp);
  return info.changes > 0;
}

function queuePopHead() {
  const head = queueHead();
  if (!head) return null;
  db.prepare("DELETE FROM queue WHERE id=?").run(head.id);
  return head;
}

// ---- Auto-free when expired ----
function expireIfNeeded() {
  const m = getMachine();
  if (m.status !== "RUNNING") return;
  if (m.ends_at && now() >= m.ends_at) {
    const planned = Math.max(1, Math.round((m.ends_at - m.started_at) / 60000));
    db.prepare(`
      INSERT INTO logs (whatsapp, started_at, ended_at, planned_minutes, actual_minutes, ended_reason)
      VALUES (?, ?, ?, ?, ?, 'TIMEOUT')
    `).run(m.current_whatsapp, m.started_at, m.ends_at, planned, planned);
    setMachineFree();
  }
}
setInterval(() => {
  try { expireIfNeeded(); } catch (_) {}
}, 15_000);

// ---- API ----
app.get("/api/status", (req, res) => {
  expireIfNeeded();
  const m = getMachine();
  const q = queueList();
  const recentLogs = db.prepare(`
    SELECT whatsapp, started_at, ended_at, planned_minutes, actual_minutes, ended_reason
    FROM logs
    ORDER BY id DESC
    LIMIT 20
  `).all();

  res.json({ machine: m, queue: q, logs: recentLogs });
});

app.post("/api/register", (req, res) => {
  const { whatsapp } = req.body;
  const ok = ensureUser(whatsapp);
  if (!ok) return res.status(400).json({ error: "Invalid WhatsApp number" });
  res.json({ ok: true });
});

app.post("/api/reserve", (req, res) => {
  const { whatsapp } = req.body;
  if (!ensureUser(whatsapp)) return res.status(400).json({ error: "Invalid WhatsApp number" });
  const ok = queueJoin(whatsapp.trim());
  res.json({ ok });
});

app.post("/api/cancel", (req, res) => {
  const { whatsapp } = req.body;
  if (!ensureUser(whatsapp)) return res.status(400).json({ error: "Invalid WhatsApp number" });
  const ok = queueLeave(whatsapp.trim());
  res.json({ ok });
});

app.post("/api/start", (req, res) => {
  expireIfNeeded();

  const { whatsapp, minutes } = req.body;
  if (!ensureUser(whatsapp)) return res.status(400).json({ error: "Invalid WhatsApp number" });

  const mins = parseInt(minutes, 10);
  if (!Number.isFinite(mins) || mins < 10 || mins > 240) {
    return res.status(400).json({ error: "Minutes must be 10–240" });
  }

  const m = getMachine();
  if (m.status === "RUNNING") return res.status(409).json({ error: "Machine already running" });

  const head = queueHead();
  if (head && head.whatsapp !== whatsapp.trim()) {
    return res.status(403).json({ error: "Queue exists. Only the next person can start." });
  }

  if (head && head.whatsapp === whatsapp.trim()) queuePopHead();

  const startedAt = now();
  const endsAt = startedAt + mins * 60000;
  setMachineRunning(whatsapp.trim(), startedAt, endsAt);

  res.json({ ok: true });
});

app.post("/api/done", (req, res) => {
  expireIfNeeded();

  const { whatsapp } = req.body;
  if (!ensureUser(whatsapp)) return res.status(400).json({ error: "Invalid WhatsApp number" });

  const m = getMachine();
  if (m.status !== "RUNNING") return res.status(409).json({ error: "Machine is not running" });
  if (m.current_whatsapp !== whatsapp.trim()) {
    return res.status(403).json({ error: "Only the current user can mark done" });
  }

  const endedAt = now();
  const planned = Math.max(1, Math.round((m.ends_at - m.started_at) / 60000));
  const actual = Math.max(1, Math.round((endedAt - m.started_at) / 60000));

  db.prepare(`
    INSERT INTO logs (whatsapp, started_at, ended_at, planned_minutes, actual_minutes, ended_reason)
    VALUES (?, ?, ?, ?, ?, 'DONE')
  `).run(whatsapp.trim(), m.started_at, endedAt, planned, actual);

  setMachineFree();
  res.json({ ok: true });
});

// ---- start server ----
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Laundry web running on http://localhost:${PORT}`));
