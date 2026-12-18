import { db, getSettings } from './db.js';
import { searchCardByName, autocompleteCardName, normalizeScryfallCard } from './api.js';

let activeDeckId = null;
let activeZone = 'main'; // 'main' | 'side' | 'maybe'

export async function renderDecksView(container, { showToast }) {
  if (activeDeckId) {
    await renderSingleDeck(container, activeDeckId, { showToast });
    return;
  }

  const decks = await db.decks.orderBy('updated_at').reverse().toArray();
  const allDeckCards = await db.deckCards.toArray();

  container.innerHTML = `
    <div id="new-deck-box" class="modal-box hidden">
      <input id="deck-name-input" class="input-text" type="text" placeholder="Nome del mazzo (es. Mono Red Aggro)" />
      <select id="deck-format-input" class="input-select">
        <option value="Standard">Standard</option>
        <option value="Modern">Modern</option>
        <option value="Commander">Commander</option>
        <option value="Pauper">Pauper</option>
        <option value="Pioneer">Pioneer</option>
        <option value="Legacy">Legacy</option>
        <option value="ForFun">For Fun</option>
      </select>
      <button id="create-deck-confirm" class="btn-primary" type="button">Crea Mazzo</button>
    </div>

    <div class="cards-list">
      ${decks.length === 0 ? `<p class="muted" style="text-align:center; padding:24px 0;">Nessun mazzo creato. Premi "+ Mazzo" in alto a destra.</p>` : ''}
      ${decks
        .map((d) => {
          const cards = allDeckCards.filter((c) => c.deck_id === d.id);
          const mainCount = cards.filter((c) => c.zone === 'main').reduce((s, c) => s + c.qty, 0);
          const sideCount = cards.filter((c) => c.zone === 'side').reduce((s, c) => s + c.qty, 0);
          return `
            <div class="card-row" data-open-deck="${d.id}">
              <div class="card-row-info">
                <div class="card-row-title">${escapeHtml(d.name)}</div>
                <div class="card-row-sub">${escapeHtml(d.format)} • Main: ${mainCount} • Side: ${sideCount}</div>
              </div>
              <button class="btn-icon-sm" data-del-deck="${d.id}" type="button" aria-label="Elimina">🗑️</button>
            </div>
          `;
        })
        .join('')}
    </div>
  `;

  const topNewBtn = document.querySelector('#new-deck-btn');
  if (topNewBtn) {
    topNewBtn.onclick = () => {
      container.querySelector('#new-deck-box').classList.toggle('hidden');
    };
  }

  container.querySelector('#create-deck-confirm')?.addEventListener('click', async () => {
    const name = container.querySelector('#deck-name-input').value.trim();
    const format = container.querySelector('#deck-format-input').value;
    if (!name) return;
    const id = await db.decks.add({ name, format, updated_at: Date.now() });
    activeDeckId = id;
    activeZone = 'main';
    showToast('Mazzo creato');
    renderDecksView(container, { showToast });
  });

  container.querySelectorAll('[data-open-deck]').forEach((row) => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('[data-del-deck]')) return;
      activeDeckId = Number(row.dataset.openDeck);
      activeZone = 'main';
      renderDecksView(container, { showToast });
    });
  });

  container.querySelectorAll('[data-del-deck]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.delDeck);
      await db.decks.delete(id);
      await db.deckCards.where('deck_id').equals(id).delete();
      showToast('Mazzo eliminato');
      renderDecksView(container, { showToast });
    });
  });
}

