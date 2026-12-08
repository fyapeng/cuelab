import { TABLES, DEFAULT_PHYS, NOISE_LEVELS, LEVEL_ORDER, G } from './physics/presets.js';
import { buildTable } from './physics/table.js';
import { simulate } from './physics/sim.js';
import { strike, MISCUE_LIMIT } from './physics/cue.js';
import { perturbShot, makeRng } from './physics/noise.js';
import { railLines } from './physics/solver.js';
import { AI_STYLES, cueSpeedFor } from './game/ai.js';
import {
  createGame, evaluateShot, applyOutcome, ballOn, onDescription, aiContext, pointsRemaining,
  snookerStatus, concedeFrame, passTurnBack,
  respotColor, respotEight, respotNine, inRegion, clampToRegion, defaultCueSpot, GROUP_NAME,
} from './game/rules.js';
import { LAYOUTS, newObjectBall, respotCue, snookerSpots } from './layouts.js';
import McWorker from './mc-worker.js?worker';
import { Scene3D } from './scene3d/index.js';
import { createSoundEngine } from './scene3d/audio.js';

const $ = (id) => document.getElementById(id);
const DEG = 180 / Math.PI;
const MC_N = 120;
const FINE_HIT_PER_PX = 0.002;

const V_MIN = 0.25, V_NORMAL = 4.2, V_BREAK = 10.5, V_EXP = 2.4;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const posToSpeed = (pos) => V_MIN + (speedLimit() - V_MIN) * (pos / 1000) ** V_EXP;
const speedToPos = (speed) => 1000 * ((clamp(speed, V_MIN, speedLimit()) - V_MIN) / (speedLimit() - V_MIN)) ** (1 / V_EXP);
const SPEED_CLASSES = [[0.7, '推球'], [1.3, '轻'], [2.4, '中'], [4, '中重'], [6.5, '重'], [Infinity, '开球']];
const speedClass = (v) => SPEED_CLASSES.find(([lim]) => v < lim)[1];
const CLOTH_MU = {
  eight: { slow: 0.016, std: 0.012, fast: 0.0095 },
  snooker: { slow: 0.0135, std: 0.010, fast: 0.008 },
  pool: { slow: 0.015, std: 0.011, fast: 0.0085 },
};

const S = {
  mode: 'practice',
  tab: 'detail',
  drawerOpen: false,
  cameraMode: 'fp',
  practiceAid: 'basic',
  tableKey: 'eight',
  table: null,
  phys: null,
  cloth: 'std',
  layoutKey: 'position',
  balls: [],
  aim: 0,
  precision: false,
  side: 0,
  height: 0,
  ballSpeed: 1.4,
  powerRange: 'normal',
  elev: 0,
  noiseKey: 'amateur',
  pred: null,
  comparison: null,
  info: null,
  predMs: 0,
  mc: null,
  mcId: 0,
  win: null,
  solve: null,
  solveId: 0,
  guide: null,
  anim: null,
  playback: 1,
  history: [],
  drag: null,
  hoverBall: -1,
  message: '',
  opts: { allPaths: false, ghost: true, window: true, landing: 'region' },
  game: null,
  match: { opp: 'cpu-club', aid: 'basic', humanNoise: 'off', style: 'balanced', styleB: 'balanced', prefer147: false, raceTo: 1 },
  series: { raceTo: 1, wins: [0, 0], frameNo: 1, breaker: 0 },
  calledPocket: -1,
  calledPocketManual: false,
  aiCalledPocket: -1,
  cpu: { id: 0, busy: false },
};

const viewport = $('viewport3d');
const scene3d = new Scene3D(viewport);
const sound = createSoundEngine();

const fullBall = (b) => ({ vx: 0, vy: 0, wx: 0, wy: 0, wz: 0, on: true, ...b });
const shot = () => ({ aim: S.aim, speed: cueSpeedFor(S.ballSpeed, S.table, S.phys), side: S.side, height: S.height, elev: S.elev });
const snapshot = () => S.balls.map((b) => ({ ...b }));
const inMatch = () => S.mode === 'match' && S.game;
const isCpuTurn = () => inMatch() && !S.game.over && S.game.players[S.game.turn].cpu;
const aid = () => (inMatch() ? S.match.aid : S.practiceAid);
const canAct = () => !S.anim && !(inMatch() && (S.game.over || isCpuTurn() || S.cpu.busy));
const breakPower = () => (inMatch() ? !!S.game.breakShot : S.powerRange === 'break');
const speedLimit = () => (breakPower() ? V_BREAK : V_NORMAL);

function pushHistory() {
  S.history.push(snapshot());
  if (S.history.length > 50) S.history.shift();
}

function activeCameraMode() {
  if (S.cameraMode === 'fp' && (S.anim || isCpuTurn())) return 'follow';
  return S.cameraMode;
}

function syncSceneAids() {
  scene3d.syncAids({
    table: S.table,
    balls: S.balls,
    aim: S.aim,
    pred: S.anim ? S.anim.res : S.pred,
    aidLevel: aid(),
    opts: S.opts,
    hoverBall: S.hoverBall,
    canDragHover: S.hoverBall >= 0 && canDrag(S.hoverBall),
    ballInHand: inMatch() && S.game.ballInHand && !isCpuTurn() && !S.game.over ? S.game.ballInHand : null,
    isAnim: !!S.anim,
    animT: S.anim?.t ?? 0,
    win: S.win,
    mc: S.mc,
    tab: S.tab,
    landingEllipse: landingEllipse(),
    guide: S.guide && S.guide.sig === ballsSig() ? S.guide : null,
    comparison: comparisonForSetup(),
    calledPocket: isHumanOnEight() ? S.calledPocket : -1,
  });
}

// ---------------- 球台 / 摆球 ----------------

function setTable(key) {
  S.tableKey = key;
  S.ballSpeed = Math.min(S.ballSpeed, speedLimit());
  document.querySelectorAll('#tableSeg button').forEach((b) => b.classList.toggle('on', b.dataset.table === key));
  S.table = buildTable(TABLES[key]);
  S.phys = { ...DEFAULT_PHYS[key], mu_r: CLOTH_MU[key][S.cloth] };
  S.pred = null;
  S.mc = null;
  S.win = null;
  S.balls = [];
  scene3d.setTable(S.table);

  const sel = $('layoutSel');
  sel.innerHTML = '';
  for (const [k, l] of Object.entries(LAYOUTS[key])) {
    const o = document.createElement('option');
    o.value = k;
    o.textContent = l.name;
    sel.appendChild(o);
  }
  const cpSel = $('calledPocketSel');
  cpSel.innerHTML = '';
  S.table.pockets.forEach((p, idx) => {
    const o = document.createElement('option');
    o.value = idx;
    o.textContent = p.name;
    cpSel.appendChild(o);
  });
  S.calledPocket = 0;
  S.calledPocketManual = false;
  buildParamPanel();
  renderRulesText();
  const preferred = 'position' in LAYOUTS[key] ? 'position' : Object.keys(LAYOUTS[key])[0];
  setLayout(preferred);
  scene3d.cameraRig.snap({ table: S.table, cue: S.balls[0], aim: S.aim });
}

function setLayout(key) {
  S.layoutKey = key;
  S.comparison = null;
  $('layoutSel').value = key;
  S.balls = LAYOUTS[S.tableKey][key].make(S.table).map(fullBall);
  S.history = [];
  S.anim = null;
  const cue = S.balls[0], obj = S.balls[1];
  if (obj) S.aim = Math.atan2(obj.y - cue.y, obj.x - cue.x);
  S.precision = false;
  updateAimOut();
  S.message = '';
  S.guide = null;
  S.solve = null;
  renderSolve();
  predict();
  scene3d.cameraRig.snap({ table: S.table, cue: S.balls[0], aim: S.aim });
}

let predPending = false;
function schedulePredict() {
  if (predPending) return;
  predPending = true;
  requestAnimationFrame(() => {
    predPending = false;
    predict();
  });
}

function isHumanOnEight() {
  if (!inMatch() || S.game.over || isCpuTurn() || S.game.kind !== 'eight' || S.game.breakShot) return false;
  const on = ballOn(S.game, S.balls);
  return on.length === 1 && S.balls[on[0]]?.num === 8;
}

function syncCalledPocket() {
  const show = isHumanOnEight() && !S.anim;
  $('calledPocketWrap').hidden = !show;
  if (!show) return;
  if (!S.calledPocketManual && S.pred) {
    const fh = S.pred.firstHit;
    if (fh && S.balls[fh.obj]?.num === 8 && !S.pred.balls[fh.obj].on) {
      S.calledPocket = S.pred.balls[fh.obj].pocket;
    }
  }
  if (S.calledPocket < 0 || S.calledPocket >= S.table.pockets.length) S.calledPocket = 0;
  $('calledPocketSel').value = String(S.calledPocket);
}

function predict() {
  if (S.anim || !S.balls.length) return;
  const t0 = performance.now();
  const { ball, info } = strike(S.balls[0], S.table, S.phys, shot());
  S.info = info;
  S.pred = simulate([ball, ...S.balls.slice(1)], S.table, S.phys, { record: true });
  S.predMs = performance.now() - t0;
  syncCalledPocket();
  refreshTargetSel();
  renderHitInfo();
  renderResult();
  requestMC();
  renderHUD();
  syncSceneAids();
}

// ---------------- 后台计算 ----------------

const mcWorker = new McWorker();
const solveWorker = new McWorker();
const aiWorker = new McWorker();
for (const w of [mcWorker, solveWorker, aiWorker]) {
  w.onerror = (e) => console.error('worker error', e.message, e.filename, e.lineno);
}
mcWorker.onmessage = (e) => {
  const d = e.data;
  if (d.id !== S.mcId) return;
  if (d.kind === 'window') S.win = d.win;
  else S.mc = d;
  renderMC();
  renderHUD();
  syncSceneAids();
};
solveWorker.onmessage = (e) => {
  const d = e.data;
  if (!S.solve || d.id !== S.solve.id) return;
  Object.assign(S.solve, { sols: d.sols, done: d.done, progress: d.progress });
  renderSolve();
};
aiWorker.onmessage = (e) => {
  if (e.data.id !== S.cpu.id || !inMatch()) return;
  executeCpuPlan(e.data.plan);
};

const ballsSig = () => S.balls.map((b) => b.x.toFixed(4) + ',' + b.y.toFixed(4)).join(';');
const setupSig = () => S.balls.map(({ id, x, y }) => `${id}:${x},${y}`).join(';');
const shotSig = () => [S.ballSpeed, S.side, S.height, S.elev].map((v) => v.toFixed(3)).join(',');

