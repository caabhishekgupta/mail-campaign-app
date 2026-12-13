// Outreach agent: enrol leads into APPROVED campaigns, write personalised emails with AI,
// send within warm-up caps and the IST send window, follow up in-thread, stop on bad signals.
import { db, getSetting, setSetting, istDay, log } from "../db.js";
import { runAI, parseJSON, budgetLeft } from "../ai.js";
import { verifyLead } from "../verify.js";
import { createDemo, demoUrl, pitchEmail, BRAND, PRICE, PHONES } from "./webDemo.js";
import { sendMail, mailboxCapacity, inSendWindow, notifyOwner } from "../mailer.js";

const PER_TICK_PER_MAILBOX = 2;      // spread sends across the day
const RECONTACT_DAYS = 90;

const WRITER_SYSTEM = `You write short, personal B2B cold emails for CA Abhishek Gupta (Mumbai chartered accountant, 13+ years; ConsultGuruji Advisory) and his team.
Rules:
- Plain text only. 60-120 words for the first email, 30-60 for follow-ups. No markdown, no emojis, no links except the one CTA if given.
- Open with one specific, true observation about THEIR business taken only from the facts provided (never invent facts, numbers, clients or results).
- One clear, low-friction ask (a reply, a 10-minute call). No pressure, no fake urgency, no "Re:" tricks, no ALL CAPS.
- Sound like a real professional writing one email, not marketing copy. Avoid: delve, leverage, seamless, robust, game-changer, "I hope this email finds you well", "it's not X, it's Y".
- Do NOT add a signature or unsubscribe line (added automatically).
Return ONLY JSON: {"subject":"<max 7 words, lowercase ok, no clickbait>","body":"<email text; use \\n for new lines; never put a double-quote character inside values, use single quotes>"}`;

