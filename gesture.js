/* gesture.js — 圣诞树手势控制（自研识别 + 自研平滑 + 与检测帧率解耦）
 *
 * 三个关键设计：
 *
 * ① 识别自己做
 *    MediaPipe HandLandmarker 只当「关键点检测器」。手势由比值判定：
 *    把坐标换算到等比空间（消掉长宽比），以掌长为尺子，看「指尖是否比第二关节离腕更远」，
 *    数伸出几根手指。与手的远近、大小、朝向全都无关。
 *
 * ② 喂给场景层的频率 = 屏幕帧率，而不是检测帧率
 *    场景层（tree.html 里的 bundle）用「两次调用之间指尖移动了多少」来转视角，
 *    并且按 __hdt()/16.7 补偿帧间隔。如果只在检测帧（10~26fps，间隔忽长忽短）调用，
 *    补偿量就会跟着抖 —— 这就是画面上那种一顿一顿的感觉。
 *    所以这里用 rAF 每帧喂一次，位移按时间算，转动就变成了连续匀速的。
 *
 * ③ 平滑自己做，并且关掉场景层自带的那层滤波
 *    window.__hbf = 0 关掉 bundle 里的 One Euro（否则两层滤波叠加 = 又慢又抖），
 *    换成一阶自适应滤波：慢速重平滑（消手抖），快速低延迟（跟手）。
 */
const WASM_DIR = './vendor/mpv';
const MODEL_URL = './vendor/mpv/hand_landmarker.task';

const MAX_FPS = 24;          // 有手时最多这么勤
const IDLE_FPS = 3;          // 画面里没手时降到这么勤（省主线程）
const CAM_W = 384, CAM_H = 288;
const HAND_GRACE = 320;      // 丢一帧手不算丢手：这段时间内继续用上一帧的位置
const PREDICT_MS = 90;       // 两次识别之间最多向前「预判」这么久，补平台阶
const VDEAD = 0.30;          // 指尖速度低于这个值（单位/秒）就当完全静止
const TDEAD = 0.0040;        // 指尖位置抖动低于这个量（约 5px）就当没动
const REST_EPS = 0.0030;     // 误差小到这个量就直接吸附，画面彻底定住

/* 关掉 bundle 自带的 One Euro 滤波（它看到 __hbf===0 就跳过） */
window.__hbf = 0;

const btn = document.getElementById('btn-hand');
const btnRun = document.getElementById('btn-gesture');
const video = document.getElementById('camvideo');

/* 指尖光标：场景层每帧都会调它，加个 0.5px 死区，省掉大量样式重算 */
const cursorEl = document.getElementById('handcur');
window.__hc = function (l, h) {
  if (!cursorEl) return;
  const px = l * innerWidth, py = h * innerHeight;
  if (Math.abs(px - (window.__hx || 0)) < 0.5 && Math.abs(py - (window.__hy || 0)) < 0.5) return;
  window.__hx = px; window.__hy = py;
  cursorEl.style.left = px + 'px';
  cursorEl.style.top = py + 'px';
};

let landmarker = null;
let modelPromise = null;
let delegateUsed = '?';
let switching = false;
let stream = null;
let running = false;
let lastVideoTime = -1;
let lastDetect = 0;
let vfcId = 0, rafId = 0;
let frameCount = 0, handSeen = 0;
let detectMs = 0;            // 单次推理耗时（指数平均）
let detectGap = 50;          // 当前实际间隔（毫秒）
let lastHandAt = 0;          // 上一次看到手的时刻

/* ── 提示条 ── */
let toastTimer = 0;
function toast(msg, ms) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms || 3200);
}

function setBtn(text, on) {
  if (!btn) return;
  if (text != null) btn.textContent = text;
  btn.classList.toggle('on', !!on);
}

/* 手势总开关（右上角最左那个「手势」） */
function setRunState(on) {
  if (!btnRun) return;
  btnRun.classList.toggle('on', !!on);
  btnRun.setAttribute('aria-pressed', on ? 'true' : 'false');
  btnRun.title = on ? '点击关闭手势' : '点击开启手势';
}

/* 摄像头小窗：默认不显示（视频照常解码，只是 opacity 0），
 * 点右上角按钮才把它亮出来当取景器。 */
