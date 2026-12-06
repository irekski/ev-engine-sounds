// Three canvas scenes, drawn in CSS pixels. The caller (display.js + app.js) sizes the
// backing store to CSS × devicePixelRatio (capped at 2) so lines stay sharp, caps the
// loop at ~30 fps, and drops resolution if a frame starts to overrun. Motion follows
// real (or demo) road speed.

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TAU = Math.PI * 2;

// Road geometry helper: world distance z (m) ahead -> screen scale. Horizon at hy.
function project(h, hy, z) {
  const k = (h - hy) * 2.1; // controls how fast things grow
  const s = k / Math.max(z, 0.8);
  return { y: hy + s, s };
}

function fillRoad(ctx, w, h, hy, topHalf, bottomHalf, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(w / 2 - topHalf, hy);
  ctx.lineTo(w / 2 + topHalf, hy);
  ctx.lineTo(w / 2 + bottomHalf, h);
  ctx.lineTo(w / 2 - bottomHalf, h);
  ctx.closePath();
  ctx.fill();
}

// ------------------------------------------------------------------ Prairie dusk
function prairie() {
  const R = rng(11);
  const hills = [0, 1].map((i) => Array.from({ length: 14 }, () => ({ a: R() * TAU, f: 0.6 + R() * 1.6, p: R() * TAU })));
  const clouds = Array.from({ length: 5 }, () => ({ x: R(), y: 0.08 + R() * 0.22, w: 0.14 + R() * 0.18, v: 0.004 + R() * 0.01 }));
  let dist = 0;
  return {
    id: 'prairie',
    name: 'Prairie Dusk',
    draw(ctx, w, h, dt, kmh, rev, t) {
      const mps = kmh / 3.6;
      dist += mps * dt;
      const hy = h * 0.56;
      const sky = ctx.createLinearGradient(0, 0, 0, hy);
      sky.addColorStop(0, '#17303a');
      sky.addColorStop(0.55, '#7a5a4a');
      sky.addColorStop(1, '#f2a65a');
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, w, hy + 1);
      // sun with banding
      const sx = w * 0.62, sy = hy - h * 0.02, sr = h * 0.2;
      ctx.fillStyle = '#ffd08a';
      ctx.beginPath();
      ctx.arc(sx, sy, sr, Math.PI, 0);
      ctx.fill();
      ctx.save();
      ctx.beginPath(); ctx.arc(sx, sy, sr, Math.PI, 0); ctx.clip();
      ctx.fillStyle = '#e98b4e';
      for (let i = 0; i < 4; i++) ctx.fillRect(sx - sr, sy - sr * (0.18 + i * 0.2), sr * 2, 1.5 + i * 0.8);
      ctx.restore();
      // clouds drift even when parked
      ctx.fillStyle = 'rgba(255,214,170,0.35)';
      for (const c of clouds) {
        c.x = (c.x + (c.v + mps * 0.00005) * dt + 1) % 1.3;
        const cx = (c.x - 0.15) * w;
        ctx.beginPath();
        ctx.ellipse(cx, c.y * h, c.w * w * 0.5, h * 0.018, 0, 0, TAU);
        ctx.fill();
      }
      // two ridges of hills, parallax from distance travelled
      const cols = ['#2b3a35', '#1a2622'];
      for (let layer = 0; layer < 2; layer++) {
        ctx.fillStyle = cols[layer];
        ctx.beginPath();
        ctx.moveTo(0, hy);
        const off = dist * (layer ? 0.55 : 0.22) * 0.01;
        for (let x = 0; x <= w; x += 8) {
          let y = 0;
          for (const hh of hills[layer]) y += Math.sin(x * 0.004 * hh.f + hh.a + off) * 0.5;
          ctx.lineTo(x, hy - h * (0.03 + layer * 0.015) - y * h * (0.016 + layer * 0.01));
        }
        ctx.lineTo(w, hy);
        ctx.closePath();
        ctx.fill();
      }
      // field
      const field = ctx.createLinearGradient(0, hy, 0, h);
      field.addColorStop(0, '#6c5b32');
      field.addColorStop(1, '#2f2a17');
      ctx.fillStyle = field;
      ctx.fillRect(0, hy, w, h - hy);
      // wheat rows streaming past
      ctx.strokeStyle = 'rgba(0,0,0,0.18)';
      ctx.lineWidth = 1;
      for (let i = 0; i < 9; i++) {
        const z = 6 + ((i * 7 - dist * 1.0) % 63 + 63) % 63;
        const p = project(h, hy, z);
        if (p.y > h) continue;
        ctx.beginPath(); ctx.moveTo(0, p.y); ctx.lineTo(w, p.y); ctx.stroke();
      }
      // road
      fillRoad(ctx, w, h, hy, 2, w * 0.34, '#1b1f22');
      ctx.fillStyle = '#d9d2bd';
      ctx.fillRect(0, hy, 0, 0);
      // centre dashes
      ctx.fillStyle = '#f0c25c';
      const period = 14;
      for (let i = 14; i >= 0; i--) {
        const z0 = ((i * period - dist) % (period * 15) + period * 15) % (period * 15) + 2;
        const a = project(h, hy, z0), b = project(h, hy, z0 + 5);
        if (a.y > h + 4) continue;
        const wa = Math.max(0.4, a.s * 0.045), wb = Math.max(0.3, b.s * 0.045);
        ctx.beginPath();
        ctx.moveTo(w / 2 - wb, b.y); ctx.lineTo(w / 2 + wb, b.y);
        ctx.lineTo(w / 2 + wa, a.y); ctx.lineTo(w / 2 - wa, a.y);
        ctx.closePath(); ctx.fill();
      }
      // roadside posts
      for (let i = 0; i < 12; i++) {
        const z = ((i * 26 - dist) % 312 + 312) % 312 + 3;
        const p = project(h, hy, z);
        if (p.y > h + 20) continue;
        for (const side of [-1, 1]) {
          const x = w / 2 + side * (w * 0.34 * (p.y - hy) / (h - hy) * 1.18 + 2);
          const ph = p.s * 0.9;
          ctx.fillStyle = '#0f1413';
          ctx.fillRect(x - Math.max(0.5, p.s * 0.035), p.y - ph, Math.max(1, p.s * 0.07), ph);
          ctx.fillStyle = 'rgba(255,200,130,0.8)';
          ctx.fillRect(x - Math.max(0.5, p.s * 0.1), p.y - ph, Math.max(1, p.s * 0.2), Math.max(0.5, p.s * 0.03));
        }
      }
    },
  };
}

