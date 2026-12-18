const SCRYFALL_BASE = 'https://api.scryfall.com';
const SCRYFALL_HEADERS = { Accept: 'application/json' };

export const CONDITION_MULTIPLIERS = {
  MT: 1.15,
  NM: 1.0,
  EX: 0.85,
  GD: 0.7,
  LP: 0.55,
  PL: 0.4,
  PO: 0.25
};

let lastRequestTime = 0;
async function politeFetch(url) {
  const now = Date.now();
  const wait = Math.max(0, 110 - (now - lastRequestTime));
  if (wait) await new Promise((r) => setTimeout(r, wait));
  lastRequestTime = Date.now();
  const res = await fetch(url, { headers: SCRYFALL_HEADERS });
  if (!res.ok) throw new Error(`Scryfall HTTP ${res.status}`);
  return res.json();
}

export function extractCardImage(card) {
  if (card.image_uris?.normal) return card.image_uris.normal;
  if (card.card_faces?.[0]?.image_uris?.normal) return card.card_faces[0].image_uris.normal;
  return '';
}

export function computeCardmarketPrice(card, { foil = false, condition = 'NM' } = {}) {
  const raw = foil
    ? parseFloat(card.prices?.eur_foil || card.prices?.eur || '0')
    : parseFloat(card.prices?.eur || card.prices?.eur_foil || '0');
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  const mult = CONDITION_MULTIPLIERS[condition] ?? 1.0;
  return Number((raw * mult).toFixed(2));
}

export async function fetchCardBySetNumber(setCode, collectorNumber, lang = 'it') {
  const setClean = encodeURIComponent(String(setCode || '').trim().toLowerCase());
  const numClean = encodeURIComponent(String(collectorNumber || '').trim());
  const langClean = encodeURIComponent(String(lang || 'en').trim().toLowerCase());

  if (langClean !== 'en') {
    try {
      return await politeFetch(`${SCRYFALL_BASE}/cards/${setClean}/${numClean}/${langClean}`);
    } catch {
      // Fallback su stampa inglese se la lingua non esiste per quel numero
    }
  }
  return politeFetch(`${SCRYFALL_BASE}/cards/${setClean}/${numClean}`);
}

export async function searchCardByName(name, lang = 'it') {
  const qName = String(name || '').trim();
  if (!qName) return null;

  const queries = [
    `!"${qName}" lang:${lang}`,
    `"${qName}" lang:${lang}`,
    `!"${qName}"`,
    `"${qName}"`
  ];

  for (const q of queries) {
    try {
      const data = await politeFetch(
        `${SCRYFALL_BASE}/cards/search?q=${encodeURIComponent(q)}&unique=prints&order=released`
      );
      if (data.data?.length) return data.data[0];
    } catch {
      // continua con query successiva
    }
  }
  return null;
}

export async function autocompleteCardName(query) {
  const q = String(query || '').trim();
  if (q.length < 2) return [];
  try {
    const data = await politeFetch(`${SCRYFALL_BASE}/cards/autocomplete?q=${encodeURIComponent(q)}`);
    return data.data || [];
  } catch {
    return [];
  }
}

export function normalizeScryfallCard(raw, overrides = {}) {
  const foil = overrides.foil ?? false;
  const condition = overrides.condition || 'NM';
  const lang = overrides.lang || raw.lang || 'en';
  const colors = raw.colors?.length
    ? raw.colors.join('')
    : (raw.color_identity?.length ? raw.color_identity.join('') : 'C');

  return {
    scryfall_id: raw.id,
    oracle_id: raw.oracle_id,
    name: raw.printed_name || raw.name,
    english_name: raw.name,
    mana_cost: raw.mana_cost || raw.card_faces?.[0]?.mana_cost || '',
    colors,
    set_code: (raw.set || '').toLowerCase(),
    set_name: raw.set_name || '',
    collector_number: String(raw.collector_number || ''),
    rarity: raw.rarity || 'common',
    lang,
    foil,
    condition,
    image_url: extractCardImage(raw),
    price_eur: computeCardmarketPrice(raw, { foil, condition })
  };
}
