import { createClient } from '@supabase/supabase-js';
import { isOwnerId, OWNER_TELEGRAM_ID } from '../config.js';
import { sanitizeRelativePath } from '../security/files.js';
import { StoreRuleError } from './json-store.js';

function wrap(error, context) {
  if (!error) return;
  const err = new Error(`${context}: ${error.message || 'Supabase error'}`);
  err.cause = error;
  throw err;
}

function asUser(row) {
  return row ? { ...row, telegram_id: String(row.telegram_id) } : null;
}

function asProject(row) {
  return row ? { ...row, owner_telegram_id: String(row.owner_telegram_id) } : null;
}

/**
 * Production Supabase adapter. Uses the service role key (server-side only);
 * RLS still protects every anon/authenticated client (see supabase/schema.sql).
 */
export class SupabaseStore {
  constructor({ supabase }) {
    this.supabase = createClient(supabase.url, supabase.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    this.bucket = supabase.storageBucket || 'project-files';
  }

  async init() {
    // Make sure the private storage bucket exists (ignore "already exists").
    try {
      const { data } = await this.supabase.storage.getBucket(this.bucket);
      if (!data) {
        await this.supabase.storage.createBucket(this.bucket, { public: false });
      }
    } catch {
      // getBucket throws when the bucket is missing
      try {
        await this.supabase.storage.createBucket(this.bucket, { public: false });
      } catch {
        /* ignore; upload will surface a clear error if the bucket is missing */
      }
    }
  }

  // ------------------------------------------------------------------ users
  async getUser(telegramId) {
    const { data, error } = await this.supabase
      .from('users')
      .select('*')
      .eq('telegram_id', String(telegramId))
      .maybeSingle();
    wrap(error, 'getUser');
    return asUser(data);
  }

  async listUsers() {
    const { data, error } = await this.supabase.from('users').select('*').order('created_at', { ascending: true });
    wrap(error, 'listUsers');
    return (data || []).map(asUser);
  }

  async ensureOwner() {
    const now = new Date().toISOString();
    const { data, error } = await this.supabase
      .from('users')
      .upsert(
        {
          telegram_id: OWNER_TELEGRAM_ID,
          role: 'OWNER',
          is_active: true,
          activated_at: now,
          created_at: now,
        },
        { onConflict: 'telegram_id' },
      )
      .select('*')
      .single();
    wrap(error, 'ensureOwner');
    return asUser(data);
  }

  async addUser(telegramId, { role = 'USER' } = {}) {
    const id = String(telegramId);
    if (!/^\d{5,20}$/.test(id)) throw new StoreRuleError('معرّف Telegram ID غير صالح');
    if (role === 'OWNER' && !isOwnerId(id)) throw new StoreRuleError('لا يمكن منح دور OWNER لأي حساب آخر');

    const existing = await this.getUser(id);
    const now = new Date().toISOString();
    const payload = {
      telegram_id: id,
      role: isOwnerId(id) ? 'OWNER' : 'USER',
      is_active: true,
      created_at: existing?.created_at || now,
      activated_at: existing?.activated_at || now,
    };
    const { data, error } = await this.supabase
      .from('users')
      .upsert(payload, { onConflict: 'telegram_id' })
      .select('*')
      .single();
    wrap(error, 'addUser');
    return asUser(data);
  }

  async setUserActive(telegramId, active) {
    const id = String(telegramId);
    if (isOwnerId(id)) throw new StoreRuleError('لا يمكن تعطيل أو تعديل حساب المالك');
    const patch = { is_active: Boolean(active) };
    if (active) patch.activated_at = new Date().toISOString();
    const { data, error } = await this.supabase
      .from('users')
      .update(patch)
      .eq('telegram_id', id)
      .neq('telegram_id', OWNER_TELEGRAM_ID)
      .select('*')
      .maybeSingle();
    wrap(error, 'setUserActive');
    if (!data) return null;
    return asUser(data);
  }

  async deleteUser(telegramId) {
    const id = String(telegramId);
    if (isOwnerId(id)) throw new StoreRuleError('لا يمكن حذف حساب المالك');
    const projects = await this.listProjects({ ownerId: id });
    for (const p of projects) {
      await this.deleteProject(p.id);
    }
    const { data, error } = await this.supabase
      .from('users')
      .delete()
      .eq('telegram_id', id)
      .neq('telegram_id', OWNER_TELEGRAM_ID)
      .select('telegram_id');
    wrap(error, 'deleteUser');
    return Boolean(data && data.length > 0);
  }

  // ---------------------------------------------------------------- projects
  async createProject({ owner_telegram_id, name, netlify_site_id = null, site_url = null, status = 'draft' }) {
    const now = new Date().toISOString();
    const { data, error } = await this.supabase
      .from('projects')
      .insert({
        owner_telegram_id: String(owner_telegram_id),
        name,
        netlify_site_id,
        site_url,
        status,
        created_at: now,
        updated_at: now,
      })
      .select('*')
      .single();
    wrap(error, 'createProject');
    return asProject(data);
  }

  async getProject(id) {
    const { data, error } = await this.supabase.from('projects').select('*').eq('id', id).maybeSingle();
    wrap(error, 'getProject');
    return asProject(data);
  }

  async updateProject(id, patch) {
    const { data, error } = await this.supabase
      .from('projects')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('*')
      .maybeSingle();
    wrap(error, 'updateProject');
    return asProject(data);
  }

  async listProjects({ ownerId = null } = {}) {
    let query = this.supabase.from('projects').select('*').order('created_at', { ascending: false });
    if (ownerId !== null) query = query.eq('owner_telegram_id', String(ownerId));
    const { data, error } = await query;
    wrap(error, 'listProjects');
    return (data || []).map(asProject);
  }

  async deleteProject(id) {
    const files = await this.listProjectFiles(id);
    if (files.length > 0) {
      try {
        await this.supabase.storage.from(this.bucket).remove(files.map((f) => f.storage_path));
      } catch {
        /* storage cleanup is best-effort */
      }
    }
    const { data, error } = await this.supabase.from('projects').delete().eq('id', id).select('id');
    wrap(error, 'deleteProject');
    return Boolean(data && data.length > 0);
  }

  // ------------------------------------------------------------ project files
  async replaceProjectFiles(projectId, files) {
    const existing = await this.listProjectFiles(projectId);
    if (existing.length > 0) {
      try {
        await this.supabase.storage.from(this.bucket).remove(existing.map((f) => f.storage_path));
      } catch {
        /* ignore */
      }
    }
    const { error: delError } = await this.supabase.from('project_files').delete().eq('project_id', projectId);
    wrap(delError, 'replaceProjectFiles(delete)');

    const now = new Date().toISOString();
    const rows = [];
    for (const file of files) {
      const safePath = sanitizeRelativePath(file.path);
      const storagePath = `${projectId}/${safePath}`;
      const { error: upErr } = await this.supabase.storage
        .from(this.bucket)
        .upload(storagePath, file.content, {
          upsert: true,
          contentType: file.contentType || 'application/octet-stream',
        });
      wrap(upErr, `storage.upload(${safePath})`);
      rows.push({
        project_id: projectId,
        file_path: safePath,
        storage_path: storagePath,
        size_bytes: file.content.length,
        content_type: file.contentType || 'application/octet-stream',
        created_at: now,
      });
    }
    const { error: insError } = await this.supabase.from('project_files').insert(rows);
    wrap(insError, 'replaceProjectFiles(insert)');
    return this.listProjectFiles(projectId);
  }

  async listProjectFiles(projectId) {
    const { data, error } = await this.supabase
      .from('project_files')
      .select('*')
      .eq('project_id', projectId)
      .order('file_path', { ascending: true });
    wrap(error, 'listProjectFiles');
    return (data || []).map((f) => ({ ...f, project_id: String(f.project_id) }));
  }

  async readProjectFile(projectId, filePath) {
    const { data: metaRow, error } = await this.supabase
      .from('project_files')
      .select('*')
      .eq('project_id', projectId)
      .eq('file_path', filePath)
      .maybeSingle();
    wrap(error, 'readProjectFile(meta)');
    if (!metaRow) return null;
    const { data: blob, error: dlError } = await this.supabase.storage
      .from(this.bucket)
      .download(metaRow.storage_path);
    if (dlError) return null;
    const content = Buffer.from(await blob.arrayBuffer());
    return { meta: { ...metaRow, project_id: String(metaRow.project_id) }, content };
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
    const { data, error } = await this.supabase
      .from('deployments')
      .insert({ project_id, status, deployment_url, created_at: new Date().toISOString() })
      .select('*')
      .single();
    wrap(error, 'addDeployment');
    return { ...data, project_id: String(data.project_id) };
  }

  async listDeployments({ projectId = null } = {}) {
    let query = this.supabase.from('deployments').select('*').order('created_at', { ascending: false });
    if (projectId !== null) query = query.eq('project_id', projectId);
    const { data, error } = await query;
    wrap(error, 'listDeployments');
    return (data || []).map((d) => ({ ...d, project_id: String(d.project_id) }));
  }

  // ----------------------------------------------------------------- settings
  async getSettings() {
    const { data, error } = await this.supabase.from('bot_settings').select('setting_key, setting_value');
    wrap(error, 'getSettings');
    const out = {};
    for (const row of data || []) out[row.setting_key] = row.setting_value;
    return out;
  }

  async setSettings(patch) {
    const now = new Date().toISOString();
    const rows = Object.entries(patch).map(([setting_key, setting_value]) => ({
      setting_key,
      setting_value,
      updated_at: now,
    }));
    if (rows.length > 0) {
      const { error } = await this.supabase.from('bot_settings').upsert(rows, { onConflict: 'setting_key' });
      wrap(error, 'setSettings');
    }
    return this.getSettings();
  }

  // ------------------------------------------------------------ activity logs
  async logActivity({ telegram_id, action, details = {} }) {
    const { data, error } = await this.supabase
      .from('activity_logs')
      .insert({
        telegram_id: telegram_id === null || telegram_id === undefined ? null : String(telegram_id),
        action,
        details,
        created_at: new Date().toISOString(),
      })
      .select('*')
      .single();
    wrap(error, 'logActivity');
    return data;
  }

  async listActivity({ limit = 20 } = {}) {
    const { data, error } = await this.supabase
      .from('activity_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);
    wrap(error, 'listActivity');
    return (data || []).map((r) => ({ ...r, telegram_id: r.telegram_id === null ? null : String(r.telegram_id) }));
  }

  // ------------------------------------------------------------- bot versions
  async createVersion({ label = null, backup_data }) {
    const { data, error } = await this.supabase
      .from('bot_versions')
      .insert({ label, backup_data, created_at: new Date().toISOString() })
      .select('*')
      .single();
    wrap(error, 'createVersion');
    return data;
  }

  async getVersion(version) {
    const { data, error } = await this.supabase
      .from('bot_versions')
      .select('*')
      .eq('version', version)
      .maybeSingle();
    wrap(error, 'getVersion');
    return data;
  }

  async listVersions({ limit = 10 } = {}) {
    const { data, error } = await this.supabase
      .from('bot_versions')
      .select('*')
      .order('version', { ascending: false })
      .limit(limit);
    wrap(error, 'listVersions');
    return data || [];
  }
}
