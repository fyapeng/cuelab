// 规则与电脑对手。运行：npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { TABLES, DEFAULT_PHYS, NOISE_LEVELS } from '../src/physics/presets.js';
import { buildTable } from '../src/physics/table.js';
import { simulate } from '../src/physics/sim.js';
import { strike } from '../src/physics/cue.js';
import { LAYOUTS, poolBall, cueBall, snookerBall, snookerSpots } from '../src/layouts.js';
import { createGame, evaluateShot, applyOutcome, aiContext, ballOn, inRegion, defaultCueSpot, respotColor } from '../src/game/rules.js';
import { planShot, cueSpeedFor, bankFrom, kickFrom, directShots } from '../src/game/ai.js';
import { makeRng, perturbShot } from '../src/physics/noise.js';

const full = (b) => ({ vx: 0, vy: 0, wx: 0, wy: 0, wz: 0, on: true, ...b });
const t8 = buildTable(TABLES.eight), P8 = DEFAULT_PHYS.eight;
const t9 = buildTable(TABLES.pool), P9 = DEFAULT_PHYS.pool;
const ts = buildTable(TABLES.snooker), PS = DEFAULT_PHYS.snooker;
const shootAt = (table, P, balls, aim, v, height = 0) =>
  simulate([strike(balls[0], table, P, { aim, speed: cueSpeedFor(v, table, P), side: 0, height, elev: 0 }).ball, ...balls.slice(1)], table, P);
const aimTo = (a, b) => Math.atan2(b.y - a.y, b.x - a.x);
const settle = (res, keep = []) =>
  res.balls.filter((b, i) => i === 0 || b.on || keep.includes(i)).map((b) => ({ ...b, on: true, vx: 0, vy: 0, wx: 0, wy: 0, wz: 0 }));

test('中八：已分组时先碰对方球判犯规，对方获自由球', () => {
  const g = createGame('eight', ['A', 'B']);
  g.breakShot = false;
  g.groups = ['solid', 'stripe'];
  const balls = [cueBall(1.0, 0.6), poolBall(10, 1.5, 0.6), poolBall(2, 2.2, 1.1)].map(full);
  const out = evaluateShot(g, balls, shootAt(t8, P8, balls, 0, 1.5), t8);
  assert.ok(out.foul);
  assert.equal(out.ballInHand, 'anywhere');
  applyOutcome(g, out);
  assert.equal(g.turn, 1);
});

test('中八：本方球未清完打进 8 号球判负', () => {
  const g = createGame('eight', ['A', 'B']);
  g.breakShot = false;
  g.groups = ['solid', 'stripe'];
  const balls = [cueBall(0.6, t8.W - 0.6), poolBall(8, 0.25, t8.W - 0.25), poolBall(3, 2.0, 0.3)].map(full);
  const res = shootAt(t8, P8, balls, aimTo(balls[0], balls[1]), 1.5);
  assert.equal(res.balls[1].on, false, '8 号球应进袋');
  const out = evaluateShot(g, balls, res, t8);
  assert.equal(out.over, true);
  assert.equal(out.winner, 1);
});

test('斯诺克：红球阶段打进粉球，罚 6 分且粉球复位', () => {
  const g = createGame('snooker', ['A', 'B']);
  g.ballInHand = null;
  const s = snookerSpots(ts);
  const balls = [cueBall(0.65, ts.W - 0.65), snookerBall('pink', 0.3, ts.W - 0.3), snookerBall('red', 2.0, 1.2)].map(full);
  const res = shootAt(ts, PS, balls, aimTo(balls[0], balls[1]), 1.5);
  assert.equal(res.balls[1].on, false, '粉球应进袋');
  const out = evaluateShot(g, balls, res, ts);
  assert.ok(out.foul);
  assert.equal(out.penalty, 6);
  assert.deepEqual(out.respot, [1]);
  applyOutcome(g, out);
  assert.equal(g.scores[1], 6);
  assert.deepEqual(respotColor(ts, balls.map((b, i) => (i === 1 ? { ...b, on: false } : b)), balls[1]), s.pink);
});

