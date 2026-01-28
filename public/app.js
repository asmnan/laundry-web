const whatsappEl = document.getElementById("whatsapp");
const saveNumberBtn = document.getElementById("saveNumber");
const whoamiEl = document.getElementById("whoami");

const statusEl = document.getElementById("machineStatus");
const minutesEl = document.getElementById("minutes");
const startBtn = document.getElementById("startBtn");
const doneBtn = document.getElementById("doneBtn");
const reserveBtn = document.getElementById("reserveBtn");
const cancelBtn = document.getElementById("cancelBtn");
const msgEl = document.getElementById("msg");

const queueEl = document.getElementById("queue");
const logsEl = document.getElementById("logs");

function loadMyNumber() {
  const v = localStorage.getItem("laundry_whatsapp") || "";
  whatsappEl.value = v;
  whoamiEl.textContent = v ? `Saved: ${v}` : "Not saved yet.";
}
loadMyNumber();

function setMsg(text, isError=false) {
  msgEl.style.color = isError ? "#ff9aa8" : "#ffd48a";
  msgEl.textContent = text || "";
}

async function api(path, body) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {})
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function fmt(ms) {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2,"0");
  const mm = String(d.getMinutes()).padStart(2,"0");
  return `${hh}:${mm}`;
}

function minsLeft(endsAt) {
  const left = Math.max(0, Math.ceil((endsAt - Date.now()) / 60000));
  return left;
}

async function refresh() {
  const res = await fetch("/api/status");
  const data = await res.json();

  // status
  const m = data.machine;
  if (m.status === "FREE") {
    statusEl.textContent = "🟢 FREE";
  } else {
    statusEl.textContent = `🔴 RUNNING by ${m.current_whatsapp} — ends ~${fmt(m.ends_at)} (${minsLeft(m.ends_at)} min left)`;
  }

  // queue
  queueEl.innerHTML = "";
  (data.queue || []).forEach((q) => {
    const li = document.createElement("li");
    li.textContent = `${q.whatsapp} (joined ${fmt(q.joined_at)})`;
    queueEl.appendChild(li);
  });
  if (!data.queue?.length) {
    const li = document.createElement("li");
    li.textContent = "(empty)";
    queueEl.appendChild(li);
  }

  // logs
  logsEl.innerHTML = "";
  (data.logs || []).forEach((l) => {
    const div = document.createElement("div");
    div.className = "muted";
    div.textContent =
      `• ${l.whatsapp} ${fmt(l.started_at)}–${fmt(l.ended_at)} planned:${l.planned_minutes}m actual:${l.actual_minutes}m (${l.ended_reason})`;
    logsEl.appendChild(div);
  });
  if (!data.logs?.length) logsEl.textContent = "(no logs yet)";
}

saveNumberBtn.addEventListener("click", async () => {
  const w = whatsappEl.value.trim();
  if (!w) return setMsg("Please enter a WhatsApp number.", true);

  localStorage.setItem("laundry_whatsapp", w);
  whoamiEl.textContent = `Saved: ${w}`;
  setMsg("Saved.");

  try {
    await api("/api/register", { whatsapp: w });
  } catch (e) {
    setMsg(e.message, true);
  }
});

startBtn.addEventListener("click", async () => {
  const w = (localStorage.getItem("laundry_whatsapp") || "").trim();
  if (!w) return setMsg("Save your WhatsApp number first.", true);

  const mins = parseInt(minutesEl.value, 10);
  if (!Number.isFinite(mins)) return setMsg("Enter minutes (10–240).", true);

  try {
    setMsg("");
    await api("/api/start", { whatsapp: w, minutes: mins });
    setMsg("Started.");
    await refresh();
  } catch (e) {
    setMsg(e.message, true);
  }
});

doneBtn.addEventListener("click", async () => {
  const w = (localStorage.getItem("laundry_whatsapp") || "").trim();
  if (!w) return setMsg("Save your WhatsApp number first.", true);

  try {
    setMsg("");
    await api("/api/done", { whatsapp: w });
    setMsg("Marked as done.");
    await refresh();
  } catch (e) {
    setMsg(e.message, true);
  }
});

reserveBtn.addEventListener("click", async () => {
  const w = (localStorage.getItem("laundry_whatsapp") || "").trim();
  if (!w) return setMsg("Save your WhatsApp number first.", true);

  try {
    setMsg("");
    const out = await api("/api/reserve", { whatsapp: w });
    setMsg(out.ok ? "Added to queue." : "You are already in queue.");
    await refresh();
  } catch (e) {
    setMsg(e.message, true);
  }
});

cancelBtn.addEventListener("click", async () => {
  const w = (localStorage.getItem("laundry_whatsapp") || "").trim();
  if (!w) return setMsg("Save your WhatsApp number first.", true);

  try {
    setMsg("");
    const out = await api("/api/cancel", { whatsapp: w });
    setMsg(out.ok ? "Removed from queue." : "You were not in queue.");
    await refresh();
  } catch (e) {
    setMsg(e.message, true);
  }
});

// initial + auto refresh
refresh().catch(() => {});
setInterval(() => refresh().catch(() => {}), 10_000);