// ------------------------------------------------------------------ Aurora road
function aurora() {
  const R = rng(29);
  const stars = Array.from({ length: 70 }, () => ({ x: R(), y: R() * 0.5, r: R() < 0.1 ? 1.4 : 0.8, p: R() * TAU }));
  const snow = Array.from({ length: 70 }, () => ({ x: (R() - 0.5) * 2, y: (R() - 0.5) * 1.2, z: R() }));
  const trees = Array.from({ length: 30 }, (_, i) => ({ z: i * 9.5, side: i % 2 ? 1 : -1, off: 1.1 + R() * 0.7, size: 0.8 + R() * 0.5 }));
  let dist = 0, phase = 0;
  return {
    id: 'aurora',
    name: 'Aurora Highway',
    draw(ctx, w, h, dt, kmh, rev, t) {
      const mps = kmh / 3.6;
      dist += mps * dt;
      phase += dt * (0.25 + Math.min(1.6, kmh / 70));
      const hy = h * 0.6;
      const sky = ctx.createLinearGradient(0, 0, 0, hy);
      sky.addColorStop(0, '#050c14');
      sky.addColorStop(1, '#12263a');
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, w, hy + 1);
      for (const s of stars) {
        ctx.globalAlpha = 0.45 + 0.4 * Math.sin(t * 1.3 + s.p);
        ctx.fillStyle = '#e8f1ff';
        ctx.fillRect(s.x * w, s.y * h, s.r, s.r);
      }
      ctx.globalAlpha = 1;
      // aurora curtains: translucent vertical ribbons
      ctx.globalCompositeOperation = 'lighter';
      for (let band = 0; band < 3; band++) {
        const baseY = h * (0.2 + band * 0.07);
        const hue = [150, 168, 128][band];
        for (let x = 0; x < w; x += 6) {
          const wave = Math.sin(x * 0.011 + phase * (1 + band * 0.3) + band * 2) * h * 0.06
            + Math.sin(x * 0.027 - phase * 0.7) * h * 0.025;
          const len = h * (0.16 + 0.07 * Math.sin(x * 0.02 + phase * 0.9 + band));
          const g = ctx.createLinearGradient(0, baseY + wave - len, 0, baseY + wave + len * 0.2);
          g.addColorStop(0, `hsla(${hue},80%,60%,0)`);
          g.addColorStop(0.75, `hsla(${hue},80%,58%,${0.16 + rev * 0.07})`);
          g.addColorStop(1, `hsla(${hue + 20},90%,70%,0)`);
          ctx.fillStyle = g;
          ctx.fillRect(x, baseY + wave - len, 6, len * 1.2);
        }
      }
      ctx.globalCompositeOperation = 'source-over';
      // snowy ground
      const gr = ctx.createLinearGradient(0, hy, 0, h);
      gr.addColorStop(0, '#2a3b4e');
      gr.addColorStop(1, '#0c141d');
      ctx.fillStyle = gr;
      ctx.fillRect(0, hy, w, h - hy);
      fillRoad(ctx, w, h, hy, 2, w * 0.3, '#0b1017');
      // road edge lines + dashes
      ctx.strokeStyle = 'rgba(210,225,240,0.5)';
      ctx.lineWidth = 1.5;
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(w / 2 + side * 2, hy);
        ctx.lineTo(w / 2 + side * w * 0.3 * 0.9, h);
        ctx.stroke();
      }
      ctx.fillStyle = '#cfe6ff';
      for (let i = 14; i >= 0; i--) {
        const z0 = ((i * 12 - dist) % 180 + 180) % 180 + 2;
        const a = project(h, hy, z0), b = project(h, hy, z0 + 4.5);
        if (a.y > h + 4) continue;
        const wa = Math.max(0.4, a.s * 0.03), wb = Math.max(0.3, b.s * 0.03);
        ctx.beginPath();
        ctx.moveTo(w / 2 - wb, b.y); ctx.lineTo(w / 2 + wb, b.y);
        ctx.lineTo(w / 2 + wa, a.y); ctx.lineTo(w / 2 - wa, a.y);
        ctx.closePath(); ctx.fill();
      }
      // spruce trees streaming past
      const sorted = trees.map((tr) => ({ tr, z: ((tr.z - dist) % 285 + 285) % 285 + 3 })).sort((a, b) => b.z - a.z);
      for (const { tr, z } of sorted) {
        const p = project(h, hy, z);
        if (p.y > h + 40) continue;
        const roadHalf = w * 0.3 * (p.y - hy) / (h - hy);
        const x = w / 2 + tr.side * (roadHalf * 1.15 + p.s * tr.off * 0.55);
        const th = p.s * 2.4 * tr.size, tw = p.s * 0.9 * tr.size;
        ctx.fillStyle = '#071410';
        for (let k = 0; k < 3; k++) {
          const yy = p.y - th * (k * 0.28);
          const ww = tw * (1 - k * 0.28);
          ctx.beginPath();
          ctx.moveTo(x - ww, yy); ctx.lineTo(x + ww, yy); ctx.lineTo(x, yy - th * 0.5);
          ctx.closePath(); ctx.fill();
        }
        ctx.fillStyle = 'rgba(190,220,240,0.35)'; // frosted tips
        ctx.fillRect(x - 0.5, p.y - th * 0.82, Math.max(1, p.s * 0.06), Math.max(1, p.s * 0.05));
      }
      // snow flying at the windshield
      ctx.strokeStyle = 'rgba(235,245,255,0.7)';
      ctx.lineWidth = 1;
      const cx = w / 2, cy = hy - h * 0.05;
      for (const s of snow) {
        s.z -= (0.08 + mps * 0.012) * dt;
        if (s.z <= 0.02) { s.z = 1; s.x = (R() - 0.5) * 2; s.y = (R() - 0.5) * 1.2; }
        const sc = 1 / s.z;
        const x = cx + s.x * sc * w * 0.07, y = cy + s.y * sc * h * 0.07;
        const tail = Math.min(0.05 + mps * 0.0018, 0.16);
        const x2 = cx + s.x * (1 / (s.z + tail)) * w * 0.07, y2 = cy + s.y * (1 / (s.z + tail)) * h * 0.07;
        if (x < -10 || x > w + 10 || y < -10 || y > h + 10) continue;
        ctx.globalAlpha = Math.min(1, (1 - s.z) * 1.6);
        ctx.beginPath(); ctx.moveTo(x2, y2); ctx.lineTo(x, y); ctx.stroke();
      }
      ctx.globalAlpha = 1;
    },
  };
}

