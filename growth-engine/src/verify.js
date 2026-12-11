// Address check before the first email: ask the recipient's own mail server whether the mailbox exists
// (SMTP RCPT probe, no message is sent). Results: ok | catch_all | invalid | unknown.
import net from "node:net";
import dns from "node:dns/promises";
import crypto from "node:crypto";
import { db, log } from "./db.js";

for (const col of ["verify_status TEXT", "verify_at TEXT", "verify_tries INTEGER DEFAULT 0", "verify_note TEXT"]) {
  try { db.exec(`ALTER TABLE leads ADD COLUMN ${col}`); } catch {}
}
const HELO = process.env.MAIL_HELO || "mail.taxguruji.cloud";

function smtpProbe(host, from, rcpts, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ host, port: 25 }); const codes = []; let buf = "", step = 0, done = false;
    const cmds = [`EHLO ${HELO}`, `MAIL FROM:<${from}>`, ...rcpts.map((r) => `RCPT TO:<${r}>`), "QUIT"];
    const finish = (err) => { if (done) return; done = true; try { sock.destroy(); } catch {} resolve({ codes, err }); };
    sock.setTimeout(timeoutMs, () => finish("timeout")); sock.on("error", (e) => finish(e.code || e.message)); sock.on("close", () => finish(null));
    sock.on("data", (d) => {
      buf += d.toString("latin1"); let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, ""); buf = buf.slice(i + 1);
        if (!/^\d{3} /.test(line)) continue;                       // wait for the last line of a multi-line reply
        codes.push({ code: +line.slice(0, 3), text: line.slice(4, 160) });
        if (step === 0 && codes[0].code !== 220) return finish("greeting " + codes[0].code);
        if (step >= cmds.length) return finish(null);
        sock.write(cmds[step++] + "\r\n");
      }
    });
  });
}

/** Classify one address. Never throws. */
export async function verifyEmail(email, from = "web1@fileconsult.store") {
  if (globalThis.__VERIFY__) return globalThis.__VERIFY__(email);
  if (process.env.NODE_ENV === "test") return { status: "ok", note: "test" };
  const domain = String(email).split("@")[1];
  let mx = [];
  try { mx = (await dns.resolveMx(domain)).sort((a, b) => a.priority - b.priority).map((m) => m.exchange).filter(Boolean); }
  catch (e) { if (/ENOTFOUND|ENODATA/.test(e.code)) return { status: "invalid", note: "no mail server for domain" }; return { status: "unknown", note: "dns " + e.code }; }
  if (!mx.length) return { status: "invalid", note: "no MX" };
  const fake = `zz-${crypto.randomBytes(5).toString("hex")}@${domain}`;
  const r = await smtpProbe(mx[0], from, [email, fake]);
  // codes: [220 greeting, EHLO, MAIL FROM, RCPT real, RCPT fake]
  const real = r.codes[3], fk = r.codes[4];
  if (!real) return { status: "unknown", note: (r.err || "no answer") + " " + (r.codes.at(-1)?.text || "").slice(0, 80) };
  if (real.code >= 500) {
    // refused because of US (reputation / policy), not because the mailbox is missing → not the address's fault
    if (/spam|block|blacklist|reputation|abus|rbl|listed|policy|denied access|not allowed|poor/i.test(real.text) && !/relay|user|mailbox|recipient|exist/i.test(real.text)) return { status: "blocked", note: real.text.slice(0, 120) };
    return { status: "invalid", note: `${real.code} ${real.text}`.slice(0, 120) };
  }
  if (real.code >= 400) return { status: "unknown", note: `${real.code} ${real.text}`.slice(0, 120) };
  if (fk && fk.code < 300) return { status: "catch_all", note: "server accepts any address" };
  return { status: "ok", note: "" };
}

/** Verify a lead (cached 30 days) and store the result. Returns the status. */
export async function verifyLead(lead, from) {
  if (lead.verify_status && ["ok", "catch_all", "invalid"].includes(lead.verify_status) && lead.verify_at && Date.now() - new Date(lead.verify_at + "Z").getTime() < 30 * 864e5) return lead.verify_status;
  const r = await verifyEmail(lead.email, from);
  db.prepare("UPDATE leads SET verify_status=?, verify_note=?, verify_at=datetime('now'), verify_tries=COALESCE(verify_tries,0)+1 WHERE id=?").run(r.status, r.note || null, lead.id);
  if (r.status === "invalid") { db.prepare("UPDATE leads SET status='invalid', updated_at=datetime('now') WHERE id=?").run(lead.id); log("verify", `Bad address skipped: ${lead.email.replace(/^[^@]*/, "…")} (${r.note})`); }
  return r.status;
}
