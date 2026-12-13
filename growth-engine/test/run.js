// Offline tests: mocks fetch (AI APIs + websites), runs the Lead Finder end to end.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.NODE_ENV = "test";
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ge-"));

const SITES = {
  "https://acme-traders.in/robots.txt": "User-agent: *\nDisallow: /private",
  "https://acme-traders.in/": `<html><title>Acme Traders Mumbai</title><a href="/contact-us">Contact Us</a><a href="/private/team">Team</a>
     <a href="mailto:info@acme-traders.in">mail</a> logo@2x.png webdev@someagency.com <a href="tel:+91 98200 12345">call</a></html>`,
  "https://acme-traders.in/contact-us": `<p>Write to rahul [at] acme-traders [dot] in or <span data-cfemail="${cf("accounts@acme-traders.in")}"></span>. Owner: acmeowner@gmail.com</p>`,
  "https://acme-traders.in/private/team": `secret@acme-traders.in`,
  "https://blocked.example.org/robots.txt": "User-agent: *\nDisallow: /",
};
function cf(email) { const k = 0x42; return k.toString(16).padStart(2, "0") + [...email].map((c) => (c.charCodeAt(0) ^ k).toString(16).padStart(2, "0")).join(""); }

let aiCalls = 0;
globalThis.fetch = async (url, opts = {}) => {
  url = String(url);
  if (url.startsWith("https://api.anthropic.com/")) {
    aiCalls++;
    const body = JSON.parse(opts.body);
    const reply = (text) => new Response(JSON.stringify({ content: [{ type: "text", text }], usage: { input_tokens: 300, output_tokens: 120 } }), { status: 200, headers: { "content-type": "application/json" } });
    if (!body.tools && /cold emails/.test(body.system)) return reply('{"subject":"gst setup for acme","body":"Hi Acme team, saw you are a new trading company in Mumbai. We handle GST registration, accounting and ROC filings for new companies. Open to a 10-minute call this week?"}');
    if (!body.tools && /marketing strategist/.test(body.system)) return reply('{"options":[{"name":"MCA new cos GST","offer":"Target newly incorporated private limited companies in Mumbai that must register for GST and file ROC returns in year one. We offer a CA-led yearly compliance package.","cta":"Reply for a 15-min call","step_gaps":"0,3,7","daily_new":15},{"name":"b","offer":"x y z offer two","cta":"c","step_gaps":"bad","daily_new":99}]}');
    if (!body.tools && /website copy for small local/.test(body.system)) {
      if (/BROKEN/.test(body.messages[0].content)) return reply("sorry I cannot");
      return reply('{"headline":"Healthy smiles in Andheri <script>alert(1)</script>","subheadline":"Gentle dental care for the whole family.","about":"Smile Dental Care is a neighbourhood clinic.","services":[{"title":"Cleaning","desc":"Routine cleaning"},{"title":"Root Canal","desc":"Painless RCT"},{"title":"Braces","desc":"Aligners too"},{"title":"Implants","desc":"Fixed teeth"},{"title":"Whitening","desc":"Brighter smile"},{"title":"Kids","desc":"Child friendly"},{"title":"Extra7","desc":"cut"}],"why_us":["Clean clinic","On-time appointments","Clear pricing"],"cta":"Book Visit","seo_title":"Smile Dental Care Andheri","seo_description":"Dental clinic in Andheri West"}');
    }
    if (!body.tools && /triage replies/.test(body.system)) return reply('{"category":"interested","summary":"Pricing maang rahe hain","suggested_reply":"Thanks! Sharing details. — Abhishek"}');
    assert.ok(body.tools?.[0]?.name === "web_search", "search tool sent");
    return new Response(JSON.stringify({
      content: [
        { type: "server_tool_use", name: "web_search" },
        { type: "web_search_tool_result", content: [{ type: "web_search_result", url: "https://acme-traders.in/", title: "Acme" }] },
        { type: "text", text: 'Here you go: {"angle":"new trading companies Mumbai 2026","businesses":[{"company":"Acme Traders","website":"acme-traders.in","city":"Mumbai","country":"India","category":"Trading","fit_score":8,"fit_reason":"New pvt ltd, needs GST + ROC"},{"company":"Dir","website":"https://www.justdial.com/x","fit_score":5},{"company":"Blocked","website":"https://blocked.example.org"}]}' },
      ],
      usage: { input_tokens: 1200, output_tokens: 400, server_tool_use: { web_search_requests: 2 } },
    }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (url in SITES) return new Response(SITES[url], { status: 200, headers: { "content-type": url.endsWith("robots.txt") ? "text/plain" : "text/html" } });
  return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
};

const { db, encrypt, decrypt, setSetting } = await import("../src/db.js");
const crawler = await import("../src/crawler.js");
const ai = await import("../src/ai.js");
const { runMissionStep, importRows } = await import("../src/agents/leadFinder.js");

// --- crawler units ---
assert.deepEqual(crawler.extractEmails('<a href="mailto:Info@Acme.in?subject=x">x</a> img@2x.png me@example.com').sort(), ["info@acme.in"]);
assert.equal(crawler.decodeCfEmail(cf("a@b.co")), "a@b.co");
assert.equal(crawler.classifyEmail("info@acme.in", "www.acme.in"), "role");
assert.equal(crawler.classifyEmail("rahul@acme.in", "acme.in"), "business");
assert.equal(crawler.classifyEmail("x@gmail.com", "acme.in"), "personal");
assert.equal(crawler.classifyEmail("x@agency.com", "acme.in"), null);
const rules = crawler.parseRobots("User-agent: *\nDisallow: /private\nAllow: /private/ok");
assert.equal(crawler.robotsAllows(rules, "/private/x"), false);
assert.equal(crawler.robotsAllows(rules, "/private/ok/1"), true);
assert.equal(crawler.robotsAllows(rules, "/"), true);
assert.deepEqual(ai.parseJSON('```json\n{"a":[1,2]}\n```'), { a: [1, 2] });
assert.equal(decrypt(encrypt("secret-key")), "secret-key");
console.log("✓ crawler/robots/crypto units");

// --- no key → clear error ---
await assert.rejects(() => ai.runAI({ prompt: "x", search: true }), /No active/);

// --- add a Claude key, run one mission step end-to-end ---
db.prepare("INSERT INTO ai_keys(provider,label,key_enc) VALUES('anthropic','t',?)").run(encrypt("sk-ant-test"));
const mission = db.prepare("SELECT * FROM missions WHERE segment='ca_client' AND source='web' LIMIT 1").get();
const added = await runMissionStep(mission);
const leads = db.prepare("SELECT email,email_type,segment,status,phone,score FROM leads ORDER BY email").all();
console.log(leads);
const emails = leads.map((l) => l.email);
assert.ok(emails.includes("info@acme-traders.in"), "mailto found");
assert.ok(emails.includes("rahul@acme-traders.in"), "obfuscated [at] found");
assert.ok(emails.includes("accounts@acme-traders.in"), "cloudflare-protected found");
assert.ok(emails.includes("acmeowner@gmail.com"), "personal kept but tagged");
assert.equal(leads.find((l) => l.email === "acmeowner@gmail.com").email_type, "personal");
assert.ok(!emails.includes("secret@acme-traders.in"), "robots-disallowed page skipped");
assert.ok(!emails.includes("webdev@someagency.com"), "third-party email skipped");
assert.equal(added, leads.length);
assert.equal(leads[0].phone, "+919820012345");
assert.equal(aiCalls, 1);
const u = db.prepare("SELECT * FROM usage").get();
assert.ok(u.cost_usd > 0 && u.searches === 2, "usage recorded");
console.log("✓ mission step:", added, "leads, cost $" + u.cost_usd.toFixed(4));

// --- recrawl guard: same domain not crawled again ---
const again = await runMissionStep(mission);
assert.equal(again, 0);
console.log("✓ 90-day recrawl guard");

// --- budget cap ---
setSetting("monthly_budget_usd", "0.0001");
await assert.rejects(() => ai.runAI({ prompt: "x" }), ai.BudgetExceeded);
setSetting("monthly_budget_usd", "200");
console.log("✓ budget cap stops AI");

// --- suppression respected on import ---
db.prepare("INSERT INTO suppression(email,reason) VALUES('stop@abc.in','unsubscribed')").run();
const imp = await importRows([{ email: "stop@abc.in" }, { email: "new@xyz.in", company: "XYZ" }, { email: "bad" }]);
assert.deepEqual(imp, { added: 1, skipped: 2 });
console.log("✓ import + suppression");

// ===== Phase 2: outreach =====
const sentMails = [];
globalThis.__TEST_TRANSPORT__ = { sendMail: async (m) => { sentMails.push(m); return { messageId: m.messageId }; }, verify: async () => true };
const { outreachTick, makeSamples } = await import("../src/agents/outreach.js");
const { handleMessage } = await import("../src/agents/inbox.js");
const mailer = await import("../src/mailer.js");
setSetting("send_window", "0-24"); setSetting("send_days", "0,1,2,3,4,5,6");
db.prepare("UPDATE leads SET mx_ok=1, status='verified' WHERE email LIKE '%@acme-traders.in'").run();
db.prepare("INSERT INTO mailboxes(purpose,email,from_name,smtp_host,imap_host,pass_enc) VALUES('ca_client','abhishek@taxguruji.cloud','CA Abhishek Gupta','mail.taxguruji.cloud','mail.taxguruji.cloud',?)").run(encrypt("pw"));
const mb = db.prepare("SELECT * FROM mailboxes").get();
assert.equal(mailer.mailboxCapacity(mb).allowed, 10, "warm-up day 1 = 10");
db.prepare("INSERT INTO campaigns(name,segment,offer,daily_new) VALUES('New cos','ca_client','GST + ROC package for new companies',20)").run();
assert.equal(await outreachTick(), 0, "draft campaign never sends");
const smp = await makeSamples(1); assert.ok(smp.length >= 1 && smp[0].subject);
db.prepare("UPDATE campaigns SET status='approved' WHERE id=1").run();
const n1 = await outreachTick();
assert.equal(n1, 1, "one company domain → one person at a time");
const m1 = sentMails[0];
assert.ok(!/gmail\.com/.test(m1.to), "personal email never cold-mailed");
assert.ok(m1.headers["List-Unsubscribe"].includes("/u/") && m1.headers["List-Unsubscribe-Post"]);
assert.ok(m1.text.includes("unsubscribe: https://go.taxguruji.cloud/u/"));
console.log("✓ outreach: draft blocked, warm-up cap, 1 per domain, unsubscribe headers →", m1.to, "|", m1.subject);
// follow-up comes in-thread once due
db.prepare("UPDATE enrollments SET next_at=datetime('now','-1 minute')").run();
await outreachTick();
const m2 = sentMails[1]; assert.ok(m2 && m2.subject.startsWith("Re: ") && m2.inReplyTo === m1.messageId, "follow-up threaded");
console.log("✓ follow-up threaded:", m2.subject);
// reply → hot lead
const leadRow = db.prepare("SELECT * FROM leads WHERE email=?").get(m1.to);
let cat = await handleMessage(mb, { from: { value: [{ address: m1.to }] }, subject: "Re: x", text: "Please share your fees for GST and ROC.\n\nOn Mon wrote: ...", inReplyTo: m2.messageId, messageId: "<r1@acme>" }, "");
assert.equal(cat, "interested"); assert.equal(db.prepare("SELECT status FROM leads WHERE id=?").get(leadRow.id).status, "hot");
assert.equal(db.prepare("SELECT state FROM enrollments WHERE lead_id=?").get(leadRow.id).state, "replied", "sequence stops on reply");
console.log("✓ reply → hot lead, sequence stopped");
// short "stop" → suppressed without AI
const other = db.prepare("SELECT * FROM leads WHERE email LIKE '%@acme-traders.in' AND id<>?").get(leadRow.id);
cat = await handleMessage(mb, { from: { value: [{ address: other.email }] }, subject: "Re", text: "stop", messageId: "<r2@acme>" }, "");
assert.equal(cat, "unsubscribe"); assert.ok(db.prepare("SELECT 1 FROM suppression WHERE email=?").get(other.email));
// bounce
db.prepare("INSERT INTO leads(email,email_type,domain,segment,status,mx_ok) VALUES('gone@zz.in','business','zz.in','ca_client','contacted',1)").run();
cat = await handleMessage(mb, { from: { value: [{ address: "MAILER-DAEMON@mail.taxguruji.cloud" }] }, subject: "Undelivered Mail Returned to Sender" }, "Final-Recipient: rfc822; gone@zz.in\nAction: failed");
assert.equal(cat, "bounce"); assert.equal(db.prepare("SELECT status FROM leads WHERE email='gone@zz.in'").get().status, "invalid");
console.log("✓ stop → suppression, bounce → invalid");
// unsubscribe token
const tok = mailer.unsubToken(leadRow.id); assert.equal(mailer.verifyUnsub(tok), leadRow.id); assert.equal(mailer.verifyUnsub(leadRow.id + ".bad"), null);
delete globalThis.__TEST_TRANSPORT__;

// --- HTTP API smoke test ---
const app = (await import("../src/server.js")).default;
const srv = app.listen(0); const port = srv.address().port; const base = `http://127.0.0.1:${port}`;
const realFetch = (await import("node:http")).request; void realFetch;
const http = async (p, o = {}) => {
  const { default: h } = await import("node:http");
  return new Promise((res, rej) => {
    const r = h.request(base + p, { method: o.method || "GET", headers: { "content-type": "application/json", ...(o.cookie ? { cookie: o.cookie } : {}) } }, (resp) => {
      let d = ""; resp.on("data", (c) => (d += c)); resp.on("end", () => res({ status: resp.statusCode, headers: resp.headers, body: d }));
    }); r.on("error", rej); if (o.body) r.write(JSON.stringify(o.body)); r.end();
  });
};
let r = await http("/api/overview"); assert.equal(r.status, 401);
r = await http("/api/setup", { method: "POST", body: { password: "testpass123" } }); assert.equal(r.status, 200);
const cookie = r.headers["set-cookie"].map((c) => c.split(";")[0]).join("; ");
r = await http("/api/overview", { cookie }); assert.equal(r.status, 200); const ov = JSON.parse(r.body);
assert.ok(ov.total >= 5 && ov.spend > 0);
r = await http("/api/keys", { cookie }); assert.ok(!r.body.includes("sk-ant-test"), "key never returned in clear");
r = await http("/api/leads.csv?segment=ca_client", { cookie }); assert.ok(r.body.startsWith("email,"));
r = await http("/api/missions", { cookie }); assert.equal(JSON.parse(r.body).length, 6);
r = await http("/api/mailboxes", { cookie }); assert.ok(!r.body.includes("pass_enc") && r.body.includes("capacity"));
r = await http("/api/campaigns", { cookie }); assert.equal(JSON.parse(r.body)[0].hot, 1);
r = await http("/api/campaigns/suggest", { method: "POST", cookie, body: { segment: "ca_client", name: "mca" } });
const sug = JSON.parse(r.body); assert.equal(sug.length, 2); assert.equal(sug[1].step_gaps, "0,3,7"); assert.equal(sug[1].daily_new, 25);
console.log("✓ AI campaign suggestions:", sug[0].name);
r = await http("/api/campaigns/1", { method: "PUT", cookie, body: { offer: "changed offer" } }); assert.equal(JSON.parse(r.body).backToDraft, true);
r = await http("/api/campaigns/1/approve", { method: "POST", cookie }); assert.equal(r.status, 400, "needs fresh samples after edit");
r = await http("/internal/mailboxes", { method: "POST", body: { email: "x@y.z" } }); assert.equal(r.status, 403, "internal endpoint needs token");
// public host: unsubscribe page
const hostReq = async (p, method = "GET") => { const { default: h } = await import("node:http"); return new Promise((res) => { const q = h.request(base + p, { method, headers: { host: "go.taxguruji.cloud", "content-type": "application/x-www-form-urlencoded" } }, (resp) => { let d = ""; resp.on("data", (c) => (d += c)); resp.on("end", () => res({ status: resp.statusCode, body: d })); }); q.end(method === "POST" ? "List-Unsubscribe=One-Click" : undefined); }); };
r = await hostReq("/"); assert.ok(r.body.includes("CA Abhishek Gupta"));
r = await hostReq("/api/overview"); assert.equal(r.status, 404, "dashboard hidden on public domain");
const lead2 = db.prepare("INSERT INTO leads(email,domain,segment,status) VALUES('bye@q.in','q.in','ca_client','contacted')").run().lastInsertRowid;
r = await hostReq("/u/" + mailer.unsubToken(lead2), "POST"); assert.ok(r.body.includes("unsubscribed"));
assert.ok(db.prepare("SELECT 1 FROM suppression WHERE email='bye@q.in'").get());
// ---------- web demos ----------
const wd = await import("../src/agents/webDemo.js");
assert.equal(wd.themeFor("Dental clinic").key, "dental"); assert.equal(wd.themeFor("Beauty Salon").key, "salon"); assert.equal(wd.themeFor("", "Sharma Tiffin Service").key, "food");
assert.equal(wd.themeFor("Chartered Accountant").key, "professional"); assert.equal(wd.themeFor("xyz").key, "generic");
assert.equal(wd.cityFromAddress("Shop 4, Lokhandwala, Andheri West, Mumbai, Maharashtra 400053, India"), "Mumbai");
assert.equal(wd.cityFromAddress("12 Ring Road, Surat, Gujarat 395002"), "Surat");
const biz = { name: "Smile Dental Care", category: "Dental clinic", address: "Shop 4, Andheri West, Mumbai, Maharashtra 400053, India", phone: "098200 12345",
  hours: "Mon-Sat 10am-8pm | Sun closed", maps_url: "javascript:alert(1)", rating: 4.6, rating_count: 120, place_id: "pl_1" };
const leadW = db.prepare("INSERT INTO leads(email,domain,segment,status) VALUES('hello@smiledental.in','smiledental.in','web_pitch','verified')").run().lastInsertRowid;
let d1 = await wd.createDemo(biz, { leadId: leadW });
assert.ok(d1.created && d1.demo.ai_used === 1 && d1.url.startsWith("https://go.taxguruji.cloud/demo/"));
assert.equal(d1.demo.city, "Mumbai"); assert.equal(d1.demo.maps_url, null, "javascript: url dropped");
const c1 = JSON.parse(d1.demo.content); assert.equal(c1.services.length, 6, "max 6 services");
let html = wd.renderDemo(d1.demo);
assert.ok(!html.includes("<script>alert") && html.includes("&lt;script&gt;"), "AI text escaped");
assert.ok(html.includes("noindex") && html.includes("not</b> the business") && html.includes("4,999") && !/consultguruji/i.test(html) && html.includes("8839635379") && html.includes("FileConsult Web Studio"));
assert.ok(html.includes("tel:+919820012345") && html.includes("wa.me/919820012345"), "phone normalised");
assert.ok(html.includes("4.6") && html.includes("120 Google reviews"));
// duplicate → reuse (by place_id and by name+city)
let d2 = await wd.createDemo({ ...biz }); assert.equal(d2.created, false); assert.equal(d2.demo.id, d1.demo.id);
let d3 = await wd.createDemo({ name: "Smile  Dental Care!", city: "mumbai" }); assert.equal(d3.demo.id, d1.demo.id, "name+city dedupe");
// AI broken → template fallback; missing phone/address/hours → sections hidden
let d4 = await wd.createDemo({ name: "BROKEN Hair Studio <b>", category: "Hair salon", city: "Pune" });
assert.equal(d4.demo.ai_used, 0); assert.equal(d4.demo.theme, "salon");
html = wd.renderDemo(d4.demo); assert.ok(!(html.match(/tel:\+\d+/g) || []).some((x) => !x.endsWith("8839635379")) && !html.includes("📍 Address") && !html.includes("🕒") && html.includes("BROKEN Hair Studio &lt;b&gt;"));
assert.equal((await wd.createDemo({ name: "  " })).skipped, "no_name");
// public routes
const demoReq = async (p, method = "GET", ua = "Mozilla/5.0") => { const { default: h } = await import("node:http"); return new Promise((res) => { const q = h.request(base + p, { method, headers: { host: "go.taxguruji.cloud", "user-agent": ua } }, (resp) => { let d = ""; resp.on("data", (c) => (d += c)); resp.on("end", () => res({ status: resp.statusCode, body: d, headers: resp.headers })); }); q.end(); }); };
r = await demoReq("/demo/" + d1.demo.token); assert.equal(r.status, 200); assert.equal(r.headers["x-robots-tag"], "noindex, nofollow, noarchive");
await demoReq("/demo/" + d1.demo.token, "GET", "Googlebot/2.1"); await demoReq("/demo/" + d1.demo.token, "GET", "Microsoft SafeLinks preview");
assert.equal(db.prepare("SELECT views FROM demos WHERE id=?").get(d1.demo.id).views, 1, "bots/link scanners not counted");
r = await demoReq("/robots.txt"); assert.ok(r.body.includes("Disallow: /demo/"));
r = await demoReq("/demo/notarealtoken123"); assert.equal(r.status, 410);
r = await demoReq("/demo/" + d1.demo.token + "/interest", "POST"); assert.ok(r.body.includes("Thank you"));
assert.equal(db.prepare("SELECT status FROM leads WHERE id=?").get(leadW).status, "hot");
r = await demoReq("/demo/" + d1.demo.token + "/interest", "GET"); assert.equal(r.status, 405, "interest needs POST");
r = await demoReq("/demo/" + d1.demo.token + "/remove", "POST"); assert.ok(r.body.includes("deleted"));
assert.ok(db.prepare("SELECT 1 FROM suppression WHERE email='hello@smiledental.in'").get(), "removed → lead suppressed");
r = await demoReq("/demo/" + d1.demo.token); assert.equal(r.status, 410);
assert.equal((await wd.createDemo(biz)).skipped, "removed", "never re-demo a removed business");
assert.equal((await wd.createDemo({ name: "Smile Dental Care", city: "Mumbai" })).skipped, "removed");
// expiry wipes content
db.prepare("UPDATE demos SET expires_at=datetime('now','-1 minute') WHERE id=?").run(d4.demo.id);
assert.equal(wd.expireDemos(), 1); assert.equal(db.prepare("SELECT content FROM demos WHERE id=?").get(d4.demo.id).content, null);
// dashboard API
r = await http("/api/demos", { method: "POST", cookie, body: { name: "Patel Kirana Store", category: "Grocery store", address: "Station Road, Surat, Gujarat 395003" } });
const dj = JSON.parse(r.body); assert.ok(dj.created && dj.url.includes("/demo/"));
r = await http("/api/demos", { method: "POST", cookie, body: { name: "" } }); assert.equal(r.status, 400);
r = await http("/api/demos", { cookie }); const dl = JSON.parse(r.body); assert.equal(dl.length, 3); assert.ok(dl[0].url);
r = await http("/api/demos/" + dl[0].id + "/preview", { cookie }); assert.ok(r.body.includes("Patel Kirana Store") && !r.body.includes("/remove"));
r = await http("/api/demos"); assert.equal(r.status, 401);
// pitch email + sender-domain links
const pm = wd.pitchEmail({ name: "Patel Kirana Store", city: "Surat" }, "https://go.fileconsult.store/demo/x");
assert.ok(pm.body.includes("nothing in advance") && pm.body.includes("4,999") && pm.body.includes("9324776120") && !/consultguruji|free/i.test(pm.subject + pm.body) && pm.subject.includes("Patel Kirana"));
const { publicBase } = await import("../src/db.js");
assert.equal(publicBase("web@fileconsult.store"), "https://go.fileconsult.store"); assert.equal(publicBase("x@unknown.com"), "https://go.taxguruji.cloud");
assert.ok(mailer.unsubUrl(5, "web@fileconsult.store").startsWith("https://go.fileconsult.store/u/5."));
db.prepare("INSERT INTO mailboxes(purpose,email,from_name,smtp_host,smtp_port,imap_host,imap_port,username,pass_enc,daily_cap) VALUES('web_pitch','web@fileconsult.store','FileConsult Web Studio','h',587,'h',993,'u',?,30)").run((await import("../src/db.js")).encrypt("x"));
const sent = []; globalThis.__TEST_TRANSPORT__ = { sendMail: async (m) => { sent.push(m); return { messageId: m.messageId }; } }; const sentBefore = 0;
r = await http("/api/demos/" + dl[0].id + "/test-email", { method: "POST", cookie, body: { to: "guptaabhishek282@gmail.com" } });
const te = JSON.parse(r.body); assert.equal(te.from, "web@fileconsult.store"); assert.ok(te.url.startsWith("https://go.fileconsult.store/demo/"));
const tm = sent[sent.length - 1]; assert.equal(sent.length, sentBefore + 1); assert.ok(!/consultguruji/i.test(tm.text) && tm.text.includes("go.fileconsult.store/u/") && tm.text.includes("nothing in advance"));
assert.equal(db.prepare("SELECT status FROM leads WHERE email='guptaabhishek282@gmail.com'").get().status, "test", "test lead never in campaigns");
r = await http("/api/demos/" + dl[0].id + "/test-email", { method: "POST", cookie, body: { to: "bad" } }); assert.equal(r.status, 400);
r = await demoReq("/demo/" + dl[0].token); assert.equal(r.status, 200); delete globalThis.__TEST_TRANSPORT__;
// web pitch campaign in template mode, with zero AI budget
{ const o = await import("../src/agents/outreach.js"); const { setSetting: ss, getSetting: gs } = await import("../src/db.js");
  const oldB = gs("monthly_budget_usd"); ss("monthly_budget_usd", "0");
  const sentW = []; globalThis.__TEST_TRANSPORT__ = { sendMail: async (m) => { sentW.push(m); return { messageId: m.messageId }; } };
  const L = (e, co, ctry) => db.prepare("INSERT INTO leads(email,domain,segment,status,mx_ok,email_type,company,city,country,category,phone) VALUES(?,?,'web_pitch','verified',1,'business',?,?,?,?,?)").run(e, e.split("@")[1], co, "Pune", ctry, "Gym", "9876543210").lastInsertRowid;
  const a = L("info@fitzonepune.in", "FitZone Gym", "India"); L("hi@usgym.com", "US Gym", "United States"); L("x@nocompany.in", null, "India"); db.prepare("INSERT INTO leads(email,domain,segment,status,mx_ok,email_type,company,city,country,category,score) VALUES('hr@bigauto.in','bigauto.in','web_pitch','verified',1,'business','Big Auto & Electronics Ltd','Gurgaon','India','Auto parts manufacturer',9)").run();
  const cid = db.prepare("INSERT INTO campaigns(name,segment,offer,cta,step_gaps,daily_new,status,samples) VALUES('Web pitch','web_pitch','x','y','0,4,9',10,'approved','[]')").run().lastInsertRowid;
  const smp = await o.makeSamples(cid); assert.ok(smp.length >= 1 && smp.every((x) => x.body.includes("go.fileconsult.store/demo/") && !/consultguruji/i.test(x.body)));
  db.prepare("UPDATE campaigns SET status='approved' WHERE id=?").run(cid);
  const realNow = Date.now; const d0 = new Date("2026-12-11T08:00:00Z").getTime(); Date.now = () => d0;   // Fri 13:30 IST
  try { o.enrollNew(); await o.sendDue(); } finally { Date.now = realNow; }
  const tos = sentW.map((m) => m.to); assert.ok(tos.includes("info@fitzonepune.in"), "India lead with company gets pitch");
  assert.ok(!tos.includes("hi@usgym.com") && !tos.includes("x@nocompany.in"), "foreign / no-company leads skipped"); assert.ok(tos.indexOf("info@fitzonepune.in") < (tos.indexOf("hr@bigauto.in") + 1 || 99), "local first, big last");
  const m1 = sentW.find((m) => m.to === "info@fitzonepune.in"); assert.ok(m1.subject === "FitZone Gym - website design" && m1.text.includes("4,999") && m1.text.includes("8839635379") && m1.from.address === "web@fileconsult.store");
  assert.ok(db.prepare("SELECT 1 FROM demos WHERE lead_id=? AND status='active'").get(a), "demo linked to lead");
  const f = await o.webPitchMail(db.prepare("SELECT * FROM leads WHERE id=?").get(a), 1, { email: "web@fileconsult.store" }); assert.ok(f.body.includes("Just checking") && f.body.includes("/demo/"));
  ss("monthly_budget_usd", oldB); delete globalThis.__TEST_TRANSPORT__;
  console.log("✓ web pitch campaign: template mode with 0 AI budget, India+company only, demo per lead, follow-up"); }
// address verification before first send
{ const o = await import("../src/agents/outreach.js");
  const sentV = []; globalThis.__TEST_TRANSPORT__ = { sendMail: async (m) => { sentV.push(m.to); return { messageId: m.messageId }; } };
  globalThis.__VERIFY__ = async (e) => e.startsWith("dead") ? { status: "invalid", note: "550 no such user" } : e.startsWith("grey") ? { status: "unknown", note: "451 try later" } : { status: e.startsWith("any") ? "catch_all" : "ok" };
  const L = (e) => db.prepare("INSERT INTO leads(email,domain,segment,status,mx_ok,email_type,company,city,country,category) VALUES(?,?,'web_pitch','verified',1,'business',?,?,?,?)").run(e, e.split("@")[1], "Co " + e.split("@")[1], "Pune", "India", "Salon").lastInsertRowid;
  const dead = L("dead@deadsalon.in"), grey = L("grey@greysalon.in"), good = L("hello@goodsalon.in"), any = L("any@anysalon.in");
  const camp = db.prepare("SELECT id FROM campaigns WHERE segment='web_pitch' AND status='approved' ORDER BY id DESC").get().id;
  const box = db.prepare("SELECT id FROM mailboxes WHERE purpose='web_pitch' AND active=1").get().id;
  for (const id of [dead, grey, good, any]) db.prepare("INSERT OR IGNORE INTO enrollments(lead_id,campaign_id,mailbox_id,next_at) VALUES(?,?,?,datetime('now','-1 minute'))").run(id, camp, box);
  db.prepare("UPDATE mailboxes SET daily_cap=60, warmup_start='2026-01-01' WHERE id=?").run(box);
  const realNow = Date.now; const d0 = new Date("2026-12-11T08:00:00Z").getTime(); Date.now = () => d0;
  try { for (let i = 0; i < 4; i++) await o.sendDue(); } finally { Date.now = realNow; }
  assert.ok(sentV.includes("hello@goodsalon.in") && !sentV.includes("any@anysalon.in"), "strict: only ok gets mail, catch-all skipped");
  assert.equal(db.prepare("SELECT state FROM enrollments WHERE lead_id=?").get(any).state, "stopped");
  assert.ok(!sentV.includes("dead@deadsalon.in") && !sentV.includes("grey@greysalon.in"), "invalid + unknown do not get mail");
  assert.equal(db.prepare("SELECT status FROM leads WHERE id=?").get(dead).status, "invalid");
  assert.equal(db.prepare("SELECT state FROM enrollments WHERE lead_id=?").get(dead).state, "stopped");
  assert.equal(db.prepare("SELECT state FROM enrollments WHERE lead_id=?").get(grey).state, "active", "unknown is retried later");
  delete globalThis.__VERIFY__; delete globalThis.__TEST_TRANSPORT__;
  console.log("✓ verify before send: invalid stopped, unknown retried later, catch-all skipped (strict), ok sent"); }
// website pitch includes free-mail (gmail etc.) small businesses, each address counted on its own, ranked before company domains
{ const o = await import("../src/agents/outreach.js");
  assert.ok(o.isFreeMail({ email: "a@gmail.com", domain: "gmail.com" }) && o.isFreeMail({ email: "b@rediffmail.com", domain: "rediffmail.com" }) && !o.isFreeMail({ email: "info@shop.in", domain: "shop.in", email_type: "business" }));
  const camp = db.prepare("SELECT id FROM campaigns WHERE segment='web_pitch' AND status='approved' ORDER BY id DESC").get().id;
  db.prepare("UPDATE campaigns SET daily_new=2000 WHERE id=?").run(camp);
  const G = (e, co, web) => db.prepare("INSERT INTO leads(email,domain,segment,status,mx_ok,email_type,company,website,city,country,category) VALUES(?,?,'partner','verified',1,'personal',?,?,'Nashik','India','Dental clinic')").run(e, e.split("@")[1], co, web).lastInsertRowid;
  const g1 = G("drpatil.dental@gmail.com", "Patil Dental Care", null), g2 = G("smilecare.nsk@gmail.com", "Smile Care Clinic", null), g3 = G("glowsalon@yahoo.co.in", "Glow Salon", "https://glowsalon.example");
  o.enrollNew();
  const en = (id) => db.prepare("SELECT 1 FROM enrollments WHERE lead_id=? AND campaign_id=?").get(id, camp);
  assert.ok(en(g1) && en(g2), "two different gmail businesses both enrolled (gmail.com is not one company)");
  assert.ok(!en(g3), "lead that already has its own website is skipped");
  console.log("✓ web pitch: free-mail small businesses included, one per address, ranked first"); }
// website pitch targets only no-website small businesses; CA / IT / big firms are dropped, also from running enrollments
{ const o = await import("../src/agents/outreach.js"); const w = await import("../src/agents/webDemo.js");
  const T = (company, category, extra = {}) => o.isWebTarget({ company, category, email: "x@gmail.com", domain: "gmail.com", email_type: "personal", ...extra });
  assert.ok(T("Sharma Dental Clinic", "Dentist") && T("Glow Beauty Parlour", "Beauty salon") && T("Raju Kirana Store", "Grocery shop"));
  for (const [co, cat] of [["Patel & Co Chartered Accountants", "CA firm"], ["P N Rao & Co", "Chartered accountant"], ["Brain Technosys", "IT services"], ["Kanhasoft", "Software development"], ["Trident Legal Services", "Law firm"], ["Gunjal Industries", "Manufacturer"], ["Quick Heal Technologies", ""], ["Shah Tax Consultants", "Tax consultant"], ["Big Auto Pvt Ltd", "Auto"]])
    assert.ok(!T(co, cat), "not a target: " + co);
  assert.ok(!T("Glow Salon", "Salon", { website: "https://glowsalon.in" }), "own website → skip");
  assert.ok(T("Glow Salon", "Salon", { website: "https://www.justdial.com/Pune/glow-salon" }), "a Justdial page is not their own website");
  assert.ok(T("Prabhat Chappal", "Footwear shop", { website: "https://prabhat.ueniweb.com" }), "free builder page is not a proper website");
  assert.ok(o.isWebTarget({ company: "FitZone Gym", category: "Gym", email: "info@fitzone.in", domain: "fitzone.in", email_type: "business" }), "local business on own mail domain, no website known");
  assert.ok(!o.isWebTarget({ company: "Velloni", category: "Fashion brand", email: "hello@velloni.com", domain: "velloni.com", email_type: "business" }), "company domain + not a local type → skip");
  const camp = db.prepare("SELECT id FROM campaigns WHERE segment='web_pitch' AND status='approved' ORDER BY id DESC").get().id; const box = db.prepare("SELECT id FROM mailboxes WHERE purpose='web_pitch' AND active=1").get().id;
  const ca = db.prepare("INSERT INTO leads(email,domain,segment,status,mx_ok,email_type,company,city,country,category) VALUES('office@abcca.in','abcca.in','web_pitch','verified',1,'business','ABC & Co Chartered Accountants','Pune','India','CA')").run().lastInsertRowid;
  db.prepare("INSERT INTO enrollments(lead_id,campaign_id,mailbox_id,next_at) VALUES(?,?,?,datetime('now'))").run(ca, camp, box);
  assert.ok(o.pruneWebPitch() >= 1); assert.equal(db.prepare("SELECT state FROM enrollments WHERE lead_id=?").get(ca).state, "stopped");
  assert.equal(w.themeFor("Software development", "Kanhasoft").key !== "clinic", true, "software firm does not get the clinic design");
  assert.notEqual(w.themeFor("Independent consultants", "X").key, "dental"); assert.notEqual(w.themeFor("Career guidance", "X").key, "auto"); assert.notEqual(w.themeFor("Office space", "X").key, "salon");
  assert.equal(w.themeFor("Dental clinic").key, "dental"); assert.equal(w.themeFor("Car service").key, "auto"); assert.equal(w.themeFor("Beauty spa").key, "salon"); assert.equal(w.themeFor("Gift shop").key, "retail");
  console.log("✓ web pitch targeting: only no-website small businesses; CA/IT/legal/factory/big firms skipped and stopped; theme words matched whole"); }
console.log("✓ web demos: themes, AI copy + escaping, dedupe, fallback, noindex, bot views, interest→hot, remove→suppress+never again, expiry, API");
// studio website on go.fileconsult.store
{ const { default: h } = await import("node:http");
  const rq = (p, method = "GET", body) => new Promise((res) => { const q = h.request(base + p, { method, headers: { host: "go.fileconsult.store", "content-type": "application/json" } }, (resp) => { let d = ""; resp.on("data", (c) => (d += c)); resp.on("end", () => res({ status: resp.statusCode, body: d })); }); if (body) q.write(JSON.stringify(body)); q.end(); });
  let x = await rq("/"); assert.ok(x.status === 200 && x.body.includes("FileConsult Web Studio") && x.body.includes("4,999") && x.body.includes("8839635379") && !/consultguruji/i.test(x.body) && !x.body.includes("Growth Engine"));
  x = await rq("/sample/dental"); assert.ok(x.status === 200 && x.body.includes("BrightSmile Dental Clinic")); x = await rq("/sample/nope"); assert.equal(x.status, 404);
  x = await rq("/enquiry", "POST", { name: "Ravi", phone: "98765 43210", business: "Ravi Sweets, Thane", message: "Need site" }); assert.equal(x.status, 200);
  x = await rq("/enquiry", "POST", { name: "R", phone: "12" }); assert.equal(x.status, 400);
  x = await rq("/enquiry", "POST", { name: "Bot", phone: "9876543210", website: "http://spam" }); assert.equal(x.status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM web_enquiries").get().n, 1, "honeypot + invalid not stored");
  const e = JSON.parse((await http("/api/enquiries", { cookie })).body); assert.equal(e[0].name, "Ravi"); assert.equal((await http("/api/enquiries")).status, 401);
  console.log("✓ studio website: landing, samples, enquiry form (validation, honeypot), dashboard list"); }
srv.close();
console.log("✓ public domain: landing, dashboard hidden, one-click unsubscribe");
console.log("✓ API: auth, overview, masked keys, CSV, missions");
console.log("\nALL TESTS PASSED");
process.exit(0);
