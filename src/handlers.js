import { isOwnerId, hasNetlify } from './config.js';
import { mergeSettings } from './defaults.js';
import { BusyError } from './security/limits.js';
import { FileSecurityError, formatBytes } from './security/files.js';
import { extractZip } from './security/zip.js';
import { NetlifyError } from './services/netlify.js';
import { CustomizationError, describePatch, sanitizePatch } from './services/customizer.js';
import { SiteGenerationError } from './services/site-generator.js';
import {
  inactiveMessage,
  renderWelcome,
  deployHelpText,
  reviewText,
  developSummaryText,
  projectLine,
  userSettingsText,
  helpText,
  ownerPanelText,
  ownerUsersText,
  ownerStatsText,
  ownerSitesText,
  activityText,
  customizeMenuText,
  aiCustomizePromptText,
} from './ui/texts.js';
import {
  kb,
  btn,
  urlBtn,
  mainMenuKeyboard,
  cancelKeyboard,
  deployUploadKeyboard,
  deployReviewKeyboard,
  developReviewKeyboard,
  projectsListKeyboard,
  projectDetailKeyboard,
  confirmDeleteKeyboard,
  ownerPanelKeyboard,
  ownerUsersKeyboard,
  userActionListKeyboard,
  ownerSitesKeyboard,
  ownerSiteDetailKeyboard,
  ownerSettingsKeyboard,
  customizeMenuKeyboard,
  themeKeyboard,
  versionsKeyboard,
  proposalKeyboard,
  rollbackAppliedKeyboard,
  backToMainKeyboard,
} from './ui/keyboards.js';

class UserError extends Error {}

const MAX_TG_TEXT = 4000;

