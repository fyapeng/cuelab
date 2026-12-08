// 电脑对手。思路与常见的台球 AI 相同：
//   1. 枚举“目标球 × 袋口”的直接进攻线路，用几何难度（切角、距离、进袋角度、是否被挡）粗筛；
//   2. 对较好的线路尝试多种力度和高低杆，每种完整模拟一次，要求目标球进袋且不犯规，
//      再用“母球停点处下一杆的难度”评估走位；
//   3. 对最好的几种方案加入出杆误差重复模拟，估计真实进球率，综合进球率和走位选出一杆；
//   4. 直接进攻的把握不够时，考虑一库翻袋：镜像法给出几何线路，物理扫描找到真正能进的瞄准区间；
//   5. 找不到靠谱的进攻时打防守：合法碰到目标球，并让对手的下一杆尽量难；
//      被做了斯诺克、直线碰不到目标球时，用一库解球。
// 自由球时先在允许区域内挑几个好的母球位置，再分别规划。

import { simulate } from '../physics/sim.js';
import { strike } from '../physics/cue.js';
import { perturbShot, makeRng } from '../physics/noise.js';
import { bankCandidates, kickCandidates, solveCandidate } from '../physics/solver.js';
import { snookerSpots } from '../layouts.js';

export function cueSpeedFor(ballSpeed, table, P) {
  return (ballSpeed * (1 + table.m / P.cueMass)) / (1 + P.tipE);
}

function run(table, P, balls, shot) {
  const { ball } = strike(balls[0], table, P, shot);
  return simulate([ball, ...balls.slice(1)], table, P, { record: false, maxTime: 25 });
}

/** 线段 A→B 是否被除 skip 外的球挡住（与球心距离小于 2R） */
function blocked(ax, ay, bx, by, balls, skip, R) {
  const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
  for (let i = 0; i < balls.length; i++) {
    if (skip.includes(i) || balls[i].on === false) continue;
    const b = balls[i];
    let t = ((b.x - ax) * dx + (b.y - ay) * dy) / L2;
    t = Math.max(0, Math.min(1, t));
    if (Math.hypot(ax + dx * t - b.x, ay + dy * t - b.y) < 2 * R - 1e-4) return true;
  }
  return false;
}

