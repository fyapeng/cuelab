import * as THREE from 'three';
import { snookerSpots } from '../layouts.js';

export const CLOTH_PALETTES = {
  eight: { main: '#166b5a', dark: '#0e483c', jaw: '#115446', railCloth: '#135c4d' },
  pool: { main: '#1a6b9a', dark: '#11486b', jaw: '#14557c', railCloth: '#155982' },
  snooker: { main: '#1b733e', dark: '#124e2a', jaw: '#155c32', railCloth: '#166033' },
};

const POOL_COLORS = {
  1: '#e6b400', 2: '#1a49c9', 3: '#cc2222', 4: '#6424c4', 5: '#df5209',
  6: '#137738', 7: '#7a1919', 8: '#151517', 9: '#e6b400',
  10: '#1a49c9', 11: '#cc2222', 12: '#6424c4', 13: '#df5209', 14: '#137738', 15: '#7a1919',
};

const SNOOKER_COLORS = {
  red: '#bf1717',
  yellow: '#eab308',
  green: '#157e3a',
  brown: '#6f3e19',
  blue: '#1c4bc4',
  pink: '#ea7ea4',
  black: '#141416',
};

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mixRgb(a, b, t) {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * 程序化生成等距柱状球体贴图：
 * - 母球：温润象牙白 + 6 个经典红点（无极区拉伸畸变）
 * - 美式/中八号码球：纯色/白底彩带 + 两侧对称圆标与清晰数字
 * - 斯诺克球：高饱和竞赛级纯色
 */
function createBallTexture(spec, maxAnisotropy) {
  const W = 512, H = 256;
  const canvas = makeCanvas(W, H);
  const ctx = canvas.getContext('2d');
  const ivory = [247, 243, 232];
  const img = ctx.createImageData(W, H);
  const d = img.data;

  if (spec.kind === 'cue') {
    const spotRed = [205, 32, 32];
    const spotAngle = 0.21;
    for (let py = 0; py < H; py++) {
      const v = (py + 0.5) / H;
      const theta = v * Math.PI;
      const sinT = Math.sin(theta), cosT = Math.cos(theta);
      for (let px = 0; px < W; px++) {
        const u = (px + 0.5) / W;
        const phi = u * 2 * Math.PI;
        const nx = sinT * Math.cos(phi);
        const ny = cosT;
        const nz = sinT * Math.sin(phi);
        const maxAxis = Math.max(Math.abs(nx), Math.abs(ny), Math.abs(nz));
        const ang = Math.acos(Math.min(1, maxAxis));
        const k = 1 - smoothstep(spotAngle - 0.025, spotAngle + 0.025, ang);
        const rgb = mixRgb(ivory, spotRed, k);
        const idx = (py * W + px) * 4;
        d[idx] = rgb[0]; d[idx + 1] = rgb[1]; d[idx + 2] = rgb[2]; d[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  } else if (spec.num) {
    const num = spec.num;
    const baseRgb = hexToRgb(POOL_COLORS[num] ?? '#888888');
    const stripe = num > 8;
    const bandHalf = 0.44;
    const medAngle = 0.41;

    for (let py = 0; py < H; py++) {
      const v = (py + 0.5) / H;
      const theta = v * Math.PI;
      const sinT = Math.sin(theta), cosT = Math.cos(theta);
      for (let px = 0; px < W; px++) {
        const u = (px + 0.5) / W;
        const phi = u * 2 * Math.PI;
        const nx = sinT * Math.cos(phi);
        const ny = cosT;
        const nz = sinT * Math.sin(phi);

        let rgb = baseRgb;
        if (stripe) {
          const lat = Math.abs(Math.asin(Math.max(-1, Math.min(1, ny))));
          const bandMask = 1 - smoothstep(bandHalf - 0.02, bandHalf + 0.02, lat);
          rgb = mixRgb(ivory, baseRgb, bandMask);
        }

        // 两个对向赤道位置 (nx = ±1, ny = 0, nz = 0) 放置白色号码圆标
        const angMed = Math.acos(Math.min(1, Math.abs(nx)));
        const medMask = 1 - smoothstep(medAngle - 0.02, medAngle + 0.02, angMed);
        rgb = mixRgb(rgb, ivory, medMask);

        const idx = (py * W + px) * 4;
        d[idx] = rgb[0]; d[idx + 1] = rgb[1]; d[idx + 2] = rgb[2]; d[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    // 在两个圆标中心 (u=0 -> x=0/W, u=0.5 -> x=W/2) 绘制球号
    // 因为 nx = ±1 对应 phi = 0 和 phi = pi（即 u = 0/1 与 u = 0.5）
    const drawNumberAt = (cx) => {
      ctx.save();
      ctx.fillStyle = '#141416';
      ctx.font = '800 54px system-ui, -apple-system, "Segoe UI", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(num), cx, H / 2 + 2);
      if (num === 6 || num === 9) {
        ctx.fillRect(cx - 14, H / 2 + 26, 28, 4.5);
      }
      ctx.restore();
    };
    drawNumberAt(W / 2);
    drawNumberAt(0);
    drawNumberAt(W);
  } else {
    const color = SNOOKER_COLORS[spec.sk] ?? spec.color ?? '#c81e1e';
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, W, H);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createClothTextures(tableKey, maxAnisotropy) {
  const pal = CLOTH_PALETTES[tableKey] ?? CLOTH_PALETTES.eight;
  const size = 256;
  const diffCanvas = makeCanvas(size, size);
  const bumpCanvas = makeCanvas(size, size);
  const dCtx = diffCanvas.getContext('2d');
  const bCtx = bumpCanvas.getContext('2d');
  const base = hexToRgb(pal.main);
  const dImg = dCtx.createImageData(size, size);
  const bImg = bCtx.createImageData(size, size);

  let seed = 1337;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const weave = ((x + y) % 2 === 0 ? 1 : -1) * 0.022;
      const grain = (rnd() - 0.5) * 0.045;
      const delta = weave + grain;
      const i = (y * size + x) * 4;
      dImg.data[i] = Math.max(0, Math.min(255, Math.round(base[0] * (1 + delta))));
      dImg.data[i + 1] = Math.max(0, Math.min(255, Math.round(base[1] * (1 + delta))));
      dImg.data[i + 2] = Math.max(0, Math.min(255, Math.round(base[2] * (1 + delta))));
      dImg.data[i + 3] = 255;

      const bv = Math.max(0, Math.min(255, Math.round(128 + (weave * 280 + grain * 180))));
      bImg.data[i] = bImg.data[i + 1] = bImg.data[i + 2] = bv;
      bImg.data[i + 3] = 255;
    }
  }
  dCtx.putImageData(dImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  const map = new THREE.CanvasTexture(diffCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(14, 7);
  map.anisotropy = maxAnisotropy;

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(14, 7);
  bumpMap.anisotropy = maxAnisotropy;

  return { map, bumpMap };
}

function createMarkingsTexture(table, maxAnisotropy) {
  const W = 1024, H = 512;
  const c = makeCanvas(W, H);
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, W, H);

  // Physics: x in [0, L] -> u = x/L; y in [0, W] -> v = 1 - y/W (since canvas Y goes down while Three.js Z = W/2 - y)
  const X = (x) => (x / table.L) * W;
  const Y = (y) => ((table.W - y) / table.W) * H;

  const spot = (x, y, r = 3.6) => {
    ctx.beginPath();
    ctx.arc(X(x), Y(y), r, 0, Math.PI * 2);
    ctx.fill();
  };

  if (table.key !== 'snooker') {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(X(table.L / 4), 0);
    ctx.lineTo(X(table.L / 4), H);
    ctx.stroke();

    ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
    spot(table.L / 4, table.W / 2, 4);
    spot((3 * table.L) / 4, table.W / 2, 4.5);

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(X((3 * table.L) / 4), Y(table.W / 2), 9, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    const sp = snookerSpots(table);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(X(sp.baulk), 0);
    ctx.lineTo(X(sp.baulk), H);
    ctx.stroke();

    ctx.beginPath();
    const rx = (sp.dR / table.L) * W;
    const ry = (sp.dR / table.W) * H;
    ctx.ellipse(X(sp.baulk), Y(table.W / 2), rx, ry, 0, Math.PI / 2, (Math.PI * 3) / 2);
    ctx.stroke();

    ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
    for (const k of ['yellow', 'green', 'brown', 'blue', 'pink', 'black']) {
      spot(sp[k][0], sp[k][1], 3.5);
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createWoodTexture(maxAnisotropy) {
  const W = 1024, H = 256;
  const c = makeCanvas(W, H);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#361e12';
  ctx.fillRect(0, 0, W, H);
  for (let y = 0; y < H; y += 1) {
    const wave = Math.sin(y * 0.11) * 12 + Math.cos(y * 0.04) * 7;
    const shade = 0.80 + 0.24 * Math.sin(y * 0.19 + wave * 0.05) + 0.08 * Math.cos(y * 0.43);
    ctx.fillStyle = `rgb(${Math.round(66 * shade)}, ${Math.round(35 * shade)}, ${Math.round(21 * shade)})`;
    ctx.fillRect(0, y, W, 1);
  }
  ctx.globalAlpha = 0.11;
  ctx.strokeStyle = '#170a05';
  ctx.lineWidth = 1.6;
  for (let i = 0; i < 48; i++) {
    const y0 = (i / 48) * H;
    ctx.beginPath();
    ctx.moveTo(0, y0);
    ctx.bezierCurveTo(W * 0.32, y0 + Math.sin(i * 1.3) * 10, W * 0.68, y0 - Math.cos(i * 0.9) * 10, W, y0);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 1);
  tex.anisotropy = maxAnisotropy;
  return tex;
}

function createClothVignetteTexture(table, maxAnisotropy) {
  const W = 1024, H = 512;
  const c = makeCanvas(W, H);
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, W, H);

  // 赛场顶部主灯中心微暖聚光感
  const spot = ctx.createRadialGradient(W * 0.5, H * 0.5, W * 0.05, W * 0.5, H * 0.5, W * 0.48);
  spot.addColorStop(0, 'rgba(255, 250, 232, 0.075)');
  spot.addColorStop(0.65, 'rgba(255, 250, 232, 0.015)');
  spot.addColorStop(1, 'rgba(0, 0, 0, 0.08)');
  ctx.fillStyle = spot;
  ctx.fillRect(0, 0, W, H);

  // 四周库边内侧柔和环境光遮蔽（AO 阴影带）
  const edgeW = Math.round((0.085 / table.L) * W);
  const edgeH = Math.round((0.085 / table.W) * H);

  const gTop = ctx.createLinearGradient(0, 0, 0, edgeH);
  gTop.addColorStop(0, 'rgba(0,0,0,0.34)');
  gTop.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = gTop;
  ctx.fillRect(0, 0, W, edgeH);

  const gBot = ctx.createLinearGradient(0, H, 0, H - edgeH);
  gBot.addColorStop(0, 'rgba(0,0,0,0.34)');
  gBot.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = gBot;
  ctx.fillRect(0, H - edgeH, W, edgeH);

  const gLeft = ctx.createLinearGradient(0, 0, edgeW, 0);
  gLeft.addColorStop(0, 'rgba(0,0,0,0.34)');
  gLeft.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = gLeft;
  ctx.fillRect(0, 0, edgeW, H);

  const gRight = ctx.createLinearGradient(W, 0, W - edgeW, 0);
  gRight.addColorStop(0, 'rgba(0,0,0,0.34)');
  gRight.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = gRight;
  ctx.fillRect(W - edgeW, 0, edgeW, H);

  // 袋口周围轻微加深
  const X = (x) => (x / table.L) * W;
  const Y = (y) => ((table.W - y) / table.W) * H;
  for (const p of table.pockets) {
    const px = X(p.mx), py = Y(p.my);
    const r = (p.drawR * 2.2 / table.L) * W;
    const pg = ctx.createRadialGradient(px, py, r * 0.15, px, py, r);
    pg.addColorStop(0, 'rgba(0,0,0,0.28)');
    pg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = pg;
    ctx.beginPath();
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

function createFloorTexture() {
  const S = 512;
  const c = makeCanvas(S, S);
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(S / 2, S / 2, S * 0.04, S / 2, S / 2, S * 0.48);
  g.addColorStop(0, '#18201d');
  g.addColorStop(0.45, '#101614');
  g.addColorStop(1, '#0a0f0d');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createShadowTexture() {
  const S = 128;
  const c = makeCanvas(S, S);
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(S / 2, S / 2, S * 0.06, S / 2, S / 2, S * 0.48);
  g.addColorStop(0, 'rgba(0, 0, 0, 0.68)');
  g.addColorStop(0.55, 'rgba(0, 0, 0, 0.28)');
  g.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

export function createEnvironmentMap(renderer) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color('#0c1110');

  // 球房上方长条柔光灯箱：在光滑球体上形成真实的矩形高光反射
  const lampGeo = new THREE.PlaneGeometry(3.2, 1.3);
  const lampMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.8, 2.72, 2.55), side: THREE.DoubleSide });
  const lamp = new THREE.Mesh(lampGeo, lampMat);
  lamp.position.set(0, 3.0, 0);
  lamp.rotation.x = Math.PI / 2;
  envScene.add(lamp);

  // 两侧柔和暖色墙面反光
  const wallMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.28, 0.30, 0.28), side: THREE.DoubleSide });
  const sideGeo = new THREE.PlaneGeometry(8, 3);
  for (const [x, z, ry] of [[0, -4, 0], [0, 4, Math.PI], [-4.5, 0, Math.PI / 2], [4.5, 0, -Math.PI / 2]]) {
    const w = new THREE.Mesh(sideGeo, wallMat);
    w.position.set(x, 1.0, z);
    w.rotation.y = ry;
    envScene.add(w);
  }

  const rt = pmrem.fromScene(envScene, 0.035);
  lampGeo.dispose();
  lampMat.dispose();
  sideGeo.dispose();
  wallMat.dispose();
  pmrem.dispose();
  return rt.texture;
}

export function createTextureBank(renderer) {
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const ballCache = new Map();
  const clothCache = new Map();
  const woodTex = createWoodTexture(maxAniso);
  const shadowTex = createShadowTexture();
  const floorTex = createFloorTexture();
  const envMap = createEnvironmentMap(renderer);

  return {
    envMap,
    woodTex,
    shadowTex,
    floorTex,
    getBallTexture(ball) {
      const key = ball.kind === 'cue' ? 'cue' : ball.num ? `p${ball.num}` : `sk_${ball.sk}`;
      if (!ballCache.has(key)) ballCache.set(key, createBallTexture(ball, maxAniso));
      return ballCache.get(key);
    },
    getClothTextures(tableKey) {
      if (!clothCache.has(tableKey)) clothCache.set(tableKey, createClothTextures(tableKey, maxAniso));
      return clothCache.get(tableKey);
    },
    createMarkingsTexture(table) {
      return createMarkingsTexture(table, maxAniso);
    },
    createClothVignetteTexture(table) {
      return createClothVignetteTexture(table, maxAniso);
    },
    dispose() {
      for (const t of ballCache.values()) t.dispose();
      for (const c of clothCache.values()) { c.map.dispose(); c.bumpMap.dispose(); }
      woodTex.dispose();
      shadowTex.dispose();
      floorTex.dispose();
      envMap.dispose();
    },
  };
}