let mcTimer = 0;
function requestMC() {
  clearTimeout(mcTimer);
  const id = ++S.mcId;
  const fh = S.pred?.firstHit;
  S.win = null;
  S.mc = null;
  if (!fh || aid() !== 'full' || isCpuTurn()) { renderMC(); return; }
  const cue = S.balls[0];
  const tb = S.pred.balls[fh.obj];
  const N = S.drawerOpen && S.tab === 'tol' && S.noiseKey !== 'off' ? MC_N : 0;
  S.mc = N ? { id, samples: [], done: false, N } : null;
  renderMC();
  mcTimer = setTimeout(() => {
    mcWorker.postMessage({
      kind: 'mc', id, tableKey: S.tableKey, balls: S.balls, phys: S.phys, shot: shot(),
      noise: NOISE_LEVELS[S.noiseKey] ?? NOISE_LEVELS.amateur, N,
      windowTracks: S.drawerOpen && S.tab === 'tol' && S.opts.window,
      targetIndex: fh.obj, pocket: tb.on ? -1 : tb.pocket,
      contactDist: Math.hypot(fh.cueX - cue.x, fh.cueY - cue.y),
    });
  }, 90);
}

function startSolve(mode) {
  const ti = +$('targetSel').value;
  if (!(ti > 0)) return;
  const id = ++S.solveId;
  S.solve = { id, mode, ti, sols: [], done: false, progress: [0, 0], sig: ballsSig(), shotSig: shotSig() };
  S.guide = null;
  renderSolve();
  solveWorker.postMessage({ kind: 'solve', id, mode, tableKey: S.tableKey, balls: S.balls, phys: S.phys, shot: shot(), targetIndex: ti });
  syncSceneAids();
}

const sortedSols = () => (S.solve ? S.solve.sols.slice().sort((a, b) => b.width - a.width) : []);

function selectSolution(i) {
  const sol = sortedSols()[i];
  if (!sol || !canAct()) return;
  S.aim = sol.aim;
  S.precision = false;
  S.guide = { ...sol, ti: S.solve.ti, sig: ballsSig(), idx: i };
  syncControls();
  schedulePredict();
  renderSolve();
}

function refreshTargetSel() {
  const sel = $('targetSel');
  const prevId = S.balls[+sel.value]?.id;
  const fh = S.pred?.firstHit;
  sel.innerHTML = '';
  S.balls.forEach((b, i) => {
    if (i === 0) return;
    const o = document.createElement('option');
    o.value = i;
    o.textContent = b.name;
    sel.appendChild(o);
  });
  const keep = S.balls.findIndex((b) => b.id === prevId);
  if (keep > 0) sel.value = keep;
  else if (fh) sel.value = fh.obj;
}

// ---------------- 击球与 3D 动画 ----------------

function shoot() {
  if (!canAct()) return;
  sound.unlock();
  let s = shot();
  let noisy = false;
  const nk = inMatch() ? S.match.humanNoise : $('shootNoise').checked ? S.noiseKey : 'off';
  if (nk !== 'off') {
    s = perturbShot(s, NOISE_LEVELS[nk], S.table.R, makeRng((Math.random() * 2 ** 32) >>> 0));
    noisy = true;
  }
  shootWith(s, noisy);
}

function shootWith(s, noisy) {
  S.precision = false;
  if (inMatch() && S.game.pendingFoulChoice) S.game.pendingFoulChoice = false;
  const { ball, info } = strike(S.balls[0], S.table, S.phys, s);
  const res = simulate([ball, ...S.balls.slice(1)], S.table, S.phys, { record: true, recordEvery: 1 / 240 });
  if (!inMatch()) pushHistory();

  sound.cueStrike(S.ballSpeed, info.miscue);
  const pb = Math.max(0.06, (speedToPos(S.ballSpeed) / 1000) * 0.22);
  scene3d.triggerStrikeAnim(pb, 95);
  scene3d.prepareShot(res);

  S.anim = { res, start: performance.now(), noisy, t: 0, evIdx: 0 };
  S.message = '';
  S.guide = null;
  renderHUD();
  syncSceneAids();
}

function stepAnimation(now) {
  const a = S.anim;
  if (!a) return;
  const simT = ((now - a.start) / 1000) * S.playback;
  a.t = simT;

  while (a.evIdx < a.res.events.length && a.res.events[a.evIdx].t <= simT) {
    const ev = a.res.events[a.evIdx++];
    if (ev.type === 'ball') sound.ballHit(ev.speed);
    else if (ev.type === 'cushion' || ev.type === 'jaw') sound.cushionHit(ev.speed);
    else if (ev.type === 'pocket') sound.pocketDrop();
  }

  const hasPocketTail = a.res.events.some((ev) => ev.type === 'pocket');
  const finishAt = a.res.duration + (hasPocketTail ? 0.36 : 0.02);
  if (simT >= finishAt) {
    if (inMatch()) finishMatchShot(a);
    else finishPracticeShot(a);
  }
}

function finishPracticeShot(a) {
  const res = a.res;
  const potted = res.balls.filter((b, k) => k > 0 && !b.on);
  const cue = res.balls[0];
  const parts = [];
  parts.push(potted.length ? '进袋：' + potted.map((b) => `${b.name}（${S.table.pockets[b.pocket].name}）`).join('、') : '没有球进袋');
  if (!cue.on) parts.push('母球落袋，已放回');
  if (!res.firstHit) parts.push('母球没有碰到目标球');
  if (a.noisy) parts.push('本杆含随机出杆误差');
  S.message = '上一杆：' + parts.join(' · ');
  S.balls = res.balls.filter((b, k) => k === 0 || b.on).map((b) => ({ ...b, vx: 0, vy: 0, wx: 0, wy: 0, wz: 0 }));
  if (!cue.on) {
    const [x, y] = respotCue(S.tableKey, S.table, S.balls);
    S.balls[0] = { ...S.balls[0], x, y, on: true, pocket: undefined };
  }
  S.anim = null;
  const obj = S.balls[1];
  if (obj && !cue.on) S.aim = Math.atan2(obj.y - S.balls[0].y, obj.x - S.balls[0].x);
  predict();
}

function undo() {
  if (S.anim || inMatch()) return;
  const h = S.history.pop();
  if (!h) return;
  S.balls = h;
  S.message = '已撤销上一杆';
  schedulePredict();
}

// ---------------- 对局 ----------------

const RULES_TEXT = {
  eight: `<ul>
    <li>开球：母球放在开球线后。至少 4 颗球碰库或有球进袋才算合法开球；开球打进 8 号球则 8 号球复位。</li>
    <li>开球后台面开放，第一颗合法打进的球决定球组（全色 1–7 / 花色 9–15）。台面开放时不能先碰 8 号球。</li>
    <li>每杆必须先碰到本方球；碰球后必须有球进袋或有球碰库。犯规由对方获得全台自由球（中式八球无三连犯规判负）。</li>
    <li>本方球清完后打 8 号球需指定袋口（报袋），合法打进指定袋口获胜，进错袋、提前打进或打进时犯规判负。</li>
  </ul>`,
  pool: `<ul>
    <li>始终必须先撞击台面上号码最小的球；开球需至少 4 颗目标球碰库或有球进袋。</li>
    <li>合法打进任意目标球即可继续击球；犯规（先碰错号球、无碰球、无碰库、母球落袋）对方获得全台自由球。</li>
    <li>三连犯规判负：同一方连续三次犯规将直接输掉本局（两次连续犯规后给出警告）。</li>
    <li>任何时候只要合法先碰最低号球并直接或借库/传球打进 9 号球即获胜；犯规打进 9 号球则 9 号球复位。</li>
  </ul>`,
  snooker: `<ul>
    <li>红球与彩球交替击打：打进红球得 1 分，接着打任意彩球（黄 2、绿 3、咖啡 4、蓝 5、粉 6、黑 7），彩球进袋后复位。</li>
    <li>红球全部进袋后按顺序清彩，黑球进袋若双方平分则黑球复位至黑球点，D 区自由球一杆争黑定胜负。</li>
    <li>犯规对方得分（4–7 分），非母球落袋时由接手方决定自己打或让犯规方继续打；明球（未被做斯诺克）连续三次未先碰目标球判负。</li>
    <li>超分提示与认输：当落后分差超过台面剩余最高分时提示所需斯诺克杆数；可主动认输或让落后过多的电脑自动认输。</li>
  </ul>`,
};

function renderRulesText() {
  $('rulesText').innerHTML = RULES_TEXT[$('matchTableSel').value] ?? '';
}

function openMatchSetup(preselectTable = null) {
  S.precision = false;
  $('matchTableSel').value = preselectTable ?? S.tableKey;
  updateMatchSetup();
  $('matchDialog').showModal();
}

function updateMatchSetup() {
  const opp = $('oppSel').value;
  const watch = opp.startsWith('watch-');
  const hasCpu = opp !== 'human';
  $('styleField').hidden = $('styleHelp').hidden = !hasCpu;
  $('styleBField').hidden = !watch;
  $('styleLabel').textContent = watch ? '电脑 A 打法' : '电脑打法';
  $('humanNoiseField').hidden = watch;
  $('cpu147Field').hidden = !(hasCpu && $('matchTableSel').value === 'snooker');
  $('matchSetupNote').textContent = inMatch()
    ? '开始新对局会结束当前这一局。'
    : '选好球台规则、对手与辅助线，即可开杆对战。';
  renderRulesText();
}

