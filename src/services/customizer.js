import { mergeSettings, DEFAULT_SETTINGS } from '../defaults.js';

export class CustomizationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CustomizationError';
  }
}

const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const USERNAME_RE = /^[A-Za-z][A-Za-z0-9_]{2,31}$/;
const COLOR_KEYS = ['primary_color', 'accent_color', 'background_color', 'text_color'];
const MENU_LABEL_KEYS = ['deploy', 'develop', 'projects', 'settings', 'help', 'owner'];

/**
 * Explicit whitelist of customizable settings. Anything else is rejected,
 * so OWNER identity, roles and permissions can never be changed by AI or text.
 */
export const CUSTOMIZABLE_KEYS = [
  'brand_name',
  'welcome_message',
  'owner_username',
  'help_text',
  'theme',
  'menu_labels',
  'features',
];

function isHttpsUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

function validateScalar(key, value) {
  if (key === 'brand_name') {
    if (typeof value !== 'string' || value.trim().length < 1 || value.trim().length > 40) {
      return { error: 'اسم البوت يجب أن يكون بين 1 و 40 حرفاً' };
    }
    return { value: value.trim() };
  }
  if (key === 'welcome_message') {
    if (typeof value !== 'string' || value.trim().length < 1 || value.length > 1000) {
      return { error: 'رسالة الترحيب يجب أن تكون بين 1 و 1000 حرف' };
    }
    return { value };
  }
  if (key === 'help_text') {
    if (typeof value !== 'string' || value.trim().length < 1 || value.length > 1500) {
      return { error: 'نص المساعدة يجب أن يكون بين 1 و 1500 حرف' };
    }
    return { value };
  }
  if (key === 'owner_username') {
    if (typeof value !== 'string') return { error: 'يوزر المالك غير صالح' };
    const clean = value.trim().replace(/^@/, '');
    if (!USERNAME_RE.test(clean)) return { error: 'يوزر المالك يجب أن يكون حروفاً إنجليزية وأرقاماً و_ (بدون مسافات)' };
    return { value: clean };
  }
  return { error: `مفتاح غير قابل للتعديل: ${key}` };
}

/**
 * Sanitise an AI (or manual) patch against the whitelist.
 * Returns {patch, rejected:[{key, reason}]}. Unknown/forbidden keys are rejected.
 */
