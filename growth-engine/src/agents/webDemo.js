// Web Demo agent: builds a free sample homepage for a business (from its public Google Business Profile details)
// so FileConsult Web Studio (fileconsult.store) can pitch "we can make a website like this — ₹4,999 fixed".
// Rules: no Google photos reused, clear "sample — not official" banner, noindex, private token link,
// auto-expiry, one-click removal (removed businesses are never demoed again).
import crypto from "node:crypto";
import { db, getSetting, setSetting, log, publicBase } from "../db.js";
import { runAI, parseJSON } from "../ai.js";

db.exec(`
CREATE TABLE IF NOT EXISTS demos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT UNIQUE NOT NULL,
  lead_id INTEGER,
  place_id TEXT,
  biz_key TEXT,                      -- normalised name|city, to avoid duplicates
  name TEXT NOT NULL, category TEXT, theme TEXT,
  address TEXT, city TEXT, phone TEXT, hours TEXT, maps_url TEXT, rating REAL, rating_count INTEGER,
  content TEXT,                      -- AI JSON
  ai_used INTEGER DEFAULT 0,
  status TEXT DEFAULT 'active',      -- active | removed | expired
  views INTEGER DEFAULT 0, last_view TEXT, interested_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  expires_at TEXT
);
CREATE INDEX IF NOT EXISTS demos_place ON demos(place_id);
CREATE INDEX IF NOT EXISTS demos_bizkey ON demos(biz_key);
`);

export const DEMO_DAYS = 30;
export const BRAND = () => getSetting("web_brand", "FileConsult Web Studio");
export const PRICE = () => getSetting("web_price", "4,999");
export const PHONES = () => getSetting("web_phones", "8839635379, 9324776120");
// one-time migration: website services are sold only under the fileconsult.store brand
if (getSetting("web_brand_v") !== "2") {
  setSetting("web_brand", "FileConsult Web Studio"); setSetting("web_price", "4,999"); setSetting("web_phones", "8839635379, 9324776120");
  db.prepare("DELETE FROM settings WHERE key='web_offer_text'").run();
  db.prepare("UPDATE mailboxes SET from_name='FileConsult Web Studio' WHERE purpose='web_pitch'").run();
  setSetting("web_brand_v", "2");
}
export const OFFER = () => getSetting("web_offer_text", `₹${PRICE()} fixed — website with .in/.com domain + hosting for 1 year included. No advance: pay only after your website is live and you are happy`);

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const clip = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
export const bizKey = (name, city) => `${clip(name, 120).toLowerCase().replace(/[^a-z0-9ऀ-ॿ]+/g, "")}|${clip(city, 60).toLowerCase().replace(/[^a-z]+/g, "")}`;

