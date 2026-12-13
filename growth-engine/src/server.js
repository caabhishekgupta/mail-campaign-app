import express from "express";
import cookieSession from "cookie-session";
import bcrypt from "bcryptjs";
import multer from "multer";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { db, encrypt, decrypt, mask, getSetting, setSetting, getJSON, setJSON, SESSION_SECRET, istMonth, istDay, log, PUBLIC_HOSTS } from "./db.js";
import { budgetLeft, monthSpend, testKey } from "./ai.js";
import { importRows } from "./agents/leadFinder.js";
import { makeSamples, suggestCampaign, isWebTarget } from "./agents/outreach.js";
import { verifyUnsub, suppressLead, mailboxCapacity, notifyOwner, transportFor, sendMail } from "./mailer.js";
import * as scheduler from "./scheduler.js";
import { createDemo, renderDemo, goneDemoPage, demoUrl, BRAND, OFFER, PHONES, pitchEmail } from "./agents/webDemo.js";
import { studioPage, sampleDemoPage, saveEnquiry, FC_PATCH } from "./studioSite.js";
import { spawn } from "node:child_process";
import fs from "node:fs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3200;
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } });

app.set("trust proxy", 1);
app.use(express.json({ limit: "2mb" }));
app.use(cookieSession({ name: "growth", secret: SESSION_SECRET, maxAge: 7 * 864e5, httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production",
  domain: process.env.COOKIE_DOMAIN || undefined }));   // ".consultguruji.com" → one login for all office apps
// nginx auth_request target for other apps (Listmonk admin, Brevo campaign app)
app.get("/portal/auth", (req, res) => res.status(req.session?.ok ? 204 : 401).end());

// ---------- public site for the outreach domain (taxguruji.cloud): landing + unsubscribe only ----------
const page = (title, body) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:640px;margin:8vh auto;padding:0 20px;color:#0f172a}h1{font-size:26px}a{color:#0f766e}.btn{background:#0f766e;color:#fff;border:0;padding:12px 20px;border-radius:8px;font-size:16px;cursor:pointer}.muted{color:#64748b;font-size:14px}</style></head><body>${body}</body></html>`;
app.use((req, res, next) => {
  if (!PUBLIC_HOSTS.includes(req.hostname)) return next();
  const m = req.path.match(/^\/u\/([\w.-]+)$/);
  if (m) {
    const leadId = verifyUnsub(m[1]);
    if (!leadId) return res.status(400).send(page("Invalid link", "<h1>Link not valid</h1><p>Please reply to our email with \"unsubscribe\" and we will remove you.</p>"));
    if (req.method === "POST") { suppressLead(leadId, "unsubscribed"); log("unsubscribe", `Lead ${leadId} unsubscribed via link`); return res.send(page("Unsubscribed", "<h1>You're unsubscribed</h1><p>We won't email you again. Sorry for the trouble.</p>")); }
    return res.send(page("Unsubscribe", `<h1>Unsubscribe</h1><p>Click below and we will never email you again.</p><form method="post"><button class="btn">Unsubscribe me</button></form>`));
  }
  if (req.path === "/robots.txt") return res.type("text/plain").send("User-agent: *\nDisallow: /demo/\nDisallow: /u/\n");
  const dm = req.path.match(/^\/demo\/([\w-]{10,40})(\/(remove|interest))?\/?$/);
  if (dm) {
    res.set("X-Robots-Tag", "noindex, nofollow, noarchive");
    const d = db.prepare("SELECT * FROM demos WHERE token=?").get(dm[1]);
    if (!d || d.status !== "active") return res.status(410).send(goneDemoPage());
    if (dm[3] === "remove" && req.method === "POST") {
      db.prepare("UPDATE demos SET status='removed', content=NULL WHERE id=?").run(d.id);
      if (d.lead_id) suppressLead(d.lead_id, "do_not_contact");
      log("web-demo", `Demo removed by visitor: ${d.name} — never demo/email again`);
      return res.send(page("Removed", "<h1>Removed</h1><p>This sample page has been deleted and we will not contact you again. Sorry for the trouble.</p>"));
    }
    if (dm[3] === "interest" && req.method === "POST") {
      const first = !d.interested_at || Date.now() - new Date(d.interested_at + "Z").getTime() > 10 * 60e3;
      db.prepare("UPDATE demos SET interested_at=datetime('now') WHERE id=?").run(d.id);
      if (first) {
        if (d.lead_id) db.prepare("UPDATE leads SET status='hot', updated_at=datetime('now') WHERE id=?").run(d.lead_id);
        const lead = d.lead_id ? db.prepare("SELECT email FROM leads WHERE id=?").get(d.lead_id) : null;
        log("web-demo", `🔥 Interested: ${d.name} clicked "Yes, I'm interested" on demo`);
        notifyOwner(`🔥 Website lead: ${d.name}${d.city ? " (" + d.city + ")" : ""} clicked INTERESTED on demo\nPhone: ${d.phone || "-"}\nEmail: ${lead?.email || "-"}\nDemo: ${demoUrl(d.token)}`).catch(() => {});
      }
      return res.send(page("Thank you", `<h1>Thank you!</h1><p>${BRAND()} will contact you shortly${d.phone ? " on your listed number" : ""}. ${OFFER()}.</p><p>Call / WhatsApp: <b>${PHONES()}</b></p><p><a href="/demo/${d.token}">← Back to the sample</a></p>`));
    }
    if (dm[3] || req.method !== "GET") return res.status(405).send(page("Use the button", `<p>Please use the button on the <a href="/demo/${d.token}">sample page</a>.</p>`));
    if (!/bot|crawl|spider|preview|fetch|curl|wget|scanner|safelinks|proofpoint|mimecast/i.test(req.get("user-agent") || ""))
      db.prepare("UPDATE demos SET views=views+1, last_view=datetime('now') WHERE id=?").run(d.id);
    return res.send(renderDemo(d));
  }
  if (req.hostname.endsWith("fileconsult.store")) {
    if (req.path === "/" && req.method === "GET") return res.send(studioPage());
    if (req.path === "/studio-export" && req.method === "GET") return res.send(studioPage({ base: "https://go.fileconsult.store", main: true }));
    if (req.path === "/fc-patch.py" && req.method === "GET") return res.type("text/plain").send(FC_PATCH);
    if (req.path === "/enquiry") { res.set({ "Access-Control-Allow-Origin": "https://fileconsult.store", "Access-Control-Allow-Headers": "content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", Vary: "Origin" }); if (req.method === "OPTIONS") return res.status(204).end(); }
    const sm = req.path.match(/^\/sample\/([a-z]+)\/?$/);
    if (sm && req.method === "GET") { const h = sampleDemoPage(sm[1]); if (h) { res.set("X-Robots-Tag", "noindex"); return res.send(h); } }
    if (req.path === "/enquiry" && req.method === "POST") {
      const r = saveEnquiry(req.body || {}, req.ip || "");
      if (r.error) return res.status(400).json({ error: r.error });
      if (r.enquiry) notifyOwner(`🔥 Website ENQUIRY (form on go.fileconsult.store)
Name: ${r.enquiry.name}
Phone: ${r.enquiry.phone}
Business: ${r.enquiry.business || "-"}
Message: ${r.enquiry.message || "-"}`).catch(() => {});
      return res.json({ ok: true });
    }
  }
  if (req.path === "/" ) return res.send(page("TaxGuruji — CA Abhishek Gupta", `<h1>TaxGuruji</h1><p>Business outreach desk of <b>CA Abhishek Gupta</b> (Chartered Accountant, Mumbai, 13+ years) and <a href="https://consultguruji.com">ConsultGuruji Advisory</a> — GST, income tax, company &amp; LLP compliance, accounting, virtual CFO and business websites.</p><p>Contact: <a href="https://consultguruji.com">consultguruji.com</a></p><p class="muted">${getSetting("sender_address")}<br>If you received an email from us and don't want more, use the unsubscribe link in that email or reply "no".</p>`));
  return res.status(404).send(page("Not found", "<h1>Not found</h1>"));
});
app.use(express.urlencoded({ extended: false }));