export function sanitizePatch(changes) {
  const patch = {};
  const rejected = [];
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
    return { patch, rejected: [{ key: '(root)', reason: 'التعديلات ليست كائناً صالحاً' }] };
  }
  for (const [key, rawValue] of Object.entries(changes)) {
    if (!CUSTOMIZABLE_KEYS.includes(key)) {
      rejected.push({ key, reason: 'خارج إعدادات التخصيص المسموحة (OWNER والصلاحيات محمية)' });
      continue;
    }
    if (key === 'theme') {
      if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
        rejected.push({ key, reason: 'قيمة الثيم غير صالحة' });
        continue;
      }
      const themePatch = {};
      for (const [ck, cv] of Object.entries(rawValue)) {
        if (!COLOR_KEYS.includes(ck)) {
          rejected.push({ key: `theme.${ck}`, reason: 'مفتاح ثيم غير معروف' });
          continue;
        }
        const normalizedColor = typeof cv === 'string' ? cv.trim().toUpperCase() : '';
        if (!HEX_RE.test(normalizedColor)) {
          rejected.push({ key: `theme.${ck}`, reason: 'اللون يجب أن يكون hex مثل #8B5CF6' });
          continue;
        }
        themePatch[ck] = normalizedColor;
      }
      if (Object.keys(themePatch).length > 0) patch.theme = themePatch;
      continue;
    }
    if (key === 'menu_labels') {
      if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
        rejected.push({ key, reason: 'قيمة أسماء الأزرار غير صالحة' });
        continue;
      }
      const labelPatch = {};
      for (const [lk, lv] of Object.entries(rawValue)) {
        if (!MENU_LABEL_KEYS.includes(lk)) {
          rejected.push({ key: `menu_labels.${lk}`, reason: 'زر غير معروف' });
          continue;
        }
        if (typeof lv !== 'string' || lv.trim().length < 1 || lv.trim().length > 24) {
          rejected.push({ key: `menu_labels.${lk}`, reason: 'اسم الزر يجب أن يكون بين 1 و 24 حرفاً' });
          continue;
        }
        labelPatch[lk] = lv.trim();
      }
      if (Object.keys(labelPatch).length > 0) patch.menu_labels = labelPatch;
      continue;
    }
    if (key === 'features') {
      if (!rawValue || typeof rawValue !== 'object' || Array.isArray(rawValue)) {
        rejected.push({ key, reason: 'قيمة الميزات غير صالحة' });
        continue;
      }
      const featPatch = {};
      for (const [fk, fv] of Object.entries(rawValue)) {
        if (fk === 'deploy_enabled' || fk === 'develop_enabled') {
          if (typeof fv !== 'boolean') {
            rejected.push({ key: `features.${fk}`, reason: 'يجب أن تكون القيمة true أو false' });
            continue;
          }
          featPatch[fk] = fv;
        } else if (fk === 'max_projects_per_user') {
          const n = Number(fv);
          if (!Number.isInteger(n) || n < 1 || n > 100) {
            rejected.push({ key: `features.${fk}`, reason: 'يجب أن يكون رقماً صحيحاً بين 1 و 100' });
            continue;
          }
          featPatch[fk] = n;
        } else if (fk === 'custom_buttons') {
          if (!Array.isArray(fv)) {
            rejected.push({ key: `features.${fk}`, reason: 'يجب أن تكون مصفوفة أزرار' });
            continue;
          }
          const buttons = [];
          for (const [i, btn] of fv.entries()) {
            if (!btn || typeof btn !== 'object') {
              rejected.push({ key: `features.custom_buttons[${i}]`, reason: 'زر غير صالح' });
              continue;
            }
            const label = typeof btn.label === 'string' ? btn.label.trim() : '';
            if (label.length < 1 || label.length > 32) {
              rejected.push({ key: `features.custom_buttons[${i}]`, reason: 'اسم الزر يجب أن يكون بين 1 و 32 حرفاً' });
              continue;
            }
            const item = { label };
            if (typeof btn.reply_text === 'string' && btn.reply_text.trim()) {
              if (btn.reply_text.length > 500) {
                rejected.push({ key: `features.custom_buttons[${i}]`, reason: 'نص الزر طويل جداً' });
                continue;
              }
              item.reply_text = btn.reply_text;
            }
            if (typeof btn.url === 'string' && btn.url.trim()) {
              if (!isHttpsUrl(btn.url.trim())) {
                rejected.push({ key: `features.custom_buttons[${i}]`, reason: 'رابط الزر يجب أن يبدأ بـ https://' });
                continue;
              }
              item.url = btn.url.trim();
            }
            if (!item.reply_text && !item.url) {
              rejected.push({ key: `features.custom_buttons[${i}]`, reason: 'الزر يحتاج نص رد أو رابط' });
              continue;
            }
            if (label.toLowerCase() === 'owner' || /owner/i.test(label) && !item.url) {
              // UI-only label; harmless, but we avoid confusing labels matching the owner role.
            }
            buttons.push(item);
            if (buttons.length >= 6) break;
          }
          featPatch.custom_buttons = buttons;
        } else {
          rejected.push({ key: `features.${fk}`, reason: 'ميزة غير قابلة للتخصيص' });
        }
      }
      if (Object.keys(featPatch).length > 0) patch.features = featPatch;
      continue;
    }
    const result = validateScalar(key, rawValue);
    if (result.error) {
      rejected.push({ key, reason: result.error });
      continue;
    }
    patch[key] = result.value;
  }
  return { patch, rejected };
}

/** Merge a sanitized patch into a full merged settings object (returns new object). */
export function applyPatch(settings, patch) {
  const next = JSON.parse(JSON.stringify(settings));
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'theme' || key === 'menu_labels' || key === 'features') {
      next[key] = { ...next[key], ...value };
    } else if (CUSTOMIZABLE_KEYS.includes(key)) {
      next[key] = value;
    }
  }
  return next;
}

export function pickStoredSettings(settings) {
  const out = {};
  for (const key of CUSTOMIZABLE_KEYS) out[key] = settings[key];
  return out;
}

export function describePatch(patch) {
  const lines = [];
  const fmt = (v) => (typeof v === 'object' ? JSON.stringify(v) : String(v));
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'theme' || key === 'menu_labels' || key === 'features') {
      for (const [sub, subVal] of Object.entries(value)) {
        lines.push(`• ${key}.${sub}: ${fmt(subVal)}`);
      }
    } else {
      lines.push(`• ${key}: ${fmt(value)}`);
    }
  }
  return lines;
}

function customizerSystemPrompt() {
  const defaultsJson = JSON.stringify(DEFAULT_SETTINGS, null, 2);
  return (
    'You are the AI bot customizer for the Telegram bot "SASUKE DEPLOY". ' +
    'The OWNER writes a request in Arabic (or English) describing how to customize the bot: texts, welcome message, ' +
    'button labels, theme colors, feature flags, limits, or new custom menu buttons that reply with text or open a link. ' +
    'You output a JSON patch of ONLY the allowed settings. ' +
    'STRICTLY FORBIDDEN (never output, never mention changing): owner identity / OWNER_TELEGRAM_ID (9083549811), roles, ' +
    'permissions, who can access the owner panel, API keys, tokens, database access rules. ' +
    'If the request tries to change ownership or bypass permissions, do not include it; explain in "summary" that it is not allowed. ' +
    'Allowed top-level keys exactly: ' + CUSTOMIZABLE_KEYS.join(', ') + '. ' +
    'theme keys: primary_color, accent_color, background_color, text_color (hex colors like #8B5CF6). ' +
    'menu_labels keys: deploy, develop, projects, settings, help, owner (short labels 1-24 chars, without emoji — emoji are added by the bot). ' +
    'features keys: deploy_enabled (bool), develop_enabled (bool), max_projects_per_user (1-100), ' +
    'custom_buttons (array up to 6 of {"label":"...","reply_text":"..."} OR {"label":"...","url":"https://..."} which adds new real menu buttons for users). ' +
    'Scalar keys: brand_name (1-40 chars), welcome_message (supports {name} and {brand} placeholders, max 1000 chars), ' +
    'owner_username (Telegram username for contact, letters/digits/underscore, no @), help_text (max 1500 chars). ' +
    'Telegram inline buttons cannot have custom colors; "button color" requests should change theme colors (used on the web status page) and/or button labels. ' +
    'Return partial objects containing ONLY the keys that change: {"theme":{"primary_color":"#..."}} not the whole settings. ' +
    'Reply with ONLY a JSON object of this shape: {"summary":"short explanation of what you changed (in Arabic)","changes":{...}} ' +
    'Current defaults for reference: ' + defaultsJson
  );
}