function startMatch(config = null, { keepSeries = false } = {}) {
  S.match = config ?? {
    opp: $('oppSel').value,
    aid: $('aidSel').value,
    humanNoise: $('humanNoiseSel').value,
    style: $('styleSel').value,
    styleB: $('styleBSel').value,
    prefer147: $('cpu147').checked,
    raceTo: Number($('raceSel').value) || 1,
  };
  if (keepSeries) {
    S.series.frameNo++;
    S.series.breaker = 1 - S.series.breaker;
  } else {
    S.series = { raceTo: S.match.raceTo || 1, wins: [0, 0], frameNo: 1, breaker: 0 };
  }
  const { opp, style, styleB } = S.match;
  const level = opp.startsWith('cpu-') || opp.startsWith('watch-') ? opp.split('-')[1] : null;
  const lvName = level && NOISE_LEVELS[level].name;
  const cpu = (name, styleKey) => {
    const detail = `${lvName} · ${AI_STYLES[styleKey].name}`;
    return { name, detail, fullName: `${name}（${detail}）`, cpu: true, level, style: styleKey };
  };
  let players;
  if (!level) players = [{ name: '玩家 1', cpu: false }, { name: '玩家 2', cpu: false }];
  else if (opp.startsWith('watch-')) players = [cpu('电脑 A', style), cpu('电脑 B', styleB)];
  else players = [{ name: '你', cpu: false }, cpu('电脑', style)];

  S.mode = 'match';
  S.game = createGame(S.tableKey, players);
  S.game.turn = S.series.breaker;
  S.cpu.id++;
  S.cpu.busy = false;
  S.anim = null;
  S.comparison = null;
  S.calledPocket = 0;
  S.calledPocketManual = false;
  S.aiCalledPocket = -1;

  const rackKey = S.tableKey === 'eight' ? 'rack15' : S.tableKey === 'pool' ? 'rack9' : 'full';
  S.balls = LAYOUTS[S.tableKey][rackKey].make(S.table).map(fullBall);
  scene3d.cameraRig.resetFollow();
  const [x, y] = defaultCueSpot(S.game.ballInHand, S.table, S.balls);
  S.balls[0] = { ...S.balls[0], x, y };
  aimAtRack();
  S.ballSpeed = S.tableKey === 'snooker' ? 1.5 : 8.8;
  S.side = 0;
  S.height = S.tableKey === 'snooker' ? 0 : -0.1;
  S.elev = 0;
  S.precision = false;
  S.solve = null;
  S.guide = null;
  S.message = S.tableKey === 'snooker' ? '开球：可在 D 区内拖动母球' : '开球：可在开球线后拖动母球';
  $('overlay').hidden = true;
  renderScoreboard();
  updateModeUI();
  setTab('match', { refresh: false });
  syncControls();
  renderMatchLog();
  predict();
  scene3d.cameraRig.snap({ table: S.table, cue: S.balls[0], aim: S.aim });
  if (isCpuTurn()) cpuTurn();
}

function aimAtRack() {
  const c = S.balls[0];
  const on = ballOn(S.game, S.balls);
  const t = on.map((i) => S.balls[i]).sort((a, b) => Math.hypot(a.x - c.x, a.y - c.y) - Math.hypot(b.x - c.x, b.y - c.y))[0];
  if (t) S.aim = Math.atan2(t.y - c.y, t.x - c.x);
}

function setMode(mode) {
  if (mode === 'match') {
    openMatchSetup();
    return;
  }
  if (!inMatch()) { return; }
  S.mode = 'practice';
  S.game = null;
  S.cpu.id++;
  S.cpu.busy = false;
  S.anim = null;
  S.ballSpeed = 1.4;
  S.powerRange = 'normal';
  S.side = S.height = S.elev = 0;
  $('overlay').hidden = true;
  updateModeUI();
  setTab('detail', { refresh: false });
  syncControls();
  setLayout(S.layoutKey in LAYOUTS[S.tableKey] ? S.layoutKey : Object.keys(LAYOUTS[S.tableKey])[0]);
}

