import { formatBytes } from '../security/files.js';

export function inactiveMessage(settings) {
  const username = String(settings.owner_username || 'YOUR_TELEGRAM_USERNAME').replace(/^@/, '');
  return `⛔ حسابك غير مفعّل! يرجى التواصل مع مالك البوت لتفعيل حسابك: @${username}`;
}

export function renderWelcome(settings, { name, isOwner }) {
  const brand = settings.brand_name || 'SASUKE DEPLOY';
  const msg = String(settings.welcome_message || '');
  const rendered = msg.replaceAll('{name}', name || 'صديقي').replaceAll('{brand}', brand).trim();
  const tail = rendered || `👋 أهلاً بك في ${brand}!`;
  const ownerLine = isOwner ? '\n\n👑 أنت المالك — استخدم زر OWNER للتحكم الكامل.' : '';
  return `${tail}${ownerLine}`;
}

export function menuLabel(settings, key) {
  const labels = settings.menu_labels || {};
  const fallback = { deploy: 'DEPLOY', develop: 'DEVELOP', projects: 'MY PROJECTS', settings: 'SETTINGS', help: 'HELP', owner: 'OWNER' }[key] || key;
  return String(labels[key] || fallback);
}

export function deployPromptText(settings) {
  return (
    '🚀 <b>DEPLOY</b> غير مدعوم هنا — هذه رسالة افتراضية لا تُستخدم.'
  );
}

export function deployHelpText(settings) {
  const lim = settings.__limits || {};
  return (
    '🚀 DEPLOY — إنشاء موقع ونشره على Netlify\n\n' +
    'أرسل ملفات موقعك واحداً بعد الآخر (HTML / CSS / JavaScript / صور) أو أرسل ملف ZIP واحداً يحتوي الموقع كاملاً.\n' +
    'يمكنك إرسال الصور أيضاً كصور من تيليجرام.\n' +
    'عندما تنتهي اضغط «📋 عرض الملفات» لمراجعة ملفاتك ثم «🚀 نشر الموقع الآن».\n\n' +
    'شروط النشر:\n' +
    '• يجب وجود index.html في الجذر\n' +
    '• الأنواع المسموحة: html, htm, css, js, json, svg, png, jpg, jpeg, gif, webp, ico, txt, md, xml, webmanifest, woff, woff2, ttf, otf, mp4, webm, mp3, wav, pdf\n' +
    '• ممنوع: PHP وملفات التنفيذ والملفات المخفية ومسارات الخروج من المجلد\n' +
    (lim.maxFileBytes ? `• الحد لكل ملف: ${formatBytes(lim.maxFileBytes)} — الحد الإجمالي: ${formatBytes(lim.maxTotalBytes || 0)}\n` : '')
  );
}

export function reviewText({ brand, files, totalBytes, name }) {
  const lines = files
    .map((f) => `• ${f.path} — ${formatBytes(f.size || f.content?.length || 0)}`)
    .slice(0, 80);
  const extra = files.length > 80 ? `\n… و ${files.length - 80} ملف آخر` : '';
  return (
    `📋 <b>مراجعة ملفات الموقع</b>\n\n` +
    `${brand}\n` +
    `عدد الملفات: ${files.length}\n` +
    `الحجم الإجمالي: ${formatBytes(totalBytes)}\n` +
    `اسم الموقع المقترح: ${name || 'sasuke-site'}\n\n` +
    `الملفات:\n${lines.join('\n')}${extra}\n\n` +
    `اضغط «🚀 نشر الموقع الآن» للنشر على Netlify أو «➕ إضافة ملفات» لإرسال المزيد.`
  );
}

export function developSummaryText({ brand, summary, files, warnings, imagesGenerated, imagesFallback }) {
  const lines = files.map((f) => `• ${f.path} — ${formatBytes(f.content?.length || 0)}`).slice(0, 80);
  const extra = files.length > 80 ? `\n… و ${files.length - 80} ملف آخر` : '';
  const warn = Array.isArray(warnings) && warnings.length ? `\n\n⚠️ ملاحظات:\n${warnings.slice(0, 6).map((w) => `• ${w}`).join('\n')}` : '';
  const imgNote =
    imagesFallback > 0 && imagesGenerated === 0
      ? '\nℹ️ صور الموقع: تم استخدام صور بديلة لأن توليد الصور غير مهيأ حالياً.'
      : imagesGenerated > 0
        ? `\n🖼️ صور مولّدة بالذكاء الاصطناعي: ${imagesGenerated}`
        : '';
  return (
    `🤖 <b>تم إنشاء مسودة الموقع</b>\n\n` +
    `${summary}\n\n` +
    `عدد الملفات: ${files.length}\n` +
    `${lines.join('\n')}${extra}${imgNote}${warn}\n\n` +
    `راجع الملفات ثم اختر: «✅ نشر على Netlify» للنشر، أو «✏️ تعديل الموقع» لطلب تعديلات بالذكاء الاصطناعي قبل النشر.`
  );
}

export function projectLine(p, { showOwner = false } = {}) {
  const statusIcon = p.status === 'published' ? '✅' : p.status === 'failed' ? '⚠️' : '🕓';
  const owner = showOwner ? ` — المالك: ${p.owner_telegram_id}` : '';
  return `${statusIcon} ${p.name} (${p.status})${owner}${p.site_url ? `\n   🔗 ${p.site_url}` : ''}`;
}

