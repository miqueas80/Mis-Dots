// Casa de Dots 3D — escena Three.js autocontenida (sin CDN).
// Los personajes son modelos procedurales: cuerpo, ojos, brazos, piernas y antena.
// Estados: idle → walk → sit → type, sincronizados con el estado real de cada Dot.
import * as THREE from './vendor/three.module.min.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * dt));

const DESK_X = [-4.45, -1.5, 1.5, 4.45];
const DESK_Z = -2.7;
const CHAIR_Z = -3.95;
const WANDER = [
  [-2.4, 1.6], [2.6, 1.2], [4.3, -0.9], [0.6, 2.5], [-4.4, 0.3], [1.2, -0.4]
];
const BODY_SCALE = 1.4;
const WORK_ZONES = {
  planning: [3.85, -3.55],
  research: [-4.35, 0.92],
  meeting: [1.42, 1.38]
};
const ZONE_OFFSETS = [
  [0, 0], [-0.75, 0.35], [0.75, 0.35], [0, 0.75]
];

function makeWoodTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#b98a5f';
  g.fillRect(0, 0, 512, 512);
  for (let row = 0; row < 8; row++) {
    const y = row * 64;
    g.fillStyle = row % 2 ? '#b2835a' : '#c09167';
    g.fillRect(0, y, 512, 62);
    g.strokeStyle = 'rgba(88,52,30,.35)';
    g.lineWidth = 2;
    g.beginPath(); g.moveTo(0, y + 63); g.lineTo(512, y + 63); g.stroke();
    for (let i = 0; i < 18; i++) {
      g.strokeStyle = `rgba(92,56,32,${0.04 + Math.random() * 0.07})`;
      g.lineWidth = 1 + Math.random();
      g.beginPath();
      const gy = y + 8 + Math.random() * 48;
      g.moveTo(0, gy);
      g.bezierCurveTo(160, gy + Math.random() * 8 - 4, 340, gy + Math.random() * 8 - 4, 512, gy);
      g.stroke();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(4, 3);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function makeSkyTexture() {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 256;
  const g = c.getContext('2d');
  const grd = g.createLinearGradient(0, 0, 0, 256);
  grd.addColorStop(0, '#8fd4f2');
  grd.addColorStop(0.62, '#d9f1f7');
  grd.addColorStop(1, '#f6e3bd');
  g.fillStyle = grd; g.fillRect(0, 0, 512, 256);
  g.fillStyle = 'rgba(255,255,255,.85)';
  for (const [x, y, r] of [[90, 70, 34], [130, 64, 26], [62, 82, 22], [350, 52, 30], [392, 62, 22], [318, 70, 20]]) {
    g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  }
  g.fillStyle = 'rgba(120,170,110,.5)';
  g.beginPath(); g.ellipse(260, 236, 300, 40, 0, 0, Math.PI * 2); g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function makeLabel(text, accent) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 128;
  const g = c.getContext('2d');
  g.clearRect(0, 0, 512, 128);
  const w = Math.min(470, 90 + text.length * 26);
  const x = (512 - w) / 2;
  g.fillStyle = 'rgba(10,17,30,.86)';
  g.strokeStyle = accent;
  g.lineWidth = 5;
  const r = 46;
  g.beginPath();
  g.moveTo(x + r, 14); g.lineTo(x + w - r, 14); g.quadraticCurveTo(x + w, 14, x + w, 14 + r);
  g.lineTo(x + w, 114 - r); g.quadraticCurveTo(x + w, 114, x + w - r, 114);
  g.lineTo(x + r, 114); g.quadraticCurveTo(x, 114, x, 114 - r);
  g.lineTo(x, 14 + r); g.quadraticCurveTo(x, 14, x + r, 14);
  g.closePath(); g.fill(); g.stroke();
  g.fillStyle = '#f8fafc';
  g.font = '700 54px Inter, system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text.length > 16 ? text.slice(0, 15) + '…' : text, 256, 66);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function makeStatusLabel(text, color) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 96;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(9,15,27,.88)';
  g.strokeStyle = color || '#818cf8';
  g.lineWidth = 5;
  g.beginPath();
  g.roundRect ? g.roundRect(10, 10, 492, 76, 28) : g.rect(10, 10, 492, 76);
  g.fill(); g.stroke();
  g.fillStyle = '#f8fafc';
  g.font = '700 34px Inter, system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const value = String(text || 'Disponible');
  g.fillText(value.length > 24 ? value.slice(0, 23) + '…' : value, 256, 49);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function makeBubbleTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(255,255,255,.95)';
  g.beginPath(); g.ellipse(64, 56, 46, 34, 0, 0, Math.PI * 2); g.fill();
  g.beginPath(); g.moveTo(52, 84); g.lineTo(44, 106); g.lineTo(70, 88); g.closePath(); g.fill();
  g.fillStyle = '#6366f1';
  for (const x of [44, 64, 84]) { g.beginPath(); g.arc(x, 56, 6, 0, Math.PI * 2); g.fill(); }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function makeGlyphTexture(text, color) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(9,15,27,.9)';
  g.strokeStyle = color;
  g.lineWidth = 5;
  g.beginPath();
  g.roundRect ? g.roundRect(10, 24, 108, 80, 18) : g.rect(10, 24, 108, 80);
  g.fill(); g.stroke();
  g.fillStyle = '#f8fafc';
  g.font = '700 42px "JetBrains Mono", monospace';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, 64, 66);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function standard(color, opts = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.62, metalness: 0.04, ...opts });
}

function box(w, h, d, mat, x = 0, y = 0, z = 0, shadow = true) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = shadow; m.receiveShadow = true;
  return m;
}

class DotCharacter {
  constructor(app, data, index) {
    this.app = app;
    this.id = data.id;
    this.index = index;
    this.busy = Boolean(data.busy);
    this.color = data.color || '#f97316';
    this.name = data.name || 'Dot';
    this.role = data.role || '';
    this.appearance = data.appearance || {};
    this.phase = data.phase || (this.busy ? 'Trabajando…' : 'Disponible');
    this.title = data.title || '';
    this.elapsed = data.elapsed || '';
    this.delegated = Boolean(data.delegated);
    this.workTarget = null;
    this.state = 'idle';
    this.target = new THREE.Vector3();
    this.walkPhase = Math.random() * 10;
    this.idleTimer = Math.random() * 3;
    this.blinkTimer = 2 + Math.random() * 4;
    this.sit = 0;
    this.lookTarget = null;
    this.desk = index % DESK_X.length;
    const row = Math.floor(index / DESK_X.length);
    this.home = row === 0
      ? new THREE.Vector3(DESK_X[this.desk], 0, CHAIR_Z)
      : new THREE.Vector3(DESK_X[this.desk] + (row % 2 ? 0.66 : -0.66), 0, CHAIR_Z + 0.62 + row * 0.2);
    this.group = new THREE.Group();
    this.group.userData.dotId = this.id;
    this.build();
    this.group.position.copy(this.home);
    this.group.position.y = 0.16;
    this.group.rotation.y = 0;
    this.sit = 1;
    this.state = this.busy ? 'type' : 'idle';
    this.target.copy(this.home);
    app.scene.add(this.group);
  }

