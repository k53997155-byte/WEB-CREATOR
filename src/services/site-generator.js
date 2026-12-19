import { AiError } from './ai.js';
import { validateFile, ALLOWED_EXTENSIONS, TEXT_EXTENSIONS } from '../security/files.js';

export class SiteGenerationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SiteGenerationError';
  }
}

// 1x1 purple PNG — used when AI image generation is not configured or fails.
const PLACEHOLDER_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

const ALLOWED_EXT_LIST = [...ALLOWED_EXTENSIONS].join(', ');

function systemPrompt() {
  return (
    'You are "SASUKE DEPLOY", an expert full-stack web designer and front-end developer. ' +
    'You build complete, polished, production-ready static websites (HTML + CSS + JavaScript + images) ' +
    'and send them to Netlify. All files are static — never generate PHP, server code, Node scripts on a server, or database code. ' +
    'Design quality: modern, responsive, RTL-aware when the request is in Arabic, accessible, semantic HTML5, ' +
    'clean CSS with custom properties, a distinctive purple/black aesthetic unless the request asks otherwise, ' +
    'smooth animations, and realistic original copy in the requested language (Arabic or English). ' +
    'Go beyond a bare skeleton: produce a real multi-section landing page or the pages the request implies ' +
    '(e.g. index.html, about.html, services.html, contact.html, styles.css, script.js). ' +
    'You MUST include "index.html" at the root that links the CSS and JS files. ' +
    'Every file you reference in HTML must exist either in "files" or in "images". ' +
    'Never embed base64 data URIs for large images — list needed raster images in "images" with a descriptive prompt. ' +
    'Inline SVG icons are fine. ' +
    `Allowed file extensions: ${ALLOWED_EXT_LIST}. ` +
    'File paths must be relative, use forward slashes, no leading slash, no "..", no hidden files (no leading dot), ' +
    'no spaces at path start, and only letters/digits/underscore/hyphen/dot/space in names. ' +
    'Reply with ONLY a valid JSON object (no prose, no markdown fences) of this exact shape:\n' +
    '{"name":"short slug name of the site",' +
    '"summary":"2-3 sentences describing the site (in the user language)",' +
    '"files":[{"path":"index.html","content":"<full file content>"}],' +
    '"images":[{"path":"assets/hero.png","prompt":"detailed image prompt"}]}'
  );
}

function placeholderPng() {
  return Buffer.from(PLACEHOLDER_PNG_BASE64, 'base64');
}

function normalizePlanFiles(filesRaw) {
  const out = [];
  if (!Array.isArray(filesRaw)) return out;
  for (const item of filesRaw) {
    if (!item || typeof item !== 'object') continue;
    const p = typeof item.path === 'string' ? item.path : '';
    const c = typeof item.content === 'string' ? item.content : null;
    if (!p || c === null) continue;
    out.push({ path: p, content: c });
  }
  return out;
}

