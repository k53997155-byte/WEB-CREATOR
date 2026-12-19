import fs from 'node:fs/promises';
import path from 'node:path';
import { isOwnerId } from '../config.js';
import { sanitizeRelativePath } from '../security/files.js';

export class StoreRuleError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StoreRuleError';
  }
}

function emptyState() {
  return {
    users: [],
    projects: [],
    project_files: [],
    deployments: [],
    bot_settings: {},
    activity_logs: [],
    bot_versions: [],
    seq: { projects: 0, project_files: 0, deployments: 0, activity_logs: 0, bot_versions: 0 },
  };
}

/**
 * Local JSON + disk store. Used for development and tests when Supabase is not
 * configured. Implements the same interface as SupabaseStore.
 */
export class JsonStore {
  constructor({ dataDir }) {
    this.dataDir = dataDir;
    this.dbPath = path.join(dataDir, 'db.json');
    this.storageDir = path.join(dataDir, 'storage');
    this.state = null;
    this.persistQueue = Promise.resolve();
  }

  async init() {
    await fs.mkdir(this.storageDir, { recursive: true });
    let loaded = null;
    try {
      loaded = JSON.parse(await fs.readFile(this.dbPath, 'utf8'));
    } catch {
      loaded = null;
    }
    const base = emptyState();
    this.state = { ...base, ...(loaded || {}) };
    for (const key of Object.keys(base)) {
      if (this.state[key] === undefined || this.state[key] === null) this.state[key] = base[key];
    }
    for (const key of Object.keys(base.seq)) {
      if (typeof this.state.seq[key] !== 'number') {
        const rows = this.state[key === 'bot_versions' ? 'bot_versions' : key];
        this.state.seq[key] = Array.isArray(rows) ? rows.reduce((m, r) => Math.max(m, r.id ?? r.version ?? 0), 0) : 0;
      }
    }
    await this.persist();
  }

  async persist() {
    const snapshot = JSON.stringify(this.state, null, 2);
    this.persistQueue = this.persistQueue.then(async () => {
      const tmp = `${this.dbPath}.${process.pid}.tmp`;
      await fs.writeFile(tmp, snapshot, 'utf8');
      await fs.rename(tmp, this.dbPath);
    });
    return this.persistQueue;
  }

  nextId(key) {
    this.state.seq[key] = (this.state.seq[key] || 0) + 1;
    return this.state.seq[key];
  }

  // ------------------------------------------------------------------ users
  async getUser(telegramId) {
    const id = String(telegramId);
    const row = this.state.users.find((u) => String(u.telegram_id) === id);
    return row ? { ...row, telegram_id: String(row.telegram_id) } : null;
  }

  async listUsers() {
    return this.state.users
      .map((u) => ({ ...u, telegram_id: String(u.telegram_id) }))
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  }

  async ensureOwner() {
    const owner = this.state.users.find((u) => isOwnerId(u.telegram_id));
    if (!owner) {
      this.state.users.push({
        telegram_id: String(9083549811),
        role: 'OWNER',
        is_active: true,
        created_at: new Date().toISOString(),
        activated_at: new Date().toISOString(),
      });
      await this.persist();
    } else if (owner.role !== 'OWNER' || !owner.is_active) {
      owner.role = 'OWNER';
      owner.is_active = true;
      await this.persist();
    }
    return this.getUser(9083549811);
  }

  async addUser(telegramId, { role = 'USER' } = {}) {
    const id = String(telegramId);
    if (!/^\d{5,20}$/.test(id)) throw new StoreRuleError('معرّف Telegram ID غير صالح');
    if (role === 'OWNER' && !isOwnerId(id)) throw new StoreRuleError('لا يمكن منح دور OWNER لأي حساب آخر');
    const now = new Date().toISOString();
    let row = this.state.users.find((u) => String(u.telegram_id) === id);
    if (row) {
      row.role = isOwnerId(id) ? 'OWNER' : 'USER';
      row.is_active = true;
      row.activated_at = row.activated_at || now;
      if (isOwnerId(id)) row.activated_at = row.activated_at || now;
    } else {
      row = {
        telegram_id: id,
        role: isOwnerId(id) ? 'OWNER' : 'USER',
        is_active: true,
        created_at: now,
        activated_at: now,
      };
      this.state.users.push(row);
    }
    await this.persist();
    return { ...row, telegram_id: id };
  }

  async setUserActive(telegramId, active) {
    const id = String(telegramId);
    if (isOwnerId(id)) throw new StoreRuleError('لا يمكن تعطيل أو تعديل حساب المالك');
    const row = this.state.users.find((u) => String(u.telegram_id) === id);
    if (!row) return null;
    row.is_active = Boolean(active);
    if (active) row.activated_at = new Date().toISOString();
    await this.persist();
    return { ...row, telegram_id: id };
  }

  async deleteUser(telegramId) {
    const id = String(telegramId);
    if (isOwnerId(id)) throw new StoreRuleError('لا يمكن حذف حساب المالك');
    const idx = this.state.users.findIndex((u) => String(u.telegram_id) === id);
    if (idx < 0) return false;
    this.state.users.splice(idx, 1);
    const projects = this.state.projects.filter((p) => String(p.owner_telegram_id) === id);
    for (const p of projects) {
      await this.deleteProject(p.id, { skipPersist: true });
    }
    await this.persist();
    return true;
  }