  build() {
    const accent = new THREE.Color(this.color);
    const dark = accent.clone().multiplyScalar(0.72);
    const light = accent.clone().lerp(new THREE.Color('#ffffff'), 0.45);

    this.bodyMat = standard(accent, { roughness: 0.5 });
    this.darkMat = standard(dark, { roughness: 0.55 });
    this.lightMat = standard(light, { roughness: 0.6 });

    this.body = new THREE.Group();
    this.body.scale.setScalar(BODY_SCALE);
    this.group.add(this.body);

    const torso = new THREE.Mesh(new THREE.SphereGeometry(0.36, 36, 28), this.bodyMat);
    torso.scale.set(1, 1.12, 0.95);
    torso.position.y = 0.66;
    torso.castShadow = true;
    torso.userData.dotId = this.id;
    this.body.add(torso);
    this.torso = torso;

    const belly = new THREE.Mesh(new THREE.SphereGeometry(0.24, 28, 20), this.lightMat);
    belly.scale.set(1, 1.1, 0.42);
    belly.position.set(0, 0.56, 0.29);
    this.body.add(belly);

    // Ojos
    this.eyes = [];
    for (const sx of [-1, 1]) {
      const eye = new THREE.Group();
      eye.position.set(sx * 0.125, 0.82, 0.28);
      const white = new THREE.Mesh(new THREE.SphereGeometry(0.1, 20, 16), standard('#ffffff', { roughness: 0.25 }));
      white.scale.set(1, 1.15, 0.6);
      white.userData.dotId = this.id;
      eye.add(white);
      const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.055, 16, 12), standard('#172033', { roughness: 0.3 }));
      pupil.position.set(0, 0, 0.055);
      eye.add(pupil);
      const glint = new THREE.Mesh(new THREE.SphereGeometry(0.018, 8, 8), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
      glint.position.set(0.022, 0.028, 0.096);
      eye.add(glint);
      this.body.add(eye);
      this.eyes.push(eye);
    }

    const mouth = new THREE.Mesh(new THREE.TorusGeometry(0.045, 0.014, 8, 18, Math.PI), standard('#3b2233'));
    mouth.position.set(0, 0.68, 0.33);
    mouth.rotation.set(Math.PI, 0, 0);
    this.body.add(mouth);

    for (const sx of [-1, 1]) {
      const blush = new THREE.Mesh(new THREE.SphereGeometry(0.045, 14, 10), standard('#ff9bb3', { roughness: 0.8, transparent: true, opacity: 0.7 }));
      blush.scale.set(1.2, 0.6, 0.3);
      blush.position.set(sx * 0.235, 0.7, 0.25);
      this.body.add(blush);
    }

