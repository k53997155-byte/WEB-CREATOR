import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/app.js';

/** Local contract stub for the Netlify API and an OpenAI-compatible AI API. */
export async function startStub() {
  const stub = {
    sites: new Map(),
    deploys: new Map(),
    uploaded: new Map(), // deployId -> Map(path -> Buffer)
    siteSeq: 0,
    deploySeq: 0,
    requests: [],
    aiCalls: [],
    aiScenario: 'site',
    aiPatch: null,
    aiPlanFactory: null,
    base: '',
  };

  const readBody = (req) =>
    new Promise((resolve) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => resolve(Buffer.concat(chunks)));
    });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    const send = (status, obj, raw = false) => {
      res.writeHead(status, { 'Content-Type': raw ? 'text/html; charset=utf-8' : 'application/json' });
      res.end(raw ? obj : JSON.stringify(obj));
    };
    try {
      // Published site endpoint (used by verifyDeployment)
      if (p.startsWith('/live/')) return send(200, '<!doctype html><h1>live</h1>', true);

      // ---- Netlify stub
      if (p === '/api/v1/sites' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString() || '{}');
        const id = `site-${++stub.siteSeq}`;
        const site = { id, name: body.name || id, ssl_url: `${stub.base}/live/${id}`, url: `${stub.base}/live/${id}` };
        stub.sites.set(id, site);
        stub.requests.push({ method: 'POST', path: p, body });
        return send(200, site);
      }
      if (p.startsWith('/api/v1/sites/') && req.method === 'GET' && !p.includes('/deploys')) {
        const id = p.split('/')[4];
        const site = stub.sites.get(id);
        return site ? send(200, site) : send(404, { message: 'not found' });
      }
      if (p.startsWith('/api/v1/sites/') && req.method === 'DELETE') {
        const id = p.split('/')[4];
        stub.sites.delete(id);
        res.writeHead(204);
        return res.end();
      }
      if (/^\/api\/v1\/sites\/[^/]+\/deploys$/.test(p) && req.method === 'POST') {
        const siteId = p.split('/')[4];
        const body = JSON.parse((await readBody(req)).toString() || '{}');
        const id = `dep-${++stub.deploySeq}`;
        const required = Object.values(body.files || {});
        const deploy = {
          id,
          site_id: siteId,
          state: 'processing',
          required,
          ssl_url: `${stub.base}/live/${siteId}`,
          url: `${stub.base}/live/${siteId}`,
        };
        stub.deploys.set(id, deploy);
        stub.uploaded.set(id, new Map());
        return send(200, deploy);
      }
      if (/^\/api\/v1\/deploys\/[^/]+\/files\//.test(p) && req.method === 'PUT') {
        const parts = p.split('/');
        const deployId = parts[4];
        const filePath = decodeURIComponent(parts.slice(6).join('/'));
        const body = await readBody(req);
        const deploy = stub.deploys.get(deployId);
        if (!deploy) return send(404, { message: 'no deploy' });
        stub.uploaded.get(deployId).set(filePath, body);
        if (stub.uploaded.get(deployId).size >= deploy.required.length) deploy.state = 'ready';
        return send(200, { ok: true });
      }
      if (/^\/api\/v1\/deploys\/[^/]+$/.test(p) && req.method === 'GET') {
        const deploy = stub.deploys.get(p.split('/')[4]);
        return deploy ? send(200, deploy) : send(404, { message: 'not found' });
      }

      // ---- AI stub (chat completions)
      if (p === '/v1/chat/completions' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)).toString() || '{}');
        stub.aiCalls.push(body);
        const sys = body.messages?.[0]?.content || '';
        const userMsg = body.messages?.[1]?.content || '';
        let content;
        if (userMsg.includes('Current bot settings JSON') || sys.includes('AI bot customizer')) {
          content = JSON.stringify(stub.aiPatch || { summary: 'تغيير', changes: {} });
        } else {
          const plan = stub.aiPlanFactory
            ? stub.aiPlanFactory(body)
            : {
                name: 'sasuke-test-site',
                summary: 'موقع اختبار',
                files: [
                  { path: 'index.html', content: '<!doctype html><html><head><title>SASUKE TEST</title><link rel="stylesheet" href="styles.css"></head><body><h1>SASUKE</h1><script src="script.js"></script></body></html>' },
                  { path: 'styles.css', content: 'body{background:#0b0614;color:#fff}' },
                  { path: 'script.js', content: 'console.log("sasuke")' },
                  { path: 'pages/about.html', content: '<!doctype html><h1>About</h1>' },
                ],
              };
          content = JSON.stringify(plan);
        }
        return send(200, { choices: [{ message: { role: 'assistant', content } }] });
      }

      return send(404, { message: `stub: unknown ${req.method} ${p}` });
    } catch (err) {
      return send(500, { message: String(err?.message || err) });
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  stub.base = `http://127.0.0.1:${port}`;
  stub.close = () => new Promise((resolve) => server.close(resolve));
  return stub;
}