async function renderSingleDeck(container, deckId, { showToast }) {
  const [deck, deckCards, ownedCollection, settings] = await Promise.all([
    db.decks.get(deckId),
    db.deckCards.where('deck_id').equals(deckId).toArray(),
    db.collection.toArray(),
    getSettings()
  ]);

  if (!deck) {
    activeDeckId = null;
    return renderDecksView(container, { showToast });
  }

  // Mappa quantità possedute in collezione per nome normalizzato
  const ownedByName = new Map();
  for (const item of ownedCollection) {
    const key = (item.name || '').trim().toLowerCase();
    ownedByName.set(key, (ownedByName.get(key) || 0) + 1);
  }

  const zoneCards = deckCards.filter((c) => c.zone === activeZone);
  const countMain = deckCards.filter((c) => c.zone === 'main').reduce((s, c) => s + c.qty, 0);
  const countSide = deckCards.filter((c) => c.zone === 'side').reduce((s, c) => s + c.qty, 0);
  const countMaybe = deckCards.filter((c) => c.zone === 'maybe').reduce((s, c) => s + c.qty, 0);

  container.innerHTML = `
    <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:10px;">
      <button id="back-to-decks" class="btn-chip" type="button">← Mazzi</button>
      <strong>${escapeHtml(deck.name)}</strong>
      <button id="toggle-txt-tools" class="btn-chip" type="button">TXT</button>
    </div>

    <div id="txt-tools-box" class="modal-box hidden">
      <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
        <button id="export-deck-txt" class="btn-chip" type="button">Esporta .TXT</button>
        <label class="btn-chip" style="text-align:center;">
          Carica file .TXT
          <input id="import-deck-file" type="file" accept=".txt,text/plain" hidden />
        </label>
      </div>
      <textarea id="import-deck-textarea" class="textarea-box" placeholder="Incolla lista mazzo qui...&#10;4 Lightning Bolt&#10;&#10;Sideboard&#10;2 Negate"></textarea>
      <button id="import-deck-paste-btn" class="btn-primary" type="button">Importa lista nel mazzo</button>
    </div>

    <div class="deck-zones">
      <button class="tab-btn ${activeZone === 'main' ? 'active' : ''}" data-zone="main" type="button">Main (${countMain})</button>
      <button class="tab-btn ${activeZone === 'side' ? 'active' : ''}" data-zone="side" type="button">Side (${countSide})</button>
      <button class="tab-btn ${activeZone === 'maybe' ? 'active' : ''}" data-zone="maybe" type="button">Maybe (${countMaybe})</button>
    </div>

    <div class="search-toolbar">
      <input id="deck-add-search" class="input-text" type="text" placeholder="Aggiungi carta al mazzo..." list="deck-card-suggestions" />
      <button id="deck-add-btn" class="btn-chip" type="button">+ Aggiungi</button>
      <datalist id="deck-card-suggestions"></datalist>
    </div>

    <p class="muted">Le carte non presenti in collezione (o in copie insufficienti) appaiono in bianco e nero.</p>

    <div class="deck-cards-grid">
      ${zoneCards
        .map((c) => {
          const ownedQty = ownedByName.get((c.name || '').trim().toLowerCase()) || 0;
          const isUnowned = ownedQty < c.qty;
          return `
            <div class="deck-card-item ${isUnowned ? 'unowned' : ''}">
              <span class="dup-badge">x${c.qty}</span>
              <img src="${escapeHtml(c.image_url || '')}" alt="${escapeHtml(c.name)}" loading="lazy" />
              <div class="deck-card-footer">
                <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(c.name)}</span>
                <div class="qty-controls">
                  <button class="qty-btn" data-dec-card="${c.id}" type="button">-</button>
                  <button class="qty-btn" data-inc-card="${c.id}" type="button">+</button>
                </div>
              </div>
            </div>
          `;
        })
        .join('')}
    </div>
  `;

  container.querySelector('#back-to-decks').addEventListener('click', () => {
    activeDeckId = null;
    renderDecksView(container, { showToast });
  });

  container.querySelector('#toggle-txt-tools').addEventListener('click', () => {
    container.querySelector('#txt-tools-box').classList.toggle('hidden');
  });

  container.querySelectorAll('[data-zone]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeZone = btn.dataset.zone;
      renderSingleDeck(container, deckId, { showToast });
    });
  });

  const searchInput = container.querySelector('#deck-add-search');
  const datalist = container.querySelector('#deck-card-suggestions');

  searchInput.addEventListener('input', async () => {
    const list = await autocompleteCardName(searchInput.value);
    datalist.innerHTML = list.slice(0, 8).map((n) => `<option value="${escapeHtml(n)}"></option>`).join('');
  });

  container.querySelector('#deck-add-btn').addEventListener('click', async () => {
    const query = searchInput.value.trim();
    if (!query) return;
    await addCardToDeckByName(deckId, activeZone, query, 1, settings.defaultLang);
    showToast('Carta aggiunta al mazzo');
    renderSingleDeck(container, deckId, { showToast });
  });

  container.querySelectorAll('[data-inc-card]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.incCard);
      const row = await db.deckCards.get(id);
      if (row) {
        await db.deckCards.update(id, { qty: row.qty + 1 });
        renderSingleDeck(container, deckId, { showToast });
      }
    });
  });

  container.querySelectorAll('[data-dec-card]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.decCard);
      const row = await db.deckCards.get(id);
      if (!row) return;
      if (row.qty <= 1) await db.deckCards.delete(id);
      else await db.deckCards.update(id, { qty: row.qty - 1 });
      renderSingleDeck(container, deckId, { showToast });
    });
  });

  // Export TXT
  container.querySelector('#export-deck-txt').addEventListener('click', () => {
    const formatZone = (zone) =>
      deckCards
        .filter((c) => c.zone === zone)
        .map((c) => `${c.qty} ${c.name}`)
        .join('\n');

    const parts = [formatZone('main')];
    const side = formatZone('side');
    const maybe = formatZone('maybe');
    if (side) parts.push(`\nSideboard\n${side}`);
    if (maybe) parts.push(`\nMaybeboard\n${maybe}`);

    const blob = new Blob([parts.join('\n').trim()], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${deck.name.replace(/\s+/g, '_')}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('File .TXT esportato');
  });

  // Import TXT da file o textarea
  container.querySelector('#import-deck-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    container.querySelector('#import-deck-textarea').value = text;
  });

  container.querySelector('#import-deck-paste-btn').addEventListener('click', async () => {
    const rawText = container.querySelector('#import-deck-textarea').value;
    if (!rawText.trim()) return;
    showToast('Importazione lista in corso...');
    await importDeckFromText(deckId, rawText, settings.defaultLang);
    showToast('Lista importata!');
    renderSingleDeck(container, deckId, { showToast });
  });
}