    // Antena con bolita luminosa
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.018, 0.24, 8), this.darkMat);
    stem.position.set(0, 1.06, 0);
    this.body.add(stem);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.055, 16, 12), standard(this.color, { emissive: this.color, emissiveIntensity: 0.55 }));
    tip.position.set(0, 1.2, 0);
    this.body.add(tip);
    this.antenna = tip;

    // Brazos articulados
    this.arms = [];
    for (const sx of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.set(sx * 0.34, 0.74, 0);
      const arm = new THREE.Mesh(new THREE.CapsuleGeometry(0.062, 0.18, 8, 14), this.bodyMat);
      arm.position.y = -0.12;
      arm.castShadow = true;
      arm.userData.dotId = this.id;
      pivot.add(arm);
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.075, 14, 12), this.lightMat);
      hand.position.y = -0.25;
      hand.userData.dotId = this.id;
      pivot.add(hand);
      pivot.rotation.z = sx * 0.25;
      this.body.add(pivot);
      this.arms.push(pivot);
    }

    // Piernas y pies
    this.legs = [];
    for (const sx of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.set(sx * 0.15, 0.3, 0);
      const leg = new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.12, 8, 12), this.darkMat);
      leg.position.y = -0.12;
      leg.castShadow = true;
      leg.userData.dotId = this.id;
      pivot.add(leg);
      const foot = new THREE.Mesh(new THREE.SphereGeometry(0.09, 14, 12), standard('#2b3445'));
      foot.scale.set(1, 0.7, 1.3);
      foot.position.set(0, -0.24, 0.05);
      foot.castShadow = true;
      foot.userData.dotId = this.id;
      pivot.add(foot);
      this.body.add(pivot);
      this.legs.push(pivot);
    }

    // Accesorio según personalización (o rol como respaldo)
    const role = (this.role || '').toLowerCase();
    const acc = this.appearance?.accessory || (
      /ingenier|dev|builder|arquitect/.test(role)
        ? 'hardhat'
        : (/investig|scout|analista/.test(role) ? 'cap' : 'none')
    );
    if (acc === 'hardhat') {
      const hat = new THREE.Mesh(new THREE.SphereGeometry(0.3, 24, 14, 0, Math.PI * 2, 0, Math.PI / 2), standard('#f5b301', { roughness: 0.4 }));
      hat.scale.set(1.02, 0.75, 1.02);
      hat.position.set(0, 0.96, 0);
      this.body.add(hat);
      const brim = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.035, 8, 28), standard('#e0a000'));
      brim.rotation.x = Math.PI / 2;
      brim.position.set(0, 0.97, 0);
      this.body.add(brim);
    } else if (acc === 'cap') {
      const cap = new THREE.Mesh(new THREE.SphereGeometry(0.305, 24, 14, 0, Math.PI * 2, 0, Math.PI / 2.6), standard('#1f6f5c'));
      cap.position.set(0, 0.95, 0);
      this.body.add(cap);
      const bill = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.035, 0.22), standard('#15584a'));
      bill.position.set(0, 0.98, 0.25);
      this.body.add(bill);
    } else if (acc === 'glasses') {
      const frameMat = standard('#0f172a', { roughness: 0.3, metalness: 0.4 });
      for (const sx of [-1, 1]) {
        const lens = new THREE.Mesh(new THREE.TorusGeometry(0.115, 0.018, 8, 20), frameMat);
        lens.position.set(sx * 0.13, 0.82, 0.345);
        this.body.add(lens);
      }
      const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.018, 0.018), frameMat);
      bridge.position.set(0, 0.82, 0.345);
      this.body.add(bridge);
    } else if (acc === 'headphones') {
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.38, 0.032, 8, 24, Math.PI), standard('#334155', { roughness: 0.4, metalness: 0.35 }));
      band.position.set(0, 0.72, 0);
      this.body.add(band);
      const cupMat = standard('#6366f1', { roughness: 0.35, metalness: 0.2 });
      for (const sx of [-1, 1]) {
        const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.095, 0.07, 16), cupMat);
        cup.rotation.z = Math.PI / 2;
        cup.position.set(sx * 0.38, 0.74, 0);
        this.body.add(cup);
      }
    } else if (acc === 'crown') {
      const crownMat = standard('#facc15', { roughness: 0.25, metalness: 0.65 });
      const ring = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.16, 0.12, 6, 1, true), crownMat);
      ring.position.set(0, 1.07, 0);
      this.body.add(ring);
      for (let i = 0; i < 5; i++) {
        const ang = (i / 5) * Math.PI * 2;
        const spike = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.11, 4), crownMat);
        spike.position.set(Math.cos(ang) * 0.17, 1.16, Math.sin(ang) * 0.17);
        this.body.add(spike);
      }
    }

    // Etiqueta de nombre
    this.labelMat = new THREE.SpriteMaterial({ map: makeLabel(this.name, this.color), transparent: true, depthTest: false });
    this.label = new THREE.Sprite(this.labelMat);
    this.label.scale.set(1.45, 0.36, 1);
    this.label.position.set(0, 1.74, 0);
    this.label.renderOrder = 30;
    this.group.add(this.label);

    this.statusMat = new THREE.SpriteMaterial({ map: makeStatusLabel(this.displayStatus(), this.statusColor()), transparent: true, depthTest: false });
    this.statusLabel = new THREE.Sprite(this.statusMat);
    this.statusLabel.scale.set(1.38, 0.26, 1);
    this.statusLabel.position.set(0, 1.45, 0);
    this.statusLabel.renderOrder = 30;
    this.group.add(this.statusLabel);

    // Rombo del Dot activo
    this.plumbob = new THREE.Mesh(new THREE.OctahedronGeometry(0.14), new THREE.MeshStandardMaterial({
      color: '#a78bfa', emissive: '#8b5cf6', emissiveIntensity: 1.6, roughness: 0.2, metalness: 0.1
    }));
    this.plumbob.scale.set(1, 1.6, 1);
    this.plumbob.position.set(0, 2.3, 0);
    this.plumbob.visible = false;
    this.group.add(this.plumbob);

    // Burbuja de pensamiento
    this.bubbleMat = new THREE.SpriteMaterial({ map: makeBubbleTexture(), transparent: true, opacity: 0, depthTest: false });
    this.bubble = new THREE.Sprite(this.bubbleMat);
    this.bubble.scale.set(0.56, 0.56, 1);
    this.bubble.position.set(0.78, 1.62, 0);
    this.bubble.renderOrder = 31;
    this.group.add(this.bubble);

    // Glifos de código que flotan cuando el Dot está trabajando
    this.fx = new THREE.Group();
    this.fx.position.set(0, 1.3, 0.25);
    this.fx.visible = false;
    this.group.add(this.fx);
    this.fxSprites = ['</>', '{ }', '01'].map((glyph, i) => {
      const mat = new THREE.SpriteMaterial({ map: makeGlyphTexture(glyph, this.color), transparent: true, depthTest: false });
      const sp = new THREE.Sprite(mat);
      sp.scale.set(0.36, 0.36, 1);
      sp.position.set(0.82 + i * 0.2, i * 0.18, 0);
      sp.renderOrder = 32;
      this.fx.add(sp);
      return sp;
    });
  }

  setData(data) {
    const prevStatus = this.displayStatus();
    const prevColor = this.statusColor();
    const nameChanged = data.name !== this.name;
    const colorChanged = Boolean(data.color && data.color !== this.color);

    if (colorChanged) {
      this.color = data.color;
      const c = new THREE.Color(this.color);
      this.bodyMat.color.copy(c);
      this.lightMat.color.copy(c).lerp(new THREE.Color('#ffffff'), 0.45);
      this.darkMat.color.copy(c).multiplyScalar(0.72);
      this.antenna.material.color.copy(c);
      this.antenna.material.emissive.copy(c);
    }
    if (nameChanged || colorChanged) {
      this.name = data.name;
      this.labelMat.map?.dispose();
      this.labelMat.map = makeLabel(this.name, this.color);
      this.labelMat.needsUpdate = true;
    }

    this.busy = Boolean(data.busy);
    this.phase = data.phase || (this.busy ? 'Trabajando…' : 'Disponible');
    this.title = data.title || '';
    this.elapsed = data.elapsed || '';
    this.delegated = Boolean(data.delegated);

    const nextStatus = this.displayStatus();
    const nextColor = this.statusColor();
    if (nextStatus !== prevStatus || nextColor !== prevColor) {
      const nextMap = makeStatusLabel(nextStatus, nextColor);
      this.statusMat.map?.dispose();
      this.statusMat.map = nextMap;
      this.statusMat.needsUpdate = true;
    }
  }

  displayStatus() {
    return this.busy && this.elapsed ? `${this.phase} · ${this.elapsed}` : this.phase;
  }

  phaseTarget() {
    const [ox, oz] = ZONE_OFFSETS[this.index % ZONE_OFFSETS.length];
    if (this.delegated || /^Delegando/i.test(this.phase)) return [WORK_ZONES.meeting[0] + ox, WORK_ZONES.meeting[1] + oz];
    if (/investig|buscar|fuente|an[aá]lisis|leyendo/i.test(`${this.title} ${this.phase}`)) return [WORK_ZONES.research[0] + ox * 0.6, WORK_ZONES.research[1] + oz];
    if (/pensando|plan/i.test(this.phase)) return [WORK_ZONES.planning[0] + ox * 0.6, WORK_ZONES.planning[1] + oz * 0.6];
    return [this.home.x, this.home.z];
  }

  workStyle() {
    if (!this.workTarget || Math.hypot(this.workTarget[0] - this.home.x, this.workTarget[1] - this.home.z) < 0.3) return 'desk';
    if (this.delegated || /^Delegando/i.test(this.phase)) return 'meeting';
    if (/investig|buscar|fuente|an[aá]lisis|leyendo/i.test(`${this.title} ${this.phase}`)) return 'research';
    return 'planning';
  }

  statusColor() {
    if (!this.busy) return '#64748b';
    if (this.delegated || /^Delegando/i.test(this.phase)) return '#f59e0b';
    if (/Pensando/i.test(this.phase)) return '#a78bfa';
    if (/Revisando/i.test(this.phase)) return '#22d3ee';
    if (/Simulando/i.test(this.phase)) return '#34d399';
    return '#818cf8';
  }

  setActive(active) { this.active = active; }

  goTo(x, z) {
    this.target.set(x, 0, z);
    this.state = 'walk';
    this.sitTarget = 0;
  }

  update(dt, t) {
    const busy = this.busy;

    // Transiciones según estado real del Dot y zona asociada a la fase
    const zone = this.phaseTarget();
    const zoneChanged = !this.workTarget || Math.hypot(zone[0] - this.workTarget[0], zone[1] - this.workTarget[1]) > 0.08;
    if (busy && ((this.state !== 'type' && this.state !== 'walk') || (zoneChanged && (this.state === 'type' || (this.state === 'walk' && this.nextState === 'type'))))) {
      this.workTarget = [...zone];
      this.goTo(zone[0], zone[1]);
      this.nextState = 'type';
    }
    if (!busy && (this.state === 'type' || (this.state === 'walk' && this.nextState === 'type'))) {
      this.workTarget = null;
      this.nextState = null;
      this.state = 'walk';
      this.sitTarget = 0;
      this.idleTimer = 0;
      const spot = WANDER[(this.index + Math.floor(Math.random() * WANDER.length)) % WANDER.length];
      this.target.set(spot[0], 0, spot[1]);
    }

    let moving = false;
    const pos = this.group.position;
    const dx = this.target.x - pos.x;
    const dz = this.target.z - pos.z;
    const dist = Math.hypot(dx, dz);

    if (this.state === 'walk') {
      moving = true;
      this.sitTarget = 0;
      if (dist < 0.06) {
        moving = false;
        if (this.nextState === 'type') {
          this.state = 'type';
          this.nextState = null;
        } else {
          this.state = 'idle';
          this.idleTimer = 0;
          this.nextWander = 4 + Math.random() * 7;
        }
      } else {
        const speed = busy ? 1.7 : 1.15;
        const step = Math.min(dist, speed * dt);
        pos.x += (dx / dist) * step;
        pos.z += (dz / dist) * step;
        const wanted = Math.atan2(dx, dz);
        let diff = wanted - this.group.rotation.y;
        diff = Math.atan2(Math.sin(diff), Math.cos(diff));
        this.group.rotation.y += diff * Math.min(1, dt * 10);
      }
      this.walkPhase += dt * (busy ? 13 : 9);
    }

    if (this.state === 'idle') {
      this.idleTimer += dt;
      if (this.idleTimer > (this.nextWander || 6)) {
        const spot = WANDER[Math.floor(Math.random() * WANDER.length)];
        this.target.set(spot[0], 0, spot[1]);
        this.state = 'walk';
      }
    }

    // Sentarse en el escritorio; trabajar de pie en pizarra, biblioteca o reunión
    const style = this.workStyle();
    const seated = this.state === 'type' && style === 'desk';
    this.sit = damp(this.sit, seated ? 1 : 0, 7, dt);
    const baseY = seated ? 0.12 : 0;
    pos.y = damp(pos.y, baseY, 6, dt);

    // Postura
    const breath = 1 + Math.sin(t * 2 + this.index) * 0.02;
    if (this.state === 'type' && seated) {
      this.group.rotation.y = damp(this.group.rotation.y, 0, 5, dt);
      this.torso.position.y = 0.66 + Math.sin(t * 8) * 0.012;
      const typing = Math.sin(t * 16 + this.index) * 0.5;
      this.arms[0].rotation.x = 1.05 + typing * 0.22;
      this.arms[1].rotation.x = 1.05 - typing * 0.22;
      this.arms[0].rotation.z = 0.18;
      this.arms[1].rotation.z = -0.18;
      this.legs[0].rotation.x = -1.2;
      this.legs[1].rotation.x = -1.2;
      this.body.position.y = 0;
      this.body.scale.set(BODY_SCALE, BODY_SCALE * (1 - this.sit * 0.06), BODY_SCALE);
    } else if (this.state === 'type') {
      this.body.scale.set(BODY_SCALE, BODY_SCALE * breath, BODY_SCALE);
      this.body.position.y = Math.sin(t * 2.2 + this.index) * 0.018;
      this.legs[0].rotation.x = damp(this.legs[0].rotation.x, 0, 8, dt);
      this.legs[1].rotation.x = damp(this.legs[1].rotation.x, 0, 8, dt);
      const gesture = Math.sin(t * 2.5 + this.index) * 0.12;
      if (style === 'planning') {
        this.arms[0].rotation.x = 0.45 + gesture;
        this.arms[1].rotation.x = -0.22 - gesture;
        this.arms[0].rotation.z = 0.25;
        this.arms[1].rotation.z = -0.35;
      } else if (style === 'research') {
        this.arms[0].rotation.x = 0.7 + gesture;
        this.arms[1].rotation.x = 0.7 - gesture;
        this.arms[0].rotation.z = 0.12;
        this.arms[1].rotation.z = -0.12;
      } else {
        this.arms[0].rotation.x = 0.28 + gesture;
        this.arms[1].rotation.x = 0.28 - gesture;
        this.arms[0].rotation.z = 0.48;
        this.arms[1].rotation.z = -0.48;
      }
    } else {
      this.body.scale.set(BODY_SCALE, BODY_SCALE * breath, BODY_SCALE);
      if (moving) {
        const swing = Math.sin(this.walkPhase) * 0.55;
        this.legs[0].rotation.x = swing;
        this.legs[1].rotation.x = -swing;
        this.arms[0].rotation.x = -swing * 0.7;
        this.arms[1].rotation.x = swing * 0.7;
        this.arms[0].rotation.z = 0.25;
        this.arms[1].rotation.z = -0.25;
        this.body.position.y = Math.abs(Math.sin(this.walkPhase)) * 0.06;
      } else {
        this.legs[0].rotation.x = damp(this.legs[0].rotation.x, 0, 8, dt);
        this.legs[1].rotation.x = damp(this.legs[1].rotation.x, 0, 8, dt);
        this.arms[0].rotation.x = damp(this.arms[0].rotation.x, Math.sin(t * 1.7) * 0.08, 5, dt);
        this.arms[1].rotation.x = damp(this.arms[1].rotation.x, Math.sin(t * 1.7 + 1) * 0.08, 5, dt);
        this.body.position.y = Math.sin(t * 2 + this.index) * 0.012;
      }
    }

    // Parpadeo
    this.blinkTimer -= dt;
    let eyeScale = 1;
    if (this.blinkTimer < 0) eyeScale = Math.max(0.08, Math.abs(this.blinkTimer) * 12);
    if (this.blinkTimer < -0.16) this.blinkTimer = 2.5 + Math.random() * 4.5;
    for (const e of this.eyes) e.scale.y = eyeScale;

    // Burbuja de trabajo
    const targetOpacity = this.state === 'type' ? 0.95 : 0;
    this.bubbleMat.opacity = damp(this.bubbleMat.opacity, targetOpacity, 5, dt);
    this.bubble.position.y = 1.62 + Math.sin(t * 2.4 + this.index) * 0.04;

    // Glifos y pantalla encendida mientras trabaja
    this.fx.visible = this.state === 'type' && seated && !/Pensando|Revisando/i.test(this.phase);
    if (this.fx.visible) {
      this.fxSprites.forEach((sp, i) => {
        const phase = (t * 0.75 + i * 0.33) % 1;
        sp.position.y = 0.1 + phase * 0.9;
        sp.material.opacity = Math.sin(phase * Math.PI) * 0.95;
        sp.scale.setScalar(0.34 + Math.sin(phase * Math.PI) * 0.12);
      });
    }
    const screen = this.app.monitors?.[this.desk];
    if (screen) screen.emissiveIntensity = damp(screen.emissiveIntensity, seated ? (/Pensando/i.test(this.phase) ? 0.72 : 1.15) : 0.32, 4, dt);

    // Rombo activo
    this.plumbob.visible = Boolean(this.active);
    if (this.active) {
      this.plumbob.position.y = 2.3 + Math.sin(t * 2.2) * 0.09;
      this.plumbob.rotation.y += dt * 1.8;
    }

    // Etiqueta por encima de todo
    this.label.position.y = 1.74 + (this.active ? 0.14 : 0);
    this.statusLabel.position.y = this.label.position.y - 0.27;
    this.statusLabel.material.opacity = damp(this.statusLabel.material.opacity, this.busy ? 0.96 : 0.72, 5, dt);
    this.statusLabel.position.x = this.busy && (/Pensando|Revisando/i.test(this.phase)) ? Math.sin(t * 2.2 + this.index) * 0.025 : 0;
    this.antenna.material.emissiveIntensity = 0.35 + Math.sin(t * 3 + this.index) * 0.15 + (this.state === 'type' ? 0.3 : 0);

    // Brillito de selección
    if (this.ring) {
      this.ring.position.copy(this.group.position);
      this.ring.position.y = 0.03;
      this.ring.rotation.z += dt * 0.6;
      this.ring.visible = Boolean(this.hovered || this.active);
    }
  }

  setHover(v) {
    this.hovered = v;
    if (!this.ring) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.52, 40), new THREE.MeshBasicMaterial({
        color: '#a78bfa', transparent: true, opacity: 0.75, side: THREE.DoubleSide
      }));
      ring.rotation.x = -Math.PI / 2;
      this.ring = ring;
      this.app.scene.add(ring);
    }
  }

  dispose() {
    this.app.scene.remove(this.group);
    this.group.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material && o.material !== this.bodyMat && o.material !== this.darkMat && o.material !== this.lightMat) {
        if (o.material.map) o.material.map.dispose();
        o.material.dispose();
      }
    });
    this.bodyMat?.dispose();
    this.darkMat?.dispose();
    this.lightMat?.dispose();
    if (this.ring) { this.app.scene.remove(this.ring); this.ring.geometry.dispose(); this.ring.material.dispose(); }
    this.labelMat.map?.dispose(); this.labelMat.dispose();
    this.statusMat.map?.dispose(); this.statusMat.dispose();
    this.bubbleMat.map?.dispose(); this.bubbleMat.dispose();
  }
}