function esc(v) {
  return String(v ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function chunkText(text) {
  const s = String(text || '');
  if (s.length <= MAX_TG_TEXT) return [s];
  const out = [];
  for (let i = 0; i < s.length && out.length < 6; i += MAX_TG_TEXT) out.push(s.slice(i, i + MAX_TG_TEXT));
  return out;
}

export function createHandlers({ config, store, storeKind = 'local', netlify, ai, generator, customizer, limiter }) {
  const sessions = new Map();

  function sessionFor(id) {
    const key = String(id);
    let s = sessions.get(key);
    if (!s) {
      s = {
        mode: null,
        pendingKey: null,
        files: new Map(),
        replacingProjectId: null,
        draftProjectId: null,
        pendingProjectId: null,
        proposal: null,
        lastDescription: null,
      };
      sessions.set(key, s);
    }
    return s;
  }

  async function send(ctx, text, keyboard = null) {
    const parts = chunkText(text);
    let last = null;
    for (let i = 0; i < parts.length; i++) {
      const extra = { parse_mode: 'HTML', link_preview_options: { is_disabled: true } };
      if (keyboard && i === parts.length - 1) extra.reply_markup = keyboard;
      try {
        last = await ctx.reply(parts[i], extra);
      } catch {
        // Fall back to plain text if Telegram rejects the HTML entities.
        last = await ctx.reply(parts[i].replace(/<[^>]+>/g, '').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'), { ...extra, parse_mode: undefined });
      }
    }
    return last;
  }

  async function answer(ctx, text = '', extra = {}) {
    if (typeof ctx.answerCallbackQuery === 'function') {
      try {
        await ctx.answerCallbackQuery({ text: text ? String(text).slice(0, 190) : undefined, ...extra });
      } catch {
        /* ignore expired callback queries */
      }
    }
  }

  function resetTransient(session) {
    session.mode = null;
    session.pendingKey = null;
    session.proposal = null;
  }

  async function loadSettings() {
    return mergeSettings(await store.getSettings());
  }

  /** Server-side authorisation for every incoming update. */
  async function authorize(telegramId) {
    const id = String(telegramId);
    const settings = await loadSettings();
    if (isOwnerId(id)) {
      let user = await store.getUser(id);
      if (!user || user.role !== 'OWNER' || !user.is_active) {
        user = await store.ensureOwner();
      }
      return { allowed: true, isOwner: true, user, settings };
    }
    const user = await store.getUser(id);
    if (!user || !user.is_active) {
      return { allowed: false, isOwner: false, user: user || null, settings };
    }
    return { allowed: true, isOwner: false, user: { ...user, role: 'USER' }, settings };
  }

  async function rejectInactive(ctx, settings) {
    await send(ctx, inactiveMessage(settings));
  }

  async function denyUnlessOwner(ctx, auth) {
    if (auth.isOwner) return false;
    await answer(ctx, '⛔ هذا القسم خاص بمالك البوت فقط');
    await send(ctx, '⛔ هذا القسم خاص بمالك البوت فقط.');
    await store.logActivity({ telegram_id: auth.user?.telegram_id ?? ctx.from?.id ?? null, action: 'owner_area_denied', details: {} });
    return true;
  }

  async function showHome(ctx, auth) {
    const { settings, isOwner } = auth;
    const name = ctx.from?.first_name || '';
    await send(ctx, renderWelcome(settings, { name, isOwner }), mainMenuKeyboard(settings, isOwner));
  }

  // ------------------------------------------------------------------ publishing
  async function publishFiles({ actorId, project, files }) {
    if (!netlify.configured) {
      throw new UserError('⚠️ النشر على Netlify غير مهيأ على الخادم: أضف NETLIFY_ACCESS_TOKEN في الإعدادات.');
    }
    if (!files.length) throw new UserError('لا توجد ملفات للنشر.');
    if (!files.some((f) => f.path === 'index.html')) {
      throw new UserError('❌ يجب وجود ملف index.html في جذر الموقع قبل النشر.');
    }
    try {
      let siteId = project.netlify_site_id;
      if (!siteId) {
        const site = await netlify.createSite(project.name);
        siteId = site.id;
        project = await store.updateProject(project.id, {
          netlify_site_id: siteId,
          site_url: site.ssl_url || site.url || null,
          status: 'deploying',
        });
      } else {
        project = await store.updateProject(project.id, { status: 'deploying' });
      }
      const dep = await netlify.deploy(siteId, files);
      const verified = await netlify.verifyDeployment(siteId, dep.url);
      const url = verified.url || dep.url;
      await store.updateProject(project.id, { site_url: url, status: 'published' });
      await store.addDeployment({ project_id: project.id, status: 'success', deployment_url: url });
      await store.logActivity({
        telegram_id: actorId,
        action: 'deploy_success',
        details: { project_id: project.id, url, files: files.length },
      });
      return { url, siteId };
    } catch (err) {
      await store.updateProject(project.id, { status: 'failed' });
      await store
        .addDeployment({ project_id: project.id, status: 'failed', deployment_url: null })
        .catch(() => {});
      await store
        .logActivity({ telegram_id: actorId, action: 'deploy_failed', details: { project_id: project.id, error: String(err.message).slice(0, 300) } })
        .catch(() => {});
      if (err instanceof NetlifyError) throw new UserError(`❌ فشل النشر على Netlify: ${err.message}`);
      throw err;
    }
  }

  async function ensureProjectOwnership(projectId, auth) {
    const project = await store.getProject(projectId);
    if (!project) throw new UserError('المشروع غير موجود.');
    if (!auth.isOwner && String(project.owner_telegram_id) !== String(auth.user.telegram_id)) {
      await store.logActivity({ telegram_id: auth.user.telegram_id, action: 'project_access_denied', details: { project_id: project.id } });
      throw new UserError('⛔ لا يمكنك الوصول إلى مشروع مستخدم آخر.');
    }
    return project;
  }

  function projectDetailText(project) {
    return (
      `📁 <b>${esc(project.name)}</b>\n\n` +
      `الحالة: ${project.status === 'published' ? '✅ منشور' : project.status === 'failed' ? '⚠️ فشل النشر' : '🕓 مسودة'}\n` +
      `المالك: ${esc(project.owner_telegram_id)}\n` +
      `${project.site_url ? `🔗 ${esc(project.site_url)}\n` : ''}\n` +
      `اختر العملية:`
    );
  }

  // ------------------------------------------------------------------ callbacks
  async function handleCallback(ctx) {
    const data = String(ctx.callbackQuery?.data || '');
    const from = ctx.from;
    if (!from) return;
    const id = String(from.id);
    const session = sessionFor(id);

    const gate = limiter.check(`cb:${id}`);
    if (!gate.allowed) {
      await answer(ctx, '⏳ عدد كبير من الطلبات، انتظر قليلاً.');
      return;
    }

    const auth = await authorize(id);
    if (!auth.allowed) {
      await answer(ctx, '⛔ حسابك غير مفعّل');
      await rejectInactive(ctx, auth.settings);
      return;
    }
    const settings = auth.settings;
    const ownerOnly = data.startsWith('o:') || data.startsWith('c:');
    if (ownerOnly && (await denyUnlessOwner(ctx, auth))) return;

    try {
      // ---- main menu
      if (data === 'm:home') {
        resetTransient(session);
        await answer(ctx);
        await showHome(ctx, auth);
        return;
      }
      if (data === 'm:help') {
        await answer(ctx);
        await send(ctx, helpText(settings), backToMainKeyboard());
        return;
      }
      if (data === 'm:settings') {
        await answer(ctx);
        const projects = await store.listProjects({ ownerId: auth.user.telegram_id });
        await send(ctx, userSettingsText({ settings, user: auth.user, projectCount: projects.length }), backToMainKeyboard());
        return;
      }
      if (data.startsWith('cb:')) {
        const idx = Number(data.slice(3));
        const custom = settings.features.custom_buttons || [];
        const item = custom[idx];
        await answer(ctx);
        if (!item) {
          await showHome(ctx, auth);
          return;
        }
        if (item.action === 'url') {
          await send(ctx, `🔗 ${esc(item.url)}`, kb([[urlBtn('افتح الرابط', item.url)], [btn('⬅️ القائمة الرئيسية', 'm:home')]]));
        } else {
          await send(ctx, esc(item.reply_text), backToMainKeyboard());
        }
        return;
      }

      // ---- DEPLOY
      if (data === 'm:deploy') {
        await answer(ctx);
        if (!settings.features.deploy_enabled) {
          await send(ctx, '⛔ ميزة DEPLOY معطّلة حالياً من إعدادات البوت.', backToMainKeyboard());
          return;
        }
        resetTransient(session);
        session.files = new Map();
        session.replacingProjectId = null;
        await send(ctx, deployHelpText({ ...settings, __limits: config.limits }), kb([[btn('❌ إلغاء', 'd:cancel')]]));
        return;
      }
      if (data === 'd:review') {
        await answer(ctx);
        const files = [...session.files.values()];
        if (files.length === 0) {
          await send(ctx, '📭 لم تُرسل أي ملفات بعد. أرسل ملفات الموقع أو ملف ZIP أولاً.', backToMainKeyboard());
          return;
        }
        const totalBytes = files.reduce((n, f) => n + f.content.length, 0);
        let name = 'sasuke-site';
        if (session.replacingProjectId) {
          const p = await store.getProject(session.replacingProjectId);
          name = p?.name || name;
        }
        await send(
          ctx,
          reviewText({
            brand: settings.brand_name,
            files: files.map((f) => ({ path: f.path, size: f.content.length })),
            totalBytes,
            name,
          }),
          deployReviewKeyboard(),
        );
        return;
      }
      if (data === 'd:clear') {
        await answer(ctx, 'تم مسح الملفات');
        session.files = new Map();
        await send(ctx, '🗑️ تم مسح الملفات المرفوعة.', backToMainKeyboard());
        return;
      }
      if (data === 'd:cancel') {
        await answer(ctx, 'تم الإلغاء');
        session.files = new Map();
        session.replacingProjectId = null;
        session.mode = null;
        await showHome(ctx, auth);
        return;
      }
      if (data === 'd:publish') {
        const files = [...session.files.values()];
        if (files.length === 0) {
          await answer(ctx, 'لا توجد ملفات');
          await send(ctx, '📭 لا توجد ملفات للنشر. أرسل الملفات أولاً.', backToMainKeyboard());
          return;
        }
        await answer(ctx, '⏳ جاري النشر...');
        await limiter.withLock(`publish:${id}`, async () => {
          try {
            if (session.replacingProjectId) {
              const project = await ensureProjectOwnership(session.replacingProjectId, auth);
              await store.replaceProjectFiles(project.id, files);
              await send(ctx, '⏳ جاري رفع الملفات الجديدة إلى Netlify...');
              const res = await publishFiles({ actorId: id, project, files });
              session.files = new Map();
              session.replacingProjectId = null;
              await send(
                ctx,
                `✅ <b>تم تحديث الموقع ونشره بنجاح!</b>\n\n🔗 ${esc(res.url)}`,
                kb([[urlBtn('🌐 فتح الموقع', res.url)], [btn('📁 مشاريعي', 'm:projects')], [btn('⬅️ القائمة الرئيسية', 'm:home')]]),
              );
            } else {
              await send(ctx, '⏳ جاري إنشاء الموقع ورفع الملفات إلى Netlify...');
              let name = 'sasuke-site';
              const html = files.find((f) => f.path === 'index.html');
              if (html) {
                const titleMatch = html.content.toString('utf8').match(/<title>([^<]{1,60})<\/title>/i);
                if (titleMatch) name = titleMatch[1];
              }
              const project = await store.createProject({ owner_telegram_id: id, name });
              await store.replaceProjectFiles(project.id, files);
              const res = await publishFiles({ actorId: id, project, files });
              session.files = new Map();
              await send(
                ctx,
                `✅ <b>تم نشر الموقع بنجاح!</b>\n\n🔗 ${esc(res.url)}\n\nيمكنك إدارة المشروع من «📁 MY PROJECTS».`,
                kb([[urlBtn('🌐 فتح الموقع', res.url)], [btn('📁 مشاريعي', 'm:projects')], [btn('⬅️ القائمة الرئيسية', 'm:home')]]),
              );
            }
          } catch (err) {
            if (err instanceof UserError || err instanceof BusyError || err instanceof FileSecurityError) {
              await send(ctx, `❌ ${err.message}`, backToMainKeyboard());
            } else {
              await send(ctx, `❌ حدث خطأ أثناء النشر: ${esc(err.message || 'خطأ غير معروف')}`, backToMainKeyboard());
            }
          }
        });
        return;
      }

      // ---- DEVELOP
      if (data === 'm:develop') {
        await answer(ctx);
        if (!settings.features.develop_enabled) {
          await send(ctx, '⛔ ميزة DEVELOP معطّلة حالياً من إعدادات البوت.', backToMainKeyboard());
          return;
        }
        if (!ai.configured) {
          await send(ctx, '⚠️ ميزة الذكاء الاصطناعي غير مهيأة على الخادم: أضف AI_API_KEY في الإعدادات.', backToMainKeyboard());
          return;
        }
        resetTransient(session);
        session.mode = 'develop_desc';
        await send(
          ctx,
          '🤖 <b>DEVELOP — إنشاء موقع بالذكاء الاصطناعي</b>\n\nاكتب وصف الموقع بالعربية أو الإنجليزية، مثلاً:\n«موقع شخصي بسيط باسم SASUKE بلون بنفسجي».\n\nسأنشئ الصفحات وHTML وCSS وJavaScript والصور اللازمة.',
          kb([[btn('❌ إلغاء', 'x:cancel')]]),
        );
        return;
      }
      if (data === 'x:cancel') {
        await answer(ctx, 'تم الإلغاء');
        resetTransient(session);
        await showHome(ctx, auth);
        return;
      }
      if (data === 'dev:publish') {
        const project = session.draftProjectId ? await store.getProject(session.draftProjectId) : null;
        if (!project) {
          await answer(ctx, 'لا توجد مسودة');
          await send(ctx, 'لا توجد مسودة موقع للنشر.', backToMainKeyboard());
          return;
        }
        const owned = await ensureProjectOwnership(project.id, auth);
        const files = await store.loadProjectFiles(owned.id);
        await answer(ctx, '⏳ جاري النشر...');
        await limiter.withLock(`publish:${id}`, async () => {
          try {
            await send(ctx, '⏳ جاري رفع الموقع إلى Netlify...');
            const res = await publishFiles({ actorId: id, project: owned, files });
            await send(
              ctx,
              `✅ <b>تم نشر الموقع بنجاح!</b>\n\n🔗 ${esc(res.url)}`,
              kb([[urlBtn('🌐 فتح الموقع', res.url)], [btn('📁 مشاريعي', 'm:projects')], [btn('⬅️ القائمة الرئيسية', 'm:home')]]),
            );
          } catch (err) {
            await send(ctx, `❌ ${err.message}`, backToMainKeyboard());
          }
        });
        return;
      }
      if (data === 'dev:edit') {
        if (!session.draftProjectId) {
          await answer(ctx, 'لا توجد مسودة');
          return;
        }
        if (!ai.configured) {
          await answer(ctx, 'الذكاء الاصطناعي غير مهيأ');
          await send(ctx, '⚠️ AI_API_KEY غير مهيأ على الخادم.', backToMainKeyboard());
          return;
        }
        await answer(ctx);
        session.mode = 'develop_edit';
        await send(ctx, '✏️ <b>تعديل الموقع</b>\n\nاكتب التعديل المطلوب (بالعربية أو الإنجليزية) وسأطبّقه على ملفات الموقع قبل النشر.', kb([[btn('❌ إلغاء', 'x:cancel')]]));
        return;
      }
      if (data === 'dev:regen') {
        if (!session.lastDescription) {
          await answer(ctx, 'لا يوجد وصف');
          return;
        }
        if (!ai.configured) {
          await answer(ctx, 'الذكاء الاصطناعي غير مهيأ');
          return;
        }
        await answer(ctx, '⏳ جاري إعادة التوليد...');
        await limiter.withLock(`ai:${id}`, async () => {
          try {
            await send(ctx, '⏳ جاري إعادة توليد الموقع بالذكاء الاصطناعي...');
            const gen = await generator.generate({ description: session.lastDescription });
            let project = session.draftProjectId ? await store.getProject(session.draftProjectId) : null;
            if (!project) {
              project = await store.createProject({ owner_telegram_id: id, name: gen.name });
              session.draftProjectId = project.id;
            } else {
              project = await store.updateProject(project.id, { name: gen.name, status: 'draft' });
            }
            await store.replaceProjectFiles(project.id, gen.files);
            await store.logActivity({ telegram_id: id, action: 'develop_generated', details: { project_id: project.id, files: gen.files.length, regenerated: true } });
            await send(ctx, developSummaryText({ brand: settings.brand_name, ...gen }), developReviewKeyboard());
          } catch (err) {
            await send(ctx, `❌ ${err.message}`, backToMainKeyboard());
          }
        });
        return;
      }
      if (data === 'dev:cancel') {
        await answer(ctx, 'تم الإلغاء');
        if (session.draftProjectId) {
          const p = await store.getProject(session.draftProjectId);
          if (p && p.status !== 'published') await store.deleteProject(p.id).catch(() => {});
        }
        session.draftProjectId = null;
        session.mode = null;
        await showHome(ctx, auth);
        return;
      }

      // ---- MY PROJECTS
      if (data === 'm:projects') {
        await answer(ctx);
        const projects = await store.listProjects({ ownerId: id });
        if (projects.length === 0) {
          await send(ctx, '📁 <b>MY PROJECTS</b>\n\nلا توجد مشاريع لك بعد. استخدم 🚀 DEPLOY أو 🤖 DEVELOP لإنشاء أول موقع.', backToMainKeyboard());
          return;
        }
        const lines = projects.slice(0, 20).map((p, i) => `${i + 1}. ${esc(projectLine(p))}`);
        await send(ctx, `📁 <b>MY PROJECTS</b>\n\n${lines.join('\n')}\n\nاختر مشروعاً:`, projectsListKeyboard(projects));
        return;
      }
      if (data.startsWith('pr:')) {
        const parts = data.split(':');
        const action = parts[1];
        const pid = parts[2];
        if (action === 'open') {
          await answer(ctx);
          const project = await ensureProjectOwnership(pid, auth);
          const files = await store.listProjectFiles(project.id);
          const text =
            projectDetailText(project) +
            `\n📄 الملفات (${files.length}):\n${files.slice(0, 30).map((f) => `• ${esc(f.file_path)}`).join('\n') || 'لا يوجد'}`;
          await send(ctx, text, projectDetailKeyboard(project, false));
          return;
        }
        if (action === 'publish') {
          await answer(ctx, '⏳ جاري إعادة النشر...');
          await limiter.withLock(`publish:${id}`, async () => {
            try {
              const project = await ensureProjectOwnership(pid, auth);
              const files = await store.loadProjectFiles(project.id);
              await send(ctx, '⏳ جاري إعادة نشر الموقع على Netlify...');
              const res = await publishFiles({ actorId: id, project, files });
              await send(ctx, `✅ <b>تم إعادة نشر الموقع بنجاح!</b>\n\n🔗 ${esc(res.url)}`, kb([[urlBtn('🌐 فتح الموقع', res.url)], [btn('📁 رجوع للمشروع', `pr:open:${project.id}`)]]));
            } catch (err) {
              await send(ctx, `❌ ${err.message}`, backToMainKeyboard());
            }
          });
          return;
        }
        if (action === 'edit') {
          await answer(ctx);
          const project = await ensureProjectOwnership(pid, auth);
          session.files = new Map();
          session.replacingProjectId = project.id;
          session.mode = null;
          await send(
            ctx,
            `📤 <b>استبدال ملفات «${esc(project.name)}»</b>\n\nأرسل الملفات الجديدة (ملفات مفردة أو ZIP). سيتم استبدال ملفات المشروع بالكامل ثم إعادة النشر عند الضغط على «🚀 نشر الموقع الآن».`,
            kb([[btn('❌ إلغاء', 'd:cancel')]]),
          );
          return;
        }
        if (action === 'ai') {
          await answer(ctx);
          const project = await ensureProjectOwnership(pid, auth);
          if (!ai.configured) {
            await send(ctx, '⚠️ AI_API_KEY غير مهيأ على الخادم.', backToMainKeyboard());
            return;
          }
          resetTransient(session);
          session.mode = 'pr_ai_edit';
          session.pendingProjectId = project.id;
          await send(ctx, `🤖 <b>تعديل «${esc(project.name)}» بالذكاء الاصطناعي</b>\n\nاكتب التعديل المطلوب على الموقع (بالعربية أو الإنجليزية) وسأطبّقه على الملفات قبل النشر.`, kb([[btn('❌ إلغاء', 'x:cancel')]]));
          return;
        }
        if (action === 'del') {
          await answer(ctx);
          const project = await ensureProjectOwnership(pid, auth);
          await send(ctx, `🗑️ هل تريد حذف المشروع «${esc(project.name)}» نهائياً؟ سيتم حذف ملفاته وإلغاء موقعه على Netlify إن وُجد.`, confirmDeleteKeyboard(project.id, `pr:open:${project.id}`));
          return;
        }
        if (action === 'delok') {
          await answer(ctx, 'جاري الحذف...');
          const project = await ensureProjectOwnership(pid, auth);
          if (project.netlify_site_id && netlify.configured) {
            await netlify.deleteSite(project.netlify_site_id).catch(() => {});
          }
          if (session.draftProjectId === project.id) session.draftProjectId = null;
          await store.deleteProject(project.id);
          await store.logActivity({ telegram_id: id, action: 'project_deleted', details: { project_id: project.id, name: project.name } });
          await send(ctx, `✅ تم حذف المشروع «${esc(project.name)}».`, backToMainKeyboard());
          return;
        }
      }

      // ---- OWNER panel
      if (data === 'm:owner') {
        await answer(ctx);
        await send(ctx, ownerPanelText({ settings, storeKind, ownerId: config.ownerId }), ownerPanelKeyboard());
        return;
      }
      if (data === 'o:users') {
        await answer(ctx);
        await send(ctx, ownerUsersText(settings), ownerUsersKeyboard());
        return;
      }
      if (data === 'o:stats') {
        await answer(ctx);
        const users = await store.listUsers();
        const projects = await store.listProjects();
        const deployments = await store.listDeployments();
        const versions = await store.listVersions({ limit: 100 });
        const stats = {
          users: {
            total: users.length,
            active: users.filter((u) => u.is_active).length,
            inactive: users.filter((u) => !u.is_active).length,
          },
          projects: projects.length,
          deploysSuccess: deployments.filter((d) => d.status === 'success').length,
          deploysFailed: deployments.filter((d) => d.status === 'failed').length,
          versions: versions.length,
        };
        await send(ctx, ownerStatsText(stats), backToMainKeyboard());
        return;
      }
      if (data === 'o:sites') {
        await answer(ctx);
        const projects = await store.listProjects();
        await send(ctx, ownerSitesText(projects), ownerSitesKeyboard(projects));
        return;
      }
      if (data.startsWith('o:site:')) {
        await answer(ctx);
        const project = await store.getProject(data.slice(7));
        if (!project) throw new UserError('المشروع غير موجود.');
        const files = await store.listProjectFiles(project.id);
        await send(ctx, projectDetailText(project) + `\n📄 الملفات: ${files.length}`, ownerSiteDetailKeyboard(project));
        return;
      }
      if (data.startsWith('o:sitedel:')) {
        await answer(ctx, 'جاري الحذف...');
        const project = await store.getProject(data.slice(10));
        if (!project) throw new UserError('المشروع غير موجود.');
        if (project.netlify_site_id && netlify.configured) await netlify.deleteSite(project.netlify_site_id).catch(() => {});
        await store.deleteProject(project.id);
        await store.logActivity({ telegram_id: id, action: 'owner_project_deleted', details: { project_id: project.id, owner: project.owner_telegram_id } });
        const projects = await store.listProjects();
        await send(ctx, `✅ تم حذف المشروع.\n\n${ownerSitesText(projects)}`, ownerSitesKeyboard(projects));
        return;
      }
      if (data === 'o:add') {
        await answer(ctx);
        session.mode = 'add_user';
        await send(ctx, '➕ <b>إضافة مستخدم</b>\n\nأرسل Telegram ID للمستخدم (أرقام فقط). سيُضاف بدور USER ويكون مفعّلاً.', kb([[btn('❌ إلغاء', 'o:users')]]));
        return;
      }
      if (data === 'o:act' || data === 'o:dis' || data === 'o:del') {
        await answer(ctx);
        const users = (await store.listUsers()).filter((u) => !isOwnerId(u.telegram_id));
        if (users.length === 0) {
          await send(ctx, 'لا يوجد مستخدمون بعد. استخدم «➕ إضافة مستخدم».', ownerUsersKeyboard());
          return;
        }
        const prefix = data === 'o:act' ? 'o:act:u' : data === 'o:dis' ? 'o:dis:u' : 'o:del:u';
        const title = data === 'o:act' ? '✅ اختر مستخدماً لتفعيله:' : data === 'o:dis' ? '⛔ اختر مستخدماً لتعطيله:' : '🗑️ اختر مستخدماً لحذفه:';
        await send(ctx, title, userActionListKeyboard(users, prefix));
        return;
      }
      if (data.startsWith('o:act:u:')) {
        const target = data.slice(8);
        await answer(ctx, 'تم التفعيل');
        await store.setUserActive(target, true);
        await store.logActivity({ telegram_id: id, action: 'user_activated', details: { target } });
        await send(ctx, `✅ تم تفعيل المستخدم ${esc(target)}.`, ownerUsersKeyboard());
        return;
      }
      if (data.startsWith('o:dis:u:')) {
        const target = data.slice(8);
        await answer(ctx, 'تم التعطيل');
        await store.setUserActive(target, false);
        await store.logActivity({ telegram_id: id, action: 'user_disabled', details: { target } });
        await send(ctx, `⛔ تم تعطيل المستخدم ${esc(target)}.`, ownerUsersKeyboard());
        return;
      }
      if (data.startsWith('o:del:u:')) {
        const target = data.slice(8);
        await answer(ctx, 'تم الحذف');
        await store.deleteUser(target);
        await store.logActivity({ telegram_id: id, action: 'user_deleted', details: { target } });
        await send(ctx, `🗑️ تم حذف المستخدم ${esc(target)}.`, ownerUsersKeyboard());
        return;
      }
      if (data === 'o:list') {
        await answer(ctx);
        const users = await store.listUsers();
        const lines = users.map((u, i) => `${i + 1}. ${esc(u.telegram_id)} — ${esc(u.role)} — ${u.is_active ? '✅ مفعّل' : '⛔ معطّل'}${u.created_at ? ` — ${String(u.created_at).slice(0, 10)}` : ''}`);
        await send(ctx, `📋 <b>قائمة المستخدمين (${users.length})</b>\n\n${lines.join('\n') || 'لا يوجد'}`, ownerUsersKeyboard());
        return;
      }
      if (data === 'o:customize') {
        await answer(ctx);
        await send(ctx, customizeMenuText(settings), customizeMenuKeyboard());
        return;
      }
      if (data === 'o:settings') {
        await answer(ctx);
        await send(ctx, customizeMenuText(settings), ownerSettingsKeyboard(settings));
        return;
      }
      if (data === 'o:theme') {
        await answer(ctx);
        await send(ctx, `🎨 <b>ألوان الثيم</b>\n\nالأساسي: ${settings.theme.primary_color}\nالتمييز: ${settings.theme.accent_color}\nالخلفية: ${settings.theme.background_color}\nالنص: ${settings.theme.text_color}\n\nاختر لوناً لتغييره:`, themeKeyboard(settings.theme));
        return;
      }
      if (data.startsWith('o:setcolor:')) {
        await answer(ctx);
        const key = data.slice(11);
        if (!['primary_color', 'accent_color', 'background_color', 'text_color'].includes(key)) throw new UserError('لون غير صالح.');
        session.mode = 'set_color';
        session.pendingKey = key;
        await send(ctx, `🎨 أرسل اللون الجديد بصيغة HEX مثل <code>#7c3aed</code> لـ ${esc(key)}.`, kb([[btn('❌ إلغاء', 'o:theme')]]));
        return;
      }
      if (data.startsWith('o:toggle:')) {
        await answer(ctx);
        const feature = data.slice(9);
        if (!['deploy_enabled', 'develop_enabled'].includes(feature)) throw new UserError('خيار غير صالح.');
        const next = !settings.features[feature];
        const res = await customizer.applyManual({
          changes: { features: { ...settings.features, [feature]: next } },
          summary: `تبديل ${feature} إلى ${next}`,
          actorId: id,
        });
        const fresh = await loadSettings();
        await send(ctx, `${next ? '✅' : '⛔'} تم ${next ? 'تفعيل' : 'إيقاف'} ${feature}.\n\n${customizeMenuText(fresh)}`, kb([[btn('⬅️ الإعدادات', 'o:settings')], ...(rollbackAppliedKeyboard(res.version).inline_keyboard || [])]));
        return;
      }
      if (data.startsWith('o:set:')) {
        await answer(ctx);
        const key = data.slice(6);
        const prompts = {
          brand_name: '✏️ أرسل اسم البوت الجديد (1-40 حرفاً).',
          welcome_message: '✏️ أرسل رسالة الترحيب الجديدة. استخدم {name} لاسم المستخدم و {brand} لاسم البوت.',
          owner_username: '✏️ أرسل يوزر المالك بدون @ (يظهر للمستخدمين غير المفعّلين).',
          help_text: '✏️ أرسل نص رسالة المساعدة الجديدة.',
          max_projects_per_user: '🔢 أرسل الحد الأقصى لعدد المشاريع لكل مستخدم (رقم من 1 إلى 50).',
          menu_labels: '✏️ أرسل أسماء الأزرار بالشكل:\ndeploy=🚀 إطلاق\ndevelop=🤖 تطوير\nprojects=📁 مشاريعي\nsettings=⚙️ إعدادات\nhelp=❓ مساعدة',
        };
        if (!prompts[key]) throw new UserError('إعداد غير معروف.');
        session.mode = 'set_setting';
        session.pendingKey = key;
        await send(ctx, prompts[key], kb([[btn('❌ إلغاء', 'o:customize')]]));
        return;
      }
      if (data === 'o:aicustom') {
        await answer(ctx);
        session.mode = 'ai_custom';
        session.proposal = null;
        await send(ctx, aiCustomizePromptText(), kb([[btn('❌ إلغاء', 'o:customize')]]));
        return;
      }
      if (data === 'o:versions') {
        await answer(ctx);
        const versions = await store.listVersions({ limit: 10 });
        if (versions.length === 0) {
          await send(ctx, '📜 لا توجد نسخ احتياطية بعد. تُحفظ نسخة تلقائياً قبل كل تعديل على إعدادات البوت.', customizeMenuKeyboard());
          return;
        }
        const lines = versions.map((v) => `• v${v.version} — ${esc(v.label || '')} — ${String(v.created_at || '').replace('T', ' ').slice(0, 16)}`);
        await send(ctx, `📜 <b>النسخ الاحتياطية</b>\n\n${lines.join('\n')}\n\nاختر نسخة للتراجع إليها:`, versionsKeyboard(versions));
        return;
      }
      if (data.startsWith('o:rollback:')) {
        await answer(ctx, 'جاري التراجع...');
        const version = Number(data.slice(11));
        const res = await customizer.rollback({ version, actorId: id });
        const fresh = await loadSettings();
        await send(ctx, `↩️ <b>تم التراجع إلى الإصدار v${res.restoredVersion}</b>\n(حُفظت نسخة احتياطية من الحالة السابقة: v${res.backupVersion})\n\n${customizeMenuText(fresh)}`, kb([[btn('⬅️ تخصيص البوت', 'o:customize')], [btn('⬅️ لوحة المالك', 'm:owner')]]));
        return;
      }
      if (data === 'o:logs') {
        await answer(ctx);
        const rows = await store.listActivity({ limit: 25 });
        await send(ctx, activityText(rows), kb([[btn('⬅️ لوحة المالك', 'm:owner')]]));
        return;
      }
      if (data === 'c:apply') {
        if (!session.proposal) {
          await answer(ctx, 'لا توجد تعديلات للتنفيذ');
          await send(ctx, 'لا توجد تعديلات معلّقة. ابدأ طلب تخصيص جديد.', kb([[btn('🤖 AI BOT CUSTOMIZATION', 'o:aicustom')]]));
          return;
        }
        await answer(ctx, 'جاري التطبيق...');
        const proposal = session.proposal;
        session.proposal = null;
        const res = await customizer.apply({ patch: proposal.patch, summary: proposal.summary, actorId: id });
        const fresh = await loadSettings();
        await send(
          ctx,
          `✅ <b>تم تطبيق التعديلات وحفظ نسخة احتياطية v${res.version}</b>\n\nالملخص: ${esc(proposal.summary)}\n\n${customizeMenuText(fresh)}`,
          rollbackAppliedKeyboard(res.version),
        );
        return;
      }
      if (data === 'c:cancel') {
        session.proposal = null;
        await answer(ctx, 'تم الإلغاء');
        await send(ctx, '❌ تم إلغاء تعديلات التخصيص.', customizeMenuKeyboard());
        return;
      }

      await answer(ctx, 'زر غير معروف');
    } catch (err) {
      const msg = err instanceof UserError || err instanceof CustomizationError || err instanceof SiteGenerationError || err instanceof FileSecurityError ? err.message : `حدث خطأ: ${err.message || 'غير معروف'}`;
      await send(ctx, `❌ ${esc(msg)}`, backToMainKeyboard());
    }
  }

  // ------------------------------------------------------------------ text messages
  async function handleText(ctx) {
    const from = ctx.from;
    if (!from) return;
    const id = String(from.id);
    const text = String(ctx.message?.text || '').trim();
    if (!text) return;
    const session = sessionFor(id);

    const gate = limiter.check(`msg:${id}`);
    if (!gate.allowed) return;

    const auth = await authorize(id);
    if (!auth.allowed) {
      await rejectInactive(ctx, auth.settings);
      return;
    }
    const settings = auth.settings;

    // Commands
    if (text.startsWith('/start')) {
      resetTransient(session);
      await store.logActivity({ telegram_id: id, action: 'start', details: {} });
      await showHome(ctx, auth);
      return;
    }
    if (text.startsWith('/owner') || text.startsWith('/admin')) {
      if (await denyUnlessOwner(ctx, auth)) return;
      await send(ctx, ownerPanelText({ settings, storeKind, ownerId: config.ownerId }), ownerPanelKeyboard());
      return;
    }
    if (text.startsWith('/help')) {
      await send(ctx, helpText(settings), backToMainKeyboard());
      return;
    }
    if (text.startsWith('/id')) {
      await send(ctx, `🆔 معرّفك في Telegram: <code>${esc(id)}</code>`);
      return;
    }

    // Owner conversational flows
    if (session.mode === 'add_user') {
      if (await denyUnlessOwner(ctx, auth)) return;
      if (!/^\d{5,20}$/.test(text)) {
        await send(ctx, '❌ أرسل Telegram ID صحيحاً (أرقام فقط).', kb([[btn('❌ إلغاء', 'o:users')]]));
        return;
      }
      if (isOwnerId(text)) {
        await send(ctx, '🔒 لا يمكن إنشاء أو تعديل حساب المالك — المالك وحيد ومثبّت فيداخل النظام.', kb([[btn('⬅️ إدارة المستخدمين', 'o:users')]]));
        return;
      }
      const existing = await store.getUser(text);
      let added;
      if (existing) {
        await store.setUserActive(text, true);
        added = { ...existing, role: 'USER', is_active: true };
      } else {
        added = await store.addUser(text, { role: 'USER' });
      }
      session.mode = null;
      await store.logActivity({ telegram_id: id, action: 'user_added', details: { target: text } });
      await send(ctx, `✅ تم إضافة المستخدم <code>${esc(text)}</code> بدور USER وتفعيله.`, ownerUsersKeyboard());
      return;
    }

    if (session.mode === 'set_setting') {
      if (await denyUnlessOwner(ctx, auth)) return;
      const key = session.pendingKey;
      let changes;
      if (key === 'menu_labels') {
        const labels = { ...(settings.menu_labels || {}) };
        const allowed = ['deploy', 'develop', 'projects', 'settings', 'help'];
        let changed = 0;
        for (const line of text.split(/\n+/)) {
          const m = line.match(/^\s*(deploy|develop|projects|settings|help)\s*[=:]\s*(.+?)\s*$/i);
          if (m) {
            labels[m[1].toLowerCase()] = m[2].slice(0, 30);
            changed++;
          }
        }
        if (!changed) {
          await send(ctx, '❌ صيغة غير صحيحة. مثال:\ndeploy=إطلاق\ndevelop=تطوير', kb([[btn('❌ إلغاء', 'o:customize')]]));
          return;
        }
        changes = { menu_labels: labels };
      } else if (key === 'max_projects_per_user') {
        if (!/^\d{1,2}$/.test(text) || Number(text) < 1 || Number(text) > 50) {
          await send(ctx, '❌ أرسل رقماً من 1 إلى 50.', kb([[btn('❌ إلغاء', 'o:customize')]]));
          return;
        }
        changes = { features: { ...settings.features, max_projects_per_user: Number(text) } };
      } else {
        changes = { [key]: text };
      }
      session.mode = null;
      session.pendingKey = null;
      const res = await customizer.applyManual({ changes, summary: `تعديل يدوي: ${key}`, actorId: id });
      const fresh = await loadSettings();
      await send(ctx, `✅ تم حفظ التعديل وحفظ نسخة احتياطية v${res.version}.\n\n${customizeMenuText(fresh)}`, rollbackAppliedKeyboard(res.version));
      return;
    }

    if (session.mode === 'set_color') {
      if (await denyUnlessOwner(ctx, auth)) return;
      const key = session.pendingKey;
      const safe = sanitizePatch({ theme: { [key]: text } });
      if (Object.keys(safe.patch).length === 0) {
        await send(ctx, '❌ لون غير صالح. أرسل HEX مثل #7c3aed', kb([[btn('❌ إلغاء', 'o:theme')]]));
        return;
      }
      session.mode = null;
      session.pendingKey = null;
      const res = await customizer.applyManual({ changes: safe.patch, summary: `تعديل اللون: ${key}`, actorId: id });
      const fresh = await loadSettings();
      await send(ctx, `✅ تم تغيير اللون وحفظ نسخة احتياطية v${res.version}.\n\n${describePatch(safe.patch).join('\n')}`, kb([[btn('⬅️ الألوان', 'o:theme')], [btn('↩️ تراجع إلى v' + res.version, `o:rollback:${res.version}`)]]));
      return;
    }

    if (session.mode === 'ai_custom') {
      if (await denyUnlessOwner(ctx, auth)) return;
      await send(ctx, '🧠 جاري تحليل الطلب وإنشاء التعديلات...');
      try {
        const proposal = await customizer.propose({ description: text, currentSettings: settings });
        session.proposal = proposal;
        session.mode = null;
        const rejectedNote = proposal.rejected.length
          ? `\n\n🔒 طلبات مرفوضة لا يمكن تغييرها: ${proposal.rejected.slice(0, 5).map((r) => esc(r.key)).join(', ')}`
          : '';
        const preview =
          `🤖 <b>معاينة تعديلات البوت (AI BOT CUSTOMIZATION)</b>\n\n` +
          `📝 الملخص: ${esc(proposal.summary)}\n\n` +
          `🔧 التعديلات:\n${proposal.diff.map((d) => `• ${esc(d)}`).join('\n').slice(0, 2500)}${rejectedNote}\n\n` +
          `سيتم حفظ نسخة احتياطية قبل التطبيق ويمكنك التراجع لاحقاً.\nهل تريد التطبيق؟`;
        await send(ctx, preview, proposalKeyboard());
      } catch (err) {
        session.mode = null;
        await send(ctx, `❌ ${esc(err.message)}`, kb([[btn('🤖 المحاولة مرة أخرى', 'o:aicustom')], [btn('⬅️ تخصيص البوت', 'o:customize')]]));
      }
      return;
    }

    if (session.mode === 'develop_desc') {
      if (!auth.settings.features.develop_enabled) {
        session.mode = null;
        await send(ctx, '⛔ ميزة DEVELOP معطّلة حالياً.', backToMainKeyboard());
        return;
      }
      if (!ai.configured) {
        session.mode = null;
        await send(ctx, '⚠️ AI_API_KEY غير مهيأ على الخادم.', backToMainKeyboard());
        return;
      }
      await send(ctx, '⏳ جاري إنشاء الموقع بالذكاء الاصطناعي... قد يستغرق ذلك بعض الوقت.');
      await limiter.withLock(`ai:${id}`, async () => {
        try {
          const gen = await generator.generate({ description: text });
          const project = await store.createProject({ owner_telegram_id: id, name: gen.name });
          await store.replaceProjectFiles(project.id, gen.files);
          session.draftProjectId = project.id;
          session.lastDescription = text;
          session.mode = null;
          await store.logActivity({ telegram_id: id, action: 'develop_generated', details: { project_id: project.id, files: gen.files.length } });
          await send(ctx, developSummaryText({ brand: settings.brand_name, ...gen }), developReviewKeyboard());
        } catch (err) {
          session.mode = null;
          await send(ctx, `❌ فشل إنشاء الموقع: ${esc(err.message)}`, kb([[btn('🔄 المحاولة مرة أخرى', 'm:develop')], [btn('⬅️ القائمة الرئيسية', 'm:home')]]));
        }
      });
      return;
    }

    if (session.mode === 'develop_edit' || session.mode === 'pr_ai_edit') {
      const projectId = session.mode === 'develop_edit' ? session.draftProjectId : session.pendingProjectId;
      const project = projectId ? await store.getProject(projectId) : null;
      if (!project) {
        session.mode = null;
        await send(ctx, 'المشروع غير موجود.', backToMainKeyboard());
        return;
      }
      const owned = await ensureProjectOwnership(project.id, auth);
      await send(ctx, '✏️ جاري تطبيق التعديل على ملفات الموقع...');
      await limiter.withLock(`ai:${id}`, async () => {
        try {
          const existing = await store.loadProjectFiles(owned.id);
          const result = await generator.edit({ files: existing, editRequest: text });
          await store.replaceProjectFiles(owned.id, result.files);
          session.mode = null;
          await store.logActivity({ telegram_id: id, action: 'develop_edited', details: { project_id: owned.id, summary: result.summary.slice(0, 200) } });
          const updated = await store.getProject(owned.id);
          await send(
            ctx,
            developSummaryText({ brand: settings.brand_name, summary: result.summary, files: result.files, warnings: result.warnings || [], imagesGenerated: 0, imagesFallback: 0 }),
            kb([
              [btn('✅ نشر على Netlify', `pr:publish:${owned.id}`)],
              [btn('✏️ تعديل آخر', `pr:ai:${owned.id}`), btn('📁 عرض المشروع', `pr:open:${owned.id}`)],
              [btn('⬅️ القائمة الرئيسية', 'm:home')],
            ]),
          );
        } catch (err) {
          session.mode = null;
          await send(ctx, `❌ فشل التعديل: ${esc(err.message)}`, kb([[btn('⬅️ القائمة الرئيسية', 'm:home')]]));
        }
      });
      return;
    }

    // Default: unhandled text
    await send(ctx, 'اختر من القائمة:', mainMenuKeyboard(settings, auth.isOwner));
  }

  // ------------------------------------------------------------------ file uploads
  async function handleFile(ctx, { fileName, content, isZip = false }) {
    const from = ctx.from;
    if (!from) return;
    const id = String(from.id);
    const session = sessionFor(id);

    const gate = limiter.check(`file:${id}`);
    if (!gate.allowed) {
      await send(ctx, '⏳ عدد كبير من الطلبات، انتظر قليلاً.');
      return;
    }
    const auth = await authorize(id);
    if (!auth.allowed) {
      await rejectInactive(ctx, auth.settings);
      return;
    }
    if (!auth.settings.features.deploy_enabled) {
      await send(ctx, '⛔ ميزة DEPLOY معطّلة حالياً.', backToMainKeyboard());
      return;
    }

    let incoming;
    try {
      if (isZip) {
        const extracted = extractZip(content, config.limits, [...session.files.keys()]);
        incoming = extracted.files;
        if (incoming.length === 0) {
          const why = extracted.errors?.[0]?.reason || 'لم يتم العثور على ملفات مسموحة داخل الملف';
          await send(ctx, `❌ لم يُقبل أي ملف من الأرشيف: ${esc(why)}`, kb([[btn('❌ إلغاء', 'd:cancel')]]));
          return;
        }
      } else {
        const { validateFile } = await import('./security/files.js');
        const v = validateFile(fileName, content, { maxFileBytes: config.limits.maxFileBytes });
        incoming = [{ path: v.path, content: v.content, contentType: v.contentType }];
      }
    } catch (err) {
      if (err instanceof FileSecurityError) {
        await send(ctx, `❌ الملف مرفوض: ${esc(err.message)}`, kb([[btn('📋 عرض الملفات', 'd:review')], [btn('❌ إلغاء', 'd:cancel')]]));
        return;
      }
      await send(ctx, `❌ تعذّر قراءة الملف: ${esc(err.message)}`, kb([[btn('❌ إلغاء', 'd:cancel')]]));
      return;
    }

    let added = 0;
    for (const f of incoming) {
      if (session.files.size >= config.limits.maxFilesPerProject && !session.files.has(f.path)) continue;
      session.files.set(f.path, f);
      added++;
    }
    const shown = incoming.slice(0, 12).map((f) => `• ${f.path} (${formatBytes(f.content.length)})`);
    const extra = incoming.length > 12 ? `\n… و ${incoming.length - 12} ملف` : '';
    const total = [...session.files.values()].reduce((n, f) => n + f.content.length, 0);
    await send(
      ctx,
      `📥 تم استقبال ${added} ملف${isZip ? ' من الأرشيف' : ''}:\n${shown.join('\n')}${extra}\n\n📦 المجموع: ${session.files.size} ملف — ${formatBytes(total)}\n\nأضف المزيد أو راجع الملفات ثم انشر.`,
      deployUploadKeyboard(session.files.size > 0),
    );
  }

  return { handleCallback, handleText, handleFile, authorize, sessions, loadSettings };
}
