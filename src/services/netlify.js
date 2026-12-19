import crypto from 'node:crypto';

export class NetlifyError extends Error {
  constructor(message, status = null) {
    super(message);
    this.name = 'NetlifyError';
    this.status = status;
  }
}

function truncate(text, len = 300) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > len ? `${s.slice(0, len)}…` : s;
}

export function slugifySiteName(input) {
  const slug = String(input || 'sasuke-site')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  return slug || 'sasuke-site';
}

/**
 * Real Netlify Deploy API client (https://docs.netlify.com/api/get-started/).
 *
 * Flow implemented by deploy():
 *   1. POST /sites/{site_id}/deploys with a { "/path": sha1 } manifest
 *   2. PUT /deploys/{deploy_id}/files/{path} for every sha1 in `required`
 *   3. Poll GET /deploys/{deploy_id} until state === "ready" (or "error")
 *   4. Verify the site and its public URL respond
 */
export class NetlifyClient {
  constructor({ token, apiBase = 'https://api.netlify.com/api/v1', fetchImpl = fetch, pollIntervalMs = 2500, pollTimeoutMs = 90000, sleep = null }) {
    this.token = token;
    this.apiBase = String(apiBase).replace(/\/+$/, '');
    this.fetchImpl = fetchImpl;
    this.pollIntervalMs = pollIntervalMs;
    this.pollTimeoutMs = pollTimeoutMs;
    this.sleep = sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  get configured() {
    return Boolean(this.token);
  }

  async request(method, path, { json = null, body = null, headers = {} } = {}) {
    if (!this.token) throw new NetlifyError('NETLIFY_ACCESS_TOKEN غير مهيأ على الخادم');
    const url = `${this.apiBase}${path}`;
    const finalHeaders = { Authorization: `Bearer ${this.token}`, ...headers };
    if (json !== null) finalHeaders['Content-Type'] = 'application/json';
    let res;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: finalHeaders,
        body: json !== null ? JSON.stringify(json) : body,
      });
    } catch (err) {
      throw new NetlifyError(`تعذّر الاتصال بـ Netlify: ${err.message}`);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new NetlifyError(`Netlify API (${res.status}): ${truncate(text) || res.statusText}`, res.status);
    }
    if (res.status === 204) return null;
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) return res.json();
    return res.text();
  }

  async createSite(name, { retry = true } = {}) {
    const baseName = slugifySiteName(name);
    try {
      const site = await this.request('POST', '/sites', { json: { name: baseName } });
      if (!site || !site.id) throw new NetlifyError('Netlify لم يُرجع بيانات الموقع');
      return site;
    } catch (err) {
      // Netlify returns 422 when the subdomain is already taken -> retry with a suffix.
      if (retry && err instanceof NetlifyError && (err.status === 422 || err.status === 409)) {
        const suffix = crypto.randomBytes(3).toString('hex');
        const site = await this.request('POST', '/sites', { json: { name: `${baseName.slice(0, 32)}-${suffix}` } });
        if (!site || !site.id) throw new NetlifyError('Netlify لم يُرجع بيانات الموقع');
        return site;
      }
      throw err;
    }
  }

  async getSite(siteId) {
    return this.request('GET', `/sites/${encodeURIComponent(siteId)}`);
  }

  async deleteSite(siteId) {
    await this.request('DELETE', `/sites/${encodeURIComponent(siteId)}`);
    return true;
  }

  /**
   * Deploy a full file set to a site and wait until Netlify reports it ready.
   * @param {string} siteId
   * @param {Array<{path:string, content:Buffer, contentType?:string}>} files
   */
  async deploy(siteId, files) {
    if (!Array.isArray(files) || files.length === 0) throw new NetlifyError('لا توجد ملفات للنشر');
    const manifest = {};
    const bySha = new Map();
    for (const file of files) {
      const content = Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content);
      const sha = crypto.createHash('sha1').update(content).digest('hex');
      const deployPath = `/${String(file.path).replace(/^\/+/, '')}`;
      manifest[deployPath] = sha;
      bySha.set(sha, { ...file, content, deployPath });
    }

    const dep = await this.request('POST', `/sites/${encodeURIComponent(siteId)}/deploys`, {
      json: { files: manifest, draft: false },
    });
    if (!dep || !dep.id) throw new NetlifyError('Netlify لم يُرجع بيانات عملية النشر');

    const required = Array.isArray(dep.required) ? dep.required : [];
    for (const sha of required) {
      const file = bySha.get(sha);
      if (!file) continue;
      const encodedPath = file.deployPath.split('/').map(encodeURIComponent).join('/');
      await this.request('PUT', `/deploys/${encodeURIComponent(dep.id)}/files${encodedPath}`, {
        body: file.content,
        headers: { 'Content-Type': file.contentType || 'application/octet-stream' },
      });
    }

    let current = dep;
    const deadline = Date.now() + this.pollTimeoutMs;
    for (;;) {
      const state = String(current.state || '').toLowerCase();
      if (state === 'error') {
        throw new NetlifyError(`فشل نشر Netlify: ${truncate(current.error_message || 'خطأ غير معروف')}`);
      }
      if (state === 'ready') break;
      if (Date.now() > deadline) throw new NetlifyError('انتهت مهلة انتظار اكتمال النشر على Netlify');
      await this.sleep(this.pollIntervalMs);
      current = await this.request('GET', `/deploys/${encodeURIComponent(dep.id)}`);
    }

    const url = current.ssl_url || current.deploy_ssl_url || current.url || current.deploy_url;
    if (!url) throw new NetlifyError('Netlify لم يُرجع رابط الموقع بعد النشر');
    return { deploymentId: current.id, url, state: 'ready', deploy: current };
  }

  /** Confirm the deployed site is live: site record exists and the URL responds. */
  async verifyDeployment(siteId, url, { attempts = 3 } = {}) {
    const site = await this.getSite(siteId);
    if (!site || String(site.id) !== String(siteId)) {
      throw new NetlifyError('تعذّر التحقق من الموقع على Netlify');
    }
    const target = url || site.ssl_url || site.url;
    if (!target) throw new NetlifyError('لا يوجد رابط للتحقق منه');
    let lastStatus = null;
    for (let i = 0; i < attempts; i++) {
      try {
        const res = await this.fetchImpl(target, { method: 'GET' });
        lastStatus = res.status;
        if (res.ok) return { site, url: target, status: res.status };
      } catch (err) {
        lastStatus = err.message;
      }
      if (i < attempts - 1) await this.sleep(this.pollIntervalMs);
    }
    throw new NetlifyError(`الموقع غير متاح على الرابط بعد النشر (آخر نتيجة: ${lastStatus})`);
  }
}
