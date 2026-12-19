import { hasSupabase } from '../config.js';

/**
 * Returns the storage adapter: Supabase in production (when SUPABASE_URL and
 * SUPABASE_SERVICE_ROLE_KEY are configured), local JSON/disk store otherwise.
 */
export async function createStore(config) {
  if (hasSupabase(config)) {
    const { SupabaseStore } = await import('./supabase-store.js');
    const store = new SupabaseStore(config);
    await store.init();
    return { store, kind: 'supabase' };
  }
  const { JsonStore } = await import('./json-store.js');
  const store = new JsonStore({ dataDir: config.dataDir });
  await store.init();
  return { store, kind: 'local' };
}

export { StoreRuleError } from './json-store.js';