export function userSettingsText({ settings, user, projectCount }) {
  return (
    `⚙️ <b>الإعدادات</b>\n\n` +
    `البوت: ${settings.brand_name}\n` +
    `معرّفك في Telegram: ${user.telegram_id}\n` +
    `الدور: ${user.role}\n` +
    `الحالة: ${user.is_active ? '✅ مفعّل' : '⛔ غير مفعّل'}\n` +
    `مالك البوت: @${String(settings.owner_username).replace(/^@/, '')}\n\n` +
    `📁 مشاريعك: ${projectCount} / ${settings.features.max_projects_per_user}\n` +
    `🚀 DEPLOY: ${settings.features.deploy_enabled ? 'مفعّل' : 'معطّل'}\n` +
    `🤖 DEVELOP: ${settings.features.develop_enabled ? 'مفعّل' : 'معطّل'}`
  );
}

export function helpText(settings) {
  const brand = settings.brand_name || 'SASUKE DEPLOY';
  return `❓ <b>HELP — ${brand}</b>\n\n${settings.help_text}`;
}

export function ownerPanelText({ settings, storeKind }) {
  return (
    `👑 <b>لوحة المالك</b>\n\n` +
    `البوت: ${settings.brand_name}\n` +
    `المالك الوحيد: ${settings.ownerId}\n` +
    `قاعدة البيانات: ${storeKind === 'supabase' ? 'Supabase' : 'تخزين محلي مؤقت'}\n\n` +
    `اختر القسم المطلوب:`
  );
}

export function ownerUsersText(settings) {
  return `👥 <b>إدارة المستخدمين</b>\n\nأضف مستخدمين وفعّلهم أو عطّلهم أو احذفهم. المستخدم يحصل دائماً على دور USER فقط.\nاختر العملية:`;
}

export function ownerStatsText(stats) {
  return (
    `📊 <b>الإحصائيات</b>\n\n` +
    `👥 المستخدمون: ${stats.users.total} (مفعّل: ${stats.users.active} — معطّل: ${stats.users.inactive})\n` +
    `🌐 المشاريع: ${stats.projects}\n` +
    `📤 عمليات النشر الناجحة: ${stats.deploysSuccess}\n` +
    `⚠️ عمليات النشر الفاشلة: ${stats.deploysFailed}\n` +
    `🎨 إصدارات تخصيص البوت: ${stats.versions}`
  );
}

export function ownerSitesText(projects) {
  if (projects.length === 0) return '🌐 <b>إدارة المواقع</b>\n\nلا توجد مشاريع بعد.';
  const lines = projects.slice(0, 30).map((p, i) => `${i + 1}. ${projectLine(p, { showOwner: true })}`);
  const extra = projects.length > 30 ? `\n… و ${projects.length - 30} مشروع آخر` : '';
  return `🌐 <b>إدارة المواقع — جميع مشاريع المستخدمين</b>\n\n${lines.join('\n')}\n${extra}\n\nاختر مشروعاً:`;
}

export function activityText(rows) {
  if (rows.length === 0) return '📜 <b>سجل النشاطات</b>\n\nلا توجد نشاطات مسجلة بعد.';
  const lines = rows.map((r) => {
    const when = String(r.created_at || '').replace('T', ' ').slice(0, 16);
    const who = r.telegram_id || 'نظام';
    return `• ${when} — ${who} — ${r.action}`;
  });
  return `📜 <b>سجل النشاطات</b>\n\n${lines.join('\n')}`;
}

export function customizeMenuText(settings) {
  const labels = settings.menu_labels || {};
  const btns = settings.features.custom_buttons || [];
  const t = settings.theme;
  return (
    `🎨 <b>تخصيص البوت</b>\n\n` +
    `اسم البوت: ${settings.brand_name}\n` +
    `يوزر المالك: @${settings.owner_username}\n` +
    `رسالة الترحيب: ${String(settings.welcome_message).slice(0, 90)}${String(settings.welcome_message).length > 90 ? '…' : ''}\n\n` +
    `🎨 الألوان: الأساسي ${t.primary_color} — التمييز ${t.accent_color} — الخلفية ${t.background_color} — النص ${t.text_color}\n` +
    `🔤 الأزرار: DEPLOY=${labels.deploy} · DEVELOP=${labels.develop} · MY PROJECTS=${labels.projects} · SETTINGS=${labels.settings} · HELP=${labels.help}\n` +
    `⚙️ الميزات: DEPLOY ${settings.features.deploy_enabled ? '✅' : '⛔'} · DEVELOP ${settings.features.develop_enabled ? '✅' : '⛔'} · حد المشاريع ${settings.features.max_projects_per_user}\n` +
    `🧩 أزرار مخصصة: ${btns.length ? btns.map((b) => b.label).join('، ') : 'لا يوجد'}\n\n` +
    `استخدم التخصيص اليدوي أو الذكاء الاصطناعي (مع معاينة ونسخة احتياطية وتراجع).`
  );
}

export function aiCustomizePromptText() {
  return (
    `🤖 <b>AI BOT CUSTOMIZATION</b>\n\n` +
    `اكتب وصفاً بالعربية لما تريد تغييره في البوت. أمثلة:\n` +
    `• غيّر تصميم القائمة.\n` +
    `• غيّر لون الأزرار.\n` +
    `• غيّر رسالة الترحيب.\n` +
    `• أضف وظيفة جديدة.\n` +
    `• أعد تصميم واجهة البوت.\n\n` +
    `سيحلل الذكاء الاصطناعي إعدادات البوت وينشئ تعديلات حقيقية، وسترى معاينة وملخصاً قبل التطبيق، مع حفظ نسخة احتياطية وإمكانية التراجع.\n` +
    `🔒 لا يمكن تغيير OWNER ID أو تجاوز الصلاحيات.`
  );
}
