/**
 * Uploaded-file security: path sanitisation, extension allow-list, magic-byte
 * checks and content sniffing. Uploaded files are only ever uploaded to Netlify
 * as static assets — they are never executed by this server.
 */

export class FileSecurityError extends Error {
  constructor(message) {
    super(message);
    this.name = 'FileSecurityError';
  }
}

export const CONTENT_TYPES = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'application/javascript; charset=utf-8',
  mjs: 'application/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  webmanifest: 'application/manifest+json',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  pdf: 'application/pdf',
  map: 'application/json; charset=utf-8',
};

export const ALLOWED_EXTENSIONS = new Set(Object.keys(CONTENT_TYPES));

export const TEXT_EXTENSIONS = new Set([
  'html', 'htm', 'css', 'js', 'mjs', 'json', 'webmanifest', 'svg', 'txt', 'md', 'xml', 'map',
]);

const IMAGE_MAGIC = {
  png: (b) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  jpg: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  jpeg: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  gif: (b) => b.length > 6 && b.subarray(0, 4).toString('latin1') === 'GIF8',
  webp: (b) => b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP',
  avif: (b) => b.length > 12 && b.subarray(4, 8).toString('latin1') === 'ftyp',
  ico: (b) => b.length > 4 && b[0] === 0x00 && b[1] === 0x00 && b[2] === 0x01 && b[3] === 0x00,
  woff: (b) => b.length > 4 && b.subarray(0, 4).toString('latin1') === 'wOFF',
  woff2: (b) => b.length > 4 && b.subarray(0, 4).toString('latin1') === 'wOF2',
  ttf: (b) => b.length > 4 && b[0] === 0x00 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00,
  otf: (b) => b.length > 4 && b.subarray(0, 4).toString('latin1') === 'OTTO',
  eot: (b) => b.length > 8,
  pdf: (b) => b.length > 4 && b.subarray(0, 4).toString('latin1') === '%PDF',
  mp4: (b) => b.length > 8 && b.subarray(4, 8).toString('latin1') === 'ftyp',
  webm: (b) => b.length > 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3,
  mp3: (b) => b.length > 3 && (b.subarray(0, 3).toString('latin1') === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)),
  wav: (b) => b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WAVE',
};

/**
 * Sanitise a relative file path. Throws FileSecurityError on anything risky:
 * absolute paths, drive letters, traversal, hidden files, control characters,
 * non-whitelisted characters or excessive depth/length.
 */