async function addCardToDeckByName(deckId, zone, cardName, qty, defaultLang) {
  const existing = await db.deckCards
    .where('deck_id')
    .equals(deckId)
    .filter((c) => c.zone === zone && c.name.toLowerCase() === cardName.toLowerCase())
    .first();

  if (existing) {
    await db.deckCards.update(existing.id, { qty: existing.qty + qty });
    return;
  }

  let imageUrl = '';
  let scryfallId = '';
  let resolvedName = cardName;

  const raw = await searchCardByName(cardName, defaultLang);
  if (raw) {
    const norm = normalizeScryfallCard(raw, { lang: defaultLang });
    imageUrl = norm.image_url;
    scryfallId = norm.scryfall_id;
    resolvedName = norm.name;
  }

  await db.deckCards.add({
    deck_id: deckId,
    zone,
    name: resolvedName,
    scryfall_id: scryfallId,
    image_url: imageUrl,
    qty
  });
  await db.decks.update(deckId, { updated_at: Date.now() });
}

async function importDeckFromText(deckId, text, defaultLang) {
  let currentZone = 'main';
  const lines = text.split('\n').map((l) => l.trim());

  for (const line of lines) {
    if (!line || line.startsWith('//')) continue;
    const lower = line.toLowerCase();
    if (lower === 'sideboard' || lower === 'sideboard:') {
      currentZone = 'side';
      continue;
    }
    if (lower === 'maybeboard' || lower === 'maybeboard:') {
      currentZone = 'maybe';
      continue;
    }
    const match = line.match(/^(\d+)x?\s+(.+?)(?:\s+\([A-Z0-9]+\).*)?$/i);
    if (match) {
      const qty = parseInt(match[1], 10);
      const name = match[2].trim();
      await addCardToDeckByName(deckId, currentZone, name, qty, defaultLang);
    }
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
