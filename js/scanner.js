import { db, getSettings, setSetting, buildDupKey, markCardAddedToCollection } from './db.js';
import {
  fetchCardBySetNumber,
  searchCardByName,
  autocompleteCardName,
  normalizeScryfallCard,
  computeCardmarketPrice
} from './api.js';

let mediaStream = null;
let scanLoopActive = false;
let ocrWorker = null;
let currentRawScryfall = null;

async function getOcrWorker() {
  if (!ocrWorker && window.Tesseract) {
    ocrWorker = await window.Tesseract.createWorker('eng+ita');
    await ocrWorker.setParameters({ tessedit_pageseg_mode: '6' });
  }
  return ocrWorker;
}

export function stopCamera() {
  scanLoopActive = false;
  if (mediaStream) {
    mediaStream.getTracks().forEach((t) => t.stop());
    mediaStream = null;
  }
}

export async function mountScanner(container, { onSaved, showToast, openManual = false }) {
  stopCamera();
  const settings = await getSettings();

  if (openManual) {
    renderCardEditor(container, {
      scryfall_id: '', name: '', mana_cost: '', colors: 'C', set_code: '',
      collector_number: '', rarity: 'common', lang: settings.defaultLang === 'auto' ? 'it' : settings.defaultLang,
      foil: false, condition: 'NM', image_url: '', price_eur: 0
    }, { onSaved, showToast, settings });
    return;
  }

  container.innerHTML = `
    <div class="scanner-box">
      <video id="scan-video" class="scanner-video" autoplay playsinline muted></video>
      <div class="scanner-guide">
        <div class="guide-zone">Titolo carta (auto lingua)</div>
        <div class="guide-zone" style="width: 62%;">SET • N° (basso a sx)</div>
      </div>
    </div>
    <div class="scanner-controls">
      <input id="quick-search-input" class="input-text" type="text" placeholder="Cerca nome carta..." list="scan-suggestions" />
      <button id="quick-search-btn" class="btn-chip" type="button">Cerca</button>
      <datalist id="scan-suggestions"></datalist>
    </div>
    <p id="scan-status" class="scan-status">Avvio fotocamera...</p>
  `;

  const video = container.querySelector('#scan-video');
  const statusEl = container.querySelector('#scan-status');
  const quickInput = container.querySelector('#quick-search-input');
  const datalist = container.querySelector('#scan-suggestions');

  quickInput.addEventListener('input', async () => {
    const list = await autocompleteCardName(quickInput.value);
    datalist.innerHTML = list.slice(0, 8).map((n) => `<option value="${escapeHtml(n)}"></option>`).join('');
  });

  container.querySelector('#quick-search-btn').addEventListener('click', async () => {
    const q = quickInput.value.trim();
    if (!q) return;
    statusEl.textContent = 'Ricerca su Scryfall...';
    const raw = await searchCardByName(q, settings.defaultLang);
    if (!raw) {
      statusEl.textContent = 'Carta non trovata.';
      return;
    }
    stopCamera();
    currentRawScryfall = raw;
    renderCardEditor(container, normalizeScryfallCard(raw, { lang: raw.lang || 'it' }), { onSaved, showToast, settings });
  });

  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false
    });
    if (!settings.cameraConsent) {
      await setSetting('cameraConsent', true);
    }
    video.srcObject = mediaStream;
    await video.play();
    scanLoopActive = true;
    runAutoScanLoop(video, statusEl, container, { onSaved, showToast, settings });
  } catch {
    statusEl.textContent = 'Fotocamera non accessibile: usa la ricerca rapida o Manuale.';
  }
}

function drawPreprocessedCrop(video, canvas, rx, ry, rw, rh) {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const sx = Math.floor(vw * rx);
  const sy = Math.floor(vh * ry);
  const sw = Math.floor(vw * rw);
  const sh = Math.floor(vh * rh);

  canvas.width = Math.min(1200, sw);
  canvas.height = Math.max(60, Math.floor((canvas.width / sw) * sh));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.filter = 'grayscale(100%) contrast(165%) brightness(110%)';
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
}

