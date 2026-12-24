/* fluid.js — 贺卡阶段的「鼠标跟随流体粒子」
 *
 * 底子来自 MengTo/threeui 的 flow-field（simplex 噪声流场 + 鼠标斥力 + 长拖尾），
 * 这里改造成真正「被搅动的流体」：
 *   1) 噪声流场负责底层气韵，永远在缓慢流动，画面不会死；
 *   2) 一张 27px 的粗网格速度场负责被鼠标搅出来的涡旋 —— 指针划过时把速度写进网格，
 *      网格每帧扩散 + 衰减，粒子再双线性采样这张网格；
 *   3) 指针附近还有一层即时切向旋流，保证「一动就有反应」。
 *
 * 配色：暖金 → 月光白 → 冰蓝，和贺卡的深蓝夜空 / 烫金内页同一套色。
 * 性能：粒子数自适应降级；页面不可见、或交接给圣诞树时自动停。
 */
const TAU = Math.PI * 2;

/* ── 3D simplex noise（Stefan Gustavson 的紧凑实现） ── */
function makeNoise(seed) {
  const grad3 = new Int8Array([
    1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0,
    1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1,
    0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1,
  ]);
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  let s = (seed >>> 0) || 1;
  for (let i = 255; i > 0; i--) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const j = s % (i + 1);
    const t = p[i]; p[i] = p[j]; p[j] = t;
  }
  const perm = new Uint8Array(512);
  const pm12 = new Uint8Array(512);
  for (let i = 0; i < 512; i++) { perm[i] = p[i & 255]; pm12[i] = perm[i] % 12; }

  const F3 = 1 / 3, G3 = 1 / 6;

  return function noise3D(xin, yin, zin) {
    const sk = (xin + yin + zin) * F3;
    const i = Math.floor(xin + sk), j = Math.floor(yin + sk), k = Math.floor(zin + sk);
    const tk = (i + j + k) * G3;
    const x0 = xin - (i - tk), y0 = yin - (j - tk), z0 = zin - (k - tk);

    let i1, j1, k1, i2, j2, k2;
    if (x0 >= y0) {
      if (y0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 1; k2 = 0; }
      else if (x0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 0; k2 = 1; }
      else { i1 = 0; j1 = 0; k1 = 1; i2 = 1; j2 = 0; k2 = 1; }
    } else {
      if (y0 < z0) { i1 = 0; j1 = 0; k1 = 1; i2 = 0; j2 = 1; k2 = 1; }
      else if (x0 < z0) { i1 = 0; j1 = 1; k1 = 0; i2 = 0; j2 = 1; k2 = 1; }
      else { i1 = 0; j1 = 1; k1 = 0; i2 = 1; j2 = 1; k2 = 0; }
    }

    const x1 = x0 - i1 + G3, y1 = y0 - j1 + G3, z1 = z0 - k1 + G3;
    const x2 = x0 - i2 + 2 * G3, y2 = y0 - j2 + 2 * G3, z2 = z0 - k2 + 2 * G3;
    const x3 = x0 - 1 + 3 * G3, y3 = y0 - 1 + 3 * G3, z3 = z0 - 1 + 3 * G3;

    const ii = i & 255, jj = j & 255, kk = k & 255;
    let n = 0, t, g;

    t = 0.6 - x0 * x0 - y0 * y0 - z0 * z0;
    if (t > 0) { t *= t; g = pm12[ii + perm[jj + perm[kk]]] * 3; n += t * t * (grad3[g] * x0 + grad3[g + 1] * y0 + grad3[g + 2] * z0); }
    t = 0.6 - x1 * x1 - y1 * y1 - z1 * z1;
    if (t > 0) { t *= t; g = pm12[ii + i1 + perm[jj + j1 + perm[kk + k1]]] * 3; n += t * t * (grad3[g] * x1 + grad3[g + 1] * y1 + grad3[g + 2] * z1); }
    t = 0.6 - x2 * x2 - y2 * y2 - z2 * z2;
    if (t > 0) { t *= t; g = pm12[ii + i2 + perm[jj + j2 + perm[kk + k2]]] * 3; n += t * t * (grad3[g] * x2 + grad3[g + 1] * y2 + grad3[g + 2] * z2); }
    t = 0.6 - x3 * x3 - y3 * y3 - z3 * z3;
    if (t > 0) { t *= t; g = pm12[ii + 1 + perm[jj + 1 + perm[kk + 1]]] * 3; n += t * t * (grad3[g] * x3 + grad3[g + 1] * y3 + grad3[g + 2] * z3); }

    return 32 * n;
  };
}