// ---------- themes by category ----------
const THEMES = [
  { key: "dental", re: /dent|orthodont/i, color: "#0e7490", accent: "#22d3ee", icon: "tooth", label: "Dental Clinic",
    services: ["Teeth Cleaning", "Root Canal Treatment", "Dental Implants", "Braces & Aligners", "Teeth Whitening", "Kids Dentistry"] },
  { key: "clinic", re: /clinic|doctor|hospital|physio|medical|health|diagnos|pathology|ayurved|homeo|skin|derma|eye|ent\b|gyn|pediatr|child/i, color: "#0f766e", accent: "#5eead4", icon: "cross", label: "Clinic",
    services: ["General Consultation", "Health Check-ups", "Diagnostics", "Follow-up Care", "Preventive Care", "Online Appointment"] },
  { key: "salon", re: /salon|beauty|spa|parlou?r|hair|barber|makeup|nail|bridal/i, color: "#be185d", accent: "#f9a8d4", icon: "spark", label: "Salon & Beauty",
    services: ["Haircut & Styling", "Hair Colour", "Facials & Skin Care", "Bridal Makeup", "Manicure & Pedicure", "Spa & Massage"] },
  { key: "food", re: /restaurant|cafe|café|food|bakery|sweet|caterer|catering|dhaba|hotel|bar\b|kitchen|pizza|biryani|tiffin|mess/i, color: "#b45309", accent: "#fcd34d", icon: "plate", label: "Restaurant",
    services: ["Dine-in", "Home Delivery", "Takeaway", "Party Orders", "Catering", "Chef's Specials"] },
  { key: "fitness", re: /gym|fitness|yoga|zumba|crossfit|martial|dance/i, color: "#b91c1c", accent: "#fca5a5", icon: "bolt", label: "Fitness",
    services: ["Personal Training", "Weight Loss Program", "Strength Training", "Yoga & Flexibility", "Diet Guidance", "Group Classes"] },
  { key: "education", re: /coach|tuition|tutor|class|academy|school|institute|training|education|preschool|learning/i, color: "#4338ca", accent: "#a5b4fc", icon: "book", label: "Coaching",
    services: ["Regular Batches", "Crash Courses", "Doubt Sessions", "Mock Tests", "Online Classes", "Personal Mentoring"] },
  { key: "professional", re: /\bca\b|chartered|account|tax|lawyer|advocate|legal|consult|insurance|financ|architect|interior|agency/i, color: "#1e3a8a", accent: "#93c5fd", icon: "brief", label: "Professional Services",
    services: ["Consultation", "Advisory", "Documentation", "Compliance Support", "Project Handling", "After-Service Support"] },
  { key: "realestate", re: /real ?estate|property|builder|broker|developer|construction|contractor/i, color: "#065f46", accent: "#6ee7b7", icon: "home", label: "Real Estate",
    services: ["Buy Property", "Sell Property", "Rentals", "Site Visits", "Home Loans Help", "Legal Paperwork"] },
  { key: "auto", re: /car|bike|auto|garage|motor|tyre|service cent|mechanic|vehicle/i, color: "#374151", accent: "#fbbf24", icon: "gear", label: "Auto Service",
    services: ["General Service", "Repairs", "Denting & Painting", "Tyres & Batteries", "Car Wash", "Pick-up & Drop"] },
  { key: "retail", re: /shop|store|mart|kirana|garment|boutique|jewel|electronic|mobile|furniture|hardware|optical|pharmacy|chemist|stationery|gift|textile|supermarket/i, color: "#7c2d12", accent: "#fdba74", icon: "bag", label: "Store",
    services: ["Wide Product Range", "Best Prices", "Home Delivery", "Bulk Orders", "Easy Exchange", "WhatsApp Orders"] },
];
const GENERIC = { key: "generic", color: "#0f172a", accent: "#38bdf8", icon: "star", label: "Business",
  services: ["Our Services", "Quality Work", "Fair Pricing", "Quick Response", "Trusted by Customers", "Customer Support"] };
export const themeFor = (category = "", name = "") => THEMES.find((t) => t.re.test(category)) || THEMES.find((t) => t.re.test(name)) || GENERIC;

const ICONS = {
  tooth: '<path d="M7 3c-2.2 0-4 1.8-4 4.3 0 2 .8 3.4 1.5 5.2.8 2.2 1 8.5 3 8.5 1.6 0 1.5-5 4.5-5s2.9 5 4.5 5c2 0 2.2-6.3 3-8.5.7-1.8 1.5-3.2 1.5-5.2C21 4.8 19.2 3 17 3c-2 0-3 1-5 1S9 3 7 3z"/>',
  cross: '<path d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z"/>',
  spark: '<path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z"/>',
  plate: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/>',
  bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
  book: '<path d="M4 4h7a2 2 0 012 2v14a2 2 0 00-2-2H4zM20 4h-7a2 2 0 00-2 2v14a2 2 0 012-2h7z"/>',
  brief: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V5h6v2"/>',
  home: '<path d="M3 11l9-8 9 8v10h-6v-6H9v6H3z"/>',
  gear: '<circle cx="12" cy="12" r="3.5"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4M5 5l3 3M16 16l3 3M19 5l-3 3M8 16l-3 3"/>',
  bag: '<path d="M5 8h14l-1 13H6zM9 8V6a3 3 0 016 0v2"/>',
  star: '<path d="M12 2l3 6.5 7 .8-5.2 4.8 1.4 7L12 17.8 5.8 21l1.4-7L2 9.3l7-.8z"/>',
};
const svg = (name, size = 28, fill = "currentColor") => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${fill}" stroke="none" aria-hidden="true">${ICONS[name] || ICONS.star}</svg>`;

// ---------- content ----------
const DEMO_SYSTEM = `You write website copy for small local businesses (mostly India). Write warm, simple, specific English a local customer understands.
Never invent facts: no fake awards, years, doctor degrees, prices, offers, client names or numbers. Use only the details given plus generic, true-for-any-good-business phrasing.
No double quotes inside any text value. Return ONLY JSON.`;

