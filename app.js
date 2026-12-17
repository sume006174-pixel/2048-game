/* ==========================================================================
   2048 PWA - 本家ルール完全準拠 & TOP100ランキング対応
   ========================================================================== */

// Google Apps Script (GAS) ウェブアプリのURLを設定すると全員共通TOP100が有効になります。
// 空文字 '' の場合は端末内 (localStorage) のローカルTOP100ランキングとして動作します。
const RANKING_API_URL = 'https://script.google.com/macros/s/AKfycbxKDryzlxQASxq5PRwxxXrKpQTMsn7VdhJf8dKDtBJuKadesZQ6LAZJEq8WXDouwQAk/exec';

const APP_VERSION = 'v1.0';
const GRID_SIZE = 4;
const MAX_UNDO_HISTORY = 50;
const MAX_LOCAL_RANKING = 100;

const STORAGE_KEYS = {
  STATE: 'game2048_state_v1',
  BEST: 'game2048_best_v1',
  PLAYER_NAME: 'game2048_player_name_v1',
  SOUND_MUTED: 'game2048_sound_muted_v1',
  LOCAL_RANKING: 'game2048_local_ranking_v1',
};

const VECTORS = {
  up: { r: -1, c: 0 },
  down: { r: 1, c: 0 },
  left: { r: 0, c: -1 },
  right: { r: 0, c: 1 },
};

/* ==========================================================================
   Web Audio API Sound Engine
   ========================================================================== */
class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = localStorage.getItem(STORAGE_KEYS.SOUND_MUTED) === '1';
  }

  ensureContext() {
    if (this.muted) return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  unlock() {
    if (this.muted) return;
    this.ensureContext();
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    localStorage.setItem(STORAGE_KEYS.SOUND_MUTED, this.muted ? '1' : '0');
  }

  playSlide() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(190, now);
    osc.frequency.exponentialRampToValueAtTime(125, now + 0.055);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.055, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.065);
  }

  playMerge(maxMergedValue) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    // 4 -> step 1, 8 -> step 2, ..., 2048 -> step 10, 4096+ -> higher
    const step = Math.max(1, Math.min(14, Math.round(Math.log2(maxMergedValue)) - 1));
    // Warm pentatonic-ish ascending scale
    const baseFreq = 261.63 * Math.pow(2, (step - 1) * (2 / 12));

    const osc = ctx.createOscillator();
    const harmonic = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.03, now + 0.12);

    harmonic.type = 'triangle';
    harmonic.frequency.setValueAtTime(baseFreq * 2, now);

    const harmonicGain = ctx.createGain();
    harmonicGain.gain.setValueAtTime(0.028, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.11, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);

    osc.connect(gain);
    harmonic.connect(harmonicGain);
    harmonicGain.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    harmonic.start(now);
    osc.stop(now + 0.19);
    harmonic.stop(now + 0.19);
  }

  playFanfare() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.51]; // C5 E5 G5 C6 E6

    notes.forEach((freq, idx) => {
      const start = now + idx * 0.085;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = idx === notes.length - 1 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, start);

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.11, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.42);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.45);
    });
  }

  playGameOver() {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = [392.0, 349.23, 311.13, 261.63];

    notes.forEach((freq, idx) => {
      const start = now + idx * 0.1;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.075, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.25);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.27);
    });
  }
}

/* ==========================================================================
   Core 2048 Game Engine (Pure Rules + Tile Tracking)
   ========================================================================== */
class Game2048 {
  constructor() {
    this.nextTileId = 1;
    this.resetState();
  }