test('斯诺克：打进红球得 1 分并转为彩球阶段', () => {
  const g = createGame('snooker', ['A', 'B']);
  const balls = [cueBall(0.65, ts.W - 0.65), snookerBall('red', 0.3, ts.W - 0.3), snookerBall('black', ...snookerSpots(ts).black)].map(full);
  // 直线球用低杆，否则母球会跟进袋（入袋犯规）
  const res = shootAt(ts, PS, balls, aimTo(balls[0], balls[1]), 2.0, -0.5);
  const out = evaluateShot(g, balls, res, ts);
  assert.ok(!out.foul && out.keepTurn, out.msg.join(' '));
  applyOutcome(g, out);
  assert.equal(g.scores[0], 1);
  assert.equal(g.phase, 'color');
  assert.deepEqual(ballOn(g, balls.map((b, i) => (i === 1 ? { ...b, on: false } : b))), [2]);
});

test('自由球区域：D 区与开球区判定', () => {
  const s = snookerSpots(ts);
  assert.ok(inRegion('D', ts, s.baulk - 0.1, ts.W / 2));
  assert.ok(!inRegion('D', ts, s.baulk + 0.05, ts.W / 2));
  assert.ok(!inRegion('D', ts, s.baulk - 0.05, ts.W / 2 + s.dR + 0.05));
  assert.ok(inRegion('head', t8, 0.4, 0.6) && !inRegion('head', t8, 1.0, 0.6));
});

test('电脑对手：简单直线球能选出进攻并打进', () => {
  const g = createGame('eight', ['A', 'B']);
  g.breakShot = false;
  g.groups = ['solid', 'stripe'];
  g.ballInHand = null;
  const balls = [cueBall(1.6, 0.85), poolBall(2, 1.95, 1.0), poolBall(11, 0.8, 0.3), poolBall(8, 1.2, 0.3)].map(full);
  const c = aiContext(g, balls);
  const plan = planShot({ table: t8, phys: P8, balls, ...c, noise: NOISE_LEVELS.pro, nextTargets: (t) => c.next[t] ?? [], inRegion: null, seed: 1 });
  assert.equal(plan.kind, 'pot');
  const res = simulate([strike(balls[0], t8, P8, plan.shot).ball, ...balls.slice(1)], t8, P8);
  assert.equal(res.balls[1].on, false, '2 号球应进袋');
});

test('同难度同球局：进攻型抢攻，防守型选择合法防守', () => {
  const g = createGame('eight', ['A', 'B']);
  g.breakShot = false;
  g.groups = ['solid', 'stripe'];
  g.ballInHand = null;
  const balls = [cueBall(0.85, 0.55), poolBall(2, 1.95, 1.0), poolBall(11, 0.8, 0.3), poolBall(8, 1.2, 0.3)].map(full);
  const context = aiContext(g, balls);
  const options = {
    table: t8, phys: P8, balls, ...context, level: 'amateur', noise: NOISE_LEVELS.amateur,
    nextTargets: (target) => context.next[target] ?? [], inRegion: null, seed: 1,
  };
  assert.equal(planShot({ ...options, style: 'attack' }).kind, 'pot');
  const safe = planShot({ ...options, style: 'defense' });
  assert.equal(safe.kind, 'safety');
  const res = simulate([strike(balls[0], t8, P8, safe.shot).ball, ...balls.slice(1)], t8, P8);
  assert.equal(evaluateShot(g, balls, res, t8).foul, false);
});