export function fallbackContent(b, t = themeFor(b.category, b.name)) {
  const city = clip(b.city, 40);
  return {
    headline: `${clip(b.name, 60)}`,
    subheadline: `${t.label === "Business" ? "Trusted local business" : `Trusted ${t.label.toLowerCase()}`}${city ? ` in ${city}` : ""} — visit us, call us or message on WhatsApp.`,
    about: `${clip(b.name, 80)} serves customers${city ? ` in and around ${city}` : ""} with care and honest service. Drop by, give us a call, or send a WhatsApp message and we will be happy to help.`,
    services: t.services.map((s, i) => ({ title: s, desc: ["Done with care by an experienced team.", "Clear pricing with no surprises.", "Book a slot on call or WhatsApp.", "Quality you can trust.", "Quick and comfortable service.", "Ask us for today's availability."][i % 6] })),
    why_us: ["Friendly, experienced team", "Convenient location", "Quick response on call & WhatsApp"],
    cta: t.key === "food" ? "Order / Reserve Now" : t.key === "retail" ? "Enquire on WhatsApp" : "Book an Appointment",
    seo_title: `${clip(b.name, 50)}${city ? ` | ${city}` : ""}`,
    seo_description: `${clip(b.name, 60)} — ${t.label}${city ? ` in ${city}` : ""}. Call or WhatsApp to enquire.`,
  };
}

function cleanContent(c, fb) {
  const s = (v, n, d) => clip(typeof v === "string" && v.trim() ? v : d, n);
  const services = (Array.isArray(c?.services) ? c.services : []).filter((x) => x && (x.title || typeof x === "string"))
    .slice(0, 6).map((x) => typeof x === "string" ? { title: clip(x, 50), desc: "" } : { title: clip(x.title, 50), desc: clip(x.desc, 140) });
  const why = (Array.isArray(c?.why_us) ? c.why_us : []).filter((x) => typeof x === "string" && x.trim()).slice(0, 4).map((x) => clip(x, 80));
  return {
    headline: s(c?.headline, 80, fb.headline), subheadline: s(c?.subheadline, 180, fb.subheadline), about: s(c?.about, 700, fb.about),
    services: services.length >= 3 ? services : fb.services, why_us: why.length >= 2 ? why : fb.why_us,
    cta: s(c?.cta, 30, fb.cta), seo_title: s(c?.seo_title, 70, fb.seo_title), seo_description: s(c?.seo_description, 160, fb.seo_description),
  };
}

export async function writeContent(b) {
  const t = themeFor(b.category, b.name); const fb = fallbackContent(b, t);
  const prompt = `Business details (from its public Google Business Profile):
Name: ${clip(b.name, 120)}
Category: ${clip(b.category, 80) || "unknown"}
Area/City: ${clip(b.address || b.city, 200) || "unknown"}
Opening hours: ${clip(b.hours, 300) || "unknown"}
${b.summary ? "Profile description: " + clip(b.summary, 400) : ""}

Write homepage copy. JSON:
{"headline":"<short, max 8 words, can be the business name + promise>","subheadline":"<1 sentence>","about":"<3-4 sentences, no invented facts>",
"services":[{"title":"<service typical for this category>","desc":"<1 short line>"}] (exactly 6),
"why_us":["<3 short generic-but-true reasons>"],"cta":"<button text, max 4 words>","seo_title":"<max 60 chars>","seo_description":"<max 155 chars>"}`;
  try {
    const r = await runAI({ agent: "web-demo", system: DEMO_SYSTEM, prompt, maxTokens: 1500 });
    return { content: cleanContent(parseJSON(r.text), fb), ai: 1 };
  } catch (e) {
    if (e?.constructor?.name === "BudgetExceeded" || e?.constructor?.name === "NoKeyAvailable") log("web-demo", `AI unavailable (${e.message}) — template copy used`, "warn");
    else log("web-demo", `AI copy failed for ${clip(b.name, 40)}: ${clip(e.message, 120)} — template copy used`, "warn");
    return { content: fb, ai: 0 };
  }
}