// Salvage a plain-text or half-JSON email: "Subject: ..." line (or "subject":"...") + body.
export function plainEmail(text) {
  let t = String(text || "").replace(/```(?:json)?/gi, "").trim();
  const js = t.match(/"subject"\s*:\s*"([^"]{1,120})"[\s\S]*?"body"\s*:\s*"([\s\S]{20,})/);
  if (js) return { subject: js[1], body: js[2].replace(/"\s*}?\s*$/, "").replace(/\\n/g, "\n").trim() };
  const m = t.match(/^\s*subject\s*:\s*(.+)$/im);
  let body = m ? t.slice(t.indexOf(m[0]) + m[0].length) : t;
  body = body.replace(/^\s*body\s*:\s*/i, "").trim();
  if (body.split(/\s+/).length < 20 || /^[\[{]/.test(body)) return null;
  return { subject: m ? m[1].trim() : "", body };
}

function gaps(c) { return String(c.step_gaps || "0,3,7").split(",").map((x) => Math.max(0, Number(x) || 0)); }

export async function writeEmail(campaign, lead, step, prevSubject) {
  const facts = { company: lead.company, website: lead.website, city: lead.city, country: lead.country, category: lead.category, why_we_think_they_fit: lead.ai_notes };
  const prompt = `Campaign offer / brief: ${campaign.offer}
Call to action: ${campaign.cta || "ask them to reply"}
Language: ${campaign.language || "English"} (use Hinglish only if asked)
This is email ${step + 1} of ${gaps(campaign).length} ${step === 0 ? "(first contact)" : `(follow-up; previous subject was "${prevSubject}" — keep it short, add one new useful point, don't repeat)`}.
Facts about the recipient's business (use only these): ${JSON.stringify(facts)}`;
  const r = await runAI({ agent: "outreach-writer", system: WRITER_SYSTEM, prompt: prompt + "\n\nOutput the JSON object only.", maxTokens: 1500 });
  let j;
  try { j = parseJSON(r.text); }
  catch (err) {
    if (!/no JSON|incomplete/i.test(err.message)) throw err;
    j = plainEmail(r.text);   // model wrote the email as plain text — salvage it instead of paying again
    if (!j) { log("outreach", `Writer reply not usable: ${String(r.text).replace(/\s+/g, " ").slice(0, 200)}`, "warn"); throw err; }
  }
  if (!j.body || j.body.length < 20) throw new Error("Writer returned empty email");
  return { subject: String(j.subject || prevSubject || "quick question").slice(0, 90), body: String(j.body).trim() };
}

// What the owner actually sells, per lead type — grounding for campaign suggestions.
const OFFER_CONTEXT = {
  ca_client: "CA Abhishek Gupta (Mumbai, 13+ years; ConsultGuruji Advisory): GST registration & returns, accounting/bookkeeping, income tax & TDS, ROC/MCA annual filings, company/LLP compliance, audits, notices & litigation support, startup/SME advisory, virtual CFO. Targets: newly incorporated companies (MCA), MSMEs, startups.",
  web_pitch: "FileConsult Web Studio (fileconsult.store) — never mention ConsultGuruji or any CA. Modern, mobile-friendly business websites. We already made a sample homepage for this business (link given). Price: Rs 4,999 fixed, including .in/.com domain and hosting for 1 year. No advance: payment only after the website is live and the client is happy. Contact: call/WhatsApp 8839635379, 9324776120. Avoid spammy words (free, offer, guarantee, !!).",
  software: "AI Accounts by ConsultGuruji: simple AI-powered GST billing and accounting software for Indian traders, retailers, distributors and accountants (GST returns help, ledgers, reports). Offer: free demo / trial.",
  partner: "CA Abhishek Gupta's team in Mumbai offers white-label work-sharing to accounting/CPA/tax firms abroad (UAE, UK, USA, Canada, Australia, Singapore) and in India: bookkeeping, payroll, tax-return preparation, financial statements, overflow support during busy season, at Indian cost with CA review.",
  affiliate: "Partner/affiliate offers relevant to small businesses, sent only to people who opted in, with clear disclosure.",
};

/** AI suggestions for a new campaign: 3 options (name, offer brief, CTA, gaps, daily). */
export async function suggestCampaign({ segment, name, hint, language }) {
  const ctx = OFFER_CONTEXT[segment] || OFFER_CONTEXT.ca_client;
  const prompt = `Lead type: ${segment}
What we sell for this lead type: ${ctx}
Owner's rough idea / keywords (may be very short like "mca"): ${[name, hint].filter(Boolean).join(" | ") || "(none)"}
Email language: ${language || "English"}

Write 3 DIFFERENT campaign options (keep each offer under 110 words; NEVER put a double-quote character inside any value - use single quotes instead; no line breaks inside values) (different angle each: e.g. compliance deadline, cost/time saving, free audit/sample/demo). Each option:
- name: short internal campaign name
- offer: a 60-110 word brief for the AI email writer — who exactly we target, the specific problem they have, what we offer, why us (only true facts from above; no invented numbers, prices, client names or guarantees), tone
- cta: one low-friction call to action (reply / 15-min call / free sample or demo); use placeholder "+91 XXXXXXXXXX" if a phone number is needed
- step_gaps: like "0,3,7"
- daily_new: suggested new people per day during warm-up (10-25)
Return ONLY JSON: {"options":[{"name":"","offer":"","cta":"","step_gaps":"","daily_new":15}]}`;
  const r = await runAI({ agent: "campaign-planner", system: "You are a B2B marketing strategist for an Indian chartered accountant's firm. Be specific, honest and practical. Return only JSON.", prompt, maxTokens: 4000 });
  const j = parseJSON(r.text);
  const opts = (Array.isArray(j) ? j : j.options || []).filter((o) => o && o.offer).slice(0, 3).map((o) => ({
    name: String(o.name || name || "Campaign").slice(0, 80), offer: String(o.offer).trim(), cta: String(o.cta || "").trim(),
    step_gaps: /^\d+(,\d+){0,4}$/.test(String(o.step_gaps || "")) ? o.step_gaps : "0,3,7", daily_new: Math.min(25, Math.max(5, Number(o.daily_new) || 15)),
  }));
  if (!opts.length) throw new Error("AI could not suggest — try adding a few words in the name box");
  return opts;
}

/** Website pitch = template mode (no AI needed): demo site per lead + fixed pitch / follow-ups. */
export async function webPitchMail(lead, step, mb) {
  const r = await createDemo({ name: lead.company, category: lead.category, city: lead.city, phone: lead.phone }, { leadId: lead.id });
  if (r.skipped) throw Object.assign(new Error("web pitch skip: " + r.skipped), { skipLead: true });
  const url = demoUrl(r.demo.token, mb?.email);
  if (step === 0) return pitchEmail(r.demo, url);
  const body = step === 1
    ? `Hello,\n\nJust checking if you got a chance to look at the sample website I made for ${r.demo.name}:\n\n${url}\n\nIf you want any change in colours, text or sections, tell me and I will update it. It is Rs ${PRICE()} fixed with domain and 1 year hosting, and you pay only after it is live.\n\nCall / WhatsApp: ${PHONES()}\n\nThanks,\n${BRAND()}`
    : `Hello,\n\nThis is my last note about the sample website for ${r.demo.name}. The sample link stays open for a few more days:\n\n${url}\n\nIf it is useful, reply here or call / WhatsApp ${PHONES()}. If not, no problem and I will not write again.\n\nThanks,\n${BRAND()}`;
  return { subject: `${r.demo.name} - website design`, body };
}

/** AI sample emails for owner approval (3 real leads from the segment). */
export async function makeSamples(campaignId) {
  const c = db.prepare("SELECT * FROM campaigns WHERE id=?").get(campaignId);
  const leads = eligibleLeads(c, 3);
  const out = [];
  const smb = db.prepare("SELECT * FROM mailboxes WHERE active=1 AND purpose=?").get(c.segment);
  for (const l of leads) { const e = c.segment === "web_pitch" ? await webPitchMail(l, 0, smb) : await writeEmail(c, l, 0); out.push({ to: l.email, company: l.company, ...e }); }
  db.prepare("UPDATE campaigns SET samples=? WHERE id=?").run(JSON.stringify(out), campaignId);
  return out;
}

// Website pitch is for small local businesses only (shops, clinics, salons...), never big companies.
const WEB_LOCAL = /dent|clinic|doctor|hospital|physio|ayurved|homeo|salon|beauty|spa\b|parlou?r|restaurant|cafe|bakery|sweet|caterer|gym|fitness|yoga|coach|tuition|tutor|academy|school|institute|classes|boutique|jewel|optical|pharmacy|chemist|garage|car service|photograph|florist|tailor|interior|real ?estate|property|travel agen|tours|hotel|lodge|lawyer|advocate|architect|pet |veterin|laundry|printing|event|decorat|furniture|store|shop|kirana|studio/i;
const WEB_BIG = /\b(ltd|limited|pvt|private|industr|export|manufactur|corporation|corp|group|llp|inc|enterprises? ltd|mills?|plc)\b/i;
// Free mailbox providers: many small shops/clinics have no website and use these. For the website pitch they are the best leads.
export const FREE_MAIL = /^(gmail|googlemail|yahoo|ymail|rediffmail|rediff|hotmail|outlook|live|msn|icloud|me|aol|proton|protonmail|zoho)\.(com|co\.in|in|me)$/i;
export const isFreeMail = (l) => l.email_type === "personal" || FREE_MAIL.test(String(l.domain || String(l.email || "").split("@")[1] || ""));
const domainKey = (l) => (isFreeMail(l) ? String(l.email).toLowerCase() : l.domain);
export const isLocalBiz = (l) => WEB_LOCAL.test(l.category || "") && !WEB_BIG.test(`${l.category || ""} ${l.company || ""}`);
// Not buyers of a Rs 4,999 website: CA/legal/tax firms, IT/software/tech companies, factories, big companies (they already have sites or in-house teams).
export const WEB_EXCLUDE = /\b(ca|cs|cma|it)\b|chartered|account|audit|tax|gst|legal|\blaw|lawyer|advocate|attorney|insolvenc|\bibc\b|trademark|patent|\bipr?\b|company secretar|consult|software|technolog|\btech\b|tech\b|techno|infotech|infosys|systems?\b|solutions?\b|digital|\bweb|\bapps?\b|saas|\bcrm\b|\berp\b|developer|marketing agenc|manufactur|industr|export|import|engineer|chemical|pharmaceut|plastic|polymer|steel|metal|forging|bank|financ|insurance|logistic|\b(ltd|limited|pvt|private|llp|corporation|corp|group|inc|plc)\b/i;
// Listing/social pages are not the business's own website.
const DIRECTORY = /justdial|indiamart|sulekha|tradeindia|exportersindia|facebook|instagram|google|goo\.gl|g\.page|maps|linkedin|wellfound|youtube|wa\.me|whatsapp|practo|lybrate|zomato|swiggy|magicpin|yelp|urbanclap|urbancompany|clinicspots|asklaila|nearbuy|housing\.com|99acres|magicbricks|linktr\.ee|ueniweb|wixsite|business\.site|godaddysites|weebly|blogspot|webnode|site123|jimdo|mydukaan|myshopify|business\.page/i;   // free builder pages count as no proper website
export const hasOwnSite = (l) => !!l.website && !DIRECTORY.test(String(l.website));
/** Website pitch only goes to small businesses that look like they have no website of their own. */
export const isWebTarget = (l) => {
  if (WEB_EXCLUDE.test(`${l.category || ""} ${l.company || ""}`)) return false;
  if (hasOwnSite(l)) return false;
  return isFreeMail(l) || isLocalBiz(l);   // free-mail address (gmail etc.), or a clearly local shop/clinic/salon type
};
function eligibleLeads(c, limit) {
  if (c.segment === "web_pitch") {
    // Only no-website small businesses. Free-mail ones first, then local shops/clinics with their own mail domain.
    const seen = new Set(); const rank = (l) => (isFreeMail(l) ? 0 : 1);
    return eligibleLeadsRaw(c, 40000).filter((l) => { if (!isWebTarget(l)) return false; const k = String(l.company).toLowerCase().trim(); if (seen.has(k)) return false; seen.add(k); return true; })
      .sort((a, b) => rank(a) - rank(b) || a.id - b.id).slice(0, limit);
  }
  return eligibleLeadsRaw(c, limit);
}
/** Stop pitch enrollments for leads that are no longer targets (CA/IT/big firms, has own site). Returns count. */
export function pruneWebPitch() {
  let n = 0;
  for (const r of db.prepare("SELECT l.*, e.id AS eid FROM enrollments e JOIN campaigns c ON c.id=e.campaign_id JOIN leads l ON l.id=e.lead_id WHERE c.segment='web_pitch' AND e.state='active'").all()) {
    if (!isWebTarget(r)) { db.prepare("UPDATE enrollments SET state='stopped' WHERE id=?").run(r.eid); n++; }
  }
  if (n) log("outreach", `Website pitch: stopped ${n} enrollment(s) for non-target leads (CA/IT/big firms or already have a website)`);
  return n;
}
function eligibleLeadsRaw(c, limit) {
  return db.prepare(`SELECT l.* FROM leads l
    WHERE (l.segment=? OR ?='web_pitch') AND l.status='verified' AND l.mx_ok=1 AND l.email_type IN ('business','role'${c.segment === "web_pitch" ? ",'personal'" : ""})
      AND NOT EXISTS (SELECT 1 FROM suppression s WHERE s.email=l.email)
      ${c.segment === "web_pitch" ? "AND l.company IS NOT NULL AND length(trim(l.company)) BETWEEN 3 AND 80 AND (l.country IS NULL OR l.country LIKE '%India%')" : ""}
      AND NOT EXISTS (SELECT 1 FROM enrollments e WHERE e.lead_id=l.id AND (e.state='active' OR e.created_at > datetime('now', ?)))
      AND (l.email_type='personal' OR NOT EXISTS (SELECT 1 FROM leads l2 JOIN enrollments e2 ON e2.lead_id=l2.id WHERE l2.domain=l.domain AND e2.state='active'))
    ORDER BY COALESCE(l.score,5) DESC, l.id ASC LIMIT ?`).all(c.segment, c.segment, `-${RECONTACT_DAYS} days`, limit);
}

function pickMailbox(purpose) {
  const boxes = db.prepare("SELECT * FROM mailboxes WHERE active=1 AND purpose=?").all(purpose);
  return boxes.map((b) => ({ b, cap: mailboxCapacity(b) })).filter((x) => x.cap.left > 0).sort((a, b) => b.cap.left - a.cap.left)[0]?.b || null;
}

/** Enrol today's quota of new leads into each approved campaign (one company domain at a time). */
export function enrollNew() {
  let total = 0;
  for (const c of db.prepare("SELECT * FROM campaigns WHERE status='approved'").all()) {
    const today = db.prepare("SELECT COUNT(*) n FROM enrollments WHERE campaign_id=? AND substr(created_at,1,10)=? AND NOT (state='stopped' AND step_done=0)").get(c.id, istDay()).n;
    const boxes = db.prepare("SELECT * FROM mailboxes WHERE active=1 AND purpose=?").all(c.segment);
    if (!boxes.length) continue;
    // never enrol more new people in a day than the mailboxes may send today (warm-up aware)
    const capToday = boxes.reduce((n, b) => n + mailboxCapacity(b).allowed, 0);
    const room = Math.min(c.daily_new, capToday) - today; if (room <= 0) continue;
    const seenDomains = new Set();
    for (const l of eligibleLeads(c, room * 2)) {
      const dk = domainKey(l); if (seenDomains.has(dk)) continue; seenDomains.add(dk);   // one per company domain; each free-mail address is its own business
      const mb = boxes[(l.id + c.id) % boxes.length];
      const r = db.prepare("INSERT OR IGNORE INTO enrollments(lead_id,campaign_id,mailbox_id,next_at) VALUES(?,?,?,datetime('now'))").run(l.id, c.id, mb.id);
      total += r.changes; if (seenDomains.size >= room) break;
    }
  }
  return total;
}

/** Bounce-rate guard: pause a campaign if hard bounces > 2% of the last 7 days' sends (min 50 sends). */
export async function guardCampaigns() {
  for (const c of db.prepare("SELECT * FROM campaigns WHERE status='approved'").all()) {
    const s = db.prepare(`SELECT SUM(status IN ('sent','bounced')) sent, SUM(status='bounced') bounced FROM outreach WHERE campaign_id=? AND sent_at > datetime('now','-7 days') AND sent_at >= COALESCE(?, '2000-01-01')`).get(c.id, c.approved_at);   // only sends since the owner's last approval/resume
    const unsub = db.prepare(`SELECT COUNT(*) n FROM replies r JOIN enrollments e ON e.id=r.enrollment_id WHERE e.campaign_id=? AND r.category IN ('unsubscribe','angry') AND r.received_at > datetime('now','-7 days')`).get(c.id).n;
    // Auto-ramp for website pitch: once a day, if bounces since approval are healthy (<2% on 100+ sends), add 100/day up to 1,000.
    if (c.segment === "web_pitch" && getSetting("ramp_day_" + c.id) !== istDay()) {
      setSetting("ramp_day_" + c.id, istDay());
      if ((s.sent || 0) >= 100 && s.bounced / s.sent < 0.02 && c.daily_new < 1000) {
        const nd = Math.min(1000, c.daily_new + 100); db.prepare("UPDATE campaigns SET daily_new=? WHERE id=?").run(nd, c.id);
        log("outreach", `Campaign "${c.name}": bounce ${(100 * s.bounced / s.sent).toFixed(1)}% is healthy → daily volume raised to ${nd}`);
      }
    }
    let reason = null;
    const bounceGuard = getSetting("bounce_guard", "1") !== "0";   // owner can switch the bounce auto-pause off in Settings
    if (bounceGuard && (s.sent || 0) >= 50 && s.bounced / s.sent > 0.02) reason = `Bounce rate ${(100 * s.bounced / s.sent).toFixed(1)}% > 2%`;
    else if (!bounceGuard && (s.sent || 0) >= 50 && s.bounced / s.sent > 0.05 && getSetting("bounce_warn_" + c.id) !== istDay()) {
      setSetting("bounce_warn_" + c.id, istDay());   // guard is off: no pause, one information alert a day
      log("outreach", `Campaign "${c.name}": bounce ${(100 * s.bounced / s.sent).toFixed(1)}% (auto-pause is OFF, campaign keeps running)`, "warn");
      await notifyOwner(`Info: ${c.name} bounce rate is ${(100 * s.bounced / s.sent).toFixed(1)}%. Auto-pause is off, so the campaign keeps running.`);
    }
    if (reason) {} else if ((s.sent || 0) >= 50 && unsub / s.sent > 0.02) reason = `Unsubscribe/angry replies ${(100 * unsub / s.sent).toFixed(1)}% > 2%`;
    if (reason) {
      db.prepare("UPDATE campaigns SET status='paused', paused_reason=? WHERE id=?").run(reason, c.id);
      log("outreach", `Campaign "${c.name}" auto-paused: ${reason}`, "warn");
      await notifyOwner(`⚠️ Campaign paused: ${c.name}\n${reason}\nCheck list quality before resuming.`);
    }
  }
}

/** Send due emails. Returns count sent. */
export async function sendDue() {
  if (!inSendWindow()) return 0;
  let sent = 0; const aiOk = budgetLeft() > 0;   // no AI budget → only template (web_pitch) campaigns send
  for (const mb of db.prepare("SELECT * FROM mailboxes WHERE active=1").all()) {
    let quota = Math.min(PER_TICK_PER_MAILBOX, mailboxCapacity(mb).left);
    if (quota <= 0) continue;
    const due = db.prepare(`SELECT e.*, c.status cstatus FROM enrollments e JOIN campaigns c ON c.id=e.campaign_id
      WHERE e.mailbox_id=? AND e.state='active' AND e.next_at <= datetime('now') AND c.status='approved' ${aiOk ? "" : "AND c.segment='web_pitch'"} ORDER BY e.step_done DESC, e.next_at ASC LIMIT ?`).all(mb.id, quota);
    for (const e of due) {
      const lead = db.prepare("SELECT * FROM leads WHERE id=?").get(e.lead_id);
      const c = db.prepare("SELECT * FROM campaigns WHERE id=?").get(e.campaign_id);
      if (!lead || db.prepare("SELECT 1 FROM suppression WHERE email=?").get(lead.email) || ["unsubscribed", "do_not_contact", "invalid"].includes(lead.status)) {
        db.prepare("UPDATE enrollments SET state='stopped' WHERE id=?").run(e.id); continue;
      }
      const step = e.step_done; const g = gaps(c);
      if (step === 0) {   // check the address with the recipient's server before the very first email
        const v = await verifyLead(lead, mb.email);
        if (v === "invalid") { db.prepare("UPDATE enrollments SET state='stopped' WHERE id=?").run(e.id); continue; }
        // Strict mode (default on): a catch-all server accepts every address at RCPT time and bounces later,
        // so only addresses the server positively confirmed ("ok") get a first email.
        if (v === "catch_all" && getSetting("verify_strict") !== "0") { db.prepare("UPDATE enrollments SET state='stopped' WHERE id=?").run(e.id); continue; }
        if (v === "unknown" || v === "blocked") {
          const tries = db.prepare("SELECT verify_tries t FROM leads WHERE id=?").get(lead.id).t || 0;
          if (tries >= 3) db.prepare("UPDATE enrollments SET state='stopped' WHERE id=?").run(e.id);
          else db.prepare("UPDATE enrollments SET next_at=datetime('now','+6 hours') WHERE id=?").run(e.id);
          continue;
        }
      }
      try {
        const mail = c.segment === "web_pitch" ? await webPitchMail(lead, step, mb) : await writeEmail(c, lead, step, e.first_subject);
        const subject = step === 0 ? mail.subject : `Re: ${e.first_subject}`;
        const msgId = await sendMail(mb, { to: lead.email, subject, text: mail.body, leadId: lead.id,
          inReplyTo: step ? e.last_message_id : undefined, references: step ? [e.first_message_id, e.last_message_id].filter(Boolean).join(" ") : undefined });
        db.prepare("INSERT INTO outreach(enrollment_id,lead_id,campaign_id,mailbox_id,step,subject,body,message_id,status) VALUES(?,?,?,?,?,?,?,?, 'sent')")
          .run(e.id, lead.id, c.id, mb.id, step, subject, mail.body, msgId);
        const nextStep = step + 1; const done = nextStep >= g.length;
        db.prepare(`UPDATE enrollments SET step_done=?, state=?, next_at=datetime('now', ?), last_message_id=?, first_message_id=COALESCE(first_message_id, ?), first_subject=COALESCE(first_subject, ?) WHERE id=?`)
          .run(nextStep, done ? "done" : "active", `+${done ? 0 : g[nextStep]} days`, msgId, msgId, subject, e.id);
        if (step === 0) db.prepare("UPDATE leads SET status='contacted', updated_at=datetime('now') WHERE id=? AND status='verified'").run(lead.id);
        db.prepare("UPDATE mailboxes SET last_error=NULL WHERE id=?").run(mb.id);
        sent++;
      } catch (err) {
        if (err.skipLead) { db.prepare("UPDATE enrollments SET state='stopped' WHERE id=?").run(e.id); continue; }
        db.prepare("INSERT INTO outreach(enrollment_id,lead_id,campaign_id,mailbox_id,step,status,error) VALUES(?,?,?,?,?, 'failed', ?)").run(e.id, e.lead_id, e.campaign_id, mb.id, step, String(err.message).slice(0, 300));
        db.prepare("UPDATE mailboxes SET last_error=? WHERE id=?").run(String(err.message).slice(0, 300), mb.id);
        log("outreach", `Send failed (${mb.email} → lead ${e.lead_id}): ${err.message}`, "error");
        // Writer keeps failing for this lead → skip it so the mailbox moves on (no endless paid retries).
        const fails = db.prepare("SELECT COUNT(*) n FROM outreach WHERE enrollment_id=? AND status='failed'").get(e.id).n;
        if (fails >= 2 && /no JSON|incomplete|empty email/i.test(err.message)) {
          db.prepare("UPDATE enrollments SET state='stopped' WHERE id=?").run(e.id);
          log("outreach", `Lead ${e.lead_id} skipped after ${fails} failed writes`, "warn"); continue;
        }
        if (/BudgetExceeded|budget|No active/i.test(err.message) || err.constructor?.name === "BudgetExceeded") return sent;
        break; // try this mailbox again next tick
      }
      await new Promise((r) => setTimeout(r, globalThis.__TEST_TRANSPORT__ ? 0 : 4000 + Math.random() * 6000));
    }
  }
  if (sent) log("outreach", `Sent ${sent} email(s)`);
  return sent;
}

export async function outreachTick() {
  await guardCampaigns();
  if (getSetting("web_prune_day") !== istDay()) { setSetting("web_prune_day", istDay()); pruneWebPitch(); }   // once a day: drop non-target pitch leads
  const enrolled = enrollNew();
  if (enrolled) log("outreach", `Enrolled ${enrolled} new lead(s) into approved campaigns`);
  return sendDue();
}

if (getSetting("mig_free_paused_web") !== "1") {
  const n = db.prepare("DELETE FROM enrollments WHERE step_done=0 AND state='active' AND campaign_id IN (SELECT id FROM campaigns WHERE segment='web_pitch' AND status='paused')").run().changes;
  setSetting("mig_free_paused_web", "1"); if (n) log("outreach", `Freed ${n} never-contacted leads from paused website campaigns`);
}
