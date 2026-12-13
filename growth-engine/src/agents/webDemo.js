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
  { key: "dental", re: /\bdent(al|ist)|orthodont/i, color: "#0e7490", accent: "#22d3ee", icon: "tooth", label: "Dental Clinic",
    services: ["Teeth Cleaning", "Root Canal Treatment", "Dental Implants", "Braces & Aligners", "Teeth Whitening", "Kids Dentistry"] },
  { key: "clinic", re: /clinic|doctor|hospital|physio|\bmedical\b|healthcare|diagnos|pathology|ayurved|homeo|\bskin\b|derma|\beye\b|\bent\b|gyn|pediatr|nursing/i, color: "#0f766e", accent: "#5eead4", icon: "cross", label: "Clinic",
    services: ["General Consultation", "Health Check-ups", "Diagnostics", "Follow-up Care", "Preventive Care", "Online Appointment"] },
  { key: "salon", re: /salon|beauty|\bspa\b|parlou?r|\bhair|barber|makeup|\bnails?\b|bridal/i, color: "#be185d", accent: "#f9a8d4", icon: "spark", label: "Salon & Beauty",
    services: ["Haircut & Styling", "Hair Colour", "Facials & Skin Care", "Bridal Makeup", "Manicure & Pedicure", "Spa & Massage"] },
  { key: "food", re: /restaurant|\bcaf[eé]\b|\bfoods?\b|bakery|sweets?\b|caterer|catering|dhaba|hotel|\bbar\b|kitchen|pizza|biryani|tiffin|\bmess\b/i, color: "#b45309", accent: "#fcd34d", icon: "plate", label: "Restaurant",
    services: ["Dine-in", "Home Delivery", "Takeaway", "Party Orders", "Catering", "Chef's Specials"] },
  { key: "fitness", re: /gym|fitness|yoga|zumba|crossfit|martial|dance/i, color: "#b91c1c", accent: "#fca5a5", icon: "bolt", label: "Fitness",
    services: ["Personal Training", "Weight Loss Program", "Strength Training", "Yoga & Flexibility", "Diet Guidance", "Group Classes"] },
  { key: "education", re: /coaching|tuition|tutor|classes|academy|school|institute|education|preschool/i, color: "#4338ca", accent: "#a5b4fc", icon: "book", label: "Coaching",
    services: ["Regular Batches", "Crash Courses", "Doubt Sessions", "Mock Tests", "Online Classes", "Personal Mentoring"] },
  { key: "professional", re: /\bca\b|chartered|account|tax|lawyer|advocate|legal|consult|insurance|financ|architect|interior|agency/i, color: "#1e3a8a", accent: "#93c5fd", icon: "brief", label: "Professional Services",
    services: ["Consultation", "Advisory", "Documentation", "Compliance Support", "Project Handling", "After-Service Support"] },
  { key: "realestate", re: /real ?estate|property|builders?\b|broker|construction|contractor/i, color: "#065f46", accent: "#6ee7b7", icon: "home", label: "Real Estate",
    services: ["Buy Property", "Sell Property", "Rentals", "Site Visits", "Home Loans Help", "Legal Paperwork"] },
  { key: "auto", re: /\bcars?\b|\bbikes?\b|\bauto(mobile|motive)?s?\b|garage|motors?\b|tyre|service cent|mechanic|vehicle/i, color: "#374151", accent: "#fbbf24", icon: "gear", label: "Auto Service",
    services: ["General Service", "Repairs", "Denting & Painting", "Tyres & Batteries", "Car Wash", "Pick-up & Drop"] },
  { key: "retail", re: /\bshop|store|\bmart\b|kirana|garment|boutique|jewel|electronics? (shop|store)|mobile (shop|store)|furniture|hardware|optical|pharmacy|chemist|stationery|\bgifts?\b|gifting|textile|supermarket|saree|silks?\b/i, color: "#7c2d12", accent: "#fdba74", icon: "bag", label: "Store",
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
// Stock photos per theme (Unsplash License: free to use, no attribution required; credited in the footer anyway).
// Shown only as clearly labelled sample photos; the business's real photos replace them on the live site.
const PHOTOS = {
  dental: ["1629909613654-28e377c37b09", "1598256989800-fe5f95da9787", "1606811971618-4486d14f3f99", "1762625570087-6d98fca29531", "1593022356769-11f762e25ed9"],
  clinic: ["1519494026892-80bbd2d6fd0d", "1758691462863-9e1b8a863140", "1576091160550-2173dba999ef", "1762625570087-6d98fca29531", "1505751172876-fa1923c5c528"],
  salon: ["1633681926022-84c23e8cb2d6", "1634449571010-02389ed0f9b0", "1580618672591-eb180b1a973f", "1616394584738-fc6e612e71b9", "1596462502278-27bfdc403348"],
  food: ["1587574293340-e0011c4e8ecf", "1767114915989-c6ab3c8fc42e", "1781332146555-5507a0fc9bc9", "1582228096960-7f5d2ec4aa8e", "1537047902294-62a40c20a6ae"],
  fitness: ["1534438327276-14e5300c3a48", "1571902943202-507ec2618e8f", "1517836357463-d25dfeac3438", "1761839258420-5c3e2f2e2a74", "1637430308606-86576d8fef3c"],
  education: ["1509062522246-3755977927d7", "1580582932707-520aed937b7b", "1577896851231-70ef18881754", "1503676260728-1c00da094a0b", "1758270704262-ecc82b23dc37"],
  professional: ["1497366811353-6870744d04b2", "1556761175-4b46a572b786", "1559136555-9303baea8ebd", "1497366754035-f200968a6e72", "1600880292203-757bb62b4baf"],
  realestate: ["1613490493576-7fde63acd811", "1580587771525-78b9dba3b914", "1758565811176-ccd94357a844", "1758565810954-7c97ad680715", "1721815693498-cc28507c0ba2"],
  auto: ["1727893119356-1702fe921cf9", "1625047509248-ec889cbff17f", "1615906655593-ad0386982a0f", "1492144534655-ae79c964c9d7", "1767681092416-bccf9410bda4"],
  retail: ["1441986300917-64674bd600d8", "1441984904996-e0b6ba687e04", "1771033834141-023d630b3965", "1578916171728-46686eac8d58", "1556740738-b6a63e27c4df"],
  generic: ["1556740758-90de374c12ad", "1768180316485-2c7306ab38ff", "1553877522-43269d4ea984", "1600880292203-757bb62b4baf", "1767973821330-f24f3dbc0ef0"],
};
export const photoUrl = (id, w = 1200) => `https://images.unsplash.com/photo-${id}?w=${w}&q=70&auto=format&fit=crop`;
export const photosFor = (key) => PHOTOS[key] || PHOTOS.generic;
const firstPhone = () => String(PHONES()).split(",")[0].replace(/\D/g, "");

export function renderDemo(d, { preview = false } = {}) {
  const t = THEMES.find((x) => x.key === d.theme) || GENERIC;
  const c = JSON.parse(d.content || "{}");
  const tel = telDigits(d.phone);
  const waBase = tel ? `https://wa.me/${tel}?text=` : "";
  const wa = tel ? waBase + encodeURIComponent("Hi " + d.name + ", I saw your website.") : "";
  const hours = String(d.hours || "").split(/\s*\|\s*|\n/).filter(Boolean);
  const brand = esc(BRAND());
  const initials = esc(d.name.replace(/[^A-Za-zऀ-ॿ ]/g, "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "★");
  const ph = photosFor(t.key);
  const ours = firstPhone(); const oursWa = ours ? `https://wa.me/91${ours.slice(-10)}?text=${encodeURIComponent(`Hi, I saw the sample website for ${d.name}. I want this website.`)}` : "";
  const city = esc(d.city || "");
  const cta = esc(c.cta || (tel ? "Call Now" : "Contact Us"));
  const services = c.services || [];
  const feats = ["Custom design for your business", ".in / .com domain for 1 year", "Fast hosting for 1 year + SSL (https)", "Works perfectly on mobile", "Call & WhatsApp buttons", "Google Map & directions", "Enquiry form to your WhatsApp / email", "Your logo, photos & services", "Basic Google SEO setup"];
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow,noarchive"><title>${esc(c.seo_title || d.name)} — sample design</title>
<meta name="description" content="${esc(c.seo_description || "")}"><meta name="theme-color" content="${t.color}">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet">
<link rel="preload" as="image" href="${photoUrl(ph[0], 1600)}">
<style>
:root{--c:${t.color};--a:${t.accent};--ink:#0b1220;--mut:#5b6478;--line:#e6e9f0}
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;font:16px/1.65 'Plus Jakarta Sans',system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--ink);background:#fff;-webkit-font-smoothing:antialiased}
a{color:inherit}img{display:block;max-width:100%}.wrap{max-width:1160px;margin:0 auto;padding:0 22px}
.sample{background:#fef3c7;color:#78350f;font-size:13px;padding:7px 0;border-bottom:1px solid #fcd34d;position:relative;z-index:60}
.sample .wrap{display:flex;gap:10px;align-items:center;justify-content:space-between;flex-wrap:wrap}.sample b{color:#451a03}
.sample button{background:none;border:1px solid #b45309;color:#78350f;border-radius:6px;padding:2px 10px;font-size:12px;cursor:pointer}
.nav{position:sticky;top:0;z-index:50;backdrop-filter:saturate(180%) blur(14px);-webkit-backdrop-filter:saturate(180%) blur(14px);background:rgba(255,255,255,.78);border-bottom:1px solid rgba(15,23,42,.06)}
.nav .wrap{display:flex;align-items:center;justify-content:space-between;height:68px}.logo{display:flex;align-items:center;gap:11px;font-weight:800;font-size:18px;letter-spacing:-.2px}
.mark{width:40px;height:40px;border-radius:12px;background:linear-gradient(135deg,var(--c),var(--a));color:#fff;display:grid;place-items:center;font-size:15px;box-shadow:0 6px 16px color-mix(in srgb,var(--c) 35%,transparent)}
.links{display:flex;align-items:center;gap:26px}.links a{text-decoration:none;color:#334155;font-size:15px;font-weight:500}.links a:hover{color:var(--c)}
.pill{display:inline-flex;align-items:center;gap:8px;padding:10px 18px;border-radius:999px;font-weight:700;font-size:15px;text-decoration:none;border:0;cursor:pointer;transition:transform .2s,box-shadow .2s}
.pill:hover{transform:translateY(-2px)}.p-main{background:linear-gradient(135deg,var(--c),color-mix(in srgb,var(--c) 70%,var(--a)));color:#fff;box-shadow:0 10px 24px color-mix(in srgb,var(--c) 35%,transparent)}
.p-wa{background:#16a34a;color:#fff;box-shadow:0 10px 24px rgba(22,163,74,.3)}.p-ghost{background:rgba(255,255,255,.12);color:#fff;border:1.5px solid rgba(255,255,255,.55);backdrop-filter:blur(6px)}
@media(max-width:860px){.links a{display:none}}
.hero{position:relative;min-height:88vh;display:flex;align-items:center;color:#fff;overflow:hidden;isolation:isolate}
.hero .bg{position:absolute;inset:0;z-index:-3;background:url('${photoUrl(ph[0], 1600)}') center/cover;animation:kb 22s ease-in-out infinite alternate}
@keyframes kb{from{transform:scale(1.04)}to{transform:scale(1.16) translate(-1.5%,-1%)}}
.hero:before{content:"";position:absolute;inset:0;z-index:-2;background:linear-gradient(105deg,rgba(6,10,22,.92) 0%,rgba(6,10,22,.75) 42%,color-mix(in srgb,var(--c) 45%,transparent) 100%)}
.blob{position:absolute;z-index:-1;border-radius:50%;filter:blur(60px);opacity:.55;animation:fl 12s ease-in-out infinite alternate}
.b1{width:420px;height:420px;background:var(--a);right:-80px;top:-60px}.b2{width:320px;height:320px;background:var(--c);left:30%;bottom:-120px;animation-delay:-4s}
@keyframes fl{to{transform:translate(-40px,30px) scale(1.12)}}
.hero .wrap{display:grid;grid-template-columns:1.25fr .9fr;gap:46px;align-items:center;padding-top:70px;padding-bottom:90px}
@media(max-width:920px){.hero .wrap{grid-template-columns:1fr}.qcard{display:none}}
.chip{display:inline-flex;align-items:center;gap:8px;background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.22);padding:6px 14px;border-radius:999px;font-size:13.5px;font-weight:600;backdrop-filter:blur(8px)}
.chip i{width:8px;height:8px;border-radius:50%;background:#22c55e;box-shadow:0 0 0 0 rgba(34,197,94,.7);animation:pu 2s infinite}@keyframes pu{70%{box-shadow:0 0 0 10px rgba(34,197,94,0)}100%{box-shadow:0 0 0 0 rgba(34,197,94,0)}}
.hero h1{font-size:clamp(36px,5.6vw,66px);line-height:1.04;letter-spacing:-1.6px;margin:20px 0 18px;font-weight:800}
.grad{background:linear-gradient(90deg,#fff,var(--a),#fff);background-size:200% auto;-webkit-background-clip:text;background-clip:text;color:transparent;animation:sh 6s linear infinite}@keyframes sh{to{background-position:200% center}}
.hero p.lead{font-size:clamp(16px,1.9vw,20px);color:rgba(255,255,255,.86);max-width:600px;margin:0 0 30px}
.ctas{display:flex;flex-wrap:wrap;gap:12px}.ctas .pill{padding:14px 24px;font-size:16px}
.qcard{background:rgba(255,255,255,.1);border:1px solid rgba(255,255,255,.2);border-radius:22px;padding:26px;backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);box-shadow:0 30px 60px rgba(0,0,0,.35)}
.qcard h3{margin:0 0 4px;font-size:19px}.qcard .s{color:rgba(255,255,255,.75);font-size:14px;margin:0 0 16px}
.qcard input,.qcard select{width:100%;font:inherit;font-size:14.5px;padding:12px 14px;border-radius:12px;border:1px solid rgba(255,255,255,.25);background:rgba(255,255,255,.12);color:#fff;margin-bottom:10px}
.qcard input::placeholder{color:rgba(255,255,255,.6)}.qcard .pill{width:100%;justify-content:center}
.trust{position:relative;z-index:2;margin-top:-46px}.trust .wrap>div{background:#fff;border-radius:20px;box-shadow:0 24px 60px rgba(15,23,42,.12);display:grid;grid-template-columns:repeat(4,1fr);overflow:hidden}
.trust .t{padding:22px 24px;border-right:1px solid var(--line)}.trust .t:last-child{border:0}.trust b{display:block;font-size:17px}.trust span{color:var(--mut);font-size:13.5px}
@media(max-width:820px){.trust .wrap>div{grid-template-columns:1fr 1fr}.trust .t:nth-child(2){border-right:0}.trust .t:nth-child(-n+2){border-bottom:1px solid var(--line)}}
section{padding:92px 0}.eyebrow{display:inline-block;color:var(--c);font-weight:700;font-size:13px;letter-spacing:1.6px;text-transform:uppercase;margin-bottom:10px}
h2{font-size:clamp(28px,3.6vw,42px);line-height:1.12;letter-spacing:-.8px;margin:0 0 12px;font-weight:800}.sub{color:var(--mut);font-size:17px;margin:0 0 42px;max-width:640px}
.svc{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:20px}
.card{position:relative;border:1px solid var(--line);border-radius:20px;padding:26px;background:#fff;transition:transform .3s,box-shadow .3s,border-color .3s;overflow:hidden}
.card:hover{transform:translateY(-6px);box-shadow:0 22px 44px rgba(15,23,42,.1);border-color:color-mix(in srgb,var(--c) 30%,#fff)}
.card:after{content:"";position:absolute;inset:auto -40% -60% auto;width:180px;height:180px;border-radius:50%;background:radial-gradient(var(--a),transparent 70%);opacity:0;transition:opacity .3s}.card:hover:after{opacity:.35}
.ic{width:52px;height:52px;border-radius:16px;background:linear-gradient(135deg,var(--c),var(--a));color:#fff;display:grid;place-items:center;margin-bottom:16px;box-shadow:0 10px 20px color-mix(in srgb,var(--c) 30%,transparent)}
.card h3{margin:0 0 6px;font-size:18.5px}.card p{margin:0 0 14px;color:var(--mut);font-size:15px}.card a.mini{font-weight:700;font-size:14px;color:var(--c);text-decoration:none}
.soft{background:linear-gradient(180deg,#f7f8fc,#fff)}
.split{display:grid;grid-template-columns:1fr 1fr;gap:56px;align-items:center}@media(max-width:860px){.split{grid-template-columns:1fr}}
.shot{position:relative;border-radius:26px;overflow:hidden;box-shadow:0 30px 70px rgba(15,23,42,.18);aspect-ratio:4/3.4}.shot img{width:100%;height:100%;object-fit:cover}
.badge{position:absolute;left:18px;bottom:18px;background:rgba(255,255,255,.92);backdrop-filter:blur(10px);border-radius:16px;padding:12px 16px;font-weight:700;font-size:14px;display:flex;gap:10px;align-items:center;box-shadow:0 10px 30px rgba(0,0,0,.15)}
.badge span{width:34px;height:34px;border-radius:10px;background:linear-gradient(135deg,var(--c),var(--a));color:#fff;display:grid;place-items:center}
.checks{display:grid;gap:12px;margin:26px 0 0;padding:0;list-style:none}.checks li{display:flex;gap:12px;align-items:flex-start;font-weight:600}
.checks li:before{content:"✓";flex:0 0 26px;height:26px;border-radius:50%;background:color-mix(in srgb,var(--c) 14%,#fff);color:var(--c);display:grid;place-items:center;font-size:14px}
.gal{display:grid;grid-template-columns:2fr 1fr 1fr;grid-template-rows:230px 230px;gap:16px}.gal figure{margin:0;border-radius:20px;overflow:hidden;position:relative}
.gal figure:first-child{grid-row:span 2}.gal img{width:100%;height:100%;object-fit:cover;transition:transform .7s}.gal figure:hover img{transform:scale(1.08)}
.gal figure:after{content:"";position:absolute;inset:0;background:linear-gradient(transparent 55%,rgba(0,0,0,.35))}
@media(max-width:760px){.gal{grid-template-columns:1fr 1fr;grid-template-rows:180px 180px 180px}.gal figure:first-child{grid-column:span 2;grid-row:auto}}
.note{color:var(--mut);font-size:13.5px;margin-top:14px}
.steps{display:grid;grid-template-columns:repeat(3,1fr);gap:20px;counter-reset:s}@media(max-width:760px){.steps{grid-template-columns:1fr}}
.step{background:#0b1220;color:#fff;border-radius:20px;padding:28px;position:relative;overflow:hidden}.step:before{counter-increment:s;content:"0" counter(s);font-size:44px;font-weight:800;color:var(--a);opacity:.9;display:block;line-height:1;margin-bottom:12px}
.step h3{margin:0 0 6px}.step p{margin:0;color:#aab3c5;font-size:15px}
.two{display:grid;grid-template-columns:1fr 1fr;gap:28px;align-items:stretch}@media(max-width:860px){.two{grid-template-columns:1fr}}
.form{display:grid;gap:12px;background:#fff;border:1px solid var(--line);border-radius:22px;padding:28px;box-shadow:0 20px 50px rgba(15,23,42,.06)}
.form input,.form textarea{font:inherit;padding:13px 15px;border:1px solid #d7dce6;border-radius:12px;background:#fbfcfe}
iframe{width:100%;height:100%;min-height:360px;border:0;border-radius:22px;background:#e2e8f0}
.info{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:20px}.info .card{line-height:1.75}
.offer{background:radial-gradient(1200px 400px at 10% 0%,color-mix(in srgb,var(--c) 55%,#0b1220),#0b1220 60%);color:#fff;border-radius:30px;padding:48px;position:relative;overflow:hidden}
.offer .grid{display:grid;grid-template-columns:1.1fr 1fr;gap:40px;align-items:center}@media(max-width:860px){.offer .grid{grid-template-columns:1fr}.offer{padding:30px}}
.offer h2{color:#fff}.price{font-size:clamp(44px,6vw,64px);font-weight:800;letter-spacing:-2px;line-height:1;margin:8px 0 6px}.price small{font-size:17px;font-weight:600;color:#aab3c5;letter-spacing:0}
.offer ul{list-style:none;padding:0;margin:0;display:grid;grid-template-columns:1fr 1fr;gap:10px 18px}@media(max-width:560px){.offer ul{grid-template-columns:1fr}}
.offer li{display:flex;gap:10px;font-size:15px;color:#dbe2ef}.offer li:before{content:"✓";color:var(--a);font-weight:800}
.offer .tag{display:inline-block;background:rgba(34,197,94,.15);color:#86efac;border:1px solid rgba(34,197,94,.35);padding:5px 12px;border-radius:999px;font-size:13px;font-weight:700}
footer{background:#070b16;color:#9aa4b8;padding:36px 0 90px;font-size:13.5px}footer a{color:#fff}
.dock{position:fixed;left:50%;transform:translateX(-50%);bottom:16px;z-index:55;display:flex;gap:8px;background:rgba(11,18,32,.88);backdrop-filter:blur(14px);padding:8px;border-radius:999px;box-shadow:0 18px 40px rgba(0,0,0,.35)}
.dock a,.dock button{display:flex;align-items:center;gap:7px;padding:10px 16px;border-radius:999px;color:#fff;text-decoration:none;font-weight:700;font-size:14px;border:0;cursor:pointer;font-family:inherit}
.dock .d1{background:var(--c)}.dock .d2{background:#16a34a}.dock .d3{background:#fff;color:#0b1220}
@media(max-width:600px){.dock{left:10px;right:10px;transform:none;bottom:10px;border-radius:18px}.dock a,.dock button{flex:1;justify-content:center;padding:12px 6px;font-size:13.5px;border-radius:12px}
.sample{font-size:11.5px;padding:5px 0}.nav .wrap{height:60px}.logo{font-size:16px}.mark{width:36px;height:36px}.links .pill{padding:8px 13px;font-size:13.5px}.hero{min-height:auto}.hero .wrap{padding-top:44px;padding-bottom:80px}section{padding:64px 0}}
.pill,.dock a,.dock button,.logo{white-space:nowrap}.logo{min-width:0;overflow:hidden;text-overflow:ellipsis}
.js .rv{opacity:0;transform:translateY(28px);transition:opacity .8s cubic-bezier(.2,.7,.2,1),transform .8s cubic-bezier(.2,.7,.2,1)}.js .rv.in{opacity:1;transform:none}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}.js .rv{opacity:1;transform:none}}
</style><script>document.documentElement.classList.add('js')</script></head><body>
<div class="sample"><div class="wrap"><span>🛈 <b>Free sample design</b> by ${brand} for <b>${esc(d.name)}</b> — <b>not</b> the business's official website. Photos are sample photos.</span>
${preview ? "" : `<form method="post" action="/demo/${esc(d.token)}/remove" onsubmit="return confirm('Remove this sample page permanently?')"><button>Remove this page</button></form>`}</div></div>
<div class="nav"><div class="wrap"><div class="logo"><div class="mark">${initials}</div>${esc(d.name)}</div>
<div class="links"><a href="#services">Services</a><a href="#about">About</a><a href="#gallery">Gallery</a><a href="#contact">Contact</a>
${tel ? `<a class="pill p-main" style="display:inline-flex" href="tel:+${tel}">📞 Call</a>` : `<a class="pill p-main" style="display:inline-flex" href="#contact">Contact</a>`}</div></div></div>
<header class="hero"><div class="bg" role="img" aria-label="Sample photo"></div><div class="blob b1"></div><div class="blob b2"></div><div class="wrap">
<div class="rv"><span class="chip"><i></i>${d.rating ? `★ ${Number(d.rating).toFixed(1)}${d.rating_count ? ` · ${Number(d.rating_count)} Google reviews` : " on Google"}` : `${esc(t.label)}${city ? ` · ${city}` : ""}`}</span>
<h1><span class="grad">${esc(c.headline || d.name)}</span></h1><p class="lead">${esc(c.subheadline || "")}</p>
<div class="ctas">${tel ? `<a class="pill p-main" href="tel:+${tel}">📞 ${cta}</a>` : `<a class="pill p-main" href="#contact">${cta}</a>`}
${wa ? `<a class="pill p-wa" href="${esc(wa)}" target="_blank" rel="noopener">💬 WhatsApp</a>` : ""}<a class="pill p-ghost" href="#services">Explore services →</a></div></div>
<div class="qcard rv"><h3>Quick enquiry</h3><p class="s">Tell us what you need — we reply fast${tel ? " on call or WhatsApp" : ""}.</p>
<input placeholder="Your name" disabled><input placeholder="Mobile number" disabled><select disabled><option>${esc(services[0]?.title || "Select a service")}</option></select>
<span class="pill p-main">Send enquiry</span><p class="s" style="margin:12px 0 0;font-size:12.5px">On the live website this goes straight to your WhatsApp / email.</p></div>
</div></header>
<div class="trust"><div class="wrap"><div class="rv">
<div class="t"><b>${d.rating ? `★ ${Number(d.rating).toFixed(1)} rated` : "Trusted locally"}</b><span>${d.rating ? "on Google" : (city || "by our customers")}</span></div>
<div class="t"><b>Call & WhatsApp</b><span>Quick replies</span></div>
<div class="t"><b>${city || "Easy to reach"}</b><span>${d.address ? "Visit us" : "Get directions"}</span></div>
<div class="t"><b>${hours.length ? "Open today" : "Book online"}</b><span>${hours.length ? esc(clip(hours[0], 40)) : "Any time"}</span></div></div></div></div>
<section id="services"><div class="wrap"><div class="rv"><span class="eyebrow">What we offer</span><h2>Our Services</h2><p class="sub">Everything ${esc(d.name)} offers, in one place. Tap any service to ask on WhatsApp.</p></div><div class="svc">
${services.map((s) => `<div class="card rv"><div class="ic">${svg(t.icon, 24)}</div><h3>${esc(s.title)}</h3>${s.desc ? `<p>${esc(s.desc)}</p>` : "<p></p>"}${waBase ? `<a class="mini" href="${esc(waBase + encodeURIComponent(`Hi ${d.name}, I want to know about ${s.title}.`))}" target="_blank" rel="noopener">Enquire →</a>` : `<a class="mini" href="#contact">Enquire →</a>`}</div>`).join("")}
</div></div></section>
<section id="about" class="soft"><div class="wrap split"><div class="shot rv"><img loading="lazy" src="${photoUrl(ph[1], 1000)}" alt="Sample photo"><div class="badge"><span>${svg(t.icon, 18)}</span>${esc(t.label)}${city ? ` in ${city}` : ""}</div></div>
<div class="rv"><span class="eyebrow">About us</span><h2>Why customers choose ${esc(d.name)}</h2><p style="font-size:17px;color:#334155">${esc(c.about || "")}</p>
<ul class="checks">${(c.why_us || []).map((w) => `<li>${esc(w)}</li>`).join("")}</ul>
<div class="ctas" style="margin-top:28px">${tel ? `<a class="pill p-main" href="tel:+${tel}">📞 ${cta}</a>` : ""}${wa ? `<a class="pill p-wa" href="${esc(wa)}" target="_blank" rel="noopener">💬 WhatsApp us</a>` : ""}</div></div></div></section>
<section id="gallery"><div class="wrap"><div class="rv"><span class="eyebrow">Gallery</span><h2>A look inside</h2><p class="sub">Your own photos of ${esc(d.name)} replace these sample photos on the live website.</p></div>
<div class="gal rv">${ph.slice(1, 5).concat(ph[0]).slice(0, 5).map((id, i) => `<figure><img loading="lazy" src="${photoUrl(id, i ? 700 : 1100)}" alt="Sample photo"></figure>`).join("")}</div></div></section>
<section class="soft"><div class="wrap"><div class="rv"><span class="eyebrow">How it works</span><h2>Simple, quick, hassle-free</h2><p class="sub">Getting started with ${esc(d.name)} takes a minute.</p></div>
<div class="steps"><div class="step rv"><h3>Call or WhatsApp</h3><p>Tell us what you need. We answer your questions quickly.</p></div>
<div class="step rv"><h3>${t.key === "retail" || t.key === "food" ? "Order or visit" : "Book a time"}</h3><p>Pick a time that suits you, or drop by${city ? ` in ${city}` : ""}.</p></div>
<div class="step rv"><h3>Get it done</h3><p>Friendly service and a clear price, start to finish.</p></div></div></div></section>
<section id="enquiry"><div class="wrap"><div class="rv"><span class="eyebrow">Get in touch</span><h2>Send an enquiry</h2><p class="sub">We usually reply the same day.</p></div><div class="two">
<div class="form rv"><input placeholder="Your name" disabled><input placeholder="Mobile number" disabled><textarea placeholder="How can we help you?" rows="4" disabled></textarea><span class="pill p-main" style="justify-content:center">Send enquiry</span>
<p class="note" style="margin:0">On the live website enquiries come straight to your WhatsApp / email.</p></div>
<div class="rv">${(d.address || d.city) ? `<iframe title="Map" loading="lazy" referrerpolicy="no-referrer-when-downgrade" src="https://www.google.com/maps?q=${encodeURIComponent(d.name + (d.address ? ", " + d.address : d.city ? ", " + d.city : ""))}&output=embed"></iframe>` : `<div class="shot" style="aspect-ratio:auto;height:100%"><img loading="lazy" src="${photoUrl(ph[2], 900)}" alt="Sample photo"></div>`}</div></div></div></section>
<section id="contact" class="soft"><div class="wrap"><div class="rv"><span class="eyebrow">Visit or contact</span><h2>We'd love to hear from you</h2></div><div class="info" style="margin-top:30px">
${d.address ? `<div class="card rv"><h3>📍 Address</h3><p>${esc(d.address)}</p>${d.maps_url ? `<a class="mini" href="${esc(d.maps_url)}" target="_blank" rel="noopener">Get directions →</a>` : ""}</div>` : ""}
${hours.length ? `<div class="card rv"><h3>🕒 Timings</h3><p>${hours.slice(0, 7).map(esc).join("<br>")}</p></div>` : ""}
${tel ? `<div class="card rv"><h3>📞 Call / WhatsApp</h3><p><a href="tel:+${tel}">${esc(d.phone)}</a></p>${wa ? `<a class="mini" style="color:#16a34a" href="${esc(wa)}" target="_blank" rel="noopener">Chat on WhatsApp →</a>` : ""}</div>` : ""}
</div></div></section>
<section id="get"><div class="wrap"><div class="offer rv"><div class="grid"><div>
<span class="tag">No advance · pay after it's live</span><h2 style="margin-top:16px">Like this website for ${esc(d.name)}?</h2>
<div class="price">₹${esc(PRICE())} <small>one-time, all inclusive</small></div>
<p style="color:#aab3c5;margin:10px 0 26px">Premium design like this, made live in a few days by ${brand}. Your own photos, logo and content are added.</p>
<div class="ctas">${preview ? `<span class="pill p-main" style="background:#fff;color:#0b1220">✅ Yes, I want this website</span>` : `<form method="post" action="/demo/${esc(d.token)}/interest" style="margin:0"><button class="pill p-main" style="background:#fff;color:#0b1220">✅ Yes, I want this website</button></form>`}
${oursWa ? `<a class="pill p-wa" href="${esc(oursWa)}" target="_blank" rel="noopener">💬 WhatsApp ${esc(ours.slice(-10))}</a>` : ""}<a class="pill p-ghost" href="tel:+91${esc(ours.slice(-10))}">📞 Call us</a></div>
<p style="color:#7c879d;font-size:13px;margin:16px 0 0">Call / WhatsApp: ${esc(PHONES())}</p></div>
<ul>${feats.map((f) => `<li>${esc(f)}</li>`).join("")}</ul></div></div></div></section>
<footer><div class="wrap">© ${new Date().getFullYear()} ${esc(d.name)} · Sample design by ${brand} (<a href="https://fileconsult.store/web-design" target="_blank" rel="noopener">fileconsult.store</a>, ${esc(PHONES())}).
Business details shown are from its public Google Business Profile. Sample photos from Unsplash. This sample page is private, not indexed by search engines, and is deleted automatically after ${DEMO_DAYS} days.</div></footer>
<div class="dock">${tel ? `<a class="d1" href="tel:+${tel}">📞 Call</a>` : ""}${wa ? `<a class="d2" href="${esc(wa)}" target="_blank" rel="noopener">💬 WhatsApp</a>` : ""}<a class="d3" href="#get">Get this site</a></div>
<script>(function(){var io='IntersectionObserver' in window?new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target)}})},{threshold:.12}):null;
document.querySelectorAll('.rv').forEach(function(el,i){el.style.transitionDelay=(i%4)*70+'ms';if(io)io.observe(el);else el.classList.add('in')});})();</script>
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

It has your services, photos, address, timings, a map and Call / WhatsApp buttons, and it works well on mobile. Your own photos and logo replace the sample ones.

If you like it, we can make it live on your own .in or .com domain with 1 year hosting for Rs ${PRICE()} fixed. You pay nothing in advance, only after the website is live and you are happy with it.

Reply to this email or call / WhatsApp me on ${PHONES()}.

Thanks,
${BRAND()}
https://fileconsult.store/web-design`;
  return { subject, body };
}
