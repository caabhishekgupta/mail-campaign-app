// Public website of the web-design business (served on go.fileconsult.store): what prospects see when they
// look up who emailed them. Honest content only: no invented clients, numbers or testimonials.
import { db, log } from "./db.js";
import { BRAND, PRICE, PHONES, renderDemo, fallbackContent, themeFor } from "./agents/webDemo.js";

db.exec(`CREATE TABLE IF NOT EXISTS web_enquiries (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, phone TEXT, business TEXT, message TEXT, ip TEXT,
  handled INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')))`);

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const wa = (p) => { const d = String(p).replace(/\D/g, ""); return `https://wa.me/${d.length === 10 ? "91" + d : d}?text=${encodeURIComponent("Hi, I want a website for my business.")}`; };

export const SAMPLES = {
  dental: { name: "BrightSmile Dental Clinic", category: "Dental clinic", city: "Mumbai", address: "Andheri West, Mumbai", hours: "Mon-Sat: 10am - 8pm | Sunday: Closed", rating: 4.7, rating_count: 86 },
  salon: { name: "Aura Hair & Beauty Studio", category: "Beauty salon", city: "Pune", address: "FC Road, Pune", hours: "Daily: 10am - 9pm", rating: 4.5, rating_count: 64 },
  restaurant: { name: "Spice Route Kitchen", category: "Restaurant", city: "Surat", address: "Ring Road, Surat", hours: "Daily: 11am - 11pm", rating: 4.4, rating_count: 210 },
  coaching: { name: "Vidya Coaching Classes", category: "Coaching institute", city: "Nagpur", address: "Dharampeth, Nagpur", hours: "Mon-Sat: 7am - 9pm", rating: 4.6, rating_count: 52 },
  store: { name: "Shree Ganesh Electronics", category: "Electronics store", city: "Ahmedabad", address: "CG Road, Ahmedabad", hours: "Daily: 10am - 9pm", rating: 4.3, rating_count: 120 },
  professional: { name: "Mehta & Associates", category: "Tax consultant", city: "Indore", address: "Vijay Nagar, Indore", hours: "Mon-Sat: 10am - 7pm", rating: 4.8, rating_count: 41 },
};
export function sampleDemoPage(key) {
  const b = SAMPLES[key]; if (!b) return null;
  const t = themeFor(b.category, b.name);
  return renderDemo({ ...b, token: "sample", theme: t.key, phone: PHONES().split(",")[0].trim(), maps_url: null, content: JSON.stringify(fallbackContent(b, t)) }, { preview: true });
}

export function saveEnquiry(body, ip) {
  const c = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  if (c(body.website, 50)) return { ok: true, spam: true };                       // honeypot field
  const e = { name: c(body.name, 80), phone: c(body.phone, 20), business: c(body.business, 120), message: c(body.message, 600) };
  if (!/^[+\d][\d\s-]{8,16}$/.test(e.phone) || e.name.length < 2) return { error: "Please enter your name and a valid mobile number." };
  const recent = db.prepare("SELECT COUNT(*) n FROM web_enquiries WHERE ip=? AND created_at > datetime('now','-1 hour')").get(ip).n;
  if (recent >= 5) return { error: "Too many requests. Please call or WhatsApp us." };
  db.prepare("INSERT INTO web_enquiries(name,phone,business,message,ip) VALUES(?,?,?,?,?)").run(e.name, e.phone, e.business, e.message, ip);
  log("web-studio", `🔥 Website enquiry: ${e.name} (${e.business || "-"}) ${e.phone}`);
  return { ok: true, enquiry: e };
}