class DotWorldApp {
  constructor(canvas) {
    this.canvas = canvas;
    this.characters = new Map();
    this.activeId = null;
    this.hoveredId = null;
    this.pointer = new THREE.Vector2();
    this.dragging = false;
    this.dragMoved = false;
    this.last = performance.now();
    this.theta = 0.62;
    this.phi = 0.96;
    this.radius = 18;
    this.targetTheta = this.theta;
    this.targetRadius = this.radius;
    this.baseRadius = 18;
    this.userZoomed = false;
    this.camTarget = new THREE.Vector3(0, 0.75, 0);
    this.targetCam = new THREE.Vector3(0, 0.75, 0);
    this.running = false;
    this.reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.init();
  }

  init() {
    const renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer = renderer;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#1a2739');
    scene.fog = new THREE.Fog('#1a2739', 22, 40);
    this.scene = scene;

    this.camera = new THREE.PerspectiveCamera(42, 1, 0.1, 120);
    this.camera.position.set(5.6, 7.4, 9.4);
    this.camera.lookAt(this.camTarget);

    this.raycaster = new THREE.Raycaster();
    this.buildRoom();
    this.bindEvents();
    this.resize();
  }

  buildRoom() {
    const s = this.scene;

    const hemi = new THREE.HemisphereLight('#e8f5ff', '#7a5c44', 1.45);
    s.add(hemi);

    const sun = new THREE.DirectionalLight('#fff4dd', 2.3);
    sun.position.set(-4.5, 9, 6);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1536, 1536);
    sun.shadow.camera.left = -10; sun.shadow.camera.right = 10;
    sun.shadow.camera.top = 10; sun.shadow.camera.bottom = -10;
    sun.shadow.camera.near = 1; sun.shadow.camera.far = 30;
    sun.shadow.bias = -0.0006;
    s.add(sun);