function updateModeUI() {
  const m = inMatch();
  document.querySelectorAll('#modeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === (m ? 'match' : 'practice')));
  $('practiceBar').hidden = !!m;
  $('scoreboard').hidden = !m;
  $('undoBtn').hidden = !!m;
  $('resetBtn').textContent = m ? '新开局' : '重摆';
  document.querySelector('[data-tab="match"]').hidden = !m;
  $('startMatch').textContent = m ? '开始新对局' : '开始对局';
  document.querySelectorAll('#clothSeg button, #params input, #params button').forEach((control) => { control.disabled = !!m; });
  syncAidPills();
  renderAimHint();
  updateMatchSetup();
}

function finishMatchShot(a) {
  const g = S.game;
  const res = a.res;
  const before = S.balls;
  const shooter = g.players[g.turn].name;
  const onBefore = ballOn(g, before);
  const onEight = g.kind === 'eight' && !g.breakShot && onBefore.length === 1 && before[onBefore[0]]?.num === 8;
  const calledPocket = onEight ? (g.players[g.turn].cpu ? S.aiCalledPocket : S.calledPocket) : -1;
  const out = evaluateShot(g, before, res, S.table, { calledPocket });
  S.calledPocketManual = false;
  S.aiCalledPocket = -1;
  const keep = [];
  res.balls.forEach((b, i) => {
    const nb = { ...b, vx: 0, vy: 0, wx: 0, wy: 0, wz: 0 };
    if (i === 0 || b.on) keep.push(nb);
    else if (out.respot.includes(i)) keep.push({ ...nb, on: true, pocket: undefined, pending: true });
  });
  for (const b of keep) {
    if (!b.pending) continue;
    const placed = keep.filter((x) => !x.pending && x.on);
    const [x, y] = g.kind === 'eight'
      ? respotEight(S.table, placed, b)
      : g.kind === 'pool'
        ? respotNine(S.table, placed, b)
        : respotColor(S.table, placed, b);
    b.x = x;
    b.y = y;
    delete b.pending;
  }
  const wasBreak = g.breakShot;
  applyOutcome(g, out);
  if (wasBreak && !g.breakShot) S.ballSpeed = 1.5;
  syncControls();
  const max147 = g.kind === 'snooker' && !out.foul && g.brk >= 147;
  if (!keep[0].on || g.ballInHand) {
    const [x, y] = defaultCueSpot(g.ballInHand ?? 'anywhere', S.table, keep);
    keep[0] = { ...keep[0], x, y, on: true, pocket: undefined };
  }
  S.balls = keep;
  S.anim = null;
  S.message = `${max147 ? '147 满分杆 · ' : ''}${shooter}：${g.message}`;
  if (g.over && g.winner >= 0) S.series.wins[g.winner]++;
  renderScoreboard();
  renderMatchLog();
  if (g.over) {
    showGameOver();
    predict();
    return;
  }
  if (isCpuTurn()) {
    predict();
    cpuTurn();
  } else {
    scene3d.cameraRig.resetFollow();
    aimAtRack();
    updateAimOut();
    predict();
  }
}

function showGameOver() {
  const g = S.game;
  const seriesDone = S.series.raceTo <= 1 || S.series.wins.some((w) => w >= S.series.raceTo);
  let title;
  if (g.winner < 0) title = '平局';
  else if (g.players[g.winner].cpu) title = `${g.players[g.winner].fullName ?? g.players[g.winner].name} ${seriesDone && S.series.raceTo > 1 ? '赢得比赛' : '赢下本局'}`;
  else title = g.players.every((p) => !p.cpu) ? `${g.players[g.winner].name} 获胜` : (seriesDone && S.series.raceTo > 1 ? '你赢得了整场比赛！' : '你赢了本局！');
  const seriesLine = S.series.raceTo > 1 ? `<p class="dim">总局分 ${S.series.wins[0]} : ${S.series.wins[1]}（抢 ${S.series.raceTo} 局 · 第 ${S.series.frameNo} 局）</p>` : '';
  const score = g.kind === 'snooker' ? `<p>${g.scores[0]} : ${g.scores[1]} · ${g.message}</p>${seriesLine}` : `<p>${g.message}</p>${seriesLine}`;
  const ov = $('overlay');
  const primaryLabel = seriesDone ? '再来一局' : '下一局';
  ov.innerHTML = `<div class="card"><h3>${title}</h3>${score}<button class="primary" id="againBtn">${primaryLabel}</button> <button id="toPractice">回到自由练习</button></div>`;
  ov.hidden = false;
  $('againBtn').addEventListener('click', () => startMatch(S.match, { keepSeries: !seriesDone }));
  $('toPractice').addEventListener('click', () => setMode('practice'));
}

function cpuTurn() {
  const g = S.game;
  const p = g.players[g.turn];
  S.cpu.busy = true;
  const id = ++S.cpu.id;
  S.message = `${p.name} 思考中…`;
  renderHUD();
  const c = aiContext(g, S.balls);
  aiWorker.postMessage({
    kind: 'ai', id, tableKey: S.tableKey, phys: S.phys, balls: S.balls, ...c, prefer147: !!S.match.prefer147,
    level: p.level, style: p.style, seed: (Math.random() * 2 ** 31) | 0,
  });
}

function executeCpuPlan(plan) {
  const g = S.game;
  const p = g.players[g.turn];
  const id = S.cpu.id;
  if (plan.kind === 'concede') {
    S.message = `${p.name} 认输（${plan.reason}）`;
    renderHUD();
    setTimeout(() => {
      if (id !== S.cpu.id || !inMatch() || S.game.over) return;
      S.cpu.busy = false;
      concedeFrame(S.game, S.game.turn);
      if (S.game.winner >= 0) S.series.wins[S.game.winner]++;
      renderScoreboard();
      renderMatchLog();
      showGameOver();
      predict();
    }, 950);
    return;
  }
  if (plan.kind === 'pass-back') {
    S.message = `${p.name} 选择让对方继续击球`;
    renderHUD();
    setTimeout(() => {
      if (id !== S.cpu.id || !inMatch() || S.game.over) return;
      S.cpu.busy = false;
      passTurnBack(S.game);
      renderScoreboard();
      renderMatchLog();
      predict();
      if (isCpuTurn()) cpuTurn();
    }, 850);
    return;
  }

  if (plan.cue) S.balls[0] = { ...S.balls[0], x: plan.cue[0], y: plan.cue[1] };
  S.aim = plan.shot.aim;
  S.ballSpeed = plan.ballSpeed;
  S.side = plan.shot.side;
  S.height = plan.shot.height;
  S.elev = 0;
  S.aiCalledPocket = plan.pocket ?? -1;
  syncControls();
  const kindName = {
    pot: '进攻', safety: '防守', 'snooker-hunt': '做斯诺克', combo9: '传球进 9',
    break: '开球', 'snooker-opening': '防守开球', fallback: '碰球', bank: '一库翻袋', kick: '一库解球',
  }[plan.kind] ?? '';
  const extra = [strokeName(plan.shot, plan.ballSpeed)];
  if (plan.p !== undefined) extra.push(`估计进球率 ${Math.round(plan.p * 100)}%`);
  if (plan.for147) extra.unshift('冲击 147');
  S.message = `${p.name}：${kindName}${extra.length ? `（${extra.join('，')}）` : ''}`;
  S.guide = plan.guide ? { ...plan.guide, sig: ballsSig() } : null;
  predict();
  setTimeout(() => {
    if (id !== S.cpu.id || !inMatch() || S.anim) return;
    S.cpu.busy = false;
    const s = perturbShot(shot(), NOISE_LEVELS[p.level], S.table.R, makeRng((Math.random() * 2 ** 32) >>> 0));
    shootWith(s, true);
  }, plan.guide ? 2000 : 1050);
}

function strokeName(s, v) {
  const hv = s.height > 0.08 ? '高杆' : s.height < -0.08 ? '低杆' : '中杆';
  const sv = s.side > 0.08 ? '右塞' : s.side < -0.08 ? '左塞' : '';
  const name = hv === '中杆' && sv ? sv : hv + sv;
  return `${speedClass(v)} · ${name}`;
}

function renderScoreboard() {
  const g = S.game;
  const el = $('scoreboard');
  if (!g) { el.innerHTML = ''; return; }
  const remainOf = (grp) => S.balls.filter((b, i) => i > 0 && b.num && (grp === 'solid' ? b.num < 8 : b.num > 8));

  const player = (k) => {
    const p = g.players[k];
    let info = '';
    let score = '';
    if (g.kind === 'eight') {
      const grp = g.groups[k];
      if (grp) {
        const rem = remainOf(grp);
        info = `<span class="badge">${GROUP_NAME[grp]}</span><span class="minis">${rem.map((b) => `<i style="background:${b.color}"></i>`).join('')}</span>${rem.length ? '' : '<span class="badge red">8 号</span>'}`;
      } else info = '<span class="dim">未分组</span>';
      score = `<div class="pscore">${grp ? 7 - remainOf(grp).length : 0}<small class="dim">/7</small></div>`;
    } else if (g.kind === 'pool') {
      score = '';
      const f = g.fouls?.[k] ?? 0;
      info = f >= 2 ? '<span class="badge warn-badge">2 犯</span>' : f === 1 ? '<span class="dim">1 犯</span>' : '';
    } else {
      score = `<div class="pscore">${g.scores[k]}</div>`;
      const m = g.clearMisses?.[k] ?? 0;
      info = `<span class="dim">单杆 ${g.turn === k ? g.brk : g.best[k]}</span>${m >= 2 ? '<span class="badge warn-badge">2 失误</span>' : ''}`;
    }
    return `<div class="player ${g.turn === k && !g.over ? 'turn' : ''}"><span class="pname" title="${p.fullName ?? p.name}">${p.name}</span>${p.detail ? `<small class="pmeta dim">${p.detail}</small>` : ''}${score}${info}</div>`;
  };

  let mid = S.series.raceTo > 1
    ? `<span class="series-badge">${S.series.wins[0]} - ${S.series.wins[1]} · 抢${S.series.raceTo}</span><b>第 ${g.shotNo + 1} 杆</b>`
    : `<b>第 ${g.shotNo + 1} 杆</b>`;
  if (!g.over) mid += `<span>目标：${onDescription(g, S.balls)}</span>`;
  if (g.kind === 'pool' && !g.over) {
    const rem9 = S.balls.filter((b, i) => i > 0 && b.num && b.on !== false).sort((a, b) => a.num - b.num);
    const lowNum = rem9[0]?.num;
    mid += `<span class="minis">${rem9.map((b) => `<i style="background:${b.color}" class="${b.num === lowNum ? 'next-ball' : ''}" title="${b.name}"></i>`).join('')}</span>`;
  }
  if (g.kind === 'snooker') {
    const st = snookerStatus(g, S.balls);
    mid += `<span>余 ${st.remaining} 分</span>`;
    if (g.phase === 'respottedBlack') mid += '<span class="badge warn-badge">延分争黑</span>';
    else if (st.overScored && !g.over) mid += `<span class="badge warn-badge">已超分 · 需 ${st.snookersNeeded} 杆斯诺克</span>`;
  }
  if (g.ballInHand && !g.over) mid += `<span class="badge">自由球${g.ballInHand === 'D' ? '（D 区）' : g.ballInHand === 'head' ? '（开球区）' : ''}</span>`;
  el.innerHTML = player(0) + `<div class="mid">${mid}</div>` + player(1);
}

function renderMatchLog() {
  const g = S.game;
  const el = $('matchLog');
  if (!g) { el.innerHTML = ''; return; }
  const cur = g.players[g.turn];
  $('matchTurn').textContent = g.over ? '本局结束' : `轮到${cur.fullName ?? cur.name}`;
  $('matchTarget').textContent = g.over ? g.message : `目标：${onDescription(g, S.balls)}${g.ballInHand && !isCpuTurn() ? ' · 可拖动母球' : ''}`;
  el.innerHTML = '<div class="sub">击球记录</div>' + (g.log.length
    ? '<ol class="log">' + g.log.map((l, i) => `<li><b>${i + 1}. ${g.players[l.player].name}</b>${l.msg}</li>`).join('') + '</ol>'
    : '<p class="dim small">击球后，进球和犯规记录会出现在这里。</p>');
}

// ---------------- 实验室侧栏与 HUD ----------------

function aimCorrection() {
  const w = S.win;
  if (!w?.found) return 0;
  return w.lo > 0 ? w.lo : Math.min(w.hi, 0);
}

function comparisonForSetup() {
  return !inMatch() && S.comparison?.setup === setupSig() ? S.comparison : null;
}

function renderComparison(prediction) {
  $('compareCard').hidden = !!inMatch();
  if (inMatch()) return;
  const saved = S.comparison;
  const next = !S.anim && prediction?.balls[0];
  const note = $('compareNote');
  $('compareSave').hidden = !!saved;
  $('compareSave').disabled = !next?.on;
  $('compareClear').hidden = !saved;
  if (!saved) {
    note.textContent = next?.on === false
      ? '母球预计落袋，这一杆没有可固定的停点。'
      : '先固定一个停点，再改力度或加塞，看 B 点会移到哪。';
  } else if (S.anim) {
    note.textContent = '击球结束后，可撤销回到 A 杆的球位。';
  } else if (!comparisonForSetup()) {
    note.textContent = '球位已经改变。撤销可返回原球位，或清除后重新固定。';
  } else if (!next?.on) {
    note.textContent = 'A 杆母球留在台面；B 杆母球预计落袋。';
  } else {
    const delta = Math.hypot(saved.x - next.x, saved.y - next.y);
    note.textContent = delta < 0.001
      ? 'A、B 停点重合。试着微调一下击打点或力度。'
      : `两次预演的停点相差 ${(delta * 100).toFixed(1)} cm。`;
  }
}

function renderOverview() {
  const p = S.pred;
  const title = $('shotTitle');
  const full = aid() === 'full';
  let tone = '', result = '', hint = '', stats = [];
  const shift = aimCorrection();
  if (S.anim) {
    result = '击球中';
    hint = '等球停下，再预演下一杆。';
  } else if (!full) {
    result = '精简视图';
    hint = '在顶栏切至「完整轨迹」，即可实时查看落点与物理数据。';
  } else if (p) {
    const fh = p.firstHit;
    const cue = p.balls[0];
    const target = fh && p.balls[fh.obj];
    const pocket = target && S.table.pockets[target.on ? S.win?.pocket : target.pocket];
    if (!target) {
      result = '碰不到目标球';
      hint = '转动瞄准方向，对准想打的球。';
      tone = 'caution';
    } else if (!target.on) {
      result = `${target.name}预计进袋`;
      hint = `${pocket.name} · ${cue.on ? '母球留在台面' : '注意：母球也会落袋'}。`;
      tone = cue.on ? 'positive' : 'caution';
    } else {
      result = `${target.name}预计不进`;
      tone = 'caution';
      hint = shift
        ? `向${shift > 0 ? '左' : '右'}微调约 ${Math.abs(shift * DEG).toFixed(2)}°，可进入${pocket?.name ?? '附近'}的进袋窗口。`
        : S.win ? '附近没有找到进袋线。可试着换力度或瞄向另一个袋。'
          : '正在检查附近有没有可进袋的方向…';
    }
    const th = fh ? 1 - Math.sin(fh.cut / DEG) : null;
    stats = [['母球', cue.on ? '留在台面' : '预计落袋'], [fh ? '击球厚度' : '母球行程', fh ? thicknessName(th) : `${p.cueTravel.toFixed(1)} m`]];
  }
  title.textContent = result;
  title.dataset.tone = tone;
  $('shotNote').textContent = hint;
  $('shotKicker').textContent = S.anim ? '击球回放' : '本杆预演 · 不含出杆误差';
  $('shotStats').innerHTML = stats.map(([label, value]) => `<div><span>${label}</span><b>${value}</b></div>`).join('');
  $('tryLine').hidden = !(full && !inMatch() && !S.anim && p?.firstHit && p.balls[p.firstHit.obj].on && shift);
  $('physicsDetails').hidden = !full || !!S.anim;
  renderComparison(p);
}

function renderHUD() {
  renderOverview();
  renderAimHint();
  syncCalledPocket();
  $('foulChoiceBar').hidden = !(inMatch() && S.game.pendingFoulChoice && !isCpuTurn() && !S.game.over && !S.anim);
  $('concedeBtn').hidden = !(inMatch() && !S.game.over && !isCpuTurn() && !S.anim && !S.cpu.busy);
  const disabled = !canAct();
  for (const id of ['shootBtn', 'power', 'elev', 'hitCenter', 'aimPrecision', 'elevReset']) $(id).disabled = disabled;
  $('powerRange').disabled = disabled || !!inMatch();
  $('undoBtn').disabled = disabled || !!inMatch() || !S.history.length;
  hp.setAttribute('aria-disabled', String(disabled));
  fineControls.forEach((button) => { button.disabled = disabled; });
}

function fmt(x, d = 2) {
  return Number.isFinite(x) ? x.toFixed(d) : '—';
}

function thicknessName(th) {
  if (th > 0.93) return '全球';
  if (th > 0.68) return '约 3/4 球';
  if (th > 0.43) return '约半球';
  if (th > 0.18) return '约 1/4 球';
  if (th > 0.06) return '薄球';
  return '极薄';
}

function spinText(r) {
  if (r > 1.05) return `强上旋（${fmt(r)}× 自然滚动）`;
  if (r > 0.95) return '自然滚动';
  if (r > 0.08) return `弱上旋（${fmt(r)}×）`;
  if (r > -0.08) return '基本无旋（定杆）';
  return `下旋（${fmt(-r)}× 自然滚动转速）`;
}

function renderResult() {
  const p = S.pred, info = S.info, t = S.table;
  if (!p || aid() !== 'full' || !$('physicsDetails').open) return;
  const fh = p.firstHit;
  const rows = [];
  rows.push(
    `<div class="kv"><span>母球初速</span><b>${fmt(info.ballSpeed)} m/s</b></div>`,
    `<div class="kv"><span>上下旋</span><b>${spinText(info.spinRatio)}</b></div>`,
    `<div class="kv"><span>侧旋</span><b>${Math.abs(info.sideRpm) < 1 ? '无' : `${info.sideRpm > 0 ? '右塞' : '左塞'} ${Math.abs(info.sideRpm).toFixed(0)} rpm`}</b></div>`,
    `<div class="kv"><span>偏杆角</span><b>${fmt(Math.abs(info.squirtDeg))}°</b></div>`
  );
  if (info.miscue) rows.push('<div class="warn">击打点偏离球心超过 0.5R，实际出杆很可能滑杆</div>');
  rows.push('<div class="sep"></div>');
  if (fh) {
    const ob = S.balls[fh.obj], after = p.balls[fh.obj];
    const th = 1 - Math.sin(fh.cut / DEG);
    rows.push(
      `<div class="kv"><span>目标球</span><b><i class="sw" style="background:${ob.color}"></i> ${ob.name}</b></div>`,
      `<div class="kv"><span>结果</span>${!after.on ? `<b class="ok">✓ 进袋 · ${t.pockets[after.pocket].name}</b>` : '<b class="bad">✗ 未进袋</b>'}</div>`,
      `<div class="kv"><span>切角 / 厚度</span><b>${fmt(fh.cut, 1)}° · ${fmt(th)}（${thicknessName(th)}）</b></div>`,
      `<div class="kv"><span>碰前母球速度</span><b>${fmt(fh.cueSpeedBefore)} m/s</b></div>`,
      `<div class="kv"><span>投掷偏差</span><b>${fmt(fh.throwDeg, 2)}°</b></div>`,
      `<div class="kv"><span>母球分离角</span><b>瞬时 ${fmt(fh.instDeflect, 1)}° → 滚动后 ${fmt(fh.finalDeflect, 1)}°</b></div>`
    );
  } else rows.push('<div class="warn">母球没有碰到任何目标球</div>');
  rows.push('<div class="sep"></div>');
  const cb = p.balls[0];
  rows.push(cb.on
    ? `<div class="kv"><span>母球停点</span><b>(${fmt(cb.x)}, ${fmt(cb.y)}) m · 行程 ${fmt(p.cueTravel)} m</b></div>`
    : `<div class="kv"><span>母球</span><b class="bad">✗ 落袋（${t.pockets[cb.pocket].name}）</b></div>`);
  const others = p.balls.filter((b, k) => k > 0 && !b.on && (!fh || k !== fh.obj));
  if (others.length) rows.push(`<div class="kv"><span>其他进袋</span><b>${others.map((b) => b.name).join('、')}</b></div>`);
  rows.push(`<div class="kv dim"><span>全部静止</span><b>${fmt(p.duration, 1)} s</b></div>`);
  const names = (i) => S.balls[i].name;
  const evs = p.events.slice(0, 12).map((e) => {
    let s;
    if (e.type === 'ball') s = `${names(e.i)} ↔ ${names(e.j)}`;
    else if (e.type === 'cushion') s = `${names(e.i)} 撞库`;
    else if (e.type === 'jaw') s = `${names(e.i)} 碰袋角`;
    else s = `${names(e.i)} 落入${t.pockets[e.pocket].name}`;
    return `<li><span>${e.t.toFixed(2)} s</span>${s}${e.speed ? ` · ${e.speed.toFixed(2)} m/s` : ''}</li>`;
  });
  if (p.events.length > 12) evs.push(`<li class="dim">… 共 ${p.events.length} 个事件</li>`);
  rows.push(`<details class="events"><summary>碰撞事件（${p.events.length}）</summary><ol>${evs.join('')}</ol></details>`);
  $('result').innerHTML = rows.join('');
}

function landingEllipse() {
  const ss = S.mc?.samples;
  if (!ss) return null;
  let pts = ss.filter((s) => s.target && !s.scratch);
  let cond = true;
  if (pts.length < 6) { pts = ss.filter((s) => !s.scratch); cond = false; }
  if (pts.length < 6) return null;
  const n = pts.length;
  const mx = pts.reduce((a, s) => a + s.x, 0) / n, my = pts.reduce((a, s) => a + s.y, 0) / n;
  let sxx = 0, syy = 0, sxy = 0;
  for (const s of pts) { sxx += (s.x - mx) ** 2; syy += (s.y - my) ** 2; sxy += (s.x - mx) * (s.y - my); }
  sxx /= n; syy /= n; sxy /= n;
  const tr = sxx + syy, det = sxx * syy - sxy * sxy;
  const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  const l1 = tr / 2 + disc, l2 = Math.max(0, tr / 2 - disc);
  const ang = Math.abs(sxy) < 1e-12 ? (sxx >= syy ? 0 : Math.PI / 2) : Math.atan2(l1 - sxx, sxy);
  return { mx, my, a: Math.sqrt(l1), b: Math.sqrt(l2), ang, n, cond };
}

function renderMC() {
  const el = $('mcOut');
  const fh = S.pred?.firstHit;
  if (aid() !== 'full') { el.innerHTML = '<div class="dim">在顶栏切至「完整轨迹」，即可查看进袋窗口与容错模拟。</div>'; return; }
  if (!fh) { el.innerHTML = '<div class="dim">母球没有碰到目标球，无从计算</div>'; return; }
  const out = [];
  const tgt = S.balls[fh.obj].name;
  const cue = S.balls[0];
  const D = Math.hypot(fh.cueX - cue.x, fh.cueY - cue.y);
  const mm = (rad) => Math.abs(D * rad * 1000).toFixed(1);
  const deg = (rad) => Math.abs(rad * DEG).toFixed(2);
  const w = S.win;
  out.push('<div class="sub">进袋窗口 <span class="dim">（只改瞄准方向）</span></div>');
  if (!w) out.push('<div class="dim">计算中…</div>');
  else if (!w.found) out.push(`<div class="warn">瞄准方向左右 ${deg(w.half)}° 内都打不进${tgt}</div>`);
  else if (w.lo <= 0 && w.hi >= 0) {
    out.push(
      `<div class="big"><span>可偏范围</span><b>${deg(w.width)}°</b></div>`,
      `<div class="kv"><span>向左还能偏</span><b>${deg(w.hi)}°（假想球 ${mm(w.hi)} mm）</b></div>`,
      `<div class="kv"><span>向右还能偏</span><b>${deg(w.lo)}°（假想球 ${mm(w.lo)} mm）</b></div>`
    );
  } else {
    const shift = w.lo > 0 ? w.lo : w.hi;
    out.push(`<div class="warn">当前瞄准不进。向${shift > 0 ? '左' : '右'}调 ${deg(shift)}° 进入窗口，窗口宽 ${deg(w.width)}°</div>`);
  }
  out.push('<div class="sep"></div>');
  if (S.noiseKey === 'off' || !S.mc) {
    out.push('<div class="dim">出杆误差模拟已关闭</div>');
    el.innerHTML = out.join('');
    return;
  }
  const n = NOISE_LEVELS[S.noiseKey];
  const ss = S.mc.samples, k = ss.length;
  out.push(`<div class="sub">按“${n.name}”出杆误差重复 ${S.mc.N} 次</div>`);
  if (!k) { out.push('<div class="dim">计算中…</div>'); el.innerHTML = out.join(''); return; }
  const pct = (c) => `${Math.round((100 * c) / k)}%`;
  const target = ss.filter((s) => s.target).length, scratch = ss.filter((s) => s.scratch).length;
  out.push(
    `<div class="big"><span>${tgt}进袋率</span><b>${pct(target)}</b></div>`,
    `<div class="bar"><i style="width:${(100 * target) / k}%"></i></div>`,
    `<div class="kv"><span>母球落袋率</span><b>${pct(scratch)}</b></div>`
  );
  const e = landingEllipse();
  if (e) {
    out.push(`<div class="kv"><span>母球落点 90% 范围</span><b>约 ${(2 * 2.146 * e.a * 100).toFixed(0)} × ${(2 * 2.146 * e.b * 100).toFixed(0)} cm</b></div>`);
  }
  out.push(`<div class="kv dim"><span>样本</span><b>${k} / ${S.mc.N}${S.mc.done ? '' : ' …'}</b></div>`);
  el.innerHTML = out.join('');
}

function renderSolve() {
  const el = $('solveOut');
  const sv = S.solve;
  if (!sv) { el.innerHTML = ''; return; }
  const t = S.table;
  const deg = (rad) => (rad * DEG).toFixed(2);
  const out = [];
  const [k, n] = sv.progress;
  if (!sv.done) out.push(`<div class="dim">搜索中 ${k} / ${n} 条候选线路…</div>`);
  if (sv.sig !== ballsSig() || sv.shotSig !== shotSig()) out.push('<div class="warn">球位或杆法已变化，建议重新搜索</div>');
  const sols = sortedSols();
  if (sv.done && !sols.length) out.push('<div class="warn">当前力度和旋转下未找到可行一库线路。</div>');
  const items = sols.map((s, i) => {
    const sel = S.guide && S.guide.idx === i ? ' sel' : '';
    if (s.type === 'bank') {
      const extra = [`切角 ${s.cutActual.toFixed(0)}°`];
      if (s.scratch) extra.push('<span class="bad">母球落袋</span>');
      return `<li class="sol${sel}" data-i="${i}"><div><b>翻${s.railName} → ${t.pockets[s.pocket].name}</b><span>容错 ${deg(s.width)}°</span></div><div class="dim small">${extra.join(' · ')}</div></li>`;
    }
    const extra = [`偏镜像 ${Math.abs(s.aimShift * DEG).toFixed(2)}°`];
    if (s.targetPotted) extra.push(`<span class="ok">顺带进${t.pockets[s.targetPocket].name}</span>`);
    if (s.scratch) extra.push('<span class="bad">母球落袋</span>');
    return `<li class="sol${sel}" data-i="${i}"><div><b>吃${s.railName}解球</b><span>容错 ${deg(s.width)}°</span></div><div class="dim small">${extra.join(' · ')}</div></li>`;
  });
  if (items.length) out.push(`<ol class="sols">${items.join('')}</ol>`);
  el.innerHTML = out.join('');
  el.querySelectorAll('li.sol').forEach((li) => li.addEventListener('click', () => selectSolution(+li.dataset.i)));
}

// ---------------- 击打点微件 ----------------

const HP = 76;
const hp = $('hitpoint');
const hctx = hp.getContext('2d');
let hitPointer = null;

function drawHitPoint() {
  const dpr = window.devicePixelRatio || 1;
  const size = Math.round(hp.clientWidth * dpr);
  if (!size) return;
  if (hp.width !== size || hp.height !== size) hp.width = hp.height = size;
  hctx.setTransform(size / HP, 0, 0, size / HP, 0, 0);
  const c = HP / 2, r = HP * 0.44;
  hctx.clearRect(0, 0, HP, HP);
  const g = hctx.createRadialGradient(c - r * 0.35, c - r * 0.4, r * 0.1, c, c, r);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(1, '#c4c1b3');
  hctx.fillStyle = g;
  hctx.beginPath();
  hctx.arc(c, c, r, 0, Math.PI * 2);
  hctx.fill();
  hctx.strokeStyle = 'rgba(0,0,0,0.22)';
  hctx.lineWidth = 1;
  hctx.beginPath();
  hctx.moveTo(c - r, c); hctx.lineTo(c + r, c);
  hctx.moveTo(c, c - r); hctx.lineTo(c, c + r);
  hctx.stroke();
  hctx.fillStyle = 'rgba(0,120,200,0.7)';
  hctx.beginPath();
  hctx.arc(c, c - 0.4 * r, 2.2, 0, Math.PI * 2);
  hctx.fill();
  hctx.strokeStyle = 'rgba(220,40,40,0.7)';
  hctx.setLineDash([3, 3]);
  hctx.beginPath();
  hctx.arc(c, c, MISCUE_LIMIT * r, 0, Math.PI * 2);
  hctx.stroke();
  hctx.setLineDash([]);
  hctx.fillStyle = '#c82020';
  hctx.strokeStyle = '#fff';
  hctx.lineWidth = 2;
  hctx.beginPath();
  hctx.arc(c + S.side * r, c - S.height * r, 5.8, 0, Math.PI * 2);
  hctx.fill();
  hctx.stroke();
}

function renderHitInfo() {
  const s = S.side, h = S.height;
  const a = Math.abs(h) < 0.005 ? '中杆' : h > 0 ? `高杆 ${h.toFixed(2)}R` : `低杆 ${(-h).toFixed(2)}R`;
  const b = Math.abs(s) < 0.005 ? '不加塞' : s > 0 ? `右塞 ${s.toFixed(2)}R` : `左塞 ${(-s).toFixed(2)}R`;
  $('hitInfo').textContent = `${a}\n${b}`;
  drawHitPoint();
}

function setHit(side, height) {
  const scale = Math.min(1, MISCUE_LIMIT / (Math.hypot(side, height) || 1));
  S.side = side * scale;
  S.height = height * scale;
  renderHitInfo();
  schedulePredict();
}

function setHitFromEvent(e) {
  if (!canAct()) return;
  const rect = hp.getBoundingClientRect();
  const w = rect.width, c = w / 2, r = w * 0.44;
  setHit((e.clientX - rect.left - c) / r, -(e.clientY - rect.top - c) / r);
}

hp.addEventListener('pointerdown', (e) => {
  if (!canAct() || e.button !== 0 || hitPointer !== null) return;
  e.preventDefault();
  hitPointer = { id: e.pointerId, x: e.clientX, y: e.clientY, fine: e.shiftKey && e.pointerType === 'mouse' };
  hp.setPointerCapture(e.pointerId);
  if (!hitPointer.fine) setHitFromEvent(e);
});
hp.addEventListener('pointermove', (e) => {
  if (e.pointerId !== hitPointer?.id || !canAct()) return;
  hitPointer.fine ||= e.shiftKey && e.pointerType === 'mouse';
  if (hitPointer.fine) {
    setHit(S.side + (e.clientX - hitPointer.x) * FINE_HIT_PER_PX, S.height - (e.clientY - hitPointer.y) * FINE_HIT_PER_PX);
  } else setHitFromEvent(e);
  hitPointer.x = e.clientX;
  hitPointer.y = e.clientY;
});
hp.addEventListener('lostpointercapture', (e) => { if (e.pointerId === hitPointer?.id) hitPointer = null; });
const centerHit = () => { if (canAct()) setHit(0, 0); };
hp.addEventListener('dblclick', centerHit);
$('hitCenter').addEventListener('click', centerHit);

// ---------------- 左侧拉杆蓄力交互 ----------------

const powerTrack = $('powerTrack');
let powerDrag = null;

function setSpeedFromPullRatio(ratio) {
  const norm = clamp((ratio - 0.08) / 0.92, 0, 1);
  const pos = norm * 1000;
  S.ballSpeed = posToSpeed(pos);
  syncControls();
  schedulePredict();
}

powerTrack.addEventListener('pointerdown', (e) => {
  if (!canAct() || e.button !== 0) return;
  e.preventDefault();
  sound.unlock();
  powerDrag = { id: e.pointerId, prevSpeed: S.ballSpeed, cancelled: false };
  powerTrack.setPointerCapture(e.pointerId);
  const rect = powerTrack.getBoundingClientRect();
  const ratio = clamp((e.clientY - rect.top) / rect.height, 0, 1);
  powerDrag.cancelled = ratio < 0.08;
  if (!powerDrag.cancelled) {
    setSpeedFromPullRatio(ratio);
    scene3d.setPullback(ratio * 0.28);
  } else {
    scene3d.setPullback(0);
  }
});

powerTrack.addEventListener('pointermove', (e) => {
  if (!powerDrag || e.pointerId !== powerDrag.id) return;
  const rect = powerTrack.getBoundingClientRect();
  const ratio = clamp((e.clientY - rect.top) / rect.height, 0, 1);
  powerDrag.cancelled = ratio < 0.08;
  $('powerCancelZone').style.color = powerDrag.cancelled ? '#ff988a' : '';
  if (!powerDrag.cancelled) {
    setSpeedFromPullRatio(ratio);
    scene3d.setPullback(ratio * 0.28);
  } else {
    scene3d.setPullback(0);
  }
});

function endPowerDrag(e, abort = false) {
  if (!powerDrag || e.pointerId !== powerDrag.id) return;
  const shouldShoot = !abort && !powerDrag.cancelled;
  const prev = powerDrag.prevSpeed;
  powerDrag = null;
  $('powerCancelZone').style.color = '';
  scene3d.setPullback(0);
  if (shouldShoot) {
    shoot();
  } else {
    S.ballSpeed = prev;
    syncControls();
    schedulePredict();
  }
}
powerTrack.addEventListener('pointerup', (e) => endPowerDrag(e, false));
powerTrack.addEventListener('pointercancel', (e) => endPowerDrag(e, true));

// ---------------- 3D 视口交互 ----------------

function ballAt(x, y) {
  let best = -1, bd = Infinity;
  S.balls.forEach((b, i) => {
    if (b.on === false) return;
    const d = Math.hypot(b.x - x, b.y - y);
    if (d < S.table.R * 1.45 && d < bd) { bd = d; best = i; }
  });
  return best;
}

function canDrag(i) {
  if (!canAct()) return false;
  if (!inMatch()) return true;
  return i === 0 && !!S.game.ballInHand;
}

function clampToTable(x, y) {
  const R = S.table.R;
  return [Math.min(S.table.L - R, Math.max(R, x)), Math.min(S.table.W - R, Math.max(R, y))];
}

function aimAt(x, y) {
  const c = S.balls[0];
  if (Math.hypot(x - c.x, y - c.y) < 1e-4) return;
  S.aim = Math.atan2(y - c.y, x - c.x);
  updateAimOut();
  schedulePredict();
}

let viewDrag = null;

viewport.addEventListener('contextmenu', (e) => e.preventDefault());

viewport.addEventListener('pointerdown', (e) => {
  if (!S.table) return;
  sound.unlock();
  const acting = canAct();
  const pt = acting ? scene3d.cameraRig.screenToTable(e.clientX, e.clientY, viewport, S.table) : null;

  if (acting && e.button === 0 && pt) {
    const i = ballAt(pt[0], pt[1]);
    if (i >= 0 && canDrag(i) && (S.cameraMode === 'top' || i === 0 || !inMatch())) {
      viewport.setPointerCapture(e.pointerId);
      S.drag = { i, dx: pt[0] - S.balls[i].x, dy: pt[1] - S.balls[i].y, moved: false, before: snapshot() };
      viewport.style.cursor = 'grabbing';
      syncSceneAids();
      return;
    }
  }

  if (acting && S.cameraMode === 'top' && e.button === 0 && pt) {
    aimAt(pt[0], pt[1]);
  }

  viewport.setPointerCapture(e.pointerId);
  viewDrag = {
    id: e.pointerId,
    button: e.button,
    x: e.clientX,
    y: e.clientY,
    moved: false,
  };
  viewport.style.cursor = 'grabbing';
});

viewport.addEventListener('pointermove', (e) => {
  if (!S.table) return;

  if (S.drag) {
    const pt = scene3d.cameraRig.screenToTable(e.clientX, e.clientY, viewport, S.table);
    if (!pt) return;
    const i = S.drag.i;
    let [cx, cy] = clampToTable(pt[0] - S.drag.dx, pt[1] - S.drag.dy);
    if (inMatch()) [cx, cy] = clampToRegion(S.game.ballInHand, S.table, cx, cy);
    const R = S.table.R;
    if (S.balls.every((b, k) => k === i || b.on === false || Math.hypot(b.x - cx, b.y - cy) >= 2 * R)) {
      S.balls[i] = { ...S.balls[i], x: cx, y: cy };
      S.drag.moved = true;
      schedulePredict();
    }
    return;
  }

  if (viewDrag && e.pointerId === viewDrag.id) {
    const dx = e.clientX - viewDrag.x;
    const dy = e.clientY - viewDrag.y;
    viewDrag.x = e.clientX;
    viewDrag.y = e.clientY;
    if (Math.hypot(dx, dy) > 1.5) viewDrag.moved = true;

    const camMode = activeCameraMode();
    if (!canAct()) {
      if (camMode === 'orbit') scene3d.cameraRig.adjustOrbit(dx * 0.0065, dy * 0.0048, 0);
      else if (camMode === 'follow') scene3d.cameraRig.adjustFollow(dx * 0.0065, dy * 0.0048, 0);
      return;
    }

    const fine = e.shiftKey || S.precision;
    if (S.cameraMode === 'fp') {
      const sens = fine ? 0.00028 : 0.0044;
      S.aim -= dx * sens;
      if (!fine) scene3d.cameraRig.adjustFp(dy * 0.0032, 0);
      updateAimOut();
      schedulePredict();
    } else if (S.cameraMode === 'orbit') {
      if (viewDrag.button === 2 || e.shiftKey) {
        const sens = e.shiftKey ? 0.00035 : 0.0044;
        S.aim -= dx * sens;
        updateAimOut();
        schedulePredict();
      } else {
        scene3d.cameraRig.adjustOrbit(dx * 0.0065, dy * 0.0048, 0);
      }
    } else if (S.cameraMode === 'top') {
      const pt = scene3d.cameraRig.screenToTable(e.clientX, e.clientY, viewport, S.table);
      if (pt) aimAt(pt[0], pt[1]);
    }
    return;
  }

  // Hover 球位高亮
  if (canAct()) {
    const pt = scene3d.cameraRig.screenToTable(e.clientX, e.clientY, viewport, S.table);
    const hb = pt ? ballAt(pt[0], pt[1]) : -1;
    if (hb !== S.hoverBall) {
      S.hoverBall = hb;
      syncSceneAids();
    }
    viewport.style.cursor = hb >= 0 && canDrag(hb) ? 'grab' : S.cameraMode === 'top' ? 'crosshair' : 'ew-resize';
  } else {
    viewport.style.cursor = activeCameraMode() === 'top' ? 'default' : 'grab';
  }
});

function releasePointer(e) {
  if (S.drag) {
    if (S.drag.moved && !inMatch()) { S.history.push(S.drag.before); S.message = ''; }
    S.drag = null;
    viewport.style.cursor = 'grab';
    schedulePredict();
    syncSceneAids();
  }
  if (viewDrag && e.pointerId === viewDrag.id) {
    viewDrag = null;
    viewport.style.cursor = S.cameraMode === 'top' ? 'crosshair' : 'ew-resize';
  }
}
viewport.addEventListener('pointerup', releasePointer);
viewport.addEventListener('pointercancel', releasePointer);

viewport.addEventListener('wheel', (e) => {
  e.preventDefault();
  scene3d.cameraRig.zoom(e.deltaY);
}, { passive: false });

viewport.addEventListener('dblclick', (e) => {
  if (S.anim || inMatch() || S.cameraMode !== 'top') return;
  const pt = scene3d.cameraRig.screenToTable(e.clientX, e.clientY, viewport, S.table);
  if (!pt) return;
  const i = ballAt(pt[0], pt[1]);
  if (i > 0) {
    pushHistory();
    S.balls.splice(i, 1);
    S.hoverBall = -1;
  } else if (i < 0) {
    const [cx, cy] = clampToTable(pt[0], pt[1]);
    if (S.balls.every((b) => Math.hypot(b.x - cx, b.y - cy) >= 2 * S.table.R)) {
      pushHistory();
      S.balls.push(fullBall(newObjectBall(S.tableKey, S.balls, cx, cy)));
    }
  }
  updateAimOut();
  schedulePredict();
});

// ---------------- 快捷键 ----------------

window.addEventListener('keydown', (e) => {
  if ($('matchDialog').open) return;
  const tag = e.target.tagName;
  if (tag === 'SELECT' || tag === 'INPUT' || (e.key === ' ' && ['BUTTON', 'SUMMARY'].includes(tag))) return;
  if (e.key === '1') { setCameraMode('fp'); return; }
  if (e.key === '2') { setCameraMode('top'); return; }
  if (e.key === '3') { setCameraMode('orbit'); return; }
  if (e.key === 'l' || e.key === 'L') { toggleDrawer(); return; }
  if (e.key === 'm' || e.key === 'M') { toggleMute(); return; }
  if (e.key === 'g' || e.key === 'G') { cycleAid(); return; }
  if (!canAct() && e.key !== 'z') return;

  const big = e.shiftKey;
  let handled = true;
  let pos = speedToPos(S.ballSpeed);
  switch (e.key) {
    case ' ': shoot(); break;
    case 'ArrowLeft': adjustStroke('aim', big ? 0.5 : 0.05); break;
    case 'ArrowRight': adjustStroke('aim', big ? -0.5 : -0.05); break;
    case 'ArrowUp': pos = Math.min(1000, pos + (big ? 50 : 10)); S.ballSpeed = posToSpeed(pos); break;
    case 'ArrowDown': pos = Math.max(0, pos - (big ? 50 : 10)); S.ballSpeed = posToSpeed(pos); break;
    case 'w': case 'W': adjustStroke('height', 0.05); break;
    case 's': case 'S': adjustStroke('height', -0.05); break;
    case 'a': case 'A': adjustStroke('side', -0.05); break;
    case 'd': case 'D': adjustStroke('side', 0.05); break;
    case 'Escape':
      if (S.precision) setAimPrecision(false);
      else if (S.drawerOpen) toggleDrawer(false);
      else handled = false;
      break;
    case 'z': case 'Z': if (e.ctrlKey || e.metaKey) undo(); else handled = false; break;
    default: handled = false;
  }
  if (handled) {
    e.preventDefault();
    syncControls();
    schedulePredict();
  }
});

// ---------------- 控件绑定 ----------------

function setCameraMode(mode) {
  S.cameraMode = mode;
  document.querySelectorAll('#camSeg button').forEach((b) => b.classList.toggle('on', b.dataset.cam === mode));
  renderAimHint();
}

function syncAidPills() {
  const cur = aid();
  document.querySelectorAll('#aidSeg button').forEach((b) => b.classList.toggle('on', b.dataset.aid === cur));
}

function setAidMode(level) {
  if (inMatch()) S.match.aid = level;
  else S.practiceAid = level;
  syncAidPills();
  predict();
  renderMC();
  syncSceneAids();
}

function cycleAid() {
  const order = ['none', 'basic', 'full'];
  const next = order[(order.indexOf(aid()) + 1) % order.length];
  setAidMode(next);
}

function toggleMute() {
  const next = !sound.isMuted();
  sound.setMuted(next);
  $('muteBtn').textContent = next ? '🔇' : '🔊';
  $('muteBtn').setAttribute('aria-pressed', String(next));
}

function toggleDrawer(force = null) {
  S.drawerOpen = force !== null ? force : !S.drawerOpen;
  $('labDrawer').hidden = !S.drawerOpen;
  $('stage3d').classList.toggle('drawer-open', S.drawerOpen);
  $('labToggle').classList.toggle('on', S.drawerOpen);
  $('labToggle').setAttribute('aria-expanded', String(S.drawerOpen));
  if (S.drawerOpen && S.tab === 'tol') requestMC();
}

function setAimPrecision(on) {
  S.precision = !!on;
  $('aimPrecision').classList.toggle('on', S.precision);
  $('aimPrecision').setAttribute('aria-pressed', String(S.precision));
  renderAimHint();
}

function renderAimHint() {
  const hint = $('stageHint');
  hint.classList.toggle('is-precision', S.precision);
  let msg;
  if (!canAct()) msg = '拖动可自由调整观察视角 · 滚轮缩放 · 1/2/3 切换视角';
  else if (S.precision) msg = '精瞄已开启 · 拖动水平微调或用 ←/→ 方向键';
  else if (S.cameraMode === 'fp') msg = '左右拖动瞄准 · 上下调视角 · 左侧拉杆或空格击球';
  else if (S.cameraMode === 'top') msg = inMatch() ? '点击或拖动台面瞄准' : '点击台面瞄准 · 拖动球摆位 · 双击加删球';
  else msg = '左键环视球台 · 右键或 Shift+拖动调整瞄准';
  if (hint.textContent !== msg) hint.textContent = msg;
}

function updateAimOut() {
  let a = S.aim * DEG;
  a = ((a % 360) + 360) % 360;
  $('aimOut').textContent = `${(Number(a.toFixed(2)) % 360).toFixed(2)}°`;
  renderAimHint();
}

function syncControls() {
  const v = S.ballSpeed;
  const pos = speedToPos(v);
  const ratio = 0.08 + 0.92 * (pos / 1000);
  $('powerFill').style.height = (0.90 * (pos / 1000) * 100).toFixed(1) + '%';
  $('powerKnob').style.top = (ratio * 100).toFixed(1) + '%';
  $('powerTrack').setAttribute('aria-valuemax', String(speedLimit()));
  $('powerTrack').setAttribute('aria-valuenow', v.toFixed(2));
  $('power').value = pos;
  $('powerOut').textContent = `${v.toFixed(2)} m/s`;
  $('powerClass').textContent = speedClass(v);

  const roll = ((5 / 7) * v) ** 2 / (2 * S.phys.mu_r * G);
  $('powerRange').value = breakPower() ? 'break' : 'normal';
  $('powerDesc').textContent = v >= 3 || S.elev >= 15
    ? `中杆初速上限 ${speedLimit()} m/s`
    : `进入滚动后约再滚 ${roll.toFixed(1)} m`;
  $('elev').value = S.elev;
  $('elevOut').textContent = `${S.elev.toFixed(1)}°`;
  const extra = [S.elev > 0 ? `抬杆 ${S.elev.toFixed(1)}°` : '', breakPower() ? '开球力度' : ''].filter(Boolean);
  $('strokeBadge').textContent = extra.join(' · ');
  $('strokeBadge').hidden = !extra.length;
  updateAimOut();
}

function adjustStroke(key, step) {
  if (!canAct()) return;
  if (key === 'aim') S.aim += step / DEG;
  else if (key === 'elev') S.elev = clamp(S.elev + step, 0, 35);
  else if (key === 'power') S.ballSpeed = clamp(S.ballSpeed + step, V_MIN, speedLimit());
  else {
    const other = key === 'side' ? S.height : S.side;
    const limit = Math.sqrt(Math.max(0, MISCUE_LIMIT ** 2 - other ** 2));
    S[key] = clamp(S[key] + step, -limit, limit);
    renderHitInfo();
  }
  syncControls();
  schedulePredict();
}

function setTab(name, { refresh = true } = {}) {
  const previous = S.tab;
  S.tab = name;
  document.querySelectorAll('#tabs button').forEach((b) => {
    b.classList.toggle('on', b.dataset.tab === name);
    b.setAttribute('aria-pressed', String(b.dataset.tab === name));
  });
  document.querySelectorAll('.pane').forEach((p) => { p.hidden = p.id !== 'tab-' + name; });
  if (!refresh || previous === name) return;
  if (S.pred && !S.anim && (name === 'tol' || previous === 'tol')) requestMC();
  syncSceneAids();
}

document.querySelectorAll('#tableSeg button').forEach((b) => b.addEventListener('click', () => {
  const key = b.dataset.table;
  if (inMatch()) {
    openMatchSetup(key);
    return;
  }
  if (key !== S.tableKey) {
    setTable(key);
    syncControls();
  }
}));
document.querySelectorAll('#modeSeg button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
document.querySelectorAll('#camSeg button').forEach((b) => b.addEventListener('click', () => setCameraMode(b.dataset.cam)));
document.querySelectorAll('#aidSeg button').forEach((b) => b.addEventListener('click', () => setAidMode(b.dataset.aid)));
$('muteBtn').addEventListener('click', toggleMute);
$('labToggle').addEventListener('click', () => toggleDrawer());
$('labClose').addEventListener('click', () => toggleDrawer(false));

$('aimPrecision').addEventListener('click', () => setAimPrecision(!S.precision));
$('shootBtn').addEventListener('click', shoot);
$('undoBtn').addEventListener('click', undo);
$('resetBtn').addEventListener('click', () => (inMatch() ? openMatchSetup() : setLayout(S.layoutKey)));
$('calledPocketSel').addEventListener('change', (e) => {
  S.calledPocket = +e.target.value;
  S.calledPocketManual = true;
  syncSceneAids();
});
$('concedeBtn').addEventListener('click', () => {
  if (!inMatch() || S.game.over || isCpuTurn() || S.anim) return;
  concedeFrame(S.game, S.game.turn);
  if (S.game.winner >= 0) S.series.wins[S.game.winner]++;
  renderScoreboard();
  renderMatchLog();
  showGameOver();
  renderHUD();
});
$('foulPlaySelf').addEventListener('click', () => {
  if (!inMatch()) return;
  S.game.pendingFoulChoice = false;
  renderHUD();
});
$('foulPassBack').addEventListener('click', () => {
  if (!inMatch() || !S.game.pendingFoulChoice) return;
  passTurnBack(S.game);
  renderScoreboard();
  renderMatchLog();
  predict();
  if (isCpuTurn()) cpuTurn();
});
$('layoutSel').addEventListener('change', (e) => setLayout(e.target.value));
$('playback').addEventListener('change', (e) => { S.playback = +e.target.value; });

$('power').addEventListener('input', (e) => {
  if (!canAct()) return;
  S.ballSpeed = posToSpeed(+e.target.value);
  syncControls();
  schedulePredict();
});
$('powerRange').addEventListener('change', (e) => {
  if (!canAct() || inMatch()) return;
  S.powerRange = e.target.value;
  S.ballSpeed = Math.min(S.ballSpeed, speedLimit());
  syncControls();
  schedulePredict();
});
$('elev').addEventListener('input', (e) => {
  if (!canAct()) return;
  S.elev = +e.target.value;
  syncControls();
  schedulePredict();
});
$('elevReset').addEventListener('click', () => adjustStroke('elev', -S.elev));

$('noiseSel').addEventListener('change', (e) => { S.noiseKey = e.target.value; requestMC(); renderMC(); renderHUD(); syncSceneAids(); });
$('startMatch').addEventListener('click', () => {
  const key = $('matchTableSel').value;
  $('matchDialog').close();
  if (key !== S.tableKey) {
    S.cpu.id++;
    S.anim = null;
    S.game = null;
    S.mode = 'practice';
    setTable(key);
  }
  startMatch();
});
$('oppSel').addEventListener('change', updateMatchSetup);
$('matchTableSel').addEventListener('change', updateMatchSetup);
$('matchConfigBtn').addEventListener('click', () => openMatchSetup());
$('physicsDetails').addEventListener('toggle', () => {
  $('physicsSummary').textContent = $('physicsDetails').open ? '收起物理明细' : '展开物理明细';
  renderResult();
});
$('tryLine').addEventListener('click', () => {
  if (predPending || !canAct() || !aimCorrection()) return;
  S.aim += (S.win.lo + S.win.hi) / 2;
  setAimPrecision(false);
  schedulePredict();
});
$('compareSave').addEventListener('click', () => {
  if (!canAct() || inMatch()) return;
  if (predPending) predict();
  const point = S.pred?.balls[0];
  if (!point?.on) return;
  S.comparison = { setup: setupSig(), x: point.x, y: point.y };
  renderComparison(S.pred);
  syncSceneAids();
});
$('compareClear').addEventListener('click', () => {
  S.comparison = null;
  renderComparison(S.pred);
  syncSceneAids();
});

const fineControls = document.querySelectorAll('[data-adjust]');
fineControls.forEach((button) => {
  button.addEventListener('click', () => adjustStroke(button.dataset.adjust, +button.dataset.step));
});
document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
document.querySelectorAll('#clothSeg button').forEach((b) => b.addEventListener('click', () => {
  S.cloth = b.dataset.cloth;
  document.querySelectorAll('#clothSeg button').forEach((x) => x.classList.toggle('on', x === b));
  S.phys.mu_r = CLOTH_MU[S.tableKey][S.cloth];
  buildParamPanel();
  syncControls();
  schedulePredict();
}));
for (const k of ['allPaths', 'ghost', 'window']) {
  const el = $('opt_' + k);
  el.checked = S.opts[k];
  el.addEventListener('change', () => { S.opts[k] = el.checked; syncSceneAids(); });
}
$('landingSel').value = S.opts.landing;
$('landingSel').addEventListener('change', (e) => { S.opts.landing = e.target.value; renderMC(); syncSceneAids(); });
$('bankBtn').addEventListener('click', () => startSolve('bank'));
$('kickBtn').addEventListener('click', () => startSolve('kick'));
$('targetSel').addEventListener('change', () => { S.solve = null; S.guide = null; renderSolve(); syncSceneAids(); });

// Safari light-dismiss <dialog closedby="any"> 渐进增强兜底
if (!('closedBy' in HTMLDialogElement.prototype)) {
  const dlg = $('matchDialog');
  const outside = (e) => {
    const r = dlg.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  dlg.addEventListener('pointerdown', (e) => { pressedOutside = outside(e); });
  dlg.addEventListener('pointerup', (e) => { if (pressedOutside && outside(e)) dlg.close(); });
}

const PARAMS = [
  ['mu_s', '滑动摩擦 μs', 0.005, 0.005, 1],
  ['mu_r', '滚动阻力 μr', 0.001, 0.001, 0.05],
  ['mu_sp', '侧旋衰减 μsp', 0.005, 0.005, 1],
  ['e_ball', '球-球恢复系数', 0.01, 0, 1],
  ['e_cushion', '球-库恢复系数', 0.01, 0, 1],
  ['mu_cushion', '球-库摩擦', 0.01, 0, 1],
  ['endMass', '杆头端质量（kg）', 0.001, 0.001, 0.05],
  ['tipE', '杆头恢复系数', 0.01, 0, 1],
  ['throw', '计入投掷效应', null],
  ['squirt', '计入偏杆', null],
];

function buildParamPanel() {
  const box = $('params');
  box.innerHTML = '';
  for (const [k, label, step, min, max] of PARAMS) {
    const row = document.createElement('label');
    row.className = 'param';
    const inp = document.createElement('input');
    if (step === null) {
      inp.type = 'checkbox';
      inp.checked = S.phys[k];
      inp.addEventListener('change', () => { S.phys[k] = inp.checked; schedulePredict(); });
    } else {
      inp.type = 'number';
      inp.step = step;
      inp.min = min;
      inp.max = max;
      inp.value = S.phys[k];
      inp.addEventListener('change', () => {
        const value = inp.valueAsNumber;
        if (Number.isFinite(value)) S.phys[k] = clamp(value, min, max);
        inp.value = S.phys[k];
        syncControls();
        schedulePredict();
      });
    }
    row.append(Object.assign(document.createElement('span'), { textContent: label }), inp);
    box.appendChild(row);
  }
  const btn = document.createElement('button');
  btn.textContent = '恢复默认参数';
  btn.addEventListener('click', () => {
    S.phys = { ...DEFAULT_PHYS[S.tableKey], mu_r: CLOTH_MU[S.tableKey][S.cloth] };
    buildParamPanel();
    syncControls();
    schedulePredict();
  });
  box.appendChild(btn);
}

// ---------------- 视口尺寸与主渲染循环 ----------------

function resizeViewport() {
  const w = viewport.clientWidth;
  const h = viewport.clientHeight;
  if (w > 0 && h > 0) scene3d.resize(w, h);
  drawHitPoint();
}
new ResizeObserver(resizeViewport).observe($('stage3d'));
window.addEventListener('resize', resizeViewport);

function tick(now) {
  if (S.anim) stepAnimation(now);
  scene3d.renderFrame(now, {
    balls: S.balls,
    aim: S.aim,
    side: S.side,
    height: S.height,
    elev: S.elev,
    isAnim: !!S.anim,
    animRes: S.anim?.res ?? null,
    animT: S.anim?.t ?? 0,
    drag: !!S.drag,
    matchOver: !!(inMatch() && S.game.over),
    hideCue: isCpuTurn() || S.cpu.busy,
    cameraMode: activeCameraMode(),
    aidLevel: aid(),
    table: S.table,
    pred: S.anim ? S.anim.res : S.pred,
    opts: S.opts,
    hoverBall: S.hoverBall,
    canDragHover: S.hoverBall >= 0 && canDrag(S.hoverBall),
    ballInHand: inMatch() && S.game.ballInHand && !isCpuTurn() && !S.game.over ? S.game.ballInHand : null,
    win: S.win,
    mc: S.mc,
    tab: S.tab,
    landingEllipse: landingEllipse(),
    guide: S.guide && S.guide.sig === ballsSig() ? S.guide : null,
    comparison: comparisonForSetup(),
    calledPocket: isHumanOnEight() ? S.calledPocket : -1,
  });
  requestAnimationFrame(tick);
}

setInterval(() => {
  const el = $('status');
  let txt;
  if (S.anim) txt = '击球中…';
  else if (S.message) txt = S.message;
  else if (inMatch() && S.game.over) txt = '本局结束';
  else txt = '';
  if (el.textContent !== txt) el.textContent = txt;
  el.hidden = !txt;
}, 120);

function fillLevelSelects() {
  const lv = LEVEL_ORDER.map((k) => [k, NOISE_LEVELS[k]]);
  const desc = (n) => `瞄准 ${n.aimDeg}° · 击打点 ${n.tipMM} mm · 力度 ${n.speedPct}%`;
  $('noiseSel').innerHTML = '<option value="off">关闭</option>' + lv.map(([k, n]) => `<option value="${k}" title="${desc(n)}">${n.name}</option>`).join('');
  $('noiseSel').value = S.noiseKey;
  $('oppSel').innerHTML = lv.map(([k, n]) => `<option value="cpu-${k}">电脑（${n.name}）</option>`).join('') +
    '<option value="human">本地双人</option>' +
    ['elite', 'pro'].map((k) => `<option value="watch-${k}">观战：电脑对电脑（${NOISE_LEVELS[k].name}）</option>`).join('');
  $('oppSel').value = 'cpu-club';
  $('humanNoiseSel').innerHTML = '<option value="off">无（按瞄准精确出杆）</option>' + lv.map(([k, n]) => `<option value="${k}">${n.name}</option>`).join('');
}

window.cuelab = { S, predict, startMatch, setMode, setTable, setCameraMode, setAidMode, shoot, cpuTurn, scene3d };

const enterLandscapeBtn = $('enterLandscapeBtn');
if (document.fullscreenEnabled && document.documentElement.requestFullscreen) {
  enterLandscapeBtn.hidden = false;
  enterLandscapeBtn.addEventListener('click', async () => {
    try {
      await document.documentElement.requestFullscreen();
      await screen.orientation?.lock?.('landscape');
    } catch {
      document.body.dataset.allowPortrait = 'true';
    }
    resizeViewport();
  });
}
$('dismissLandscapeBtn').addEventListener('click', () => {
  document.body.dataset.allowPortrait = 'true';
  resizeViewport();
});

fillLevelSelects();
setTable(S.tableKey);
updateModeUI();
setTab('detail');
syncControls();
resizeViewport();
requestAnimationFrame(tick);
