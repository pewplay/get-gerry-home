/* Get Gerry Home — original PewPlay game, written from scratch.
   Gerry walks pitch-dark generated mazes with a star lantern: square sentries
   shoot on sight, spiky mines creep after him and explode, and every hit
   shrinks his light. Reach the checkered door to relight it and go deeper.
   Graphics and sounds are generated in code; no external assets or network.
   Zero-bar HUD, storybook night: mode top-left, lantern scoreboard
   top-centre, red fullscreen + pause/sound top-right (fullscreen also in
   the menu). Panels barely rounded, never pills. The dark maze fills the
   whole screen at any aspect; hold to walk, touch DASH button to dash. */
(function () {
  'use strict';

  var W = 960, H = 600, TILE = 48;   // W/H = visible world window, set by resize()
  var MODES = {
    gentle:  { label: 'Gentle',      lightMul: 1.22, hit: 14, sentryCd: 2.0, bullet: 300, mineSpeed: 82,  mult: 1,   retrySame: true },
    classic: { label: 'Classic',     lightMul: 1.0,  hit: 20, sentryCd: 1.6, bullet: 335, mineSpeed: 98,  mult: 1,   retrySame: false },
    swift:   { label: 'Swift ×1.5',  lightMul: 0.86, hit: 22, sentryCd: 1.3, bullet: 375, mineSpeed: 118, mult: 1.5, retrySame: false }
  };

  var $ = function (id) { return document.getElementById(id); };
  var canvas = $('game'), ctx = canvas.getContext('2d');
  var viewK = 1, viewOY = 0, dpr = 1;
  var showTouch = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  function resize() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    var w = window.innerWidth, h = window.innerHeight;
    if (!w || !h) return;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    /* the maze lives below the HUD signs; darkness fills the rest.
       Zoom keeps ~9.5 tiles on the short side at any aspect, so portrait
       and landscape phones both stay readable instead of letterboxed. */
    var sb = $('scoreboard');
    var hudTop = (sb && !sb.classList.contains('hidden'))
      ? sb.getBoundingClientRect().bottom + 10
      : (w <= 640 ? 140 : h <= 520 ? 84 : 104);
    var availH = Math.max(180, h - hudTop);
    viewK = Math.min(1.35, Math.min(w, availH) / (9.5 * TILE));
    W = w / viewK; H = availH / viewK; viewOY = hudTop;
  }
  window.addEventListener('resize', resize);
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function theme() { return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark'; }

  /* ---------- saves (prefixed) ---------- */
  var store = {
    get: function (k, d) { try { var v = localStorage.getItem('get-gerry-home:' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem('get-gerry-home:' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } }
  };
  var mode = MODES[store.get('mode', 'classic')] ? store.get('mode', 'classic') : 'classic';
  var muted = !!store.get('muted', false);
  var best = store.get('best', {});       // mode -> {level, score}
  var runs = store.get('runs', {});       // mode -> {level, score, seed, time}

  /* ---------- audio (WebAudio, from code) ---------- */
  var AC = null;
  function audio() {
    if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { AC = null; } }
    if (AC && AC.state === 'suspended') AC.resume();
    return AC;
  }
  function tone(freq, dur, type, vol, slideTo, delay) {
    if (muted) return;
    var ac = audio(); if (!ac) return;
    var t = ac.currentTime + (delay || 0);
    var o = ac.createOscillator(), g = ac.createGain();
    o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(30, slideTo), t + dur);
    g.gain.setValueAtTime(vol || 0.1, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(ac.destination);
    o.start(t); o.stop(t + dur + 0.02);
  }
  function sfx(name) {
    if (name === 'shoot') tone(920, 0.12, 'square', 0.045, 320);
    else if (name === 'aim') tone(1320, 0.07, 'triangle', 0.05);
    else if (name === 'hit') { tone(220, 0.25, 'sawtooth', 0.1, 90); tone(110, 0.3, 'sine', 0.12, 55); }
    else if (name === 'shieldHit') tone(740, 0.18, 'triangle', 0.1, 1180);
    else if (name === 'boom') { tone(140, 0.5, 'sawtooth', 0.14, 38); tone(70, 0.6, 'sine', 0.16, 32); }
    else if (name === 'beep') tone(1560, 0.06, 'square', 0.05);
    else if (name === 'pickup') { tone(784, 0.14, 'triangle', 0.1); tone(1175, 0.2, 'triangle', 0.1, null, 0.08); }
    else if (name === 'star') { tone(1319, 0.12, 'sine', 0.1); tone(1760, 0.18, 'sine', 0.09, null, 0.07); }
    else if (name === 'dash') tone(480, 0.16, 'sine', 0.07, 980);
    else if (name === 'clear') { [523, 659, 784, 1047].forEach(function (f, i) { tone(f, 0.24, 'triangle', 0.11, null, i * 0.1); }); }
    else if (name === 'lost') { [392, 330, 262, 196].forEach(function (f, i) { tone(f, 0.34, 'sine', 0.1, null, i * 0.16); }); }
    else if (name === 'click') tone(620, 0.06, 'triangle', 0.06);
  }

  /* ---------- helpers ---------- */
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function dist(x1, y1, x2, y2) { var dx = x2 - x1, dy = y2 - y1; return Math.sqrt(dx * dx + dy * dy); }
  function mulberry(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function fmtTime(s) {
    s = Math.floor(s);
    return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
  }

  /* ---------- state ---------- */
  var state = 'menu';   // menu | playing | paused | clear | panel
  var level = 1, score = 0, runSeed = 1, runTime = 0, levelTime = 0;
  var cols = 0, rows = 0, grid = [], visited = [];
  var startCell = { x: 1, y: 1 }, exitCell = { x: 1, y: 1 };
  var player = { x: 0, y: 0, vx: 0, vy: 0, face: 0, moving: false };
  var light = 100, shield = 0, mapTime = 0, invuln = 0, dashT = 0, dashCd = 0, dashDir = { x: 1, y: 0 };
  var sentries = [], mines = [], bullets = [], pickups = [], particles = [], floaters = [];
  var cam = { x: 0, y: 0 }, shake = 0, clearT = 0, lowWarned = false, elapsed = 0;
  var keys = {}, pointer = null, bannerTimer = 0;
  var panelAction = null;

  function M() { return MODES[mode]; }
  function cellCenter(c) { return { x: (c.x + 0.5) * TILE, y: (c.y + 0.5) * TILE }; }
  function isWall(cx, cy) {
    if (cx < 0 || cy < 0 || cx >= cols || cy >= rows) return true;
    return grid[cy][cx] === 1;
  }
  function collides(x, y, r) {
    var x0 = Math.floor((x - r) / TILE), x1 = Math.floor((x + r) / TILE);
    var y0 = Math.floor((y - r) / TILE), y1 = Math.floor((y + r) / TILE);
    for (var cy = y0; cy <= y1; cy++) for (var cx = x0; cx <= x1; cx++) {
      if (!isWall(cx, cy)) continue;
      var nx = clamp(x, cx * TILE, (cx + 1) * TILE);
      var ny = clamp(y, cy * TILE, (cy + 1) * TILE);
      if (dist(x, y, nx, ny) < r) return true;
    }
    return false;
  }
  function los(x1, y1, x2, y2) {
    var d = dist(x1, y1, x2, y2), steps = Math.max(1, Math.ceil(d / 8));
    for (var i = 1; i < steps; i++) {
      var t = i / steps;
      if (isWall(Math.floor((x1 + (x2 - x1) * t) / TILE), Math.floor((y1 + (y2 - y1) * t) / TILE))) return false;
    }
    return true;
  }
  function bfs(from) {
    var d = [], parent = [], q = [from], i;
    for (var y = 0; y < rows; y++) { d.push(new Array(cols).fill(-1)); parent.push(new Array(cols).fill(null)); }
    d[from.y][from.x] = 0;
    while (q.length) {
      var c = q.shift();
      var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      for (i = 0; i < 4; i++) {
        var nx = c.x + dirs[i][0], ny = c.y + dirs[i][1];
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows || grid[ny][nx] === 1 || d[ny][nx] !== -1) continue;
        d[ny][nx] = d[c.y][c.x] + 1;
        parent[ny][nx] = c;
        q.push({ x: nx, y: ny });
      }
    }
    return { d: d, parent: parent };
  }
  function pathTo(parent, to) {
    var path = [], c = to;
    while (c) { path.push(c); c = parent[c.y][c.x]; }
    return path.reverse();
  }

  /* ---------- maze generation (seeded, always solvable) ---------- */
  function genMaze(lv, seed) {
    cols = 13 + 2 * Math.min(lv - 1, 6);
    rows = 9 + 2 * Math.min(lv - 1, 4);
    var rng = mulberry(seed * 100003 + lv * 9176 + 77);
    grid = [];
    for (var y = 0; y < rows; y++) grid.push(new Array(cols).fill(1));
    var stack = [{ x: 1, y: 1 }];
    grid[1][1] = 0;
    while (stack.length) {
      var c = stack[stack.length - 1], opts = [];
      [[2, 0], [-2, 0], [0, 2], [0, -2]].forEach(function (dd) {
        var nx = c.x + dd[0], ny = c.y + dd[1];
        if (nx > 0 && ny > 0 && nx < cols - 1 && ny < rows - 1 && grid[ny][nx] === 1) opts.push({ x: nx, y: ny, wx: c.x + dd[0] / 2, wy: c.y + dd[1] / 2 });
      });
      if (!opts.length) { stack.pop(); continue; }
      var n = opts[Math.floor(rng() * opts.length)];
      grid[n.wy][n.wx] = 0; grid[n.y][n.x] = 0;
      stack.push({ x: n.x, y: n.y });
    }
    // braid: knock out some walls so there are loops to dodge through
    var braid = Math.floor(cols * rows * 0.055);
    for (var i = 0; i < braid; i++) {
      var bx = 1 + Math.floor(rng() * (cols - 2)), by = 1 + Math.floor(rng() * (rows - 2));
      if (grid[by][bx] === 1 && ((grid[by][bx - 1] === 0 && grid[by][bx + 1] === 0) || (grid[by - 1][bx] === 0 && grid[by + 1][bx] === 0))) grid[by][bx] = 0;
    }
    startCell = { x: 1, y: 1 };
    var res = bfs(startCell), bestD = -1;
    exitCell = { x: cols - 2, y: rows - 2 };
    for (y = 0; y < rows; y++) for (var x = 0; x < cols; x++) {
      if (res.d[y][x] > bestD) { bestD = res.d[y][x]; exitCell = { x: x, y: y }; }
    }
    visited = [];
    for (y = 0; y < rows; y++) visited.push(new Array(cols).fill(false));

    // placement: far from start, spaced apart
    var cells = [];
    for (y = 0; y < rows; y++) for (x = 0; x < cols; x++) {
      if (grid[y][x] === 0 && res.d[y][x] >= 6 && !(x === exitCell.x && y === exitCell.y)) cells.push({ x: x, y: y, d: res.d[y][x] });
    }
    for (i = cells.length - 1; i > 0; i--) { var j = Math.floor(rng() * (i + 1)), tmp = cells[i]; cells[i] = cells[j]; cells[j] = tmp; }
    var taken = [];
    function pick(minDist) {
      for (var k = 0; k < cells.length; k++) {
        var c2 = cells[k];
        if (c2.d < minDist) continue;
        var ok = true;
        for (var t = 0; t < taken.length; t++) if (Math.abs(taken[t].x - c2.x) + Math.abs(taken[t].y - c2.y) < 3) { ok = false; break; }
        if (ok) { taken.push(c2); return c2; }
      }
      return null;
    }
    sentries = []; mines = []; pickups = [];
    var nS = Math.min(lv, 7), nM = Math.min(1 + Math.floor(lv / 2), 6), c3, p;
    for (i = 0; i < nS; i++) { c3 = pick(7); if (c3) { p = cellCenter(c3); sentries.push({ x: p.x, y: p.y, cell: c3, state: 'idle', t: rng() * 0.8, burst: 0, alive: true, angle: 0 }); } }
    for (i = 0; i < nM; i++) { c3 = pick(6); if (c3) { p = cellCenter(c3); mines.push({ x: p.x, y: p.y, awake: false, fuse: -1, path: [], repath: 0, alive: true, chain: -1 }); } }
    [['shield', 6], ['map', 8], ['oil', 6], ['star', 5], ['star', 9], ['star', 12]].forEach(function (spec) {
      var c4 = pick(spec[1]);
      if (c4) { var pp = cellCenter(c4); pickups.push({ kind: spec[0], x: pp.x, y: pp.y, taken: false, phase: rng() * 6.28 }); }
    });
  }

  function saveRun() {
    runs[mode] = { level: level, score: score, seed: runSeed, time: Math.floor(runTime) };
    store.set('runs', runs);
  }
  function saveBest() {
    var b = best[mode] || { level: 0, score: 0 };
    b.level = Math.max(b.level, level);
    b.score = Math.max(b.score, score);
    best[mode] = b;
    store.set('best', best);
  }

  function setupLevel(lv, noSave) {
    level = lv;
    genMaze(lv, runSeed);
    var s = cellCenter(startCell);
    player.x = s.x; player.y = s.y; player.vx = 0; player.vy = 0; player.face = 0;
    light = 100; shield = 0; mapTime = 0; invuln = 0; dashT = 0; dashCd = 0;
    bullets = []; particles = []; floaters = []; levelTime = 0; lowWarned = false; shake = 0;
    visited[startCell.y][startCell.x] = true;
    updateCam(1);
    if (!noSave) { saveRun(); saveBest(); }
    updateHud();
  }

  function startRun(cont) {
    var saved = runs[mode];
    if (cont && saved) {
      runSeed = saved.seed; score = saved.score; runTime = saved.time || 0;
      setupLevel(saved.level);
    } else {
      runSeed = Math.floor(Math.random() * 1000000000) + 1;
      score = 0; runTime = 0;
      setupLevel(1);
    }
    $('start').classList.add('hidden');
    showHud(true);
    hidePanel();
    state = 'playing';
    banner('Maze ' + level + ' — find the checkered door!');
    announce('Maze ' + level + '. Find the checkered door before the lantern fades. The striped start tile is safe.');
    updateCam(1);
    updateHud();
  }

  /* ---------- HUD / banner / panel ---------- */
  function showHud(on) {
    $('hud-mode').classList.toggle('hidden', !on);
    $('scoreboard').classList.toggle('hidden', !on);
    $('btn-pause').classList.toggle('hidden', !on);
    $('btn-dash').classList.toggle('hidden', !(on && showTouch));
    if (!on) $('touch-ring').classList.add('hidden');
    resize();
  }
  function updateHud() {
    $('hud-mode-name').textContent = M().label;
    $('hud-mode-sub').textContent = 'Maze ' + level + ' · ' + fmtTime(runTime);
    $('stat-level').textContent = level;
    $('stat-score').textContent = score;
    var pct = Math.max(0, Math.round(light));
    $('stat-light').textContent = pct + '%';
    var fill = $('light-fill');
    fill.style.width = pct + '%';
    fill.className = pct <= 30 ? 'low' : '';
    fill.id = 'light-fill';
    $('btn-dash').classList.toggle('cooling', dashCd > 0);
  }
  function banner(text) {
    var b = $('banner');
    b.textContent = text;
    b.classList.add('show');
    bannerTimer = 1.6;
  }
  function announce(text) { $('live').textContent = text; }
  function showPanel(eyebrow, name, text, primary, action) {
    $('ov-title').textContent = eyebrow;
    $('ov-name').textContent = name;
    $('ov-text').textContent = text;
    $('ov-primary').textContent = primary;
    panelAction = action;
    $('overlay').classList.remove('hidden');
    $('ov-primary').focus();
  }
  function hidePanel() { $('overlay').classList.add('hidden'); }
  function toMenu() {
    state = 'menu';
    hidePanel();
    showHud(false);
    $('start').classList.remove('hidden');
    refreshStart();
  }
  function refreshStart() {
    document.querySelectorAll('[data-mode]').forEach(function (btn) {
      var on = btn.getAttribute('data-mode') === mode;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    var b = best[mode], saved = runs[mode];
    $('record').textContent = b && b.level > 0
      ? M().label + ' best: maze ' + b.level + ' · ' + b.score + ' points'
      : 'No ' + M().label + ' run yet — the dark is waiting.';
    var cb = $('btn-continue');
    if (saved && (saved.level > 1 || saved.score > 0)) {
      cb.textContent = 'Continue · maze ' + saved.level;
      cb.title = 'Continue the saved run: maze ' + saved.level + ', ' + saved.score + ' points';
      cb.classList.remove('hidden');
    } else cb.classList.add('hidden');
  }

  /* ---------- combat ---------- */
  function addScore(n, x, y, label) {
    var pts = Math.round(n * M().mult);
    score += pts;
    if (x !== undefined) floaters.push({ x: x, y: y, text: (label || '') + '+' + pts, t: 0 });
    updateHud();
  }
  function burst(x, y, color, n, speed) {
    if (reduced) n = Math.min(n, 6);
    for (var i = 0; i < n; i++) {
      var a = Math.random() * 6.283, s = speed * (0.3 + Math.random() * 0.7);
      particles.push({ x: x, y: y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, t: 0, life: 0.45 + Math.random() * 0.4, color: color, r: 2 + Math.random() * 3 });
    }
  }
  function onStartTile() {
    return Math.floor(player.x / TILE) === startCell.x && Math.floor(player.y / TILE) === startCell.y;
  }
  function hurt(fromX, fromY) {
    if (state !== 'playing' || invuln > 0 || onStartTile()) return;
    if (shield > 0) {
      shield = Math.max(0, shield - 2);
      invuln = 0.8;
      sfx('shieldHit');
      burst(player.x, player.y, '#39c2d7', 12, 160);
      floaters.push({ x: player.x, y: player.y - 26, text: 'Shield blocked it!', t: 0 });
      announce('The shield blocked the hit.');
      return;
    }
    light -= M().hit;
    invuln = 1.3;
    shake = reduced ? 0 : 7;
    var a = Math.atan2(player.y - fromY, player.x - fromX);
    player.x += Math.cos(a) * 14; player.y += Math.sin(a) * 14;
    if (collides(player.x, player.y, 14)) { player.x -= Math.cos(a) * 14; player.y -= Math.sin(a) * 14; }
    sfx('hit');
    burst(player.x, player.y, '#ffd166', 16, 200);
    announce('Hit! Lantern light down to ' + Math.max(0, Math.round(light)) + ' percent.');
    if (light <= 30 && !lowWarned && light > 0) { lowWarned = true; banner('The lantern is fading…'); }
    updateHud();
    if (light <= 0) lose();
  }
  function explode(mine) {
    mine.alive = false;
    sfx('boom');
    shake = Math.max(shake, reduced ? 0 : 9);
    burst(mine.x, mine.y, '#ff7a66', 30, 300);
    burst(mine.x, mine.y, '#ffd166', 18, 200);
    var R = TILE * 1.45;
    sentries.forEach(function (s) {
      if (s.alive && dist(mine.x, mine.y, s.x, s.y) < R + 16) {
        s.alive = false;
        burst(s.x, s.y, '#e5484d', 24, 260);
        addScore(75, s.x, s.y - 24, 'Sentry scrapped ');
        announce('A mine explosion scrapped a sentry. Bonus points.');
      }
    });
    mines.forEach(function (m2) {
      if (m2 !== mine && m2.alive && m2.chain < 0 && dist(mine.x, mine.y, m2.x, m2.y) < R) m2.chain = 0.18;
    });
    if (dist(mine.x, mine.y, player.x, player.y) < R) hurt(mine.x, mine.y);
  }
  function lose() {
    state = 'panel';
    saveBest();
    if (M().retrySame) saveRun();
    else { delete runs[mode]; store.set('runs', runs); }
    sfx('lost');
    var b = best[mode] || { level: level, score: score };
    showPanel(M().label + ' · maze ' + level, 'The light went out',
      'Gerry is lost in the dark on maze ' + level + ' with ' + score + ' points. Best: maze ' + b.level + ', ' + b.score + ' points.' +
      (M().retrySame ? ' Gentle mode lets him retry this same maze with a fresh lantern.' : ' He starts again from the first maze.'),
      M().retrySame ? 'Retry maze ' + level : 'Start again', 'retry');
    announce('The lantern went out on maze ' + level + '.');
  }
  function clearLevel() {
    state = 'clear';
    clearT = 1.5;
    var timeBonus = Math.max(0, Math.round(150 - levelTime * 2));
    var pts = 200 + Math.round(light) * 2 + timeBonus;
    addScore(pts, player.x, player.y - 34, 'Home! ');
    sfx('clear');
    burst(player.x, player.y, '#ffd166', 36, 260);
    banner('Maze ' + level + ' cleared!');
    announce('Maze ' + level + ' cleared. The lantern is relit for maze ' + (level + 1) + '.');
    saveBest();
  }

  /* ---------- update ---------- */
  function updateCam(snap) {
    var mw = cols * TILE, mh = rows * TILE;
    var tx = mw <= W ? (mw - W) / 2 : clamp(player.x - W / 2, 0, mw - W);
    var ty = mh <= H ? (mh - H) / 2 : clamp(player.y - H / 2, 0, mh - H);
    if (snap) { cam.x = tx; cam.y = ty; }
    else { cam.x += (tx - cam.x) * 0.16; cam.y += (ty - cam.y) * 0.16; }
  }
  function tryDash() {
    if (state !== 'playing' || dashCd > 0) return;
    var dx = 0, dy = 0;
    if (keys.left) dx -= 1; if (keys.right) dx += 1;
    if (keys.up) dy -= 1; if (keys.down) dy += 1;
    if (!dx && !dy && pointer) { dx = pointer.x - player.x; dy = pointer.y - player.y; }
    if (!dx && !dy) { dx = Math.cos(player.face); dy = Math.sin(player.face); }
    var len = Math.sqrt(dx * dx + dy * dy) || 1;
    dashDir = { x: dx / len, y: dy / len };
    dashT = 0.18; dashCd = 1.4;
    sfx('dash');
    updateHud();
  }
  function step(dt) {
    elapsed += dt;
    if (bannerTimer > 0) { bannerTimer -= dt; if (bannerTimer <= 0) $('banner').classList.remove('show'); }
    particles = particles.filter(function (p) { p.t += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 0.92; p.vy *= 0.92; return p.t < p.life; });
    floaters = floaters.filter(function (f) { f.t += dt; f.y -= 34 * dt; return f.t < 1.25; });
    if (state === 'clear') {
      clearT -= dt;
      if (clearT <= 0) {
        setupLevel(level + 1);
        state = 'playing';
        banner('Maze ' + level + ' — bigger and darker…');
      }
      return;
    }
    if (state !== 'playing') return;
    runTime += dt; levelTime += dt;
    if (shield > 0) shield -= dt;
    if (mapTime > 0) mapTime -= dt;
    if (invuln > 0) invuln -= dt;
    if (dashCd > 0) { dashCd -= dt; if (dashCd <= 0) updateHud(); }
    if (shake > 0) shake = Math.max(0, shake - dt * 26);

    /* movement */
    var dx = 0, dy = 0;
    if (keys.left) dx -= 1; if (keys.right) dx += 1;
    if (keys.up) dy -= 1; if (keys.down) dy += 1;
    var speed = 182;
    if (dx || dy) {
      var len = Math.sqrt(dx * dx + dy * dy); dx /= len; dy /= len;
    } else if (pointer) {
      var pd = dist(player.x, player.y, pointer.x, pointer.y);
      if (pd > 12) { dx = (pointer.x - player.x) / pd; dy = (pointer.y - player.y) / pd; speed = clamp(pd * 2.4, 90, 205); }
    }
    player.moving = !!(dx || dy) || dashT > 0;
    if (dx || dy) player.face = Math.atan2(dy, dx);
    if (dashT > 0) {
      dashT -= dt;
      dx = dashDir.x; dy = dashDir.y; speed = 405;
      player.face = Math.atan2(dy, dx);
      if (!reduced) particles.push({ x: player.x, y: player.y, vx: 0, vy: 0, t: 0, life: 0.3, color: '#39c2d7', r: 7 });
    }
    var nx = player.x + dx * speed * dt;
    if (!collides(nx, player.y, 14)) player.x = nx;
    var ny = player.y + dy * speed * dt;
    if (!collides(player.x, ny, 14)) player.y = ny;
    var pcx = Math.floor(player.x / TILE), pcy = Math.floor(player.y / TILE);
    if (pcx >= 0 && pcy >= 0 && pcx < cols && pcy < rows) visited[pcy][pcx] = true;
    updateCam(0);

    /* exit */
    var ec = cellCenter(exitCell);
    if (dist(player.x, player.y, ec.x, ec.y) < 27) { clearLevel(); return; }

    /* pickups */
    pickups.forEach(function (p) {
      if (p.taken || dist(player.x, player.y, p.x, p.y) > 30) return;
      p.taken = true;
      burst(p.x, p.y, '#ffd166', 14, 170);
      if (p.kind === 'shield') { shield = 10; sfx('pickup'); floaters.push({ x: p.x, y: p.y - 24, text: 'Shield 10s!', t: 0 }); announce('Shield picked up: ten seconds of protection.'); addScore(25); }
      else if (p.kind === 'map') { mapTime = 6; sfx('pickup'); floaters.push({ x: p.x, y: p.y - 24, text: 'Map revealed!', t: 0 }); announce('Map picked up: the maze and the way home are revealed for six seconds.'); addScore(25); }
      else if (p.kind === 'oil') { light = Math.min(100, light + 28); lowWarned = light <= 30; sfx('pickup'); floaters.push({ x: p.x, y: p.y - 24, text: 'Lantern +28%', t: 0 }); announce('Lantern oil: light back to ' + Math.round(light) + ' percent.'); addScore(25); }
      else { sfx('star'); addScore(50, p.x, p.y - 24, 'Star '); announce('Star collected.'); }
      updateHud();
    });

    var safe = onStartTile();
    /* sentries */
    sentries.forEach(function (s) {
      if (!s.alive) return;
      var d = dist(s.x, s.y, player.x, player.y);
      var sees = !safe && d < TILE * 5.4 && los(s.x, s.y, player.x, player.y);
      if (sees) s.angle = Math.atan2(player.y - s.y, player.x - s.x);
      if (s.state === 'idle') {
        s.t -= dt;
        if (sees && s.t <= 0) { s.state = 'aim'; s.t = 0.48; sfx('aim'); }
      } else if (s.state === 'aim') {
        s.t -= dt;
        if (!sees) { s.state = 'idle'; s.t = 0.25; }
        else if (s.t <= 0) { s.state = 'burst'; s.burst = 3; s.t = 0; }
      } else if (s.state === 'burst') {
        s.t -= dt;
        if (s.t <= 0 && s.burst > 0) {
          s.burst--; s.t = 0.17;
          var a = Math.atan2(player.y - s.y, player.x - s.x) + (Math.random() - 0.5) * 0.05;
          bullets.push({ x: s.x + Math.cos(a) * 22, y: s.y + Math.sin(a) * 22, vx: Math.cos(a) * M().bullet, vy: Math.sin(a) * M().bullet });
          sfx('shoot');
          if (s.burst === 0) { s.state = 'idle'; s.t = M().sentryCd; }
        }
      }
    });
    /* bullets */
    bullets = bullets.filter(function (b) {
      b.x += b.vx * dt; b.y += b.vy * dt;
      if (isWall(Math.floor(b.x / TILE), Math.floor(b.y / TILE))) { burst(b.x, b.y, '#ff7a66', 4, 90); return false; }
      if (dist(b.x, b.y, player.x, player.y) < 17) { hurt(b.x - b.vx * 0.05, b.y - b.vy * 0.05); return false; }
      return true;
    });
    /* mines */
    mines.forEach(function (m) {
      if (!m.alive) return;
      if (m.chain >= 0) { m.chain -= dt; if (m.chain < 0) explode(m); return; }
      var d = dist(m.x, m.y, player.x, player.y);
      if (!m.awake && !safe && d < TILE * 4.6 && los(m.x, m.y, player.x, player.y)) {
        m.awake = true; m.repath = 0;
        floaters.push({ x: m.x, y: m.y - 24, text: '!', t: 0 });
      }
      if (!m.awake) return;
      if (m.fuse >= 0) {
        var before = Math.ceil(m.fuse * 4);
        m.fuse -= dt;
        if (Math.ceil(m.fuse * 4) !== before && m.fuse > 0) sfx('beep');
        if (m.fuse < 0) explode(m);
        return;
      }
      if (d < TILE * 0.95) { m.fuse = 0.72; sfx('beep'); return; }
      m.repath -= dt;
      if (m.repath <= 0) {
        m.repath = 0.32;
        var from = { x: Math.floor(m.x / TILE), y: Math.floor(m.y / TILE) };
        var to = { x: pcx, y: pcy };
        var res = bfs(from);
        m.path = res.d[to.y][to.x] >= 0 ? pathTo(res.parent, to).slice(1) : [];
      }
      var target = m.path.length ? cellCenter(m.path[0]) : { x: player.x, y: player.y };
      if (m.path.length && dist(m.x, m.y, target.x, target.y) < 6) { m.path.shift(); target = m.path.length ? cellCenter(m.path[0]) : { x: player.x, y: player.y }; }
      var td = dist(m.x, m.y, target.x, target.y) || 1;
      var ms = (M().mineSpeed + Math.min(level, 8) * 3) * dt;
      m.x += (target.x - m.x) / td * ms;
      m.y += (target.y - m.y) / td * ms;
    });
    if (Math.floor(runTime * 2) !== Math.floor((runTime - dt) * 2)) updateHud();
  }

  /* ---------- drawing ---------- */
  function hash(x, y) { var n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return n - Math.floor(n); }
  function starPath(x, y, r, rot) {
    ctx.beginPath();
    for (var i = 0; i < 10; i++) {
      var rr = i % 2 ? r * 0.45 : r, a = rot + i * Math.PI / 5 - Math.PI / 2;
      var px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
  }
  function draw() {
    var lightTheme = theme() === 'light';
    var pal = lightTheme
      ? { bg: '#aebedd', floor: '#d7e0f2', floor2: '#cbd7ee', seen: '#fff0cf', wall: '#7d92bd', wallTop: '#9db1d4', dark: 'rgba(24,32,72,' }
      : { bg: '#0b0f26', floor: '#1a2044', floor2: '#171d3d', seen: '#2c3468', wall: '#39406e', wallTop: '#4a5390', dark: 'rgba(3,5,18,' };
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, window.innerWidth, window.innerHeight);
    if (!cols) return;
    ctx.translate(0, viewOY);
    ctx.scale(viewK, viewK);
    var shx = shake ? (Math.random() - 0.5) * shake : 0;
    var shy = shake ? (Math.random() - 0.5) * shake : 0;
    ctx.save();
    ctx.translate(-cam.x + shx, -cam.y + shy);
    var x0 = Math.max(0, Math.floor(cam.x / TILE)), x1 = Math.min(cols - 1, Math.ceil((cam.x + W) / TILE));
    var y0 = Math.max(0, Math.floor(cam.y / TILE)), y1 = Math.min(rows - 1, Math.ceil((cam.y + H) / TILE));
    var x, y;
    for (y = y0; y <= y1; y++) for (x = x0; x <= x1; x++) {
      var px = x * TILE, py = y * TILE;
      var outside = x < 0 || y < 0 || x >= cols || y >= rows;
      if (outside || grid[y][x] === 1) {
        ctx.fillStyle = pal.wall;
        ctx.fillRect(px, py, TILE, TILE);
        ctx.fillStyle = pal.wallTop;
        ctx.fillRect(px + 3, py + 3, TILE - 6, 9);
        ctx.fillStyle = 'rgba(0,0,0,.18)';
        if (hash(x, y) > 0.5) ctx.fillRect(px + 8, py + 26, 14, 4);
        else ctx.fillRect(px + 26, py + 32, 12, 4);
      } else {
        ctx.fillStyle = visited[y][x] ? pal.seen : ((x + y) % 2 ? pal.floor : pal.floor2);
        ctx.fillRect(px, py, TILE, TILE);
        ctx.fillStyle = lightTheme ? 'rgba(60,80,140,.25)' : 'rgba(160,175,255,.16)';
        if (hash(x * 3, y * 7) > 0.62) { ctx.beginPath(); ctx.arc(px + 10 + hash(x, y) * 28, py + 10 + hash(y, x) * 28, 2, 0, 6.283); ctx.fill(); }
      }
    }
    /* start tile: striped safe zone */
    var sc = cellCenter(startCell);
    ctx.save();
    ctx.beginPath(); ctx.rect(sc.x - 22, sc.y - 22, 44, 44); ctx.clip();
    for (var i = -3; i < 4; i++) {
      ctx.fillStyle = i % 2 ? '#2e9f8a' : '#f4f0e6';
      ctx.save(); ctx.translate(sc.x + i * 13, sc.y); ctx.rotate(0.7); ctx.fillRect(-6, -34, 12, 68); ctx.restore();
    }
    ctx.restore();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5; ctx.strokeRect(sc.x - 22, sc.y - 22, 44, 44);
    /* exit: checkered door with a little roof */
    var ec = cellCenter(exitCell);
    var pulse = reduced ? 0 : Math.sin(elapsed * 3) * 2;
    ctx.fillStyle = '#8a5a33';
    ctx.beginPath(); ctx.moveTo(ec.x - 26, ec.y - 16); ctx.lineTo(ec.x, ec.y - 34 - pulse); ctx.lineTo(ec.x + 26, ec.y - 16); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 3; ctx.stroke();
    for (var r = 0; r < 4; r++) for (var c = 0; c < 4; c++) {
      ctx.fillStyle = (r + c) % 2 ? '#10142e' : '#f4f0e6';
      ctx.fillRect(ec.x - 18 + c * 9, ec.y - 14 + r * 9, 9, 9);
    }
    ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 3; ctx.strokeRect(ec.x - 18, ec.y - 14, 36, 36);
    /* pickups */
    pickups.forEach(function (p) {
      if (p.taken) return;
      var bob = reduced ? 0 : Math.sin(elapsed * 2.6 + p.phase) * 3;
      var py2 = p.y + bob;
      ctx.save(); ctx.translate(p.x, py2);
      if (p.kind === 'shield') {
        ctx.strokeStyle = '#39c2d7'; ctx.lineWidth = 4;
        ctx.beginPath(); ctx.arc(0, 0, 13, 0, 6.283); ctx.stroke();
        ctx.fillStyle = '#39c2d7'; ctx.beginPath(); ctx.arc(0, 0, 5, 0, 6.283); ctx.fill();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 2;
        [[0, -19], [0, 19], [-19, 0], [19, 0]].forEach(function (d) { ctx.beginPath(); ctx.moveTo(d[0] * 0.75, d[1] * 0.75); ctx.lineTo(d[0], d[1]); ctx.stroke(); });
      } else if (p.kind === 'map') {
        ctx.rotate(0.785);
        ctx.fillStyle = '#f4e3c2'; ctx.fillRect(-13, -13, 26, 26);
        ctx.strokeStyle = '#8a5a33'; ctx.lineWidth = 2.5; ctx.strokeRect(-13, -13, 26, 26);
        ctx.rotate(-0.785);
        ctx.strokeStyle = '#e5484d'; ctx.lineWidth = 2.4; ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(-8, 8); ctx.lineTo(-2, -2); ctx.lineTo(5, 3); ctx.lineTo(9, -8); ctx.stroke(); ctx.setLineDash([]);
        starPath(10, -10, 6, 0); ctx.fillStyle = '#ffd166'; ctx.fill();
      } else if (p.kind === 'oil') {
        ctx.fillStyle = '#b07a3f';
        ctx.beginPath(); ctx.moveTo(-6, -12); ctx.lineTo(6, -12); ctx.lineTo(11, 4); ctx.quadraticCurveTo(11, 15, 0, 15); ctx.quadraticCurveTo(-11, 15, -11, 4); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
        ctx.fillStyle = '#ffd166';
        ctx.beginPath(); ctx.moveTo(0, -6); ctx.quadraticCurveTo(7, 3, 0, 9); ctx.quadraticCurveTo(-7, 3, 0, -6); ctx.fill();
      } else {
        starPath(0, 0, 15, reduced ? 0 : elapsed * 0.8);
        ctx.fillStyle = '#ffd166'; ctx.fill();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.2; ctx.stroke();
      }
      ctx.restore();
    });
    /* sentries */
    sentries.forEach(function (s) {
      if (!s.alive) return;
      if (s.state === 'aim') {
        ctx.strokeStyle = 'rgba(255,122,102,.85)'; ctx.lineWidth = 2.4; ctx.setLineDash([7, 6]);
        ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(player.x, player.y); ctx.stroke(); ctx.setLineDash([]);
      }
      ctx.save(); ctx.translate(s.x, s.y);
      ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.beginPath(); ctx.ellipse(0, 17, 17, 6, 0, 0, 6.283); ctx.fill();
      ctx.fillStyle = s.state === 'idle' && s.t > 0.4 ? '#b23a40' : '#e5484d';
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(-18, -18, 36, 36, 7); else ctx.rect(-18, -18, 36, 36);
      ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.stroke();
      ctx.save(); ctx.rotate(s.angle);
      ctx.fillStyle = '#10142e'; ctx.fillRect(12, -4, 15, 8);
      ctx.restore();
      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.moveTo(0, -11); ctx.lineTo(10, 7); ctx.lineTo(-10, 7); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#10142e'; ctx.beginPath(); ctx.arc(0, 1, 4, 0, 6.283); ctx.fill();
      if (s.state === 'aim') {
        ctx.fillStyle = '#ffd166'; ctx.font = '900 22px system-ui, sans-serif'; ctx.textAlign = 'center';
        ctx.fillText('!', 0, -26);
      }
      ctx.restore();
    });
    /* mines */
    mines.forEach(function (m) {
      if (!m.alive) return;
      ctx.save(); ctx.translate(m.x, m.y);
      ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.beginPath(); ctx.ellipse(0, 15, 15, 5, 0, 0, 6.283); ctx.fill();
      var blink = m.fuse >= 0 && Math.floor(elapsed * 10) % 2 === 0;
      ctx.fillStyle = blink ? '#f4f0e6' : '#3a6fd8';
      ctx.beginPath();
      for (var k = 0; k < 16; k++) {
        var rr = k % 2 ? 12 : 19, a = k * Math.PI / 8 + (m.awake && !reduced ? elapsed * 1.6 : 0);
        var vx = Math.cos(a) * rr, vy = Math.sin(a) * rr;
        if (k === 0) ctx.moveTo(vx, vy); else ctx.lineTo(vx, vy);
      }
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.4; ctx.stroke();
      ctx.strokeStyle = blink ? '#e5484d' : '#fff'; ctx.lineWidth = 4; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(-7, -7); ctx.lineTo(7, 7); ctx.moveTo(7, -7); ctx.lineTo(-7, 7); ctx.stroke();
      if (m.fuse >= 0) {
        ctx.strokeStyle = '#ff7a66'; ctx.lineWidth = 3.4;
        ctx.beginPath(); ctx.arc(0, 0, 26, -Math.PI / 2, -Math.PI / 2 + 6.283 * clamp(m.fuse / 0.72, 0, 1)); ctx.stroke();
      }
      ctx.restore();
    });
    /* bullets */
    bullets.forEach(function (b) {
      ctx.strokeStyle = 'rgba(255,122,102,.55)'; ctx.lineWidth = 4; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(b.x - b.vx * 0.045, b.y - b.vy * 0.045); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(b.x, b.y, 4.6, 0, 6.283); ctx.fill();
      ctx.strokeStyle = '#e5484d'; ctx.lineWidth = 2; ctx.stroke();
    });
    /* particles + floaters (under darkness: they belong to the lit world) */
    particles.forEach(function (p) {
      ctx.globalAlpha = 1 - p.t / p.life;
      ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.283); ctx.fill();
    });
    ctx.globalAlpha = 1;
    /* Gerry */
    var blinkOff = invuln > 0 && state === 'playing' && Math.floor(elapsed * 12) % 2 === 0;
    ctx.save(); ctx.translate(player.x, player.y);
    ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.beginPath(); ctx.ellipse(0, 15, 15, 6, 0, 0, 6.283); ctx.fill();
    if (!blinkOff) {
      var wag = player.moving && !reduced ? Math.sin(elapsed * 14) * 0.16 : 0;
      ctx.save(); ctx.rotate(player.face + Math.PI + wag);
      ctx.fillStyle = '#ff7a66';
      ctx.beginPath(); ctx.moveTo(6, -5); ctx.lineTo(30, 3); ctx.lineTo(7, 8); ctx.closePath(); ctx.fill();
      ctx.restore();
      ctx.fillStyle = '#2e9f8a';
      ctx.beginPath(); ctx.arc(0, 0, 16, 0, 6.283); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.stroke();
      ctx.fillStyle = '#ffd166'; ctx.beginPath(); ctx.arc(-6, 7, 3.4, 0, 6.283); ctx.fill();
      var ex = Math.cos(player.face) * 5, ey = Math.sin(player.face) * 5;
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(ex + 3, ey - 4, 6, 0, 6.283); ctx.fill();
      ctx.fillStyle = '#10142e'; ctx.beginPath(); ctx.arc(ex + 5, ey - 4, 3, 0, 6.283); ctx.fill();
      /* star lantern held toward facing */
      var lx = Math.cos(player.face) * 24, ly = Math.sin(player.face) * 24 + 6;
      ctx.strokeStyle = '#8a5a33'; ctx.lineWidth = 3; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(Math.cos(player.face) * 12, Math.sin(player.face) * 12 + 4); ctx.lineTo(lx, ly); ctx.stroke();
      starPath(lx, ly, 10, reduced ? 0 : elapsed * 1.4);
      ctx.fillStyle = '#ffd166'; ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.8; ctx.stroke();
    }
    if (shield > 0) {
      ctx.strokeStyle = 'rgba(57,194,215,.9)'; ctx.lineWidth = 3.4; ctx.setLineDash([9, 7]);
      ctx.lineDashOffset = reduced ? 0 : -elapsed * 30;
      ctx.beginPath(); ctx.arc(0, 0, 27, 0, 6.283); ctx.stroke(); ctx.setLineDash([]);
    }
    ctx.restore();
    ctx.restore();

    /* warm glow + darkness */
    var sx = player.x - cam.x + shx, sy = player.y - cam.y + shy;
    var flick = reduced ? 0 : Math.sin(elapsed * 11) * 4 + Math.sin(elapsed * 23 + 1.7) * 3;
    var radius = Math.max(46, (86 + light * 2.25) * M().lightMul + flick);
    var glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, radius);
    glow.addColorStop(0, 'rgba(255,209,102,.20)');
    glow.addColorStop(1, 'rgba(255,209,102,0)');
    ctx.fillStyle = glow; ctx.fillRect(0, -viewOY / viewK, W, H + viewOY / viewK);
    var alpha = mapTime > 0 ? 0.52 : (lightTheme ? 0.9 : 0.965);
    var dark = ctx.createRadialGradient(sx, sy, radius * 0.34, sx, sy, radius);
    dark.addColorStop(0, pal.dark + '0)');
    dark.addColorStop(0.72, pal.dark + (alpha * 0.55) + ')');
    dark.addColorStop(1, pal.dark + alpha + ')');
    ctx.fillStyle = dark; ctx.fillRect(0, -viewOY / viewK, W, H + viewOY / viewK);
    /* faint stars in the dark beyond the lantern */
    ctx.fillStyle = 'rgba(255,240,207,.5)';
    for (var st = 0; st < 46; st++) {
      var stx = hash(st * 7, 3) * W, sty = hash(5, st * 11) * H;
      if (dist(stx, sty, sx, sy) > radius * 1.15) { ctx.beginPath(); ctx.arc(stx, sty, 1.6, 0, 6.283); ctx.fill(); }
    }

    /* map reveal: dotted way home + exit beacon, drawn through the dark */
    if (mapTime > 0 && state !== 'menu') {
      var from = { x: Math.floor(player.x / TILE), y: Math.floor(player.y / TILE) };
      var res = bfs(from);
      if (res.d[exitCell.y][exitCell.x] >= 0) {
        var path = pathTo(res.parent, exitCell);
        ctx.fillStyle = '#ffd166';
        path.forEach(function (c, idx) {
          if (idx === 0) return;
          var cc = cellCenter(c);
          ctx.beginPath(); ctx.arc(cc.x - cam.x, cc.y - cam.y, 5, 0, 6.283); ctx.fill();
          ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.6; ctx.stroke();
        });
      }
      var exx = ec.x - cam.x, eyy = ec.y - cam.y;
      ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 3.4;
      ctx.beginPath(); ctx.arc(exx, eyy, 30 + (reduced ? 0 : Math.sin(elapsed * 5) * 4), 0, 6.283); ctx.stroke();
      starPath(exx, eyy - 44, 13, 0); ctx.fillStyle = '#ffd166'; ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
    }
    /* shield / map timers, labelled */
    ctx.font = '800 15px system-ui, sans-serif'; ctx.textAlign = 'left';
    var timers = [];
    if (shield > 0) timers.push(['#39c2d7', '◯ Shield ' + shield.toFixed(0) + 's']);
    if (mapTime > 0) timers.push(['#ffd166', '◆ Map ' + mapTime.toFixed(0) + 's']);
    timers.forEach(function (t, i) {
      var ty = H - 18 - (timers.length - 1 - i) * 34;
      ctx.fillStyle = 'rgba(10,14,40,.62)';
      if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(14, ty - 20, 132, 28, 5); ctx.fill(); }
      else ctx.fillRect(14, ty - 20, 132, 28);
      ctx.fillStyle = t[0]; ctx.fillText(t[1], 24, ty);
    });
    /* floaters above darkness so feedback is readable */
    ctx.font = '900 19px system-ui, sans-serif'; ctx.textAlign = 'center';
    floaters.forEach(function (f) {
      ctx.globalAlpha = 1 - f.t / 1.25;
      ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(10,14,40,.85)';
      var fx = f.x - cam.x, fy = f.y - cam.y;
      ctx.strokeText(f.text, fx, fy);
      ctx.fillStyle = '#fff'; ctx.fillText(f.text, fx, fy);
    });
    ctx.globalAlpha = 1;
  }

  /* ---------- main loop (fixed step) ---------- */
  var last = 0, acc = 0;
  function frame(ts) {
    requestAnimationFrame(frame);
    if (!last) last = ts;
    var dt = Math.min(0.1, (ts - last) / 1000);
    last = ts;
    if (state === 'playing' || state === 'clear') {
      acc += dt;
      var h = 1 / 120, guard = 0;
      while (acc >= h && guard < 16) { step(h); acc -= h; guard++; }
      if (guard >= 16) acc = 0;
    } else {
      elapsed += dt;
      if (bannerTimer > 0) { bannerTimer -= dt; if (bannerTimer <= 0) $('banner').classList.remove('show'); }
    }
    draw();
  }

  /* ---------- input ---------- */
  var KEYMAP = {
    ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right',
    ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down'
  };
  function pauseGame() {
    if (state !== 'playing') return;
    state = 'paused';
    showPanel('Paused', 'Maze ' + level, 'Lantern at ' + Math.round(light) + '%, score ' + score + '. The dark waits for no one — well, except now.', 'Resume', 'resume');
  }
  document.addEventListener('keydown', function (e) {
    if (KEYMAP[e.code]) { keys[KEYMAP[e.code]] = true; e.preventDefault(); }
    else if (e.code === 'Space' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      if (state === 'playing') { tryDash(); e.preventDefault(); }
    } else if (e.code === 'Escape' || e.code === 'KeyP') {
      if (e.code === 'Escape' && fsElement()) return; // Esc leaves fullscreen, no pause
      if (state === 'playing') pauseGame();
      else if (state === 'paused') { hidePanel(); state = 'playing'; }
    } else if (e.code === 'KeyM') toggleMute();
    else if (e.code === 'Enter' && state === 'menu') startRun(false);
  });
  document.addEventListener('keyup', function (e) {
    if (KEYMAP[e.code]) keys[KEYMAP[e.code]] = false;
  });
  function pointerWorld(e) {
    return {
      x: e.clientX / viewK + cam.x,
      y: (e.clientY - viewOY) / viewK + cam.y
    };
  }
  var walkId = null;
  function moveRing(e) {
    var ring = $('touch-ring');
    ring.style.left = e.clientX + 'px';
    ring.style.top = e.clientY + 'px';
  }
  canvas.addEventListener('pointerdown', function (e) {
    if (state !== 'playing') return;
    if (e.pointerType === 'touch' && !showTouch) { showTouch = true; $('btn-dash').classList.remove('hidden'); }
    walkId = e.pointerId;
    pointer = pointerWorld(e);
    if (e.pointerType === 'touch') { moveRing(e); $('touch-ring').classList.remove('hidden'); }
    canvas.setPointerCapture && e.pointerId !== undefined && canvas.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  canvas.addEventListener('pointermove', function (e) {
    if (pointer && e.pointerId === walkId) {
      pointer = pointerWorld(e);
      if (e.pointerType === 'touch') moveRing(e);
    }
  });
  ['pointerup', 'pointercancel'].forEach(function (ev) {
    canvas.addEventListener(ev, function (e) {
      if (e.pointerId === walkId) { pointer = null; walkId = null; $('touch-ring').classList.add('hidden'); }
    });
  });
  canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  var dashBtn = $('btn-dash');
  dashBtn.addEventListener('pointerdown', function (e) {
    e.preventDefault(); e.stopPropagation();
    dashBtn.classList.add('on'); tryDash();
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
    dashBtn.addEventListener(ev, function () { dashBtn.classList.remove('on'); });
  });
  document.addEventListener('visibilitychange', function () { if (document.hidden) pauseGame(); });

  function toggleMute() {
    muted = !muted;
    store.set('muted', muted);
    var b = $('btn-sound');
    b.setAttribute('aria-pressed', muted ? 'false' : 'true');
    b.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
    if (!muted) sfx('click');
  }
  $('btn-sound').addEventListener('click', function (e) { toggleMute(); e.currentTarget.blur(); });
  $('btn-pause').addEventListener('click', function (e) {
    if (state === 'playing') pauseGame();
    else if (state === 'paused') { hidePanel(); state = 'playing'; }
    e.currentTarget.blur();
  });
  /* fullscreen: red button in-game, also in the menu. iPhone Safari has no
     element fullscreen: button hidden. A refused request hides it too. */
  var btnFs = $('btn-fullscreen');
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); resize(); }
  if (!fsSupported()) btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  btnFs.addEventListener('click', function () {
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { btnFs.classList.add('hidden'); });
    } catch (err) { btnFs.classList.add('hidden'); }
    btnFs.blur();
  });
  [btnFs, $('btn-pause'), $('btn-sound')].forEach(function (b) {
    b.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
  });
  document.querySelectorAll('[data-mode]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      mode = btn.getAttribute('data-mode');
      store.set('mode', mode);
      sfx('click');
      refreshStart();
    });
  });
  $('btn-play').addEventListener('click', function () { audio(); sfx('click'); startRun(false); });
  $('btn-continue').addEventListener('click', function () { audio(); sfx('click'); startRun(true); });
  $('ov-primary').addEventListener('click', function () {
    sfx('click');
    if (panelAction === 'resume') { hidePanel(); state = 'playing'; }
    else if (panelAction === 'retry') {
      hidePanel();
      if (M().retrySame) { setupLevel(level); state = 'playing'; banner('Maze ' + level + ' — fresh lantern!'); }
      else { score = 0; runTime = 0; runSeed = Math.floor(Math.random() * 1000000000) + 1; setupLevel(1); state = 'playing'; banner('Maze 1 — find the checkered door!'); }
      updateHud();
    }
  });
  $('ov-secondary').addEventListener('click', function () { sfx('click'); toMenu(); });

  /* ---------- arrange / debug API (screenshots + headless tests) ---------- */
  function arrange(kind) {
    runSeed = 424242; score = kind === 'lost' ? 1230 : 640; runTime = 95;
    $('start').classList.add('hidden');
    showHud(true);
    hidePanel();
    setupLevel(kind === 'lost' ? 4 : 3);
    state = 'playing';
    bannerTimer = 0; $('banner').classList.remove('show');
    // stand Gerry in sight of a sentry, mid-maze so the light circle frames both
    var s = null, bestCell = null, bestScore = 1e9;
    sentries.forEach(function (cand) {
      for (var y = 2; y < rows - 2; y++) for (var x = 2; x < cols - 2; x++) {
        if (grid[y][x] !== 0 || (x === startCell.x && y === startCell.y)) continue;
        var c = cellCenter({ x: x, y: y });
        var d = dist(c.x, c.y, cand.x, cand.y);
        if (d < TILE * 2.8 || d > TILE * 4.0) continue;
        if (!los(c.x, c.y, cand.x, cand.y)) continue;
        var centrality = Math.abs(x - cols / 2) + Math.abs(y - rows / 2);
        var sc2 = Math.abs(d - TILE * 3.4) + centrality * 14;
        if (sc2 < bestScore) { bestScore = sc2; bestCell = c; s = cand; }
      }
    });
    if (s && bestCell) {
      player.x = bestCell.x; player.y = bestCell.y;
      player.face = Math.atan2(s.y - player.y, s.x - player.x);
      s.state = 'aim'; s.t = 10; s.angle = Math.atan2(player.y - s.y, player.x - s.x);
      if (mines[0]) {
        var placed = false;
        for (var yy = 1; yy < rows - 1 && !placed; yy++) for (var xx = 1; xx < cols - 1 && !placed; xx++) {
          if (grid[yy][xx] !== 0) continue;
          var cc = cellCenter({ x: xx, y: yy });
          var dd = dist(cc.x, cc.y, player.x, player.y);
          if (dd > TILE * 2.0 && dd < TILE * 2.9 && los(cc.x, cc.y, player.x, player.y)) {
            mines[0].x = cc.x; mines[0].y = cc.y; mines[0].awake = false; placed = true;
          }
        }
      }
    }
    light = 78; shield = 7; invuln = 30;
    visited[Math.floor(player.y / TILE)][Math.floor(player.x / TILE)] = true;
    updateCam(1);
    if (kind === 'map') { mapTime = 30; light = 88; shield = 0; }
    if (kind === 'lowlight') { light = 10; invuln = 0; shield = 0; if (s) { s.state = 'idle'; s.t = 0; } }
    if (kind === 'mineboom' && s && mines[0]) {
      mines[0].x = s.x + TILE * 0.8; mines[0].y = s.y;
      mines[0].awake = true; mines[0].fuse = 0.12;
      invuln = 0; shield = 0;
    }
    if (kind === 'pickup') {
      // shield pickup one tile east of a floor cell Gerry stands on
      outer:
      for (var py = 1; py < rows - 1; py++) for (var px = 1; px < cols - 2; px++) {
        if (grid[py][px] === 0 && grid[py][px + 1] === 0 && grid[py][px + 2] === 0) {
          var pc = cellCenter({ x: px, y: py });
          player.x = pc.x; player.y = pc.y; player.face = 0;
          pickups = [{ kind: 'shield', x: pc.x + TILE, y: pc.y, taken: false, phase: 0 }];
          sentries = []; mines = [];
          break outer;
        }
      }
      light = 90; shield = 0; invuln = 0;
      updateCam(1);
    }
    if (kind === 'lost') { light = 0; lose(); }
    updateHud();
    draw();
  }
  window.GetGerryHome = {
    arrange: arrange,
    state: function () {
      return {
        state: state, mode: mode, level: level, score: score,
        light: Math.round(light), shield: Math.round(shield * 10) / 10,
        mapTime: Math.round(mapTime * 10) / 10, dashCd: Math.round(dashCd * 100) / 100,
        player: { x: Math.round(player.x), y: Math.round(player.y) },
        exit: cellCenter(exitCell), start: cellCenter(startCell),
        cols: cols, rows: rows,
        grid: grid.map(function (row) { return row.join(''); }),
        sentriesAlive: sentries.filter(function (s) { return s.alive; }).length,
        minesAlive: mines.filter(function (m) { return m.alive; }).length,
        pickupsLeft: pickups.filter(function (p) { return !p.taken; }).length,
        best: best[mode] || null
      };
    }
  };

  /* ---------- boot: a quiet maze behind the start screen ---------- */
  runSeed = 424242;
  setupLevel(3, true);
  state = 'menu';
  var s0 = sentries[0];
  if (s0) { player.x = s0.x - TILE * 3; player.y = s0.y; if (collides(player.x, player.y, 14)) { var sc3 = cellCenter(startCell); player.x = sc3.x; player.y = sc3.y; } }
  light = 82;
  updateCam(1);
  if (muted) { $('btn-sound').setAttribute('aria-pressed', 'false'); $('btn-sound').setAttribute('aria-label', 'Sound off'); }
  refreshStart();
  updateHud();
  resize();
  updateCam(1);
  requestAnimationFrame(frame);
})();