    const frontFill = new THREE.DirectionalLight('#cfe4ff', 0.75);
    frontFill.position.set(3, 5, 10);
    s.add(frontFill);

    const fill = new THREE.PointLight('#ffd9a3', 22, 12, 2);
    fill.position.set(4.6, 2.4, 2.8);
    s.add(fill);

    const windowLight = new THREE.PointLight('#bfe6ff', 14, 10, 2);
    windowLight.position.set(-2.4, 2.2, -4);
    s.add(windowLight);

    // Piso
    const floorMat = new THREE.MeshStandardMaterial({ map: makeWoodTexture(), roughness: 0.78, metalness: 0.02 });
    const floor = new THREE.Mesh(new THREE.BoxGeometry(12, 0.2, 9.2), floorMat);
    floor.position.y = -0.1;
    floor.receiveShadow = true;
    s.add(floor);

    // Paredes (se desvanecen cuando quedan entre cámara y sala)
    const wallMat = standard('#efe6d6', { roughness: 0.92 });
    const wainMat = standard('#d8c6ab', { roughness: 0.85 });

    const back = new THREE.Group();
    const backWall = box(12, 2.9, 0.18, wallMat, 0, 1.45, -4.55, false);
    back.add(backWall);
    back.add(box(12, 0.5, 0.2, wainMat, 0, 0.25, -4.53, false));
    back.add(box(12, 0.08, 0.26, standard('#b99a74'), 0, 0.52, -4.53, false));
    s.add(back);
    this.backWall = back;
    this.backMats = [wallMat, wainMat];

    const wallMatLeft = wallMat.clone();
    const wainMatLeft = wainMat.clone();
    const left = new THREE.Group();
    left.add(box(0.18, 2.9, 9.2, wallMatLeft, -5.95, 1.45, 0, false));
    left.add(box(0.2, 0.5, 9.2, wainMatLeft, -5.93, 0.25, 0, false));
    left.add(box(0.26, 0.08, 9.2, standard('#b99a74'), -5.93, 0.52, 0, false));
    s.add(left);
    this.leftWall = left;
    this.leftMats = [wallMatLeft, wainMatLeft];

