// Backups: JSON export/import, backup reminder, persistent storage.
import { getState, replaceState, markExported } from './store.js';

const DAY = 86400000;
const REMIND_AFTER = 14 * DAY;

function exportFile() {
  const payload = { app: 'PokeCollect', exportedAt: new Date().toISOString(), ...getState() };
  const date = new Date().toLocaleDateString('en-CA'); // local YYYY-MM-DD
  return new File([JSON.stringify(payload, null, 1)], `pokecollect-${date}.json`, { type: 'application/json' });
}

// One tap: downloads the file (on iPhone it lands in Fichiers > Téléchargements).
export function downloadExport() {
  const file = exportFile();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  markExported();
}

// iPhone share sheet: "Enregistrer dans Fichiers" -> iCloud Drive, AirDrop to the PC, etc.
export const canShareFile = () => {
  try { return !!navigator.canShare?.({ files: [exportFile()] }); } catch { return false; }
};
export async function shareExport() {
  try {
    await navigator.share({ files: [exportFile()], title: 'Sauvegarde PokeCollect' });
    markExported();
    return true;
  } catch { return false; } // cancelled
}

// Reads a backup file and summarizes it before anything is replaced.
export async function readBackup(file) {
  return summarize(JSON.parse(await file.text()));
}
export function summarize(data) {
  if (data?.version !== 1 || !Array.isArray(data.lists) || typeof data.cards !== 'object') {
    throw new Error('Ce fichier n’est pas une sauvegarde PokeCollect.');
  }
  const entries = Object.values(data.cards ?? {});
  return {
    data,
    exportedAt: data.exportedAt ? new Date(data.exportedAt) : null,
    cards: entries.filter(c => Object.keys(c.variants ?? {}).length).length,
    versions: entries.reduce((n, c) => n + Object.keys(c.variants ?? {}).length, 0),
    lists: data.lists.length,
  };
}

export function applyBackup(data) {
  const { app, exportedAt, ...state } = data;
  replaceState(state);
  markExported(); // the collection now matches a backup file
}

// Banner when cards changed and the last backup (or first unsaved change) is over 14 days old.
export function needsBackupReminder() {
  const { lastExportAt, unsavedSince } = getState().meta;
  if (!unsavedSince) return false;
  // A recent automatic backup (Worker, js/cloud-backup.js) counts as a backup.
  const cloud = Number(localStorage.getItem('pokecollect:backup-at')) || 0;
  if (Date.now() - cloud < REMIND_AFTER) return false;
  return Date.now() - (lastExportAt ?? unsavedSince) > REMIND_AFTER;
}

export const ownedSummary = () => {
  const entries = Object.values(getState().cards);
  return entries.filter(c => Object.keys(c.variants).length).length;
};

// Asks the browser not to clear our data automatically (Safari may otherwise).
export async function requestPersistence() {
  try {
    if (await navigator.storage?.persisted?.()) return true;
    return !!(await navigator.storage?.persist?.());
  } catch { return false; }
}
export const isPersisted = async () => {
  try { return !!(await navigator.storage?.persisted?.()); } catch { return false; }
};
