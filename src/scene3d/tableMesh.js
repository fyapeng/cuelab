import * as THREE from 'three';
import { CLOTH_PALETTES } from './textures.js';

function makeRoundedRectShape(hw, hh, r) {
  const s = new THREE.Shape();
  s.moveTo(-hw + r, -hh);
  s.lineTo(hw - r, -hh);
  s.absarc(hw - r, -hh + r, r, -Math.PI / 2, 0, false);
  s.lineTo(hw, hh - r);
  s.absarc(hw - r, hh - r, r, 0, Math.PI / 2, false);
  s.lineTo(-hw + r, hh);
  s.absarc(-hw + r, hh - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(-hw, -hh + r);
  s.absarc(-hw + r, -hh + r, r, Math.PI, Math.PI * 1.5, false);
  s.closePath();
  return s;
}

/**
 * 物理坐标 (x, y, z) -> Three.js (x - L/2, z, W/2 - y)
 */
export function buildTableGroup(table, textures) {
  const { L, W, R } = table;
  const pal = CLOTH_PALETTES[table.key] ?? CLOTH_PALETTES.eight;
  const group = new THREE.Group();
  const disposables = [];
  const track = (obj) => { disposables.push(obj); return obj; };

  const clothTex = textures.getClothTextures(table.key);
  const vignetteTex = track(textures.createClothVignetteTexture(table));
  const markingsTex = track(textures.createMarkingsTexture(table));

  const clothMat = track(new THREE.MeshPhysicalMaterial({
    map: clothTex.map,
    bumpMap: clothTex.bumpMap,
    bumpScale: 0.0012,
    roughness: 0.88,
    metalness: 0.0,
    sheen: 0.55,
    sheenRoughness: 0.72,
    sheenColor: new THREE.Color(pal.main).multiplyScalar(1.35),
  }));

  const railClothMat = track(new THREE.MeshPhysicalMaterial({
    color: pal.railCloth,
    bumpMap: clothTex.bumpMap,
    bumpScale: 0.001,
    roughness: 0.86,
    sheen: 0.45,
    sheenRoughness: 0.7,
    sheenColor: new THREE.Color(pal.main),
  }));

  const woodMat = track(new THREE.MeshPhysicalMaterial({
    map: textures.woodTex,
    roughness: 0.30,
    metalness: 0.04,
    clearcoat: 0.65,
    clearcoatRoughness: 0.22,
  }));

  const darkApronMat = track(new THREE.MeshStandardMaterial({
    color: '#17110d',
    roughness: 0.52,
    metalness: 0.12,
  }));

  const metalMat = track(new THREE.MeshStandardMaterial({
    color: table.key === 'snooker' ? '#c5a055' : '#4a5258',
    roughness: table.key === 'snooker' ? 0.28 : 0.32,
    metalness: 0.84,
  }));

  const leatherMat = track(new THREE.MeshStandardMaterial({
    color: '#191310',
    roughness: 0.74,
    metalness: 0.05,
  }));

  const pocketWellMat = track(new THREE.MeshStandardMaterial({
    color: '#050606',
    roughness: 0.96,
    metalness: 0.0,
    side: THREE.DoubleSide,
  }));

  // 1. 台呢平面（带 6 个真实圆形袋口镂空）
  const pad = 0.045;
  const bedShape = new THREE.Shape();
  bedShape.moveTo(-L / 2 - pad, -W / 2 - pad);
  bedShape.lineTo(L / 2 + pad, -W / 2 - pad);
  bedShape.lineTo(L / 2 + pad, W / 2 + pad);
  bedShape.lineTo(-L / 2 - pad, W / 2 + pad);
  bedShape.closePath();

  for (const p of table.pockets) {
    const hole = new THREE.Path();
    hole.absarc(p.drawX - L / 2, p.drawY - W / 2, p.drawR * 0.96, 0, Math.PI * 2, true);
    bedShape.holes.push(hole);
  }

  const bedGeo = track(new THREE.ShapeGeometry(bedShape, 24));
  const posAttr = bedGeo.attributes.position;
  const uvAttr = bedGeo.attributes.uv;
  for (let i = 0; i < posAttr.count; i++) {
    uvAttr.setXY(i, (posAttr.getX(i) + L / 2) / L, (posAttr.getY(i) + W / 2) / W);
  }
  uvAttr.needsUpdate = true;
  bedGeo.rotateX(-Math.PI / 2);

  const bedMesh = new THREE.Mesh(bedGeo, clothMat);
  bedMesh.receiveShadow = true;
  group.add(bedMesh);

  // 石板衬底（阻挡球体阴影穿透到地板）
  const slateGeo = track(new THREE.ShapeGeometry(bedShape, 24));
  slateGeo.rotateX(-Math.PI / 2);
  const slateMat = track(new THREE.MeshStandardMaterial({ color: '#0c1210', roughness: 0.9 }));
  const slateMesh = new THREE.Mesh(slateGeo, slateMat);
  slateMesh.position.y = -0.018;
  slateMesh.castShadow = true;
  group.add(slateMesh);

  // 台呢顶部微聚光与库边 AO 阴影叠加层
  const vigGeo = track(new THREE.PlaneGeometry(L, W));
  vigGeo.rotateX(-Math.PI / 2);
  const vigMat = track(new THREE.MeshBasicMaterial({
    map: vignetteTex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  }));
  const vigMesh = new THREE.Mesh(vigGeo, vigMat);
  vigMesh.position.y = 0.0004;
  group.add(vigMesh);

  // 台面标线叠加层（开球线、D 区、置球点）
  const markGeo = track(new THREE.PlaneGeometry(L, W));
  markGeo.rotateX(-Math.PI / 2);
  const markMat = track(new THREE.MeshBasicMaterial({
    map: markingsTex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  }));
  const markMesh = new THREE.Mesh(markGeo, markMat);
  markMesh.position.y = 0.0008;
  group.add(markMesh);

  // 2. 6 个凹陷袋口井
  for (const p of table.pockets) {
    const px = p.drawX - L / 2;
    const pz = W / 2 - p.drawY;
    const wellDepth = 0.145;
    const rTop = p.drawR * 0.97;
    const rBot = p.drawR * 0.84;

    const wellGeo = track(new THREE.CylinderGeometry(rTop, rBot, wellDepth, 28, 1, true));
    const well = new THREE.Mesh(wellGeo, pocketWellMat);
    well.position.set(px, -wellDepth / 2, pz);
    group.add(well);

    const botGeo = track(new THREE.CircleGeometry(rBot, 24));
    botGeo.rotateX(-Math.PI / 2);
    const bot = new THREE.Mesh(botGeo, pocketWellMat);
    bot.position.set(px, -wellDepth + 0.002, pz);
    group.add(bot);
  }

  // 3. 库边橡胶与袋角斜面（精确匹配物理 segments，整齐收进实木框底）
  const cushionTopY = Math.max(table.cushionHeight + 0.008, 2 * R * 0.80);
  const noseY = table.cushionHeight;
  const cushionBackDepth = 0.028;

  function addCushionSegment(ax, ay, bx, by, outNx, outNy) {
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) return;

    const shape = new THREE.Shape();
    shape.moveTo(0.008, 0);
    shape.lineTo(cushionBackDepth, 0);
    shape.lineTo(cushionBackDepth, cushionTopY);
    shape.lineTo(0.011, cushionTopY);
    shape.lineTo(0, noseY);
    shape.lineTo(0.008, 0.012);
    shape.closePath();

    const geo = track(new THREE.ExtrudeGeometry(shape, { depth: len, bevelEnabled: false }));
    const dir3 = new THREE.Vector3(dx / len, 0, -dy / len);
    const out3 = new THREE.Vector3(outNx, 0, -outNy);
    const up3 = new THREE.Vector3(0, 1, 0);
    const cross = new THREE.Vector3().crossVectors(out3, up3);
    const flip = cross.dot(dir3) < 0;
    const startX = flip ? bx : ax;
    const startY = flip ? by : ay;
    const zAxis = flip ? dir3.clone().negate() : dir3;

    const basis = new THREE.Matrix4().makeBasis(out3, up3, zAxis);
    const mesh = new THREE.Mesh(geo, railClothMat);
    mesh.quaternion.setFromRotationMatrix(basis);
    mesh.position.set(startX - L / 2, 0, W / 2 - startY);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  for (const sg of table.segments) {
    if (sg.kind !== 'rail') continue;
    let outNx = 0, outNy = 0;
    if (Math.abs(sg.ay) < 1e-4 && Math.abs(sg.by) < 1e-4) outNy = -1;
    else if (Math.abs(sg.ay - W) < 1e-4 && Math.abs(sg.by - W) < 1e-4) outNy = 1;
    else if (Math.abs(sg.ax) < 1e-4 && Math.abs(sg.bx) < 1e-4) outNx = -1;
    else outNx = 1;
    addCushionSegment(sg.ax, sg.ay, sg.bx, sg.by, outNx, outNy);
  }

  for (const p of table.pockets) {
    for (const [x1, y1, q1x, q1y] of p.jaw) {
      const dx = q1x - x1, dy = q1y - y1;
      const len = Math.hypot(dx, dy);
      let nx = -dy / len, ny = dx / len;
      const mx = (x1 + q1x) / 2, my = (y1 + q1y) / 2;
      const toCenterX = (p.mx + p.nx * 0.02) - mx;
      const toCenterY = (p.my + p.ny * 0.02) - my;
      if (nx * toCenterX + ny * toCenterY > 0) {
        nx = -nx; ny = -ny;
      }
      addCushionSegment(x1, y1, q1x, q1y, nx, ny);
    }
  }

  // 4. 一体成型圆角倒角实木顶框（代替生硬直角木条与方块）
  const outerRailW = Math.max(table.railWidth, 0.142);
  const frameH = 0.048;
  const rOuter = 0.078;
  const hwOut = L / 2 + outerRailW;
  const hhOut = W / 2 + outerRailW;

  const railShape = makeRoundedRectShape(hwOut, hhOut, rOuter);

  // 内圈镂空路径（顺时针方向，沿库边外缘与 6 个袋口弧线精密咬合）
  const hx = L / 2 + 0.024;
  const hy = W / 2 + 0.024;
  const pInfo = (pk) => ({
    px: pk.drawX - L / 2,
    py: pk.drawY - W / 2,
    pr: pk.drawR * 1.03,
  });
  const bl = pInfo(table.pockets[0]); // 左下
  const br = pInfo(table.pockets[1]); // 右下
  const tl = pInfo(table.pockets[2]); // 左上
  const tr = pInfo(table.pockets[3]); // 右上
  const bm = pInfo(table.pockets[4]); // 下中
  const tm = pInfo(table.pockets[5]); // 上中

  const blBotX = bl.px + Math.sqrt(Math.max(1e-6, bl.pr ** 2 - (-hy - bl.py) ** 2));
  const blLeftY = bl.py + Math.sqrt(Math.max(1e-6, bl.pr ** 2 - (-hx - bl.px) ** 2));
  const tlLeftY = tl.py - Math.sqrt(Math.max(1e-6, tl.pr ** 2 - (-hx - tl.px) ** 2));
  const tlTopX = tl.px + Math.sqrt(Math.max(1e-6, tl.pr ** 2 - (hy - tl.py) ** 2));
  const tmHalfX = Math.sqrt(Math.max(1e-6, tm.pr ** 2 - (hy - tm.py) ** 2));
  const trTopX = tr.px - Math.sqrt(Math.max(1e-6, tr.pr ** 2 - (hy - tr.py) ** 2));
  const trRightY = tr.py - Math.sqrt(Math.max(1e-6, tr.pr ** 2 - (hx - tr.px) ** 2));
  const brRightY = br.py + Math.sqrt(Math.max(1e-6, br.pr ** 2 - (hx - br.px) ** 2));
  const brBotX = br.px - Math.sqrt(Math.max(1e-6, br.pr ** 2 - (-hy - br.py) ** 2));
  const bmHalfX = Math.sqrt(Math.max(1e-6, bm.pr ** 2 - (-hy - bm.py) ** 2));

  const innerHole = new THREE.Path();
  // 左下角袋顺时针绕行 -> 左侧边向上
  innerHole.moveTo(blBotX, -hy);
  innerHole.absarc(bl.px, bl.py, bl.pr, Math.atan2(-hy - bl.py, blBotX - bl.px), Math.atan2(blLeftY - bl.py, -hx - bl.px), true);
  innerHole.lineTo(-hx, tlLeftY);
  // 左上角袋 -> 顶边向右
  innerHole.absarc(tl.px, tl.py, tl.pr, Math.atan2(tlLeftY - tl.py, -hx - tl.px), Math.atan2(hy - tl.py, tlTopX - tl.px), true);
  innerHole.lineTo(tm.px - tmHalfX, hy);
  // 上中袋 -> 右上角袋
  innerHole.absarc(tm.px, tm.py, tm.pr, Math.atan2(hy - tm.py, -tmHalfX), Math.atan2(hy - tm.py, tmHalfX), true);
  innerHole.lineTo(trTopX, hy);
  innerHole.absarc(tr.px, tr.py, tr.pr, Math.atan2(hy - tr.py, trTopX - tr.px), Math.atan2(trRightY - tr.py, hx - tr.px), true);
  // 右侧边向下 -> 右下角袋
  innerHole.lineTo(hx, brRightY);
  innerHole.absarc(br.px, br.py, br.pr, Math.atan2(brRightY - br.py, hx - br.px), Math.atan2(-hy - br.py, brBotX - br.px), true);
  innerHole.lineTo(bm.px + bmHalfX, -hy);
  // 下中袋 -> 闭合回左下角袋
  innerHole.absarc(bm.px, bm.py, bm.pr, Math.atan2(-hy - bm.py, bmHalfX), Math.atan2(-hy - bm.py, -bmHalfX), true);
  innerHole.closePath();
  railShape.holes.push(innerHole);

  const railGeo = track(new THREE.ExtrudeGeometry(railShape, {
    depth: frameH - 0.006,
    bevelEnabled: true,
    bevelThickness: 0.006,
    bevelSize: 0.005,
    bevelSegments: 4,
    curveSegments: 24,
  }));
  // 归一化实木 UV，使木纹沿各边框自然展开
  const rPos = railGeo.attributes.position;
  const rUv = railGeo.attributes.uv;
  for (let i = 0; i < rPos.count; i++) {
    rUv.setXY(i, (rPos.getX(i) + hwOut) / (hwOut * 2), (rPos.getY(i) + hhOut) / (hhOut * 2));
  }
  rUv.needsUpdate = true;
  railGeo.rotateX(-Math.PI / 2);

  const railMesh = new THREE.Mesh(railGeo, woodMat);
  railMesh.position.y = 0.0;
  railMesh.castShadow = true;
  railMesh.receiveShadow = true;
  group.add(railMesh);

  // 5. 齐平皮质袋口内衬与流线型金属角/中袋护板
  for (const p of table.pockets) {
    const px = p.drawX - L / 2;
    const pz = W / 2 - p.drawY;
    const angleToOut = Math.atan2(-p.ny, p.nx);
    const rimSpan = p.corner ? Math.PI * 1.08 : Math.PI * 0.96;

    // 哑光皮质袋口翻边
    const lipGeo = track(new THREE.TorusGeometry(p.drawR * 1.01, 0.011, 10, 24, rimSpan));
    const lip = new THREE.Mesh(lipGeo, leatherMat);
    lip.rotation.x = Math.PI / 2;
    lip.rotation.z = angleToOut - rimSpan / 2;
    lip.position.set(px, frameH - 0.001, pz);
    group.add(lip);

    // 齐平金属袋口装饰护板（贴合顶面弧线，不再突出大方块）
    const plateRIn = p.drawR * 1.01;
    const plateROut = p.drawR * (p.corner ? 1.44 : 1.24);
    const plateSpan = p.corner ? Math.PI * 0.92 : Math.PI * 0.96;
    const plateShape = new THREE.Shape();
    plateShape.absarc(0, 0, plateROut, -plateSpan / 2, plateSpan / 2, false);
    plateShape.absarc(0, 0, plateRIn, plateSpan / 2, -plateSpan / 2, true);
    plateShape.closePath();

    const plateGeo = track(new THREE.ExtrudeGeometry(plateShape, {
      depth: 0.004,
      bevelEnabled: true,
      bevelThickness: 0.002,
      bevelSize: 0.002,
      bevelSegments: 2,
      curveSegments: 22,
    }));
    plateGeo.rotateX(-Math.PI / 2);
    const plate = new THREE.Mesh(plateGeo, metalMat);
    plate.rotation.y = -angleToOut;
    plate.position.set(px, frameH - 0.001, pz);
    plate.castShadow = true;
    plate.receiveShadow = true;
    group.add(plate);
  }

  // 6. 实木顶面珍珠母贝菱形瞄准点（中八 / 九球）
  if (table.key !== 'snooker') {
    const sightMat = track(new THREE.MeshPhysicalMaterial({ color: '#ede7d5', roughness: 0.18, clearcoat: 0.9 }));
    const sightGeo = track(new THREE.OctahedronGeometry(0.0075, 0));
    sightGeo.scale(1, 0.22, 0.68);
    const off = 0.032 + (outerRailW - 0.032) * 0.5;
    for (let i = 1; i < 8; i++) {
      if (i === 4) continue;
      const x = (L * i) / 8 - L / 2;
      for (const z of [-W / 2 - off, W / 2 + off]) {
        const s = new THREE.Mesh(sightGeo, sightMat);
        s.position.set(x, frameH + 0.0048, z);
        group.add(s);
      }
    }
    for (let i = 1; i < 4; i++) {
      const z = W / 2 - (W * i) / 4;
      for (const x of [-L / 2 - off, L / 2 + off]) {
        const s = new THREE.Mesh(sightGeo, sightMat);
        s.rotation.y = Math.PI / 2;
        s.position.set(x, frameH + 0.0048, z);
        group.add(s);
      }
    }
  }

  // 7. 金属腰线饰条 + 圆角球台裙边 + 金属脚垫锥形桌腿
  const trimShape = makeRoundedRectShape(hwOut - 0.008, hhOut - 0.008, rOuter - 0.008);
  const trimGeo = track(new THREE.ExtrudeGeometry(trimShape, { depth: 0.010, bevelEnabled: false, curveSegments: 20 }));
  trimGeo.rotateX(-Math.PI / 2);
  const trim = new THREE.Mesh(trimGeo, metalMat);
  trim.position.y = -0.012;
  trim.castShadow = true;
  group.add(trim);

  const skirtH = 0.135;
  const skirtShape = makeRoundedRectShape(hwOut - 0.018, hhOut - 0.018, rOuter - 0.018);
  const skirtGeo = track(new THREE.ExtrudeGeometry(skirtShape, { depth: skirtH, bevelEnabled: false, curveSegments: 20 }));
  skirtGeo.rotateX(-Math.PI / 2);
  const skirt = new THREE.Mesh(skirtGeo, darkApronMat);
  skirt.position.y = -skirtH - 0.012;
  skirt.castShadow = true;
  skirt.receiveShadow = true;
  group.add(skirt);

  // 锥形实木桌腿 + 顶部金属环箍 + 底部调节脚垫
  const legH = 0.62;
  const floorY = -skirtH - legH - 0.012;
  const legGeo = track(new THREE.CylinderGeometry(0.056, 0.034, legH, 20));
  const collarGeo = track(new THREE.CylinderGeometry(0.059, 0.057, 0.025, 20));
  const footGeo = track(new THREE.CylinderGeometry(0.036, 0.042, 0.024, 20));
  const legXs = table.key === 'snooker' ? [-hwOut * 0.80, 0, hwOut * 0.80] : [-hwOut * 0.78, hwOut * 0.78];
  for (const lx of legXs) {
    for (const lz of [-hhOut * 0.72, hhOut * 0.72]) {
      const leg = new THREE.Mesh(legGeo, darkApronMat);
      leg.position.set(lx, -skirtH - 0.012 - legH / 2, lz);
      leg.castShadow = true;
      group.add(leg);

      const collar = new THREE.Mesh(collarGeo, metalMat);
      collar.position.set(lx, -skirtH - 0.024, lz);
      group.add(collar);

      const foot = new THREE.Mesh(footGeo, metalMat);
      foot.position.set(lx, floorY + 0.012, lz);
      foot.castShadow = true;
      group.add(foot);
    }
  }

  // 8. 球房深色径向渐晕地板
  const floorGeo = track(new THREE.PlaneGeometry(18, 18));
  floorGeo.rotateX(-Math.PI / 2);
  const floorMat = track(new THREE.MeshStandardMaterial({
    map: textures.floorTex,
    roughness: 0.92,
    metalness: 0.0,
  }));
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.position.y = floorY;
  floor.receiveShadow = true;
  group.add(floor);

  return {
    group,
    lightCanopy: null,
    dispose() {
      for (const item of disposables) item.dispose();
    },
  };
}