test('斯诺克顶级职业开球：薄蹭边红，母球回开球区，并减少留球机会', () => {
  const game = createGame('snooker', ['A', 'B']);
  const balls = LAYOUTS.snooker.full.make(ts).map(full);
  const [x, y] = defaultCueSpot('D', ts, balls);
  balls[0] = { ...balls[0], x, y };
  const ctx = aiContext(game, balls);
  const noise = NOISE_LEVELS.elite;
  const inD = (cx, cy) => inRegion('D', ts, cx, cy);
  assert.equal(ctx.snookerOpening, true);
  const plan = planShot({
    ...ctx, table: ts, phys: PS, balls, inRegion: inD, noise, level: 'elite', style: 'attack',
    prefer147: true, nextTargets: (target) => ctx.next[target] ?? [], seed: 13,
  });
  assert.equal(plan.kind, 'snooker-opening');
  assert.ok(inD(...plan.cue), '母球应摆在 D 区内');
  const [cx, cy] = plan.cue;
  const cue = { ...balls[0], x: cx, y: cy };
  const run = (shot) => simulate([strike(cue, ts, PS, shot).ball, ...balls.slice(1)], ts, PS, { record: false });
  const res = run(plan.shot);
  const hit = balls[res.firstHit.obj];
  assert.equal(hit.sk, 'red');
  assert.ok(res.firstHit.cut > 45, '应薄蹭边红球');
  assert.ok(Math.abs(hit.y - ts.W / 2) > 3 * ts.R, '应先碰红球堆外侧');
  const { baulk } = snookerSpots(ts);
  assert.ok(res.balls[0].x <= baulk, '无出杆误差时应回到开球线后');
  const rng = makeRng(9907);
  let returns = 0, clearReplies = 0;
  for (let trial = 0; trial < 24; trial++) {
    const result = run(perturbShot(plan.shot, noise, ts.R, rng));
    const white = result.balls[0];
    assert.equal(evaluateShot(game, balls, result, ts).foul, false);
    if (white.x <= baulk) returns++;
    const replies = directShots(ts, result.balls, white.x, white.y, ctx.targets);
    if ((replies[0]?.ease ?? 0) > 0.15) clearReplies++;
  }
  assert.ok(returns >= 12, `有出杆误差时至少半数回到开球线后，实际 ${returns}/24`);
  assert.ok(clearReplies <= 2, `不应频繁留下易进红球，实际 ${clearReplies}/24`);
  applyOutcome(game, evaluateShot(game, balls, res, ts));
  game.ballInHand = 'D';
  assert.equal(aiContext(game, res.balls).snookerOpening, false, '之后的 D 区自由球不套用开球策略');
});

test('电脑对手：中八开球后连续对打若干杆，规则流程不出错', () => {
  const g = createGame('eight', ['电脑 A', '电脑 B']);
  let balls = LAYOUTS.eight.rack15.make(t8).map(full);
  let res = shootAt(t8, P8, balls, aimTo(balls[0], balls[1]), 8);
  let out = evaluateShot(g, balls, res, t8);
  applyOutcome(g, out);
  balls = settle(res, out.respot);
  for (let k = 0; k < 6 && !g.over; k++) {
    if (g.ballInHand) {
      const [x, y] = defaultCueSpot(g.ballInHand, t8, balls);
      balls[0] = { ...balls[0], x, y };
    }
    const c = aiContext(g, balls);
    const plan = planShot({
      table: t8, phys: P8, balls, ...c, noise: NOISE_LEVELS.amateur, seed: k + 1,
      nextTargets: (t) => c.next[t] ?? [],
      inRegion: c.region ? (x, y) => inRegion(c.region, t8, x, y) : null,
    });
    if (plan.cue) balls[0] = { ...balls[0], x: plan.cue[0], y: plan.cue[1] };
    res = simulate([strike(balls[0], t8, P8, plan.shot).ball, ...balls.slice(1)], t8, P8);
    out = evaluateShot(g, balls, res, t8);
    applyOutcome(g, out);
    assert.ok(g.message.length > 0);
    balls = settle(res);
  }
});

test('电脑对手：中八翻袋练习中能找到一库翻袋并真实打进', () => {
  const balls = LAYOUTS.eight.bank.make(t8).map(full);
  const ctx = {
    table: t8, phys: P8, balls, targets: [1], forbidden: [], oppTargets: [2], values: balls.map(() => 1),
    noise: NOISE_LEVELS.pro, nextTargets: () => [3], inRegion: null,
  };
  const plan = bankFrom(ctx, balls, makeRng(3));
  assert.ok(plan, '应找到翻袋线路');
  assert.equal(plan.kind, 'bank');
  const res = simulate([strike(balls[0], t8, P8, plan.shot).ball, ...balls.slice(1)], t8, P8);
  assert.equal(res.balls[1].on, false, '6 号球应进袋');
  assert.equal(res.balls[1].pocket, plan.guide.pocket);
  assert.equal(res.events.filter((e) => e.type === 'cushion' && e.i === 1).length, 1, '目标球恰好吃一库');
});

