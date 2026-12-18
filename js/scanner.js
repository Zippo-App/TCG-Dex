import { db, getSettings, buildDupKey } from './db.js';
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
    const emptyDraft = {
      scryfall_id: '',
      name: '',
      mana_cost: '',
      colors: 'C',
      set_code: '',
      collector_number: '',
      rarity: 'common',
      lang: settings.defaultLang || 'it',
      foil: false,
      condition: 'NM',
      image_url: '',
      price_eur: 0
    };
    renderCardEditor(container, emptyDraft, { onSaved, showToast, settings });
    return;
  }

  container.innerHTML = `
    <div class="scanner-box">
      <video id="scan-video" class="scanner-video" autoplay playsinline muted></video>
      <div class="scanner-guide">
        <div class="guide-zone">Titolo carta</div>
        <div class="guide-zone" style="width: 55%;">SET • N° (basso a sx)</div>
      </div>
    </div>
    <div class="scanner-controls">
      <input id="quick-search-input" class="input-text" type="text" placeholder="Oppure cerca nome carta..." list="scan-suggestions" />
      <button id="quick-search-btn" class="btn-chip" type="button">Cerca</button>
      <datalist id="scan-suggestions"></datalist>
    </div>
    <p id="scan-status" class="scan-status">Avvio fotocamera e riconoscimento automatico...</p>
  `;

  const video = container.querySelector('#scan-video');
  const statusEl = container.querySelector('#scan-status');
  const quickInput = container.querySelector('#quick-search-input');
  const quickBtn = container.querySelector('#quick-search-btn');
  const datalist = container.querySelector('#scan-suggestions');

  quickInput.addEventListener('input', async () => {
    const list = await autocompleteCardName(quickInput.value);
    datalist.innerHTML = list.slice(0, 8).map((n) => `<option value="${escapeHtml(n)}"></option>`).join('');
  });

  quickBtn.addEventListener('click', async () => {
    const query = quickInput.value.trim();
    if (!query) return;
    statusEl.textContent = 'Ricerca su Scryfall...';
    const raw = await searchCardByName(query, settings.defaultLang);
    if (!raw) {
      statusEl.textContent = 'Carta non trovata. Prova un altro nome o inserisci manualmente.';
      return;
    }
    stopCamera();
    currentRawScryfall = raw;
    renderCardEditor(
      container,
      normalizeScryfallCard(raw, { lang: settings.defaultLang, condition: 'NM', foil: false }),
      { onSaved, showToast, settings }
    );
  });

  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } },
      audio: false
    });
    video.srcObject = mediaStream;
    await video.play();
    scanLoopActive = true;
    runAutoScanLoop(video, statusEl, container, { onSaved, showToast, settings });
  } catch {
    statusEl.textContent = 'Fotocamera non disponibile: usa la ricerca rapida qui sopra o "Manuale".';
  }
}

async function runAutoScanLoop(video, statusEl, container, ctx) {
  const canvas = document.createElement('canvas');
  const c2d = canvas.getContext('2d', { willReadFrequently: true });
  const worker = await getOcrWorker();

  while (scanLoopActive) {
    await new Promise((r) => setTimeout(r, 950));
    if (!scanLoopActive || video.readyState < 2 || !worker) continue;

    try {
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw || !vh) continue;

      // Ritaglio zona centrale del mirino
      const sx = Math.floor(vw * 0.12);
      const sy = Math.floor(vh * 0.10);
      const sw = Math.floor(vw * 0.76);
      const sh = Math.floor(vh * 0.80);

      canvas.width = sw;
      canvas.height = sh;
      c2d.drawImage(video, sx, sy, sw, sh, 0, 0, sw, sh);

      statusEl.textContent = 'Analisi frame in corso...';
      const { data } = await worker.recognize(canvas);
      const text = data?.text || '';

      const detected = await matchTextWithScryfall(text, ctx.settings.defaultLang);
      if (detected && scanLoopActive) {
        stopCamera();
        currentRawScryfall = detected;
        const normalized = normalizeScryfallCard(detected, {
          lang: ctx.settings.defaultLang,
          foil: false,
          condition: 'NM'
        });
        renderCardEditor(container, normalized, ctx);
        return;
      }
    } catch {
      // Continua silenziosamente al frame successivo
    }
  }
}