const hasAdmin = () => !!getSetting("admin_hash");
const auth = (req, res, next) => (req.session?.ok ? next() : res.status(401).json({ error: "Login required" }));
const wrap = (fn) => async (req, res) => { try { await fn(req, res); } catch (e) { console.error(e); res.status(e.status || 500).json({ error: e.message }); } };

// ---------- auth ----------
app.get("/api/status", (req, res) => res.json({ setup: hasAdmin(), loggedIn: !!req.session?.ok }));
app.post("/api/setup", wrap(async (req, res) => {
  if (hasAdmin()) return res.status(400).json({ error: "Already set up" });
  const pw = req.body?.password || ""; if (pw.length < 8) return res.status(400).json({ error: "Password must be 8+ characters" });
  setSetting("admin_hash", await bcrypt.hash(pw, 10)); req.session.ok = true; res.json({ ok: true });
}));
const attempts = new Map();
app.post("/api/login", wrap(async (req, res) => {
  const a = attempts.get(req.ip) || { n: 0, t: Date.now() };
  if (a.n >= 8 && Date.now() - a.t < 15 * 60e3) return res.status(429).json({ error: "Too many attempts. Try after 15 min." });
  const ok = hasAdmin() && (await bcrypt.compare(req.body?.password || "", getSetting("admin_hash")));
  if (!ok) { attempts.set(req.ip, { n: a.n + 1, t: Date.now() }); return res.status(401).json({ error: "Wrong password" }); }
  attempts.delete(req.ip); req.session.ok = true; res.json({ ok: true });
}));
app.post("/api/logout", (req, res) => { req.session = null; res.json({ ok: true }); });
app.post("/api/change-password", auth, wrap(async (req, res) => {
  if (!(await bcrypt.compare(req.body?.current || "", getSetting("admin_hash")))) return res.status(400).json({ error: "Current password wrong" });
  if ((req.body?.next || "").length < 8) return res.status(400).json({ error: "New password must be 8+ characters" });
  setSetting("admin_hash", await bcrypt.hash(req.body.next, 10)); res.json({ ok: true });
}));