/** Was this business removed before (asked us not to)? */
export function isRemovedBiz({ place_id, name, city }) {
  return !!db.prepare("SELECT 1 FROM demos WHERE status='removed' AND ((place_id IS NOT NULL AND place_id=?) OR biz_key=?)").get(place_id || null, bizKey(name, city));
}
export function existingDemo({ place_id, name, city }) {
  return db.prepare("SELECT * FROM demos WHERE status='active' AND ((place_id IS NOT NULL AND place_id=?) OR biz_key=?) ORDER BY id DESC LIMIT 1").get(place_id || null, bizKey(name, city));
}

/**
 * Create (or reuse) a demo. b = {name, category, address, city, phone, hours, maps_url, rating, rating_count, place_id, summary}
 * Returns {demo, created, url} or {skipped:'removed'|'no_name'}.
 */
export async function createDemo(b, { leadId = null } = {}) {
  const name = clip(b.name, 120); if (!name) return { skipped: "no_name" };
  const city = clip(b.city || cityFromAddress(b.address), 60);
  const biz = { ...b, name, city };
  if (isRemovedBiz(biz)) return { skipped: "removed" };
  const ex = existingDemo(biz);
  if (ex) { if (leadId && !ex.lead_id) db.prepare("UPDATE demos SET lead_id=? WHERE id=?").run(leadId, ex.id); return { demo: ex, created: false, url: demoUrl(ex.token) }; }
  const t = themeFor(b.category, name);
  const { content, ai } = await writeContent(biz);
  const token = crypto.randomBytes(12).toString("base64url");
  const r = db.prepare(`INSERT INTO demos(token,lead_id,place_id,biz_key,name,category,theme,address,city,phone,hours,maps_url,rating,rating_count,content,ai_used,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now','+${DEMO_DAYS} days'))`).run(
    token, leadId, b.place_id || null, bizKey(name, city), name, clip(b.category, 80) || null, t.key, clip(b.address, 250) || null, city || null,
    clip(b.phone, 30) || null, clip(b.hours, 600) || null, safeUrl(b.maps_url), Number(b.rating) || null, Number(b.rating_count) || null, JSON.stringify(content), ai);
  const demo = db.prepare("SELECT * FROM demos WHERE id=?").get(r.lastInsertRowid);
  log("web-demo", `Demo ready: ${name}${city ? ", " + city : ""} (${t.key}${ai ? "" : ", template copy"})`);
  return { demo, created: true, url: demoUrl(token) };
}

export const demoUrl = (token, senderEmail) => `${publicBase(senderEmail)}/demo/${token}`;
function safeUrl(u) { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.toString() : null; } catch { return null; } }
export function cityFromAddress(a = "") {
  const parts = String(a).split(",").map((s) => s.trim()).filter(Boolean);
  // "..., Andheri West, Mumbai, Maharashtra 400053, India" → Mumbai
  const i = parts.findIndex((p) => /\d{6}/.test(p) || /^(maharashtra|gujarat|karnataka|delhi|tamil nadu|telangana|rajasthan|uttar pradesh|madhya pradesh|west bengal|kerala|punjab|haryana|goa|bihar|odisha|india)$/i.test(p));
  if (i > 0) return parts[i - 1].replace(/\d+/g, "").trim();
  return parts.length >= 2 ? parts[parts.length - 2].replace(/\d+/g, "").trim() : "";
}
const telDigits = (p) => { let d = String(p || "").replace(/\D/g, ""); if (d.length === 11 && d.startsWith("0")) d = d.slice(1); if (d.length === 10) d = "91" + d; return d.length >= 11 && d.length <= 13 ? d : ""; };

export function expireDemos() {
  const n = db.prepare("UPDATE demos SET status='expired', content=NULL WHERE status='active' AND expires_at < datetime('now')").run().changes;
  if (n) log("web-demo", `${n} demo(s) expired and wiped`);
  return n;
}

