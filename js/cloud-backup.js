// Automatic backup of the collection to my Cloudflare Worker, encrypted on this phone (js/seal.js, AES-GCM) with a
// password kept on this phone only: the Worker stores bytes it cannot read. The latest copy + one copy per day (8 days).
// Sent 30 s after the last change (and at start if something changed), at most once a minute.
import { getState, stateRev } from './store.js';
import { seal, unseal } from './seal.js';
import { alertUrl, alertCode, alertsReady } from './alerts.js';
import { ownedSummary } from './backup.js';

const PASS_KEY = 'pokecollect:backup-pass', SIG_KEY = 'pokecollect:backup-sig', AT_KEY = 'pokecollect:backup-at';
const get = k => { try { return localStorage.getItem(k) ?? ''; } catch { return ''; } };
const put = (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch {} };

export const backupPass = () => get(PASS_KEY);
export const setBackupPass = p => { put(PASS_KEY, p.trim()); put(SIG_KEY, ''); };
export const lastCloudBackup = () => Number(get(AT_KEY)) || null;
export const cloudReady = () => alertsReady() && !!backupPass();

const payload = () => ({ app: 'PokeCollect', exportedAt: new Date().toISOString(), ...getState() });
const sigOf = text => { let h = 0; for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0; return String(h); };

async function call(path, init = {}) {
  let r;
  try { r = await fetch(alertUrl() + path, { ...init, headers: { 'X-Alert-Code': alertCode(), ...(init.headers ?? {}) } }); }
  catch { throw new Error('Worker injoignable (pas de réseau ?).'); }
  if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.error || `Erreur ${r.status}.`); }
  return r;
}

// force: send even if nothing changed (button "Sauvegarder maintenant").
// guard: the Worker has a backup with more cards than this phone (automatic backup paused until restore or manual save).
let busy = false, guard = null;
export const backupGuard = () => guard;
// Before a manual save: the Worker's latest copy when it has more cards than this phone (to confirm first).
export async function biggerRemote() {
  const latest = (await listBackups()).find(b => b.key === 'bk:latest');
  return latest && latest.cards > ownedSummary() ? latest : null;
}
export async function backupNow(force = false) {
  if (!cloudReady() || busy) return null;
  const state = JSON.stringify(getState()), sig = sigOf(state);
  if (!force && sig === get(SIG_KEY)) return null;
  busy = true;
  try {
    // Never overwrite a bigger backup by accident (new or emptied phone, before restoring): the first automatic
    // backup from this phone checks the Worker's latest copy. Empty collection: never sent automatically.
    const owned = ownedSummary();
    if (!force && !owned) return null;
    if (!force && !lastCloudBackup()) {
      const latest = (await listBackups()).find(b => b.key === 'bk:latest');
      if (latest && latest.cards > owned) { guard = latest; return null; }
    }
    const bytes = await seal(payload(), backupPass());
    await call('/backup', { method: 'POST', body: bytes, headers: { 'Content-Type': 'application/octet-stream', 'X-Cards': String(ownedSummary()) } });
    put(SIG_KEY, sig); put(AT_KEY, String(Date.now())); guard = null;
    return true;
  } finally { busy = false; }
}

export async function listBackups() {
  return (await (await call('/backups')).json()).items;
}
// Decrypts one backup (the password typed now, or the one saved on this phone). Wrong password -> clear message.
export async function fetchBackup(key, password = backupPass()) {
  const bytes = await (await call('/backup?key=' + encodeURIComponent(key))).arrayBuffer();
  try { return await unseal(bytes, password); }
  catch { throw new Error('Mot de passe de sauvegarde incorrect.'); }
}

// Watches the collection: 30 s after the last change, one backup. Also once at start.
let lastRev = -1, changedAt = 0;
export function startAutoBackup() {
  setTimeout(() => backupNow().catch(() => {}), 8000);
  setInterval(() => {
    const r = stateRev();
    if (r !== lastRev) { lastRev = r; changedAt = Date.now(); return; }
    if (changedAt && Date.now() - changedAt > 30000) { changedAt = 0; backupNow().catch(() => {}); }
  }, 10000);
  // Leaving the app (home button): try right away, the phone may stop the app soon after.
  document.addEventListener('visibilitychange', () => { if (document.hidden && changedAt) { changedAt = 0; backupNow().catch(() => {}); } });
}