/** 从母球位置 (cx, cy) 出发、对 targets 中各球的直接进攻线路，按 ease（越大越好打）排序 */
export function directShots(table, balls, cx, cy, targets, values = null) {
  const R = table.R;
  const out = [];
  for (const t of targets) {
    const T = balls[t];
    if (!T || T.on === false) continue;
    for (let k = 0; k < table.pockets.length; k++) {
      const p = table.pockets[k];
      const ax = p.mx + p.nx * R * 0.3, ay = p.my + p.ny * R * 0.3;
      let dx = ax - T.x, dy = ay - T.y;
      const d2 = Math.hypot(dx, dy);
      dx /= d2; dy /= d2;
      const approach = Math.acos(Math.max(-1, Math.min(1, dx * p.nx + dy * p.ny)));
      if (approach > (p.corner ? 62 : 48) * (Math.PI / 180)) continue;
      const gx = T.x - 2 * R * dx, gy = T.y - 2 * R * dy;
      if (gx < R || gx > table.L - R || gy < R || gy > table.W - R) continue;
      const ux = gx - cx, uy = gy - cy;
      const d1 = Math.hypot(ux, uy);
      if (d1 < 1e-3) continue;
      const cosCut = (ux * dx + uy * dy) / d1;
      if (cosCut < Math.cos((78 * Math.PI) / 180)) continue;
      if (blocked(cx, cy, gx, gy, balls, [0, t], R)) continue;
      if (blocked(T.x, T.y, ax, ay, balls, [0, t], R)) continue;
      const ease = (cosCut ** 1.5 * Math.cos(approach) ** 0.5) / ((0.35 + d1) * (0.35 + d2));
      const w = values ? 0.6 + 0.4 * (values[t] / 7) : 1;
      out.push({ t, k, aim: Math.atan2(uy, ux), ease, score: ease * w, cut: Math.acos(Math.min(1, cosCut)), d1, d2, dir: Math.atan2(dy, dx) });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

function positionValue(table, balls, targets, values) {
  const c = balls[0];
  if (!c || c.on === false) return 0;
  const ds = directShots(table, balls, c.x, c.y, targets.filter((i) => balls[i] && balls[i].on !== false), values);
  // 最好的一杆为主，第二好的一杆作为“备选”加分：走位留有余地比只有一条线路更稳
  return ds.length ? ds[0].score + 0.35 * (ds[1]?.score ?? 0) : 0;
}

/**
 * 各档电脑的思考深度。出杆误差另见 presets.js 的 NOISE_LEVELS（电脑用同名档位的误差出杆，也用它来估计进球率）。
 *   cands   每杆考虑的直接进攻线路数
 *   K       估计进球率时每个方案的模拟次数
 *   side    是否尝试左右塞；refine 是否在最好方案附近细调
 *   attack  估计进球率低于这个值时，如果有像样的防守就改打防守
 *   safetyAims  防守时每颗球尝试的厚薄数
 */
export const AI_LEVELS = {
  beginner: { cands: 4, K: 6, side: false, refine: false, attack: 0.12, safetyAims: 3, bank: false },
  amateur: { cands: 5, K: 8, side: false, refine: false, attack: 0.25, safetyAims: 5, bank: true },
  club: { cands: 7, K: 10, side: true, refine: true, attack: 0.35, safetyAims: 5, bank: true },
  pro: { cands: 8, K: 14, side: true, refine: true, attack: 0.45, safetyAims: 7, bank: true },
  elite: { cands: 9, K: 18, side: true, refine: true, attack: 0.5, safetyAims: 9, bank: true },
};
const cfgOf = (ctx) => AI_LEVELS[ctx.level] ?? AI_LEVELS.pro;
export const AI_STYLES = {
  balanced: { name: '均衡', attackOffset: 0, safetyLimit: 0.6, bank: true },
  attack: { name: '进攻型', attackOffset: -0.18, safetyLimit: 0.35, bank: true },
  defense: { name: '防守型', attackOffset: 0.52, safetyLimit: 0.9, bank: false },
};

// 力度（母球初速 m/s）× 高低杆 × 左右塞（单位 R）。前 10 组是原来的高低杆组合，后面加入左右塞。
const VARIANTS = [
  [0.8, 0, 0], [1.2, 0, 0], [1.2, 0.3, 0], [1.2, -0.35, 0], [1.8, 0, 0], [1.8, 0.3, 0], [1.8, -0.35, 0],
  [2.6, 0, 0], [2.6, -0.4, 0], [3.6, 0, 0],
  [1.2, 0, 0.3], [1.2, 0, -0.3], [1.8, 0, 0.3], [1.8, 0, -0.3], [1.8, 0.3, 0.3], [1.8, 0.3, -0.3],
  [1.8, -0.35, 0.3], [1.8, -0.35, -0.3], [2.6, 0, 0.3], [2.6, 0, -0.3],
];

const angDiff = (a, b) => {
  let d = a - b;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
};

/**
 * 修正瞄准：加塞会让母球偏离球杆方向（偏杆、弧线），球间摩擦会让目标球偏离连心线（投掷），
 * 只瞄几何假想球会打偏。这里用割线法迭代瞄准角，使目标球的实际出射方向等于指向袋口的方向。
 * 每次迭代只模拟到母球第一次碰球为止，开销很小。返回 null 表示碰不到目标球。
 */
export function correctAim(table, P, balls, shot, t, desiredDir) {
  const err = (aim) => {
    const { ball } = strike(balls[0], table, P, { ...shot, aim });
    const r = simulate([ball, ...balls.slice(1)], table, P, { record: false, stopOnFirstHit: true, maxTime: 10 });
    if (!r.firstHit || r.firstHit.obj !== t) return NaN;
    return angDiff(r.firstHit.objDir, desiredDir);
  };
  let a0 = shot.aim, e0 = err(a0);
  if (!Number.isFinite(e0)) return null;
  if (Math.abs(e0) < 2e-4) return a0;
  // 瞄准角往左偏，母球碰到目标球右侧，目标球往右走：斜率为负，量级约 D/(2R)。先按这个估计走一步
  const c = balls[0], T = balls[t];
  const D = Math.max(Math.hypot(T.x - c.x, T.y - c.y) - 2 * table.R, 2 * table.R);
  let step = (e0 * 2 * table.R) / D;
  let a1 = a0 + step, e1 = err(a1);
  for (let k = 0; k < 3 && !Number.isFinite(e1); k++) { step /= 2; a1 = a0 + step; e1 = err(a1); }
  for (let k = 0; k < 6; k++) {
    if (!Number.isFinite(e1)) return null;
    if (Math.abs(e1) < 2e-4) break;
    const slope = (e1 - e0) / (a1 - a0);
    if (!Number.isFinite(slope) || Math.abs(slope) < 1e-6) break;
    const a2 = a1 - e1 / slope;
    a0 = a1; e0 = e1;
    a1 = a2; e1 = err(a2);
  }
  return Number.isFinite(e1) && Math.abs(e1) < 0.01 ? a1 : null;
}

function potOk(res, t, ctx) {
  if (!res.balls[0].on) return false;
  if (!res.firstHit || !ctx.targets.includes(res.firstHit.obj)) return false;
  if (res.balls[t].on) return false;
  for (const f of ctx.forbidden) if (!res.balls[f].on) return false;
  return true;
}

/** 试一组出杆参数：修正瞄准 → 完整模拟 → 要求进球不犯规 → 评估走位 */
function tryStroke(ctx, balls, cand, v, h, sd) {
  const { table, phys: P } = ctx;
  const base = { aim: cand.aim, speed: cueSpeedFor(v, table, P), side: sd, height: h, elev: 0 };
  const aim = correctAim(table, P, balls, base, cand.t, cand.dir);
  if (aim === null) return null;
  const shot = { ...base, aim };
  const res = run(table, P, balls, shot);
  if (!potOk(res, cand.t, ctx)) return null;
  const next = ctx.nextTargets(cand.t).filter((i) => res.balls[i].on);
  const pos = next.length ? positionValue(table, res.balls, next, ctx.values) : 0.5;
  return { cand, shot, ballSpeed: v, pos, pre: cand.score * (0.4 + pos) };
}

function scoreStroke(ctx, balls, f, rng) {
  const K = cfgOf(ctx).K;
  let ok = 0;
  for (let k = 0; k < K; k++) {
    const s = perturbShot(f.shot, ctx.noise, ctx.table.R, rng);
    if (potOk(run(ctx.table, ctx.phys, balls, s), f.cand.t, ctx)) ok++;
  }
  f.p = ok / K;
  const val = ctx.values ? ctx.values[f.cand.t] : 1;
  f.score = f.p * (1 + 0.15 * val + 2.5 * Math.min(f.pos, 1.5)) - (1 - f.p) * 0.4;
  return f;
}

/** 在最好的方案附近对力度、高低杆、左右塞各做一轮小范围调整，更好就采用 */
function refineStroke(ctx, balls, best, rng) {
  let cur = best;
  const tweaks = [
    [cur.ballSpeed * 0.85, cur.shot.height, cur.shot.side],
    [cur.ballSpeed * 1.15, cur.shot.height, cur.shot.side],
    [cur.ballSpeed, cur.shot.height + 0.15, cur.shot.side],
    [cur.ballSpeed, cur.shot.height - 0.15, cur.shot.side],
    [cur.ballSpeed, cur.shot.height, cur.shot.side + 0.15],
    [cur.ballSpeed, cur.shot.height, cur.shot.side - 0.15],
  ];
  for (const [v, h, sd] of tweaks) {
    if (Math.hypot(h, sd) > 0.5) continue; // 不超出滑杆界限
    const f = tryStroke(ctx, balls, best.cand, v, h, sd);
    if (!f || f.pre < cur.pre * 0.9) continue;
    scoreStroke(ctx, balls, f, rng);
    if (f.score > cur.score) cur = f;
  }
  return cur;
}

function planFrom(ctx, balls, rng, opts = {}) {
  const cfg = cfgOf(ctx);
  const refine = opts.refine ?? cfg.refine;
  const nCands = opts.nCands ?? cfg.cands;
  const { table } = ctx;
  const c = balls[0];
  const cands = directShots(table, balls, c.x, c.y, ctx.targets, ctx.values).slice(0, nCands);
  const variants = cfg.side ? VARIANTS : VARIANTS.filter((v) => v[2] === 0);
  const found = [];
  for (const cand of cands) {
    for (const [v, h, sd] of variants) {
      const f = tryStroke(ctx, balls, cand, v, h, sd);
      if (f) found.push(f);
    }
  }
  found.sort((a, b) => b.pre - a.pre);
  let best = null;
  for (const f of found.slice(0, 6)) {
    scoreStroke(ctx, balls, f, rng);
    if (!best || f.score > best.score) best = f;
  }
  if (best && refine) best = refineStroke(ctx, balls, best, rng);
  return best;
}

function countVisibleTargets(table, balls, cue, targets) {
  if (!cue || cue.on === false || !targets.length) return 0;
  const R = table.R;
  let visible = 0;
  for (const ti of targets) {
    const T = balls[ti];
    if (!T || T.on === false) continue;
    const dx = T.x - cue.x, dy = T.y - cue.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-6) { visible++; continue; }
    const nx = -dy / dist, ny = dx / dist;
    let canSee = false;
    for (const off of [0, -0.8 * R, 0.8 * R, -1.55 * R, 1.55 * R]) {
      if (!blocked(cue.x, cue.y, T.x + nx * off, T.y + ny * off, balls, [0, ti], R)) {
        canSee = true;
        break;
      }
    }
    if (canSee) visible++;
  }
  return visible;
}

function safetyFrom(ctx, balls) {
  const { table, phys: P } = ctx;
  const R = table.R;
  const c = balls[0];
  const ts = ctx.targets
    .map((i) => ({ i, d: Math.hypot(balls[i].x - c.x, balls[i].y - c.y) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, 6);
  const snookerHunt = (ctx.gameKind === 'snooker' && (ctx.snookersNeeded ?? 0) > 0) ||
    (ctx.gameKind === 'pool' && ctx.oppFouls === 2);
  let best = null;
  for (const { i, d } of ts) {
    const base = Math.atan2(balls[i].y - c.y, balls[i].x - c.x);
    const n = snookerHunt ? Math.max(cfgOf(ctx).safetyAims, 9) : cfgOf(ctx).safetyAims;
    const offs = Array.from({ length: n }, (_, k) => (n === 1 ? 0 : -0.9 + (1.8 * k) / (n - 1)));
    const speeds = snookerHunt ? [0.6, 1.0, 1.5, 2.2] : (n >= 7 ? [0.7, 1.2, 2.0, 3.0] : [0.9, 1.6, 2.6]);
    for (const off of offs) {
      const aim = base + Math.asin(Math.max(-0.99, Math.min(0.99, (off * 2 * R) / Math.max(d, 2 * R))));
      for (const v of speeds) {
        const shot = { aim, speed: cueSpeedFor(v, table, P), side: 0, height: 0, elev: 0 };
        const res = run(table, P, balls, shot);
        if (!res.balls[0].on || !res.firstHit || !ctx.targets.includes(res.firstHit.obj)) continue;
        if (ctx.forbidden.some((f) => !res.balls[f].on)) continue;
        const anyPot = res.balls.some((b, k) => k > 0 && !b.on);
        const rail = res.events.some((e) => e.t >= res.firstHit.t && e.type === 'cushion');
        if (ctx.gameKind !== 'snooker' && !rail && !anyPot) continue;
        const opp = ctx.oppTargets.filter((k) => res.balls[k].on);
        const oppEase = positionValue(table, res.balls, opp, ctx.values);
        const vis = countVisibleTargets(table, res.balls, res.balls[0], opp);
        const snookerBonus = vis === 0 ? (snookerHunt ? 5.5 : 2.8) : 0;
        const avoidPot = ctx.gameKind === 'snooker' && (ctx.snookersNeeded ?? 0) > 0 &&
          (ctx.phase === 'sequence' || (ctx.remaining ?? 99) <= 27);
        const potTerm = avoidPot ? (anyPot ? -4.0 : 0) : (anyPot ? 0.3 : 0);
        const score = -oppEase + snookerBonus + potTerm;
        if (!best || score > best.score) best = { shot, ballSpeed: v, score, oppEase, snookered: vis === 0 };
      }
    }
  }
  return best;
}

/** 九球借吻/传球进 9 号球探测 */
function comboNineFrom(ctx, balls, rng) {
  if (ctx.gameKind !== 'pool' || !(ctx.nineIndex > 0) || ctx.targets.length !== 1) return null;
  const ti = ctx.targets[0];
  const ni = ctx.nineIndex;
  if (ti === ni) return null;
  const T = balls[ti], N = balls[ni], c = balls[0];
  if (!T || T.on === false || !N || N.on === false) return null;
  const { table, phys: P } = ctx;
  const R = table.R;
  let best = null;
  for (let k = 0; k < table.pockets.length; k++) {
    const p = table.pockets[k];
    const ax = p.mx + p.nx * R * 0.3, ay = p.my + p.ny * R * 0.3;
    let dx = ax - N.x, dy = ay - N.y;
    const dN = Math.hypot(dx, dy);
    dx /= dN; dy /= dN;
    const approach = Math.acos(Math.max(-1, Math.min(1, dx * p.nx + dy * p.ny)));
    if (approach > (p.corner ? 55 : 44) * DEG) continue;
    // 希望目标球 T 去撞 9 号球的假想点 gn
    const gnx = N.x - 2 * R * dx, gny = N.y - 2 * R * dy;
    let tx = gnx - T.x, ty = gny - T.y;
    const dT = Math.hypot(tx, ty);
    if (dT < 1e-3 || dT > 1.2) continue;
    tx /= dT; ty /= dT;
    const cos2 = tx * dx + ty * dy;
    if (cos2 < Math.cos(50 * DEG)) continue;
    const gx = T.x - 2 * R * tx, gy = T.y - 2 * R * ty;
    const ux = gx - c.x, uy = gy - c.y;
    const d1 = Math.hypot(ux, uy);
    if (d1 < 1e-3 || (ux * tx + uy * ty) / d1 < Math.cos(52 * DEG)) continue;
    if (blocked(c.x, c.y, gx, gy, balls, [0, ti], R)) continue;
    if (blocked(T.x, T.y, gnx, gny, balls, [0, ti, ni], R)) continue;
    if (blocked(N.x, N.y, ax, ay, balls, [0, ti, ni], R)) continue;
    const dir = Math.atan2(ty, tx);
    for (const v of [1.6, 2.4]) {
      const base = { aim: Math.atan2(uy, ux), speed: cueSpeedFor(v, table, P), side: 0, height: 0, elev: 0 };
      const aim = correctAim(table, P, balls, base, ti, dir);
      if (aim === null) continue;
      const shot = { ...base, aim };
      const res = run(table, P, balls, shot);
      if (!res.balls[0].on || res.firstHit?.obj !== ti || res.balls[ni].on) continue;
      const pRate = successRate(ctx, balls, shot, (r) => r.balls[0].on && r.firstHit?.obj === ti && !r.balls[ni].on, rng, 8);
      if (pRate >= 0.375 && (!best || pRate > best.p)) {
        best = { kind: 'combo9', shot, ballSpeed: v, p: pRate, score: pRate * 4, pocket: k };
      }
    }
  }
  return best;
}

const DEG = Math.PI / 180;

/** 估计一杆在出杆误差下的成功率 */
function successRate(ctx, balls, shot, ok, rng, K = 10) {
  let n = 0;
  for (let k = 0; k < K; k++) if (ok(run(ctx.table, ctx.phys, balls, perturbShot(shot, ctx.noise, ctx.table.R, rng)))) n++;
  return n / K;
}

/**
 * 一库翻袋：对每个目标球的几何候选（镜像法），先用路线是否被挡、切角和距离粗筛，
 * 再用求解器在两种力度下做物理扫描，取能进的瞄准区间中点，最后估计误差下的成功率。
 */
export function bankFrom(ctx, balls, rng) {
  const { table, phys: P } = ctx;
  const R = table.R;
  const c = balls[0];
  let cands = [];
  for (const t of ctx.targets) {
    const T = balls[t];
    for (const k of bankCandidates(balls, table, t)) {
      const p = table.pockets[k.pocket];
      if (blocked(c.x, c.y, k.ghost[0], k.ghost[1], balls, [0, t], R)) continue;
      if (blocked(T.x, T.y, k.railHit[0], k.railHit[1], balls, [0, t], R)) continue;
      if (blocked(k.railHit[0], k.railHit[1], p.mx, p.my, balls, [0, t], R)) continue;
      cands.push({ ...k, t });
    }
  }
  cands.sort((a, b) => a.cut / 45 + a.D - (b.cut / 45 + b.D));
  cands = cands.slice(0, 4);
  let best = null;
  for (const cand of cands) {
    for (const v of [1.6, 2.6]) {
      const base = { aim: cand.geomAim, speed: cueSpeedFor(v, table, P), side: 0, height: 0, elev: 0 };
      const sol = solveCandidate(balls, table, P, base, cand.t, cand);
      if (!sol) continue;
      const shot = { ...base, aim: sol.aim };
      const res = run(table, P, balls, shot);
      if (!potOk(res, cand.t, ctx)) continue;
      const next = ctx.nextTargets(cand.t).filter((i) => res.balls[i].on);
      const pos = next.length ? positionValue(table, res.balls, next, ctx.values) : 0.5;
      const p = successRate(ctx, balls, shot, (r) => potOk(r, cand.t, ctx) && !r.balls[cand.t].on && r.balls[cand.t].pocket === cand.pocket, rng);
      const val = ctx.values ? ctx.values[cand.t] : 1;
      const score = p * (1 + 0.15 * val + 2.5 * Math.min(pos, 1.5)) - (1 - p) * 0.4;
      if (!best || score > best.score) {
        best = {
          kind: 'bank', shot, ballSpeed: v, p, pos, score, width: sol.width,
          guide: { type: 'bank', rail: cand.rail, railHit: cand.railHit, mirror: cand.mirror, pocket: cand.pocket, ti: cand.t },
        };
      }
    }
  }
  return best;
}

/**
 * 一库解球：直线碰不到任何目标球时，对最近的几颗目标球按镜像法找吃一库后先碰到它的线路，
 * 合法（碰球后有球碰库或进袋、母球不落袋、不打进禁止的球）的方案里选对手最难打的。
 */
export function kickFrom(ctx, balls) {
  const { table, phys: P } = ctx;
  const c = balls[0];
  const ts = ctx.targets
    .map((i) => ({ i, d: Math.hypot(balls[i].x - c.x, balls[i].y - c.y) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, 4);
  let best = null;
  for (const { i } of ts) {
    for (const cand of kickCandidates(balls, table, i)) {
      for (const v of [1.6, 2.6]) {
        const base = { aim: cand.geomAim, speed: cueSpeedFor(v, table, P), side: 0, height: 0, elev: 0 };
        const sol = solveCandidate(balls, table, P, base, i, cand);
        if (!sol) continue;
        const shot = { ...base, aim: sol.aim };
        const res = run(table, P, balls, shot);
        if (!res.balls[0].on || !res.firstHit || !ctx.targets.includes(res.firstHit.obj)) continue;
        if (ctx.forbidden.some((f) => !res.balls[f].on)) continue;
        const anyPot = res.balls.some((b, k) => k > 0 && !b.on);
        const rail = res.events.some((e) => e.t > res.firstHit.t && e.type === 'cushion');
        if (ctx.gameKind !== 'snooker' && !rail && !anyPot) continue;
        const opp = ctx.oppTargets.filter((k) => res.balls[k].on);
        const oppEase = positionValue(table, res.balls, opp, ctx.values);
        // 容错越宽越好：窗口每宽 1° 相当于对手难度降低 0.3
        const score = -oppEase + (anyPot ? 0.3 : 0) + 0.3 * Math.min(sol.width / DEG, 3);
        if (!best || score > best.score) {
          best = {
            kind: 'kick', shot, ballSpeed: v, score, oppEase, width: sol.width,
            guide: { type: 'kick', rail: cand.rail, railHit: cand.railHit, mirror: cand.mirror, ti: i },
          };
        }
      }
    }
  }
  return best;
}

function handPositions(ctx, balls) {
  const { table } = ctx;
  const R = table.R;
  const pts = [];
  const free = (x, y) => balls.every((b, i) => i === 0 || b.on === false || Math.hypot(b.x - x, b.y - y) > 2.1 * R);
  // 每条直接线路“正后方”若干位置（小切角、距离适中）
  for (const t of ctx.targets) {
    const T = balls[t];
    for (const p of table.pockets) {
      let dx = p.mx - T.x, dy = p.my - T.y;
      const L = Math.hypot(dx, dy);
      dx /= L; dy /= L;
      for (const dist of [0.22, 0.4, 0.65]) {
        for (const a of [-0.35, -0.15, 0.15, 0.35]) {
          const ca = Math.cos(a), sa = Math.sin(a);
          const rx = dx * ca - dy * sa, ry = dx * sa + dy * ca;
          pts.push([T.x - 2 * R * dx - rx * dist, T.y - 2 * R * dy - ry * dist]);
        }
      }
    }
  }
  for (let i = 1; i < 10; i++) for (let j = 1; j < 5; j++) pts.push([(table.L * i) / 10, (table.W * j) / 5]);
  const scored = [];
  for (const [x, y] of pts) {
    if (!ctx.inRegion(x, y) || !free(x, y)) continue;
    const ds = directShots(table, balls, x, y, ctx.targets, ctx.values);
    if (ds.length) scored.push({ x, y, s: ds[0].score });
  }
  scored.sort((a, b) => b.s - a.s);
  const picked = [];
  for (const s of scored) {
    if (picked.every((p) => Math.hypot(p.x - s.x, p.y - s.y) > 0.15)) picked.push(s);
    if (picked.length >= 4) break;
  }
  return picked;
}

function openingLeaveCost(ctx, balls, res, baulk) {
  const { table, targets, forbidden } = ctx;
  const cue = res.balls[0];
  if (!cue.on || !targets.includes(res.firstHit?.obj) || forbidden.some((index) => !res.balls[index].on)) return Infinity;
  const loose = targets.reduce((count, index) => {
    const red = res.balls[index], start = balls[index];
    if (!red.on) return count + 2;
    return count + Number(Math.hypot(red.x - start.x, red.y - start.y) > 0.18);
  }, 0);
  const replies = directShots(table, res.balls, cue.x, cue.y, targets);
  const bestReply = replies[0]?.ease ?? 0;
  const potRisk = 12 * bestReply + 4 * (replies[1]?.ease ?? 0) + 2 * Number(bestReply > 0.15);
  return 1.3 * (cue.x - table.R) / baulk + (cue.x > baulk ? 1 : 0) + potRisk + 0.25 * loose;
}

function snookerOpeningFrom(ctx) {
  const { table, phys, balls, targets } = ctx;
  if (!ctx.inRegion || targets.length < 2) return null;
  const { baulk } = snookerSpots(table);
  const reds = targets.slice().sort((a, b) => balls[a].y - balls[b].y);
  const startSide = balls[0].y < table.W / 2 ? -1 : 1;
  const clothScale = Math.sqrt(phys.mu_r / 0.007) * (0.82 / phys.e_cushion);
  const speeds = [2, 2.2, 2.45, 2.65, 2.85, 3.2].map((speed) => speed * clothScale).filter((speed) => speed <= 4.5);
  const candidates = [];
  for (const side of [startSide, -startSide]) {
    const redIndex = side < 0 ? reds[0] : reds.at(-1);
    const red = balls[redIndex];
    for (const offset of [0.105, 0.20]) {
      const x = baulk - 0.025, y = table.W / 2 + side * offset;
      if (!ctx.inRegion(x, y) || balls.slice(1).some((ball) => ball.on && Math.hypot(ball.x - x, ball.y - y) < 2 * table.R)) continue;
      const cue = { ...balls[0], x, y };
      const setup = [cue, ...balls.slice(1)];
      const base = Math.atan2(red.y - y, red.x - x);
      const dist = Math.hypot(red.y - y, red.x - x);
      for (const cutOffset of [0.78, 0.88, 0.95, 0.98]) {
        const aim = base + side * Math.asin(cutOffset * 2 * table.R / dist);
        for (const spin of [0, 0.16 * side, -0.16 * side]) {
          for (const speed of speeds) {
            const shot = { aim, speed: cueSpeedFor(speed, table, phys), side: spin, height: 0, elev: 0 };
            shot.aim -= strike(cue, table, phys, shot).info.squirtDeg * DEG;
            const res = run(table, phys, setup, shot);
            if (res.firstHit?.obj !== redIndex) continue;
            const cost = openingLeaveCost(ctx, setup, res, baulk);
            if (Number.isFinite(cost)) candidates.push({ shot, ballSpeed: speed, cue: [x, y], setup, cost });
          }
        }
      }
    }
    if (candidates.length) break;
  }
  const scoreTrials = (candidate, count, seed) => {
    const rng = makeRng(seed);
    for (let trial = 0; trial < count; trial++) {
      const shot = perturbShot(candidate.shot, ctx.noise, table.R, rng);
      const cost = openingLeaveCost(ctx, candidate.setup, run(table, phys, candidate.setup, shot), baulk);
      candidate.trials.push(Number.isFinite(cost) ? cost : 20);
    }
    const average = candidate.trials.reduce((sum, cost) => sum + cost, 0) / candidate.trials.length;
    candidate.risk = average + 0.2 * Math.max(...candidate.trials) + 0.35 * candidate.cost;
  };
  const shortlist = candidates.sort((a, b) => a.cost - b.cost).slice(0, 18);
  for (const candidate of shortlist) {
    candidate.trials = [];
    scoreTrials(candidate, 4, 721);
  }
  const finalists = shortlist.sort((a, b) => a.risk - b.risk).slice(0, 5);
  for (const candidate of finalists) scoreTrials(candidate, Math.max(6, cfgOf(ctx).K - 4), 1753);
  finalists.sort((a, b) => a.risk - b.risk);
  if (!finalists.length) return null;
  const { shot, ballSpeed, cue } = finalists[0];
  return { kind: 'snooker-opening', shot, ballSpeed, cue };
}

function evalBreakOutcome(ctx, res, table) {
  const cue = res.balls[0];
  if (!cue.on || !res.firstHit) return { legal: false, pottedCount: 0, score: -18 };
  if (ctx.gameKind === 'pool' && ctx.targets?.length && !ctx.targets.includes(res.firstHit.obj)) {
    return { legal: false, pottedCount: 0, score: -18 };
  }
  const potted = res.balls.slice(1).filter((b) => b.on === false);
  const railBalls = new Set(res.events.filter((e) => e.type === 'cushion' && e.i > 0).map((e) => e.i)).size;
  if (potted.length === 0 && railBalls < 4) return { legal: false, pottedCount: 0, score: -10 };
  const objPots = ctx.gameKind === 'eight' ? potted.filter((b) => b.num !== 8).length : potted.length;
  const dxCenter = Math.abs(cue.x - table.L * 0.45) / table.L;
  const dyCenter = Math.abs(cue.y - table.W * 0.5) / table.W;
  const centerBonus = Math.max(0, 2.2 - 3 * (dxCenter + dyCenter));
  const score = 14 * (objPots > 0 ? 1 : 0) + 4 * Math.min(objPots, 3) + 0.7 * railBalls + centerBonus;
  return { legal: true, pottedCount: objPots, score };
}

function breakShotFrom(ctx) {
  const { table, phys, balls } = ctx;
  const rng = makeRng(ctx.seed ?? 7);
  const active = balls
    .map((b, i) => ({ b, i }))
    .filter(({ b, i }) => i > 0 && b.on !== false)
    .sort((a, b) => a.b.x - b.b.x);
  if (!active.length) return null;

  const apex = (active.find(({ b }) => b.num === 1) ?? active[0]).b;
  const row2 = active.slice(1, 3).map(({ b }) => b);
  const sideSign = rng() < 0.5 ? 1 : -1;
  const xHead = table.L / 4 - 0.02;

  const isValidSpot = (x, y) => {
    if (ctx.inRegion && !ctx.inRegion(x, y)) return false;
    return !balls.slice(1).some((b) => b.on !== false && Math.hypot(b.x - x, b.y - y) < 2 * table.R + 1e-4);
  };

  const level = ctx.level ?? 'pro';
  const eightSpeeds = { elite: [8.8, 9.4], pro: [8.8, 9.4], club: [8.4, 8.8], amateur: [7.8, 8.4], beginner: [6.4, 7.2] };
  const poolSpeeds = { elite: [8.5, 9.0], pro: [8.5, 9.0], club: [8.0, 8.6], amateur: [7.4, 8.0], beginner: [6.2, 7.0] };
  const speeds = (ctx.gameKind === 'eight' ? eightSpeeds : poolSpeeds)[level] ?? [8.6, 9.3];

  const yOffsets = ctx.gameKind === 'eight'
    ? [0.32, 0.28, 0.35, 0]
    : [0.25, 0.15, 0.3, 0];
  const candidates = [];

  for (const rawOff of yOffsets) {
    const y = table.W / 2 + sideSign * rawOff;
    if (!isValidSpot(xHead, y)) continue;
    const cue = { ...balls[0], x: xHead, y };
    const setup = [cue, ...balls.slice(1)];
    const aim = Math.atan2(apex.y - y, apex.x - xHead);
    for (const v of speeds) {
      const shot = { aim, speed: cueSpeedFor(v, table, phys), side: 0, height: -0.1, elev: 0 };
      const res = run(table, phys, setup, shot);
      const ev = evalBreakOutcome(ctx, res, table);
      if (ev.legal) candidates.push({ shot, ballSpeed: v, cue: [xHead, y], setup, detScore: ev.score });
    }
  }

  if (ctx.gameKind === 'eight' && row2.length) {
    const sideSecond = row2.slice().sort((a, b) => (b.y - table.W / 2) * sideSign - (a.y - table.W / 2) * sideSign)[0];
    const y = table.W / 2 + sideSign * 0.22;
    if (isValidSpot(xHead, y)) {
      const cue = { ...balls[0], x: xHead, y };
      const setup = [cue, ...balls.slice(1)];
      const aim = Math.atan2(sideSecond.y - y, sideSecond.x - xHead);
      for (const v of speeds) {
        const shot = { aim, speed: cueSpeedFor(v, table, phys), side: 0, height: -0.1, elev: 0 };
        const res = run(table, phys, setup, shot);
        const ev = evalBreakOutcome(ctx, res, table);
        if (ev.legal) candidates.push({ shot, ballSpeed: v, cue: [xHead, y], setup, detScore: ev.score });
      }
    }
  }

  if (!candidates.length) {
    const fallbackX = balls[0].x;
    const fallbackY = balls[0].y;
    const v = speeds[0];
    return {
      kind: 'break',
      shot: { aim: Math.atan2(apex.y - fallbackY, apex.x - fallbackX), speed: cueSpeedFor(v, table, phys), side: 0, height: -0.1, elev: 0 },
      ballSpeed: v,
      cue: [fallbackX, fallbackY],
    };
  }

  candidates.sort((a, b) => b.detScore - a.detScore);
  const useNoisyCheck = level === 'club' || level === 'pro' || level === 'elite';
  if (!useNoisyCheck) {
    const { shot, ballSpeed, cue } = candidates[0];
    return { kind: 'break', shot, ballSpeed, cue };
  }

  const finalists = candidates.slice(0, 3);
  for (const cand of finalists) {
    let total = 0;
    for (let k = 0; k < 4; k++) {
      const noisyShot = perturbShot(cand.shot, ctx.noise, table.R, rng);
      const res = run(table, phys, cand.setup, noisyShot);
      total += evalBreakOutcome(ctx, res, table).score;
    }
    cand.avgScore = total / 4;
  }
  finalists.sort((a, b) => b.avgScore - a.avgScore);
  const { shot, ballSpeed, cue } = finalists[0];
  return { kind: 'break', shot, ballSpeed, cue };
}

/**
 * ctx: { table, phys, balls, targets, forbidden, oppTargets, values, noise,
 *        nextTargets(t) → 打进 t 之后下一杆的目标球, inRegion(x,y) | null（非自由球时为 null）, seed }
 */
export function planShot(ctx) {
  if (ctx.gameKind === 'snooker' && ctx.phase !== 'respottedBlack' && !ctx.prefer147) {
    const needed = ctx.snookersNeeded ?? 0;
    if (needed >= 4 || (ctx.phase === 'sequence' && needed >= 3)) {
      return {
        kind: 'concede',
        reason: `落后 ${ctx.snookerDeficit} 分（台面剩余 ${ctx.remaining} 分，需 ${needed} 杆斯诺克）`,
      };
    }
  }
  if (ctx.gameKind === 'snooker' && ctx.canPassBack) {
    const vis = countVisibleTargets(ctx.table, ctx.balls, ctx.balls[0], ctx.targets);
    const ds = directShots(ctx.table, ctx.balls, ctx.balls[0].x, ctx.balls[0].y, ctx.targets, ctx.values);
    if (vis === 0 || (ds[0]?.ease ?? 0) < 0.12) {
      return { kind: 'pass-back' };
    }
  }
  if (ctx.snookerOpening) {
    const opening = snookerOpeningFrom(ctx);
    if (opening) return opening;
  }
  if (ctx.breakShot && (ctx.gameKind === 'eight' || ctx.gameKind === 'pool')) {
    const brk = breakShotFrom(ctx);
    if (brk) return brk;
  }
  if (ctx.prefer147 && ctx.gameKind === 'snooker') {
    const black = ctx.balls.findIndex((b, i) => i > 0 && b.sk === 'black' && b.on !== false);
    if (black > 0 && ctx.phase === 'red') {
      // 冲击 147：打红球时走位只以黑球为目标
      return planCore({ ...ctx, style: 'balanced', nextTargets: () => [black] });
    }
    if (black > 0 && ctx.phase === 'color' && ctx.targets.includes(black)) {
      // 红球之后只打黑球；其他彩球进袋算犯规，所以一并列为禁止
      const others = ctx.targets.filter((i) => i !== black);
      const plan = planCore({ ...ctx, style: 'balanced', attackThreshold: 0.25, targets: [black], forbidden: [...ctx.forbidden, ...others] });
      if ((plan.kind === 'pot' || plan.kind === 'bank') && (plan.p ?? 0) >= 0.25) return { ...plan, for147: true };
      // 黑球打不了：147 已经没有机会，回到正常选球
    }
  }
  return planCore(ctx);
}

function planCore(ctx) {
  const rng = makeRng(ctx.seed ?? 7);
  const cfg = cfgOf(ctx);
  const style = AI_STYLES[ctx.style] ?? AI_STYLES.balanced;
  let attackThreshold = ctx.attackThreshold ?? Math.max(1 / cfg.K, cfg.attack + style.attackOffset);
  if (ctx.gameKind === 'eight' && ctx.oppOnEight) attackThreshold += 0.18;
  if (ctx.gameKind === 'snooker' && (ctx.snookerDeficit ?? 0) < 0 && -(ctx.snookerDeficit) > (ctx.remaining ?? 0)) {
    attackThreshold += 0.14;
  }
  attackThreshold = Math.min(0.85, attackThreshold);

  let balls = ctx.balls;
  let best = null;

  // 斯诺克被超分（需 1–3 杆斯诺克）：清彩阶段或需 2+ 杆时优先寻找真正挡死对手的斯诺克
  if (ctx.gameKind === 'snooker' && (ctx.snookersNeeded ?? 0) > 0 && ctx.snookersNeeded <= 3 && !ctx.inRegion) {
    if (ctx.phase === 'sequence' || ctx.snookersNeeded >= 2) {
      const hunt = safetyFrom(ctx, balls);
      if (hunt && (hunt.snookered || hunt.oppEase < 0.08)) {
        return { kind: 'snooker-hunt', ...hunt };
      }
    }
  }

  if (ctx.inRegion) {
    const positions = handPositions(ctx, balls);
    for (const p of positions) {
      const bs = balls.map((b, i) => (i === 0 ? { ...b, x: p.x, y: p.y } : b));
      const plan = planFrom(ctx, bs, rng, { refine: false, nCands: Math.min(5, cfg.cands) });
      if (plan && (!best || plan.score > best.score)) best = { ...plan, cue: [p.x, p.y], bs };
    }
    if (best && cfg.refine) {
      const cue = best.cue, bs = best.bs;
      best = { ...refineStroke(ctx, bs, best, rng), cue };
      delete best.bs;
    }
    if (!best) {
      // 没有好的进攻位置：放在区域内一个合法位置打防守
      const c = positions[0];
      if (c) balls = balls.map((b, i) => (i === 0 ? { ...b, x: c.x, y: c.y } : b));
    } else if (best.p >= attackThreshold) return { kind: 'pot', ...best, pocket: best.cand?.k ?? -1 };
    else balls = balls.map((b, i) => (i === 0 ? { ...b, x: best.cue[0], y: best.cue[1] } : b));
  } else {
    if (ctx.gameKind === 'pool') {
      const combo = comboNineFrom(ctx, balls, rng);
      if (combo && combo.p >= Math.max(0.45, attackThreshold)) return combo;
    }
    best = planFrom(ctx, balls, rng);
    if (ctx.gameKind === 'pool' && ctx.oppFouls === 2 && (!best || best.p < 0.72)) {
      const press = safetyFrom(ctx, balls);
      if (press?.snookered) return { kind: 'snooker-hunt', ...press };
    }
    if (best && best.p >= attackThreshold) return { kind: 'pot', ...best, pocket: best.cand?.k ?? -1 };
    // 直接进攻把握不够：看看一库翻袋
    const bank = cfg.bank && style.bank ? bankFrom(ctx, balls, rng) : null;
    if (bank && (!best || bank.score > best.score)) best = bank;
    if (best && best.p >= attackThreshold) return { kind: best.kind ?? 'pot', ...best, pocket: best.cand?.k ?? best.guide?.pocket ?? -1 };
  }
  // 防守；直线碰不到目标球（被做斯诺克）时一库解球
  const safe = safetyFrom(ctx, balls) ?? kickFrom(ctx, balls);
  // 进攻把握不够时，防守能让对手只剩中等以下难度的球就打防守；否则硬打
  const cue = ctx.inRegion ? [balls[0].x, balls[0].y] : undefined;
  if (safe && (!best || best.p < 0.15 || safe.oppEase < style.safetyLimit || safe.snookered)) {
    return { kind: 'safety', ...safe, cue };
  }
  if (best) return { kind: best.kind ?? 'pot', ...best, pocket: best.cand?.k ?? best.guide?.pocket ?? -1 };
  // 兜底：全球对准最近的目标球
  const c = balls[0];
  const t = ctx.targets
    .map((i) => ({ i, d: Math.hypot(balls[i].x - c.x, balls[i].y - c.y) }))
    .sort((a, b) => a.d - b.d)[0];
  const aim = t ? Math.atan2(balls[t.i].y - c.y, balls[t.i].x - c.x) : 0;
  return { kind: 'fallback', shot: { aim, speed: cueSpeedFor(1.5, ctx.table, ctx.phys), side: 0, height: 0, elev: 0 }, ballSpeed: 1.5, cue };
}