// ---------- page ----------
export function renderDemo(d, { preview = false } = {}) {
  const t = THEMES.find((x) => x.key === d.theme) || GENERIC;
  const c = JSON.parse(d.content || "{}");
  const tel = telDigits(d.phone);
  const wa = tel ? `https://wa.me/${tel}?text=${encodeURIComponent("Hi " + d.name + ", I saw your website.")}` : "";
  const hours = String(d.hours || "").split(/\s*\|\s*|\n/).filter(Boolean);
  const brand = esc(BRAND());
  const initials = esc(d.name.replace(/[^A-Za-zऀ-ॿ ]/g, "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "★");
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow,noarchive"><title>${esc(c.seo_title || d.name)} — sample design</title>
<meta name="description" content="${esc(c.seo_description || "")}">
<style>
:root{--c:${t.color};--a:${t.accent}}*{box-sizing:border-box}body{margin:0;font:16px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0f172a;background:#fff}
a{color:inherit}.wrap{max-width:1080px;margin:0 auto;padding:0 20px}
.sample{background:#fef3c7;color:#78350f;font-size:13.5px;padding:8px 0;border-bottom:1px solid #fcd34d;position:sticky;top:0;z-index:20}
.sample .wrap{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap}.sample b{color:#451a03}
.sample button{background:none;border:1px solid #b45309;color:#78350f;border-radius:6px;padding:3px 10px;font-size:12.5px;cursor:pointer}
nav{display:flex;align-items:center;justify-content:space-between;padding:16px 0}.logo{display:flex;align-items:center;gap:10px;font-weight:800;font-size:19px}
.mark{width:40px;height:40px;border-radius:10px;background:var(--c);color:#fff;display:grid;place-items:center;font-size:15px;letter-spacing:.5px}
.gal{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px}.ph{aspect-ratio:4/3;border-radius:14px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;color:#fff;font-weight:600;background:linear-gradient(135deg,var(--c),var(--a))}
.ph1,.ph4{background:linear-gradient(200deg,color-mix(in srgb,var(--c) 70%,#000),var(--c))}.ph2,.ph5{background:linear-gradient(320deg,var(--a),color-mix(in srgb,var(--c) 60%,#fff));color:#0f172a}.ph div{opacity:.85}
.note{color:#64748b;font-size:13.5px;margin-top:12px}.two{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:28px;align-items:start}
.form{display:grid;gap:10px}.form input,.form textarea{font:inherit;padding:12px 14px;border:1px solid #cbd5e1;border-radius:10px;background:#fff}iframe{width:100%;height:340px;border:0;border-radius:14px;background:#e2e8f0}
nav .links a{margin-left:18px;text-decoration:none;color:#334155;font-size:15px}@media(max-width:640px){nav .links{display:none}}
.hero{background:linear-gradient(135deg,var(--c),color-mix(in srgb,var(--c) 55%,#000));color:#fff;position:relative;overflow:hidden}
.hero .wrap{padding:72px 20px 80px;position:relative;z-index:1}.hero h1{font-size:clamp(30px,5vw,52px);line-height:1.1;margin:0 0 14px;max-width:760px}
.hero p{font-size:clamp(16px,2vw,20px);opacity:.92;max-width:640px;margin:0 0 28px}
.hero .deco{position:absolute;right:-60px;top:-40px;opacity:.12;color:var(--a)}
.btn{display:inline-flex;align-items:center;gap:8px;background:var(--a);color:#0f172a;font-weight:700;padding:13px 22px;border-radius:10px;text-decoration:none;border:0;font-size:16px;cursor:pointer;margin:0 10px 10px 0}
.btn.ghost{background:transparent;color:#fff;border:2px solid rgba(255,255,255,.7)}
section{padding:64px 0}h2{font-size:30px;margin:0 0 8px}.sub{color:#64748b;margin:0 0 32px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:18px}
.card{border:1px solid #e2e8f0;border-radius:14px;padding:22px;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.04)}
.card .ic{width:44px;height:44px;border-radius:12px;background:color-mix(in srgb,var(--c) 12%,#fff);color:var(--c);display:grid;place-items:center;margin-bottom:12px}
.card h3{margin:0 0 6px;font-size:18px}.card p{margin:0;color:#475569;font-size:15px}
.alt{background:#f8fafc}.why{display:flex;gap:14px;flex-wrap:wrap}.why div{flex:1 1 220px;background:#fff;border-left:4px solid var(--c);padding:16px 18px;border-radius:8px;font-weight:600}
.info{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:22px}.info .card{line-height:1.7}
.rating{display:inline-block;background:rgba(255,255,255,.15);padding:4px 12px;border-radius:99px;font-size:14px;margin-bottom:16px}
footer{background:#0f172a;color:#cbd5e1;padding:30px 0;font-size:14px}footer a{color:#fff}
.float{position:fixed;right:18px;bottom:18px;background:#16a34a;color:#fff;width:56px;height:56px;border-radius:50%;display:grid;place-items:center;box-shadow:0 6px 18px rgba(0,0,0,.25);z-index:15}
.offer{background:#0f172a;color:#fff;border-radius:16px;padding:28px;display:flex;flex-wrap:wrap;gap:18px;align-items:center;justify-content:space-between}
.offer h3{margin:0 0 4px;font-size:22px}.offer p{margin:0;color:#cbd5e1}.offer .btn{margin:0}
dialog{border:0;border-radius:14px;padding:26px;max-width:420px}dialog::backdrop{background:rgba(0,0,0,.5)}
</style></head><body>
<div class="sample"><div class="wrap"><span>🛈 <b>Free sample design</b> made by ${brand} for <b>${esc(d.name)}</b> — this is <b>not</b> the business's official website.</span>
${preview ? "" : `<form method="post" action="/demo/${esc(d.token)}/remove" onsubmit="return confirm('Remove this sample page permanently?')"><button>Remove this page</button></form>`}</div></div>
<div class="wrap"><nav><div class="logo"><div class="mark">${initials}</div>${esc(d.name)}</div>
<div class="links"><a href="#services">Services</a><a href="#about">About</a><a href="#gallery">Gallery</a><a href="#contact">Contact</a></div></nav></div>
<header class="hero"><div class="deco">${svg(t.icon, 420)}</div><div class="wrap">
${d.rating ? `<div class="rating">★ ${Number(d.rating).toFixed(1)}${d.rating_count ? ` · ${Number(d.rating_count)} Google reviews` : " on Google"}</div>` : ""}
<h1>${esc(c.headline || d.name)}</h1><p>${esc(c.subheadline || "")}</p>
${tel ? `<a class="btn" href="tel:+${tel}">📞 ${esc(c.cta || "Call Now")}</a>` : `<a class="btn" href="#contact">${esc(c.cta || "Contact Us")}</a>`}
${wa ? `<a class="btn ghost" href="${esc(wa)}" target="_blank" rel="noopener">WhatsApp</a>` : ""}
</div></header>
<section id="services"><div class="wrap"><h2>Our Services</h2><p class="sub">What ${esc(d.name)} offers</p><div class="grid">
${(c.services || []).map((s) => `<div class="card"><div class="ic">${svg(t.icon, 22)}</div><h3>${esc(s.title)}</h3>${s.desc ? `<p>${esc(s.desc)}</p>` : ""}</div>`).join("")}
</div></div></section>
<section id="about" class="alt"><div class="wrap"><h2>About Us</h2><p style="max-width:760px;font-size:17px">${esc(c.about || "")}</p>
<div class="why" style="margin-top:26px">${(c.why_us || []).map((w) => `<div>✓ ${esc(w)}</div>`).join("")}</div></div></section>
<section id="gallery"><div class="wrap"><h2>Gallery</h2><p class="sub">A look at ${esc(d.name)}</p><div class="gal">
${[0,1,2,3,4,5].map((i) => `<div class="ph ph${i}"><div>${svg(t.icon, 54)}</div><span>${esc(["Our place","Our work","Our team","Happy customers","Inside view","More photos"][i])}</span></div>`).join("")}
</div><p class="note">Your real photos go here — send them on WhatsApp and we add them.</p></div></section>
<section id="enquiry" class="alt"><div class="wrap"><div class="two"><div><h2>Send an Enquiry</h2><p class="sub">We usually reply the same day</p>
<div class="form"><input placeholder="Your name" disabled><input placeholder="Mobile number" disabled><textarea placeholder="How can we help you?" rows="3" disabled></textarea><span class="btn" style="margin:0">Send Enquiry</span>
<p class="note">Enquiries come straight to your WhatsApp / email on the live website.</p></div></div>
<div>${(d.address || d.city) ? `<iframe title="Map" loading="lazy" referrerpolicy="no-referrer-when-downgrade" src="https://www.google.com/maps?q=${encodeURIComponent(d.name + (d.address ? ", " + d.address : d.city ? ", " + d.city : ""))}&output=embed"></iframe>` : ""}</div></div></div></section>
<section id="contact"><div class="wrap"><h2>Visit or Contact</h2><p class="sub">We'd love to hear from you</p><div class="info">
${d.address ? `<div class="card"><h3>📍 Address</h3><p>${esc(d.address)}</p>${d.maps_url ? `<p style="margin-top:8px"><a href="${esc(d.maps_url)}" target="_blank" rel="noopener" style="color:var(--c);font-weight:600">Get directions →</a></p>` : ""}</div>` : ""}
${hours.length ? `<div class="card"><h3>🕒 Timings</h3><p>${hours.slice(0, 7).map(esc).join("<br>")}</p></div>` : ""}
${tel ? `<div class="card"><h3>📞 Call / WhatsApp</h3><p><a href="tel:+${tel}">${esc(d.phone)}</a></p>${wa ? `<p style="margin-top:8px"><a href="${esc(wa)}" target="_blank" rel="noopener" style="color:#16a34a;font-weight:600">Chat on WhatsApp →</a></p>` : ""}</div>` : ""}
</div></div></section>
<section class="alt" id="get"><div class="wrap"><div class="offer"><div><h3>Like this website for ${esc(d.name)}?</h3>
<p>${esc(OFFER())}. Made live in a few days by ${brand}. Your own photos, logo &amp; content can be added.<br>Call / WhatsApp: <b>${esc(PHONES())}</b></p></div>
${preview ? `<span class="btn">Yes, I'm interested</span>` : `<form method="post" action="/demo/${esc(d.token)}/interest"><button class="btn">Yes, I'm interested</button></form>`}</div></div></section>
<footer><div class="wrap">© ${new Date().getFullYear()} ${esc(d.name)} · Sample design by ${brand} (<a href="https://fileconsult.store/web-design" target="_blank" rel="noopener">fileconsult.store</a>, ${esc(PHONES())}).
Business details shown are from its public Google Business Profile. This sample page is private, not indexed by search engines, and is deleted automatically after ${DEMO_DAYS} days.</div></footer>
${wa ? `<a class="float" href="${esc(wa)}" target="_blank" rel="noopener" aria-label="WhatsApp"><svg width="28" height="28" viewBox="0 0 24 24" fill="#fff"><path d="M12 2a10 10 0 00-8.6 15.1L2 22l5-1.3A10 10 0 1012 2zm0 18a8 8 0 01-4.1-1.1l-.3-.2-3 .8.8-2.9-.2-.3A8 8 0 1112 20zm4.4-5.9c-.2-.1-1.4-.7-1.7-.8s-.4-.1-.6.1-.6.8-.8 1-.3.2-.5.1a6.5 6.5 0 01-3.3-2.9c-.2-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 00-.7.3 3 3 0 00-.9 2.2 5.2 5.2 0 001.1 2.8 11.9 11.9 0 004.6 4c1.7.7 2.4.8 3.2.7a2.8 2.8 0 001.8-1.3 2.3 2.3 0 00.2-1.3c-.1-.1-.3-.2-.5-.3z"/></svg></a>` : ""}
</body></html>`;
}

export const goneDemoPage = () => `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="robots" content="noindex"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sample removed</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:560px;margin:12vh auto;padding:0 20px;color:#0f172a}</style></head><body>
<h1>This sample page is no longer available</h1><p>It was a free sample design by ${esc(BRAND())}. It has expired or was removed.</p>
<p>Need a website? Call / WhatsApp ${esc(PHONES())} or visit <a href="https://fileconsult.store/web-design">fileconsult.store</a>.</p></body></html>`;

/** Plain-text pitch email for one demo. Kept short, personal and low on sales words so it reads like a 1:1 mail (inbox, not spam). */
export function pitchEmail(d, url) {
  const where = d.city ? ` in ${d.city}` : "";
  const subject = `${d.name} - website design`;
  const body = `Hello,

I came across ${d.name}${where} online and thought a fresh, mobile-friendly website could help you get more enquiries, so I designed a sample homepage for you. You can see it here:

${url}

It has your services, address, timings, a map and Call / WhatsApp buttons, and it works well on mobile. Your own photos and logo can be added.

If you like it, we can make it live on your own .in or .com domain with 1 year hosting for Rs ${PRICE()} fixed. You pay nothing in advance, only after the website is live and you are happy with it.

Reply to this email or call / WhatsApp me on ${PHONES()}.

Thanks,
${BRAND()}
https://fileconsult.store/web-design`;
  return { subject, body };
}
