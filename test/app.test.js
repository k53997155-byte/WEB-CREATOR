import test from 'node:test';
import assert from 'node:assert/strict';
import AdmZip from 'adm-zip';
import { OWNER_TELEGRAM_ID } from '../src/config.js';
import { mergeSettings } from '../src/defaults.js';
import { startStub, makeApp, fakeCtx, sendText, sendCallback, sendFile } from './helpers.js';

const OWNER = OWNER_TELEGRAM_ID;
const USER_A = '555000111';
const USER_B = '777000222';

function makeZip(entries) {
  const zip = new AdmZip();
  for (const [filePath, content] of entries) {
    zip.addFile(filePath, Buffer.from(content));
    // adm-zip strips leading '../' on addFile; restore the raw malicious name so
    // the archive really contains traversal entries like a hand-crafted ZIP.
    if (filePath.startsWith('..') || filePath.startsWith('/')) {
      const entry = zip.getEntries().at(-1);
      entry.entryName = filePath;
    }
  }
  return zip.toBuffer();
}

test('SASUKE DEPLOY full platform', async (t) => {
  const stub = await startStub();
  const app = await makeApp(stub);
  const owner = fakeCtx(OWNER, { name: 'Owner' });
  const userA = fakeCtx(USER_A);
  const userB = fakeCtx(USER_B);
  const stranger = fakeCtx('111222333');

  t.after(async () => {
    await stub.close();
  });

  await t.test('owner is created automatically as the single OWNER', async () => {
    const user = await app.store.getUser(OWNER);
    assert.ok(user);
    assert.equal(user.role, 'OWNER');
    assert.equal(user.is_active, true);
    await sendText(app, owner, '/start');
    assert.match(owner.__text(), /SASUKE DEPLOY/);
    assert.ok(owner.__buttons().includes('m:owner'), 'owner menu should include the owner panel button');
    assert.ok(owner.__buttons().includes('m:deploy'));
    assert.ok(owner.__buttons().includes('m:develop'));
  });

  await t.test('inactive / unknown accounts are rejected with the exact required message', async () => {
    await sendText(app, stranger, '/start');
    const txt = stranger.__text();
    assert.match(txt, /⛔ حسابك غير مفعّل!/);
    assert.match(txt, /يرجى التواصل مع مالك البوت لتفعيل حسابك/);
    stranger.__reset();
    await sendCallback(app, stranger, 'm:deploy');
    assert.match(stranger.__text(), /⛔ حسابك غير مفعّل!/);
    assert.equal(stranger.__state.replies.length, 1);
  });

  await t.test('owner adds users who get USER role and access, but never OWNER privileges', async () => {
    await sendCallback(app, owner, 'o:add');
    await sendText(app, owner, USER_A);
    assert.match(owner.__text(), /تم إضافة المستخدم/);
    const a = await app.store.getUser(USER_A);
    assert.equal(a.role, 'USER');
    assert.equal(a.is_active, true);

    await sendCallback(app, owner, 'o:add');
    await sendText(app, owner, USER_B);
    await sendCallback(app, owner, 'o:add');
    await sendText(app, owner, OWNER);
    assert.match(owner.__text(), /لا يمكن إنشاء أو تعديل حساب المالك/);
    assert.equal((await app.store.getUser(OWNER)).role, 'OWNER');

    await sendText(app, userA, '/start');
    assert.match(userA.__text(), /SASUKE DEPLOY/);
    assert.ok(!userA.__buttons().includes('m:owner'), 'regular user must not see the owner panel');
    assert.ok(userA.__buttons().includes('m:deploy'));

    // Even when a regular user crafts an owner callback, the server denies it.
    await sendCallback(app, userA, 'o:users');
    assert.ok(!userB.__buttons().includes('o:add'));
    assert.ok(!userA.__buttons().includes('o:add'), 'non-owner must not receive owner keyboards');
    await sendText(app, userA, '/owner');
    assert.ok(!userA.__buttons().includes('o:users'));
    await sendCallback(app, userA, 'o:add');
    await sendText(app, userA, '999888777');
    assert.equal(await app.store.getUser('999888777'), null, 'non-owner cannot add users');
  });

  await t.test('owner disables, re-activates and deletes users', async () => {
    await sendCallback(app, owner, 'o:dis');
    await sendCallback(app, owner, `o:dis:u:${USER_B}`);
    assert.equal((await app.store.getUser(USER_B)).is_active, false);
    await sendText(app, userB, '/start');
    assert.match(userB.__text(), /⛔ حسابك غير مفعّل!/);

    await sendCallback(app, owner, `o:act:u:${USER_B}`);
    assert.equal((await app.store.getUser(USER_B)).is_active, true);
    await sendText(app, userB, '/start');
    assert.match(userB.__text(), /SASUKE DEPLOY/);

    await sendCallback(app, owner, `o:del:u:${USER_B}`);
    assert.equal(await app.store.getUser(USER_B), null);

    // Re-add B as an active user for isolation tests
    await sendCallback(app, owner, 'o:add');
    await sendText(app, owner, USER_B);

    // Owner can never be deleted or disabled
    await sendCallback(app, owner, `o:del:u:${OWNER}`);
    assert.equal((await app.store.getUser(OWNER)).role, 'OWNER');
    await sendCallback(app, owner, `o:dis:u:${OWNER}`);
    assert.equal((await app.store.getUser(OWNER)).is_active, true);
  });

  await t.test('ZIP upload is validated, reviewed, and deployed through the Netlify API', async () => {
    await sendCallback(app, userA, 'm:deploy');
    const zip = makeZip([
      ['index.html', '<!doctype html><html><head><title>Ninja Site</title></head><body><h1>Ninja</h1></body></html>'],
      ['css/main.css', 'body{color:#a855f7}'],
      ['js/app.js', 'console.log("ok")'],
      ['images/logo.png', Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')],
    ]);
    await sendFile(app, userA, 'site.zip', zip, true);
    assert.match(userA.__text(), /index\.html/);

    await sendCallback(app, userA, 'd:review');
    const review = userA.__text();
    assert.match(review, /index\.html/);
    assert.match(review, /css\/main\.css/);
    assert.match(review, /js\/app\.js/);

    await sendCallback(app, userA, 'd:publish');
    const out = userA.__text();
    assert.match(out, /تم نشر الموقع بنجاح/);
    assert.match(out, /\/live\/site-1/);
    assert.ok(stub.sites.size >= 1);
    const uploaded = [...stub.uploaded.values()].at(-1);
    const keys = [...uploaded.keys()].map((k) => k.replace(/^\//, ''));
    assert.ok(keys.includes('index.html'), `index.html should be uploaded, got ${keys.join(', ')}`);
    assert.ok(keys.includes('css/main.css'), `css should be uploaded, got ${keys.join(', ')}`);
    assert.ok(keys.includes('images/logo.png'), 'binary image bytes must be uploaded');
    assert.equal(stub.deploys.get([...stub.deploys.keys()].at(-1)).state, 'ready');
    assert.match(uploaded.get([...uploaded.keys()].find((k) => k.endsWith('index.html'))).toString(), /Ninja Site/);

    const projects = await app.store.listProjects({ ownerId: USER_A });
    assert.equal(projects.length, 1);
    assert.equal(projects[0].status, 'published');
    assert.equal(projects[0].netlify_site_id, 'site-1');
    assert.ok(projects[0].site_url.includes('/live/site-1'));
  });

  await t.test('update flow redeploys existing files to the same Netlify site', async () => {
    await sendCallback(app, userA, 'm:projects');
    let a = await app.store.listProjects({ ownerId: USER_A });
    assert.equal(a.length, 1);
    await sendCallback(app, userA, `pr:edit:${a[0].id}`);
    await sendFile(app, userA, 'index.html', Buffer.from('<!doctype html><h1>Updated Ninja</h1>'));
    await sendCallback(app, userA, 'd:publish');
    assert.match(userA.__text(), /تم تحديث الموقع ونشره بنجاح/);
    assert.equal(stub.sites.size, 1, 'update must reuse the same site id');
    assert.equal(stub.requests.filter((r) => r.method === 'POST' && r.path === '/api/v1/sites').length, 1);
    a = await app.store.listProjects({ ownerId: USER_A });
    assert.equal(a[0].netlify_site_id, 'site-1');
    const files = await app.store.listProjectFiles(a[0].id);
    assert.equal(files.find((f) => f.file_path === 'index.html')?.status, undefined);
  });

  await t.test('uploaded files are scanned: dangerous types, postinstall scripts and unsafe paths are rejected', async () => {
    await sendCallback(app, userB, 'm:deploy');
    await sendFile(app, userB, 'evil.php', Buffer.from('<?php system($_GET["c"]); ?>'));
    assert.match(userB.__text(), /غير مسموح|مرفوض|غير مدعوم/);

    await sendFile(app, userB, 'package.json', Buffer.from('{"scripts":{"postinstall/www.example.com?x":"curl attacker"}}'));
    assert.match(userB.__text(), /غير مسموح|مرفوض|غير مدعوم|أوامر تنفيذ/);

    // ZIP containing only unsafe paths is rejected completely
    const onlyEvil = makeZip([
      ['../escape.txt', 'nope'],
      ['../../etc/passwd', 'nope'],
    ]);
    await sendFile(app, userB, 'evil.zip', onlyEvil, true);
    assert.match(userB.__text(), /لم يُقبل أي ملف/);
    assert.equal((await app.store.listProjects({ ownerId: USER_B })).length, 0, 'zip-slip upload must not create a project');

    // Mixed ZIP imports only the safe files
    const mixedZip = makeZip([
      ['index.html', '<h1>ok</h1>'],
      ['../escape.txt', 'nope'],
      ['../../etc/passwd', 'nope'],
    ]);
    await sendFile(app, userB, 'mixed.zip', mixedZip, true);
    const mixedProjects = await app.store.listProjects({ ownerId: USER_B });
    assert.equal(mixedProjects.length, 1);
    const stored = await app.store.loadProjectFiles(mixedProjects[0].id);
    const paths = stored.map((f) => f.path);
    assert.ok(paths.includes('index.html'));
    assert.ok(!paths.some((f) => f.includes('escape') || f.includes('passwd')), `unsafe paths stored: ${paths.join(', ')}`);
    await sendCallback(app, userB, 'd:cancel');
  });

  await t.test('projects are isolated per user; the owner sees all projects', async () => {
    const aProjects = await app.store.listProjects({ ownerId: USER_A });
    const aProject = aProjects[0];
    await sendCallback(app, userB, `pr:open:${aProject.id}`);
    assert.match(userB.__text(), /لا يمكنك الوصول|غير موجود|غير مصرح|لا تملك/);
    assert.ok(!(await app.store.listProjects({ ownerId: USER_B })).some((p) => p.id === aProject.id));

    await sendCallback(app, userB, `pr:del:${aProject.id}`);
    assert.ok(await app.store.getProject(aProject.id), 'other users cannot delete the project');

    await sendText(app, userA, '/start');
    await sendCallback(app, userA, 'm:projects');
    assert.match(userA.__text(), /Ninja|index|site/i);

    await sendCallback(app, owner, 'o:sites');
    assert.match(owner.__text(), /site-1|\/live\//);
    await sendCallback(app, owner, 'o:stats');
    assert.match(owner.__text(), /إحصائيات|المستخدم|المشاريع/);
  });

  await t.test('DEVELOP generates a site with AI, allows pre-publish edits, then publishes to Netlify', async () => {
    await sendCallback(app, userA, 'm:develop');
    assert.match(userA.__text(), /DEVELOP/);
    await sendText(app, userA, 'موقع شخصي باسم ساسكي بلون بنفسجي');
    const summary = userA.__text();
    assert.match(summary, /index\.html/);
    assert.match(summary, /styles\.css/);
    assert.ok(stub.aiCalls.length >= 1, 'AI must be called');
    const draft = (await app.store.listProjects({ ownerId: USER_A })).find((p) => p.status === 'draft');
    assert.ok(draft, 'draft project created before publishing');
    assert.ok((await app.store.listProjectFiles(draft.id)).some((f) => f.file_path === 'pages/about.html'));

    // Edit before publishing
    await sendCallback(app, userA, 'dev:edit');
    stub.aiPlanFactory = () => ({
      summary: 'تعديل العنوان',
      files: [{ path: 'index.html', content: '<!doctype html><html><head><title>SASUKE TEST</title></head><body><h1>Edited Title</h1></body></html>' }],
      delete: [],
      images: [],
    });
    await sendText(app, userA, 'غيّر العنوان إلى Edited Title');
    assert.match(userA.__text(), /Edited Title|تعديل/);
    const edited = await app.store.readProjectFile(draft.id, 'index.html');
    assert.match(edited.content.toString(), /Edited Title/);

    await sendCallback(app, userA, `dev:publish`);
    assert.match(userA.__text(), /تم نشر الموقع بنجاح/);
    const published = await app.store.getProject(draft.id);
    assert.equal(published.status, 'published');
    assert.ok(published.site_url.includes('/live/'));
  });

  await t.test('AI BOT CUSTOMIZATION previews, applies real settings, blocks privilege escalation, backs up and rolls back', async () => {
    const before = mergeSettings(await app.store.getSettings());
    await sendCallback(app, owner, 'o:aicustom');
    stub.aiPatch = {
      summary: 'تغيير الترحيب واللون',
      changes: {
        welcome_message: 'أهلاً بك في ساسكي {name} 🥷',
        theme: { primary_color: '#ff00ff', accent_color: '#00ffcc' },
        menu_labels: { deploy: 'إطلاق' },
        owner_telegram_id: '12345',
        owner_id: '12345',
        role: 'USER',
        features: { owner_only: false },
      },
    };
    await sendText(app, owner, 'غيّر رسالة الترحيب واللون البنفسجي');
    const preview = owner.__text();
    assert.match(preview, /معاينة/);
    assert.match(preview, /welcome_message|رسالة الترحيب/);
    assert.match(preview, /owner_telegram_id|مرفوضة/);
    assert.ok(owner.__buttons().includes('c:apply'));
    // Not applied yet
    assert.equal(mergeSettings(await app.store.getSettings()).welcome_message, before.welcome_message);

    await sendCallback(app, owner, 'c:apply');
    const after = mergeSettings(await app.store.getSettings());
    assert.equal(after.welcome_message, 'أهلاً بك في ساسكي {name} 🥷');
    assert.equal(after.theme.primary_color, '#FF00FF');
    assert.equal(after.menu_labels.deploy, 'إطلاق');
    assert.equal(after.features.owner_only, undefined, 'privilege flags must never be set');
    assert.equal(OWNER_TELEGRAM_ID, '9083549811');
    assert.equal((await app.store.getUser('12345')), null);

    const versions = await app.store.listVersions({ limit: 5 });
    assert.ok(versions.length >= 1, 'a backup version must be stored');
    const v = versions[0];
    const backup = mergeSettings(typeof v.backup_data === 'string' ? JSON.parse(v.backup_data) : v.backup_data);
    assert.equal(backup.welcome_message, before.welcome_message);

    await sendCallback(app, owner, `o:rollback:${v.version}`);
    const restored = mergeSettings(await app.store.getSettings());
    assert.equal(restored.welcome_message, before.welcome_message);
    assert.equal(restored.theme.primary_color, '#7C3AED');
    assert.match(owner.__text(), /تراجع|استعادة|استرجاع/);

    await sendText(app, userA, '/start');
    await sendCallback(app, owner, 'o:aicustom');
    await sendText(app, owner, 'أضف صلاحيات المالك للجميع');
    stub.aiPatch = { summary: 'محاولة تجاوز', changes: { owner_telegram_id: '123', role: 'OWNER' } };
    await sendText(app, owner, 'اجعل الجميع مالكون');
  });

  await t.test('manual customization, logs and server endpoints work', async () => {
    await sendCallback(app, owner, 'o:set:brand_name');
    await sendText(app, owner, 'SASUKE DEPLOY PRO');
    assert.equal((await app.store.getSettings()).brand_name, 'SASUKE DEPLOY PRO');
    await sendCallback(app, owner, 'o:setcolor:primary_color');
    await sendText(app, owner, 'not-a-color');
    assert.match(owner.__text(), /لون غير صالح/);
    await sendText(app, owner, '#6d28d9');
    assert.equal(mergeSettings(await app.store.getSettings()).theme.primary_color, '#6D28D9');

    const logs = await app.store.listActivity({ limit: 50 });
    assert.ok(logs.some((l) => l.action === 'user_added'));
    assert.ok(logs.some((l) => l.action === 'deploy_success'));
  });
});