    // Ventana
    const winFrame = standard('#f7f2e6', { roughness: 0.5 });
    const sky = new THREE.MeshBasicMaterial({ map: makeSkyTexture() });
    const win = new THREE.Mesh(new THREE.PlaneGeometry(2.5, 1.5), sky);
    win.position.set(-2.2, 1.95, -4.45);
    s.add(win);
    for (const [w, h, x, y] of [[2.7, 0.1, -2.2, 1.2], [2.7, 0.1, -2.2, 2.7], [0.1, 1.6, -3.5, 1.95], [0.1, 1.6, -0.9, 1.95], [0.08, 1.5, -2.2, 1.95]]) {
      s.add(box(w, h, 0.12, winFrame, x, y, -4.4, false));
    }
    s.add(box(2.9, 0.12, 0.35, winFrame, -2.2, 1.15, -4.33, false));

    // Cuadros
    for (const [x, color] of [[1.6, '#f0a868'], [2.7, '#8fb9a8']]) {
      s.add(box(0.9, 0.66, 0.06, standard('#4a3828'), x, 2.1, -4.42, false));
      s.add(box(0.78, 0.54, 0.03, standard(color), x, 2.1, -4.38, false));
    }

    // Pizarra de planificación
    const boardFrame = standard('#5b4635', { roughness: 0.72 });
    const boardMat = standard('#315b58', { roughness: 0.82 });
    s.add(box(1.55, 1.25, 0.1, boardFrame, 4.12, 1.65, -4.39, false));
    s.add(box(1.35, 1.05, 0.035, boardMat, 4.12, 1.65, -4.32, false));
    for (const [x, y, w] of [[3.72, 1.92, 0.48], [4.06, 1.62, 0.7], [4.34, 1.28, 0.42]]) {
      s.add(box(w, 0.035, 0.018, standard('#f1d38a', { roughness: 0.9 }), x, y, -4.285, false));
    }

    // Alfombra
    const rug = new THREE.Mesh(new THREE.CylinderGeometry(2.05, 2.05, 0.05, 48), standard('#7fa88f', { roughness: 0.95 }));
    rug.position.set(0.2, 0.03, 0.9);
    rug.receiveShadow = true;
    s.add(rug);
    const rugInner = new THREE.Mesh(new THREE.CylinderGeometry(1.55, 1.55, 0.055, 48), standard('#e6d8bd', { roughness: 0.95 }));
    rugInner.position.set(0.2, 0.032, 0.9);
    rugInner.receiveShadow = true;
    s.add(rugInner);

    // Escritorios
    const deskMat = standard('#8a5a3b', { roughness: 0.7 });
    const metal = standard('#3c4658', { roughness: 0.4, metalness: 0.5 });
    this.monitors = [];
    DESK_X.forEach((x, i) => {
      const desk = new THREE.Group();
      desk.position.set(x, 0, DESK_Z);
      desk.add(box(2.5, 0.12, 1.15, deskMat, 0, 0.76, 0));
      for (const [lx, lz] of [[-1.1, -0.45], [1.1, -0.45], [-1.1, 0.45], [1.1, 0.45]]) {
        desk.add(box(0.1, 0.74, 0.1, metal, lx, 0.37, lz));
      }
      desk.add(box(2.3, 0.04, 0.95, standard('#6f452c'), 0, 0.7, 0, false));

      // Monitor
      const monitor = new THREE.Group();
      monitor.position.set(-0.8, 0.82, -0.3);
      monitor.rotation.y = Math.PI - 0.72;
      monitor.add(box(0.86, 0.56, 0.05, metal, 0, 0.36, 0));
      const screenMat = new THREE.MeshStandardMaterial({ color: '#173044', emissive: '#3f8ecf', emissiveIntensity: 0.35, roughness: 0.25 });
      const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.76, 0.46), screenMat);
      screen.position.set(0, 0.36, 0.032);
      monitor.add(screen);
      monitor.add(box(0.08, 0.2, 0.08, metal, 0, 0.08, -0.02));
      monitor.add(box(0.34, 0.03, 0.2, metal, 0, 0.01, 0));
      monitor.add(box(0.3, 0.03, 0.12, standard('#2a3445'), 0, 0.02, 0.42, false));
      desk.add(monitor);
      this.monitors.push(screenMat);

      // Teclado frente al Dot
      desk.add(box(0.44, 0.03, 0.16, standard('#d8dde6', { roughness: 0.45 }), 0.1, 0.83, -0.5, false));
      for (let k = 0; k < 4; k++) {
        desk.add(box(0.36, 0.006, 0.02, standard('#9aa6b8'), 0.1, 0.848, -0.56 + k * 0.035, false));
      }

      // Silla
      const chair = new THREE.Group();
      chair.position.set(0, 0, CHAIR_Z - DESK_Z);
      chair.add(box(0.72, 0.1, 0.7, standard('#40506a'), 0, 0.46, 0));
      chair.add(box(0.72, 0.62, 0.1, standard('#40506a'), 0, 0.78, -0.3));
      chair.add(box(0.08, 0.44, 0.08, metal, 0, 0.23, 0));
      chair.add(box(0.56, 0.05, 0.56, metal, 0, 0.03, 0));
      desk.add(chair);

