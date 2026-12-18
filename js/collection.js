import { db } from './db.js';
import { renderCardEditor } from './scanner.js';

const uiState = {
  tab: 'collection', // 'collection' | 'wishlist' | 'folders'
  viewMode: 'list',  // 'list' | 'grid'
  filtersOpen: false,
  search: '',
  folderId: '',
  filters: {
    colors: new Set(),
    rarity: new Set(),
    foil: null,        // null | true | false
    lang: new Set(),
    condition: new Set(),
    set_code: new Set()
  }
};

function openCardModal(item, container, { showToast }) {
  const modal = document.querySelector('#card-modal');
  const body = document.querySelector('#card-modal-body');
  if (!modal || !body) return;

  modal.classList.remove('hidden');

  const closeModal = () => {
    modal.classList.add('hidden');
    body.innerHTML = '';
  };

  modal.onclick = (e) => {
    if (e.target === modal) closeModal();
  };

  renderCardEditor(body, item, {
    existingRecord: item,
    showToast,
    onSaved: () => {
      closeModal();
      renderCollectionView(container, { showToast });
    }
  });
}

export async function renderCollectionView(container, { showToast }) {
  const [allCards, wishlistCards, folders] = await Promise.all([
    db.collection.toArray(),
    db.wishlist.toArray(),
    db.folders.toArray()
  ]);

  const availableSets = [...new Set(allCards.map((c) => c.set_code).filter(Boolean))].sort();
  const availableLangs = [...new Set(allCards.map((c) => c.lang).filter(Boolean))].sort();

  container.innerHTML = `
    <div class="col-tabs">
      <button class="tab-btn ${uiState.tab === 'collection' ? 'active' : ''}" data-tab="collection" type="button">Collezione (${allCards.length})</button>
      <button class="tab-btn ${uiState.tab === 'wishlist' ? 'active' : ''}" data-tab="wishlist" type="button">Wishlist (${wishlistCards.length})</button>
      <button class="tab-btn ${uiState.tab === 'folders' ? 'active' : ''}" data-tab="folders" type="button">Cartelle (${folders.length})</button>
    </div>

    ${uiState.tab === 'folders' ? renderFoldersSection(folders, allCards) : `
      <div class="search-toolbar">
        <input id="col-search" class="input-text" type="search" placeholder="Cerca nome, set, numero, mana..." value="${escapeHtml(uiState.search)}" />
        <button id="toggle-filters-btn" class="btn-chip" type="button">Filtri ${countActiveFilters() ? `(${countActiveFilters()})` : ''}</button>
        <button id="toggle-layout-btn" class="btn-chip" type="button">${uiState.viewMode === 'list' ? 'Griglia' : 'Lista'}</button>
      </div>

      ${uiState.filtersOpen ? renderFilterPanel(availableSets, availableLangs, folders) : ''}

      <div id="cards-output"></div>
    `}
  `;

  container.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      uiState.tab = btn.dataset.tab;
      renderCollectionView(container, { showToast });
    });
  });

  if (uiState.tab === 'folders') {
    bindFolderEvents(container, { showToast });
    return;
  }

  const searchInput = container.querySelector('#col-search');
  searchInput.addEventListener('input', () => {
    uiState.search = searchInput.value;
    paintCardsList(container, allCards, wishlistCards, { showToast });
  });

  container.querySelector('#toggle-filters-btn').addEventListener('click', () => {
    uiState.filtersOpen = !uiState.filtersOpen;
    renderCollectionView(container, { showToast });
  });

  container.querySelector('#toggle-layout-btn').addEventListener('click', () => {
    uiState.viewMode = uiState.viewMode === 'list' ? 'grid' : 'list';
    renderCollectionView(container, { showToast });
  });

  if (uiState.filtersOpen) {
    bindFilterEvents(container, { showToast });
  }

  paintCardsList(container, allCards, wishlistCards, { showToast });
}

function renderFoldersSection(folders, allCards) {
  return `
    <div class="search-toolbar">
      <input id="new-folder-name" class="input-text" type="text" placeholder="Nome nuova cartella..." />
      <button id="create-folder-btn" class="btn-chip" type="button">+ Crea</button>
    </div>
    <div class="cards-list">
      <div class="card-row" data-open-folder="">
        <div class="card-row-info">
          <div class="card-row-title">Tutte le carte</div>
          <div class="card-row-sub">${allCards.length} carte totali</div>
        </div>
        <span>→</span>
      </div>
      ${folders
        .map((f) => {
          const count = allCards.filter((c) => c.folder_id === f.id).length;
          return `
            <div class="card-row" data-open-folder="${f.id}">
              <div class="card-row-info">
                <div class="card-row-title">📁 ${escapeHtml(f.name)}</div>
                <div class="card-row-sub">${count} carte</div>
              </div>
              <button class="btn-icon-sm" data-del-folder="${f.id}" type="button" aria-label="Elimina">🗑️</button>
            </div>
          `;
        })
        .join('')}
    </div>
  `;
}

