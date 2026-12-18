import { db } from './db.js';

let tourneyTab = 'life'; // 'life' | 'bracket'
let lifeState = {
  startingLife: 20,
  players: [
    { name: 'Giocatore 1', life: 20 },
    { name: 'Giocatore 2', life: 20 }
  ],
  seconds: 3000, // 50 minuti standard
  running: false
};
let timerInterval = null;
let activeTournamentId = null;

export async function renderTournamentsView(container, { showToast }) {
  container.innerHTML = `
    <div class="tourney-tabs">
      <button class="tab-btn ${tourneyTab === 'life' ? 'active' : ''}" data-ttab="life" type="button">Segnapunti &amp; Timer</button>
      <button class="tab-btn ${tourneyTab === 'bracket' ? 'active' : ''}" data-ttab="bracket" type="button">Tornei &amp; Classifica</button>
    </div>
    <div id="tourney-sub-mount"></div>
  `;

  container.querySelectorAll('[data-ttab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      tourneyTab = btn.dataset.ttab;
      renderTournamentsView(container, { showToast });
    });
  });

  const subMount = container.querySelector('#tourney-sub-mount');
  if (tourneyTab === 'life') {
    renderLifeCounter(subMount);
  } else {
    await renderBracketManager(subMount, { showToast });
  }
}

function renderLifeCounter(mount) {
  const mins = String(Math.floor(lifeState.seconds / 60)).padStart(2, '0');
  const secs = String(lifeState.seconds % 60).padStart(2, '0');

  mount.innerHTML = `
    <div class="modal-box" style="flex-direction:row; align-items:center; justify-content:space-between;">
      <div>
        <strong id="timer-display" style="font-size:1.3rem;">${mins}:${secs}</strong>
        <p class="muted">Timer turno (50 min)</p>
      </div>
      <div style="display:flex; gap:6px;">
        <button id="timer-toggle-btn" class="btn-chip" type="button">${lifeState.running ? 'Pausa' : 'Avvia'}</button>
        <button id="life-mode-btn" class="btn-chip" type="button">${lifeState.startingLife === 20 ? '40 (EDH)' : '20 (1v1)'}</button>
        <button id="life-reset-btn" class="btn-chip" type="button">Reset</button>
      </div>
    </div>

    <div class="life-grid">
      ${lifeState.players
        .map(
          (p, idx) => `
          <div class="life-pod">
            <span style="font-size:0.85rem; color:var(--muted); font-weight:600;">${escapeHtml(p.name)}</span>
            <div class="life-total">${p.life}</div>
            <div class="life-btns">
              <button class="life-btn" data-life-delta="-1" data-pidx="${idx}" type="button">-1</button>
              <button class="life-btn" data-life-delta="1" data-pidx="${idx}" type="button">+1</button>
            </div>
            <div class="life-btns">
              <button class="life-btn" data-life-delta="-5" data-pidx="${idx}" type="button">-5</button>
              <button class="life-btn" data-life-delta="5" data-pidx="${idx}" type="button">+5</button>
            </div>
          </div>
        `
        )
        .join('')}
    </div>
  `;

  mount.querySelectorAll('[data-life-delta]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.pidx);
      const delta = Number(btn.dataset.lifeDelta);
      lifeState.players[idx].life += delta;
      renderLifeCounter(mount);
    });
  });

  mount.querySelector('#timer-toggle-btn').addEventListener('click', () => {
    lifeState.running = !lifeState.running;
    if (lifeState.running) {
      clearInterval(timerInterval);
      timerInterval = setInterval(() => {
        if (lifeState.seconds > 0) {
          lifeState.seconds -= 1;
          const el = document.querySelector('#timer-display');
          if (el) {
            const m = String(Math.floor(lifeState.seconds / 60)).padStart(2, '0');
            const s = String(lifeState.seconds % 60).padStart(2, '0');
            el.textContent = `${m}:${s}`;
          }
        }
      }, 1000);
    } else {
      clearInterval(timerInterval);
    }
    renderLifeCounter(mount);
  });

  mount.querySelector('#life-mode-btn').addEventListener('click', () => {
    const nextStart = lifeState.startingLife === 20 ? 40 : 20;
    lifeState.startingLife = nextStart;
    lifeState.players =
      nextStart === 40
        ? [
            { name: 'Giocatore 1', life: 40 },
            { name: 'Giocatore 2', life: 40 },
            { name: 'Giocatore 3', life: 40 },
            { name: 'Giocatore 4', life: 40 }
          ]
        : [
            { name: 'Giocatore 1', life: 20 },
            { name: 'Giocatore 2', life: 20 }
          ];
    renderLifeCounter(mount);
  });

  mount.querySelector('#life-reset-btn').addEventListener('click', () => {
    clearInterval(timerInterval);
    lifeState.running = false;
    lifeState.seconds = 3000;
    lifeState.players.forEach((p) => {
      p.life = lifeState.startingLife;
    });
    renderLifeCounter(mount);
  });
}