/* ── 调色板：琥珀金 → 暖金 → 米白 → 月光白 → 冰蓝 → 深蓝 ── */
const STOPS = [
  [236, 186, 116],
  [248, 214, 158],
  [253, 235, 198],
  [226, 238, 252],
  [168, 203, 246],
  [112, 152, 214],
];
const COLOR_N = 8;
const ALPHA_TIERS = [0.22, 0.36, 0.58];
const WIDTH_TIERS = [0.7, 1.05, 1.5];

function paletteAt(t) {
  const x = Math.min(0.9999, Math.max(0, t)) * (STOPS.length - 1);
  const i = Math.floor(x), f = x - i;
  const a = STOPS[i], b = STOPS[Math.min(i + 1, STOPS.length - 1)];
  return [
    Math.round(a[0] + (b[0] - a[0]) * f),
    Math.round(a[1] + (b[1] - a[1]) * f),
    Math.round(a[2] + (b[2] - a[2]) * f),
  ];
}

const canvas = document.getElementById('fluid');
const ctx = canvas && canvas.getContext ? canvas.getContext('2d', { alpha: true, desynchronized: true }) : null;
const REDUCED = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

/* 兜底：没有 canvas / 没有 2d 上下文 / 用户要求减少动效 —— 只铺一张不动的星屑 */
function paintStill() {
  const w = canvas.clientWidth || window.innerWidth;
  const h = canvas.clientHeight || window.innerHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
  canvas.width = Math.max(1, Math.round(w * dpr));
  canvas.height = Math.max(1, Math.round(h * dpr));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 520; i++) {
    const c = paletteAt(Math.random());
    ctx.fillStyle = 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + (0.10 + Math.random() * 0.26).toFixed(3) + ')';
    ctx.beginPath();
    ctx.arc(Math.random() * w, Math.random() * h, 0.5 + Math.random() * 1.3, 0, TAU);
    ctx.fill();
  }
  ctx.globalCompositeOperation = 'source-over';
}

if (!canvas || !ctx || REDUCED) {
  if (canvas && ctx) {
    paintStill();
    window.addEventListener('resize', paintStill);
  }
} else {
  initFluid();
}

