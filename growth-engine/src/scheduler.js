// 24x7 loop. Each tick: (1) read replies/bounces, (2) send due outreach, (3) find new leads.
// Budget exhausted → AI work pauses until next month (or a higher cap); inbox reading continues.
// All keys cooling (rate limit / quota) → waits and retries automatically.
import { db, getSetting, setSetting, log } from "./db.js";
import { budgetLeft, BudgetExceeded, NoKeyAvailable } from "./ai.js";
import { runMissionStep, leadsToday } from "./agents/leadFinder.js";
import { outreachTick } from "./agents/outreach.js";
import { inboxTick } from "./agents/inbox.js";
import { expireDemos } from "./agents/webDemo.js";

let running = false, timer = null, workDone = false;
export const state = { status: "stopped", lastTick: null, lastError: null, pausedReason: null, lastSent: 0, lastInbox: 0 };

async function safe(name, fn) {
  try { return await fn(); }
  catch (e) {
    if (e instanceof BudgetExceeded || e instanceof NoKeyAvailable) throw e;
    log("scheduler", `${name}: ${e.message}`, "error"); state.lastError = `${name}: ${e.message}`; return 0;
  }
}

export async function tick(chained = false) {
  if (running) return; running = true; workDone = false; state.lastTick = new Date().toISOString();
  try {
    if (getSetting("engine_on") !== "1") { state.status = "stopped"; return; }
    state.status = "running"; state.pausedReason = null;
    await safe("demo-expiry", async () => expireDemos());

    if (!chained && db.prepare("SELECT COUNT(*) n FROM mailboxes WHERE active=1").get().n) {
      state.lastInbox = await safe("inbox", inboxTick);
      state.lastSent = await safe("outreach", outreachTick);   // AI campaigns self-skip when budget is 0; template web pitch still sends
    }

    if (budgetLeft() <= 0) { setPaused("Monthly AI budget reached — auto-resumes next month or when you raise the budget"); return; }
    const missions = db.prepare("SELECT * FROM missions WHERE active=1 ORDER BY id").all();
    const unlimited = getSetting("unlimited_mode", "0") === "1";
    const pending = unlimited ? missions : missions.filter((m) => leadsToday(m.id) < m.daily_target);
    if (!pending.length) { if (!missions.length) setPaused("No lead mission switched on"); else setPaused("Daily lead targets reached — continues tomorrow"); return; }
    const last = (id) => db.prepare("SELECT MAX(id) m FROM mission_queries WHERE mission_id=?").get(id).m || 0;
    const workers = Math.min(20, Math.max(1, Number(getSetting("parallel_workers", "1")) || 1));
    const picked = pending.sort((a, b) => last(a.id) - last(b.id)).slice(0, workers);
    const results = await Promise.allSettled(picked.map((m) => runMissionStep(m)));
    const hard = results.find((r) => r.status === "rejected" && (r.reason instanceof BudgetExceeded || r.reason instanceof NoKeyAvailable));
    if (hard) throw hard.reason;
    for (const r of results) if (r.status === "rejected") log("scheduler", `mission step: ${r.reason?.message || r.reason}`, "error");
    workDone = true;
    state.lastError = null;
  } catch (e) {
    state.lastError = e.message;
    if (e instanceof BudgetExceeded) setPaused(e.message);
    else if (e instanceof NoKeyAvailable) setPaused(e.message + " — retrying automatically");
    else log("scheduler", e.message, "error");
  } finally {
    running = false;
    // Unlimited mode: chain the next step right away instead of waiting for the timer.
    if (workDone && getSetting("unlimited_mode", "0") === "1" && getSetting("engine_on") === "1" && process.env.NODE_ENV !== "test") setTimeout(() => tick(true), 2000);
  }
}
function setPaused(reason) {
  if (state.pausedReason !== reason) log("scheduler", `Lead finder paused: ${reason}`, "warn");
  state.status = "paused"; state.pausedReason = reason;
}

export function start() {
  stop();
  const mins = Math.max(1, Number(getSetting("tick_minutes", "3")));
  timer = setInterval(tick, mins * 60e3);
  setTimeout(tick, 5000);
}
export function stop() { if (timer) clearInterval(timer); timer = null; }
export function setEngine(on) { setSetting("engine_on", on ? "1" : "0"); log("scheduler", on ? "Engine switched ON" : "Engine switched OFF"); if (on) setTimeout(tick, 500); }