      // Objetos
      desk.add(box(0.18, 0.22, 0.18, standard(i === 0 ? '#e46a5a' : i === 1 ? '#5aa8e4' : '#7ccf9d'), 0.95, 0.93, -0.3));
      const mug = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.14, 16), standard('#f4f1ea'));
      mug.position.set(0.95, 0.89, 0.22); mug.castShadow = true; desk.add(mug);
      desk.add(box(0.12, 0.16, 0.3, standard('#e8dcc4'), 0.72, 0.9, 0.05, false));
      desk.add(box(0.12, 0.16, 0.24, standard('#d9c6a8'), 0.72, 0.9, 0.22, false));
      s.add(desk);
    });

    // Planta grande
    const plant = new THREE.Group();
    plant.position.set(-3.8, 0, 2.9);
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.26, 0.55, 20), standard('#c47a4f'));
    pot.position.y = 0.28; pot.castShadow = true; plant.add(pot);
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 1.1, 8), standard('#6b4b2f'));
    trunk.position.y = 1.05; plant.add(trunk);
    for (let i = 0; i < 9; i++) {
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.3, 14, 10), standard(i % 2 ? '#4f9d6e' : '#62b581', { roughness: 0.85 }));
      leaf.scale.set(1, 0.32, 0.7);
      leaf.position.set(Math.cos(i * 2.4) * 0.42, 1.35 + (i % 3) * 0.22, Math.sin(i * 2.4) * 0.42);
      leaf.rotation.z = Math.cos(i) * 0.5;
      leaf.castShadow = true;
      plant.add(leaf);
    }
    s.add(plant);

    // Sofá
    const sofa = new THREE.Group();
    sofa.position.set(3.9, 0, 2.1);
    sofa.rotation.y = -0.35;
    const sofaMat = standard('#4e6a86', { roughness: 0.9 });
    sofa.add(box(2.6, 0.35, 1.0, sofaMat, 0, 0.38, 0));
    sofa.add(box(2.6, 0.7, 0.24, sofaMat, 0, 0.72, -0.45));
    sofa.add(box(0.22, 0.55, 1.0, sofaMat, -1.2, 0.55, 0));
    sofa.add(box(0.22, 0.55, 1.0, sofaMat, 1.2, 0.55, 0));
    for (const cx of [-0.65, 0.65]) {
      const cushion = box(1.05, 0.16, 0.82, standard('#6f8fae', { roughness: 0.95 }), cx, 0.6, 0.02);
      sofa.add(cushion);
    }
    sofa.add(box(0.4, 0.4, 0.14, standard('#e0a75a'), -0.6, 0.78, -0.28));
    s.add(sofa);

    // Mesa ratona
    const table = new THREE.Group();
    table.position.set(1.4, 0, 2.2);
    table.add(box(1.6, 0.1, 0.9, standard('#a9764f'), 0, 0.46, 0));
    for (const [x, z] of [[-0.65, -0.32], [0.65, -0.32], [-0.65, 0.32], [0.65, 0.32]]) {
      table.add(box(0.08, 0.42, 0.08, standard('#6e4a30'), x, 0.21, z));
    }
    table.add(box(0.4, 0.05, 0.3, standard('#d65f5f'), -0.25, 0.53, 0.05));
    table.add(box(0.34, 0.04, 0.26, standard('#5fa8d6'), 0.2, 0.53, -0.1));
    s.add(table);

    // Biblioteca
    const shelf = new THREE.Group();
    shelf.position.set(-5.45, 0, 1.0);
    shelf.rotation.y = Math.PI / 2;
    shelf.add(box(2.6, 2.4, 0.5, standard('#6b4a32'), 0, 1.2, 0));
    for (let i = 0; i < 4; i++) {
      shelf.add(box(2.4, 0.06, 0.42, standard('#8d6647'), 0, 0.45 + i * 0.55, 0.03, false));
      for (let b = 0; b < 7; b++) {
        const colors = ['#d96c6c', '#6c9fd9', '#7ccf9d', '#e6c46c', '#b58ad9', '#e08f5c', '#8fbfd9'];
        const h = 0.26 + ((b * 7 + i) % 4) * 0.04;
        shelf.add(box(0.12, h, 0.3, standard(colors[(b + i) % colors.length]), -1.05 + b * 0.28, 0.48 + i * 0.55 + h / 2, 0.06, false));
      }
    }
    s.add(shelf);

    // Lámpara de pie
    const lamp = new THREE.Group();
    lamp.position.set(-5.05, 0, 3.3);
    lamp.add(new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.28, 0.05, 20), standard('#39445a')).translateY(0.03));
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 2.0, 10), standard('#39445a'));
    pole.position.y = 1.0; lamp.add(pole);
    const shade = new THREE.Mesh(new THREE.ConeGeometry(0.4, 0.42, 24, 1, true), new THREE.MeshStandardMaterial({ color: '#f6e3bd', emissive: '#ffd18a', emissiveIntensity: 0.55, side: THREE.DoubleSide, roughness: 0.8 }));
    shade.position.y = 2.05; lamp.add(shade);
    const bulb = new THREE.PointLight('#ffd7a0', 9, 6, 2);
    bulb.position.y = 1.95; lamp.add(bulb);
    s.add(lamp);

    // Cafetera / rincón café
    const kitchen = new THREE.Group();
    kitchen.position.set(5.0, 0, 0.2);
    kitchen.rotation.y = -Math.PI / 2;
    kitchen.add(box(1.7, 0.9, 0.6, standard('#d9d2c4'), 0, 0.45, 0));
    kitchen.add(box(1.75, 0.08, 0.66, standard('#f2eee5'), 0, 0.92, 0));
    kitchen.add(box(0.5, 0.62, 0.42, standard('#3f4a5c'), -0.35, 1.26, 0));
    kitchen.add(box(0.3, 0.08, 0.3, standard('#8c98ab'), 0.35, 1.0, 0));
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.06, 0.12, 14), standard('#f7f3ea'));
    cup.position.set(0.35, 1.06, 0); kitchen.add(cup);
    s.add(kitchen);
  }

  bindEvents() {
    const c = this.canvas;
    this.onPointerDown = e => {
      this.dragging = true;
      this.dragMoved = false;
      this.lastX = e.clientX; this.lastY = e.clientY;
      c.setPointerCapture?.(e.pointerId);
    };
    this.onPointerMove = e => {
      const rect = c.getBoundingClientRect();
      this.pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      if (this.dragging) {
        const dx = e.clientX - this.lastX;
        const dy = e.clientY - this.lastY;
        if (Math.abs(dx) + Math.abs(dy) > 2) this.dragMoved = true;
        this.targetTheta -= dx * 0.006;
        this.phi = clamp(this.phi - dy * 0.004, 0.55, 1.32);
        this.lastX = e.clientX; this.lastY = e.clientY;
      }
      this.updateHover();
    };
    this.onPointerUp = e => {
      const wasDrag = this.dragMoved;
      this.dragging = false;
      c.releasePointerCapture?.(e.pointerId);
      if (!wasDrag) this.pick();
    };
    this.onWheel = e => {
      e.preventDefault();
      this.targetRadius = clamp(this.targetRadius + e.deltaY * 0.006, 7, 24);
      this.userZoomed = true;
    };
    c.addEventListener('pointerdown', this.onPointerDown);
    c.addEventListener('pointermove', this.onPointerMove);
    c.addEventListener('pointerup', this.onPointerUp);
    c.addEventListener('pointercancel', () => { this.dragging = false; });
    c.addEventListener('wheel', this.onWheel, { passive: false });
    this.onResize = () => this.resize();
    window.addEventListener('resize', this.onResize);
    if ('ResizeObserver' in window) {
      this.observer = new ResizeObserver(() => this.resize());
      this.observer.observe(c.parentElement);
    }
  }

  pick() {
    if (!this.characters.size) return;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects([...this.characters.values()].map(ch => ch.group), true);
    for (const hit of hits) {
      let o = hit.object;
      while (o && !o.userData.dotId) o = o.parent;
      if (o?.userData.dotId) {
        const id = o.userData.dotId;
        if (typeof this.onSelect === 'function') this.onSelect(id);
        return;
      }
    }
  }

  updateHover() {
    if (!this.characters.size) return;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects([...this.characters.values()].map(ch => ch.group), true);
    let id = null;
    for (const hit of hits) {
      let o = hit.object;
      while (o && !o.userData.dotId) o = o.parent;
      if (o?.userData.dotId) { id = o.userData.dotId; break; }
    }
    if (id !== this.hoveredId) {
      if (this.hoveredId) this.characters.get(this.hoveredId)?.setHover(false);
      this.hoveredId = id;
      if (id) this.characters.get(id)?.setHover(true);
      this.canvas.style.cursor = id ? 'pointer' : this.dragging ? 'grabbing' : 'grab';
    }
  }

  sync(dots, activeId) {
    const ids = new Set(dots.map(d => d.id));
    for (const [id, ch] of this.characters) {
      if (!ids.has(id)) { ch.dispose(); this.characters.delete(id); }
    }
    dots.forEach((data, i) => {
      let ch = this.characters.get(data.id);
      const prevAcc = ch?.appearance?.accessory || '';
      const nextAcc = data.appearance?.accessory || '';
      if (ch && prevAcc !== nextAcc) {
        ch.dispose();
        ch = null;
      }
      if (!ch) {
        ch = new DotCharacter(this, data, i);
        this.characters.set(data.id, ch);
      } else {
        ch.setData(data);
      }
      ch.setActive(data.id === activeId);
    });
    this.activeId = activeId;
    this.updateCameraButtons?.();
  }

  rotate(dir) {
    this.targetTheta += dir === 'left' ? -Math.PI / 4 : Math.PI / 4;
  }

  setCameraPreset(theta, phi, radius) {
    this.targetTheta = theta;
    this.phi = phi;
    this.targetRadius = this.fitRadius || radius;
    this.userZoomed = false;
    this.targetCam.set(0, 0.9, 0);
  }

  resize() {
    const w = this.canvas.clientWidth || this.canvas.parentElement?.clientWidth || 800;
    const h = this.canvas.clientHeight || this.canvas.parentElement?.clientHeight || 520;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
    const fit = this.camera.aspect < 1.15 ? clamp(this.baseRadius * (1.15 / this.camera.aspect) * 0.86, this.baseRadius, 28) : this.baseRadius;
    this.fitRadius = fit;
    if (!this.userZoomed) this.targetRadius = fit;
  }

  start() {
    this.running = true;
    this.last = performance.now();
    this.resize();
    this.renderer.setAnimationLoop(() => this.frame());
  }

  stop() {
    this.running = false;
    this.renderer.setAnimationLoop(null);
  }

  frame() {
    const now = performance.now();
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    const t = now / 1000;
    if (!this.running) return;

    this.targetTheta = this.dragging ? this.targetTheta : this.targetTheta + (this.reduced ? 0 : dt * 0.018);
    this.theta = damp(this.theta, this.targetTheta, 4, dt);
    this.radius = damp(this.radius, this.targetRadius, 5, dt);

    this.camTarget.x = damp(this.camTarget.x, this.targetCam.x, 4, dt);
    this.camTarget.y = damp(this.camTarget.y, this.targetCam.y, 4, dt);
    this.camTarget.z = damp(this.camTarget.z, this.targetCam.z, 4, dt);
    const tx = this.camTarget.x, ty = this.camTarget.y, tz = this.camTarget.z;
    const r = this.radius;
    this.camera.position.set(
      tx + r * Math.sin(this.phi) * Math.sin(this.theta),
      ty + r * Math.cos(this.phi),
      tz + r * Math.sin(this.phi) * Math.cos(this.theta)
    );
    this.camera.lookAt(tx, ty, tz);

    // Cada pared se desvanece cuando la cámara queda detrás de ella
    this.fadeWall(this.backMats, this.camera.position.z > -4.4 ? 1 : 0.12, dt);
    this.fadeWall(this.leftMats, this.camera.position.x > -5.8 ? 1 : 0.12, dt);

    for (const ch of this.characters.values()) ch.update(dt, t);
    this.renderer.render(this.scene, this.camera);
  }

  fadeWall(mats, want, dt) {
    for (const mat of mats) {
      mat.opacity = damp(mat.opacity ?? 1, want, 7, dt);
      const nextTransparent = want < 1 || mat.opacity < 0.98;
      if (mat.transparent !== nextTransparent) {
        mat.transparent = nextTransparent;
        mat.needsUpdate = true;
      }
      mat.depthWrite = !nextTransparent;
    }
  }
}