function bindFolderEvents(container, { showToast }) {
  container.querySelector('#create-folder-btn')?.addEventListener('click', async () => {
    const input = container.querySelector('#new-folder-name');
    const name = input.value.trim();
    if (!name) return;
    await db.folders.add({ name, created_at: Date.now() });
    showToast('Cartella creata');
    renderCollectionView(container, { showToast });
  });

  container.querySelectorAll('[data-open-folder]').forEach((row) => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('[data-del-folder]')) return;
      uiState.folderId = row.dataset.openFolder;
      uiState.tab = 'collection';
      renderCollectionView(container, { showToast });
    });
  });

  container.querySelectorAll('[data-del-folder]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.delFolder);
      await db.folders.delete(id);
      await db.collection.where('folder_id').equals(id).modify({ folder_id: null });
      showToast('Cartella rimossa');
      renderCollectionView(container, { showToast });
    });
  });
}

function renderFilterPanel(availableSets, availableLangs, folders) {
  const colors = ['W', 'U', 'B', 'R', 'G', 'C'];
  const rarities = ['common', 'uncommon', 'rare', 'mythic'];
  const conditions = ['MT', 'NM', 'EX', 'GD', 'LP', 'PL', 'PO'];

  return `
    <div class="filter-panel">
      <div class="chip-row">
        <span class="chip-label">Colore</span>
        ${colors.map((c) => chipHtml('colors', c, c, uiState.filters.colors.has(c))).join('')}
      </div>

      <div class="chip-row">
        <span class="chip-label">Rarità</span>
        ${rarities.map((r) => chipHtml('rarity', r, r.toUpperCase(), uiState.filters.rarity.has(r))).join('')}
      </div>

      <div class="chip-row">
        <span class="chip-label">Foil</span>
        <button class="filter-chip ${uiState.filters.foil === true ? 'on' : ''}" data-foil-filter="true" type="button">Solo Foil</button>
        <button class="filter-chip ${uiState.filters.foil === false ? 'on' : ''}" data-foil-filter="false" type="button">Non Foil</button>
      </div>

      <div class="chip-row">
        <span class="chip-label">Condizione</span>
        ${conditions.map((c) => chipHtml('condition', c, c, uiState.filters.condition.has(c))).join('')}
      </div>

      ${availableLangs.length ? `
        <div class="chip-row">
          <span class="chip-label">Lingua</span>
          ${availableLangs.map((l) => chipHtml('lang', l, l.toUpperCase(), uiState.filters.lang.has(l))).join('')}
        </div>
      ` : ''}

      ${availableSets.length ? `
        <div class="chip-row">
          <span class="chip-label">Espansione</span>
          ${availableSets.map((s) => chipHtml('set_code', s, s.toUpperCase(), uiState.filters.set_code.has(s))).join('')}
        </div>
      ` : ''}

      ${uiState.tab === 'collection' && folders.length ? `
        <div class="chip-row">
          <span class="chip-label">Cartella</span>
          <select id="filter-folder-select" class="input-select">
            <option value="">Tutte le cartelle</option>
            ${folders.map((f) => `<option value="${f.id}" ${String(uiState.folderId) === String(f.id) ? 'selected' : ''}>${escapeHtml(f.name)}</option>`).join('')}
          </select>
        </div>
      ` : ''}

      <button id="reset-filters-btn" class="btn-chip" type="button">Azzera filtri</button>
    </div>
  `;
}

function bindFilterEvents(container, { showToast }) {
  container.querySelectorAll('[data-filter-group]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const group = btn.dataset.filterGroup;
      const val = btn.dataset.filterVal;
      const set = uiState.filters[group];
      if (set.has(val)) set.delete(val);
      else set.add(val);
      renderCollectionView(container, { showToast });
    });
  });

  container.querySelectorAll('[data-foil-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.foilFilter === 'true';
      uiState.filters.foil = uiState.filters.foil === target ? null : target;
      renderCollectionView(container, { showToast });
    });
  });

  container.querySelector('#filter-folder-select')?.addEventListener('change', (e) => {
    uiState.folderId = e.target.value;
    renderCollectionView(container, { showToast });
  });

  container.querySelector('#reset-filters-btn')?.addEventListener('click', () => {
    uiState.filters.colors.clear();
    uiState.filters.rarity.clear();
    uiState.filters.lang.clear();
    uiState.filters.condition.clear();
    uiState.filters.set_code.clear();
    uiState.filters.foil = null;
    uiState.folderId = '';
    renderCollectionView(container, { showToast });
  });
}