  // ---------------------------------------------------------------- projects
  async createProject({ owner_telegram_id, name, netlify_site_id = null, site_url = null, status = 'draft' }) {
    const now = new Date().toISOString();
    const row = {
      id: this.nextId('projects'),
      owner_telegram_id: String(owner_telegram_id),
      name: String(name || 'site'),
      site_url,
      netlify_site_id,
      status,
      created_at: now,
      updated_at: now,
    };
    this.state.projects.push(row);
    await this.persist();
    return { ...row };
  }

  async getProject(id) {
    const row = this.state.projects.find((p) => String(p.id) === String(id));
    return row ? { ...row } : null;
  }

  async updateProject(id, patch) {
    const row = this.state.projects.find((p) => String(p.id) === String(id));
    if (!row) return null;
    Object.assign(row, patch, { updated_at: new Date().toISOString() });
    await this.persist();
    return { ...row };
  }

  async listProjects({ ownerId = null } = {}) {
    let rows = this.state.projects;
    if (ownerId !== null) rows = rows.filter((p) => String(p.owner_telegram_id) === String(ownerId));
    return rows
      .map((p) => ({ ...p, owner_telegram_id: String(p.owner_telegram_id) }))
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  }

  async deleteProject(id) {
    const pid = String(id);
    const idx = this.state.projects.findIndex((p) => String(p.id) === pid);
    if (idx < 0) return false;
    this.state.projects.splice(idx, 1);
    this.state.project_files = this.state.project_files.filter((f) => String(f.project_id) !== pid);
    this.state.deployments = this.state.deployments.filter((d) => String(d.project_id) !== pid);
    try {
      await fs.rm(path.join(this.storageDir, pid), { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    await this.persist();
    return true;
  }

  // ------------------------------------------------------------ project files
  async replaceProjectFiles(projectId, files) {
    const pid = String(projectId);
    const dir = path.join(this.storageDir, pid);
    await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(dir, { recursive: true });
    this.state.project_files = this.state.project_files.filter((f) => String(f.project_id) !== pid);
    const now = new Date().toISOString();
    for (const file of files) {
      const safePath = sanitizeRelativePath(file.path);
      const storagePath = `${pid}/${safePath}`;
      const abs = path.join(dir, ...safePath.split('/'));
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, file.content);
      this.state.project_files.push({
        id: this.nextId('project_files'),
        project_id: pid,
        file_path: safePath,
        storage_path: storagePath,
        size_bytes: file.content.length,
        content_type: file.contentType || 'application/octet-stream',
        created_at: now,
      });
    }
    await this.persist();
    return this.listProjectFiles(pid);
  }

  async listProjectFiles(projectId) {
    return this.state.project_files
      .filter((f) => String(f.project_id) === String(projectId))
      .map((f) => ({ ...f, project_id: String(f.project_id) }))
      .sort((a, b) => a.file_path.localeCompare(b.file_path));
  }

  async readProjectFile(projectId, filePath) {
    const meta = (await this.listProjectFiles(projectId)).find((f) => f.file_path === filePath);
    if (!meta) return null;
    const abs = path.join(this.storageDir, String(projectId), ...sanitizeRelativePath(filePath).split('/'));
    try {
      return { meta, content: await fs.readFile(abs) };
    } catch {
      return null;
    }
  }

  async loadProjectFiles(projectId) {
    const metas = await this.listProjectFiles(projectId);
    const out = [];
    for (const meta of metas) {
      const read = await this.readProjectFile(projectId, meta.file_path);
      if (read) out.push({ path: meta.file_path, content: read.content, contentType: meta.content_type });
    }
    return out;
  }

  // -------------------------------------------------------------- deployments
  async addDeployment({ project_id, status, deployment_url = null }) {
    const row = {
      id: this.nextId('deployments'),
      project_id: String(project_id),
      status,
      deployment_url,
      created_at: new Date().toISOString(),
    };
    this.state.deployments.push(row);
    await this.persist();
    return { ...row };
  }

  async listDeployments({ projectId = null } = {}) {
    let rows = this.state.deployments;
    if (projectId !== null) rows = rows.filter((d) => String(d.project_id) === String(projectId));
    return rows.map((d) => ({ ...d, project_id: String(d.project_id) }));
  }

  // ----------------------------------------------------------------- settings
  async getSettings() {
    return { ...(this.state.bot_settings || {}) };
  }

  async setSettings(patch) {
    this.state.bot_settings = { ...(this.state.bot_settings || {}), ...patch };
    await this.persist();
    return this.getSettings();
  }

  // ------------------------------------------------------------ activity logs
  async logActivity({ telegram_id, action, details = {} }) {
    const row = {
      id: this.nextId('activity_logs'),
      telegram_id: telegram_id === null || telegram_id === undefined ? null : String(telegram_id),
      action,
      details,
      created_at: new Date().toISOString(),
    };
    this.state.activity_logs.push(row);
    if (this.state.activity_logs.length > 2000) this.state.activity_logs.splice(0, this.state.activity_logs.length - 2000);
    await this.persist();
    return row;
  }

  async listActivity({ limit = 20 } = {}) {
    return [...this.state.activity_logs].reverse().slice(0, limit);
  }

  // ------------------------------------------------------------- bot versions
  async createVersion({ label = null, backup_data }) {
    const row = {
      version: this.nextId('bot_versions'),
      label,
      backup_data,
      created_at: new Date().toISOString(),
    };
    this.state.bot_versions.push(row);
    await this.persist();
    return { ...row };
  }

  async getVersion(version) {
    const row = this.state.bot_versions.find((v) => Number(v.version) === Number(version));
    return row ? { ...row } : null;
  }

  async listVersions({ limit = 10 } = {}) {
    return [...this.state.bot_versions].reverse().slice(0, limit);
  }
}