  resetState() {
    this.grid = this.createEmptyGrid();
    this.score = 0;
    this.moves = 0;
    this.maxTile = 0;
    this.usedUndo = false;
    this.hasReached2048 = false;
    this.isGameOver = false;
    this.undoStack = [];
    this.gameId = `g_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    this.scoreSubmitted = false;
    this.lastSubmittedName = '';
  }

  createEmptyGrid() {
    return Array.from({ length: GRID_SIZE }, () => Array(GRID_SIZE).fill(null));
  }

  createTile(value, row, col, opts = {}) {
    return {
      id: this.nextTileId++,
      value,
      row,
      col,
      isNew: Boolean(opts.isNew),
      mergedFrom: opts.mergedFrom || null,
    };
  }

  startNewGame() {
    this.resetState();
    this.spawnRandomTile();
    this.spawnRandomTile();
    this.maxTile = this.computeMaxTile();
  }

  getEmptyCells() {
    const cells = [];
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        if (!this.grid[r][c]) cells.push({ r, c });
      }
    }
    return cells;
  }

  spawnRandomTile() {
    const empty = this.getEmptyCells();
    if (empty.length === 0) return null;
    const { r, c } = empty[Math.floor(Math.random() * empty.length)];
    // Official rule: 2 = 90%, 4 = 10%
    const value = Math.random() < 0.9 ? 2 : 4;
    const tile = this.createTile(value, r, c, { isNew: true });
    this.grid[r][c] = tile;
    return tile;
  }

  computeMaxTile() {
    let maxVal = 0;
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const tile = this.grid[r][c];
        if (tile && tile.value > maxVal) maxVal = tile.value;
      }
    }
    return maxVal;
  }

  serializeGridValues() {
    return this.grid.map((row) => row.map((tile) => (tile ? tile.value : 0)));
  }

  createUndoSnapshot() {
    return {
      grid: this.serializeGridValues(),
      score: this.score,
      moves: this.moves,
      maxTile: this.maxTile,
      hasReached2048: this.hasReached2048,
    };
  }

  restoreFromValues(values) {
    this.grid = this.createEmptyGrid();
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const val = values[r] && values[r][c] ? Number(values[r][c]) : 0;
        if (val > 0) {
          this.grid[r][c] = this.createTile(val, r, c);
        }
      }
    }
  }

  inBounds(r, c) {
    return r >= 0 && r < GRID_SIZE && c >= 0 && c < GRID_SIZE;
  }

  move(direction) {
    if (this.isGameOver) return { moved: false };
    const vector = VECTORS[direction];
    if (!vector) return { moved: false };

    const snapshot = this.createUndoSnapshot();

    // Clear previous turn flags
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const t = this.grid[r][c];
        if (t) {
          t.isNew = false;
          t.mergedFrom = null;
        }
      }
    }

    const rowOrder = [0, 1, 2, 3];
    const colOrder = [0, 1, 2, 3];
    if (vector.r === 1) rowOrder.reverse();
    if (vector.c === 1) colOrder.reverse();

    let moved = false;
    let scoreGain = 0;
    let maxMergedValue = 0;

    for (const r of rowOrder) {
      for (const c of colOrder) {
        const tile = this.grid[r][c];
        if (!tile) continue;

        let prevR = r;
        let prevC = c;
        let nextR = r + vector.r;
        let nextC = c + vector.c;

        while (this.inBounds(nextR, nextC) && !this.grid[nextR][nextC]) {
          prevR = nextR;
          prevC = nextC;
          nextR += vector.r;
          nextC += vector.c;
        }

        const nextTile = this.inBounds(nextR, nextC) ? this.grid[nextR][nextC] : null;

        // Official single-merge-per-tile rule:
        // Merge only if nextTile has same value AND has not already merged in this turn.
        if (nextTile && nextTile.value === tile.value && !nextTile.mergedFrom) {
          const mergedValue = tile.value * 2;
          // Move source tile coordinates so UI slides it into target cell before removing
          tile.row = nextR;
          tile.col = nextC;

          const mergedTile = this.createTile(mergedValue, nextR, nextC, {
            mergedFrom: [tile, nextTile],
          });

          this.grid[r][c] = null;
          this.grid[nextR][nextC] = mergedTile;

          scoreGain += mergedValue;
          if (mergedValue > maxMergedValue) maxMergedValue = mergedValue;
          moved = true;
        } else if (prevR !== r || prevC !== c) {
          this.grid[r][c] = null;
          tile.row = prevR;
          tile.col = prevC;
          this.grid[prevR][prevC] = tile;
          moved = true;
        }
      }
    }

    if (!moved) {
      return { moved: false };
    }

    // Record undo snapshot only when a valid move happened
    this.undoStack.push(snapshot);
    if (this.undoStack.length > MAX_UNDO_HISTORY) {
      this.undoStack.shift();
    }

    this.score += scoreGain;
    this.moves += 1;

    const spawnedTile = this.spawnRandomTile();
    this.maxTile = Math.max(this.maxTile, this.computeMaxTile());

    let justReached2048 = false;
    if (!this.hasReached2048 && this.maxTile >= 2048) {
      this.hasReached2048 = true;
      justReached2048 = true;
    }

    this.isGameOver = !this.hasAvailableMoves();

    return {
      moved: true,
      scoreGain,
      maxMergedValue,
      spawnedTile,
      justReached2048,
      isGameOver: this.isGameOver,
    };
  }

  hasAvailableMoves() {
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const tile = this.grid[r][c];
        if (!tile) return true;
        if (r + 1 < GRID_SIZE && this.grid[r + 1][c] && this.grid[r + 1][c].value === tile.value) {
          return true;
        }
        if (c + 1 < GRID_SIZE && this.grid[r][c + 1] && this.grid[r][c + 1].value === tile.value) {
          return true;
        }
      }
    }
    return false;
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  undo() {
    if (!this.canUndo()) return false;
    const prev = this.undoStack.pop();
    this.restoreFromValues(prev.grid);
    this.score = prev.score;
    this.moves = prev.moves;
    this.maxTile = prev.maxTile;
    this.hasReached2048 = prev.hasReached2048;
    this.isGameOver = false;
    this.usedUndo = true;
    return true;
  }

  toPersistableObject() {
    return {
      grid: this.serializeGridValues(),
      score: this.score,
      moves: this.moves,
      maxTile: this.maxTile,
      usedUndo: this.usedUndo,
      hasReached2048: this.hasReached2048,
      isGameOver: this.isGameOver,
      undoStack: this.undoStack,
      gameId: this.gameId,
      scoreSubmitted: this.scoreSubmitted,
      lastSubmittedName: this.lastSubmittedName,
    };
  }

  loadFromPersistableObject(data) {
    if (!data || !Array.isArray(data.grid) || data.grid.length !== GRID_SIZE) {
      return false;
    }
    let hasAnyTile = false;
    for (let r = 0; r < GRID_SIZE; r++) {
      if (!Array.isArray(data.grid[r]) || data.grid[r].length !== GRID_SIZE) return false;
      for (let c = 0; c < GRID_SIZE; c++) {
        if (Number(data.grid[r][c]) > 0) hasAnyTile = true;
      }
    }
    if (!hasAnyTile) return false;

    this.restoreFromValues(data.grid);
    this.score = Number(data.score) || 0;
    this.moves = Number(data.moves) || 0;
    this.maxTile = Number(data.maxTile) || this.computeMaxTile();
    this.usedUndo = Boolean(data.usedUndo);
    this.hasReached2048 = Boolean(data.hasReached2048);
    this.isGameOver = Boolean(data.isGameOver) || !this.hasAvailableMoves();
    this.undoStack = Array.isArray(data.undoStack) ? data.undoStack.slice(-MAX_UNDO_HISTORY) : [];
    this.gameId = typeof data.gameId === 'string' && data.gameId ? data.gameId : this.gameId;
    this.scoreSubmitted = Boolean(data.scoreSubmitted);
    this.lastSubmittedName = typeof data.lastSubmittedName === 'string' ? data.lastSubmittedName : '';
    return true;
  }
}

/* ==========================================================================
   Ranking Service (GAS Shared TOP100 + Local Storage Fallback)
   ========================================================================== */
const RankingService = {
  isOnlineEnabled() {
    return Boolean(RANKING_API_URL && RANKING_API_URL.trim().length > 0);
  },

  getSavedPlayerName() {
    return (localStorage.getItem(STORAGE_KEYS.PLAYER_NAME) || '').trim();
  },

  savePlayerName(name) {
    const cleaned = sanitizePlayerName(name);
    if (cleaned) {
      localStorage.setItem(STORAGE_KEYS.PLAYER_NAME, cleaned);
    }
    return cleaned;
  },

  getLocalRanking() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.LOCAL_RANKING);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  },

  saveLocalRanking(list) {
    try {
      localStorage.setItem(STORAGE_KEYS.LOCAL_RANKING, JSON.stringify(list.slice(0, MAX_LOCAL_RANKING)));
    } catch {
      // Ignore quota errors
    }
  },

  sortEntries(entries) {
    return entries.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.maxTile !== a.maxTile) return b.maxTile - a.maxTile;
      if (a.moves !== b.moves) return a.moves - b.moves;
      return (a.timestamp || '').localeCompare(b.timestamp || '');
    });
  },

  addLocalEntry(entry) {
    const list = this.getLocalRanking();
    list.push(entry);
    this.sortEntries(list);
    const trimmed = list.slice(0, MAX_LOCAL_RANKING);
    this.saveLocalRanking(trimmed);
    const rankIndex = trimmed.findIndex((item) => item.id === entry.id);
    return {
      ok: true,
      mode: 'local',
      rank: rankIndex >= 0 ? rankIndex + 1 : null,
      ranking: trimmed,
    };
  },

  async fetchRanking() {
    if (!this.isOnlineEnabled()) {
      return {
        ok: true,
        mode: 'local',
        ranking: this.getLocalRanking(),
      };
    }

    try {
      const sep = RANKING_API_URL.includes('?') ? '&' : '?';
      const res = await fetch(`${RANKING_API_URL}${sep}t=${Date.now()}`, {
        method: 'GET',
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data || !Array.isArray(data.ranking)) {
        throw new Error('Invalid ranking payload');
      }
      return {
        ok: true,
        mode: 'online',
        ranking: data.ranking,
      };
    } catch (err) {
      return {
        ok: false,
        mode: 'local-fallback',
        error: err instanceof Error ? err.message : String(err),
        ranking: this.getLocalRanking(),
      };
    }
  },

  async submitScore({ name, score, maxTile, moves, gameId }) {
    const cleanName = sanitizePlayerName(name) || 'ななし';
    const entry = {
      id: gameId || `r_${Date.now()}`,
      name: cleanName,
      score: Number(score) || 0,
      maxTile: Number(maxTile) || 2,
      moves: Number(moves) || 0,
      timestamp: new Date().toISOString(),
    };

    // Always record locally as well so offline/fallback stays up to date
    const localResult = this.addLocalEntry(entry);

    if (!this.isOnlineEnabled()) {
      return localResult;
    }

    try {
      // text/plain avoids CORS preflight OPTIONS which GAS Web Apps do not support
      const res = await fetch(RANKING_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(entry),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data || !data.ok) {
        throw new Error((data && data.error) || 'Failed to save score');
      }
      return {
        ok: true,
        mode: 'online',
        rank: data.rank || null,
        ranking: Array.isArray(data.ranking) ? data.ranking : localResult.ranking,
      };
    } catch (err) {
      return {
        ok: false,
        mode: 'local-fallback',
        error: err instanceof Error ? err.message : String(err),
        rank: localResult.rank,
        ranking: localResult.ranking,
      };
    }
  },
};

function sanitizePlayerName(raw) {
  return String(raw || '')
    .replace(/[\r\n\t]/g, ' ')
    .trim()
    .slice(0, 16);
}

function formatDateTime(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${m}/${day} ${hh}:${mm}`;
}

/* ==========================================================================
   UI Controller & 60fps Renderer
   ========================================================================== */
class GameApp {
  constructor() {
    this.game = new Game2048();
    this.sound = new SoundEngine();
    this.bestScore = Number(localStorage.getItem(STORAGE_KEYS.BEST)) || 0;

    this.tileElements = new Map(); // tileId -> DOM element
    this.ghostTimers = [];
    this.confirmCallback = null;
    this.toastTimer = null;
    this.isSubmittingScore = false;

    this.cacheDom();
    this.bindEvents();
    this.registerServiceWorker();
    this.initGame();
  }

