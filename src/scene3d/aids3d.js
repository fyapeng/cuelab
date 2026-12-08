import * as THREE from 'three';
import { MODE } from '../physics/sim.js';
import { railLines } from '../physics/solver.js';
import { snookerSpots } from '../layouts.js';

const MODE_HEX = {
  [MODE.SLIDING]: 0xff9f43,
  [MODE.ROLLING]: 0x4cc9f0,
  [MODE.SPINNING]: 0xc084fc,
  [MODE.STATIONARY]: 0x4cc9f0,
};

export function createAidsLayer() {
  const group = new THREE.Group();
  let disposables = [];

  const track = (obj) => { disposables.push(obj); return obj; };

  function clear() {
    while (group.children.length) group.remove(group.children[0]);
    for (const d of disposables) d.dispose();
    disposables = [];
  }

  function to3D(table, x, y, h) {
    return new THREE.Vector3(x - table.L / 2, h, table.W / 2 - y);
  }

  function addLinePoints(pts, color, { opacity = 0.88, dashed = false, dashSize = 0.03, gapSize = 0.02 } = {}) {
    if (pts.length < 2) return;
    const geo = track(new THREE.BufferGeometry().setFromPoints(pts));
    const mat = dashed
      ? track(new THREE.LineDashedMaterial({ color, opacity, transparent: opacity < 1, dashSize, gapSize, depthWrite: false }))
      : track(new THREE.LineBasicMaterial({ color, opacity, transparent: opacity < 1, depthWrite: false }));
    const line = new THREE.Line(geo, mat);
    if (dashed) line.computeLineDistances();
    group.add(line);
  }

  function addColoredTrack(table, tr, { color = null, colorByMode = false, alpha = 0.9, upto = Infinity, y = 0.004 } = {}) {
    if (!tr || tr.t.length < 2) return;
    const pos = [];
    const cols = [];
    const fixedColor = color ? new THREE.Color(color) : null;
    const tmpColor = new THREE.Color();

    for (let k = 0; k < tr.t.length - 1; k++) {
      if (tr.t[k] > upto) break;
      let x1 = tr.x[k + 1], y1 = tr.y[k + 1];
      if (tr.t[k + 1] > upto) {
        const f = (upto - tr.t[k]) / (tr.t[k + 1] - tr.t[k]);
        x1 = tr.x[k] + (x1 - tr.x[k]) * f;
        y1 = tr.y[k] + (y1 - tr.y[k]) * f;
      }
      const p0 = to3D(table, tr.x[k], tr.y[k], y);
      const p1 = to3D(table, x1, y1, y);
      pos.push(p0.x, p0.y, p0.z, p1.x, p1.y, p1.z);

      const c = colorByMode ? tmpColor.setHex(MODE_HEX[tr.m[k]] ?? 0x4cc9f0) : fixedColor;
      cols.push(c.r, c.g, c.b, c.r, c.g, c.b);
    }
    if (!pos.length) return;
    const geo = track(new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    const mat = track(new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: alpha < 1,
      opacity: alpha,
      depthWrite: false,
    }));
    group.add(new THREE.LineSegments(geo, mat));
  }

  function addRing(table, x, y, radius, color, { opacity = 0.85, height = 0.003, thickness = 0.004 } = {}) {
    const geo = track(new THREE.RingGeometry(Math.max(0.001, radius - thickness), radius, 32));
    geo.rotateX(-Math.PI / 2);
    const mat = track(new THREE.MeshBasicMaterial({
      color,
      transparent: opacity < 1,
      opacity,
      side: THREE.DoubleSide,
      depthWrite: false,
    }));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x - table.L / 2, height, table.W / 2 - y);
    group.add(mesh);
  }

  function addGhostSphere(table, x, y, color = 0xffffff, opacity = 0.28) {
    const geo = track(new THREE.SphereGeometry(table.R, 24, 16));
    const mat = track(new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      depthWrite: false,
    }));
    const sphere = new THREE.Mesh(geo, mat);
    sphere.position.set(x - table.L / 2, table.R, table.W / 2 - y);
    group.add(sphere);
    addRing(table, x, y, table.R, color, { opacity: 0.75, height: 0.0035, thickness: 0.0025 });
  }

  function addBallInHandRegion(table, region) {
    let shape;
    if (region === 'D') {
      const s = snookerSpots(table);
      const cx = s.baulk - table.L / 2;
      const cz = 0; // W/2 - W/2
      shape = new THREE.Shape();
      shape.moveTo(cx, cz - s.dR);
      shape.absarc(cx, cz, s.dR, -Math.PI / 2, Math.PI / 2, true);
      shape.closePath();
    } else if (region === 'head') {
      const x0 = -table.L / 2, x1 = table.L / 4 - table.L / 2;
      const z0 = -table.W / 2, z1 = table.W / 2;
      shape = new THREE.Shape();
      shape.moveTo(x0, z0); shape.lineTo(x1, z0); shape.lineTo(x1, z1); shape.lineTo(x0, z1); shape.closePath();
    } else {
      const x0 = -table.L / 2, x1 = table.L / 2;
      const z0 = -table.W / 2, z1 = table.W / 2;
      shape = new THREE.Shape();
      shape.moveTo(x0, z0); shape.lineTo(x1, z0); shape.lineTo(x1, z1); shape.lineTo(x0, z1); shape.closePath();
    }
    const geo = track(new THREE.ShapeGeometry(shape, 28));
    geo.rotateX(-Math.PI / 2);
    const mat = track(new THREE.MeshBasicMaterial({
      color: 0xffd166,
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
    }));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = 0.0014;
    group.add(mesh);
  }

  function addGuide(table, balls, guide) {
    const rail = railLines(table).find((r) => r.key === guide.rail);
    if (!rail) return;
    const [hx, hy] = guide.railHit;
    const [mx, my] = guide.mirror;
    const from = guide.type === 'bank' ? balls[guide.ti] : balls[0];
    const to = guide.type === 'bank'
      ? [table.pockets[guide.pocket].mx, table.pockets[guide.pocket].my]
      : [balls[guide.ti].x, balls[guide.ti].y];

    const y = 0.005;
    if (rail.axis === 'y') {
      addLinePoints([to3D(table, 0, rail.c, y), to3D(table, table.L, rail.c, y)], 0xffd166, { opacity: 0.5, dashed: true });
    } else {
      addLinePoints([to3D(table, rail.c, 0, y), to3D(table, rail.c, table.W, y)], 0xffd166, { opacity: 0.5, dashed: true });
    }
    addLinePoints([to3D(table, from.x, from.y, y), to3D(table, hx, hy, y), to3D(table, to[0], to[1], y)], 0xffd166, { opacity: 0.92, dashed: true, dashSize: 0.04, gapSize: 0.025 });
    addLinePoints([to3D(table, hx, hy, y), to3D(table, mx, my, y)], 0xffd166, { opacity: 0.45, dashed: true });
    addRing(table, hx, hy, 0.012, 0xffd166, { opacity: 0.95, height: y + 0.001, thickness: 0.012 });
  }

  function addTolerance(table, win, mc, opts, landingEllipse) {
    if (opts.window && win && win.found && win.loTrack && win.hiTrack) {
      const a = win.loTrack, b = win.hiTrack;
      const shape = new THREE.Shape();
      for (let k = 0; k < a.x.length; k++) {
        const sx = a.x[k] - table.L / 2;
        const sy = a.y[k] - table.W / 2;
        if (k === 0) shape.moveTo(sx, sy);
        else shape.lineTo(sx, sy);
      }
      for (let k = b.x.length - 1; k >= 0; k--) {
        shape.lineTo(b.x[k] - table.L / 2, b.y[k] - table.W / 2);
      }
      shape.closePath();
      const geo = track(new THREE.ShapeGeometry(shape));
      geo.rotateX(-Math.PI / 2);
      const mat = track(new THREE.MeshBasicMaterial({
        color: 0x78ff8c,
        transparent: true,
        opacity: 0.2,
        side: THREE.DoubleSide,
        depthWrite: false,
      }));
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.y = 0.0022;
      group.add(mesh);

      for (const tr of [a, b]) {
        const pts = tr.x.map((x, idx) => to3D(table, x, tr.y[idx], 0.003));
        addLinePoints(pts, 0x78ff8c, { opacity: 0.78 });
      }
    }

    if (!mc || !mc.samples.length || opts.landing === 'off') return;

    if (opts.landing !== 'region') {
      const dotGeo = track(new THREE.CircleGeometry(0.0065, 10));
      dotGeo.rotateX(-Math.PI / 2);
      for (const s of mc.samples) {
        const col = s.scratch ? 0xff5050 : s.target ? 0x78ff8c : 0xffbe50;
        const mat = track(new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.85, depthWrite: false }));
        const m = new THREE.Mesh(dotGeo, mat);
        m.position.set(s.x - table.L / 2, 0.0032, table.W / 2 - s.y);
        group.add(m);
      }
    }

    if (opts.landing !== 'dots' && landingEllipse) {
      for (const [k, op] of [[2.146, 0.48], [1.177, 0.82]]) {
        const pts = [];
        const rx = Math.max(0.008, k * landingEllipse.a);
        const ry = Math.max(0.008, k * landingEllipse.b);
        const ca = Math.cos(landingEllipse.ang), sa = Math.sin(landingEllipse.ang);
        for (let i = 0; i <= 48; i++) {
          const th = (i / 48) * Math.PI * 2;
          const lx = rx * Math.cos(th), ly = ry * Math.sin(th);
          const wx = landingEllipse.mx + lx * ca - ly * sa;
          const wy = landingEllipse.my + lx * sa + ly * ca;
          pts.push(to3D(table, wx, wy, 0.0038));
        }
        addLinePoints(pts, 0xffffff, { opacity: op, dashed: k > 1.5 });
      }
    }
  }

  return {
    group,
    clear,
    update(state) {
      clear();
      const {
        table, balls, aim, pred, aidLevel, opts, hoverBall,
        canDragHover, ballInHand, isAnim, animT, win, mc, tab,
        landingEllipse, guide, comparison, calledPocket = -1,
      } = state;
      if (!table || !balls?.length) return;

      if (!isAnim && calledPocket >= 0 && table.pockets[calledPocket]) {
        const cpk = table.pockets[calledPocket];
        addRing(table, cpk.drawX, cpk.drawY, cpk.drawR * 1.1, 0xffd166, {
          opacity: 0.95,
          height: 0.0068,
          thickness: 0.0085,
        });
      }

      if (isAnim) {
        if (aidLevel === 'full' && pred?.tracks) {
          pred.tracks.forEach((tr, i) => {
            if (i === 0) addColoredTrack(table, tr, { colorByMode: true, alpha: 0.85, upto: animT });
            else addColoredTrack(table, tr, { color: balls[i]?.color ?? '#cccccc', alpha: 0.55, upto: animT });
          });
        }
        return;
      }

      if (ballInHand) addBallInHandRegion(table, ballInHand);

      if (hoverBall >= 0 && hoverBall < balls.length && canDragHover) {
        const hb = balls[hoverBall];
        addRing(table, hb.x, hb.y, table.R * 1.25, 0xffffff, { opacity: 0.9, height: 0.003, thickness: 0.0035 });
      }

      if (aidLevel === 'none') return;

      if (guide) addGuide(table, balls, guide);
      if (aidLevel === 'full' && tab === 'tol') addTolerance(table, win, mc, opts, landingEllipse);

      const p = pred && pred.balls.length === balls.length ? pred : null;
      if (!p) return;

      const cue = balls[0];
      const fh = p.firstHit;

      // 瞄准辅助线（在球心高度 Y = R 上渲染，第一人称准星直对目标球碰撞点）
      if (opts.ghost || aidLevel === 'basic') {
        const len = fh ? Math.hypot(fh.cueX - cue.x, fh.cueY - cue.y) : 1.05;
        addLinePoints(
          [to3D(table, cue.x, cue.y, table.R), to3D(table, cue.x + Math.cos(aim) * len, cue.y + Math.sin(aim) * len, table.R)],
          0xffffff,
          { opacity: 0.6, dashed: true, dashSize: 0.035, gapSize: 0.025 }
        );
        if (fh) {
          addGhostSphere(table, fh.cueX, fh.cueY, 0xffffff, 0.24);
          if (aidLevel === 'basic') {
            const ob = balls[fh.obj];
            addLinePoints(
              [to3D(table, ob.x, ob.y, table.R), to3D(table, ob.x + Math.cos(fh.objDir) * 0.36, ob.y + Math.sin(fh.objDir) * 0.36, table.R)],
              0xfff0bf,
              { opacity: 0.86 }
            );
          }
        }
      }

      if (aidLevel === 'full') {
        p.tracks.forEach((tr, i) => {
          if (i === 0) return;
          const isTarget = fh && i === fh.obj;
          if (!isTarget && !opts.allPaths) return;
          addColoredTrack(table, tr, {
            color: isTarget ? '#fff0bf' : (balls[i].color ?? '#cccccc'),
            alpha: isTarget ? 0.92 : 0.55,
            y: 0.0045,
          });
        });
        addColoredTrack(table, p.tracks[0], { colorByMode: true, alpha: 0.95, y: 0.005 });

        // 母球停点标记与 A/B 落点对照
        const cbAfter = p.balls[0];
        if (cbAfter.on && Math.hypot(cbAfter.x - cue.x, cbAfter.y - cue.y) > 0.003) {
          addRing(table, cbAfter.x, cbAfter.y, table.R, 0xa8e5bb, { opacity: 0.9, height: 0.004, thickness: 0.0035 });
        }
        if (comparison) {
          addRing(table, comparison.x, comparison.y, table.R * 1.1, 0xffd698, { opacity: 0.85, height: 0.0042, thickness: 0.003 });
        }

        // 预计进袋袋口发光提示
        p.balls.forEach((b, i) => {
          if (b.on || b.pocket === undefined) return;
          const pk = table.pockets[b.pocket];
          addRing(table, pk.drawX, pk.drawY, pk.drawR * 1.06, i === 0 ? 0xff5050 : 0x7dff8c, {
            opacity: 0.95,
            height: 0.006,
            thickness: 0.007,
          });
        });
      }
    },
    dispose() {
      clear();
    },
  };
}
