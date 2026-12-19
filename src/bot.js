import { Telegraf } from 'telegraf';

export function isZipUpload(fileName = '', mimeType = '') {
  const n = String(fileName).toLowerCase();
  const m = String(mimeType).toLowerCase();
  return n.endsWith('.zip') || m === 'application/zip' || m === 'application/x-zip-compressed' || m === 'multipart/x-zip';
}

function safeBaseName(name, fallback) {
  const base = String(name || '').split(/[\\/]/).pop().trim();
  return (base || fallback).replace(/[\r\n\t]/g, '_').slice(0, 180);
}

/**
 * Wires Telegraf updates to the server-side handlers.
 * All authorization happens inside the handlers (never in the client).
 */
export function createBot({ config, handlers }) {
  const bot = new Telegraf(config.botToken, { handlerTimeout: 180000 });

  bot.on('callback_query', async (ctx) => {
    try {
      await handlers.handleCallback(ctx);
    } catch (err) {
      console.error('callback_query error:', err?.message || err);
    }
  });

  bot.on('text', async (ctx) => {
    try {
      await handlers.handleText(ctx);
    } catch (err) {
      console.error('text error:', err?.message || err);
    }
  });

  bot.on('document', async (ctx) => {
    try {
      const doc = ctx.message.document;
      const name = safeBaseName(doc.file_name, 'file');
      const zip = isZipUpload(name, doc.mime_type);
      const limit = zip ? config.limits.maxZipBytes : config.limits.maxFileBytes;
      if (doc.file_size && doc.file_size > limit) {
        await ctx.reply(`❌ حجم الملف أكبر من الحد المسموح (${Math.round(limit / 1024 / 1024)}MB).`);
        return;
      }
      const link = await ctx.telegram.getFileLink(doc.file_id);
      const res = await fetch(link.href);
      if (!res.ok) throw new Error(`telegram file download failed (${res.status})`);
      const content = Buffer.from(await res.arrayBuffer());
      await handlers.handleFile(ctx, { fileName: name, content, isZip: zip });
    } catch (err) {
      console.error('document error:', err?.message || err);
      await ctx.reply('❌ تعذّر استقبال الملف، حاول مرة أخرى.').catch(() => {});
    }
  });

  bot.on('photo', async (ctx) => {
    try {
      const photos = ctx.message.photo || [];
      const best = photos[photos.length - 1];
      if (!best) return;
      if (best.file_size && best.file_size > config.limits.maxFileBytes) {
        await ctx.reply('❌ حجم الصورة أكبر من الحد المسموح.');
        return;
      }
      const link = await ctx.telegram.getFileLink(best.file_id);
      const res = await fetch(link.href);
      if (!res.ok) throw new Error(`telegram photo download failed (${res.status})`);
      const content = Buffer.from(await res.arrayBuffer());
      const ext = String(link.pathname || '').toLowerCase().endsWith('.png') ? 'png' : 'jpg';
      const name = `photo-${Date.now()}.${ext}`;
      await handlers.handleFile(ctx, { fileName: name, content, isZip: false });
    } catch (err) {
      console.error('photo error:', err?.message || err);
      await ctx.reply('❌ تعذّر استقبال الصورة، حاول مرة أخرى.').catch(() => {});
    }
  });

  bot.catch((err) => {
    console.error('Bot error:', err?.message || err);
  });

  return bot;
}