function initFluid() {
  const noise = makeNoise(20261225);

  /* ── 参数（想调手感就动这里） ── */
  const CELL = 27;              // 速度网格边长（css px）
  const NS = 0.0020;            // 噪声空间尺度
  const NOISE_DRIFT = 0.055;    // 噪声随时间演化的速度
  const BASE_SPD = 36;          // 底层流速 px/s
  const GRID_GAIN = 1.15;       // 速度网格对粒子的影响
  const PTR_RADIUS = 200;       // 指针搅动半径
  const EASE_PTR = 0.048;       // 指针速度 → 网格速度的换算
  const GRID_MAX = 1500;
  const DPR_CAP = 1.5;          // 丝线本身很柔，1.5 倍已经够，省 25% 填充率

  const MAX_N = 5200, MIN_N = 1200;
  let N = 0;
  let px, py, ppx, ppy, pvx, pvy, pspd, pbidx, pph, pdepth;

  /* 按桶预先排好序，绘制时零分配 */
  const BUCKETS = COLOR_N * 3;
  let order = null, bstart = null;
  let palette = [];

  /* 速度网格 */
  let cols = 0, rows = 0, gx = null, gy = null, bx = null, by = null;
  let W = 0, H = 0, dpr = 1;

  for (let c = 0; c < COLOR_N; c++) {
    const col = paletteAt(c / (COLOR_N - 1));
    for (let t = 0; t < 3; t++) {
      const a = ALPHA_TIERS[t];
      palette.push({
        style: 'rgba(' + col[0] + ',' + col[1] + ',' + col[2] + ',' + a + ')',
        soft: 'rgba(' + col[0] + ',' + col[1] + ',' + col[2] + ',' + (a * 0.20).toFixed(3) + ')',
        tail: 'rgba(' + col[0] + ',' + col[1] + ',' + col[2] + ',' + (a * 0.34).toFixed(3) + ')',
        width: WIDTH_TIERS[t],
        // 远景（暗档）用更宽的软晕 → 近似景深虚化；近景收得紧，像真的丝线
        softW: WIDTH_TIERS[t] * [4.6, 2.6, 1.5][t],
      });
    }
  }

  function targetCount() {
    const area = (window.innerWidth * window.innerHeight) / (1440 * 900);
    const base = Math.round(4200 * Math.min(1.25, Math.max(0.55, area)));
    return Math.max(MIN_N, Math.min(MAX_N, base));
  }

  function spawn(i) {
    px[i] = Math.random() * W;
    py[i] = Math.random() * H;
    ppx[i] = px[i];
    ppy[i] = py[i];
    pvx[i] = 0; pvy[i] = 0;
    pph[i] = Math.random() * 0.22;

    // 景深：0 = 远（细、暗、慢），1 = 近（粗、亮、快）
    // 这样背景有了前中后三层，而不是一张平铺的粒子贴图
    var d = pdepth[i] = 1 - Math.random() * Math.random();   // 偏前景，远的是少数
    pspd[i] = 0.28 + Math.random() * 0.75 + d * 0.55;

    // 七成暖金、三成冰蓝；远景整体偏冷偏白，近景偏暖
    const warm = Math.random() < 0.62 + d * 0.2;
    const tt = warm
      ? Math.random() * (0.16 + d * 0.24) + (1 - d) * 0.10
      : 0.55 + Math.random() * 0.45;
    const ci = Math.round(Math.min(1, tt) * (COLOR_N - 1));

    // 亮档跟着景深走：远景几乎都是最暗那档
    var r = Math.random();
    var tier;
    if (d < 0.35) tier = r < 0.78 ? 0 : r < 0.96 ? 1 : 2;
    else if (d < 0.7) tier = r < 0.42 ? 0 : r < 0.85 ? 1 : 2;
    else tier = r < 0.2 ? 0 : r < 0.66 ? 1 : 2;
    pbidx[i] = ci * 3 + tier;
  }

  function buildOrder() {
    order = new Uint16Array(N);
    bstart = new Int32Array(BUCKETS + 1);
    const count = new Int32Array(BUCKETS);
    for (let i = 0; i < N; i++) count[pbidx[i]]++;
    let acc = 0;
    for (let b = 0; b < BUCKETS; b++) { bstart[b] = acc; acc += count[b]; }
    bstart[BUCKETS] = acc;
    const cursor = Int32Array.from(bstart.subarray(0, BUCKETS));
    for (let i = 0; i < N; i++) order[cursor[pbidx[i]]++] = i;
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
    W = canvas.clientWidth || window.innerWidth;
    H = canvas.clientHeight || window.innerHeight;
    canvas.width = Math.max(1, Math.round(W * dpr));
    canvas.height = Math.max(1, Math.round(H * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    cols = Math.max(3, Math.ceil(W / CELL) + 1);
    rows = Math.max(3, Math.ceil(H / CELL) + 1);
    gx = new Float32Array(cols * rows);
    gy = new Float32Array(cols * rows);
    bx = new Float32Array(cols * rows);
    by = new Float32Array(cols * rows);

    const want = targetCount();
    if (!N || N !== want) {
      N = want;
      px = new Float32Array(N); py = new Float32Array(N);
      ppx = new Float32Array(N); ppy = new Float32Array(N);
      pvx = new Float32Array(N); pvy = new Float32Array(N);
      pspd = new Float32Array(N); pbidx = new Int16Array(N); pph = new Float32Array(N);
      pdepth = new Float32Array(N);
    }
    for (let i = 0; i < N; i++) spawn(i);
    buildOrder();
  }

  /* ── 速度网格：注入 / 涟漪 / 扩散 / 衰减 ── */

  function inject(x, y, vx, vy, radius, power) {
    const r2 = radius * radius, inv = 1 / radius;
    const cx0 = Math.max(0, Math.floor((x - radius) / CELL));
    const cx1 = Math.min(cols - 1, Math.ceil((x + radius) / CELL));
    const cy0 = Math.max(0, Math.floor((y - radius) / CELL));
    const cy1 = Math.min(rows - 1, Math.ceil((y + radius) / CELL));
    for (let cy = cy0; cy <= cy1; cy++) {
      const wy = (cy + 0.5) * CELL - y;
      for (let cx = cx0; cx <= cx1; cx++) {
        const wx = (cx + 0.5) * CELL - x;
        const d2 = wx * wx + wy * wy;
        if (d2 > r2) continue;
        const f = 1 - Math.sqrt(d2) * inv;
        const w = f * f * power;
        const k = cy * cols + cx;
        gx[k] += vx * w;
        gy[k] += vy * w;
      }
    }
  }

  /* 按下时的一记涟漪：速度沿半径向外 + 一点旋转 */
  function burst(x, y, radius, power) {
    const r2 = radius * radius;
    const cx0 = Math.max(0, Math.floor((x - radius) / CELL));
    const cx1 = Math.min(cols - 1, Math.ceil((x + radius) / CELL));
    const cy0 = Math.max(0, Math.floor((y - radius) / CELL));
    const cy1 = Math.min(rows - 1, Math.ceil((y + radius) / CELL));
    for (let cy = cy0; cy <= cy1; cy++) {
      const wy = (cy + 0.5) * CELL - y;
      for (let cx = cx0; cx <= cx1; cx++) {
        const wx = (cx + 0.5) * CELL - x;
        const d2 = wx * wx + wy * wy;
        if (d2 > r2 || d2 < 1) continue;
        const d = Math.sqrt(d2);
        const f = 1 - d / radius;
        const w = f * f * power;
        const nx = wx / d, ny = wy / d;
        const k = cy * cols + cx;
        gx[k] += (nx * 0.84 - ny * 0.54) * w;
        gy[k] += (ny * 0.84 + nx * 0.54) * w;
      }
    }
  }

  function relax(dt) {
    // 黏性：往四邻平均里拉 12%
    const diff = 0.12, self = 1 - diff * 4;
    bx.set(gx); by.set(gy);
    for (let cy = 1; cy < rows - 1; cy++) {
      const row = cy * cols;
      for (let cx = 1; cx < cols - 1; cx++) {
        const k = row + cx;
        gx[k] = bx[k] * self + (bx[k - 1] + bx[k + 1] + bx[k - cols] + bx[k + cols]) * diff;
        gy[k] = by[k] * self + (by[k - 1] + by[k + 1] + by[k - cols] + by[k + cols]) * diff;
      }
    }
    // 衰减 + 限幅
    const keep = Math.exp(-dt * 1.45);
    for (let k = 0; k < gx.length; k++) {
      let a = gx[k] * keep, b = gy[k] * keep;
      if (a > GRID_MAX) a = GRID_MAX; else if (a < -GRID_MAX) a = -GRID_MAX;
      if (b > GRID_MAX) b = GRID_MAX; else if (b < -GRID_MAX) b = -GRID_MAX;
      gx[k] = a; gy[k] = b;
    }
  }

  function sampleX(arr, x, y) {
    const fx = x / CELL - 0.5, fy = y / CELL - 0.5;
    let x0 = Math.floor(fx), y0 = Math.floor(fy);
    if (x0 < 0) x0 = 0; else if (x0 > cols - 2) x0 = cols - 2;
    if (y0 < 0) y0 = 0; else if (y0 > rows - 2) y0 = rows - 2;
    const tx = fx - x0, ty = fy - y0;
    const k = y0 * cols + x0;
    const a = arr[k], b = arr[k + 1], c = arr[k + cols], d = arr[k + cols + 1];
    return (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
  }

  /* ── 指针 ── */
  const vp = { x: -1e4, y: -1e4, vx: 0, vy: 0, live: false };
  let lastMoveAt = -1e9;
  let rawX = 0, rawY = 0, hasRaw = false, rawAt = 0;

  function pointerAt(x, y) {
    const now = performance.now();
    if (hasRaw) {
      const edt = Math.min(0.06, Math.max(0.004, (now - rawAt) / 1000));
      vp.vx = vp.vx * 0.5 + ((x - rawX) / edt) * 0.5;
      vp.vy = vp.vy * 0.5 + ((y - rawY) / edt) * 0.5;
    }
    rawX = x; rawY = y; rawAt = now; hasRaw = true;
    vp.x = x; vp.y = y; vp.live = true;
    lastMoveAt = now;
  }

  window.addEventListener('pointermove', (e) => pointerAt(e.clientX, e.clientY), { passive: true });
  window.addEventListener('pointerdown', (e) => {
    pointerAt(e.clientX, e.clientY);
    burst(e.clientX, e.clientY, PTR_RADIUS * 1.15, 620);
  }, { passive: true });
  window.addEventListener('pointerleave', () => { vp.live = false; hasRaw = false; }, { passive: true });

  /* ── 主循环 ── */
  let raf = 0, last = 0, t = 0, slow = 0, running = false;
  let autoX = 0, autoY = 0;

  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (!last) { last = now; return; }
    let dt = (now - last) / 1000;
    last = now;
    if (dt > 0.05) dt = 0.05;
    if (dt <= 0) return;
    t += dt;

    // 掉帧就减粒子
    if (dt > 0.030) slow += 1; else if (slow > 0) slow -= 0.5;
    if (slow > 50 && N > MIN_N) {
      N = Math.max(MIN_N, Math.round(N * 0.8));
      for (let i = 0; i < N; i++) spawn(i);
      buildOrder();
      slow = 0;
    }

    // 指针：静置 2.2 秒后换成自动游走的虚拟指针
    if (!vp.live || now - lastMoveAt > 2200) {
      const ax = W * (0.5 + 0.27 * Math.sin(t * 0.34));
      const ay = H * (0.5 + 0.23 * Math.cos(t * 0.47 + 1.2));
      vp.vx = (ax - autoX) / dt * 3.5;
      vp.vy = (ay - autoY) / dt * 3.5;
      vp.x = ax; vp.y = ay;
      autoX = ax; autoY = ay;
    } else {
      autoX = vp.x; autoY = vp.y;
      vp.vx *= 0.90; vp.vy *= 0.90;
    }

    let ivx = vp.vx, ivy = vp.vy;
    const im = Math.hypot(ivx, ivy);
    if (im > 2200) { ivx = ivx / im * 2200; ivy = ivy / im * 2200; }
    inject(vp.x, vp.y, ivx * EASE_PTR, ivy * EASE_PTR, PTR_RADIUS, dt * 60);

    relax(dt);

    // 每帧整块清空，再把「这一帧的彗尾」画上去。
    // 不再用 destination-out 残余做拖尾 —— 那会在画布上留下永远擦不掉的低 alpha 鬼影。
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';

    // 彗尾长度（秒）：总长 T_TAIL，头部亮段占 38%，长度跟速度走，与帧率无关
    const T_TAIL = 0.26, HEAD_RATIO = 0.38;

    const headPaths = [];
    const tailPaths = [];
    for (let b = 0; b < palette.length; b++) { headPaths.push(new Path2D()); tailPaths.push(new Path2D()); }

    // 推进
    const nz = t * NOISE_DRIFT;
    const r2p = PTR_RADIUS * PTR_RADIUS;

    for (let i = 0; i < N; i++) {
      const x = px[i], y = py[i];
      const ang = noise(x * NS, y * NS, nz + pph[i]) * TAU * 1.35;
      let vx = Math.cos(ang) * BASE_SPD * pspd[i] + sampleX(gx, x, y) * GRID_GAIN;
      let vy = Math.sin(ang) * BASE_SPD * pspd[i] + sampleX(gy, x, y) * GRID_GAIN;

      // 指针附近的即时旋流，手感跟手
      const dx = x - vp.x, dy = y - vp.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < r2p && d2 > 4) {
        const d = Math.sqrt(d2);
        const f = 1 - d / PTR_RADIUS;
        const w = f * f * 132;
        vx += (-dy / d) * w + (dx / d) * w * 0.6;
        vy += (dx / d) * w + (dy / d) * w * 0.6;
      }

      pvx[i] = vx; pvy[i] = vy;
      ppx[i] = x; ppy[i] = y;
      px[i] = x + vx * dt;
      py[i] = y + vy * dt;

      // 冲出画面：重新投放到里面，并且本帧不画（不然会拖出一条长线）
      if (px[i] < -16 || px[i] > W + 16 || py[i] < -16 || py[i] > H + 16) {
        const keepBucket = pbidx[i];
        spawn(i);
        pbidx[i] = keepBucket;   // 保持桶归属，order 表不用重建
        continue;
      }

      // 彗尾：按速度反推两个点，画出「头段 + 尾段」；近景的尾巴更长
      const nx = px[i], ny = py[i];
      const tl = T_TAIL * (0.5 + pdepth[i]);
      const th = tl * HEAD_RATIO;
      const hx = nx - vx * th, hy = ny - vy * th;
      const tx = nx - vx * tl, ty = ny - vy * tl;
      const bi = pbidx[i];
      const hp = headPaths[bi];
      hp.moveTo(hx, hy);
      hp.lineTo(nx, ny);
      const tp = tailPaths[bi];
      tp.moveTo(tx, ty);
      tp.lineTo(hx, hy);
    }

    // 绘制：每桶一笔光晕 + 一笔芯；尾巴再压暗一档
    for (let b = 0; b < BUCKETS; b++) {
      const s = bstart[b], e = bstart[b + 1];
      if (s === e) continue;
      const bk = palette[b];

      ctx.strokeStyle = bk.soft;
      ctx.lineWidth = bk.softW;
      ctx.stroke(headPaths[b]);

      ctx.strokeStyle = bk.style;
      ctx.lineWidth = bk.width;
      ctx.stroke(headPaths[b]);

      ctx.strokeStyle = bk.soft;
      ctx.lineWidth = bk.softW * 0.8;
      ctx.stroke(tailPaths[b]);

      ctx.strokeStyle = bk.tail;
      ctx.lineWidth = bk.width * 0.72;
      ctx.stroke(tailPaths[b]);
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  function start() {
    if (running) return;
    running = true;
    last = 0;
    raf = requestAnimationFrame(frame);
  }
  function stop() {
    if (!running) return;
    running = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  resize();

  let rz = 0;
  window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(resize, 160); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); else start(); });

  // 交接给圣诞树时整层淡出并停循环，回来再开
  let hideTimer = 0;
  new MutationObserver(() => {
    if (document.body.classList.contains('going-tree')) {
      canvas.style.opacity = '0';
      clearTimeout(hideTimer);
      // 940ms 后彻底拿掉，避免某些机器上过渡不推进、粒子还留在树上
      hideTimer = setTimeout(() => { canvas.style.display = 'none'; stop(); }, 940);
    } else {
      clearTimeout(hideTimer);
      canvas.style.display = '';
      canvas.style.opacity = '';
      start();
    }
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  start();

  window.__fluid = {
    count: () => N,
    burst: (x, y) => burst(x == null ? W / 2 : x, y == null ? H / 2 : y, PTR_RADIUS * 1.2, 720),
    stop, start,
  };
}