let app = null;
let pending = null;

function ensure(canvas) {
  if (!app) {
    app = new DotWorldApp(canvas);
    app.onSelect = id => {
      if (typeof window.selectDotFromWorld === 'function') window.selectDotFromWorld(id);
    };
  }
  return app;
}

function payloadData(payload) {
  return {
    dots: (payload?.dots || []).map(d => ({
      id: String(d.id), name: d.name || 'Dot', role: d.role || '',
      color: d.color || '#f97316', appearance: d.appearance || {}, busy: Boolean(d.busy),
      phase: d.phase || (d.busy ? 'Trabajando…' : 'Disponible'),
      title: d.title || '', elapsed: d.elapsed || '', delegated: Boolean(d.delegated)
    })),
    activeId: payload?.activeId || null
  };
}

window.DotWorld = {
  open(payload, canvasId = 'dotWorldCanvas') {
    const canvas = document.getElementById(canvasId);
    if (!canvas) return;
    if (!app) {
      const probe = document.createElement('canvas');
      const gl = probe.getContext('webgl2') || probe.getContext('webgl');
      if (!gl) {
        const loading = document.getElementById('dotWorldLoading');
        if (loading) {
          loading.classList.remove('is-hidden');
          loading.innerHTML = '<strong>Tu navegador no soporta WebGL.</strong><span>Probá actualizar Chrome, Safari o Edge para ver la Casa 3D.</span>';
        }
        return;
      }
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    const data = payloadData(payload);
    pending = data;
    ensure(canvas);
    app.sync(data.dots, data.activeId);
    requestAnimationFrame(() => { app.resize(); app.start(); });
  },
  sync(payload) {
    if (!app) { pending = payloadData(payload); return; }
    const data = payloadData(payload);
    app.sync(data.dots, data.activeId);
  },
  rotate(dir) { app?.rotate(dir); },
  setCameraPreset(theta, phi, radius) { app?.setCameraPreset(theta, phi, radius); },
  close() { app?.stop(); },
  status() { return app ? [...app.characters.values()].map(c => ({ id: c.id, state: c.state, timer: Number(c.idleTimer.toFixed(2)), next: c.nextWander, pos: [Number(c.group.position.x.toFixed(2)), Number(c.group.position.z.toFixed(2))], target: [Number(c.target.x.toFixed(2)), Number(c.target.z.toFixed(2))] })) : []; },
  focus(id) {
    if (!app) return;
    const ch = app.characters.get(id);
    if (!ch) return;
    const p = ch.group.position;
    app.targetCam.set(p.x, 0.95, p.z);
    app.targetTheta = clamp(Math.atan2(p.x, 9), -0.62, 0.62);
    app.targetRadius = 7.4;
    app.userZoomed = true;
    app.phi = 0.88;
  }
};

// Precarga perezosa: si ya había datos antes de que el módulo terminara de cargar.
if (pending) {
  const canvas = document.getElementById('dotWorldCanvas');
  if (canvas && canvas.closest('dialog')?.open) window.DotWorld.open(pending);
}
window.dispatchEvent(new Event('dotworld-ready'));