export function sanitizeRelativePath(input) {
  if (typeof input !== 'string') throw new FileSecurityError('مسار الملف غير صالح');
  let p = input.replace(/\\/g, '/').trim();
  if (!p) throw new FileSecurityError('مسار الملف فارغ');
  if (p.includes('\0') || /[\x00-\x1f\x7f]/.test(p)) throw new FileSecurityError('مسار الملف يحتوي رموزاً غير مسموحة');
  if (/^[a-zA-Z]:/.test(p)) throw new FileSecurityError('المسارات المطلقة غير مسموحة');
  p = p.replace(/^\.\//, '').replace(/^\/+/, '');
  while (p.endsWith('/')) p = p.slice(0, -1);
  if (!p) throw new FileSecurityError('مسار الملف فارغ');
  const parts = p.split('/');
  if (parts.includes('..')) throw new FileSecurityError('محاولة الخروج من مجلد الموقع غير مسموحة');
  if (parts.length > 10) throw new FileSecurityError('عمق المجلدات كبير جداً');
  for (const seg of parts) {
    if (!seg || seg === '.' || seg === '..') throw new FileSecurityError('محاولة الخروج من مجلد الموقع غير مسموحة');
    if (seg.startsWith('.')) throw new FileSecurityError('الملفات المخفية غير مسموحة');
    if (seg.length > 120) throw new FileSecurityError('اسم الملف طويل جداً');
    if (!/^[\p{L}\p{N}_.\- ]+$/u.test(seg)) throw new FileSecurityError(`اسم غير مسموح: ${seg}`);
  }
  const clean = parts.join('/');
  if (clean.length > 240) throw new FileSecurityError('مسار الملف طويل جداً');
  return clean;
}

export function extensionOf(relativePath) {
  const base = relativePath.split('/').pop();
  const idx = base.lastIndexOf('.');
  if (idx <= 0 || idx === base.length - 1) return '';
  return base.slice(idx + 1).toLowerCase();
}

/**
 * Validate a single uploaded/generated file.
 * @returns {{path:string, ext:string, contentType:string, content:Buffer, size:number}}
 */
export function validateFile(inputPath, inputData, limits = {}) {
  const maxFileBytes = limits.maxFileBytes || 2 * 1024 * 1024;
  const relPath = sanitizeRelativePath(inputPath);
  const ext = extensionOf(relPath);
  if (!ext) throw new FileSecurityError(`ملف بدون امتداد غير مسموح: ${relPath}`);
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    throw new FileSecurityError(`نوع الملف غير مسموح: ${relPath} (${ext})`);
  }
  let content;
  if (Buffer.isBuffer(inputData)) content = inputData;
  else if (inputData instanceof Uint8Array) content = Buffer.from(inputData);
  else if (typeof inputData === 'string') content = Buffer.from(inputData, 'utf8');
  else throw new FileSecurityError('محتوى الملف غير صالح');

  if (content.length === 0) throw new FileSecurityError(`الملف فارغ: ${relPath}`);
  if (content.length > maxFileBytes) {
    throw new FileSecurityError(`الملف أكبر من الحد المسموح: ${relPath}`);
  }

  // Executable signatures are rejected regardless of extension.
  if (content.length >= 2 && content[0] === 0x4d && content[1] === 0x5a) {
    throw new FileSecurityError(`ملف تنفيذي غير مسموح: ${relPath}`);
  }
  if (content.length >= 4 && content[0] === 0x7f && content[1] === 0x45 && content[2] === 0x4c && content[3] === 0x46) {
    throw new FileSecurityError(`ملف تنفيذي غير مسموح: ${relPath}`);
  }

  // package.json is a static asset here, never installed or executed.
  // Reject npm lifecycle scripts / dependency manifests that suggest a Node build.
  if (relPath.split('/').pop().toLowerCase() === 'package.json') {
    let pkg = null;
    try {
      pkg = JSON.parse(content.toString('utf8'));
    } catch {
      throw new FileSecurityError(`ملف package.json غير صالح: ${relPath}`);
    }
    const risky = ['scripts', 'dependencies', 'devDependencies', 'optionalDependencies', 'bin', 'config'];
    if (!pkg || typeof pkg !== 'object' || risky.some((k) => pkg[k])) {
      throw new FileSecurityError(`محتوى package.json يحتوي أوامر تنفيذ أو حزم غير مسموح: ${relPath}`);
    }
  }

  if (TEXT_EXTENSIONS.has(ext)) {
    const head = content.subarray(0, 8192);
    if (head.includes(0x00)) throw new FileSecurityError(`محتوى ثنائي داخل ملف نصي: ${relPath}`);
    const text = content.toString('utf8');
    if (/^\s*#!/.test(text)) throw new FileSecurityError(`محتوى تنفيذي غير مسموح في: ${relPath}`);
    if (/<\?(php|=)/i.test(text)) throw new FileSecurityError(`أكواد PHP غير مسموحة: ${relPath}`);
    if (ext === 'html' || ext === 'htm' || ext === 'svg' || ext === 'xml') {
      if (/<%/.test(text)) throw new FileSecurityError(`أكواد قوالب غير مسموحة: ${relPath}`);
    }
    if (ext === 'svg') {
      if (/<script/i.test(text) || /\son\w+\s*=/i.test(text) || /javascript:/i.test(text)) {
        throw new FileSecurityError(`SVG يحتوي سكربتات غير مسموحة: ${relPath}`);
      }
    }
  } else if (IMAGE_MAGIC[ext] && !IMAGE_MAGIC[ext](content)) {
    throw new FileSecurityError(`محتوى الملف لا يطابق امتداده: ${relPath}`);
  }

  return {
    path: relPath,
    ext,
    contentType: CONTENT_TYPES[ext] || 'application/octet-stream',
    content,
    size: content.length,
  };
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
