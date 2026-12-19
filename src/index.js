import { loadConfig } from './config.js';
import { createApp } from './app.js';
import { createServer } from './server.js';
import { createBot } from './bot.js';

async function main() {
  const config = loadConfig();
  const app = await createApp(config);

  console.log(`[SASUKE DEPLOY] store=${app.storeKind} owner=${config.ownerId}`);
  console.log(`[SASUKE DEPLOY] netlify=${app.netlify.configured ? 'configured' : 'missing token'} ai=${app.ai.configured ? 'configured' : 'missing key'} bot=${config.botToken ? 'configured' : 'missing token'}`);

  const server = createServer({ app });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, '0.0.0.0', resolve);
  });
  console.log(`[SASUKE DEPLOY] status page listening on 0.0.0.0:${config.port}`);

  let bot = null;
  if (config.botToken) {
    bot = createBot({ config, handlers: app.handlers });
    bot
      .launch({ dropPendingUpdates: true })
      .then(() => console.log('[SASUKE DEPLOY] Telegram bot started (long polling)'))
      .catch((err) => {
        console.error('[SASUKE DEPLOY] bot launch failed:', err?.message || err);
      });
  } else {
    console.warn('[SASUKE DEPLOY] TELEGRAM_BOT_TOKEN is not set — bot polling is disabled; status page still runs.');
  }

  const shutdown = async (signal) => {
    console.log(`[SASUKE DEPLOY] ${signal} received, shutting down...`);
    try {
      if (bot) bot.stop(signal);
    } catch {
      /* ignore */
    }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[SASUKE DEPLOY] fatal:', err);
  process.exit(1);
});
