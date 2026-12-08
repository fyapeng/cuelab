import * as THREE from 'three';

function cueRadiusAt(s) {
  return 0.0062 + 0.0086 * Math.min(1, Math.max(0, s) / 1.47);
}

/**
 * 计算球杆避开附近库边、实木框边与母球后方障碍球（后斯诺）所需的最小抬杆仰角（度）
 */
export function computeMinClearanceElev({ cue, balls, table, aim, side, height }) {
  if (!cue || !table) return 0;
  const { L, W, R } = table;
  const tipY = R + height * R * 0.88;
  const backX = -Math.cos(aim);
  const backY = -Math.sin(aim);
  const rx = Math.sin(aim);
  const ry = -Math.cos(aim);
  const latOff = side * R * 0.88;
  const origX = cue.x + rx * latOff;
  const origY = cue.y + ry * latOff;

  let reqRad = 0;

  // 1. 库边橡胶与外框高度避让
  let sx = Infinity;
  if (backX > 1e-6) sx = (L - origX) / backX;
  else if (backX < -1e-6) sx = (0 - origX) / backX;

  let sy = Infinity;
  if (backY > 1e-6) sy = (W - origY) / backY;
  else if (backY < -1e-6) sy = (0 - origY) / backY;

  const sRail = Math.max(0, Math.min(sx, sy));
  if (sRail < 1.48) {
    const s1 = Math.max(0.032, sRail);
    const cushionH = Math.max(table.cushionHeight + 0.009, 2 * R * 0.82);
    reqRad = Math.max(reqRad, Math.atan2(cushionH + 0.004 + cueRadiusAt(s1) * 1.15 - tipY, s1));

    const s2 = Math.max(0.045, sRail + 0.042);
    if (s2 < 1.48) {
      const railTopH = 0.053;
      reqRad = Math.max(reqRad, Math.atan2(railTopH + 0.005 + cueRadiusAt(s2) * 1.15 - tipY, s2));
    }
  }

  // 2. 母球后方障碍球避让（后斯诺高架手架）
  if (balls && balls.length > 1) {
    for (const b of balls) {
      if (!b || b === cue || b.on === false) continue;
      const dx = b.x - origX;
      const dy = b.y - origY;
      const proj = dx * backX + dy * backY;
      if (proj <= 0.015 || proj >= 1.48) continue;

      const lat = Math.abs(dx * (-backY) + dy * backX);
      const rShaft = cueRadiusAt(proj);
      if (lat < R + rShaft + 0.005) {
        const dEff = Math.max(0, lat - rShaft);
        const ballTop = R + Math.sqrt(Math.max(0, R * R - dEff * dEff));
        const sHit = Math.max(0.032, proj - 0.35 * R);
        reqRad = Math.max(reqRad, Math.atan2(ballTop + 0.005 + rShaft * 1.15 - tipY, sHit));
      }
    }
  }

  return Math.min(42, Math.max(0, (reqRad * 180) / Math.PI));
}

/**
 * 构建写实 3D 台球杆模型（1.47 m 分段锥形球杆：巧粉头、先角、枫木前节、铜箍、缠线握把、乌木后把）
 */
export function createCueRig() {
  const group = new THREE.Group();
  const pivot = new THREE.Group();
  group.add(pivot);

  const disposables = [];
  const track = (x) => { disposables.push(x); return x; };
  let smoothElev = 0;

  function addPart(d0, d1, r0, r1, mat) {
    const len = d1 - d0;
    const geo = track(new THREE.CylinderGeometry(r1, r0, len, 20));
    geo.rotateZ(Math.PI / 2);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.x = -(d0 + d1) / 2;
    mesh.castShadow = true;
    pivot.add(mesh);
  }

  const tipMat = track(new THREE.MeshStandardMaterial({ color: '#2563eb', roughness: 0.88, metalness: 0.0 }));
  const ferruleMat = track(new THREE.MeshPhysicalMaterial({ color: '#f5f2e8', roughness: 0.22, clearcoat: 0.4 }));
  const shaftMat = track(new THREE.MeshPhysicalMaterial({ color: '#e4c692', roughness: 0.34, clearcoat: 0.25 }));
  const collarMat = track(new THREE.MeshStandardMaterial({ color: '#c8a052', roughness: 0.26, metalness: 0.78 }));
  const buttMat = track(new THREE.MeshPhysicalMaterial({ color: '#2b160f', roughness: 0.22, clearcoat: 0.7, clearcoatRoughness: 0.16 }));
  const wrapMat = track(new THREE.MeshStandardMaterial({ color: '#18181a', roughness: 0.86, metalness: 0.02 }));
  const inlayMat = track(new THREE.MeshStandardMaterial({ color: '#e8dec8', roughness: 0.25, metalness: 0.2 }));
  const bumperMat = track(new THREE.MeshStandardMaterial({ color: '#111213', roughness: 0.82 }));

  addPart(0.0, 0.009, 0.0058, 0.0061, tipMat); // 蓝色巧粉皮头
  addPart(0.009, 0.032, 0.0061, 0.0063, ferruleMat); // 象牙白先角
  addPart(0.032, 0.74, 0.0063, 0.0102, shaftMat); // 枫木前节
  addPart(0.74, 0.768, 0.0102, 0.0105, collarMat); // 铜质中轮接环
  addPart(0.768, 0.94, 0.0105, 0.0117, buttMat); // 前握把乌木镶嵌区
  addPart(0.94, 0.946, 0.0117, 0.0118, inlayMat); // 银白装饰环
  addPart(0.946, 1.29, 0.0118, 0.0138, wrapMat); // 哑光亚麻/皮质握把段
  addPart(1.29, 1.296, 0.0138, 0.0139, inlayMat); // 银白装饰环
  addPart(1.296, 1.44, 0.0139, 0.0148, buttMat); // 乌木尾段
  addPart(1.44, 1.47, 0.0148, 0.0142, bumperMat); // 尾部防撞胶垫

  return {
    group,
    update({ cue, balls, aim, side, height, elev, pullback = 0, visible = true, table, dt = 0.016 }) {
      group.visible = visible;
      if (!visible || !cue || !table) return;

      const { L, W, R } = table;
      const minElev = computeMinClearanceElev({ cue, balls, table, aim, side, height });
      const targetElev = Math.max(elev, minElev);
      const alpha = 1 - Math.exp(-16 * Math.min(0.05, Math.max(0.001, dt)));
      smoothElev += (targetElev - smoothElev) * alpha;

      const cx = cue.x - L / 2;
      const cy = R;
      const cz = W / 2 - cue.y;

      group.position.set(cx, cy, cz);
      group.rotation.set(0, aim, 0);

      const th = (smoothElev * Math.PI) / 180;
      const gap = R + 0.016 + pullback;
      const latOffset = side * R * 0.88;
      const vertOffset = height * R * 0.88;

      pivot.position.set(-gap * Math.cos(th), vertOffset + gap * Math.sin(th), latOffset);
      pivot.rotation.set(0, 0, -th);
    },
    dispose() {
      for (const d of disposables) d.dispose();
    },
  };
}
