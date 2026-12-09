// File storage for uploaded ID proofs and NEXIS Updates photos.
//
// - With SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY set: Supabase Storage.
//   * applicant documents -> private bucket (only the server can read them; admins view
//     them through the admin panel, which streams the file after checking the admin login)
//   * NEXIS Updates photos -> public bucket (shown to everyone in the portal sidebar)
// - Without them: files are kept on local disk in ./data/uploads (development only).
const path = require('node:path');
const fs = require('node:fs/promises');
const { DATA_DIR } = require('../db');

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const BUCKETS = {
  documents: { name: process.env.SUPABASE_DOCUMENTS_BUCKET || 'applicant-documents', public: false },
  updates: { name: process.env.SUPABASE_UPDATES_BUCKET || 'nexis-updates', public: true },
};
const LOCAL_DIR = path.join(DATA_DIR, 'uploads');

let supabase = null;
if (SUPABASE_URL && SERVICE_KEY) {
  const { createClient } = require('@supabase/supabase-js');
  supabase = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}

const mode = supabase ? 'supabase' : 'local';

/** Creates the buckets if they do not exist yet. */
async function init() {
  if (!supabase) {
    if (process.env.NODE_ENV === 'production') {
      console.warn('[storage] SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set: uploads are stored on local disk.');
    }
    await fs.mkdir(path.join(LOCAL_DIR, 'documents'), { recursive: true });
    await fs.mkdir(path.join(LOCAL_DIR, 'updates'), { recursive: true });
    return mode;
  }
  const { data, error } = await supabase.storage.listBuckets();
  if (error) throw new Error(`Supabase Storage: ${error.message}`);
  for (const b of Object.values(BUCKETS)) {
    if (!data.some((x) => x.name === b.name)) {
      const { error: e } = await supabase.storage.createBucket(b.name, {
        public: b.public,
        fileSizeLimit: b.public ? 4 * 1024 * 1024 : 5 * 1024 * 1024,
      });
      if (e && !/already exists/i.test(e.message)) throw new Error(`Supabase Storage: ${e.message}`);
      console.log(`[storage] created bucket "${b.name}" (${b.public ? 'public' : 'private'})`);
    }
  }
  return mode;
}

const localPath = (kind, key) => path.join(LOCAL_DIR, kind, path.basename(key));

async function put(kind, key, buffer, contentType) {
  if (supabase) {
    const { error } = await supabase.storage.from(BUCKETS[kind].name).upload(key, buffer, { contentType, upsert: false });
    if (error) throw new Error(`Upload failed: ${error.message}`);
    return;
  }
  await fs.writeFile(localPath(kind, key), buffer);
}

async function get(kind, key) {
  if (supabase) {
    const { data, error } = await supabase.storage.from(BUCKETS[kind].name).download(key);
    if (error || !data) return null;
    return Buffer.from(await data.arrayBuffer());
  }
  try {
    return await fs.readFile(localPath(kind, key));
  } catch {
    return null;
  }
}

async function remove(kind, key) {
  if (!key) return;
  try {
    if (supabase) await supabase.storage.from(BUCKETS[kind].name).remove([key]);
    else await fs.unlink(localPath(kind, key));
  } catch (err) {
    console.warn(`[storage] could not delete ${kind}/${key}: ${err.message}`);
  }
}

/** Public URL of a NEXIS Updates photo. */
function publicUrl(key) {
  if (!key) return null;
  if (supabase) return supabase.storage.from(BUCKETS.updates.name).getPublicUrl(key).data.publicUrl;
  return `/media/updates/${encodeURIComponent(key)}`;
}

module.exports = { init, put, get, remove, publicUrl, mode, LOCAL_DIR };