test('电脑对手：斯诺克被咖啡球挡住时一库解球，母球先吃库再合法碰到红球', () => {
  const balls = LAYOUTS.snooker.kick.make(ts).map(full);
  const g = createGame('snooker', ['A', 'B']);
  g.ballInHand = null;
  const c = aiContext(g, balls);
  const plan = kickFrom({ table: ts, phys: PS, balls, ...c, noise: NOISE_LEVELS.pro, nextTargets: (t) => c.next[t] ?? [], inRegion: null }, balls);
  assert.ok(plan, '应找到解球线路');
  assert.equal(plan.kind, 'kick');
  const res = simulate([strike(balls[0], ts, PS, plan.shot).ball, ...balls.slice(1)], ts, PS);
  assert.equal(balls[res.firstHit.obj].sk, 'red');
  assert.ok(res.firstHit.cueCushBefore >= 1);
  const out = evaluateShot(g, balls, res, ts);
  assert.ok(!out.foul, out.msg.join(' '));
});

test('修正瞄准：加右塞 0.3R 时只瞄几何假想球会打偏，修正后目标球进袋', async () => {
  const { correctAim } = await import('../src/game/ai.js');
  const ox = 1.9, oy = 0.95;
  const dir = Math.atan2(t8.W - oy, t8.L - ox);
  const R = t8.R;
  const gx = ox - 2 * R * Math.cos(dir), gy = oy - 2 * R * Math.sin(dir);
  const balls = [cueBall(0.9, 0.55), poolBall(3, ox, oy)].map(full);
  const geom = Math.atan2(gy - balls[0].y, gx - balls[0].x);
  const shot = { aim: geom, speed: cueSpeedFor(1.8, t8, P8), side: 0.3, height: 0, elev: 0 };
  const raw = simulate([strike(balls[0], t8, P8, shot).ball, balls[1]], t8, P8);
  assert.equal(raw.balls[1].on, true, '不修正应打偏');
  const aim = correctAim(t8, P8, balls, shot, 1, dir);
  assert.ok(aim !== null);
  const fixed = simulate([strike(balls[0], t8, P8, { ...shot, aim }).ball, balls[1]], t8, P8);
  assert.equal(fixed.balls[1].on, false, '修正后应进袋');
});

test('147 模式：彩球阶段只打黑球', () => {
  const s = snookerSpots(ts);
  const balls = [cueBall(3.0, 0.45), snookerBall('black', ...s.black), snookerBall('blue', ...s.blue), snookerBall('pink', ...s.pink), snookerBall('red', 1.2, 0.4)].map(full);
  const g = createGame('snooker', ['A', 'B']);
  g.ballInHand = null;
  g.phase = 'color';
  const c = aiContext(g, balls);
  const plan = planShot({ table: ts, phys: PS, balls, ...c, noise: NOISE_LEVELS.elite, level: 'elite', prefer147: true, nextTargets: (t) => c.next[t] ?? [], inRegion: null, seed: 5 });
  assert.ok(plan.for147, `应走 147 分支：${plan.kind}`);
  const res = simulate([strike(balls[0], ts, PS, plan.shot).ball, ...balls.slice(1)], ts, PS);
  assert.equal(res.firstHit.obj, 1, '应先碰黑球');
  assert.equal(res.balls[1].on, false, '黑球应进袋');
});

test('九球：合法打进 9 号球直接获胜', () => {
  const g = createGame('pool', ['A', 'B']);
  g.breakShot = false;
  g.ballInHand = null;
  const balls = [cueBall(0.6, t9.W - 0.6), poolBall(9, 0.25, t9.W - 0.25)].map(full);
  const res = shootAt(t9, P9, balls, aimTo(balls[0], balls[1]), 1.5, -0.35);
  assert.equal(res.balls[1].on, false, '9 号球应进袋');
  const out = evaluateShot(g, balls, res, t9);
  assert.equal(out.foul, false);
  assert.equal(out.over, true);
  assert.equal(out.winner, 0);
});

test('九球：先碰非最低号球判犯规，对方获全台自由球', () => {
  const g = createGame('pool', ['A', 'B']);
  g.breakShot = false;
  g.ballInHand = null;
  const balls = [cueBall(1.0, 0.6), poolBall(5, 1.5, 0.6), poolBall(2, 2.2, 1.0), poolBall(9, 2.3, 0.3)].map(full);
  const out = evaluateShot(g, balls, shootAt(t9, P9, balls, 0, 1.5), t9);
  assert.equal(out.foul, true);
  assert.equal(out.ballInHand, 'anywhere');
  applyOutcome(g, out);
  assert.equal(g.turn, 1);
});