async function matchTextWithScryfall(ocrText, defaultLang) {
  const lines = ocrText
    .split('\n')
    .map((l) => l.replace(/[^\p{L}\p{N}\s'’,-/]/gu, '').trim())
    .filter((l) => l.length >= 2);

  if (!lines.length) return null;

  // 1. Prova match Set (3-4 caratteri) + Numero collezionista nelle ultime righe
  const bottomText = lines.slice(-4).join(' ');
  const setNumMatch = bottomText.match(/\b([A-Z0-9]{3,4})\b[\s•·-]*0*(\d{1,4})\b/i);
  if (setNumMatch) {
    try {
      const card = await fetchCardBySetNumber(setNumMatch[1], setNumMatch[2], defaultLang);
      if (card?.id) return card;
    } catch {
      // Fallback sul titolo
    }
  }

  // 2. Prova match sul titolo (prime 2 righe utili)
  for (const candidate of lines.slice(0, 2)) {
    if (candidate.length < 3 || /^\d+$/.test(candidate)) continue;
    const card = await searchCardByName(candidate, defaultLang);
    if (card?.id) return card;
  }

  return null;
}

async function renderCardEditor(container, cardData, { onSaved, showToast }) {
  const folders = await db.folders.toArray();

  container.innerHTML = `
    <div class="card-editor">
      <div class="editor-preview">
        <img id="ed-img" src="${escapeHtml(cardData.image_url)}" alt="Anteprima carta" />
        <div>
          <strong id="ed-preview-title">${escapeHtml(cardData.name || 'Nuova carta')}</strong>
          <p id="ed-preview-meta" class="muted">${escapeHtml((cardData.set_code || '').toUpperCase())} #${escapeHtml(cardData.collector_number)} • ${escapeHtml(cardData.lang.toUpperCase())}</p>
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
          <input id="ed-mana" class="input-text" type="text" placeholder="{1}{R}" value="${escapeHtml(cardData.mana_cost)}" />
        </div>

        <div class="field-group">
          <label for="ed-colors">Colori (WUBRGC)</label>
          <input id="ed-colors" class="input-text" type="text" value="${escapeHtml(cardData.colors)}" />
        </div>

        <div class="field-group">
          <label for="ed-set">Espansione (Codice Set)</label>
          <input id="ed-set" class="input-text" type="text" placeholder="es. mh3" value="${escapeHtml(cardData.set_code)}" />
        </div>

        <div class="field-group">
          <label for="ed-number">Numero</label>
          <input id="ed-number" class="input-text" type="text" placeholder="es. 124" value="${escapeHtml(cardData.collector_number)}" />
        </div>

        <div class="field-group">
          <label for="ed-rarity">Rarità</label>
          <select id="ed-rarity" class="input-select">
            ${['common', 'uncommon', 'rare', 'mythic', 'special']
              .map((r) => `<option value="${r}" ${cardData.rarity === r ? 'selected' : ''}>${r.toUpperCase()}</option>`)
              .join('')}
          </select>
        </div>

        <div class="field-group">
          <label for="ed-lang">Lingua</label>
          <select id="ed-lang" class="input-select">
            ${[
              ['it', 'Italiano (IT)'],
              ['en', 'Inglese (EN)'],
              ['de', 'Tedesco (DE)'],
              ['fr', 'Francese (FR)'],
              ['es', 'Spagnolo (ES)'],
              ['ja', 'Giapponese (JA)']
            ]
              .map(([code, label]) => `<option value="${code}" ${cardData.lang === code ? 'selected' : ''}>${label}</option>`)
              .join('')}
          </select>
        </div>

        <div class="field-group">
          <label for="ed-condition">Condizione</label>
          <select id="ed-condition" class="input-select">
            ${['MT', 'NM', 'EX', 'GD', 'LP', 'PL', 'PO']
              .map((c) => `<option value="${c}" ${cardData.condition === c ? 'selected' : ''}>${c}</option>`)
              .join('')}
          </select>
        </div>

        <div class="field-group">
          <label for="ed-price">Prezzo Cardmarket (€)</label>
          <input id="ed-price" class="input-text" type="number" step="0.01" min="0" value="${Number(cardData.price_eur || 0).toFixed(2)}" />
        </div>

        <div class="field-group full">
          <div class="inline-toggle-row">
            <span><strong>Versione Foil</strong></span>
            <label class="ios-switch">
              <input id="ed-foil" type="checkbox" ${cardData.foil ? 'checked' : ''} />
              <span class="ios-slider"></span>
            </label>
          </div>
        </div>

        <div class="field-group full">
          <label for="ed-folder">Cartella Collezione (opzionale)</label>
          <select id="ed-folder" class="input-select">
            <option value="">Nessuna cartella</option>
            ${folders.map((f) => `<option value="${f.id}">${escapeHtml(f.name)}</option>`).join('')}
          </select>
        </div>
      </div>

      <div class="editor-actions">
        <button id="save-collection-btn" class="btn-primary" type="button">+ Collezione</button>
        <button id="save-wishlist-btn" class="btn-secondary" type="button">+ Wishlist</button>
      </div>
    </div>
  `;

  const state = { ...cardData };
  const elName = container.querySelector('#ed-name');
  const elMana = container.querySelector('#ed-mana');
  const elColors = container.querySelector('#ed-colors');
  const elSet = container.querySelector('#ed-set');
  const elNum = container.querySelector('#ed-number');
  const elRarity = container.querySelector('#ed-rarity');
  const elLang = container.querySelector('#ed-lang');
  const elCond = container.querySelector('#ed-condition');
  const elPrice = container.querySelector('#ed-price');
  const elFoil = container.querySelector('#ed-foil');
  const elFolder = container.querySelector('#ed-folder');
  const elImg = container.querySelector('#ed-img');

  function syncPreviewUI() {
    container.querySelector('#ed-preview-title').textContent = elName.value || 'Carta';
    container.querySelector('#ed-preview-meta').textContent =
      `${elSet.value.toUpperCase()} #${elNum.value} • ${elLang.value.toUpperCase()} • ${elCond.value}${elFoil.checked ? ' • FOIL' : ''}`;
    container.querySelector('#ed-preview-price').textContent = `€ ${Number(elPrice.value || 0).toFixed(2)} (Cardmarket)`;
    if (state.image_url) elImg.src = state.image_url;
  }

  // Aggiorna immagine e dati reali quando cambi Set, Numero o Lingua
  let refreshTimer = null;
  async function refreshCardPrinting() {
    const s = elSet.value.trim();
    const n = elNum.value.trim();
    const l = elLang.value;
    if (!s || !n) return;
    try {
      const raw = await fetchCardBySetNumber(s, n, l);
      if (raw?.id) {
        currentRawScryfall = raw;
        const norm = normalizeScryfallCard(raw, {
          lang: l,
          foil: elFoil.checked,
          condition: elCond.value
        });
        state.scryfall_id = norm.scryfall_id;
        state.image_url = norm.image_url;
        elName.value = norm.name;
        elMana.value = norm.mana_cost;
        elColors.value = norm.colors;
        elRarity.value = norm.rarity;
        elPrice.value = norm.price_eur.toFixed(2);
        syncPreviewUI();
      }
    } catch {
      // Mantiene i campi modificati manualmente se la combinazione non esiste su Scryfall
    }
  }

  [elSet, elNum, elLang].forEach((input) => {
    input.addEventListener('change', () => {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(refreshCardPrinting, 150);
    });
  });

  // Aggiorna prezzo quando cambi Foil o Condizione
  [elFoil, elCond].forEach((input) => {
    input.addEventListener('change', () => {
      if (currentRawScryfall) {
        const updatedPrice = computeCardmarketPrice(currentRawScryfall, {
          foil: elFoil.checked,
          condition: elCond.value
        });
        elPrice.value = updatedPrice.toFixed(2);
      }
      syncPreviewUI();
    });
  });

  [elName, elPrice].forEach((input) => input.addEventListener('input', syncPreviewUI));

  function buildFinalRecord() {
    const record = {
      scryfall_id: state.scryfall_id || `manual_${elName.value.trim().toLowerCase()}_${elSet.value.trim().toLowerCase()}_${elNum.value.trim()}`,
      name: elName.value.trim() || 'Senza nome',
      mana_cost: elMana.value.trim(),
      colors: elColors.value.trim().toUpperCase() || 'C',
      set_code: elSet.value.trim().toLowerCase(),
      collector_number: elNum.value.trim(),
      rarity: elRarity.value,
      lang: elLang.value,
      foil: elFoil.checked,
      condition: elCond.value,
      image_url: state.image_url || '',
      price_eur: parseFloat(elPrice.value) || 0,
      folder_id: elFolder.value ? Number(elFolder.value) : null,
      updated_at: Date.now()
    };
    record.dup_key = buildDupKey(record);
    return record;
  }

  container.querySelector('#save-collection-btn').addEventListener('click', async () => {
    const rec = buildFinalRecord();
    await db.collection.add(rec);
    showToast('Aggiunta alla collezione');
    if (onSaved) onSaved('collection');
  });

  container.querySelector('#save-wishlist-btn').addEventListener('click', async () => {
    const rec = buildFinalRecord();
    delete rec.dup_key;
    delete rec.folder_id;
    rec.added_at = Date.now();
    await db.wishlist.add(rec);
    showToast('Aggiunta alla wishlist');
    if (onSaved) onSaved('wishlist');
  });
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
