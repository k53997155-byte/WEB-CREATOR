/**
 * Static sanity check: every source module imports cleanly, the immutable owner
 * constant is intact and required public files exist.
 */
import fs from 'node:fs/promises';
import { OWNER_TELEGRAM_ID } from '../src/config.js';

const mods = [
  '../src/config.js',
  '../src/defaults.js',
  '../src/security/files.js',
  '../src/security/zip.js',
  '../src/security/limits.js',
  '../src/services/netlify.js',
  '../src/services/ai.js',
  '../src/services/site-generator.js',
  '../src/services/customizer.js',
  '../src/ui/texts.js',
  '../src/ui/keyboards.js',
  '../src/handlers.js',
  '../src/store/json-store.js',
  '../src/store/supabase-store.js',
  '../src/app.js',
  '../src/bot.js',
  '../src/server.js',
];

for (const m of mods) await import(m);
if (OWNER_TELEGRAM_ID !== '9083549811') throw new Error('owner id changed!');

for (const f of ['package.json', 'supabase/schema.sql', '.env.example', 'README.md']) {
  await fs.access(new URL(`../${f}`, import.meta.url));
}
console.log('check ok: modules import, owner immutable, required files present');
