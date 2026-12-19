import http from 'node:http';
import { mergeSettings } from './defaults.js';

function esc(v) {
  return String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

const NINJA_LOGO = `<svg viewBox="0 0 120 120" width="86" height="86" aria-hidden="true">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="{primary}"/><stop offset="100%" stop-color="{accent}"/>
    </linearGradient>
  </defs>
  <circle cx="60" cy="60" r="56" fill="{bg}" stroke="url(#g)" stroke-width="4"/>
  <path d="M22 46 q38 -16 76 0 v10 q-38 -14 -76 0 z" fill="url(#g)"/>
  <path d="M30 62 q30 -10 60 0 q-30 22 -60 0 z" fill="#0b0614"/>
  <circle cx="46" cy="63" r="5" fill="{primary}"/>
  <circle cx="74" cy="63" r="5" fill="{accent}"/>
  <path d="M24 42 q36 -22 72 0" stroke="url(#g)" stroke-width="3" fill="none" opacity="0.6"/>
</svg>`;

function statusPage(settings, info) {
  const t = settings.theme || {};
  const primary = /^#[0-9a-fA-F]{3,8}$/.test(t.primary_color || '') ? t.primary_color : '#7c3aed';
  const accent = /^#[0-9a-fA-F]{3,8}$/.test(t.accent_color || '') ? t.accent_color : '#a855f7';
  const bg = /^#[0-9a-fA-F]{3,8}$/.test(t.background_color || '') ? t.background_color : '#0b0614';
  const text = /^#[0-9a-fA-F]{3,8}$/.test(t.text_color || '') ? t.text_color : '#f5f3ff';
  const brand = esc(settings.brand_name || 'SASUKE DEPLOY');
  const logo = NINJA_LOGO.replaceAll('{primary}', primary).replaceAll('{accent}', accent).replaceAll('{bg}', bg);
  const status = (ok) => (ok ? '<span class="ok">✅ مُهيأ</span>' : '<span class="warn">⚠️ يحتاج إضافة المفتاح</span>');

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${brand}</title>
<style>
  :root { --primary:${primary}; --accent:${accent}; --bg:${bg}; --text:${text}; }
  * { box-sizing:border-box; }
  body { margin:0; min-height:100vh; font-family:"Segoe UI",Tahoma,system-ui,sans-serif; color:var(--text);
    background: radial-gradient(1200px 600px at 80% -10%, color-mix(in srgb, var(--primary) 35%, transparent), transparent 60%), var(--bg); }
  .wrap { max-width:860px; margin:0 auto; padding:48px 20px 64px; }
  .hero { display:flex; align-items:center; gap:20px; }
  h1 { margin:0; font-size:2.2rem; letter-spacing:.06em; background:linear-gradient(90deg,var(--primary),var(--accent)); -webkit-background-clip:text; background-clip:text; color:transparent; }
  .sub { opacity:.8; margin-top:4px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:14px; margin-top:30px; }
  .card { background:rgba(255,255,255,.04); border:1px solid color-mix(in srgb, var(--primary) 45%, transparent); border-radius:18px; padding:18px 20px; }
  .card h3 { margin:0 0 8px; font-size:1rem; color:var(--accent); }
  .ok { color:#34d399; } .warn { color:#fbbf24; }
  .steps { margin-top:28px; background:rgba(255,255,255,.04); border:1px solid color-mix(in srgb, var(--accent) 40%, transparent); border-radius:18px; padding:20px 22px; line-height:1.9; }
  code { background:rgba(255,255,255,.08); padding:2px 7px; border-radius:6px; direction:ltr; display:inline-block; }
  .btn { display:inline-block; margin-top:22px; padding:13px 26px; border-radius:999px; font-weight:700; color:#fff; text-decoration:none;
    background:linear-gradient(90deg,var(--primary),var(--accent)); box-shadow:0 10px 30px color-mix(in srgb, var(--primary) 45%, transparent); }
  footer { margin-top:40px; opacity:.55; font-size:.85rem; }
</style></head>
<body><div class="wrap">
  <div class="hero">${logo}<div><h1>${brand}</h1><div class="sub">منصة إنشاء ونشر المواقع بإنتاجية الذكاء الاصطناعي — عبر تيليجرام</div></div></div>
  <div class="grid">
    <div class="card"><h3>البوت</h3>${status(info.botConfigured)}<div class="sub">TELEGRAM_BOT_TOKEN</div></div>
    <div class="card"><h3>Netlify</h3>${status(info.netlifyConfigured)}<div class="sub">NETLIFY_ACCESS_TOKEN</div></div>
    <div class="card"><h3>الذكاء الاصطناعي</h3>${status(info.aiConfigured)}<div class="sub">AI_API_KEY</div></div>
    <div class="card"><h3>قاعدة البيانات</h3>${info.storeKind === 'supabase' ? '<span class="ok">✅ Supabase</span>' : '<span class="warn">⚠️ تخزين محلي مؤقت</span>'}<div class="sub">SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY</div></div>
  </div>
  <div class="steps">
    <b>طريقة التشغيل:</b><br/>
    1) ضع المفاتيح في <code>Settings → Environment variables</code> (لا تشاركها مع أحد).<br/>
    2) شغّل SQL الموجود في <code>supabase/schema.sql</code> داخل مشروع Supabase.<br/>
    3) افتح تيليجرام وابحث عن بوتك ثم اضغط ابدأ — حساب المالك <code>${esc(info.ownerId)}</code> يفتح كل اللوحات تلقائياً.
  </div>
  <a class="btn" href="https://t.me/BotFather" target="_blank" rel="noopener">إنشاء البوت في BotFather</a>
  <footer>${brand} · حالة الخدمة: تعمل الآن — ${esc(String(info.time))}</footer>
</div></body></html>`;
}

export function createServer({ app }) {
  const { config, store, netlify, ai, storeKind } = app;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    try {
      if (url.pathname === '/healthz' || url.pathname === '/health') {
        const body = JSON.stringify({
          ok: true,
          service: 'sasuke-deploy',
          bot_configured: Boolean(config.botToken),
          netlify_configured: Boolean(netlify.configured),
          ai_configured: Boolean(ai.configured),
          store: storeKind,
          uptime_sec: Math.round(process.uptime()),
        });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(body);
        return;
      }
      if (url.pathname === '/' || url.pathname === '/status') {
        const settings = mergeSettings(await store.getSettings());
        const html = statusPage(settings, {
          botConfigured: Boolean(config.botToken),
          netlifyConfigured: Boolean(netlify.configured),
          aiConfigured: Boolean(ai.configured),
          storeKind,
          ownerId: config.ownerId,
          time: new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC',
        });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'not_found' }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'internal_error' }));
      console.error('server error:', err?.message || err);
    }
  });

  return server;
}