test('九球：犯规同时打进 9 号球，9 号球复位且对方获自由球', () => {
  const g = createGame('pool', ['A', 'B']);
  g.breakShot = false;
  g.ballInHand = null;
  const balls = [cueBall(0.6, t9.W - 0.6), poolBall(9, 0.25, t9.W - 0.25), poolBall(1, 2.0, 0.3)].map(full);
  const res = shootAt(t9, P9, balls, aimTo(balls[0], balls[1]), 1.5);
  assert.equal(res.balls[1].on, false, '9 号球应进袋');
  const out = evaluateShot(g, balls, res, t9);
  assert.equal(out.foul, true);
  assert.deepEqual(out.respot, [1]);
  assert.equal(out.ballInHand, 'anywhere');
});

test('电脑对手：九球能选出最低号球进攻并合法打进', () => {
  const g = createGame('pool', ['A', 'B']);
  g.breakShot = false;
  g.ballInHand = null;
  const balls = [cueBall(1.6, 0.85), poolBall(1, 1.95, 1.0), poolBall(5, 0.8, 0.3), poolBall(9, 1.2, 0.3)].map(full);
  const c = aiContext(g, balls);
  assert.deepEqual(c.targets, [1]);
  const plan = planShot({ table: t9, phys: P9, balls, ...c, noise: NOISE_LEVELS.pro, nextTargets: (t) => c.next[t] ?? [], inRegion: null, seed: 2 });
  assert.equal(plan.kind, 'pot');
  const res = simulate([strike(balls[0], t9, P9, plan.shot).ball, ...balls.slice(1)], t9, P9);
  assert.equal(res.balls[1].on, false, '1 号球应进袋');
  assert.equal(evaluateShot(g, balls, res, t9).foul, false);
});

test('斯诺克：大比分落后且台面超分 4+ 杆斯诺克时电脑主动认输', () => {
  const s = snookerSpots(ts);
  const balls = [
    cueBall(1.0, 0.8),
    snookerBall('red', 2.0, 0.8),
    ...['yellow', 'green', 'brown', 'blue', 'pink', 'black'].map((k) => snookerBall(k, ...s[k])),
  ].map(full); // 台面剩余 8 + 27 = 35 分
  const g = createGame('snooker', ['A', 'B']);
  g.ballInHand = null;
  g.turn = 1;
  g.scores = [97, 0];
  const c = aiContext(g, balls);
  assert.ok(c.snookersNeeded >= 4);
  const plan = planShot({ table: ts, phys: PS, balls, ...c, noise: NOISE_LEVELS.pro, level: 'pro', nextTargets: (t) => c.next[t] ?? [], inRegion: null, seed: 1 });
  assert.equal(plan.kind, 'concede');
});

test('斯诺克：被超分 1–2 杆斯诺克在清彩阶段优先做斯诺克而非盲目清彩', () => {
  const s = snookerSpots(ts);
  // 剩粉、黑共 13 分；电脑落后 20 分（差 7 分，需 2 杆斯诺克）
  const balls = [
    cueBall(2.2, 0.9),
    snookerBall('pink', ...s.pink),
    snookerBall('black', ...s.black),
  ].map(full);
  const g = createGame('snooker', ['A', 'B']);
  g.ballInHand = null;
  g.phase = 'sequence';
  g.turn = 1;
  g.scores = [50, 30];
  const c = aiContext(g, balls);
  assert.equal(c.snookersNeeded, 2);
  const plan = planShot({ table: ts, phys: PS, balls, ...c, noise: NOISE_LEVELS.pro, level: 'pro', nextTargets: (t) => c.next[t] ?? [], inRegion: null, seed: 3 });
  assert.ok(plan.kind === 'snooker-hunt' || plan.kind === 'safety', `应优先防守做斯诺克，实际为 ${plan.kind}`);
});