async function renderBracketManager(mount, { showToast }) {
  if (activeTournamentId) {
    const t = await db.tournaments.get(activeTournamentId);
    if (t) {
      renderActiveTournament(mount, t, { showToast });
      return;
    }
    activeTournamentId = null;
  }

  const list = await db.tournaments.orderBy('created_at').reverse().toArray();

  mount.innerHTML = `
    <div class="modal-box">
      <strong>Nuovo Torneo</strong>
      <input id="t-name" class="input-text" type="text" placeholder="Nome torneo (es. FNM Venerdì)" />
      <select id="t-format" class="input-select">
        <option value="swiss">Turni alla Svizzera</option>
        <option value="elimination">Eliminazione Diretta</option>
      </select>
      <textarea id="t-players" class="textarea-box" style="min-height:85px;" placeholder="Un giocatore per riga...&#10;Marco&#10;Luca&#10;Giulia&#10;Andrea"></textarea>
      <button id="t-create-btn" class="btn-primary" type="button">Avvia Torneo</button>
    </div>

    <div class="cards-list">
      ${list
        .map(
          (t) => `
          <div class="card-row" data-open-tourney="${t.id}">
            <div class="card-row-info">
              <div class="card-row-title">${escapeHtml(t.name)}</div>
              <div class="card-row-sub">${t.format === 'swiss' ? 'Svizzera' : 'Eliminazione'} • ${t.players.length} giocatori • Turno ${t.round}</div>
            </div>
            <button class="btn-icon-sm" data-del-tourney="${t.id}" type="button">🗑️</button>
          </div>
        `
        )
        .join('')}
    </div>
  `;

  mount.querySelector('#t-create-btn').addEventListener('click', async () => {
    const name = mount.querySelector('#t-name').value.trim() || 'Torneo MTG';
    const format = mount.querySelector('#t-format').value;
    const names = mount
      .querySelector('#t-players')
      .value.split('\n')
      .map((s) => s.trim())
      .filter(Boolean);

    if (names.length < 2) {
      showToast('Inserisci almeno 2 giocatori');
      return;
    }

    const players = names.map((n, i) => ({
      id: `p_${i}`,
      name: n,
      points: 0,
      eliminated: false
    }));

    const matches = generateRoundMatches(players, format);
    const id = await db.tournaments.add({
      name,
      format,
      round: 1,
      status: 'active',
      players,
      matches,
      created_at: Date.now()
    });

    activeTournamentId = id;
    showToast('Torneo avviato');
    renderBracketManager(mount, { showToast });
  });

  mount.querySelectorAll('[data-open-tourney]').forEach((row) => {
    row.addEventListener('click', (e) => {
      if (e.target.closest('[data-del-tourney]')) return;
      activeTournamentId = Number(row.dataset.openTourney);
      renderBracketManager(mount, { showToast });
    });
  });

  mount.querySelectorAll('[data-del-tourney]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await db.tournaments.delete(Number(btn.dataset.delTourney));
      showToast('Torneo eliminato');
      renderBracketManager(mount, { showToast });
    });
  });
}