let previewOn = false;
function setPreview(on) {
  previewOn = !!on;
  if (video) {
    video.hidden = false;
    video.classList.toggle('on', previewOn);
  }
  setBtn('摄像头', previewOn);
}

/* ── 模型 ── */
function ensureModel(delegate) {
  if (landmarker && (!delegate || delegate === delegateUsed)) return Promise.resolve(landmarker);
  if (modelPromise && !delegate) return modelPromise;
  modelPromise = (async () => {
    // 用 .js 而不是 .mjs：有些静态托管（对象存储）不认识 mjs，会按
    // application/octet-stream 发出去，浏览器就拒绝当模块执行。
    const mod = await import('./vendor/mpv/vision_bundle.js');
    const fileset = await mod.FilesetResolver.forVisionTasks(WASM_DIR);
    // 输入小一点，主线程每帧少拷一大截像素
    const build = (del) => mod.HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate: del },
      runningMode: 'VIDEO',
      numHands: 1,
      // 追踪置信度给低一点：只要还跟得住就不重跑检测器，主线程省一大截
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.45,
      minTrackingConfidence: 0.32,
    });
    if (delegate === 'CPU') {
      landmarker = await build('CPU'); delegateUsed = 'CPU';
      return landmarker;
    }
    try { landmarker = await build('GPU'); delegateUsed = 'GPU'; }
    catch (e) { console.warn('[手势] GPU 不可用，回落 CPU', e); landmarker = await build('CPU'); delegateUsed = 'CPU'; }
    return landmarker;
  })();
  return modelPromise;
}

/* GPU 推理会和画面抢同一块显卡。真挤不下的时候，把识别挪到 CPU 上跑，
 * 画面拿回显卡 —— 代价是识别慢一点，但「画面卡」比「识别慢」难受得多。 */
async function switchToCpu() {
  if (delegateUsed !== 'GPU' || switching) return false;
  switching = true;
  try {
    try { if (landmarker && landmarker.close) landmarker.close(); } catch (e) {}
    landmarker = null; modelPromise = null;
    await ensureModel('CPU');
    detectMs = 0; detectGap = 60;     // 重新计速
    toast('为了画面更顺，识别已换到 CPU（画面独占显卡）', 4200);
    return true;
  } catch (e) {
    console.warn('[手势] 换到 CPU 失败', e);
    return false;
  } finally {
    switching = false;
  }
}

/* ── 摄像头 ── */
async function openCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('insecure');
  if (stream) return stream;
  stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: 'user',
      width: { ideal: CAM_W },
      height: { ideal: CAM_H },
      frameRate: { ideal: 30, max: 30 },
    },
  });
  if (video) {
    video.srcObject = stream;
    video.hidden = false;
    // 注意：不主动加 .on —— 手势默认静默运行，不给人看摄像头画面
    video.classList.toggle('on', previewOn);
    try { await video.play(); } catch (e) {}
  }
  return stream;
}

function closeCamera() {
  if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
  if (video) {
    video.srcObject = null;
    video.classList.remove('on');
    video.hidden = true;
  }
}

