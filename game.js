(() => {
  'use strict';

  /* ========== 常量 ========== */
  const COLS = 10, ROWS = 20, CELL = 30, NEXT_COUNT = 3;
  const COLORS = {
    I: '#22d3ee', O: '#facc15', T: '#c084fc',
    S: '#4ade80', Z: '#fb7185', J: '#60a5fa', L: '#fb923c'
  };
  const BASE = {
    I: [[0,0,0,0],[1,1,1,1],[0,0,0,0],[0,0,0,0]],
    O: [[1,1],[1,1]],
    T: [[0,1,0],[1,1,1],[0,0,0]],
    S: [[0,1,1],[1,1,0],[0,0,0]],
    Z: [[1,1,0],[0,1,1],[0,0,0]],
    J: [[1,0,0],[1,1,1],[0,0,0]],
    L: [[0,0,1],[1,1,1],[0,0,0]]
  };
  const TYPES = Object.keys(BASE);
  const SCORE_TABLE = [0, 100, 300, 500, 800];
  const SPEEDS = [800,720,630,550,470,380,300,220,150,110,90,75,65,55,45,40,35,30,25,20];
  const KICKS = [[0,0],[-1,0],[1,0],[-2,0],[2,0],[0,-1],[-1,-1],[1,-1],[0,-2],[-2,-2],[2,-2]];
  const LOCK_DELAY = 500, CLEAR_TIME = 190;

  const rotCW = m => Array.from({length: m.length}, (_, r) =>
    Array.from({length: m.length}, (_, c) => m[m.length - 1 - c][r]));
  const SHAPES = {};
  for (const t of TYPES) {
    const seq = [BASE[t]];
    for (let i = 0; i < 3; i++) seq.push(rotCW(seq[i]));
    SHAPES[t] = seq;
  }

  /* ========== DOM / 画布 ========== */
  const el = id => document.getElementById(id);
  const boardCanvas = el('board'), nextCanvas = el('next'), holdCanvas = el('hold');

  function setupCanvas(canvas, w, h) {
    const dpr = window.devicePixelRatio || 1;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
  }
  const bctx = setupCanvas(boardCanvas, COLS * CELL, ROWS * CELL);
  const nctx = setupCanvas(nextCanvas, 96, 96);
  const hctx = setupCanvas(holdCanvas, 96, 96);

  /* ========== 状态 ========== */
  let board, current, nextQueue, bag, holdType, holdUsed;
  let score, lines, level, best, over, paused, started, clearing;
  let dropTimer, lockTimer, softDrop, lastTs = 0;

  try { best = Number(localStorage.getItem('neon-tetris-best')) || 0; }
  catch (e) { best = 0; }

  /* ========== 工具 ========== */
  function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }
  function shade(hex, amt) {
    const n = parseInt(hex.slice(1), 16);
    let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    const f = v => Math.round(amt > 0 ? v + (255 - v) * amt : v * (1 + amt));
    return `rgb(${f(r)},${f(g)},${f(b)})`;
  }
  function roundRect(ctx, x, y, w, h, r) {
    if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); return; }
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function speedOf(lv) { return SPEEDS[Math.min(lv - 1, SPEEDS.length - 1)]; }

  /* ========== 游戏逻辑 ========== */
  function fillNext() {
    while (nextQueue.length < NEXT_COUNT) {
      if (!bag.length) { bag = shuffle(TYPES.slice()); }
      nextQueue.push(bag.pop());
    }
  }

  function collides(matrix, px, py) {
    for (let r = 0; r < matrix.length; r++) {
      for (let c = 0; c < matrix.length; c++) {
        if (!matrix[r][c]) continue;
        const x = px + c, y = py + r;
        if (x < 0 || x >= COLS || y >= ROWS) return true;
        if (y >= 0 && board[y][x]) return true;
      }
    }
    return false;
  }

  function makePiece(type) {
    const matrix = SHAPES[type][0];
    const piece = { type, matrix, rot: 0, x: Math.floor((COLS - matrix.length) / 2), y: -1 };
    if (collides(piece.matrix, piece.x, piece.y)) gameOver();
    return piece;
  }

  function spawn() {
    fillNext();
    const type = nextQueue.shift();
    fillNext();
    current = makePiece(type);
    holdUsed = false;
    dropTimer = 0;
    lockTimer = 0;
    draw();
  }

  function reset() {
    board = Array.from({length: ROWS}, () => Array(COLS).fill(null));
    bag = []; nextQueue = []; holdType = null; holdUsed = false;
    score = 0; lines = 0; level = 1;
    over = false; paused = false; clearing = null;
    dropTimer = 0; lockTimer = 0; softDrop = false;
    el('pauseOverlay').classList.add('hidden');
    el('overOverlay').classList.add('hidden');
    el('pauseBtn').textContent = '⏸ 暂停';
    spawn();
    updateUI();
  }

  function move(dx, dy) {
    if (!current || over) return false;
    if (collides(current.matrix, current.x + dx, current.y + dy)) return false;
    current.x += dx;
    current.y += dy;
    if (dx !== 0) lockTimer = 0;
    return true;
  }

  function rotate(dir) {
    if (!current || over) return;
    const idx = (current.rot + (dir > 0 ? 1 : 3)) % 4;
    const m = SHAPES[current.type][idx];
    for (const [dx, dy] of KICKS) {
      if (!collides(m, current.x + dx, current.y + dy)) {
        current.matrix = m;
        current.rot = idx;
        current.x += dx;
        current.y += dy;
        lockTimer = 0;
        break;
      }
    }
  }

  function lockPiece() {
    if (!current) return;
    const m = current.matrix;
    for (let r = 0; r < m.length; r++) {
      for (let c = 0; c < m.length; c++) {
        if (!m[r][c]) continue;
        const y = current.y + r, x = current.x + c;
        if (y >= 0 && y < ROWS && x >= 0 && x < COLS) board[y][x] = current.type;
      }
    }
    const full = [];
    for (let r = 0; r < ROWS; r++) if (board[r].every(Boolean)) full.push(r);
    current = null;
    lockTimer = 0;
    dropTimer = 0;
    if (full.length) clearing = { rows: full, timer: 0 };
    else spawn();
    updateUI();
  }

  function finishClear() {
    const n = clearing.rows.length;
    const gained = SCORE_TABLE[n] * level;
    for (const r of [...clearing.rows].sort((a, b) => a - b)) board.splice(r, 1);
    while (board.length < ROWS) board.unshift(Array(COLS).fill(null));
    score += gained;
    lines += n;
    const nextLevel = Math.floor(lines / 10) + 1;
    if (nextLevel > level) { level = nextLevel; showPop('LEVEL UP!'); }
    else showPop('+' + gained);
    clearing = null;
    spawn();
    updateUI();
  }

  function hardDrop() {
    if (!current || over || paused) return;
    let d = 0;
    while (!collides(current.matrix, current.x, current.y + 1)) { current.y++; d++; }
    score += d * 2;
    lockPiece();
    updateUI();
  }

  function holdPiece() {
    if (!current || over || paused || holdUsed) return;
    const old = current.type;
    let next;
    if (holdType === null) { holdType = old; fillNext(); next = nextQueue.shift(); fillNext(); }
    else { next = holdType; holdType = old; }
    current = makePiece(next);
    holdUsed = true;
    dropTimer = 0;
    lockTimer = 0;
    draw();
    updateUI();
  }

  function gameOver() {
    over = true;
    el('finalScore').textContent = score;
    el('overOverlay').classList.remove('hidden');
  }

  function togglePause() {
    if (!started || over) return;
    paused = !paused;
    el('pauseOverlay').classList.toggle('hidden', !paused);
    el('pauseBtn').textContent = paused ? '▶ 继续' : '⏸ 暂停';
  }

  function startGame() {
    reset();
    started = true;
    el('startOverlay').classList.add('hidden');
  }

  function update(dt) {
    if (!started || paused || over) return;
    if (clearing) {
      clearing.timer += dt;
      if (clearing.timer >= CLEAR_TIME) finishClear();
      return;
    }
    if (!current) return;
    const interval = softDrop ? 35 : speedOf(level);
    dropTimer += dt;
    while (dropTimer >= interval) {
      dropTimer -= interval;
      if (collides(current.matrix, current.x, current.y + 1)) { dropTimer = 0; break; }
      current.y++;
      if (softDrop) score++;
    }
    if (collides(current.matrix, current.x, current.y + 1)) {
      lockTimer += dt;
      if (lockTimer >= LOCK_DELAY) lockPiece();
    } else {
      lockTimer = 0;
    }
    updateUI();
  }

  /* ========== 绘制 ========== */
  function drawBlock(ctx, x, y, size, type, ghost) {
    const color = COLORS[type] || '#fff';
    ctx.save();
    if (ghost) {
      ctx.globalAlpha = 0.45;
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      roundRect(ctx, x + 3, y + 3, size - 6, size - 6, 4);
      ctx.stroke();
      ctx.restore();
      return;
    }
    const g = ctx.createLinearGradient(x, y, x + size, y + size);
    g.addColorStop(0, shade(color, 0.38));
    g.addColorStop(1, shade(color, -0.18));
    ctx.shadowColor = color;
    ctx.shadowBlur = 8;
    ctx.fillStyle = g;
    roundRect(ctx, x + 1, y + 1, size - 2, size - 2, 5);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(255,255,255,.20)';
    roundRect(ctx, x + 4, y + 4, size - 8, size * 0.26, 3);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,.35)';
    ctx.lineWidth = 1;
    roundRect(ctx, x + 1, y + 1, size - 2, size - 2, 5);
    ctx.stroke();
    ctx.restore();
  }

  function drawMatrix(ctx, matrix, px, py, type, size, ghost) {
    for (let r = 0; r < matrix.length; r++) {
      for (let c = 0; c < matrix.length; c++) {
        if (!matrix[r][c]) continue;
        const x = px + c * size, y = py + r * size;
        if (y + size < 0 || y > (ctx === bctx ? ROWS * CELL : 96)) continue;
        drawBlock(ctx, x, y, size, type, ghost);
      }
    }
  }

  function drawPreview(ctx, type) {
    ctx.clearRect(0, 0, 96, 96);
    if (!type) return;
    const m = SHAPES[type][0], size = 22, off = (96 - m.length * size) / 2;
    drawMatrix(ctx, m, off, off, type, size, false);
  }

  function draw() {
    bctx.clearRect(0, 0, COLS * CELL, ROWS * CELL);
    bctx.fillStyle = '#0a0f1f';
    bctx.fillRect(0, 0, COLS * CELL, ROWS * CELL);
    bctx.strokeStyle = 'rgba(255,255,255,.035)';
    bctx.lineWidth = 1;
    bctx.beginPath();
    for (let c = 1; c < COLS; c++) { bctx.moveTo(c * CELL + .5, 0); bctx.lineTo(c * CELL + .5, ROWS * CELL); }
    for (let r = 1; r < ROWS; r++) { bctx.moveTo(0, r * CELL + .5); bctx.lineTo(COLS * CELL, r * CELL + .5); }
    bctx.stroke();

    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        if (board[r][c]) drawBlock(bctx, c * CELL, r * CELL, CELL, board[r][c], false);
      }
    }

    if (current && !clearing) {
      let gy = current.y;
      while (!collides(current.matrix, current.x, gy + 1)) gy++;
      if (gy !== current.y) drawMatrix(bctx, current.matrix, current.x * CELL, gy * CELL, current.type, CELL, true);
      drawMatrix(bctx, current.matrix, current.x * CELL, current.y * CELL, current.type, CELL, false);
    }

    if (clearing) {
      const alpha = 0.42 * (1 - clearing.timer / CLEAR_TIME);
      bctx.fillStyle = `rgba(255,255,255,${Math.max(0, alpha)})`;
      for (const r of clearing.rows) bctx.fillRect(0, r * CELL, COLS * CELL, CELL);
    }

    drawPreview(nctx, nextQueue && nextQueue[0]);
    drawPreview(hctx, holdType);
  }

  function showPop(text) {
    const pop = el('scorePop');
    pop.textContent = text;
    pop.classList.remove('show');
    void pop.offsetWidth;
    pop.classList.add('show');
  }

  function updateUI() {
    el('score').textContent = score;
    el('lines').textContent = lines;
    el('level').textContent = level;
    if (score > best) {
      best = score;
      try { localStorage.setItem('neon-tetris-best', String(best)); } catch (e) {}
    }
    el('best').textContent = best;
    el('speedFill').style.width = Math.min(100, 8 + (level - 1) * 7) + '%';
  }

  /* ========== 输入 ========== */
  const held = {}, repeats = {};
  function beginHold(name, action) {
    if (repeats[name]) return;
    action();
    const s = {};
    s.timeout = setTimeout(() => { s.interval = setInterval(action, 45); }, 170);
    repeats[name] = s;
  }
  function endHold(name) {
    const s = repeats[name];
    if (!s) return;
    clearTimeout(s.timeout);
    if (s.interval) clearInterval(s.interval);
    delete repeats[name];
  }
  function action(name) {
    switch (name) {
      case 'left': move(-1, 0); break;
      case 'right': move(1, 0); break;
      case 'down': softDrop = true; break;
      case 'rotate': rotate(1); break;
      case 'hold': holdPiece(); break;
      case 'drop': hardDrop(); break;
    }
  }

  const KEY_ACTION = {
    ArrowLeft: 'left', ArrowRight: 'right', ArrowDown: 'down',
    ArrowUp: 'rotate', KeyX: 'rotate', KeyZ: 'rotateCCW',
    Space: 'drop', KeyC: 'hold', ShiftLeft: 'hold', ShiftRight: 'hold'
  };
  const BLOCK_KEYS = new Set([...Object.keys(KEY_ACTION), 'KeyP', 'Escape', 'KeyR']);

  document.addEventListener('keydown', e => {
    if (BLOCK_KEYS.has(e.code)) e.preventDefault();
    if (held[e.code]) return;
    held[e.code] = true;
    if (e.code === 'KeyP' || e.code === 'Escape') { togglePause(); return; }
    if (e.code === 'KeyR') { startGame(); return; }
    if (!started || paused || over) return;
    const a = KEY_ACTION[e.code];
    if (!a) return;
    if (a === 'left' || a === 'right') beginHold(a, () => action(a));
    else if (a === 'rotateCCW') rotate(-1);
    else action(a);
  });

  document.addEventListener('keyup', e => {
    held[e.code] = false;
    const a = KEY_ACTION[e.code];
    if (a === 'left' || a === 'right') endHold(a);
    if (a === 'down') softDrop = false;
  });

  window.addEventListener('blur', () => {
    Object.keys(held).forEach(k => { held[k] = false; });
    endHold('left'); endHold('right'); endHold('touch-left'); endHold('touch-right');
    softDrop = false;
    if (started && !paused && !over) togglePause();
  });

  document.querySelectorAll('.tbtn').forEach(btn => {
    const name = btn.dataset.action;
    btn.addEventListener('pointerdown', e => {
      e.preventDefault();
      if (btn.setPointerCapture) btn.setPointerCapture(e.pointerId);
      btn.classList.add('pressed');
      if (!started) { startGame(); return; }
      if (paused || over) return;
      if (name === 'left' || name === 'right') beginHold('touch-' + name, () => action(name));
      else action(name);
    });
    const release = () => {
      btn.classList.remove('pressed');
      if (name === 'left' || name === 'right') endHold('touch-' + name);
      if (name === 'down') softDrop = false;
    };
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('pointerleave', release);
  });

  el('startBtn').addEventListener('click', startGame);
  el('restartBtn').addEventListener('click', startGame);
  el('againBtn').addEventListener('click', startGame);
  el('resumeBtn').addEventListener('click', togglePause);
  el('pauseBtn').addEventListener('click', togglePause);

  /* ========== 主循环 ========== */
  function loop(ts) {
    if (!lastTs) lastTs = ts;
    const dt = Math.min(ts - lastTs, 100);
    lastTs = ts;
    update(dt);
    draw();
    requestAnimationFrame(loop);
  }

  reset();
  requestAnimationFrame(loop);
})();
