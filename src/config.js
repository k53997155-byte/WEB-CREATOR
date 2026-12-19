import path from 'node:path';

/**
 * The single, immutable OWNER of SASUKE DEPLOY.
 * It is intentionally hard-coded and cannot be changed by env vars, the bot,
 * the database or AI customization.
 */
export const OWNER_TELEGRAM_ID = '9083549811';

export function isOwnerId(id) {
  return String(id) === OWNER_TELEGRAM_ID;
}

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function trimSlash(url) {
  return String(url || '').replace(/\/+$/, '');
}

export function loadConfig(env = process.env) {
  const dataDir = env.DATA_DIR ? path.resolve(env.DATA_DIR) : path.resolve(process.cwd(), 'data');
  return {
    ownerId: OWNER_TELEGRAM_ID,
    botToken: (env.TELEGRAM_BOT_TOKEN || '').trim(),
    dataDir,
    port: Number(env.PORT || 3000),
    netlify: {
      token: (env.NETLIFY_ACCESS_TOKEN || '').trim(),
      apiBase: trimSlash(env.NETLIFY_API_BASE || 'https://api.netlify.com/api/v1'),
      pollIntervalMs: num(env.NETLIFY_POLL_INTERVAL_MS, 2500),
      pollTimeoutMs: num(env.NETLIFY_POLL_TIMEOUT_MS, 90000),
    },
    ai: {
      apiKey: (env.AI_API_KEY || '').trim(),
      baseUrl: trimSlash(env.AI_BASE_URL || 'https://api.openai.com/v1'),
      model: (env.AI_MODEL || 'gpt-4o-mini').trim(),
      imageModel: (env.AI_IMAGE_MODEL || '').trim(),
      timeoutMs: num(env.AI_TIMEOUT_MS, 120000),
    },
    supabase: {
      url: trimSlash(env.SUPABASE_URL || ''),
      serviceRoleKey: (env.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
      storageBucket: (env.SUPABASE_STORAGE_BUCKET || 'project-files').trim(),
    },
    limits: {
      maxFilesPerProject: num(env.MAX_FILES_PER_PROJECT, 60),
      maxFileBytes: num(env.MAX_FILE_BYTES, 2 * 1024 * 1024),
      maxTotalBytes: num(env.MAX_TOTAL_BYTES, 15 * 1024 * 1024),
      maxZipBytes: num(env.MAX_ZIP_BYTES, 20 * 1024 * 1024),
      maxZipEntries: num(env.MAX_ZIP_ENTRIES, 300),
      maxZipRatio: num(env.MAX_ZIP_RATIO, 150),
      rateWindowMs: num(env.RATE_LIMIT_WINDOW_MS, 60000),
      rateMaxActions: num(env.RATE_LIMIT_MAX, 30),
      deployCooldownMs: num(env.DEPLOY_COOLDOWN_MS, 15000),
    },
  };
}

export function hasNetlify(cfg) {
  return Boolean(cfg.netlify.token);
}

export function hasAi(cfg) {
  return Boolean(cfg.ai.apiKey);
}

export function hasSupabase(cfg) {
  return Boolean(cfg.supabase.url && cfg.supabase.serviceRoleKey);
}