// ---------- overview ----------
app.get("/api/overview", auth, (req, res) => {
  const budget = Number(getSetting("monthly_budget_usd", "200"));
  const spend = monthSpend();
  const bySeg = db.prepare("SELECT segment, COUNT(*) n, SUM(status='verified') verified FROM leads GROUP BY segment").all();
  const today = db.prepare("SELECT COUNT(*) n FROM leads WHERE substr(created_at,1,10)=?").get(istDay()).n;
  const total = db.prepare("SELECT COUNT(*) n FROM leads").get().n;
  const usageByAgent = db.prepare("SELECT agent, provider, ROUND(SUM(cost_usd),4) cost, SUM(input_tokens) inp, SUM(output_tokens) outp, SUM(searches) searches FROM usage WHERE month=? GROUP BY agent, provider").all(istMonth());
  const activity = db.prepare("SELECT * FROM activity ORDER BY id DESC LIMIT 40").all();
  const keys = db.prepare("SELECT provider, COUNT(*) n, SUM(active) active FROM ai_keys GROUP BY provider").all();
  const outreach = {
    sentToday: db.prepare("SELECT COUNT(*) n FROM outreach WHERE status='sent' AND substr(sent_at,1,10)=?").get(istDay()).n,
    sentTotal: db.prepare("SELECT COUNT(*) n FROM outreach WHERE status IN ('sent','bounced')").get().n,
    hot: db.prepare("SELECT COUNT(*) n FROM leads WHERE status='hot'").get().n,
    unhandled: db.prepare("SELECT COUNT(*) n FROM replies WHERE handled=0 AND category IN ('interested','question','other','wrong_person')").get().n,
    mailboxes: db.prepare("SELECT COUNT(*) n FROM mailboxes WHERE active=1").get().n,
    campaigns: db.prepare("SELECT COUNT(*) n FROM campaigns WHERE status='approved'").get().n,
  };
  res.json({ engineOn: getSetting("engine_on") === "1", scheduler: scheduler.state, budget, spend, left: budgetLeft(), month: istMonth(), today, total, bySeg, usageByAgent, activity, keys, outreach });
});
app.post("/api/engine", auth, (req, res) => { scheduler.setEngine(!!req.body?.on); res.json({ ok: true }); });
app.post("/api/engine/tick", auth, wrap(async (req, res) => { await scheduler.tick(); res.json({ ok: true, state: scheduler.state }); }));

// ---------- AI keys ----------
const PROVIDERS = ["anthropic", "gemini", "openai", "google_places"];
app.get("/api/keys", auth, (req, res) => {
  res.json(db.prepare("SELECT * FROM ai_keys ORDER BY provider, id").all().map((k) => {
    const spent = db.prepare("SELECT COALESCE(SUM(cost_usd),0) s FROM usage WHERE key_id=? AND month=?").get(k.id, istMonth()).s;
    return { ...k, key_enc: undefined, key: mask(decrypt(k.key_enc)), spent_this_month: spent };
  }));
});
app.post("/api/keys", auth, (req, res) => {
  const { provider, label, key, model } = req.body || {};
  if (!PROVIDERS.includes(provider) || !key) return res.status(400).json({ error: "Provider and key required" });
  const r = db.prepare("INSERT INTO ai_keys(provider,label,key_enc,model) VALUES(?,?,?,?)").run(provider, label || provider, encrypt(String(key).trim()), model || null);
  log("keys", `Added ${provider} key "${label || provider}"`); res.json({ id: r.lastInsertRowid });
});
app.put("/api/keys/:id", auth, (req, res) => {
  const k = db.prepare("SELECT * FROM ai_keys WHERE id=?").get(+req.params.id); if (!k) return res.status(404).json({ error: "Not found" });
  const b = req.body || {};
  db.prepare("UPDATE ai_keys SET label=?, model=?, active=?, cooldown_until=CASE WHEN ? THEN NULL ELSE cooldown_until END WHERE id=?")
    .run(b.label ?? k.label, b.model ?? k.model, b.active === undefined ? k.active : b.active ? 1 : 0, b.clearCooldown ? 1 : 0, k.id);
  res.json({ ok: true });
});
app.delete("/api/keys/:id", auth, (req, res) => { db.prepare("DELETE FROM ai_keys WHERE id=?").run(+req.params.id); res.json({ ok: true }); });
app.post("/api/keys/:id/test", auth, wrap(async (req, res) => {
  const k = db.prepare("SELECT * FROM ai_keys WHERE id=?").get(+req.params.id); if (!k) return res.status(404).json({ error: "Not found" });
  try { res.json(await testKey(k)); } catch (e) { db.prepare("UPDATE ai_keys SET last_error=? WHERE id=?").run(e.message.slice(0, 300), k.id); res.status(400).json({ error: e.message }); }
}));

// ---------- missions ----------
app.get("/api/missions", auth, (req, res) => {
  res.json(db.prepare(`SELECT m.*, (SELECT COUNT(*) FROM leads l WHERE l.mission_id=m.id) leads_total,
    (SELECT COUNT(*) FROM leads l WHERE l.mission_id=m.id AND substr(l.created_at,1,10)=?) leads_today,
    (SELECT COUNT(*) FROM mission_queries q WHERE q.mission_id=m.id) runs FROM missions m ORDER BY id`).all(istDay()));
});
const SEGMENTS = ["ca_client", "web_pitch", "software", "partner", "affiliate"];
app.post("/api/missions", auth, (req, res) => {
  const b = req.body || {}; if (!b.name || !b.description || !SEGMENTS.includes(b.segment)) return res.status(400).json({ error: "Name, segment and description required" });
  const r = db.prepare("INSERT INTO missions(name,segment,source,description,daily_target,active) VALUES(?,?,?,?,?,0)").run(b.name, b.segment, b.source === "maps" ? "maps" : "web", b.description, Math.min(100000, +b.daily_target || 50));
  res.json({ id: r.lastInsertRowid });
});
app.put("/api/missions/:id", auth, (req, res) => {
  const m = db.prepare("SELECT * FROM missions WHERE id=?").get(+req.params.id); if (!m) return res.status(404).json({ error: "Not found" });
  const b = req.body || {};
  db.prepare("UPDATE missions SET name=?, segment=?, source=?, description=?, daily_target=?, active=? WHERE id=?").run(
    b.name ?? m.name, SEGMENTS.includes(b.segment) ? b.segment : m.segment, b.source ?? m.source, b.description ?? m.description,
    b.daily_target !== undefined ? Math.min(100000, +b.daily_target) : m.daily_target, b.active === undefined ? m.active : b.active ? 1 : 0, m.id);
  if (b.active !== undefined) log("missions", `${m.name} switched ${b.active ? "ON" : "OFF"}`);
  res.json({ ok: true });
});
app.delete("/api/missions/:id", auth, (req, res) => { db.prepare("DELETE FROM missions WHERE id=?").run(+req.params.id); res.json({ ok: true }); });
app.get("/api/missions/:id/queries", auth, (req, res) => res.json(db.prepare("SELECT * FROM mission_queries WHERE mission_id=? ORDER BY id DESC LIMIT 50").all(+req.params.id)));