function slugName(input, fallback = 'sasuke-site') {
  const slug = String(input || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  return slug || fallback;
}

export class SiteGenerator {
  constructor({ ai, limits = {} }) {
    this.ai = ai;
    this.limits = {
      maxFilesPerProject: limits.maxFilesPerProject || 60,
      maxFileBytes: limits.maxFileBytes || 2 * 1024 * 1024,
      maxTotalBytes: limits.maxTotalBytes || 15 * 1024 * 1024,
    };
  }

  /**
   * Materialise an AI plan into validated project files (text files + images).
   * Invalid files are dropped with a warning; missing index.html is an error.
   */
  async materialize(plan) {
    const warnings = [];
    const files = new Map();
    let totalBytes = 0;

    const textFiles = normalizePlanFiles(plan?.files);
    for (const raw of textFiles) {
      if (files.size >= this.limits.maxFilesPerProject) {
        warnings.push(`تم تجاهل ملفات إضافية بعد تجاوز حد ${this.limits.maxFilesPerProject} ملف`);
        break;
      }
      try {
        const validated = validateFile(raw.path, raw.content, { maxFileBytes: this.limits.maxFileBytes });
        if (totalBytes + validated.size > this.limits.maxTotalBytes) {
          warnings.push(`تجاوز الحجم الإجمالي — تم تجاهل ${validated.path}`);
          continue;
        }
        totalBytes += validated.size;
        files.set(validated.path, {
          path: validated.path,
          content: validated.content,
          contentType: validated.contentType,
        });
      } catch (err) {
        warnings.push(`تم تجاهل ${raw.path}: ${err.message}`);
      }
    }

    const imageSpecs = Array.isArray(plan?.images) ? plan.images : [];
    let imagesGenerated = 0;
    let imagesFallback = 0;
    for (const spec of imageSpecs) {
      if (!spec || typeof spec !== 'object') continue;
      if (files.size >= this.limits.maxFilesPerProject) break;
      let relPath;
      try {
        const probe = validateFile(String(spec.path || ''), placeholderPng(), { maxFileBytes: this.limits.maxFileBytes });
        relPath = probe.path;
      } catch {
        warnings.push(`تم تجاهل صورة بمسار غير صالح: ${spec?.path}`);
        continue;
      }
      const ext = relPath.split('.').pop().toLowerCase();
      if (!['png', 'jpg', 'jpeg', 'webp'].includes(ext)) {
        warnings.push(`امتداد صورة غير مدعوم: ${relPath}`);
        continue;
      }
      let chosen = null;
      if (this.ai.imagesConfigured && typeof spec.prompt === 'string' && spec.prompt.trim()) {
        try {
          const img = await this.ai.generateImage(spec.prompt.trim());
          let buffer = img.buffer;
          let targetExt = ext;
          // Ensure the returned image matches the requested extension.
          const isPng = buffer.length > 8 && buffer[0] === 0x89 && buffer[1] === 0x50;
          const isJpg = buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8;
          const isWebp = buffer.length > 12 && buffer.subarray(0, 4).toString('latin1') === 'RIFF';
          const actual = isPng ? 'png' : isJpg ? 'jpg' : isWebp ? 'webp' : null;
          if (actual && actual !== targetExt && !(targetExt === 'jpeg' && actual === 'jpg')) {
            relPath = relPath.replace(/\.[^.]+$/, `.${actual}`);
            targetExt = actual;
          }
          const validated = validateFile(relPath, buffer, { maxFileBytes: this.limits.maxFileBytes });
          chosen = { path: validated.path, content: validated.content, contentType: validated.contentType };
          imagesGenerated++;
        } catch (err) {
          warnings.push(`تعذّر توليد الصورة ${relPath}: ${err.message} — تم استخدام صورة بديلة`);
        }
      }
      if (!chosen) {
        // Fallback: valid placeholder PNG at the exact requested path so HTML links still resolve.
        try {
          const validated = validateFile(relPath, placeholderPng(), { maxFileBytes: this.limits.maxFileBytes });
          chosen = { path: validated.path, content: validated.content, contentType: validated.contentType };
          imagesFallback++;
        } catch (err) {
          warnings.push(`تم تجاهل الصورة ${relPath}: ${err.message}`);
          continue;
        }
      }
      files.set(chosen.path, chosen);
      totalBytes += chosen.content.length;
    }

    // Guarantee index.html exists at root.
    if (!files.has('index.html')) {
      const rootHtml = [...files.keys()].filter((p) => !p.includes('/') && /\.html?$/i.test(p));
      if (rootHtml.length > 0) {
        const first = rootHtml.sort((a, b) => (a === 'page.html' ? 1 : 0) - (b === 'page.html' ? 1 : 0))[0];
        const entry = files.get(first);
        files.delete(first);
        files.set('index.html', { ...entry, path: 'index.html' });
        warnings.push(`تم اعتماد ${first} كصفحة رئيسية index.html`);
      } else {
        throw new SiteGenerationError('الموقع الذي أنشأه الذكاء الاصطناعي لا يحتوي على صفحة index.html');
      }
    }

    // Remove binary placeholders from token-heavy text if any; not needed but keeps map ordered.
    const ordered = [...files.values()].sort((a, b) => a.path.localeCompare(b.path));
    return { files: ordered, warnings, imagesGenerated, imagesFallback };
  }

  async generate({ description }) {
    if (!this.ai.configured) throw new SiteGenerationError('AI_API_KEY غير مهيأ على الخادم');
    const messages = [
      { role: 'system', content: systemPrompt() },
      {
        role: 'user',
        content: `Create a complete website for this request (Arabic or English):\n"""${description}"""\nReturn only the JSON object.`,
      },
    ];
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const plan = await this.ai.json(messages, { temperature: 0.6, maxTokens: 8000 });
        const materialized = await this.materialize(plan);
        return {
          name: slugName(plan?.name || description),
          summary: String(plan?.summary || '').trim().slice(0, 1500) || 'تم إنشاء الموقع بنجاح.',
          files: materialized.files,
          warnings: materialized.warnings,
          imagesGenerated: materialized.imagesGenerated,
          imagesFallback: materialized.imagesFallback,
        };
      } catch (err) {
        lastError = err;
        if (attempt === 0) {
          messages.push({
            role: 'assistant',
            content: '{"error":"invalid response"}',
          });
          messages.push({
            role: 'user',
            content:
              `Your previous reply was invalid (${err.message}). ` +
              'Reply again with ONLY the JSON object. Make sure "files" contains a root "index.html" with full HTML content, ' +
              'valid relative paths, and allowed extensions.',
          });
        }
      }
    }
    if (lastError instanceof SiteGenerationError) throw lastError;
    if (lastError instanceof AiError) throw new SiteGenerationError(lastError.message);
    throw new SiteGenerationError(`فشل إنشاء الموقع: ${lastError?.message || 'خطأ غير معروف'}`);
  }

  /**
   * Apply a user's requested edits to existing generated/uploaded files.
   * @param {{files: Array<{path:string, content:Buffer, contentType:string}>, editRequest: string}} input
   */
  async edit({ files, editRequest }) {
    if (!this.ai.configured) throw new SiteGenerationError('AI_API_KEY غير مهيأ على الخادم');
    const existingList = files.map((f) => {
      const ext = f.path.split('.').pop().toLowerCase();
      if (TEXT_EXTENSIONS.has(ext)) {
        const text = f.content.toString('utf8');
        const clipped = text.length > 14000 ? `${text.slice(0, 14000)}\n<!-- ...[truncated]... -->` : text;
        return `=== FILE: ${f.path} ===\n${clipped}`;
      }
      return `=== FILE: ${f.path} (binary image, keep as is) ===`;
    });
    const messages = [
      { role: 'system', content: systemPrompt() },
      {
        role: 'user',
        content:
          'Here are the current website files:\n\n' +
          existingList.join('\n\n') +
          '\n\nApply this edit request from the user:\n"""' +
          editRequest +
          '"""\n\nReturn ONLY a JSON object of this exact shape:\n' +
          '{"summary":"what changed (user language)","files":[{"path":"relative/path","content":"FULL updated file content"}],' +
          '"delete":["paths/to/remove"],"images":[{"path":"assets/x.png","prompt":"..."}]}\n' +
          'Only include files that change or are new in "files" (full content). Keep everything else unchanged. ' +
          'Never delete "index.html".',
      },
    ];
    const plan = await this.ai.json(messages, { temperature: 0.4, maxTokens: 8000 });
    const warnings = [];

    const map = new Map();
    for (const f of files) {
      map.set(f.path, { path: f.path, content: f.content, contentType: f.contentType });
    }

    const deletions = Array.isArray(plan?.delete) ? plan.delete : [];
    for (const del of deletions) {
      if (typeof del !== 'string') continue;
      if (del.toLowerCase() === 'index.html') continue;
      if (map.delete(del)) warnings.push(`حُذف: ${del}`);
    }

    for (const raw of normalizePlanFiles(plan?.files)) {
      if (map.size >= this.limits.maxFilesPerProject && !map.has(raw.path)) {
        warnings.push(`تم تجاهل ${raw.path}: تجاوز حد عدد الملفات`);
        continue;
      }
      try {
        const validated = validateFile(raw.path, raw.content, { maxFileBytes: this.limits.maxFileBytes });
        map.set(validated.path, {
          path: validated.path,
          content: validated.content,
          contentType: validated.contentType,
        });
      } catch (err) {
        warnings.push(`تم تجاهل ${raw.path}: ${err.message}`);
      }
    }

    const imageSpecs = Array.isArray(plan?.images) ? plan.images : [];
    for (const spec of imageSpecs) {
      if (!spec || typeof spec !== 'object') continue;
      let relPath;
      try {
        const probe = validateFile(String(spec.path || ''), placeholderPng(), { maxFileBytes: this.limits.maxFileBytes });
        relPath = probe.path;
      } catch {
        warnings.push(`تم تجاهل صورة بمسار غير صالح: ${spec?.path}`);
        continue;
      }
      const ext = relPath.split('.').pop().toLowerCase();
      if (!['png', 'jpg', 'jpeg', 'webp'].includes(ext)) continue;
      let buffer = placeholderPng();
      if (this.ai.imagesConfigured && typeof spec.prompt === 'string' && spec.prompt.trim()) {
        try {
          const img = await this.ai.generateImage(spec.prompt.trim());
          buffer = img.buffer;
          const isPng = buffer.length > 8 && buffer[0] === 0x89 && buffer[1] === 0x50;
          const isJpg = buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8;
          const isWebp = buffer.length > 12 && buffer.subarray(0, 4).toString('latin1') === 'RIFF';
          const actual = isPng ? 'png' : isJpg ? 'jpg' : isWebp ? 'webp' : ext;
          if (actual !== ext && !(ext === 'jpeg' && actual === 'jpg')) relPath = relPath.replace(/\.[^.]+$/, `.${actual}`);
        } catch (err) {
          warnings.push(`تعذّر توليد الصورة ${relPath}: ${err.message} — تم استخدام صورة بديلة`);
        }
      }
      try {
        const validated = validateFile(relPath, buffer, { maxFileBytes: this.limits.maxFileBytes });
        map.set(validated.path, { path: validated.path, content: validated.content, contentType: validated.contentType });
      } catch (err) {
        warnings.push(`تم تجاهل الصورة ${relPath}: ${err.message}`);
      }
    }

    if (map.size === 0) throw new SiteGenerationError('لم يعد هناك أي ملفات بعد التعديل');
    if (!map.has('index.html')) {
      const rootHtml = [...map.keys()].filter((p) => !p.includes('/') && /\.html?$/i.test(p));
      if (rootHtml.length > 0) {
        const first = rootHtml[0];
        const entry = map.get(first);
        map.delete(first);
        map.set('index.html', { ...entry, path: 'index.html' });
      } else {
        throw new SiteGenerationError('التعديل أزال صفحة index.html — لم يتم تطبيق التعديل');
      }
    }
    const ordered = [...map.values()].sort((a, b) => a.path.localeCompare(b.path));
    return {
      summary: String(plan?.summary || '').trim().slice(0, 1500) || 'تم تطبيق التعديلات.',
      files: ordered,
      warnings,
    };
  }
}
