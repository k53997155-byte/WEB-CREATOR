import { menuLabel } from './texts.js';

export function btn(text, data) {
  return { text, callback_data: data };
}

export function urlBtn(text, url) {
  return { text, url };
}

export function kb(rows) {
  return { inline_keyboard: rows.filter((r) => Array.isArray(r) && r.length > 0) };
}

export function mainMenuKeyboard(settings, isOwner) {
  const l = settings.menu_labels || {};
  const rows = [
    [btn(`🚀 ${menuLabel(settings, 'deploy')}`, 'm:deploy'), btn(`🤖 ${menuLabel(settings, 'develop')}`, 'm:develop')],
    [btn(`📁 ${menuLabel(settings, 'projects')}`, 'm:projects')],
    [btn(`⚙️ ${menuLabel(settings, 'settings')}`, 'm:settings'), btn(`❓ ${menuLabel(settings, 'help')}`, 'm:help')],
  ];
  const custom = settings.features?.custom_buttons || [];
  if (custom.length > 0) {
    const buttons = custom.slice(0, 6).map((b, i) => btn(b.label, `cb:${i}`));
    for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
  }
  if (isOwner) rows.push([btn(`👑 ${menuLabel(settings, 'owner')}`, 'm:owner')]);
  return kb(rows);
}

export function cancelKeyboard(cancelData = 'm:home') {
  return kb([[btn('❌ إلغاء', cancelData)]]);
}

export function deployUploadKeyboard(hasFiles) {
  return kb([
    [btn('📋 عرض الملفات', 'd:review'), btn('🚀 نشر الموقع الآن', 'd:publish')],
    [btn('🗑️ مسح الملفات', 'd:clear'), btn('❌ إلغاء', 'd:cancel')],
  ]);
}

export function deployReviewKeyboard() {
  return kb([
    [btn('🚀 نشر الموقع الآن', 'd:publish')],
    [btn('🗑️ مسح الملفات', 'd:clear'), btn('❌ إلغاء', 'd:cancel')],
  ]);
}

export function developReviewKeyboard() {
  return kb([
    [btn('✅ نشر على Netlify', 'dev:publish')],
    [btn('✏️ تعديل الموقع', 'dev:edit'), btn('🔄 إعادة التوليد', 'dev:regen')],
    [btn('❌ إلغاء', 'dev:cancel')],
  ]);
}

export function projectsListKeyboard(projects) {
  const rows = projects.slice(0, 20).map((p) => [btn(`📁 ${p.name}${p.status === 'published' ? ' ✅' : ''}`, `pr:open:${p.id}`)]);
  rows.push([btn('⬅️ القائمة الرئيسية', 'm:home')]);
  return kb(rows);
}

export function projectDetailKeyboard(project, isOwnerView = false) {
  const rows = [];
  if (project.site_url) rows.push([urlBtn('🌐 فتح الموقع', project.site_url)]);
  rows.push([btn('🚀 إعادة النشر الآن', `pr:publish:${project.id}`)]);
  rows.push([
    btn('📤 استبدال الملفات وإعادة النشر', `pr:edit:${project.id}`),
    btn('🤖 تعديل بالذكاء الاصطناعي', `pr:ai:${project.id}`),
  ]);
  rows.push([btn('🗑️ حذف المشروع', `pr:del:${project.id}`)]);
  rows.push([btn('⬅️ رجوع', isOwnerView ? 'o:sites' : 'm:projects')]);
  return kb(rows);
}

export function confirmDeleteKeyboard(projectId, backData) {
  return kb([
    [btn('✅ نعم، احذف المشروع', `pr:delok:${projectId}`), btn('❌ إلغاء', backData)],
  ]);
}

export function ownerPanelKeyboard() {
  return kb([
    [btn('👥 إدارة المستخدمين', 'o:users')],
    [btn('📊 الإحصائيات', 'o:stats'), btn('🌐 إدارة المواقع', 'o:sites')],
    [btn('🎨 تخصيص البوت', 'o:customize'), btn('🤖 AI BOT CUSTOMIZATION', 'o:aicustom')],
    [btn('⚙️ الإعدادات', 'o:settings'), btn('📜 سجل النشاطات', 'o:logs')],
    [btn('⬅️ القائمة الرئيسية', 'm:home')],
  ]);
}