test('斯诺克：清完最后黑球若平分则触发延分争黑（黑球复位 + D 区自由球）', () => {
  const g = createGame('snooker', ['A', 'B']);
  g.ballInHand = null;
  g.phase = 'sequence';
  g.scores = [40, 47];
  const balls = [cueBall(0.65, ts.W - 0.65), snookerBall('black', 0.3, ts.W - 0.3)].map(full);
  const res = shootAt(ts, PS, balls, aimTo(balls[0], balls[1]), 2.0, -0.45);
  assert.equal(res.balls[1].on, false, '黑球应进袋');
  const out = evaluateShot(g, balls, res, ts);
  assert.equal(out.respottedBlack, true);
  assert.equal(out.blackEnd, false);
  assert.ok(out.respot.includes(1));
  applyOutcome(g, out);
  assert.equal(g.over, false);
  assert.equal(g.phase, 'respottedBlack');
  assert.equal(g.ballInHand, 'D');
});

test('斯诺克：明球连续三次未先击中目标球判负，被做斯诺克时解球不计入明球失误', () => {
  const s = snookerSpots(ts);
  // 被咖啡球挡住红球：被做斯诺克
  const snookeredBalls = [cueBall(s.brown[0] - 0.11, s.brown[1] + 0.012), snookerBall('red', 2.6, 0.95), snookerBall('brown', ...s.brown)].map(full);
  const g = createGame('snooker', ['A', 'B']);
  g.ballInHand = null;
  const missRes = shootAt(ts, PS, snookeredBalls, Math.PI, 1.0); // 往左打，什么都没碰到
  const missOut = evaluateShot(g, snookeredBalls, missRes, ts);
  assert.equal(missOut.foul, true);
  assert.equal(missOut.clearMiss, false, '被做斯诺克时不应计为明球失误');

  // 明球（直线无遮挡）连续三次未碰到红球直接判负
  const clearBalls = [cueBall(1.0, 0.8), snookerBall('red', 2.2, 0.8)].map(full);
  for (let k = 0; k < 3; k++) {
    g.turn = 0;
    const r = shootAt(ts, PS, clearBalls, Math.PI, 1.0);
    const o = evaluateShot(g, clearBalls, r, ts);
    applyOutcome(g, o);
    if (k < 2) assert.equal(g.over, false);
    else { assert.equal(g.over, true); assert.equal(g.winner, 1); }
  }
});

test('九球：连续三次犯规直接判负', () => {
  const g = createGame('pool', ['A', 'B']);
  g.breakShot = false;
  g.ballInHand = null;
  const balls = [cueBall(1.0, 0.6), poolBall(1, 2.0, 0.8), poolBall(9, 2.2, 0.3)].map(full);
  for (let k = 0; k < 3; k++) {
    g.turn = 0;
    const out = evaluateShot(g, balls, shootAt(t9, P9, balls, Math.PI, 1.0), t9);
    applyOutcome(g, out);
    if (k < 2) {
      assert.equal(g.over, false);
      assert.equal(g.fouls[0], k + 1);
    } else {
      assert.equal(g.over, true);
      assert.equal(g.winner, 1);
    }
  }
});

test('九球：电脑能识别传球进 9 号球并一杆获胜', () => {
  const g = createGame('pool', ['A', 'B']);
  g.breakShot = false;
  g.ballInHand = null;
  // 1 号球与 9 号球正对右上角袋形成标准传球线路
  const balls = [
    cueBall(1.70, 0.87),
    poolBall(1, 2.15, 0.99),
    poolBall(9, 2.34, 1.12),
  ].map(full);
  const c = aiContext(g, balls);
  const plan = planShot({ table: t9, phys: P9, balls, ...c, noise: NOISE_LEVELS.pro, level: 'pro', nextTargets: (t) => c.next[t] ?? [], inRegion: null, seed: 4 });
  assert.equal(plan.kind, 'combo9');
  const res = simulate([strike(balls[0], t9, P9, plan.shot).ball, ...balls.slice(1)], t9, P9);
  assert.equal(res.firstHit.obj, 1);
  assert.equal(res.balls[2].on, false, '9 号球应被传进袋');
  const out = evaluateShot(g, balls, res, t9);
  assert.equal(out.over, true);
  assert.equal(out.winner, 0);
});

