# Run once on the fileconsult.store hosting shell. Idempotent; backs up first; PHP lint + rollback.
import re, os, subprocess, tarfile, time, urllib.request, sys
root = os.path.expanduser("~/domains/fileconsult.store/public_html"); os.chdir(root)
files = ["index.php", "inc/layout.php", "assets/style.css"]
bak = os.path.expanduser("~/domains/fileconsult.store/fc_bak_webstudio_%s.tgz" % time.strftime("%Y%m%d_%H%M%S"))
with tarfile.open(bak, "w:gz") as t:
    for f in files: t.add(f)
orig = {f: open(f, encoding="utf-8").read() for f in files}
new = dict(orig); done = []
html = urllib.request.urlopen("https://go.fileconsult.store/studio-export", timeout=30).read().decode("utf-8")
assert "FileConsult Web Studio" in html and len(html) > 8000
open("inc/webstudio.html", "w", encoding="utf-8").write(html); done.append("page")
s = new["index.php"]
if "'/web-design'" not in s:
    a = "elseif ($path === '/search') {"
    assert s.count(a) == 1, "route anchor"
    s = s.replace(a, "elseif ($path === '/web-design') {\n    header('Content-Type: text/html; charset=utf-8');\n    readfile(__DIR__ . '/inc/webstudio.html');\n    exit;\n}\n" + a); done.append("route")
if "ws-promo" not in s:
    promo = '<section class="section ws-promo"><div><span class="ws-tag">NEW &middot; FileConsult Web Studio</span><h2>Need a website for your business?</h2><p>We design fast, mobile-friendly business websites. Rs 4,999 fixed with .in/.com domain and 1 year hosting. No advance &mdash; pay after it is live.</p></div><div class="ws-actions"><a class="hero-btn" href="/web-design">See details &rarr;</a><a class="hero-btn ghost" href="https://wa.me/918839635379" target="_blank" rel="noopener">WhatsApp us</a></div></section>'
    s, n = re.subn(r"(</dl>\s*</section>)(\s*<section class=\"section\">\s*<div class=\"section-head\"><h2>' \. e\(t\('home_pros_h'\)\))", lambda m: m.group(1) + "\n" + promo + m.group(2), s, count=1)
    assert n == 1, "home anchor"; done.append("home")
new["index.php"] = s
s = new["inc/layout.php"]
if "/web-design" not in s:
    s, n = re.subn(r"(<a href=\"/guides\"<\?= \$nav === '/guides'[^\n]*</a>)", lambda m: m.group(1) + '\n<a href="/web-design" class="nav-ws">Website Design</a>', s, count=1)
    assert n == 1, "nav anchor"
    a = "<a href=\"/contact\"><?= e(t('contact')) ?></a>"
    if a in s: s = s.replace(a, a + '\n<a href="/web-design">Website Design</a>', 1)
    done.append("nav")
s = s.replace("style.css?v=10", "style.css?v=11").replace('name="theme-color" content="#0c7d61"', 'name="theme-color" content="#070b16"')
new["inc/layout.php"] = s
s = new["assets/style.css"]
if "TECH THEME" not in s:
    s += """
/* TECH THEME 2026-12-11 (dark developer look; remove this block to go back) */
:root{--bg:#070b16;--card:#0f172a;--text:#e6e9f2;--muted:#94a3b8;--line:#1e293b;--brand:#38bdf8;--brand-dark:#0ea5e9;--accent:#a78bfa;--shadow:0 8px 30px rgba(0,0,0,.25)}
body{background:radial-gradient(900px 480px at 88% -8%,rgba(56,189,248,.14),transparent 60%),radial-gradient(700px 460px at -8% 12%,rgba(129,140,248,.16),transparent 60%),var(--bg);background-attachment:fixed;font-family:Inter,"Segoe UI",system-ui,-apple-system,Roboto,sans-serif;-webkit-font-smoothing:antialiased}
.topbar{background:rgba(7,11,22,.84);backdrop-filter:blur(14px)}
.logo-mark{background:linear-gradient(135deg,#38bdf8,#818cf8);color:#04121f}
.search button,.btn-primary,.dl-btn,.chip.on{background:linear-gradient(135deg,#38bdf8,#818cf8);color:#04121f;border-color:transparent}
.search button:hover,.btn-primary:hover,.dl-btn:hover{background:linear-gradient(135deg,#7dd3fc,#a5b4fc)}
.dl-btn{box-shadow:0 8px 26px rgba(56,189,248,.28)}
.hero,.prof-head{background:radial-gradient(900px 340px at 88% -10%,rgba(56,189,248,.28),transparent 60%),linear-gradient(120deg,#0b1224 0%,#111c3a 45%,#1e1b4b 100%);border:1px solid rgba(56,189,248,.25)}
.hero h1{background:linear-gradient(90deg,#fff,#bae6fd 60%,#c4b5fd);-webkit-background-clip:text;background-clip:text;color:transparent}
.hero-btn{background:linear-gradient(135deg,#38bdf8,#818cf8);color:#04121f}
.hero-btn.ghost{background:rgba(148,163,184,.08);color:#e6e9f2;box-shadow:inset 0 0 0 1px rgba(148,163,184,.35)}
.card,.row,.panel,.prof-tile,.cat-tile,.bulk-group,.driver-src{background:linear-gradient(180deg,rgba(30,41,59,.55),rgba(15,23,42,.72))}
.card:hover,.row:hover,.prof-tile:hover,.cat-tile:hover{box-shadow:0 10px 30px rgba(56,189,248,.12)}
.badge{background:rgba(56,189,248,.14);color:#7dd3fc}.badge.trial{background:rgba(251,191,36,.14);color:#fcd34d}.badge.paid{background:rgba(248,113,113,.14);color:#fca5a5}
.form-error{background:rgba(248,113,113,.12);color:#fca5a5}.lang-suggest{background:#0f172a;color:#bae6fd}
.link,.crumbs a,.section-head a,.share-bar a,.old-list a{color:#7dd3fc}.pros h3{color:#34d399}.footer{background:#060913}
.nav a.nav-ws{color:#7dd3fc;font-weight:700}
.ws-promo{display:flex;flex-wrap:wrap;gap:18px 28px;align-items:center;justify-content:space-between;padding:26px 28px;border-radius:18px;border:1px solid rgba(56,189,248,.4);background:linear-gradient(160deg,rgba(56,189,248,.13),rgba(129,140,248,.10))}
.ws-promo h2{margin:6px 0;font-size:24px}.ws-promo p{margin:0;color:var(--muted);max-width:640px}.ws-tag{font-size:12.5px;font-weight:700;letter-spacing:.4px;color:#7dd3fc}.ws-actions{display:flex;gap:10px;flex-wrap:wrap}
"""
    done.append("theme")
new["assets/style.css"] = s
for f in files:
    if new[f] != orig[f]: open(f, "w", encoding="utf-8").write(new[f])
bad = [f for f in ["index.php", "inc/layout.php"] if subprocess.run(["php", "-l", f], capture_output=True).returncode != 0]
if bad:
    for f in files: open(f, "w", encoding="utf-8").write(orig[f])
    print("FC_PATCH_ROLLED_BACK lint failed:", bad); sys.exit(1)
print("FC_PATCH_OK", ",".join(done), "backup:", os.path.basename(bak))
