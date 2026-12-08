import * as THREE from 'three';
import { trackState } from '../physics/sim.js';
import { createTextureBank } from './textures.js';
import { buildTableGroup } from './tableMesh.js';
import { createCueRig } from './cueMesh.js';
import { createCameraRig } from './cameraRig.js';
import { createAidsLayer } from './aids3d.js';

export class Scene3D {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#0a0f0d');
    this.scene.fog = new THREE.Fog('#0a0f0d', 5.5, 13.5);

    this.camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.02, 24);
    this.textures = createTextureBank(this.renderer);
    this.scene.environment = this.textures.envMap;

    this._setupLights();

    this.tableRig = null;
    this.table = null;

    this.ballsGroup = new THREE.Group();
    this.scene.add(this.ballsGroup);
    this.ballSlots = new Map(); // id -> { mesh, shadow, mat, quat }
    this.ballGeo = null;
    this.shadowGeo = new THREE.PlaneGeometry(1, 1);
    this.shadowGeo.rotateX(-Math.PI / 2);

    this.cueRig = createCueRig();
    this.scene.add(this.cueRig.group);

    this.aids = createAidsLayer();
    this.scene.add(this.aids.group);

    this.cameraRig = createCameraRig(this.camera);

    // 动画状态与积分缓存（确保慢放、进度推进下球体滚动完全确定性）
    this.lastRenderTime = performance.now();
    this.lastSpinSimT = 0;
    this.lastSpinRes = null;
    this.pocketTimes = new Map(); // ballIndex -> { t, pocket, vx, vy }
    this.strikeAnim = null; // { start, dur, pullback }
    this.pullback = 0;
    this.latestState = null;

    this._contextLost = false;
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this._contextLost = true;
    });
    canvas.addEventListener('webglcontextrestored', () => {
      this._contextLost = false;
    });
  }

  _setupLights() {
    const hemi = new THREE.HemisphereLight(0xeef5f0, 0x161b18, 0.62);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xfff6e5, 1.85);
    key.position.set(0.35, 3.2, 0.25);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.near = 0.8;
    key.shadow.camera.far = 5.5;
    key.shadow.camera.left = -2.3;
    key.shadow.camera.right = 2.3;
    key.shadow.camera.top = 1.4;
    key.shadow.camera.bottom = -1.4;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.008;
    this.scene.add(key);
    this.keyLight = key;

    // 两侧对称赛场顶灯补光（无阴影，模拟长条吊灯均匀照明）
    for (const x of [-0.95, 0.95]) {
      const fill = new THREE.PointLight(0xfff3de, 1.35, 6.5, 1.4);
      fill.position.set(x, 1.42, 0);
      this.scene.add(fill);
    }

    const rim = new THREE.DirectionalLight(0xcbe2d8, 0.45);
    rim.position.set(-1.5, 1.6, -1.8);
    this.scene.add(rim);
  }

  resize(width, height) {
    if (width <= 0 || height <= 0) return;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  setTable(table) {
    if (this.tableRig) {
      this.scene.remove(this.tableRig.group);
      this.tableRig.dispose();
    }
    this.table = table;
    this.tableRig = buildTableGroup(table, this.textures);
    this.scene.add(this.tableRig.group);

    // 调整阴影相机范围适配中八/九球与 12 尺斯诺克台
    const halfL = table.L * 0.58;
    const halfW = table.W * 0.68;
    this.keyLight.shadow.camera.left = -halfL;
    this.keyLight.shadow.camera.right = halfL;
    this.keyLight.shadow.camera.top = halfW;
    this.keyLight.shadow.camera.bottom = -halfW;
    this.keyLight.shadow.camera.updateProjectionMatrix();

    if (this.ballGeo) this.ballGeo.dispose();
    this.ballGeo = new THREE.SphereGeometry(table.R, 36, 24);
    this.clearBalls();
  }

  clearBalls() {
    for (const slot of this.ballSlots.values()) {
      this.ballsGroup.remove(slot.mesh);
      this.ballsGroup.remove(slot.shadow);
      slot.mat.dispose();
      slot.shadowMat.dispose();
    }
    this.ballSlots.clear();
  }

  _ensureBalls(balls) {
    if (!this.table || !this.ballGeo) return;
    const activeIds = new Set(balls.map((b) => b.id));
    for (const [id, slot] of this.ballSlots.entries()) {
      if (!activeIds.has(id)) {
        this.ballsGroup.remove(slot.mesh);
        this.ballsGroup.remove(slot.shadow);
        slot.mat.dispose();
        slot.shadowMat.dispose();
        this.ballSlots.delete(id);
      }
    }

    const sScale = this.table.R * 2.55;
    for (const b of balls) {
      if (this.ballSlots.has(b.id)) continue;
      const tex = this.textures.getBallTexture(b);
      const mat = new THREE.MeshPhysicalMaterial({
        map: tex,
        roughness: 0.14,
        metalness: 0.0,
        clearcoat: 1.0,
        clearcoatRoughness: 0.06,
        envMapIntensity: 1.25,
      });
      const mesh = new THREE.Mesh(this.ballGeo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      // 初始朝向让号码球正面朝上或随机自然角度；母球六红点保持正对方向便于辨识
      const quat = new THREE.Quaternion();
      if (b.kind !== 'cue') {
        const hash = b.id.split('').reduce((a, c) => a * 31 + c.charCodeAt(0), 7);
        quat.setFromEuler(new THREE.Euler((hash % 17) * 0.25, (hash % 13) * 0.45, (hash % 11) * 0.2));
      }
      mesh.quaternion.copy(quat);

      const shadowMat = new THREE.MeshBasicMaterial({
        map: this.textures.shadowTex,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
      });
      const shadow = new THREE.Mesh(this.shadowGeo, shadowMat);
      shadow.scale.set(sScale, 1, sScale);
      shadow.position.y = 0.0008;

      this.ballsGroup.add(mesh);
      this.ballsGroup.add(shadow);
      this.ballSlots.set(b.id, { mesh, shadow, mat, shadowMat, quat });
    }
  }

  prepareShot(res) {
    this.lastSpinRes = res;
    this.lastSpinSimT = 0;
    this.pocketTimes.clear();
    for (const ev of res.events) {
      if (ev.type === 'pocket' && !this.pocketTimes.has(ev.i)) {
        this.pocketTimes.set(ev.i, ev);
      }
    }
  }

  triggerStrikeAnim(pullback, duration = 110) {
    this.strikeAnim = { start: performance.now(), dur: duration, pullback };
  }

  setPullback(pullback) {
    this.pullback = pullback;
  }

  syncAids(state) {
    this.latestState = state;
    this.aids.update(state);
  }

  renderFrame(now, state) {
    if (this._contextLost || !this.table) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastRenderTime) / 1000));
    this.lastRenderTime = now;

    this.latestState = state;
    const { balls, aim, side, height, elev, isAnim, animRes, animT, drag, matchOver, cameraMode } = state;
    const { L, W, R } = this.table;

    this._ensureBalls(balls);

    if (isAnim && animRes) {
      if (this.lastSpinRes !== animRes) this.prepareShot(animRes);
      const stepDt = Math.max(0, animT - this.lastSpinSimT);
      this.lastSpinSimT = animT;

      const tmpAxis = new THREE.Vector3();
      const tmpQ = new THREE.Quaternion();

      animRes.tracks.forEach((tr, i) => {
        const b = animRes.balls[i];
        const slot = this.ballSlots.get(b.id);
        if (!slot) return;

        const st = trackState(tr, animT);
        const pkEv = this.pocketTimes.get(i);

        if (pkEv && animT >= pkEv.t) {
          // 真实的进袋下坠物理过渡
          const fDt = animT - pkEv.t;
          const pk = this.table.pockets[pkEv.pocket];
          const blend = Math.min(1, fDt / 0.14);
          const wx = pkEv.x + (pk.drawX - pkEv.x) * blend;
          const wy = pkEv.y + (pk.drawY - pkEv.y) * blend;
          const fallY = R - 0.5 * 9.81 * fDt * fDt;
          if (fallY < -0.16) {
            slot.mesh.visible = false;
            slot.shadow.visible = false;
          } else {
            slot.mesh.visible = true;
            slot.mesh.position.set(wx - L / 2, fallY, W / 2 - wy);
            slot.shadow.visible = fallY > 0;
            slot.shadowMat.opacity = Math.max(0, 0.72 * (fallY / R));
          }
          return;
        }

        slot.mesh.visible = true;
        slot.shadow.visible = true;
        slot.shadowMat.opacity = 0.72;
        slot.mesh.position.set(st.x - L / 2, R, W / 2 - st.y);
        slot.shadow.position.set(st.x - L / 2, 0.0008, W / 2 - st.y);

        // 根据角速度积分更新球体 3D 自转四元数: ω_3d = (wx, wz, -wy)
        if (stepDt > 1e-6) {
          tmpAxis.set(st.wx, st.wz, -st.wy);
          const wMag = tmpAxis.length();
          if (wMag > 1e-4) {
            tmpAxis.divideScalar(wMag);
            tmpQ.setFromAxisAngle(tmpAxis, wMag * stepDt);
            slot.quat.premultiply(tmpQ).normalize();
            slot.mesh.quaternion.copy(slot.quat);
          }
        }
      });

      // 如果正在播放出杆前刺动画，继续短暂渲染球杆前推
      let showStrikeCue = false;
      let strikePb = 0;
      if (this.strikeAnim) {
        const p = (now - this.strikeAnim.start) / this.strikeAnim.dur;
        if (p < 1) {
          showStrikeCue = true;
          strikePb = this.strikeAnim.pullback * (1 - p * p) - 0.012 * Math.sin(p * Math.PI);
        } else {
          this.strikeAnim = null;
        }
      }
      this.cueRig.update({
        cue: balls[0],
        balls,
        aim, side, height, elev,
        pullback: strikePb,
        visible: showStrikeCue,
        table: this.table,
        dt,
      });

      if (state.aidLevel === 'full') {
        this.aids.update(state);
      }
    } else {
      for (const b of balls) {
        const slot = this.ballSlots.get(b.id);
        if (!slot) continue;
        slot.mesh.visible = b.on !== false;
        slot.shadow.visible = b.on !== false;
        slot.shadowMat.opacity = 0.72;
        slot.mesh.position.set(b.x - L / 2, R, W / 2 - b.y);
        slot.shadow.position.set(b.x - L / 2, 0.0008, W / 2 - b.y);
      }
      const showCue = !drag && !matchOver && !state.hideCue;
      this.cueRig.update({
        cue: balls[0],
        balls,
        aim, side, height, elev,
        pullback: this.pullback,
        visible: showCue,
        table: this.table,
        dt,
      });
    }

    // 俯视模式下隐藏顶部灯罩，避免遮挡视线
    if (this.tableRig?.lightCanopy) {
      this.tableRig.lightCanopy.visible = cameraMode !== 'top';
    }

    this.cameraRig.setMode(cameraMode);
    this.cameraRig.update(dt, {
      table: this.table,
      cue: balls[0],
      aim,
    });

    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.clearBalls();
    if (this.ballGeo) this.ballGeo.dispose();
    this.shadowGeo.dispose();
    if (this.tableRig) this.tableRig.dispose();
    this.cueRig.dispose();
    this.aids.dispose();
    this.textures.dispose();
    this.renderer.dispose();
  }
}