// ------------------------------------------------------------------ Slipstream
function slipstream() {
  const R = rng(47);
  const N = 90;
  const stars = Array.from({ length: N }, () => ({ a: R() * TAU, r: 0.05 + R() * 0.95, z: R(), hue: R() < 0.18 ? 32 : 186 }));
  let dist = 0;
  return {
    id: 'slipstream',
    name: 'Slipstream',
    draw(ctx, w, h, dt, kmh, rev, t) {
      const mps = kmh / 3.6;
      dist += mps * dt;
      const cx = w / 2, cy = h * 0.5;
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.7);
      g.addColorStop(0, '#0f2a33');
      g.addColorStop(0.5, '#08141b');
      g.addColorStop(1, '#03070a');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      // gates: hexagonal rings flying toward the car
      const gap = 26;
      for (let i = 0; i < 9; i++) {
        const z = ((i * gap - dist * 0.9) % (gap * 9) + gap * 9) % (gap * 9) + 2;
        const s = Math.min(6, 90 / z);
        const rad = h * 0.1 * s;
        if (rad > Math.max(w, h)) continue;
        const a = Math.min(0.55, s * 0.12) * (0.5 + 0.5 * rev);
        ctx.strokeStyle = `hsla(186,70%,62%,${a})`;
        ctx.lineWidth = Math.max(0.6, s * 0.8);
        ctx.beginPath();
        for (let k = 0; k <= 6; k++) {
          const ang = (k / 6) * TAU + Math.PI / 6 + i * 0.12 + t * 0.03;
          const x = cx + Math.cos(ang) * rad * 1.5, y = cy + Math.sin(ang) * rad;
          k ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
        }
        ctx.stroke();
      }
      // star streaks
      ctx.lineCap = 'round';
      const stretch = 0.01 + Math.min(0.25, mps * 0.0045);
      for (const s of stars) {
        s.z -= (0.02 + mps * 0.006) * dt;
        if (s.z <= 0.03) { s.z = 1; s.a = R() * TAU; s.r = 0.05 + R() * 0.95; }
        const k1 = 1 / s.z, k0 = 1 / (s.z + stretch);
        const rr = s.r * Math.max(w, h) * 0.035;
        const x1 = cx + Math.cos(s.a) * rr * k1 * 1.5, y1 = cy + Math.sin(s.a) * rr * k1;
        const x0 = cx + Math.cos(s.a) * rr * k0 * 1.5, y0 = cy + Math.sin(s.a) * rr * k0;
        if (x1 < -20 || x1 > w + 20 || y1 < -20 || y1 > h + 20) { s.z = 1; continue; }
        ctx.strokeStyle = `hsla(${s.hue},80%,${70 + rev * 10}%,${Math.min(1, (1 - s.z) * 1.8)})`;
        ctx.lineWidth = 0.6 + (1 - s.z) * 1.8;
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      }
      // dim vignette
      const v = ctx.createRadialGradient(cx, cy, h * 0.35, cx, cy, Math.max(w, h) * 0.75);
      v.addColorStop(0, 'rgba(0,0,0,0)');
      v.addColorStop(1, 'rgba(0,0,0,0.55)');
      ctx.fillStyle = v;
      ctx.fillRect(0, 0, w, h);
    },
  };
}

export const SCENES = [
  { id: 'prairie', name: 'Prairie Dusk', make: prairie },
  { id: 'aurora', name: 'Aurora Highway', make: aurora },
  { id: 'slipstream', name: 'Slipstream', make: slipstream },
  { id: 'off', name: 'Plain (saves power)', make: null },
];

export function makeScene(id) {
  const def = SCENES.find((s) => s.id === id);
  return def && def.make ? def.make() : null;
}