/* ── 等比空间 ── */
let ASP = 4 / 3;
function d2(a, b) {
  const dx = (a.x - b.x) * ASP;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

/* ── 手势判定 ──
 * 关键：捏合必须带迟滞。阈值单点判定时，拇指食指在边界附近来回，
 * 分类就会在 PINCH / HOVER 之间抖 —— 场景层收到的是「拿起 / 放下」，
 * 照片就会在镜头前和原位之间来回抽。所以：
 *   进入 0.42、退出 0.62，中间保持原状态 */
const FINGERS = [[8, 5, 6], [12, 9, 10], [16, 13, 14], [20, 17, 18]];

let pinchLatch = false;

function isExtended(lm, f) {
  const wrist = lm[0];
  return d2(lm[f[0]], wrist) > d2(lm[f[2]], wrist) * 1.12;
}

function classify(lm) {
  const palm = d2(lm[0], lm[9]) || 1e-4;
  let n = 0;
  for (let i = 0; i < FINGERS.length; i++) if (isExtended(lm, FINGERS[i])) n++;

  const pinch = d2(lm[4], lm[8]) / palm;         // 拇指尖 ↔ 食指尖，按掌长归一
  const tipReach = d2(lm[8], lm[0]) / palm;      // 食指尖离腕多远（判断是不是攥着）

  if (pinchLatch) {
    if (pinch > 0.62 || tipReach < 0.85) pinchLatch = false;   // 明显松开了才退出
  } else if (pinch < 0.42 && tipReach > 1.10) {
    pinchLatch = true;                                          // 明显捏拢了才进入
  }
  if (pinchLatch) return 'PINCH';

  if (n <= 1) return 'FIST';
  if (n >= 4) return 'OPEN';
  return 'HOVER';
}

/* 类别切换要有最小驻留：连续 3 帧一致、或僵持超过 170ms 才换；
 * 换完至少守 110ms，避免两个类别高频互切。 */
let lastClass = null, pendClass = null, pendCount = 0, pendAt = 0, holdUntil = 0;
function stableClass(c, now) {
  if (c === lastClass) { pendClass = null; pendCount = 0; return lastClass; }
  if (now < holdUntil) return lastClass;
  // 不对称：进入「有手势」（张手/握拳/捏合）要快，退回「没手势」要慢。
  // 因为场景层一旦收到非 OPEN，就把上一次的位置基准清掉（mo=null），
  // 下一次 OPEN 只能重新起算 —— 来回抖一次就白丢一段位移，看着就是「停一下、跳一下」。
  const backToIdle = c === 'HOVER';
  const needN = backToIdle ? 5 : 2;
  const needMs = backToIdle ? 260 : 90;
  if (c === pendClass) pendCount++;
  else { pendClass = c; pendCount = 1; pendAt = now; }
  if (pendCount >= needN || now - pendAt > needMs) {
    lastClass = c;
    pendClass = null;
    pendCount = 0;
    holdUntil = now + 110;
  }
  return lastClass || 'HOVER';
}

/* ── 合成「标准手」给场景层 ──
 * 场景层只读 0/4/8/12/16/20，判定式：
 *   ql = mean(|lm[u]-lm[0]|)  → 张开 >0.26、握拳 <0.16
 *   Xl = |lm[4]-lm[8]|         → 捏合 <0.07
 * 腕放在食指尖正下方 QL、五指尖落在半径 QL 的圆上 → ql 恰好 = QL。
 * 捏合时拇指尖沿圆偏一个小角度，使两指尖距离正好 = XL。 */
/* 非捏合状态的拇指-食指间距给大一点（0.42）：场景层内部对这两个值也做了一阶平滑，
 * 目标值离阈值越远，松开时它越快判定「已放开」，照片就不会黏在镜头前拖延。 */
const TARGET = {
  FIST: { ql: 0.105, xl: 0.42 },
  PINCH: { ql: 0.205, xl: 0.026 },
  OPEN: { ql: 0.325, xl: 0.42 },
  HOVER: { ql: 0.205, xl: 0.42 },
};

const synth = [];
for (let i = 0; i < 21; i++) synth[i] = { x: 0.5, y: 0.5, z: 0 };

function onCircle(wx, wy, r, deg) {
  const a = (deg * Math.PI) / 180;
  return { x: wx + Math.cos(a) * r, y: wy - Math.sin(a) * r };
}

function buildHand(tipX, tipY, cls) {
  const t = TARGET[cls] || TARGET.HOVER;
  const QL = t.ql, XL = t.xl;
  const wx = tipX;
  const wy = tipY + QL;

  // 拇指相对食指的角度偏移：由目标间距 XL 反解 —— 两指尖都落在半径 QL 的圆上，
  // 弦长 = 2·QL·sin(Δθ/2)，于是场景层算出的 Xl 恰好等于目标值。
  // 非捏合时 XL=0.42 远大于场景层的 0.13 阈值，松开一帧内就能判定「已放开」。
  const dDeg = (2 * Math.asin(Math.min(1, XL / (2 * QL))) * 180) / Math.PI;

  const P = {
    0: { x: wx, y: wy },
    4: onCircle(wx, wy, QL, 90 + dDeg),
    8: { x: tipX, y: tipY },
    12: onCircle(wx, wy, QL, 81),
    16: onCircle(wx, wy, QL, 70),
    20: onCircle(wx, wy, QL, 57),
  };
  for (let i = 0; i < 21; i++) {
    const p = P[i] || P[0];
    synth[i].x = p.x; synth[i].y = p.y; synth[i].z = 0;
  }
  return synth;
}

function pushToScene(hand) {
  const api = window.__xmas;
  if (!api || typeof api.simHand !== 'function') return;
  try { api.simHand(hand || null); } catch (e) {}
}

/* ── 状态：检测写入 target，渲染循环读取 ── */
const target = { x: 0.5, y: 0.5, has: false };
const cur = { x: 0.5, y: 0.5 };
let curClass = 'HOVER';
let feedRaf = 0, feedStarted = false;
let currentClass = '—';
/* 指尖速度（归一化单位 / 秒）。两次识别之间用它把运动「推」下去，
 * 否则画面就是：识别一次→追过去→停住→再识别一次→再追过去，看着像一跳一跳。 */
let tVX = 0, tVY = 0, targetAt = 0;

/* 一阶自适应滤波：慢时重平滑压手抖，快时低延迟跟手。
 *
 * 关键：推进用「固定的虚拟步长 1/60 秒」，而不是真实的帧间隔。
 * 场景层的转角是 u * 3.4 * (真实帧间隔/16.7) 算的，只要每帧推进量固定，
 * 转角速率就恒等于 v*3.4，与屏幕刷新率无关 —— 于是 120Hz / 144Hz 屏
 * 可以每帧都喂，既更顺滑，转速也不会跑偏。 */
const VDT = 1 / 60;

function feed(now) {
  feedRaf = requestAnimationFrame(feed);
  if (!target.has) { pushToScene(null); return; }
  if (!feedStarted) {
    cur.x = target.x; cur.y = target.y;
    tVX = 0; tVY = 0;
    feedStarted = true;
  }

  // 预判：从上次识别到现在过了多久，就按当前速度往前推多久（最多 120ms）。
  // 这样两次识别之间指尖是「继续匀速走」，而不是「停在原地等下一帧」。
  const ageSec = Math.min((now - targetAt) / 1000, PREDICT_MS / 1000);
  let aimX = target.x + tVX * ageSec;
  let aimY = target.y + tVY * ageSec;
  aimX = aimX < 0 ? 0 : aimX > 1 ? 1 : aimX;
  aimY = aimY < 0 ? 0 : aimY > 1 ? 1 : aimY;

  const ex = aimX - cur.x;
  const ey = aimY - cur.y;

  // 静止吸附：误差小到看不见（约 3px）就厘米级对齐，并喂一个「零位移」。
  // 场景层是拿两次喂入的差值去转视角的，差值恒为 0，画面才是真的定住不动。
  if (Math.abs(ex) < REST_EPS && Math.abs(ey) < REST_EPS) {
    cur.x = aimX; cur.y = aimY;
    tVX = 0; tVY = 0;
    pushToScene(buildHand(cur.x, cur.y, curClass));
    return;
  }

  const speed = Math.hypot(ex, ey) / VDT;         // 归一化单位 / 秒

  // 捏合时把光标滤得更狠：照片贴在镜头前，1 个世界单位约等于 130px，
  // 关键点那点抖动会被放大成好几个像素，看起来就是"照片在抖"。
  const cutoff = curClass === 'PINCH'
    ? 1.1 + 0.5 * speed                      // 抓照片：重平滑
    : 2.6 + 1.8 * speed;                     // 其余：跟手优先
  const tau = 1 / (2 * Math.PI * cutoff);
  let k = VDT / (tau + VDT);
  if (k > 1) k = 1;

  let dx = ex * k;
  let dy = ey * k;
  const step = Math.hypot(dx, dy);
  const MAXSTEP = 0.05;
  if (step > MAXSTEP) { dx *= MAXSTEP / step; dy *= MAXSTEP / step; }

  cur.x += dx;
  cur.y += dy;
  pushToScene(buildHand(cur.x, cur.y, curClass));
}

function startFeed() {
  if (feedRaf) return;
  feedRaf = requestAnimationFrame(feed);
}
function stopFeed() {
  if (feedRaf) cancelAnimationFrame(feedRaf);
  feedRaf = 0;
  feedStarted = false;
}

/* ── 检测：只负责更新 target ── */
function handle(lm, now) {
  if (!lm) {
    // 手快速移动时 MediaPipe 很容易丢一两帧。以前丢一帧就把控制权交回去，
    // 场景层收到 null 会停手 —— 于是每丢一帧就卡一下。现在给 320ms 宽限。
    if (target.has && now - lastHandAt < HAND_GRACE) return;
    target.has = false;
    lastClass = null; pendClass = null; pendCount = 0; holdUntil = 0; pinchLatch = false;
    feedStarted = false;
    tVX = 0; tVY = 0;
    currentClass = '—';
    pushToScene(null);
    return;
  }
  const cls = stableClass(classify(lm), now);
  curClass = cls;
  currentClass = cls;
  lastHandAt = now;               // 任何一路送进来的手都算「看见手了」

  const nx = lm[8].x, ny = lm[8].y;
  const moved = target.has ? Math.hypot(nx - target.x, ny - target.y) : 1;

  // 位置死区：静止时关键点会自己抖 ±3~10px，以前这点抖动会被当成真实位移
  // 转成视角的微动 —— 就是「停下来还在轻轻抖」。小于 5px 一律当没动。
  if (target.has && moved < TDEAD) {
    tVX = 0; tVY = 0;
    targetAt = now;          // 刷新时间戳：预判的 age 不会越拖越长
    if (!feedRaf) startFeed();
    return;
  }

  const dt = targetAt ? Math.max(8, now - targetAt) : 0;
  if (dt && target.has) {
    const vx = (nx - target.x) / dt * 1000;
    const vy = (ny - target.y) / dt * 1000;
    const newSp = Math.hypot(vx, vy);
    if (newSp < VDEAD) {
      // 速度死区：虽然位移过了位置门限，但速度很慢，也别让它带出惯性。
      tVX = 0; tVY = 0;
    } else {
      const oldSp = Math.hypot(tVX, tVY);
      // 加速时慢采信（稳），减速时快采信（不留惯性尾巴）
      const a = newSp < oldSp ? 0.8 : 0.45;
      tVX = tVX * (1 - a) + vx * a;
      tVY = tVY * (1 - a) + vy * a;
      const sp = Math.hypot(tVX, tVY);
      if (sp > 4) { tVX *= 4 / sp; tVY *= 4 / sp; }   // 再快也不可能一秒跑好几个屏
    }
  } else {
    tVX = 0; tVY = 0;
  }
  target.x = nx;
  target.y = ny;
  target.has = true;
  targetAt = now;
  if (!feedRaf) startFeed();      // 有手就必须保证喂帧循环在跑
}

function detect(now) {
  if (!running || !landmarker || !video) return;
  const t = now || performance.now();
  if (t - lastDetect < detectGap) return;      // 自适应间隔
  lastDetect = t;
  if (video.readyState < 2 || video.videoWidth === 0) return;
  if (video.currentTime === lastVideoTime) return;
  lastVideoTime = video.currentTime;
  ASP = video.videoWidth / Math.max(1, video.videoHeight);

  const t0 = performance.now();
  let res;
  try { res = landmarker.detectForVideo(video, t); } catch (e) { return; }
  const cost = performance.now() - t0;

  frameCount++;
  const lm = res && res.landmarks && res.landmarks[0];
  if (lm) { handSeen = frameCount; lastHandAt = t; }

  // 自适应间隔：
  //   有手 → 45~110ms 一次（9~22 次/秒）。10 次/秒以下就会明显「一跳一跳」，
  //          所以这里不再按「推理占 1/4 墙钟」那么保守，最多让推理占到 ~2/3。
  //   没手 → 降到 3fps 空转找一个「手进来」的信号，别白烧 CPU
  // 快速下降：这一帧比历史均值快就直接采信（开手势头两秒正处在从 300ms 掉到
  // 20ms 的过程，若用普通 EMA，要两秒多才跟上来，这两秒就是用户说的「卡」）。
  detectMs = detectMs ? Math.min(cost, detectMs * 0.85 + cost * 0.15) : cost;
  if (lm) {
    detectGap = Math.min(110, Math.max(1000 / MAX_FPS, detectMs * 1.5));
  } else if (t - lastHandAt > 1200) {
    detectGap = Math.max(1000 / IDLE_FPS, detectMs * 1.5);
  }

  handle(lm, t);
}

function loopVideoFrame() {
  if (!running) return;
  if (video && video.requestVideoFrameCallback) {
    vfcId = video.requestVideoFrameCallback(() => { detect(performance.now()); loopVideoFrame(); });
  } else {
    rafId = requestAnimationFrame(() => { detect(performance.now()); loopVideoFrame(); });
  }
}

/* ── 对外 ── */
async function start(opt) {
  if (running) return true;
  const quiet = !!(opt && opt.quiet);
  if (!quiet) setBtn('载入中', false);
  try {
    await openCamera();
    await ensureModel();
    running = true;
    lastVideoTime = -1; lastDetect = 0;
    frameCount = 0; handSeen = 0;
    setBtn('摄像头', previewOn);
    setRunState(true);

    // 预热：第一次推理要建张量、编译算子，往往 200~500ms。
    // 不预热的话，开手势后的头一两秒识别只有 3~5 次/秒，手一动就是「一跳一跳」。
    // 这里先空跑两帧把代价吃在「还没等你抬手」的时候，再把统计清零。
    try {
      if (video && video.readyState >= 2 && video.videoWidth) {
        const t0 = performance.now();
        landmarker.detectForVideo(video, t0);
        landmarker.detectForVideo(video, t0 + 1);
      }
    } catch (e) {}
    detectMs = 0;
    detectGap = 45;
    lastHandAt = performance.now();

    startFeed();
    loopVideoFrame();
    if (quiet) toast('手势已就绪 · 抬手就能控制', 2600);
    else toast('手势已开启 · 张手移动=转视角 · 捏合=抓照片 · 握拳=星光绽放', 5200);
    setTimeout(() => { if (running && handSeen === 0) toast('把整只手放进摄像头前，40~70cm', 4200); }, 9000);

    // 4 秒后把「识别速度 + 画面帧率」直接告诉使用者，不用开控制台
    setTimeout(() => {
      if (!running) return;
      if (window.__perf) window.__perf.show(10000);
      if (!detectMs) { toast('手势已开启，但还没取到画面', 4000); return; }
      const ms = Math.round(detectMs);
      const tag = ms < 20 ? '很流畅' : ms < 40 ? '够用' : '偏慢，已自动降低识别频率';
      const hz = Math.round(1000 / Math.max(1, detectGap));
      const fp = window.__perf ? window.__perf.fps() : 0;
      toast('手势识别 每帧 ' + ms + ' 毫秒 · 每秒 ' + hz + ' 次' + (fp ? ' · 画面 ' + fp + ' 帧' : '') + '（' + tag + '）', 5600);
    }, 4000);

    // 手势会一直跑，把帧率读数钉在左下角，别再自动消失
    if (window.__perf) window.__perf.pin(true);

    // 跑起来 7 秒后看画面帧率比「开手势之前」掉了多少：
    //   掉三成以上 = 识别在显卡上和画面抢资源 → 把识别挪到 CPU，让画面独占显卡
    const baseFps = window.__perf ? window.__perf.fps() : 0;
    setTimeout(() => {
      if (!running || !window.__perf || handSeen === 0) return;
      const fp = window.__perf.fps();
      if (baseFps > 40 && fp > 0 && fp < baseFps * 0.7) { switchToCpu(); return; }
      if (fp && fp < 34) toast('画面偏慢，已自动降过一档清晰度（左下角是实时帧率）', 4600);
    }, 7000);
    return true;
  } catch (e) {
    running = false;
    closeCamera();
    stopFeed();
    setBtn('摄像头', false);
    setRunState(false);
    const msg = String((e && e.message) || e);
    if (msg === 'insecure') toast('摄像头只能在「本机 127.0.0.1」或 https 页面开启', 5200);
    else if (/NotAllowed|Permission|denied/i.test(msg)) toast('摄像头权限被拒绝：在地址栏的权限里允许后重试', 4800);
    else if (/model|wasm|fetch|import/i.test(msg)) toast('手势模型加载失败：检查 vendor/mpv 是否完整', 4200);
    else toast('手势没开起来：' + msg.slice(0, 40), 4200);
    console.warn('[手势] 启动失败', e);
    return false;
  }
}

function stop() {
  running = false;
  if (vfcId && video && video.cancelVideoFrameCallback) {
    try { video.cancelVideoFrameCallback(vfcId); } catch (e) {}
  }
  vfcId = 0;
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;
  stopFeed();
  closeCamera();
  pushToScene(null);
  setPreview(false);
  setRunState(false);
  if (window.__perf) window.__perf.pin(false);
}

/* 右上角「手势」：总开关。默认进树自动开，点它可以停 / 再开 */
function toggleRun() {
  if (running) {
    stop();
    toast('手势已关闭 · 点「手势」可再开', 2000);
    return;
  }
  start({ quiet: true }).then((ok) => { if (ok) toast('手势已重新开启', 1600); });
}

/* 右上角「摄像头」= 取景器开关。手势本身在进入圣诞树阶段时就自动开了，
 * 这个按钮只管「给不给你看画面」。 */
function toggle() {
  if (!running) {
    start({ quiet: true }).then((ok) => { if (ok) setPreview(true); });
    return;
  }
  setPreview(!previewOn);
  if (window.__perf) window.__perf.show(10000);
  if (previewOn) toast('取景器已打开 · 再点一次收起 · 识别 ' + Math.round(detectMs) + ' 毫秒', 3200);
}

/* ── 进场自启 ──
 * 圣诞老人 / 驯鹿的入场结束后（渲染循环里 sn.active 变 false），
 * 自动把摄像头和手势拉起来，不显示画面。 */
setPreview(false);          // 初始就把按钮文案摆正、画面藏好
setRunState(false);
if (btnRun) btnRun.addEventListener('click', toggleRun);

let autoStarted = false;
function autoStart() {
  if (autoStarted || running) return;
  autoStarted = true;
  start({ quiet: true }).catch(() => {});
}

(function watchIntro() {
  let tries = 0;
  const timer = setInterval(() => {
    tries++;
    if (running || autoStarted) { clearInterval(timer); return; }
    // 入场动画结束 → 立刻开
    if (window.__introActive === false) { clearInterval(timer); autoStart(); return; }
    // 拿不到状态（补丁缺失）时 20 秒后兜底
    if (window.__introActive === undefined && tries > 80) { clearInterval(timer); autoStart(); return; }
    // 入场异常长也不要无限等
    if (tries > 240) { clearInterval(timer); autoStart(); }
  }, 250);
})();

window.__gesture = {
  start, stop, toggle, autoStart, toggleRun,
  preview: (v) => setPreview(v),
  /* 给不熟悉控制台的人用的：页面上直接报一次识别耗时 */
  speed: () => '每帧 ' + Math.round(detectMs) + ' 毫秒',
  feed: (lm) => handle(lm, performance.now()),
  classify: (lm) => classify(lm),
  state: () => ({
    running, frames: frameCount, handFrames: handSeen,
    hasModel: !!landmarker, delegate: delegateUsed, gesture: currentClass, preview: previewOn,
    detectMs: +detectMs.toFixed(1), detectGap: Math.round(detectGap),
    target: { x: +target.x.toFixed(3), y: +target.y.toFixed(3), has: target.has },
    cursor: { x: +cur.x.toFixed(3), y: +cur.y.toFixed(3) },
  }),
};

/* 左上角读数里补一段手势频率：一眼分清「画面卡」还是「跟随稀」 */
window.__perfExtra = () => (running && detectGap ? '手势 ' + Math.max(1, Math.round(1000 / detectGap)) + '/秒' : '');

/* 进场 7 秒后再热模型，别和 42MB 首帧抢 CPU */
setTimeout(() => { ensureModel().catch(() => {}); }, 7000);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    if (running) {
      if (vfcId && video && video.cancelVideoFrameCallback) {
        try { video.cancelVideoFrameCallback(vfcId); } catch (e) {}
      }
      vfcId = 0;
      stopFeed();
    }
  } else if (running) {
    startFeed();
    loopVideoFrame();
  }
});