  cacheDom() {
    this.el = {
      modeBadge: document.getElementById('mode-badge'),
      scoreValue: document.getElementById('score-value'),
      bestValue: document.getElementById('best-value'),
      maxTileValue: document.getElementById('max-tile-value'),
      movesValue: document.getElementById('moves-value'),
      scoreDeltaLayer: document.getElementById('score-delta-layer'),

      btnRanking: document.getElementById('btn-ranking'),
      btnUndo: document.getElementById('btn-undo'),
      btnRestart: document.getElementById('btn-restart'),
      btnSound: document.getElementById('btn-sound'),
      soundIcon: document.getElementById('sound-icon'),
      soundLabel: document.getElementById('sound-label'),
      btnHelp: document.getElementById('btn-help'),

      boardWrapper: document.getElementById('board-wrapper'),
      tileLayer: document.getElementById('tile-layer'),

      overlayWin: document.getElementById('overlay-win'),
      btnContinue: document.getElementById('btn-continue'),
      btnWinRestart: document.getElementById('btn-win-restart'),

      overlayGameover: document.getElementById('overlay-gameover'),
      goScore: document.getElementById('go-score'),
      goMaxTile: document.getElementById('go-max-tile'),
      goMoves: document.getElementById('go-moves'),
      goRankingBox: document.getElementById('go-ranking-box'),
      goSubmitForm: document.getElementById('go-submit-form'),
      goPlayerName: document.getElementById('go-player-name'),
      btnSubmitScore: document.getElementById('btn-submit-score'),
      goRankingStatus: document.getElementById('go-ranking-status'),
      goPracticeNotice: document.getElementById('go-practice-notice'),
      btnGoRestart: document.getElementById('btn-go-restart'),
      btnGoRanking: document.getElementById('btn-go-ranking'),

      modalConfirm: document.getElementById('modal-confirm'),
      confirmTitle: document.getElementById('confirm-title'),
      confirmMessage: document.getElementById('confirm-message'),
      btnConfirmCancel: document.getElementById('btn-confirm-cancel'),
      btnConfirmOk: document.getElementById('btn-confirm-ok'),

      modalRanking: document.getElementById('modal-ranking'),
      rankingSourceNote: document.getElementById('ranking-source-note'),
      rankingNameInput: document.getElementById('ranking-name-input'),
      btnSaveName: document.getElementById('btn-save-name'),
      btnRefreshRanking: document.getElementById('btn-refresh-ranking'),
      btnCloseRanking: document.getElementById('btn-close-ranking'),
      rankingListContainer: document.getElementById('ranking-list-container'),

      modalHelp: document.getElementById('modal-help'),
      btnCloseHelp: document.getElementById('btn-close-help'),
      btnCloseHelpOk: document.getElementById('btn-close-help-ok'),

      appVersion: document.getElementById('app-version'),
      toast: document.getElementById('toast'),
    };

    if (this.el.appVersion) {
      this.el.appVersion.textContent = APP_VERSION;
    }
  }