async function runAutoScanLoop(video, statusEl, container, ctx) {
  const cropCanvas = document.createElement('canvas');
  const worker = await getOcrWorker();
  const votes = new Map();

  while (scanLoopActive) {
    await new Promise((r) => setTimeout(r, 750));
    if (!scanLoopActive || video.readyState < 2 || !worker) continue;

    try {
      // 1) Banda inferiore sinistra (SET + Numero collezionista)
      drawPreprocessedCrop(video, cropCanvas, 0.12, 0.80, 0.55, 0.13);
      const bottomRes = await worker.recognize(cropCanvas);
      const bottomText = (bottomRes?.data?.text || '').trim();
      const setNum = bottomText.match(/\b([A-Za-z0-9]{3,4})\b[\s•·/-]*0*(\d{1,4})\b/);

      if (setNum) {
        statusEl.textContent = `Trovato codice ${setNum[1].toUpperCase()} #${setNum[2]}...`;
        const card = await fetchCardBySetNumber(setNum[1], setNum[2], ctx.settings.defaultLang);
        if (card?.id && scanLoopActive) {
          stopCamera();
          currentRawScryfall = card;
          renderCardEditor(container, normalizeScryfallCard(card, { lang: card.lang || 'it' }), ctx);
          return;
        }
      }

      // 2) Banda superiore (Titolo in qualsiasi lingua)
      drawPreprocessedCrop(video, cropCanvas, 0.14, 0.08, 0.72, 0.12);
      const topRes = await worker.recognize(cropCanvas);
      const titleLine = (topRes?.data?.text || '')
        .split('\n')
        .map((l) => l.replace(/[^\p{L}\p{N}\s'’,-]/gu, '').trim())
        .find((l) => l.length >= 3);

      if (titleLine) {
        statusEl.textContent = `Lettura: "${titleLine}"`;
        const card = await searchCardByName(titleLine, ctx.settings.defaultLang);
        if (card?.id) {
          const nextVotes = (votes.get(card.id) || 0) + 1;
          votes.set(card.id, nextVotes);
          if (nextVotes >= 2 && scanLoopActive) {
            stopCamera();
            currentRawScryfall = card;
            renderCardEditor(container, normalizeScryfallCard(card, { lang: card.lang || 'it' }), ctx);
            return;
          }
        }
      }
    } catch {}
  }
}

export async function renderCardEditor(container, cardData, { onSaved, showToast, existingRecord = null }) {
  const folders = await db.folders.toArray();

  container.innerHTML = `
    <div class="card-editor">
      <div class="editor-preview">
        <img id="ed-img" src="${escapeHtml(cardData.image_url)}" alt="Anteprima carta" />
        <div>
          <strong id="ed-preview-title">${escapeHtml(cardData.name || 'Nuova carta')}</strong>
          <p id="ed-preview-meta" class="muted">${escapeHtml((cardData.set_code || '').toUpperCase())} #${escapeHtml(cardData.collector_number)} • ${escapeHtml((cardData.lang || '').toUpperCase())}</p>
          <p id="ed-preview-price" style="margin:6px 0 0; font-weight:700; color:var(--accent);">€ ${Number(cardData.price_eur || 0).toFixed(2)} (Cardmarket)</p>
        </div>
      </div>

      <div class="form-grid">
        <div class="field-group full">
          <label for="ed-name">Nome carta</label>
          <input id="ed-name" class="input-text" type="text" value="${escapeHtml(cardData.name)}" />
        </div>
        <div class="field-group">
          <label for="ed-mana">Costo Mana</label>
          <input id="ed-mana" class="input-text" type="text" value="${escapeHtml(cardData.mana_cost)}" />
        </div>
        <div class="field-group">
          <label for="ed-colors">Colori (WUBRGC)</label>
          <input id="ed-colors" class="input-text" type="text" value="${escapeHtml(cardData.colors)}" />
        </div>
        <div class="field-group">
          <label for="ed-set">Espansione</label>
          <input id="ed-set" class="input-text" type="text" value="${escapeHtml(cardData.set_code)}" />
        </div>
        <div class="field-group">
          <label for="ed-number">Numero</label>
          <input id="ed-number" class="input-text" type="text" value="${escapeHtml(cardData.collector_number)}" />
        </div>
        <div class="field-group">
          <label for="ed-rarity">Rarità</label>
          <select id="ed-rarity" class="input-select">
            ${['common', 'uncommon', 'rare', 'mythic', 'special']
              .map((r) => `<option value="${r}" ${cardData.rarity === r ? 'selected' : ''}>${r.toUpperCase()}</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label for="ed-lang">Lingua</label>
          <select id="ed-lang" class="input-select">
            ${[['it','IT'],['en','EN'],['de','DE'],['fr','FR'],['es','ES'],['ja','JA']]
              .map(([code, lbl]) => `<option value="${code}" ${cardData.lang === code ? 'selected' : ''}>${lbl}</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label for="ed-condition">Condizione</label>
          <select id="ed-condition" class="input-select">
            ${['MT','NM','EX','GD','LP','PL','PO']
              .map((c) => `<option value="${c}" ${cardData.condition === c ? 'selected' : ''}>${c}</option>`).join('')}
          </select>
        </div>
        <div class="field-group">
          <label for="ed-price">Prezzo Cardmarket (€)</label>
          <input id="ed-price" class="input-text" type="number" step="0.01" min="0" value="${Number(cardData.price_eur || 0).toFixed(2)}" />
        </div>
        <div class="field-group full">
          <div class="inline-toggle-row">
            <span><strong>Foil</strong></span>
            <label class="ios-switch">
              <input id="ed-foil" type="checkbox" ${cardData.foil ? 'checked' : ''} />
              <span class="ios-slider"></span>
            </label>
          </div>
        </div>
        <div class="field-group full">
          <label for="ed-folder">Cartella</label>
          <select id="ed-folder" class="input-select">
            <option value="">Nessuna cartella</option>
            ${folders.map((f) => `<option value="${f.id}" ${String(cardData.folder_id || '') === String(f.id) ? 'selected' : ''}>${escapeHtml(f.name)}</option>`).join('')}
          </select>
        </div>
      </div>

      ${existingRecord ? `
        <div style="display:flex; flex-direction:column; gap:8px;">
          <button id="update-card-btn" class="btn-primary" type="button">Salva modifiche</button>
          <button id="delete-card-btn" class="btn-danger" type="button">Elimina carta</button>
        </div>
      ` : `
        <div class="editor-actions">
          <button id="save-collection-btn" class="btn-primary" type="button">+ Collezione</button>
          <button id="save-wishlist-btn" class="btn-secondary" type="button">+ Wishlist</button>
        </div>
      `}
    </div>
  `;

  const state = { ...cardData };
  const el = (sel) => container.querySelector(sel);

  function syncPreview() {
    el('#ed-preview-title').textContent = el('#ed-name').value || 'Carta';
    el('#ed-preview-meta').textContent = `${el('#ed-set').value.toUpperCase()} #${el('#ed-number').value} • ${el('#ed-lang').value.toUpperCase()} • ${el('#ed-condition').value}${el('#ed-foil').checked ? ' • FOIL' : ''}`;
    el('#ed-preview-price').textContent = `€ ${Number(el('#ed-price').value || 0).toFixed(2)} (Cardmarket)`;
    if (state.image_url) el('#ed-img').src = state.image_url;
  }

  async function refreshPrinting() {
    const s = el('#ed-set').value.trim();
    const n = el('#ed-number').value.trim();
    const l = el('#ed-lang').value;
    if (!s || !n) return;
    try {
      const raw = await fetchCardBySetNumber(s, n, l);
      if (raw?.id) {
        currentRawScryfall = raw;
        const norm = normalizeScryfallCard(raw, { lang: l, foil: el('#ed-foil').checked, condition: el('#ed-condition').value });
        state.scryfall_id = norm.scryfall_id;
        state.image_url = norm.image_url;
        el('#ed-name').value = norm.name;
        el('#ed-mana').value = norm.mana_cost;
        el('#ed-colors').value = norm.colors;
        el('#ed-rarity').value = norm.rarity;
        el('#ed-price').value = norm.price_eur.toFixed(2);
        syncPreview();
      }
    } catch {}
  }

  ['#ed-set', '#ed-number', '#ed-lang'].forEach((s) => el(s).addEventListener('change', refreshPrinting));
  ['#ed-foil', '#ed-condition'].forEach((s) => el(s).addEventListener('change', () => {
    if (currentRawScryfall) {
      el('#ed-price').value = computeCardmarketPrice(currentRawScryfall, {
        foil: el('#ed-foil').checked,
        condition: el('#ed-condition').value
      }).toFixed(2);
    }
    syncPreview();
  }));
  ['#ed-name', '#ed-price'].forEach((s) => el(s).addEventListener('input', syncPreview));

  function buildRecord() {
    const rec = {
      scryfall_id: state.scryfall_id || `manual_${el('#ed-name').value.trim().toLowerCase()}_${el('#ed-set').value.trim().toLowerCase()}_${el('#ed-number').value.trim()}`,
      name: el('#ed-name').value.trim() || 'Senza nome',
      mana_cost: el('#ed-mana').value.trim(),
      colors: el('#ed-colors').value.trim().toUpperCase() || 'C',
      set_code: el('#ed-set').value.trim().toLowerCase(),
      collector_number: el('#ed-number').value.trim(),
      rarity: el('#ed-rarity').value,
      lang: el('#ed-lang').value,
      foil: el('#ed-foil').checked,
      condition: el('#ed-condition').value,
      image_url: state.image_url || '',
      price_eur: parseFloat(el('#ed-price').value) || 0,
      folder_id: el('#ed-folder').value ? Number(el('#ed-folder').value) : null,
      updated_at: Date.now()
    };
    rec.dup_key = buildDupKey(rec);
    return rec;
  }

  if (existingRecord) {
    el('#update-card-btn').addEventListener('click', async () => {
      const rec = buildRecord();
      await db.collection.update(existingRecord.id, rec);
      showToast('Carta aggiornata');
      if (onSaved) onSaved('updated');
    });
    el('#delete-card-btn').addEventListener('click', async () => {
      await db.collection.delete(existingRecord.id);
      showToast('Carta eliminata');
      if (onSaved) onSaved('deleted');
    });
  } else {
    el('#save-collection-btn').addEventListener('click', async () => {
      await db.collection.add(buildRecord());
      await markCardAddedToCollection();
      showToast('Aggiunta alla collezione');
      if (onSaved) onSaved('collection');
    });
    el('#save-wishlist-btn').addEventListener('click', async () => {
      const rec = buildRecord();
      delete rec.dup_key;
      delete rec.folder_id;
      rec.added_at = Date.now();
      await db.wishlist.add(rec);
      showToast('Aggiunta alla wishlist');
      if (onSaved) onSaved('wishlist');
    });
  }
}

function escapeHtml(str) {
  return String(str ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
}