function renderActiveTournament(mount, t, { showToast }) {
  const standings = [...t.players].sort((a, b) => b.points - a.points);

  mount.innerHTML = `
    <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:10px;">
      <button id="t-back-btn" class="btn-chip" type="button">← Tornei</button>
      <strong>${escapeHtml(t.name)} (Turno ${t.round})</strong>
      <button id="t-next-round-btn" class="btn-chip" type="button">Turno +</button>
    </div>

    <div style="margin-bottom:14px;">
      <p class="chip-label" style="margin-bottom:6px;">Abbinamenti Turno ${t.round}</p>
      ${t.matches
        .map(
          (m, idx) => `
          <div class="match-card">
            <div class="match-row">
              <strong>${escapeHtml(m.p1.name)}</strong>
              <span class="muted">vs</span>
              <strong>${m.p2 ? escapeHtml(m.p2.name) : 'BYE (+3 pt)'}</strong>
            </div>
            ${m.p2 ? `
              <div style="display:grid; grid-template-columns:repeat(3, 1fr); gap:6px;">
                <button class="filter-chip ${m.winner === 'p1' ? 'on' : ''}" data-match="${idx}" data-win="p1" type="button">Vince ${escapeHtml(m.p1.name)}</button>
                <button class="filter-chip ${m.winner === 'draw' ? 'on' : ''}" data-match="${idx}" data-win="draw" type="button">Pareggio</button>
                <button class="filter-chip ${m.winner === 'p2' ? 'on' : ''}" data-match="${idx}" data-win="p2" type="button">Vince ${escapeHtml(m.p2.name)}</button>
              </div>
            ` : ''}
          </div>
        `
        )
        .join('')}
    </div>

    <div>
      <p class="chip-label" style="margin-bottom:6px;">Classifica</p>
      <div class="cards-list">
        ${standings
          .map(
            (p, rank) => `
            <div class="card-row">
              <div class="card-row-info">
                <div class="card-row-title">#${rank + 1} ${escapeHtml(p.name)}</div>
                <div class="card-row-sub">${p.eliminated ? 'Eliminato' : 'In gara'}</div>
              </div>
              <strong>${p.points} pt</strong>
            </div>
          `
          )
          .join('')}
      </div>
    </div>
  `;

  mount.querySelector('#t-back-btn').addEventListener('click', () => {
    activeTournamentId = null;
    renderBracketManager(mount, { showToast });
  });

  mount.querySelectorAll('[data-match]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const mIdx = Number(btn.dataset.match);
      t.matches[mIdx].winner = btn.dataset.win;
      await db.tournaments.update(t.id, { matches: t.matches });
      renderActiveTournament(mount, t, { showToast });
    });
  });

  mount.querySelector('#t-next-round-btn').addEventListener('click', async () => {
    // Calcola punti del turno appena concluso
    for (const m of t.matches) {
      const p1 = t.players.find((p) => p.id === m.p1.id);
      const p2 = m.p2 ? t.players.find((p) => p.id === m.p2.id) : null;
      if (!p2) {
        if (p1) p1.points += 3;
        continue;
      }
      if (m.winner === 'p1') {
        p1.points += 3;
        if (t.format === 'elimination') p2.eliminated = true;
      } else if (m.winner === 'p2') {
        p2.points += 3;
        if (t.format === 'elimination') p1.eliminated = true;
      } else if (m.winner === 'draw') {
        p1.points += 1;
        p2.points += 1;
      }
    }

    const nextMatches = generateRoundMatches(t.players, t.format);
    if (!nextMatches.length) {
      showToast('Torneo concluso!');
      await db.tournaments.update(t.id, { players: t.players, status: 'finished' });
      renderActiveTournament(mount, t, { showToast });
      return;
    }

    t.round += 1;
    t.matches = nextMatches;
    await db.tournaments.update(t.id, {
      round: t.round,
      players: t.players,
      matches: t.matches
    });
    showToast(`Turno ${t.round} generato`);
    renderActiveTournament(mount, t, { showToast });
  });
}

function generateRoundMatches(players, format) {
  const eligible =
    format === 'elimination'
      ? players.filter((p) => !p.eliminated)
      : [...players].sort((a, b) => b.points - a.points);

  if (format === 'elimination' && eligible.length <= 1) return [];

  const matches = [];
  for (let i = 0; i < eligible.length; i += 2) {
    matches.push({
      p1: { id: eligible[i].id, name: eligible[i].name },
      p2: eligible[i + 1] ? { id: eligible[i + 1].id, name: eligible[i + 1].name } : null,
      winner: eligible[i + 1] ? null : 'p1'
    });
  }
  return matches;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