function paintCardsList(container, allCards, wishlistCards, { showToast }) {
  const out = container.querySelector('#cards-output');
  const source = uiState.tab === 'wishlist' ? wishlistCards : allCards;
  const q = uiState.search.trim().toLowerCase();

  const filtered = source.filter((c) => {
    if (uiState.tab === 'collection' && uiState.folderId !== '') {
      if (String(c.folder_id || '') !== String(uiState.folderId)) return false;
    }
    if (uiState.filters.foil !== null && Boolean(c.foil) !== uiState.filters.foil) return false;
    if (uiState.filters.rarity.size && !uiState.filters.rarity.has(c.rarity)) return false;
    if (uiState.filters.lang.size && !uiState.filters.lang.has(c.lang)) return false;
    if (uiState.filters.condition.size && !uiState.filters.condition.has(c.condition)) return false;
    if (uiState.filters.set_code.size && !uiState.filters.set_code.has(c.set_code)) return false;
    if (uiState.filters.colors.size) {
      const cardCols = (c.colors || 'C').split('');
      if (!cardCols.some((col) => uiState.filters.colors.has(col))) return false;
    }
    if (q) {
      const hay = `${c.name} ${c.set_code} ${c.collector_number} ${c.mana_cost} ${c.rarity} ${c.condition} ${c.lang}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const items = uiState.tab === 'collection'
    ? groupDuplicates(filtered)
    : filtered.map((c) => ({ ...c, count: 1 }));

  if (!items.length) {
    out.innerHTML = `<p class="muted" style="text-align:center; padding:24px 0;">Nessuna carta trovata.</p>`;
    return;
  }

  if (uiState.viewMode === 'grid') {
    out.innerHTML = `
      <div class="cards-grid">
        ${items
          .map(
            (item) => `
            <div class="card-tile" data-card-id="${item.id}">
              ${item.count > 1 ? `<span class="dup-badge">x${item.count}</span>` : ''}
              <img src="${escapeHtml(item.image_url)}" alt="${escapeHtml(item.name)}" loading="lazy" />
              <div class="card-tile-name">${escapeHtml(item.name)}</div>
            </div>
          `
          )
          .join('')}
      </div>
    `;
  } else {
    out.innerHTML = `
      <div class="cards-list">
        ${items
          .map(
            (item) => `
            <div class="card-row" data-card-id="${item.id}">
              <img src="${escapeHtml(item.image_url)}" alt="${escapeHtml(item.name)}" loading="lazy" />
              <div class="card-row-info">
                <div class="card-row-title">
                  ${escapeHtml(item.name)}
                  ${item.count > 1 ? `<span class="dup-badge">x${item.count}</span>` : ''}
                </div>
                <div class="card-row-sub">${escapeHtml((item.set_code || '').toUpperCase())} #${escapeHtml(item.collector_number)} • ${escapeHtml((item.lang || '').toUpperCase())} • ${escapeHtml(item.condition || 'NM')}${item.foil ? ' • Foil' : ''}</div>
              </div>
              <div class="card-row-price">€ ${Number(item.price_eur || 0).toFixed(2)}</div>
              <button class="btn-icon-sm" data-remove-card="${item.id}" type="button" aria-label="Rimuovi">✕</button>
            </div>
          `
          )
          .join('')}
      </div>
    `;
  }

  out.querySelectorAll('[data-card-id]').forEach((el) => {
    el.addEventListener('click', async (e) => {
      if (e.target.closest('[data-remove-card]')) return;
      if (uiState.tab !== 'collection') return;
      const id = Number(el.dataset.cardId);
      const record = await db.collection.get(id);
      if (record) openCardModal(record, container, { showToast });
    });
  });

  out.querySelectorAll('[data-remove-card]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = Number(btn.dataset.removeCard);
      const table = uiState.tab === 'wishlist' ? db.wishlist : db.collection;
      await table.delete(id);
      showToast('Copia rimossa');
      renderCollectionView(container, { showToast });
    });
  });
}

function groupDuplicates(cards) {
  const map = new Map();
  for (const card of cards) {
    const key = card.dup_key || `${card.scryfall_id}|${card.lang}|${card.foil ? 1 : 0}|${card.condition}`;
    if (!map.has(key)) {
      map.set(key, { ...card, count: 1 });
    } else {
      map.get(key).count += 1;
    }
  }
  return [...map.values()];
}

function countActiveFilters() {
  let n = 0;
  n += uiState.filters.colors.size;
  n += uiState.filters.rarity.size;
  n += uiState.filters.lang.size;
  n += uiState.filters.condition.size;
  n += uiState.filters.set_code.size;
  if (uiState.filters.foil !== null) n += 1;
  if (uiState.folderId !== '') n += 1;
  return n;
}

function chipHtml(group, val, label, isOn) {
  return `<button class="filter-chip ${isOn ? 'on' : ''}" data-filter-group="${group}" data-filter-val="${val}" type="button">${label}</button>`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