test('中八：清完本方球后 8 号球必须进指定袋口（报袋）', () => {
  const g = createGame('eight', ['A', 'B']);
  g.breakShot = false;
  g.groups = ['solid', 'stripe'];
  const balls = [cueBall(0.6, t8.W - 0.6), poolBall(8, 0.25, t8.W - 0.25), poolBall(11, 2.0, 0.3)].map(full);
  const res = shootAt(t8, P8, balls, aimTo(balls[0], balls[1]), 1.5, -0.35);
  assert.equal(res.balls[1].on, false, '8 号球应进左上角袋 (pocket 2)');
  assert.equal(res.balls[1].pocket, 2);

  // 指定错误袋口 (pocket 0) -> 判负
  const wrongOut = evaluateShot(g, balls, res, t8, { calledPocket: 0 });
  assert.equal(wrongOut.over, true);
  assert.equal(wrongOut.winner, 1);

  // 指定正确袋口 (pocket 2) -> 获胜
  const rightOut = evaluateShot(g, balls, res, t8, { calledPocket: 2 });
  assert.equal(rightOut.over, true);
  assert.equal(rightOut.winner, 0);
});

test('电脑对手：中八开球选出合法高进袋率线路', () => {
  const g = createGame('eight', ['A', 'B']);
  const balls = LAYOUTS.eight.rack15.make(t8).map(full);
  const [x, y] = defaultCueSpot('head', t8, balls);
  balls[0] = { ...balls[0], x, y };
  const c = aiContext(g, balls);
  const plan = planShot({
    ...c, table: t8, phys: P8, balls, noise: NOISE_LEVELS.pro, level: 'pro', style: 'balanced',
    inRegion: (cx, cy) => inRegion('head', t8, cx, cy), nextTargets: (t) => c.next[t] ?? [], seed: 101,
  });
  assert.equal(plan.kind, 'break');
  assert.ok(inRegion('head', t8, ...plan.cue), '母球应摆在开球线内');
  const cue = { ...balls[0], x: plan.cue[0], y: plan.cue[1] };
  const res = simulate([strike(cue, t8, P8, plan.shot).ball, ...balls.slice(1)], t8, P8, { record: false });
  const out = evaluateShot(g, [cue, ...balls.slice(1)], res, t8);
  assert.equal(out.foul, false, '确定性模拟应为合法开球');
  assert.equal(out.keepTurn, true, '确定性模拟应打进非 8 号球保杆');

  const rng = makeRng(2026);
  let pots = 0;
  for (let i = 0; i < 12; i++) {
    const noisy = perturbShot(plan.shot, NOISE_LEVELS.pro, t8.R, rng);
    const r = simulate([strike(cue, t8, P8, noisy).ball, ...balls.slice(1)], t8, P8, { record: false });
    const o = evaluateShot(g, [cue, ...balls.slice(1)], r, t8);
    if (!o.foul && o.keepTurn) pots++;
  }
  assert.ok(pots >= 5, `带职业误差开球至少 5/12 合法进球，实际 ${pots}/12`);
});

test('电脑对手：九球开球选出合法线路并能下球', () => {
  const g = createGame('pool', ['A', 'B']);
  const balls = LAYOUTS.pool.rack9.make(t9).map(full);
  const [x, y] = defaultCueSpot('head', t9, balls);
  balls[0] = { ...balls[0], x, y };
  const c = aiContext(g, balls);
  const plan = planShot({
    ...c, table: t9, phys: P9, balls, noise: NOISE_LEVELS.pro, level: 'pro', style: 'balanced',
    inRegion: (cx, cy) => inRegion('head', t9, cx, cy), nextTargets: (t) => c.next[t] ?? [], seed: 101,
  });
  assert.equal(plan.kind, 'break');
  assert.ok(inRegion('head', t9, ...plan.cue));
  const cue = { ...balls[0], x: plan.cue[0], y: plan.cue[1] };
  const res = simulate([strike(cue, t9, P9, plan.shot).ball, ...balls.slice(1)], t9, P9, { record: false });
  const out = evaluateShot(g, [cue, ...balls.slice(1)], res, t9);
  assert.equal(out.foul, false);
  assert.ok(res.balls.slice(1).some((b) => !b.on), '九球开球至少打进一颗目标球');
});