export async function makeApp(stub, env = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'sasuke-test-'));
  const config = loadConfig({
    DATA_DIR: dataDir,
    TELEGRAM_BOT_TOKEN: '',
    NETLIFY_ACCESS_TOKEN: 'test-netlify-token',
    NETLIFY_API_BASE: `${stub.base}/api/v1`,
    NETLIFY_POLL_INTERVAL_MS: '5',
    NETLIFY_POLL_TIMEOUT_MS: '3000',
    AI_API_KEY: 'test-ai-key',
    AI_BASE_URL: `${stub.base}/v1`,
    AI_MODEL: 'test-model',
    ...env,
  });
  const app = await createApp(config);
  return app;
}

export function fakeCtx(telegramId, { name = 'Test User', text = '' } = {}) {
  const state = {
    replies: [],
    answers: [],
    callbackData: null,
    lastMessageId: 0,
  };
  const ctx = {
    from: { id: Number(telegramId), username: `u${telegramId}`, first_name: name },
    chat: { id: Number(telegramId) },
    message: { text, message_id: 1 },
    get callbackQuery() {
      return state.callbackData === null ? undefined : { data: state.callbackData, id: 'cb1' };
    },
    async reply(msg, extra = {}) {
      const id = state.replies.length + 1;
      state.replies.push({ text: msg, extra, message_id: id });
      return { message_id: id, text: msg };
    },
    async answerCallbackQuery(x) {
      state.answers.push(x || {});
      return true;
    },
    async editMessageText(msg, extra = {}) {
      state.replies.push({ text: msg, extra, edit: true, message_id: ctx.message.message_id });
      return { message_id: ctx.message.message_id, text: msg };
    },
    async deleteMessage() {
      return true;
    },
    __state: state,
    __text() {
      return state.replies.map((r) => r.text).join('\n');
    },
    __buttons() {
      const out = [];
      for (const r of state.replies) {
        const rows = r.extra?.reply_markup?.inline_keyboard || [];
        for (const row of rows) for (const b of row) if (b.callback_data) out.push(b.callback_data);
      }
      return out;
    },
    __reset() {
      state.replies = [];
      state.answers = [];
      state.callbackData = null;
    },
  };
  return ctx;
}

export async function sendText(app, ctx, txt) {
  ctx.__state.callbackData = null;
  ctx.message.text = txt;
  await app.handlers.handleText(ctx);
  return ctx;
}

export async function sendCallback(app, ctx, data) {
  ctx.__state.callbackData = data;
  ctx.__state.replies = [];
  await app.handlers.handleCallback(ctx);
  return ctx;
}

export async function sendFile(app, ctx, fileName, content, isZip = false) {
  ctx.__state.callbackData = null;
  await app.handlers.handleFile(ctx, { fileName, content, isZip });
  return ctx;
}