export function studioPage({ base = "", main = false } = {}) {
  // base: absolute origin for sample/enquiry URLs when this page is embedded on the main site (fileconsult.store/web-design)
  const brand = esc(BRAND()), price = esc(PRICE()), phones = PHONES().split(",").map((p) => p.trim()).filter(Boolean);
  const steps = [["01", "Share your details", "Send your business name, services, photos and logo on WhatsApp. No forms, no meetings needed."],
    ["02", "See your design", "We build your website and share a private preview link. Ask for changes in text, colours or sections."],
    ["03", "Go live", "We register your .in or .com domain, set up hosting and SSL, and make the site live."],
    ["04", "Pay after it is live", "No advance. You pay only when the website is live and you are happy with it."]];
  const feats = [["Mobile-first design", "Looks sharp and loads fast on every phone, tablet and laptop."], ["Call & WhatsApp buttons", "Customers reach you in one tap from any page."],
    ["Google-ready", "Clean code, page titles, descriptions and a Google Map so people can find you."], ["Domain + hosting included", "Your own .in or .com name with hosting and SSL for 1 year."],
    ["Enquiry form", "Leads from your website come straight to your WhatsApp or email."], ["Secure by default", "HTTPS on every page and regular backups."]];
  const faq = [["What do I get for ₹" + price + "?", "A professionally designed business website (home, about, services, gallery, contact), your own .in or .com domain, hosting and SSL for 1 year, Call / WhatsApp buttons, Google Map and an enquiry form."],
    ["Do I have to pay anything in advance?", "No. You pay only after your website is live and you are happy with it."],
    ["How long does it take?", "Usually a few working days after you send your details and photos."],
    ["Can I change text or photos later?", "Yes. Send the changes on WhatsApp and we update the site."],
    ["I got an email with a sample website. What is that?", "We sometimes design a free sample homepage for a business and email the private link. If you do not want it, press Remove on the sample page or reply no, and we will not write again."]];
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${brand} — Business websites, live in days | ₹${price} with domain &amp; hosting</title>
<meta name="description" content="${brand} designs fast, mobile-friendly websites for shops, clinics, salons and professionals. ₹${price} fixed with .in/.com domain and 1 year hosting. No advance — pay after your website is live.">
<link rel="canonical" href="https://fileconsult.store/web-design">
<meta property="og:title" content="${brand} — Business websites, live in days"><meta property="og:type" content="website"><meta name="theme-color" content="#070b16">
<style>
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;font:16px/1.65 Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#e6e9f2;background:#070b16;-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration:none}.wrap{max-width:1120px;margin:0 auto;padding:0 22px}
.bg{position:fixed;inset:0;z-index:-1;background:radial-gradient(900px 500px at 85% -10%,rgba(56,189,248,.20),transparent 60%),radial-gradient(700px 500px at -10% 20%,rgba(129,140,248,.22),transparent 60%),#070b16}
.grid-bg{position:absolute;inset:0;background-image:linear-gradient(rgba(148,163,184,.07) 1px,transparent 1px),linear-gradient(90deg,rgba(148,163,184,.07) 1px,transparent 1px);background-size:44px 44px;mask-image:radial-gradient(ellipse at 50% 0,#000 30%,transparent 75%)}
header{position:sticky;top:0;z-index:20;backdrop-filter:blur(14px);background:rgba(7,11,22,.72);border-bottom:1px solid rgba(148,163,184,.12)}
nav{display:flex;align-items:center;justify-content:space-between;height:66px}.logo{display:flex;align-items:center;gap:10px;font-weight:800;font-size:18px;letter-spacing:-.2px}
.logo i{width:34px;height:34px;border-radius:9px;background:linear-gradient(135deg,#38bdf8,#818cf8);display:grid;place-items:center;font-style:normal;color:#04121f;font-weight:900;font-family:ui-monospace,Menlo,monospace}
.links a{margin-left:26px;color:#aab3c8;font-size:15px}.links a:hover{color:#fff}@media(max-width:760px){.links a:not(.cta){display:none}}
.btn{display:inline-flex;align-items:center;gap:8px;padding:13px 22px;border-radius:12px;font-weight:700;border:0;cursor:pointer;font-size:15.5px;transition:transform .15s,box-shadow .15s}
.btn.p{background:linear-gradient(135deg,#38bdf8,#818cf8);color:#04121f;box-shadow:0 8px 30px rgba(56,189,248,.28)}.btn.p:hover{transform:translateY(-2px)}
.btn.g{border:1px solid rgba(148,163,184,.3);color:#e6e9f2;background:rgba(148,163,184,.06)}.links .cta{padding:9px 16px;border-radius:10px;background:rgba(56,189,248,.14);color:#7dd3fc;border:1px solid rgba(56,189,248,.35)}
.hero{position:relative;padding:86px 0 70px}.pill{display:inline-flex;gap:8px;align-items:center;font-size:13.5px;color:#7dd3fc;border:1px solid rgba(56,189,248,.35);background:rgba(56,189,248,.08);padding:6px 14px;border-radius:99px;margin-bottom:22px}
.pill b{width:8px;height:8px;border-radius:50%;background:#34d399;box-shadow:0 0 0 4px rgba(52,211,153,.2)}
h1{font-size:clamp(36px,6vw,66px);line-height:1.04;letter-spacing:-1.6px;margin:0 0 20px;max-width:860px}.grad{background:linear-gradient(90deg,#38bdf8,#a78bfa 60%,#f0abfc);-webkit-background-clip:text;background-clip:text;color:transparent}
.lead{font-size:clamp(17px,2.1vw,20.5px);color:#aab3c8;max-width:680px;margin:0 0 32px}.row{display:flex;gap:14px;flex-wrap:wrap}
.meta{display:flex;gap:28px;flex-wrap:wrap;margin-top:44px;color:#8b95ab;font-size:14.5px}.meta b{display:block;color:#fff;font-size:22px;letter-spacing:-.4px}
.term{margin-top:54px;border:1px solid rgba(148,163,184,.16);border-radius:16px;background:rgba(15,23,42,.72);overflow:hidden;box-shadow:0 30px 80px rgba(0,0,0,.45)}
.term .bar{display:flex;gap:7px;padding:12px 14px;border-bottom:1px solid rgba(148,163,184,.12)}.term .bar s{width:11px;height:11px;border-radius:50%;background:#334155}
.term pre{margin:0;padding:20px 22px;font:14px/1.75 ui-monospace,SFMono-Regular,Menlo,monospace;color:#cbd5e1;overflow:auto}.k{color:#7dd3fc}.s{color:#86efac}.c{color:#64748b}.n{color:#fca5a5}
section{padding:78px 0}h2{font-size:clamp(28px,3.6vw,40px);letter-spacing:-.8px;margin:0 0 10px}.sub{color:#8b95ab;margin:0 0 38px;max-width:640px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:16px}.card{border:1px solid rgba(148,163,184,.14);background:linear-gradient(180deg,rgba(30,41,59,.55),rgba(15,23,42,.55));border-radius:16px;padding:24px;transition:border-color .2s,transform .2s}
.card:hover{border-color:rgba(56,189,248,.5);transform:translateY(-3px)}.card h3{margin:0 0 6px;font-size:18px}.card p{margin:0;color:#aab3c8;font-size:15px}.num{font:700 13px ui-monospace,Menlo,monospace;color:#7dd3fc;margin-bottom:10px}
.samples{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:18px}.shot{border:1px solid rgba(148,163,184,.16);border-radius:14px;overflow:hidden;background:#0f172a;display:block}
.shot .fr{height:210px;overflow:hidden;position:relative;background:#fff}.shot iframe{width:1280px;height:840px;border:0;transform:scale(.27);transform-origin:0 0;pointer-events:none}
.shot .cap{display:flex;justify-content:space-between;align-items:center;padding:13px 16px;font-weight:600}.shot .cap span{color:#7dd3fc;font-size:14px}
.price{display:grid;grid-template-columns:1.1fr .9fr;gap:22px}@media(max-width:820px){.price{grid-template-columns:1fr}}
.pbox{border:1px solid rgba(56,189,248,.4);border-radius:20px;padding:34px;background:linear-gradient(160deg,rgba(56,189,248,.12),rgba(129,140,248,.08))}.amt{font-size:58px;font-weight:800;letter-spacing:-2px;line-height:1}.amt small{font-size:16px;color:#aab3c8;font-weight:500;letter-spacing:0}
ul.ok{list-style:none;padding:0;margin:22px 0 26px}ul.ok li{padding:7px 0 7px 30px;position:relative;color:#d5dbea}ul.ok li:before{content:"✓";position:absolute;left:0;color:#34d399;font-weight:800}
.form{display:grid;gap:12px}.form input,.form textarea{font:inherit;color:#e6e9f2;background:rgba(15,23,42,.8);border:1px solid rgba(148,163,184,.25);border-radius:12px;padding:13px 15px;width:100%}.form input:focus,.form textarea:focus{outline:0;border-color:#38bdf8}
.hp{position:absolute;left:-9999px}#msg{font-size:14.5px;min-height:20px}details{border-bottom:1px solid rgba(148,163,184,.14);padding:18px 0}summary{cursor:pointer;font-weight:650;font-size:17px;list-style:none}summary::-webkit-details-marker{display:none}details p{color:#aab3c8;margin:10px 0 0}
footer{border-top:1px solid rgba(148,163,184,.12);padding:34px 0;color:#8b95ab;font-size:14px}.fab{position:fixed;right:18px;bottom:18px;background:#22c55e;color:#04121f;font-weight:800;padding:13px 18px;border-radius:99px;box-shadow:0 10px 30px rgba(34,197,94,.35);z-index:30}
</style></head><body><div class="bg"><div class="grid-bg"></div></div>
<header><div class="wrap"><nav><a class="logo" href="${main ? "/" : "#top"}"><i>&lt;/&gt;</i>${brand}</a>
<div class="links"><a href="#work">Samples</a><a href="#how">Process</a><a href="#pricing">Pricing</a><a href="#faq">FAQ</a>${main ? `<a href="/">Software directory</a>` : ""}<a class="cta" href="#contact">Get my website</a></div></nav></div></header>
<main id="top"><section class="hero"><div class="wrap">
<div class="pill"><b></b> Taking new website projects</div>
<h1>Websites that bring <span class="grad">calls, WhatsApp chats and walk-ins</span> to your business.</h1>
<p class="lead">We design and launch fast, mobile-first websites for shops, clinics, salons, coaching classes and professionals across India. One fixed price. No advance.</p>
<div class="row"><a class="btn p" href="#contact">Get my website →</a><a class="btn g" href="#work">See sample designs</a></div>
<div class="meta"><div><b>₹${price}</b>fixed, all inclusive</div><div><b>.in / .com</b>domain + 1 year hosting</div><div><b>₹0</b>advance — pay after go-live</div></div>
<div class="term"><div class="bar"><s></s><s></s><s></s></div><pre><span class="c">// your-business.in — what we ship</span>
<span class="k">const</span> website = {
  design:   <span class="s">"custom, mobile-first"</span>,
  pages:    [<span class="s">"Home"</span>, <span class="s">"About"</span>, <span class="s">"Services"</span>, <span class="s">"Gallery"</span>, <span class="s">"Contact"</span>],
  includes: [<span class="s">"domain"</span>, <span class="s">"hosting"</span>, <span class="s">"SSL"</span>, <span class="s">"Google Map"</span>, <span class="s">"WhatsApp button"</span>, <span class="s">"enquiry form"</span>],
  price:    <span class="s">"₹${price} fixed"</span>,
  advance:  <span class="n">0</span>   <span class="c">// pay only after it is live</span>
};</pre></div></div></section>
<section id="features"><div class="wrap"><h2>Built properly, not from a template dump</h2><p class="sub">Everything a local business needs to look professional online and get found.</p>
<div class="cards">${feats.map(([h, p]) => `<div class="card"><h3>${esc(h)}</h3><p>${esc(p)}</p></div>`).join("")}</div></div></section>
<section id="work"><div class="wrap"><h2>Sample designs</h2><p class="sub">Example layouts for different kinds of businesses. Names shown are samples. Your site is designed around your own brand, photos and services.</p>
<div class="samples">${Object.entries(SAMPLES).map(([k, b]) => `<a class="shot" href="${base}/sample/${k}" target="_blank" rel="noopener"><div class="fr"><iframe loading="lazy" src="${base}/sample/${k}" title="${esc(b.category)} sample" tabindex="-1"></iframe></div><div class="cap">${esc(b.category)}<span>Open →</span></div></a>`).join("")}</div></div></section>
<section id="how"><div class="wrap"><h2>How it works</h2><p class="sub">Four simple steps, mostly on WhatsApp.</p>
<div class="cards">${steps.map(([n, h, p]) => `<div class="card"><div class="num">${n}</div><h3>${esc(h)}</h3><p>${esc(p)}</p></div>`).join("")}</div></div></section>
<section id="pricing"><div class="wrap"><h2>One price. Nothing hidden.</h2><p class="sub">No advance and no surprise bills.</p><div class="price">
<div class="pbox"><div class="amt">₹${price} <small>fixed, one time</small></div><ul class="ok"><li>Custom business website, up to 5 sections/pages</li><li>Your own .in or .com domain for 1 year</li><li>Hosting and SSL (https) for 1 year</li><li>Call, WhatsApp, Google Map and enquiry form</li><li>Works on every phone and computer</li><li>Pay only after the website is live</li></ul><a class="btn p" href="#contact">Start my website →</a></div>
<div class="card" id="contact"><h3>Tell us about your business</h3><p style="margin-bottom:16px">We reply on call or WhatsApp, usually the same day.</p>
<form class="form" id="f"><input name="name" placeholder="Your name" required maxlength="80"><input name="phone" placeholder="Mobile number" required inputmode="tel" maxlength="16"><input name="business" placeholder="Business name and city" maxlength="120"><textarea name="message" rows="3" placeholder="What kind of website do you need?" maxlength="600"></textarea><input class="hp" name="website" tabindex="-1" autocomplete="off"><button class="btn p" type="submit">Send enquiry</button><div id="msg"></div></form>
<p style="margin-top:16px;color:#aab3c8">Or call / WhatsApp: ${phones.map((p) => `<a href="${esc(wa(p))}" target="_blank" rel="noopener" style="color:#7dd3fc;font-weight:700">${esc(p)}</a>`).join(" · ")}</p></div></div></div></section>
<section id="faq"><div class="wrap"><h2>Questions</h2><p class="sub">Straight answers.</p>${faq.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join("")}</div></section></main>
<footer><div class="wrap">© ${new Date().getFullYear()} ${brand} · Mumbai, India · Call / WhatsApp ${esc(phones.join(", "))}<br>Received an email from us and do not want more? Use the link in that email or reply "no".</div></footer>
${phones[0] ? `<a class="fab" href="${esc(wa(phones[0]))}" target="_blank" rel="noopener">WhatsApp us</a>` : ""}
<script>document.getElementById("f").addEventListener("submit",async function(e){e.preventDefault();var m=document.getElementById("msg"),d=Object.fromEntries(new FormData(this));m.style.color="#aab3c8";m.textContent="Sending…";try{var r=await fetch("${base}/enquiry",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(d)});var j=await r.json();if(j.ok){this.reset();m.style.color="#34d399";m.textContent="Thank you! We will call or WhatsApp you shortly."}else{m.style.color="#fca5a5";m.textContent=j.error||"Please try again."}}catch(x){m.style.color="#fca5a5";m.textContent="Could not send. Please call or WhatsApp us."}});</script>
</body></html>`;
}

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
/** Python patch run once on the fileconsult.store hosting shell (adds /web-design, home promo, nav links, tech theme). */
export const FC_PATCH = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "deploy", "fc_patch.py"), "utf8");