export function ownerUsersKeyboard() {
  return kb([
    [btn('➕ إضافة مستخدم', 'o:add'), btn('✅ تفعيل مستخدم', 'o:act')],
    [btn('⛔ تعطيل مستخدم', 'o:dis'), btn('🗑️ حذف مستخدم', 'o:del')],
    [btn('📋 قائمة المستخدمين', 'o:list')],
    [btn('⬅️ لوحة المالك', 'm:owner')],
  ]);
}

export function userActionListKeyboard(users, actionPrefix) {
  const rows = users.slice(0, 30).map((u) => [btn(`${u.is_active ? '✅' : '⛔'} ${u.telegram_id}`, `${actionPrefix}:${u.telegram_id}`)]);
  rows.push([btn('⬅️ إدارة المستخدمين', 'o:users')]);
  return kb(rows);
}

export function ownerSitesKeyboard(projects) {
  const rows = projects.slice(0, 30).map((p) => [btn(`🌐 ${p.name} — ${p.owner_telegram_id}`, `o:site:${p.id}`)]);
  rows.push([btn('⬅️ لوحة المالك', 'm:owner')]);
  return kb(rows);
}

export function ownerSiteDetailKeyboard(project) {
  const rows = [];
  if (project.site_url) rows.push([urlBtn('🌐 فتح الموقع', project.site_url)]);
  rows.push([btn('🗑️ حذف المشروع', `o:sitedel:${project.id}`)]);
  rows.push([btn('⬅️ رجوع للمواقع', 'o:sites')]);
  return kb(rows);
}

export function ownerSettingsKeyboard(settings) {
  const f = settings.features;
  return kb([
    [btn('✏️ اسم البوت', 'o:set:brand_name'), btn('✏️ رسالة الترحيب', 'o:set:welcome_message')],
    [btn('✏️ يوزر المالك', 'o:set:owner_username'), btn('✏️ رسالة المساعدة', 'o:set:help_text')],
    [btn('🔢 حد المشاريع لكل مستخدم', 'o:set:max_projects_per_user')],
    [
      btn(`${f.deploy_enabled ? '✅' : '⛔'} تشغيل/إيقاف DEPLOY`, 'o:toggle:deploy_enabled'),
      btn(`${f.develop_enabled ? '✅' : '⛔'} تشغيل/إيقاف DEVELOP`, 'o:toggle:develop_enabled'),
    ],
    [btn('🎨 ألوان الثيم', 'o:theme'), btn('🧠 AI BOT CUSTOMIZATION', 'o:aicustom')],
    [btn('⬅️ لوحة المالك', 'm:owner')],
  ]);
}

export function customizeMenuKeyboard() {
  return kb([
    [btn('🧠 AI BOT CUSTOMIZATION', 'o:aicustom')],
    [btn('✏️ اسم البوت', 'o:set:brand_name'), btn('✏️ رسالة الترحيب', 'o:set:welcome_message')],
    [btn('✏️ أسماء الأزرار', 'o:set:menu_labels'), btn('✏️ ألوان الثيم', 'o:theme')],
    [btn('📜 النسخ الاحتياطية والتراجع', 'o:versions')],
    [btn('⬅️ لوحة المالك', 'm:owner')],
  ]);
}

export function themeKeyboard(theme) {
  return kb([
    [btn(`🎨 الأساسي ${theme.primary_color}`, 'o:setcolor:primary_color')],
    [btn(`🎨 التمييز ${theme.accent_color}`, 'o:setcolor:accent_color')],
    [btn(`🎨 الخلفية ${theme.background_color}`, 'o:setcolor:background_color')],
    [btn(`🎨 النص ${theme.text_color}`, 'o:setcolor:text_color')],
    [btn('⬅️ تخصيص البوت', 'o:customize')],
  ]);
}

export function versionsKeyboard(versions) {
  const rows = versions.slice(0, 10).map((v) => [
    btn(`↩️ تراجع إلى v${v.version}${v.label ? ` — ${String(v.label).slice(0, 20)}` : ''}`, `o:rollback:${v.version}`),
  ]);
  rows.push([btn('⬅️ تخصيص البوت', 'o:customize')]);
  return kb(rows);
}

export function proposalKeyboard() {
  return kb([[btn('✅ تطبيق التعديلات', 'c:apply'), btn('❌ إلغاء', 'c:cancel')]]);
}

export function rollbackAppliedKeyboard(version) {
  return kb([[btn(`↩️ تراجع إلى الإصدار السابق (v${version})`, `o:rollback:${version}`)], [btn('⬅️ تخصيص البوت', 'o:customize')]]);
}

export function backToMainKeyboard() {
  return kb([[btn('⬅️ القائمة الرئيسية', 'm:home')]]);
}
