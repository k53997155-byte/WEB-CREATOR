import AdmZip from 'adm-zip';
import { validateFile, sanitizeRelativePath, FileSecurityError } from './files.js';

/**
 * Safely extract a ZIP archive into validated project files.
 * Protects against zip-slip, huge entry counts, oversized entries, zip bombs.
 *
 * @returns {{files: Array<{path:string, content:Buffer}>, errors: Array<{path:string, reason:string}>, skipped: string[]}}
 */
export function extractZip(buffer, limits = {}, existingPaths = []) {
  const maxZipEntries = limits.maxZipEntries || 300;
  const maxFileBytes = limits.maxFileBytes || 2 * 1024 * 1024;
  const maxTotalBytes = limits.maxTotalBytes || 15 * 1024 * 1024;
  const maxZipRatio = limits.maxZipRatio || 150;

  let zip;
  try {
    zip = new AdmZip(buffer);
  } catch {
    throw new FileSecurityError('ملف ZIP غير صالح أو تالف');
  }
  const entries = zip.getEntries();
  if (!entries || entries.length === 0) throw new FileSecurityError('ملف ZIP فارغ');
  if (entries.length > maxZipEntries) {
    throw new FileSecurityError(`عدد ملفات الأرشيف كبير جداً (الحد ${maxZipEntries})`);
  }

  const files = [];
  const errors = [];
  const skipped = [];
  const seen = new Set(existingPaths.map((p) => p.toLowerCase()));
  let total = 0;

  for (const entry of entries) {
    const rawName = String(entry.entryName || '').replace(/\\/g, '/');
    if (entry.isDirectory || rawName.endsWith('/')) continue;
    if (rawName.startsWith('__MACOSX/') || rawName.split('/').pop() === '.DS_Store') {
      skipped.push(rawName);
      continue;
    }
    // Reject traversal and absolute entries before any sanitisation strips them.
    if (rawName.startsWith('/') || /^[a-zA-Z]:/.test(rawName) || rawName.split('/').includes('..')) {
      errors.push({ path: rawName, reason: 'مسار غير آمن داخل الأرشيف' });
      continue;
    }

    let safePath;
    try {
      safePath = sanitizeRelativePath(rawName);
    } catch (err) {
      errors.push({ path: rawName, reason: err.message });
      continue;
    }

    const uncompressed = Number(entry.header.size || 0);
    const compressed = Math.max(Number(entry.header.compressedSize || 0), 1);
    if (uncompressed > 0 && uncompressed / compressed > maxZipRatio && uncompressed > 64 * 1024) {
      throw new FileSecurityError(`الأرشيف مشبوه (نسبة ضغط غير طبيعية في ${safePath})`);
    }
    if (uncompressed > maxFileBytes) {
      errors.push({ path: safePath, reason: 'حجم الملف يتجاوز الحد المسموح' });
      continue;
    }
    if (total + uncompressed > maxTotalBytes) {
      throw new FileSecurityError('الحجم الإجمالي للأرشيف يتجاوز الحد المسموح');
    }

    let data;
    try {
      data = entry.getData();
    } catch {
      errors.push({ path: safePath, reason: 'تعذر قراءة الملف من الأرشيف' });
      continue;
    }
    total += data.length;
    if (total > maxTotalBytes) throw new FileSecurityError('الحجم الإجمالي للأرشيف يتجاوز الحد المسموح');

    try {
      const validated = validateFile(safePath, data, { maxFileBytes });
      if (seen.has(safePath.toLowerCase())) {
        // overwrite the previous entry (last one wins, like a real unzip)
        const idx = files.findIndex((f) => f.path.toLowerCase() === safePath.toLowerCase());
        if (idx >= 0) files.splice(idx, 1);
      }
      seen.add(safePath.toLowerCase());
      files.push({ path: validated.path, content: validated.content });
    } catch (err) {
      errors.push({ path: safePath, reason: err.message });
    }
  }

  if (files.length === 0 && errors.length === 0) throw new FileSecurityError('لم يتم العثور على ملفات مسموحة داخل الأرشيف');
  return { files, errors, skipped };
}
