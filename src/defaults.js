/**
 * Default bot texts, theme (purple / black) and feature flags.
 * Every one of these can be changed by the OWNER through:
 *   🎨 تخصيص البوت  (manual edit)  or  🤖 AI BOT CUSTOMIZATION
 * Only the keys listed here are customizable; owner identity, roles and
 * permissions are never part of the settings and can never be changed.
 */
export const DEFAULT_SETTINGS = {
  brand_name: 'SASUKE DEPLOY',
  welcome_message:
    '👋 أهلاً {name} في {brand}!\n\n' +
    'هنا يمكنك إنشاء موقعك الإلكتروني بالذكاء الاصطناعي ونشره على الإنترنت في دقائق.\n' +
    'اختر من القائمة أدناه 🚀',
  owner_username: 'YOUR_TELEGRAM_USERNAME',
  help_text:
    '🚀 DEPLOY — أرسل ملفات موقعك (HTML / CSS / JS / صور) أو ملف ZIP وسأنشرها على Netlify.\n\n' +
    '🤖 DEVELOP — اكتب وصف موقعك بالعربية أو الإنجليزية وسيُنشئه الذكاء الاصطناعي، ثم عدّل قبل النشر.\n\n' +
    '📁 MY PROJECTS — مشاريعك: فتح، تعديل وإعادة نشر، أو حذف.\n\n' +
    '⚙️ SETTINGS — بيانات حسابك وحدود الاستخدام.',
  theme: {
    primary_color: '#8B5CF6',
    accent_color: '#A855F7',
    background_color: '#0B0614',
    text_color: '#F5F3FF',
  },
  menu_labels: {
    deploy: 'DEPLOY',
    develop: 'DEVELOP',
    projects: 'MY PROJECTS',
    settings: 'SETTINGS',
    help: 'HELP',
    owner: 'OWNER',
  },
  features: {
    deploy_enabled: true,
    develop_enabled: true,
    max_projects_per_user: 15,
    custom_buttons: [],
  },
};

const NESTED_OBJECT_KEYS = ['theme', 'menu_labels', 'features'];

export function cloneDefaults() {
  return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
}

/** Merge raw settings map ({key: value}) over defaults (deep for known nested objects). */
export function mergeSettings(raw = {}) {
  const merged = cloneDefaults();
  for (const [key, value] of Object.entries(raw || {})) {
    if (!(key in DEFAULT_SETTINGS)) continue;
    if (NESTED_OBJECT_KEYS.includes(key) && value && typeof value === 'object' && !Array.isArray(value)) {
      merged[key] = { ...merged[key], ...value };
    } else if (value !== undefined && value !== null) {
      merged[key] = value;
    }
  }
  if (!Array.isArray(merged.features.custom_buttons)) merged.features.custom_buttons = [];
  return merged;
}
