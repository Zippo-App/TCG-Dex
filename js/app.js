import {
  db,
  getSettings,
  setSetting,
  requestPersistentStorage,
  exportDatabaseJSON,
  importDatabaseJSON,
  shouldShowBackupReminder
} from './db.js';
import { mountScanner, stopCamera } from './scanner.js';
import { renderCollectionView } from './collection.js';
import { renderDecksView } from './decks.js';
import { renderTournamentsView } from './tournament.js';

const views = {
  home: document.querySelector('#view-home'),
  scan: document.querySelector('#view-scan'),
  collection: document.querySelector('#view-collection'),
  decks: document.querySelector('#view-decks'),
  tournaments: document.querySelector('#view-tournaments'),
  quiz: document.querySelector('#view-quiz'),
  settings: document.querySelector('#view-settings')
};

function showToast(message) {
  const el = document.querySelector('#toast');
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), 2600);
}

async function navigate(route, options = {}) {
  const target = views[route] ? route : 'home';
  if (target !== 'scan') stopCamera();

  Object.entries(views).forEach(([key, el]) => {
    el.classList.toggle('active', key === target);
  });

  if (window.location.hash !== `#${target}`) {
    history.replaceState(null, '', `#${target}`);
  }

  if (target === 'scan') {
    await mountScanner(document.querySelector('#scanner-mount'), {
      openManual: Boolean(options.manual),
      showToast,
      onSaved: (dest) => {
        if (dest === 'collection' || dest === 'wishlist') navigate('collection');
      }
    });
  } else if (target === 'collection') {
    await renderCollectionView(document.querySelector('#collection-mount'), { showToast });
  } else if (target === 'decks') {
    await renderDecksView(document.querySelector('#decks-mount'), { showToast });
  } else if (target === 'tournaments') {
    await renderTournamentsView(document.querySelector('#tournaments-mount'), { showToast });
  } else if (target === 'settings') {
    await syncSettingsUI();
  }
}

async function triggerJsonDownload() {
  const json = await exportDatabaseJSON();
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const dateStr = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `mtg_toolkit_backup_${dateStr}.json`;
  a.click();
  URL.revokeObjectURL(url);
  document.querySelector('#backup-banner').classList.add('hidden');
  showToast('Backup JSON esportato');
}

async function syncSettingsUI() {
  const settings = await getSettings();
  document.documentElement.setAttribute('data-theme', settings.darkTheme ? 'dark' : 'light');

  document.querySelector('#setting-dark-theme').checked = Boolean(settings.darkTheme);
  document.querySelector('#setting-camera-consent').checked = Boolean(settings.cameraConsent);
  document.querySelector('#setting-backup-reminder').checked = Boolean(settings.backupReminder);
  document.querySelector('#setting-default-lang').value = settings.defaultLang || 'auto';

  const [colCount, wishCount, deckCount] = await Promise.all([
    db.collection.count(),
    db.wishlist.count(),
    db.decks.count()
  ]);
  document.querySelector('#db-stats').textContent =
    `Dati salvati localmente: ${colCount} carte in collezione, ${wishCount} in wishlist, ${deckCount} mazzi.`;
}

async function init() {
  await requestPersistentStorage();
  await syncSettingsUI();

  if (await shouldShowBackupReminder()) {
    document.querySelector('#backup-banner').classList.remove('hidden');
  }

  document.querySelectorAll('[data-route]').forEach((btn) => {
    btn.addEventListener('click', () => navigate(btn.dataset.route));
  });

  document.querySelector('#open-settings-btn').addEventListener('click', () => navigate('settings'));
  document.querySelector('#fab-scan-btn').addEventListener('click', () => navigate('scan'));
  document.querySelector('#fab-collection-scan-btn').addEventListener('click', () => navigate('scan'));
  document.querySelector('#manual-card-btn').addEventListener('click', () => navigate('scan', { manual: true }));

  document.querySelector('#setting-dark-theme').addEventListener('change', async (e) => {
    await setSetting('darkTheme', e.target.checked);
    document.documentElement.setAttribute('data-theme', e.target.checked ? 'dark' : 'light');
  });

  document.querySelector('#setting-camera-consent').addEventListener('change', async (e) => {
    await setSetting('cameraConsent', e.target.checked);
    showToast(e.target.checked ? 'Consenso fotocamera salvato' : 'Consenso fotocamera disattivato');
  });

  document.querySelector('#setting-backup-reminder').addEventListener('change', async (e) => {
    await setSetting('backupReminder', e.target.checked);
    if (!e.target.checked) document.querySelector('#backup-banner').classList.add('hidden');
  });

  document.querySelector('#setting-default-lang').addEventListener('change', async (e) => {
    await setSetting('defaultLang', e.target.value);
    showToast('Lingua scan predefinita aggiornata');
  });

  document.querySelector('#export-json-btn').addEventListener('click', triggerJsonDownload);
  document.querySelector('#banner-export-btn').addEventListener('click', triggerJsonDownload);
  document.querySelector('#banner-dismiss-btn').addEventListener('click', () => {
    document.querySelector('#backup-banner').classList.add('hidden');
  });

  document.querySelector('#import-json-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      await importDatabaseJSON(text);
      await syncSettingsUI();
      showToast('Backup ripristinato con successo');
    } catch {
      showToast('Errore: file JSON non valido');
    }
    e.target.value = '';
  });

  const initialHash = window.location.hash.replace('#', '');
  navigate(initialHash || 'home');
}

init();
