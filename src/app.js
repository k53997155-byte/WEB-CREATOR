import { loadConfig } from './config.js';
import { createStore } from './store/index.js';
import { NetlifyClient } from './services/netlify.js';
import { AiClient } from './services/ai.js';
import { SiteGenerator } from './services/site-generator.js';
import { BotCustomizer } from './services/customizer.js';
import { RateLimiter } from './security/limits.js';
import { createHandlers } from './handlers.js';

/**
 * Builds the full application: storage adapter, external service clients,
 * services, authorization handlers and the owner account.
 */
export async function createApp(config = loadConfig()) {
  const { store, kind } = await createStore(config);
  const netlify = new NetlifyClient({
    token: config.netlify.token,
    apiBase: config.netlify.apiBase,
    pollIntervalMs: config.netlify.pollIntervalMs,
    pollTimeoutMs: config.netlify.pollTimeoutMs,
  });
  const ai = new AiClient(config.ai);
  const generator = new SiteGenerator({ ai, limits: config.limits });
  const customizer = new BotCustomizer({ store, ai });
  const limiter = new RateLimiter({ windowMs: config.limits.rateWindowMs, max: config.limits.rateMaxActions });
  await store.ensureOwner();
  const handlers = createHandlers({
    config,
    store,
    storeKind: kind,
    netlify,
    ai,
    generator,
    customizer,
    limiter,
  });
  return { config, store, storeKind: kind, netlify, ai, generator, customizer, limiter, handlers };
}
