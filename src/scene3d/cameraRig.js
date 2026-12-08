import * as THREE from 'three';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function createCameraRig(camera) {
  let mode = 'fp';
  let fpPitch = 0.24; // ~13.7 deg: authentic standing first-person cueing angle
  let fpDist = 1.06;
  let orbitYaw = -Math.PI * 0.35;
  let orbitPitch = 0.56;
  let orbitDist = 2.85;
  let followYawOffset = 0;
  let followPitch = 0.54;
  let followDistScale = 1.0;

  const curPos = new THREE.Vector3(-1.4, 0.42, 0.5);
  const curTarget = new THREE.Vector3(0, 0.03, 0);
  const wantPos = new THREE.Vector3();
  const wantTarget = new THREE.Vector3();
  const curUp = new THREE.Vector3(0, 1, 0);
  const wantUp = new THREE.Vector3(0, 1, 0);

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const tmpPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const tmpHit = new THREE.Vector3();

  function computeDesired({ table, cue, aim, aspect }) {
    const { L, W, R, railWidth } = table;
    const cx = cue ? cue.x - L / 2 : -L / 4;
    const cz = cue ? W / 2 - cue.y : 0;
    const fx = Math.cos(aim);
    const fz = -Math.sin(aim);

    if (mode === 'top') {
      const halfFov = THREE.MathUtils.degToRad(camera.fov * 0.5);
      const totalL = L + 2 * railWidth + 0.16;
      const totalW = W + 2 * railWidth + 0.16;
      const hZ = (totalW * 0.5) / Math.tan(halfFov);
      const hX = (totalL * 0.5) / (Math.tan(halfFov) * Math.max(0.4, aspect));
      const h = Math.max(hZ, hX);
      wantPos.set(0, h, 0.0001);
      wantTarget.set(0, 0, 0);
      wantUp.set(0, 0, -1);
      return;
    }

    wantUp.set(0, 1, 0);

    if (mode === 'fp') {
      const horiz = fpDist * Math.cos(fpPitch);
      const px = cx - fx * horiz;
      const pz = cz - fz * horiz;
      let py = R + fpDist * Math.sin(fpPitch) + 0.04;
      // 当机位位于实木库框上方或外侧时，保证不穿入库边
      if (Math.abs(px) > L / 2 - 0.05 || Math.abs(pz) > W / 2 - 0.05) {
        py = Math.max(py, 0.145);
      }
      wantPos.set(px, py, pz);
      wantTarget.set(cx + fx * 0.65, R * 0.9, cz + fz * 0.65);
      return;
    }

    if (mode === 'follow') {
      const baseYaw = Math.atan2(-fz, -fx);
      const yaw = baseYaw + followYawOffset;
      const dist = Math.max(1.85, L * 0.72) * followDistScale;
      const horiz = dist * Math.cos(followPitch);
      const tx = cx * 0.3;
      const tz = cz * 0.3;
      wantPos.set(
        tx + horiz * Math.cos(yaw),
        R + dist * Math.sin(followPitch),
        tz + horiz * Math.sin(yaw)
      );
      wantTarget.set(tx, 0.02, tz);
      return;
    }

    // orbit
    const horiz = orbitDist * Math.cos(orbitPitch);
    wantPos.set(
      horiz * Math.cos(orbitYaw),
      orbitDist * Math.sin(orbitPitch),
      horiz * Math.sin(orbitYaw)
    );
    wantTarget.set(0, 0.02, 0);
  }

  return {
    getMode() {
      return mode;
    },
    setMode(next) {
      if (next === 'fp' || next === 'top' || next === 'orbit' || next === 'follow') {
        mode = next;
      }
    },
    adjustFp(dPitch, dDist) {
      fpPitch = clamp(fpPitch + dPitch, 0.10, 0.68);
      fpDist = clamp(fpDist + dDist, 0.58, 1.85);
    },
    adjustOrbit(dYaw, dPitch, dDist) {
      orbitYaw += dYaw;
      orbitPitch = clamp(orbitPitch + dPitch, 0.14, 1.42);
      orbitDist = clamp(orbitDist + dDist, 1.3, 5.4);
    },
    adjustFollow(dYaw, dPitch, dDistScale) {
      followYawOffset += dYaw;
      followPitch = clamp(followPitch + dPitch, 0.14, 1.38);
      followDistScale = clamp(followDistScale + dDistScale, 0.65, 1.8);
    },
    resetFollow() {
      followYawOffset = 0;
      followPitch = 0.54;
      followDistScale = 1.0;
    },
    zoom(delta) {
      if (mode === 'fp') fpDist = clamp(fpDist + delta * 0.0012, 0.58, 1.85);
      else if (mode === 'orbit') orbitDist = clamp(orbitDist + delta * 0.0022, 1.3, 5.4);
      else if (mode === 'follow') followDistScale = clamp(followDistScale + delta * 0.0008, 0.65, 1.8);
    },
    update(dt, state, instant = false) {
      computeDesired({ ...state, aspect: camera.aspect || 1.6 });
      const alpha = instant ? 1 : 1 - Math.exp(-9.5 * Math.min(0.08, Math.max(0.001, dt)));
      curPos.lerp(wantPos, alpha);
      curTarget.lerp(wantTarget, alpha);
      curUp.lerp(wantUp, alpha).normalize();
      camera.up.copy(curUp);
      camera.position.copy(curPos);
      camera.lookAt(curTarget);
    },
    snap(state) {
      this.update(0.016, state, true);
    },
    screenToTable(clientX, clientY, domElement, table) {
      const rect = domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return [table.L / 2, table.W / 2];
      ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndc, camera);
      tmpPlane.constant = -table.R;
      const hit = raycaster.ray.intersectPlane(tmpPlane, tmpHit);
      if (!hit) return null;
      return [hit.x + table.L / 2, table.W / 2 - hit.z];
    },
  };
}