  initGame() {
    this.updateSoundButton();

    let restored = false;
    try {
      const savedRaw = localStorage.getItem(STORAGE_KEYS.STATE);
      if (savedRaw) {
        restored = this.game.loadFromPersistableObject(JSON.parse(savedRaw));
      }
    } catch {
      restored = false;
    }

    if (!restored) {
      this.game.startNewGame();
      this.persistState();
    }

    if (this.game.score > this.bestScore) {
      this.bestScore = this.game.score;
      localStorage.setItem(STORAGE_KEYS.BEST, String(this.bestScore));
    }

    this.fullRenderBoard();
    this.updateHud();

    if (this.game.isGameOver) {
      this.showGameOverOverlay(false);
    }
  }

  persistState() {
    try {
      localStorage.setItem(STORAGE_KEYS.STATE, JSON.stringify(this.game.toPersistableObject()));
    } catch {
      // Ignore storage quota errors
    }
  }

  /* ---- Board Geometry & 60fps Tile Rendering ---- */

  getBoardMetrics() {
    const layerWidth = this.el.tileLayer.clientWidth;
    const computed = getComputedStyle(this.el.boardWrapper);
    const gap = parseFloat(computed.paddingLeft) || 10;
    const cellSize = (layerWidth - gap * (GRID_SIZE - 1)) / GRID_SIZE;
    return { cellSize, gap };
  }

  tileTransform(row, col, metrics) {
    const x = col * (metrics.cellSize + metrics.gap);
    const y = row * (metrics.cellSize + metrics.gap);
    return `translate3d(${x}px, ${y}px, 0)`;
  }

  getTileClasses(value, extra = '') {
    const digits = Math.min(6, String(value).length);
    const colorClass = value <= 16384 ? `tile-${value}` : 'tile-super';
    return `tile ${colorClass} tile-digits-${digits}${extra ? ' ' + extra : ''}`;
  }

  createTileElement(tile, metrics, extraClass = '') {
    const outer = document.createElement('div');
    outer.className = this.getTileClasses(tile.value, extraClass);
    outer.style.transform = this.tileTransform(tile.row, tile.col, metrics);

    const inner = document.createElement('div');
    inner.className = 'tile-inner';
    inner.textContent = String(tile.value);
    outer.appendChild(inner);

    return outer;
  }

  clearGhostTiles() {
    this.ghostTimers.forEach((id) => clearTimeout(id));
    this.ghostTimers = [];
    const ghosts = this.el.tileLayer.querySelectorAll('.tile-ghost');
    ghosts.forEach((node) => node.remove());
  }