// ---------- leads ----------
function leadWhere(q) {
  const w = [], p = [];
  if (q.segment) { w.push("segment=?"); p.push(q.segment); }
  if (q.status) { w.push("status=?"); p.push(q.status); }
  if (q.type) { w.push("email_type=?"); p.push(q.type); }
  if (q.mission) { w.push("mission_id=?"); p.push(+q.mission); }
  if (q.q) { w.push("(email LIKE ? OR company LIKE ? OR city LIKE ? OR country LIKE ? OR category LIKE ?)"); for (let i = 0; i < 5; i++) p.push(`%${q.q}%`); }
  return { sql: w.length ? "WHERE " + w.join(" AND ") : "", p };
}
app.get("/api/leads", auth, (req, res) => {
  const { sql, p } = leadWhere(req.query); const limit = Math.min(500, +req.query.limit || 100), offset = +req.query.offset || 0;
  res.json({ total: db.prepare(`SELECT COUNT(*) n FROM leads ${sql}`).get(...p).n, rows: db.prepare(`SELECT * FROM leads ${sql} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...p, limit, offset) });
});
app.get("/api/leads.csv", auth, (req, res) => {
  const { sql, p } = leadWhere(req.query);
  const rows = db.prepare(`SELECT email,email_type,company,website,phone,city,country,category,segment,source,source_url,score,ai_notes,status,created_at FROM leads ${sql} ORDER BY id DESC`).all(...p);
  const cols = rows[0] ? Object.keys(rows[0]) : ["email"]; const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  res.setHeader("content-type", "text/csv; charset=utf-8"); res.setHeader("content-disposition", `attachment; filename="leads-${istDay()}.csv"`);
  res.send([cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n"));
});
app.put("/api/leads/:id", auth, (req, res) => {
  const allowed = ["new", "verified", "invalid", "contacted", "replied", "hot", "unsubscribed", "do_not_contact"];
  if (!allowed.includes(req.body?.status)) return res.status(400).json({ error: "Bad status" });
  const l = db.prepare("SELECT email FROM leads WHERE id=?").get(+req.params.id);
  db.prepare("UPDATE leads SET status=?, updated_at=datetime('now') WHERE id=?").run(req.body.status, +req.params.id);
  if (l && ["unsubscribed", "do_not_contact"].includes(req.body.status)) db.prepare("INSERT OR IGNORE INTO suppression(email,reason) VALUES(?,?)").run(l.email, req.body.status);
  res.json({ ok: true });
});

// ---------- import (MCA / any CSV) ----------
function parseCSV(text) {
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"') q = true; else if (ch === "," || ch === ";" || ch === "\t") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; } else if (ch !== "\r") cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}
app.post("/api/import", auth, upload.single("file"), wrap(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "CSV file required" });
  const rows = parseCSV(req.file.buffer.toString("utf8")); if (rows.length < 2) return res.status(400).json({ error: "Empty CSV" });
  const head = rows[0].map((h) => h.toLowerCase().trim());
  const col = (re) => head.findIndex((h) => re.test(h));
  const ix = { email: col(/e-?mail/), company: col(/company.?name|^name$|company$/), city: col(/city|registered.?office|address|state/), category: col(/activity|industry|category|class/), website: col(/website|url/), phone: col(/phone|mobile/) };
  if (ix.email < 0) return res.status(400).json({ error: "CSV must have an Email column" });
  const data = rows.slice(1).map((r) => ({ email: r[ix.email], company: r[ix.company], city: r[ix.city], category: r[ix.category], website: r[ix.website], phone: r[ix.phone] }));
  const out = await importRows(data, { segment: SEGMENTS.includes(req.body.segment) ? req.body.segment : "ca_client", source: req.body.source || "csv_import" });
  res.json({ rows: data.length, ...out });
}));

// ---------- mailboxes ----------
const safeBox = (b) => ({ ...b, pass_enc: undefined, capacity: mailboxCapacity(b) });
app.get("/api/mailboxes", auth, (req, res) => res.json(db.prepare("SELECT * FROM mailboxes ORDER BY purpose, id").all().map(safeBox)));
function addMailbox(b) {
  if (!SEGMENTS.includes(b.purpose) || !b.email || !b.password || !b.from_name) throw Object.assign(new Error("purpose, email, from_name, password required"), { status: 400 });
  const host = b.host || `mail.${b.email.split("@")[1]}`;
  return db.prepare("INSERT INTO mailboxes(purpose,email,from_name,smtp_host,smtp_port,imap_host,imap_port,username,pass_enc,daily_cap) VALUES(?,?,?,?,?,?,?,?,?,?)")
    .run(b.purpose, b.email.toLowerCase(), b.from_name, b.smtp_host || host, +b.smtp_port || 587, b.imap_host || host, +b.imap_port || 993, b.username || b.email, encrypt(b.password), Math.min(60, +b.daily_cap || 40)).lastInsertRowid;
}
app.post("/api/mailboxes", auth, wrap(async (req, res) => { const id = addMailbox(req.body || {}); log("mailboxes", `Added ${req.body.email}`); res.json({ id }); }));
// Server-side provisioning (VPS script, localhost only, internal token) — password never leaves the server.
app.post("/internal/mailboxes", wrap(async (req, res) => {
  const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
  if (!local || req.get("x-internal-token") !== getSetting("internal_token")) return res.status(403).json({ error: "forbidden" });
  const existing = db.prepare("SELECT id FROM mailboxes WHERE email=?").get(String(req.body.email).toLowerCase());
  if (existing) { db.prepare("UPDATE mailboxes SET pass_enc=?, from_name=?, purpose=? WHERE id=?").run(encrypt(req.body.password), req.body.from_name, req.body.purpose, existing.id); return res.json({ id: existing.id, updated: true }); }
  const id = addMailbox(req.body || {}); if (req.body.active === 0) db.prepare("UPDATE mailboxes SET active=0 WHERE id=?").run(id);
  res.json({ id });
}));
app.put("/api/mailboxes/:id", auth, (req, res) => {
  const m = db.prepare("SELECT * FROM mailboxes WHERE id=?").get(+req.params.id); if (!m) return res.status(404).json({ error: "Not found" });
  const b = req.body || {};
  db.prepare("UPDATE mailboxes SET from_name=?, purpose=?, daily_cap=?, active=? WHERE id=?").run(b.from_name ?? m.from_name, SEGMENTS.includes(b.purpose) ? b.purpose : m.purpose, b.daily_cap ? Math.min(60, +b.daily_cap) : m.daily_cap, b.active === undefined ? m.active : b.active ? 1 : 0, m.id);
  res.json({ ok: true });
});
app.delete("/api/mailboxes/:id", auth, (req, res) => { db.prepare("UPDATE mailboxes SET active=0 WHERE id=?").run(+req.params.id); res.json({ ok: true }); });
app.post("/api/mailboxes/:id/test", auth, wrap(async (req, res) => {
  const m = db.prepare("SELECT * FROM mailboxes WHERE id=?").get(+req.params.id);
  await transportFor(m).verify(); res.json({ ok: true });
}));

// ---------- campaigns ----------
app.get("/api/campaigns", auth, (req, res) => {
  // website pitch: real target pool = verified India leads that pass the no-website small-business filter
  const webTargets = db.prepare("SELECT company,category,email,domain,email_type,website FROM leads WHERE status='verified' AND mx_ok=1 AND company IS NOT NULL AND (country IS NULL OR country LIKE '%India%') AND NOT EXISTS (SELECT 1 FROM suppression s WHERE s.email=leads.email)").all().filter(isWebTarget).length;
  res.json(db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM enrollments e WHERE e.campaign_id=c.id AND e.state='active') active,
  (SELECT COUNT(*) FROM enrollments e WHERE e.campaign_id=c.id) enrolled,
  (SELECT COUNT(*) FROM outreach o WHERE o.campaign_id=c.id AND o.status IN ('sent','bounced')) sent,
  (SELECT COUNT(*) FROM outreach o WHERE o.campaign_id=c.id AND o.status='bounced') bounced,
  (SELECT COUNT(*) FROM enrollments e WHERE e.campaign_id=c.id AND e.state='replied') replied,
  (SELECT COUNT(*) FROM replies r JOIN enrollments e ON e.id=r.enrollment_id WHERE e.campaign_id=c.id AND r.category IN ('interested','question')) hot,
  (SELECT COUNT(*) FROM leads l WHERE l.segment=c.segment AND l.status='verified' AND (l.email_type IN ('business','role') OR (c.segment='web_pitch' AND l.email_type='personal'))) ready
  FROM campaigns c ORDER BY id DESC`).all().map((c) => (c.segment === "web_pitch" ? { ...c, ready: webTargets } : c)));
});
app.post("/api/campaigns", auth, (req, res) => {
  const b = req.body || {}; if (!b.name || !b.offer || !SEGMENTS.includes(b.segment)) return res.status(400).json({ error: "Name, lead type and offer required" });
  const r = db.prepare("INSERT INTO campaigns(name,segment,offer,language,cta,step_gaps,daily_new) VALUES(?,?,?,?,?,?,?)")
    .run(b.name, b.segment, b.offer, b.language || "English", b.cta || null, b.step_gaps || "0,3,7", Math.min(200, +b.daily_new || 20));
  res.json({ id: r.lastInsertRowid });
});
app.put("/api/campaigns/:id", auth, (req, res) => {
  const c = db.prepare("SELECT * FROM campaigns WHERE id=?").get(+req.params.id); if (!c) return res.status(404).json({ error: "Not found" });
  const b = req.body || {};
  // Any content change sends the campaign back to draft: the owner must approve again.
  const changed = ["offer", "cta", "language", "step_gaps", "segment"].some((k) => b[k] !== undefined && b[k] !== c[k]);
  db.prepare("UPDATE campaigns SET name=?, offer=?, cta=?, language=?, step_gaps=?, segment=?, daily_new=?, status=?, samples=? WHERE id=?")
    .run(b.name ?? c.name, b.offer ?? c.offer, b.cta ?? c.cta, b.language ?? c.language, b.step_gaps ?? c.step_gaps, SEGMENTS.includes(b.segment) ? b.segment : c.segment,
      b.daily_new ? Math.min(2000, +b.daily_new) : c.daily_new, changed ? "draft" : c.status, changed ? null : c.samples, c.id);
  res.json({ ok: true, backToDraft: changed });
});
app.post("/api/campaigns/suggest", auth, wrap(async (req, res) => {
  const b = req.body || {}; if (!SEGMENTS.includes(b.segment)) return res.status(400).json({ error: "Lead type required" });
  res.json(await suggestCampaign({ segment: b.segment, name: String(b.name || "").slice(0, 200), hint: String(b.hint || "").slice(0, 1000), language: b.language }));
}));
app.post("/api/campaigns/:id/samples", auth, wrap(async (req, res) => res.json(await makeSamples(+req.params.id))));
app.post("/api/campaigns/:id/approve", auth, (req, res) => {
  const c = db.prepare("SELECT * FROM campaigns WHERE id=?").get(+req.params.id); if (!c) return res.status(404).json({ error: "Not found" });
  if (!c.samples) return res.status(400).json({ error: "Generate and review sample emails first" });
  if (!db.prepare("SELECT 1 FROM mailboxes WHERE active=1 AND purpose=?").get(c.segment)) return res.status(400).json({ error: "No active mailbox for this lead type" });
  db.prepare("UPDATE campaigns SET status='approved', approved_at=datetime('now'), paused_reason=NULL WHERE id=?").run(c.id);
  log("campaigns", `Owner approved campaign "${c.name}" (${c.daily_new} new/day)`); res.json({ ok: true });
});
app.post("/api/campaigns/:id/pause", auth, (req, res) => { db.prepare("UPDATE campaigns SET status='paused', paused_reason='Paused by owner' WHERE id=?").run(+req.params.id); res.json({ ok: true }); });

// ---------- inbox / hot leads ----------
app.get("/api/replies", auth, (req, res) => {
  const cat = req.query.category; const w = cat ? "WHERE r.category=?" : ""; const p = cat ? [cat] : [];
  res.json(db.prepare(`SELECT r.*, l.company, l.website, l.phone, m.email mailbox FROM replies r LEFT JOIN leads l ON l.id=r.lead_id LEFT JOIN mailboxes m ON m.id=r.mailbox_id ${w} ORDER BY r.id DESC LIMIT 200`).all(...p));
});
app.post("/api/replies/:id/send", auth, wrap(async (req, res) => {
  const r = db.prepare("SELECT * FROM replies WHERE id=?").get(+req.params.id); if (!r) return res.status(404).json({ error: "Not found" });
  const text = String(req.body?.text || "").trim(); if (text.length < 5) return res.status(400).json({ error: "Reply text required" });
  const mb = db.prepare("SELECT * FROM mailboxes WHERE id=?").get(r.mailbox_id);
  const subject = /^re:/i.test(r.subject) ? r.subject : `Re: ${r.subject}`;
  const msgId = await sendMail(mb, { to: r.from_email, subject, text, leadId: r.lead_id, inReplyTo: r.message_id || undefined, references: r.message_id || undefined });
  db.prepare("INSERT INTO outreach(enrollment_id,lead_id,campaign_id,mailbox_id,step,subject,body,message_id,status) VALUES(?,?,NULL,?,-1,?,?,?,'sent')").run(r.enrollment_id, r.lead_id, mb.id, subject, text, msgId);
  db.prepare("UPDATE replies SET handled=1 WHERE id=?").run(r.id);
  log("inbox", `Owner replied to ${r.from_email}`); res.json({ ok: true });
}));
app.post("/api/replies/:id/handled", auth, (req, res) => { db.prepare("UPDATE replies SET handled=1 WHERE id=?").run(+req.params.id); res.json({ ok: true }); });

// ---------- settings ----------
// ---------- web demos ----------
app.get("/api/enquiries", auth, (req, res) => res.json(db.prepare("SELECT id,name,phone,business,message,handled,created_at FROM web_enquiries ORDER BY id DESC LIMIT 200").all()));
app.post("/api/enquiries/:id/handled", auth, (req, res) => { db.prepare("UPDATE web_enquiries SET handled=1 WHERE id=?").run(+req.params.id); res.json({ ok: true }); });
app.get("/api/demos", auth, (req, res) => res.json(db.prepare(`SELECT d.id,d.token,d.name,d.category,d.theme,d.city,d.phone,d.status,d.views,d.last_view,d.interested_at,d.ai_used,d.created_at,d.expires_at,l.email
  FROM demos d LEFT JOIN leads l ON l.id=d.lead_id ORDER BY d.id DESC LIMIT 300`).all().map((d) => ({ ...d, url: demoUrl(d.token) }))));
app.post("/api/demos", auth, wrap(async (req, res) => {
  const b = req.body || {}; if (!String(b.name || "").trim()) return res.status(400).json({ error: "Business name required" });
  const r = await createDemo(b);
  if (r.skipped === "removed") return res.status(400).json({ error: "Ye business pehle demo remove karwa chuka hai — dobara nahi banega." });
  res.json({ url: r.url, created: r.created, ai_used: r.demo.ai_used });
}));
app.get("/api/demos/:id/preview", auth, (req, res) => {
  const d = db.prepare("SELECT * FROM demos WHERE id=?").get(+req.params.id);
  if (!d || !d.content) return res.status(404).send("Not available"); res.set("X-Robots-Tag", "noindex"); res.send(renderDemo(d, { preview: true }));
});
app.post("/api/demos/:id/delete", auth, (req, res) => { db.prepare("UPDATE demos SET status='removed', content=NULL WHERE id=?").run(+req.params.id); res.json({ ok: true }); });

app.post("/api/demos/:id/test-email", auth, wrap(async (req, res) => {
  const to = String(req.body?.to || "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(to)) return res.status(400).json({ error: "Valid email do" });
  const d = db.prepare("SELECT * FROM demos WHERE id=? AND status='active'").get(+req.params.id); if (!d) return res.status(404).json({ error: "Demo nahi mila" });
  const mb = db.prepare("SELECT * FROM mailboxes WHERE active=1 AND purpose='web_pitch' ORDER BY id DESC LIMIT 1").get();
  if (!mb) return res.status(400).json({ error: "Website pitch mailbox nahi hai (Mailboxes tab)" });
  // test recipient = a 'test' lead (never picked by campaigns: they need status 'verified')
  db.prepare("INSERT OR IGNORE INTO leads(email,domain,segment,status,source) VALUES(?,?,'web_pitch','test','owner_test')").run(to, to.split("@")[1]);
  const lead = db.prepare("SELECT id FROM leads WHERE email=?").get(to);
  const url = demoUrl(d.token, mb.email); const m = pitchEmail(d, url);
  const id = await sendMail(mb, { to, subject: m.subject, text: m.body, leadId: lead.id });
  log("web-demo", `Test pitch email sent to ${to} from ${mb.email} (${d.name})`);
  res.json({ ok: true, from: mb.email, messageId: id, url });
}));
// One-click self update (owner only): git pull + copy + restart, so no SSH/console needed.
const UPDATE_LOG = path.join(process.env.DATA_DIR || path.join(__dirname, "..", "data"), "update.log");
app.post("/api/admin/update", auth, (req, res) => {
  const script = path.join(__dirname, "..", "deploy", "update.sh");
  if (!fs.existsSync(script)) return res.status(400).json({ error: "update.sh missing" });
  const out = fs.openSync(UPDATE_LOG, "w");
  spawn("bash", [script], { detached: true, stdio: ["ignore", out, out] }).unref();
  log("admin", "Self-update started"); res.json({ ok: true });
});
app.get("/api/admin/update-log", auth, (req, res) => res.type("text/plain").send(fs.existsSync(UPDATE_LOG) ? fs.readFileSync(UPDATE_LOG, "utf8").slice(-6000) : "(no log)"));

// Extra sending domains for website pitch (owner only; fixed allow-list; runs the server script, no console needed).
const SEND_DOMAINS = ["fileconsult.store", "taxguruji.cloud", "gethowwise.com", "comparekite.com", "everwellguide.org", "pannapdf.in"];
const MB_LOG = path.join(process.env.DATA_DIR || path.join(__dirname, "..", "data"), "mailboxes.log");
app.post("/api/admin/add-mailboxes", auth, (req, res) => {
  const domains = (req.body?.domains || []).filter((d) => SEND_DOMAINS.includes(d)); const n = Math.min(5, Math.max(1, +req.body?.count || 3));
  if (!domains.length) return res.status(400).json({ error: "No allowed domain" });
  const out = fs.openSync(MB_LOG, "w");
  spawn("bash", [path.join(__dirname, "..", "deploy", "add-mailboxes.sh"), String(n), ...domains], { detached: true, stdio: ["ignore", out, out] }).unref();
  log("admin", `Adding ${n} web-pitch mailboxes on ${domains.join(", ")}`); res.json({ ok: true });
});
app.get("/api/admin/mailboxes-log", auth, (req, res) => res.type("text/plain").send(fs.existsSync(MB_LOG) ? fs.readFileSync(MB_LOG, "utf8").slice(-4000) : "(no log)"));
app.get("/api/admin/dkim/:domain", auth, (req, res) => {
  if (!SEND_DOMAINS.includes(req.params.domain)) return res.status(400).json({ error: "bad domain" });
  const f = path.join(process.env.DATA_DIR || path.join(__dirname, "..", "data"), `dkim-${req.params.domain}.txt`);
  res.json({ domain: req.params.domain, dkim: fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim() : null });
});
app.post("/api/admin/dns-check", auth, wrap(async (req, res) => {
  const dns = await import("node:dns/promises"); const out = {};
  for (const d of (req.body?.domains || []).filter((x) => SEND_DOMAINS.includes(x))) {
    const txt = async (n) => (await dns.resolveTxt(n).catch(() => [])).map((a) => a.join(""));
    const f = path.join(process.env.DATA_DIR || path.join(__dirname, "..", "data"), `dkim-${d}.txt`); const want = fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().replace(/\s+/g, "") : null;
    const dk = (await txt(`mail._domainkey.${d}`))[0] || "";
    out[d] = { mx: (await dns.resolveMx(d).catch(() => [])).map((m) => m.exchange).join(","), spf: (await txt(d)).find((t) => t.startsWith("v=spf1")) || null,
      dmarc: (await txt(`_dmarc.${d}`))[0] || null, dkim: want ? dk.replace(/\s+/g, "") === want : (dk ? "present" : false) };
  }
  res.json(out);
}));

// Why did mails bounce? Reads the mail server's own log (fixed command, owner only) and groups the reasons.
app.get("/api/admin/bounce-report", auth, wrap(async (req, res) => {
  const { execFile } = await import("node:child_process");
  const out = await new Promise((ok) => execFile("docker", ["exec", "mailserver", "sh", "-c", "grep -ahE 'status=(bounced|deferred)' /var/log/mail/mail.log | tail -n 3000"], { maxBuffer: 8e6, timeout: 20000 }, (e, so) => ok(so || "")));
  const groups = {}; const byDom = {}; let bounced = 0, deferred = 0; const seen = new Set(); const defSeen = new Set(); const defReasons = {};
  for (const line of out.split("\n")) {
    const m = line.match(/to=<([^>]+)>.*status=(bounced|deferred) \((.*)\)\s*$/); if (!m) continue;
    if (m[2] === "deferred") { deferred++; const k = m[3].replace(/host \S+ said: /, "").replace(/<[^>]*>/g, "<addr>").replace(/\b[\w.+-]+@[\w.-]+\b/g, "<addr>").replace(/\d{1,3}(\.\d{1,3}){3}/g, "<ip>").replace(/\s+/g, " ").slice(0, 110); if (!defSeen.has(m[1] + k)) { defSeen.add(m[1] + k); defReasons[k] = (defReasons[k] || 0) + 1; } continue; }
    if (seen.has(m[1])) continue; seen.add(m[1]); bounced++;
    const dom = m[1].split("@")[1] || "";
    const kind = /gmail|googlemail/.test(dom) ? "gmail" : /outlook|hotmail|live\.|msn/.test(dom) ? "microsoft" : /yahoo|rediff/.test(dom) ? "yahoo/rediff" : "business domain";
    byDom[kind] = (byDom[kind] || 0) + 1;
    let r = m[3].replace(/host \S+ said: /, "").replace(/<[^>]*>/g, "<addr>").replace(/\b[\w.+-]+@[\w.-]+\b/g, "<addr>").replace(/\s+/g, " ");
    const cls = /user unknown|no such user|does not exist|recipient address rejected|mailbox unavailable|unknown user|invalid recipient|not found|no mailbox|5\.1\.1|address rejected|unrouteable|disabled|inactive/i.test(r) ? "A. Address does not exist / inactive"
      : /quota|mailbox full|over quota|5\.2\.2/i.test(r) ? "B. Mailbox full"
      : /spam|blocked|blacklist|reputation|policy|rbl|spamhaus|denied|rejected due|5\.7\.|dmarc|spf|dkim|ptr|reverse/i.test(r) ? "C. Rejected as spam / policy / reputation"
      : /host or domain name not found|name service error|connection refused|timed out|no route|nxdomain|loops back/i.test(r) ? "D. Recipient domain / server not working"
      : "E. Other";
    (groups[cls] ||= { n: 0, samples: [] }).n++; if (groups[cls].samples.length < 4) groups[cls].samples.push(r.slice(0, 220));
  }
  const sh = (c) => new Promise((ok) => execFile("docker", ["exec", "mailserver", "sh", "-c", c], { maxBuffer: 2e6, timeout: 20000 }, (e, so) => ok(String(so || "").trim())));
  const queue = await sh("postqueue -p | tail -n 1");
  const delivered = await sh("grep -a 'status=sent' /var/log/mail/mail.log | grep -av 'relay=127.0.0.1' | grep -av 'relay=dovecot' | grep -aoE 'to=<[^>]+>' | sort -u | wc -l");
  const ipv = await sh("postconf -h inet_protocols");
  const verify = db.prepare("SELECT COALESCE(verify_status,'not checked') s, COUNT(*) n FROM leads WHERE verify_at > datetime('now','-2 days') GROUP BY 1").all();
  res.json({ bounced, deferred, groups, byDom, queue, deliveredUnique: +delivered || 0, inet_protocols: ipv, deferredTop: Object.entries(defReasons).sort((a, b) => b[1] - a[1]).slice(0, 8), verify });
}));

app.post("/api/admin/verify-test", auth, wrap(async (req, res) => {
  const { verifyEmail } = await import("./verify.js"); const out = {};
  for (const e of (req.body?.emails || []).slice(0, 5)) if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(e)) out[e] = await verifyEmail(e);
  res.json(out);
}));

app.get("/api/settings", auth, (req, res) => res.json({
  monthly_budget_usd: +getSetting("monthly_budget_usd"), tick_minutes: +getSetting("tick_minutes"),
  parallel_workers: +getSetting("parallel_workers", "1"), unlimited_mode: getSetting("unlimited_mode", "0") === "1",
  anthropic_search_tool: getSetting("anthropic_search_tool"), pricing: getJSON("pricing", {}),
  send_window: getSetting("send_window"), send_days: getSetting("send_days"), sender_address: getSetting("sender_address"), public_base_url: getSetting("public_base_url"),
  notify_whatsapp_phone: getSetting("notify_whatsapp_phone") || "", notify_email: getSetting("notify_email") || "", bounce_guard: getSetting("bounce_guard", "1") !== "0", verify_strict: getSetting("verify_strict", "1") !== "0", callmebot_key_set: !!getSetting("callmebot_key_enc"),
}));
app.post("/api/settings", auth, (req, res) => {
  const b = req.body || {};
  if (b.monthly_budget_usd !== undefined) setSetting("monthly_budget_usd", Math.max(0, +b.monthly_budget_usd));
  if (b.tick_minutes !== undefined) { setSetting("tick_minutes", Math.max(1, +b.tick_minutes)); scheduler.start(); }
  if (b.parallel_workers !== undefined) setSetting("parallel_workers", Math.min(20, Math.max(1, Math.floor(+b.parallel_workers) || 1)));
  if (b.unlimited_mode !== undefined) { setSetting("unlimited_mode", b.unlimited_mode ? "1" : "0"); if (b.unlimited_mode) setTimeout(scheduler.tick, 500); }
  if (b.anthropic_search_tool) setSetting("anthropic_search_tool", b.anthropic_search_tool);
  if (b.pricing && typeof b.pricing === "object") setJSON("pricing", b.pricing);
  for (const k of ["send_window", "send_days", "sender_address", "public_base_url", "notify_whatsapp_phone", "notify_email"]) if (b[k] !== undefined) setSetting(k, String(b[k]).trim());
  if (b.bounce_guard !== undefined) { setSetting("bounce_guard", b.bounce_guard ? "1" : "0"); log("settings", `Bounce auto-pause switched ${b.bounce_guard ? "ON" : "OFF"} by owner`, "warn"); }
  if (b.verify_strict !== undefined) setSetting("verify_strict", b.verify_strict ? "1" : "0");
  if (b.callmebot_key) setSetting("callmebot_key_enc", encrypt(String(b.callmebot_key).trim()));
  log("settings", "Settings updated"); res.json({ ok: true });
});
app.post("/api/notify/test", auth, wrap(async (req, res) => res.json({ results: await notifyOwner("✅ Growth Engine test alert — hot leads yahan aayenge.") })));

app.use(express.static(path.join(__dirname, "..", "public")));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "..", "public", "index.html")));

if (process.env.NODE_ENV !== "test") {
  app.listen(PORT, "127.0.0.1", () => console.log(`Growth Engine on http://127.0.0.1:${PORT}`));
  scheduler.start();
}
export default app;