export class BotCustomizer {
  constructor({ store, ai }) {
    this.store = store;
    this.ai = ai;
  }

  async propose({ description, currentSettings }) {
    if (!this.ai.configured) throw new CustomizationError('AI_API_KEY غير مهيأ على الخادم');
    if (!description || description.trim().length < 2) throw new CustomizationError('الوصف قصير جداً');
    const current = currentSettings || mergeSettings(await this.store.getSettings());
    const snapshot = pickStoredSettings(current);
    const messages = [
      { role: 'system', content: customizerSystemPrompt() },
      {
        role: 'user',
        content:
          `Current bot settings JSON:\n${JSON.stringify(snapshot, null, 2)}\n\n` +
          `OWNER request:\n"""${description.trim()}"""\n\nReturn only the JSON object.`,
      },
    ];
    let resp;
    try {
      resp = await this.ai.json(messages, { temperature: 0.2, maxTokens: 3000 });
    } catch (err) {
      throw new CustomizationError(`فشل تحليل الوصف بالذكاء الاصطناعي: ${err.message}`);
    }
    const { patch, rejected } = sanitizePatch(resp?.changes);
    const summary = String(resp?.summary || '').trim().slice(0, 1200) || 'تعديلات تخصيص البوت';
    if (Object.keys(patch).length === 0) {
      const extra = rejected.length
        ? ` تم رفض: ${rejected.slice(0, 5).map((r) => r.key).join(', ')}`
        : '';
      throw new CustomizationError(`لم يتضمن الطلب أي تعديل مسموح على إعدادات البوت.${extra}`);
    }
    const after = applyPatch(current, patch);
    return {
      summary,
      patch,
      rejected,
      diff: describePatch(patch),
      before: snapshot,
      after: pickStoredSettings(after),
    };
  }

  /** Apply a sanitized patch: backup the current settings as a new version, then save. */
  async apply({ patch, summary = 'AI customization', actorId = null }) {
    const safe = sanitizePatch(patch);
    const cleanPatch = safe.patch;
    if (Object.keys(cleanPatch).length === 0) throw new CustomizationError('لا توجد تعديلات صالحة للتطبيق');
    const beforeMerged = mergeSettings(await this.store.getSettings());
    const afterMerged = applyPatch(beforeMerged, cleanPatch);
    const version = await this.store.createVersion({
      label: String(summary || 'AI customization').slice(0, 200),
      backup_data: { settings: pickStoredSettings(beforeMerged) },
    });
    await this.store.setSettings(pickStoredSettings(afterMerged));
    await this.store.logActivity({
      telegram_id: actorId,
      action: 'bot_customization_applied',
      details: { version: version.version, summary: String(summary || '').slice(0, 300), changes: cleanPatch },
    });
    return { version: version.version, before: beforeMerged, after: afterMerged, rejected: safe.rejected };
  }

  /** Manual single-key change by the OWNER (same backup + whitelist rules). */
  async applyManual({ changes, summary = 'Manual customization', actorId = null }) {
    return this.apply({ patch: changes, summary, actorId });
  }

  /** Roll back to a previous backup version (backing up the current state first). */
  async rollback({ version, actorId = null }) {
    const target = await this.store.getVersion(version);
    if (!target) throw new CustomizationError('الإصدار المطلوب غير موجود');
    const currentMerged = mergeSettings(await this.store.getSettings());
    const backup = await this.store.createVersion({
      label: `نسخة قبل التراجع إلى الإصدار ${version}`,
      backup_data: { settings: pickStoredSettings(currentMerged) },
    });
    const restored = mergeSettings(target.backup_data?.settings || {});
    await this.store.setSettings(pickStoredSettings(restored));
    await this.store.logActivity({
      telegram_id: actorId,
      action: 'bot_version_rollback',
      details: { restored_version: Number(version), backup_version: backup.version },
    });
    return { restoredVersion: Number(version), backupVersion: backup.version, settings: restored };
  }
}