  fullRenderBoard() {
    this.clearGhostTiles();
    this.el.tileLayer.innerHTML = '';
    this.tileElements.clear();

    const metrics = this.getBoardMetrics();
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const tile = this.game.grid[r][c];
        if (!tile) continue;
        const el = this.createTileElement(tile, metrics, tile.isNew ? 'tile-new' : '');
        this.el.tileLayer.appendChild(el);
        this.tileElements.set(tile.id, el);
      }
    }
  }

  renderMoveTransition() {
    // Immediately clean up any ghosts from prior rapid swipes so animations never jam
    this.clearGhostTiles();

    const metrics = this.getBoardMetrics();
    const activeIds = new Set();

    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const tile = this.game.grid[r][c];
        if (!tile) continue;
        activeIds.add(tile.id);

        if (tile.mergedFrom) {
          // Slide both source tiles to the merged cell as ghosts, then remove them
          for (const src of tile.mergedFrom) {
            const srcEl = this.tileElements.get(src.id);
            if (srcEl) {
              srcEl.classList.remove('tile-new', 'tile-merged');
              srcEl.classList.add('tile-ghost');
              srcEl.style.transform = this.tileTransform(tile.row, tile.col, metrics);
              this.tileElements.delete(src.id);
              const timerId = setTimeout(() => {
                srcEl.remove();
              }, 125);
              this.ghostTimers.push(timerId);
            }
          }

          // Create merged tile with pop animation
          const mergedEl = this.createTileElement(tile, metrics, 'tile-merged');
          this.el.tileLayer.appendChild(mergedEl);
          this.tileElements.set(tile.id, mergedEl);
        } else {
          const existingEl = this.tileElements.get(tile.id);
          if (existingEl) {
            existingEl.classList.remove('tile-new', 'tile-merged');
            existingEl.style.transform = this.tileTransform(tile.row, tile.col, metrics);
          } else {
            const newEl = this.createTileElement(tile, metrics, tile.isNew ? 'tile-new' : '');
            this.el.tileLayer.appendChild(newEl);
            this.tileElements.set(tile.id, newEl);
          }
        }
      }
    }

    // Remove any orphaned elements not in activeIds
    for (const [id, el] of this.tileElements.entries()) {
      if (!activeIds.has(id)) {
        el.remove();
        this.tileElements.delete(id);
      }
    }
  }

  repositionAllTiles() {
    const metrics = this.getBoardMetrics();
    for (let r = 0; r < GRID_SIZE; r++) {
      for (let c = 0; c < GRID_SIZE; c++) {
        const tile = this.game.grid[r][c];
        if (!tile) continue;
        const el = this.tileElements.get(tile.id);
        if (el) {
          el.style.transform = this.tileTransform(tile.row, tile.col, metrics);
        }
      }
    }
  }

  /* ---- HUD & Overlays ---- */

  updateHud() {
    this.el.scoreValue.textContent = this.game.score.toLocaleString();
    this.el.bestValue.textContent = this.bestScore.toLocaleString();
    this.el.maxTileValue.textContent = this.game.maxTile.toLocaleString();
    this.el.movesValue.textContent = this.game.moves.toLocaleString();

    this.el.btnUndo.disabled = !this.game.canUndo();

    if (this.game.usedUndo) {
      this.el.modeBadge.textContent = '練習（ランキング対象外）';
      this.el.modeBadge.classList.remove('mode-classic');
      this.el.modeBadge.classList.add('mode-practice');
    } else {
      this.el.modeBadge.textContent = 'クラシック';
      this.el.modeBadge.classList.remove('mode-practice');
      this.el.modeBadge.classList.add('mode-classic');
    }
  }

  showScoreDelta(gain) {
    if (!gain || gain <= 0) return;
    const node = document.createElement('span');
    node.className = 'score-delta';
    node.textContent = `+${gain}`;
    this.el.scoreDeltaLayer.appendChild(node);
    setTimeout(() => node.remove(), 680);
  }

  updateSoundButton() {
    const isOn = !this.sound.muted;
    this.el.soundIcon.textContent = isOn ? '🔊' : '🔇';
    this.el.soundLabel.textContent = isOn ? '音ON' : '音OFF';
    this.el.btnSound.setAttribute('aria-pressed', String(isOn));
  }

  showToast(message) {
    this.el.toast.textContent = message;
    this.el.toast.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.el.toast.hidden = true;
    }, 2400);
  }

  isAnyModalOrOverlayOpen() {
    return (
      !this.el.overlayWin.hidden ||
      !this.el.overlayGameover.hidden ||
      !this.el.modalConfirm.hidden ||
      !this.el.modalRanking.hidden ||
      !this.el.modalHelp.hidden
    );
  }

  /* ---- Gameplay Actions ---- */

  handleMove(direction) {
    if (this.isAnyModalOrOverlayOpen()) return;
    this.sound.unlock();

    const result = this.game.move(direction);
    if (!result.moved) return;

    if (this.game.score > this.bestScore) {
      this.bestScore = this.game.score;
      localStorage.setItem(STORAGE_KEYS.BEST, String(this.bestScore));
    }

    this.renderMoveTransition();
    this.updateHud();
    this.showScoreDelta(result.scoreGain);
    this.persistState();

    if (result.justReached2048) {
      this.sound.playFanfare();
      this.el.overlayWin.hidden = false;
    } else if (result.maxMergedValue > 0) {
      this.sound.playMerge(result.maxMergedValue);
    } else {
      this.sound.playSlide();
    }

    if (result.isGameOver) {
      setTimeout(() => {
        if (this.game.isGameOver) {
          this.sound.playGameOver();
          this.showGameOverOverlay(true);
        }
      }, 260);
    }
  }

  handleUndoRequest() {
    if (!this.game.canUndo()) return;
    this.sound.unlock();

    if (!this.game.usedUndo) {
      this.openConfirmModal(
        '1手戻す（練習モードへ切替）',
        '1度でも「1手戻す」を使うと、このプレイは練習扱いとなりTOP100ランキング登録の対象外になります。戻しますか？',
        '練習として1手戻す',
        () => this.executeUndo()
      );
    } else {
      this.executeUndo();
    }
  }

  executeUndo() {
    if (!this.game.undo()) return;
    this.el.overlayWin.hidden = true;
    this.el.overlayGameover.hidden = true;
    this.fullRenderBoard();
    this.updateHud();
    this.persistState();
    this.sound.playSlide();
  }

  handleRestartRequest(skipConfirm = false) {
    this.sound.unlock();
    if (!skipConfirm && this.game.moves > 0 && !this.game.isGameOver) {
      this.openConfirmModal(
        '新しくやり直す',
        '現在の盤面をリセットして、クラシックモードで新しいゲームを始めますか？',
        '新しく始める',
        () => this.startFreshGame()
      );
      return;
    }
    this.startFreshGame();
  }

  startFreshGame() {
    this.el.overlayWin.hidden = true;
    this.el.overlayGameover.hidden = true;
    this.game.startNewGame();
    this.fullRenderBoard();
    this.updateHud();
    this.persistState();
    this.sound.playSlide();
  }

  /* ---- Game Over & Ranking Submission ---- */

  showGameOverOverlay(allowAutoSubmit) {
    this.el.overlayWin.hidden = true;
    this.el.goScore.textContent = this.game.score.toLocaleString();
    this.el.goMaxTile.textContent = this.game.maxTile.toLocaleString();
    this.el.goMoves.textContent = this.game.moves.toLocaleString();
    this.el.goRankingStatus.textContent = '';
    this.el.goRankingStatus.classList.remove('is-error');

    if (this.game.usedUndo) {
      this.el.goRankingBox.hidden = true;
      this.el.goPracticeNotice.hidden = false;
    } else {
      this.el.goRankingBox.hidden = false;
      this.el.goPracticeNotice.hidden = true;

      const savedName = RankingService.getSavedPlayerName();
      this.el.goPlayerName.value = savedName;

      if (this.game.scoreSubmitted) {
        this.el.goSubmitForm.hidden = true;
        const label = this.game.lastSubmittedName || savedName || 'ななし';
        this.el.goRankingStatus.textContent = `✓ 「${label}」でランキングに記録済みです`;
      } else {
        this.el.goSubmitForm.hidden = false;
        this.el.btnSubmitScore.disabled = false;
        this.el.btnSubmitScore.textContent = 'ランキングに記録';

        // Auto-submit on Game Over when player name is already saved in localStorage
        if (allowAutoSubmit && savedName) {
          this.submitCurrentScore(savedName, true);
        }
      }
    }

    this.el.overlayGameover.hidden = false;
  }

  async submitCurrentScore(rawName, isAuto = false) {
    if (this.game.usedUndo || this.game.scoreSubmitted || this.isSubmittingScore) return;

    const name = RankingService.savePlayerName(rawName);
    if (!name) {
      this.el.goRankingStatus.textContent = 'プレイヤー名を入力してください';
      this.el.goRankingStatus.classList.add('is-error');
      this.el.goPlayerName.focus();
      return;
    }

    this.isSubmittingScore = true;
    this.el.btnSubmitScore.disabled = true;
    this.el.goRankingStatus.classList.remove('is-error');
    this.el.goRankingStatus.textContent = isAuto ? 'ランキングへ自動送信中...' : 'ランキングへ送信中...';

    const res = await RankingService.submitScore({
      name,
      score: this.game.score,
      maxTile: this.game.maxTile,
      moves: this.game.moves,
      gameId: this.game.gameId,
    });

    this.isSubmittingScore = false;
    this.game.scoreSubmitted = true;
    this.game.lastSubmittedName = name;
    this.persistState();

    this.el.goSubmitForm.hidden = true;
    if (res.mode === 'online' && res.ok) {
      const rankText = res.rank ? `（現在 ${res.rank}位）` : '（TOP100圏外）';
      this.el.goRankingStatus.textContent = `✓ 「${name}」で全員共通ランキングに記録しました！${rankText}`;
    } else if (res.mode === 'local') {
      const rankText = res.rank ? `（ローカル ${res.rank}位）` : '';
      this.el.goRankingStatus.textContent = `✓ 「${name}」でローカルランキングに記録しました${rankText}`;
    } else {
      this.el.goRankingStatus.classList.add('is-error');
      this.el.goRankingStatus.textContent = `通信エラーのためローカルのみ保存しました（${name}）`;
    }
  }

  /* ---- TOP100 Ranking Modal ---- */

  async openRankingModal() {
    this.el.rankingNameInput.value = RankingService.getSavedPlayerName();
    this.el.rankingSourceNote.textContent = RankingService.isOnlineEnabled()
      ? '全員共通 TOP100（クラシックモードのみ）'
      : 'ローカル保存 TOP100（クラシックモードのみ）';
    this.el.rankingListContainer.innerHTML = '<p class="ranking-empty">読み込み中...</p>';
    this.el.modalRanking.hidden = false;

    const res = await RankingService.fetchRanking();
    if (res.mode === 'local-fallback') {
      this.el.rankingSourceNote.textContent = 'オンライン取得に失敗したためローカル記録を表示中';
    }
    this.renderRankingTable(res.ranking || []);
  }

  renderRankingTable(entries) {
    if (!entries || entries.length === 0) {
      this.el.rankingListContainer.innerHTML =
        '<p class="ranking-empty">まだ記録がありません。<br>クラシックモードでプレイして最初の1位を目指しましょう！</p>';
      return;
    }

    const myName = RankingService.getSavedPlayerName();
    const table = document.createElement('table');
    table.className = 'ranking-table';
    table.innerHTML = `
      <thead>
        <tr>
          <th class="rank-col">順位</th>
          <th>プレイヤー</th>
          <th class="num-col">スコア</th>
          <th class="num-col">最大</th>
          <th class="num-col">手数</th>
          <th class="date-col">日時</th>
        </tr>
      </thead>
      <tbody></tbody>
    `;

    const tbody = table.querySelector('tbody');
    entries.slice(0, 100).forEach((entry, idx) => {
      const rank = idx + 1;
      const tr = document.createElement('tr');
      if (myName && entry.name === myName) {
        tr.classList.add('is-me');
      }

      const rankTd = document.createElement('td');
      rankTd.className = `rank-col${rank <= 3 ? ` rank-${rank}` : ''}`;
      rankTd.textContent = rank === 1 ? '🥇' : rank === 2 ? '🥈' : rank === 3 ? '🥉' : String(rank);

      const nameTd = document.createElement('td');
      nameTd.className = 'name-col';
      nameTd.textContent = entry.name || 'ななし';

      const scoreTd = document.createElement('td');
      scoreTd.className = 'num-col';
      scoreTd.textContent = (Number(entry.score) || 0).toLocaleString();

      const maxTd = document.createElement('td');
      maxTd.className = 'num-col';
      const pill = document.createElement('span');
      const maxVal = Number(entry.maxTile) || 0;
      pill.className = `tile-pill${maxVal >= 2048 ? ' tile-2048-plus' : ''}`;
      pill.textContent = String(maxVal);
      maxTd.appendChild(pill);

      const movesTd = document.createElement('td');
      movesTd.className = 'num-col';
      movesTd.textContent = String(Number(entry.moves) || 0);

      const dateTd = document.createElement('td');
      dateTd.className = 'date-col';
      dateTd.textContent = formatDateTime(entry.timestamp || entry.date);

      tr.append(rankTd, nameTd, scoreTd, maxTd, movesTd, dateTd);
      tbody.appendChild(tr);
    });

    this.el.rankingListContainer.innerHTML = '';
    this.el.rankingListContainer.appendChild(table);
  }

  /* ---- Confirm Modal ---- */

  openConfirmModal(title, message, okLabel, onConfirm) {
    this.el.confirmTitle.textContent = title;
    this.el.confirmMessage.textContent = message;
    this.el.btnConfirmOk.textContent = okLabel;
    this.confirmCallback = onConfirm;
    this.el.modalConfirm.hidden = false;
  }

  closeConfirmModal() {
    this.el.modalConfirm.hidden = true;
    this.confirmCallback = null;
  }

  /* ---- Input & Event Binding ---- */

  bindEvents() {
    // HUD buttons
    this.el.btnRanking.addEventListener('click', () => this.openRankingModal());
    this.el.btnUndo.addEventListener('click', () => this.handleUndoRequest());
    this.el.btnRestart.addEventListener('click', () => this.handleRestartRequest(false));
    this.el.btnSound.addEventListener('click', () => {
      this.sound.setMuted(!this.sound.muted);
      this.updateSoundButton();
      if (!this.sound.muted) {
        this.sound.unlock();
        this.sound.playSlide();
      }
    });
    this.el.btnHelp.addEventListener('click', () => {
      this.el.modalHelp.hidden = false;
    });

    // Win overlay buttons
    this.el.btnContinue.addEventListener('click', () => {
      this.el.overlayWin.hidden = true;
    });
    this.el.btnWinRestart.addEventListener('click', () => this.startFreshGame());

    // Game Over overlay buttons
    this.el.btnSubmitScore.addEventListener('click', () => {
      this.submitCurrentScore(this.el.goPlayerName.value, false);
    });
    this.el.goPlayerName.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.submitCurrentScore(this.el.goPlayerName.value, false);
      }
    });
    this.el.btnGoRestart.addEventListener('click', () => this.startFreshGame());
    this.el.btnGoRanking.addEventListener('click', () => this.openRankingModal());

    // Confirm modal
    this.el.btnConfirmCancel.addEventListener('click', () => this.closeConfirmModal());
    this.el.btnConfirmOk.addEventListener('click', () => {
      const cb = this.confirmCallback;
      this.closeConfirmModal();
      if (cb) cb();
    });
    this.el.modalConfirm.addEventListener('click', (e) => {
      if (e.target === this.el.modalConfirm) this.closeConfirmModal();
    });

    // Ranking modal
    this.el.btnCloseRanking.addEventListener('click', () => {
      this.el.modalRanking.hidden = true;
    });
    this.el.modalRanking.addEventListener('click', (e) => {
      if (e.target === this.el.modalRanking) this.el.modalRanking.hidden = true;
    });
    this.el.btnSaveName.addEventListener('click', () => {
      const saved = RankingService.savePlayerName(this.el.rankingNameInput.value);
      if (saved) {
        this.el.rankingNameInput.value = saved;
        this.showToast(`プレイヤー名「${saved}」を保存しました`);
      } else {
        this.showToast('名前を入力してください');
      }
    });
    this.el.btnRefreshRanking.addEventListener('click', () => this.openRankingModal());

    // Help modal
    this.el.btnCloseHelp.addEventListener('click', () => {
      this.el.modalHelp.hidden = true;
    });
    this.el.btnCloseHelpOk.addEventListener('click', () => {
      this.el.modalHelp.hidden = true;
    });
    this.el.modalHelp.addEventListener('click', (e) => {
      if (e.target === this.el.modalHelp) this.el.modalHelp.hidden = true;
    });

    // Keyboard controls (Arrows + WASD)
    window.addEventListener('keydown', (e) => {
      const tag = document.activeElement && document.activeElement.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      if (e.key === 'Escape') {
        if (!this.el.modalConfirm.hidden) this.closeConfirmModal();
        else if (!this.el.modalRanking.hidden) this.el.modalRanking.hidden = true;
        else if (!this.el.modalHelp.hidden) this.el.modalHelp.hidden = true;
        return;
      }

      if (this.isAnyModalOrOverlayOpen()) return;

      const keyMap = {
        ArrowUp: 'up',
        ArrowDown: 'down',
        ArrowLeft: 'left',
        ArrowRight: 'right',
        w: 'up',
        W: 'up',
        s: 'down',
        S: 'down',
        a: 'left',
        A: 'left',
        d: 'right',
        D: 'right',
      };

      const dir = keyMap[e.key];
      if (dir) {
        e.preventDefault();
        this.handleMove(dir);
      }
    });

    // Touch controls on board (iPhone Safari optimized, prevents scroll/pull-to-refresh)
    let touchId = null;
    let startX = 0;
    let startY = 0;
    let swipeTriggered = false;
    const MOVE_THRESHOLD = 22;
    const END_THRESHOLD = 16;

    this.el.boardWrapper.addEventListener(
      'touchstart',
      (e) => {
        if (this.isAnyModalOrOverlayOpen()) return;
        if (e.touches.length !== 1) return;
        this.sound.unlock();
        const t = e.touches[0];
        touchId = t.identifier;
        startX = t.clientX;
        startY = t.clientY;
        swipeTriggered = false;
      },
      { passive: true }
    );

    this.el.boardWrapper.addEventListener(
      'touchmove',
      (e) => {
        if (this.isAnyModalOrOverlayOpen()) return;
        // Prevent iOS Safari page scroll / pull-to-refresh on the board
        e.preventDefault();
        if (touchId === null || swipeTriggered) return;

        let activeTouch = null;
        for (let i = 0; i < e.touches.length; i++) {
          if (e.touches[i].identifier === touchId) {
            activeTouch = e.touches[i];
            break;
          }
        }
        if (!activeTouch) return;

        const dx = activeTouch.clientX - startX;
        const dy = activeTouch.clientY - startY;
        const absX = Math.abs(dx);
        const absY = Math.abs(dy);

        if (Math.max(absX, absY) >= MOVE_THRESHOLD) {
          swipeTriggered = true;
          const dir = absX > absY ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
          this.handleMove(dir);
        }
      },
      { passive: false }
    );

    const handleTouchEnd = (e) => {
      if (touchId === null) return;
      let endedTouch = null;
      for (let i = 0; i < e.changedTouches.length; i++) {
        if (e.changedTouches[i].identifier === touchId) {
          endedTouch = e.changedTouches[i];
          break;
        }
      }
      if (!endedTouch) return;

      if (!swipeTriggered && !this.isAnyModalOrOverlayOpen()) {
        const dx = endedTouch.clientX - startX;
        const dy = endedTouch.clientY - startY;
        const absX = Math.abs(dx);
        const absY = Math.abs(dy);
        if (Math.max(absX, absY) >= END_THRESHOLD) {
          const dir = absX > absY ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
          this.handleMove(dir);
        }
      }

      touchId = null;
      swipeTriggered = false;
    };

    this.el.boardWrapper.addEventListener('touchend', handleTouchEnd, { passive: true });
    this.el.boardWrapper.addEventListener('touchcancel', () => {
      touchId = null;
      swipeTriggered = false;
    });

    // Optional desktop mouse drag support on the board
    let mouseDown = false;
    let mStartX = 0;
    let mStartY = 0;
    this.el.boardWrapper.addEventListener('mousedown', (e) => {
      if (this.isAnyModalOrOverlayOpen() || e.button !== 0) return;
      this.sound.unlock();
      mouseDown = true;
      mStartX = e.clientX;
      mStartY = e.clientY;
    });
    window.addEventListener('mouseup', (e) => {
      if (!mouseDown) return;
      mouseDown = false;
      if (this.isAnyModalOrOverlayOpen()) return;
      const dx = e.clientX - mStartX;
      const dy = e.clientY - mStartY;
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);
      if (Math.max(absX, absY) >= 24) {
        const dir = absX > absY ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
        this.handleMove(dir);
      }
    });

    // Recompute tile pixel positions on resize / orientation change
    window.addEventListener('resize', () => {
      requestAnimationFrame(() => this.repositionAllTiles());
    });
  }

  registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
      });
    }
  }
}

/* ==========================================================================
   Bootstrap (Browser) & Export (Optional Automated Testing)
   ========================================================================== */
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.addEventListener('DOMContentLoaded', () => {
    window.__game2048App = new GameApp();
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { Game2048 };
}
