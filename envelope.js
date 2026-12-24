// 火漆拆信仪式：按住 1.15 秒 → 火漆裂开 → 封口 3D 翻起 → 信纸抽出 → 信封下沉 → 卡片显形。
// 分阶段推进（stage-1/2/3），每步交给 CSS 过渡，JS 只负责时序与无障碍。

const HOLD_MS = 1150;
const RING_LEN = 289;

const root = document.getElementById('envelope');
if (root) init(root);

function init(el) {
  const seal = el.querySelector('.env-seal');
  const bar = el.querySelector('.seal-progress circle');
  const hint = el.querySelector('.env-hint');
  const after = document.querySelector('.env-after');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const T = (ms) => (reduce ? 20 : ms);

  let raf = 0, start = 0, done = false;

  const setRing = (p) => { if (bar) bar.style.strokeDashoffset = String(RING_LEN * (1 - p)); };

  function begin(ev) {
    if (done) return;
    if (ev && ev.button !== undefined && ev.button !== 0) return;
    ev?.preventDefault?.();
    el.classList.add('pressing');
    start = performance.now();
    hint.innerHTML = '别松手，正在拆…';
    const tick = () => {
      const p = Math.min(1, (performance.now() - start) / HOLD_MS);
      setRing(p);
      if (p >= 1) { end(true); return; }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }

  function end(complete) {
    cancelAnimationFrame(raf); raf = 0;
    el.classList.remove('pressing');
    if (complete) { open(); return; }
    setRing(0);
    hint.innerHTML = '按住 <b>火漆印</b> 拆信';
  }

  function burstShards() {
    const sealEl = el.querySelector('.env-seal');
    if (!sealEl) return;
    const outer = el.getBoundingClientRect();
    const sb = sealEl.getBoundingClientRect();
    const cx = sb.left + sb.width / 2 - outer.left;
    const cy = sb.top + sb.height / 2 - outer.top;
    const n = reduce ? 0 : 12;
    for (let i = 0; i < n; i++) {
      const s = document.createElement('i');
      s.className = 'wax-shard';
      const size = 3 + Math.random() * 6;
      const ang = (i / n) * Math.PI * 2 + Math.random() * 0.7;
      const dist = 26 + Math.random() * 74;
      const dx = Math.cos(ang) * dist;
      const dy = Math.sin(ang) * dist * 0.72 + 34 + Math.random() * 30;   // 受重力往下坠
      const rot = (Math.random() - 0.5) * 720;
      s.style.width = size.toFixed(1) + 'px';
      s.style.height = (size * 0.66).toFixed(1) + 'px';
      s.style.left = cx.toFixed(1) + 'px';
      s.style.top = cy.toFixed(1) + 'px';
      el.appendChild(s);            // 挂在信封外层，不进 3D 上下文
      s.animate(
        [
          { transform: 'translate(-50%, -50%) rotate(0deg) scale(1)', opacity: 1 },
          { transform: `translate(calc(-50% + ${dx.toFixed(1)}px), calc(-50% + ${dy.toFixed(1)}px)) rotate(${rot.toFixed(0)}deg) scale(.55)`, opacity: 0 },
        ],
        { duration: 620 + Math.random() * 520, easing: 'cubic-bezier(.18,.62,.32,1)', fill: 'forwards' },
      );
      setTimeout(() => s.remove(), 1400);
    }
  }

  function open() {
    if (done) return;
    done = true;
    setRing(1);
    el.classList.add('opening');

    // ① 先「裂」：裂缝沿蜡面长出来（约 220ms），蜡被焐亮、下陷
    el.classList.add('cracked');
    spawnCrackDust();

    // ② 再「开」：两半分离 + 蜡屑崩飞 + 信封一震
    setTimeout(() => {
      el.classList.add('stage-1');
      burstShards();
    }, T(230));

    // ③ 封口被顶起 → 翻甩开，露出袋口暗影
    setTimeout(() => el.classList.add('stage-2'), T(620));

    // ④ 信纸抽出、退场
    setTimeout(() => el.classList.add('stage-3'), T(1720));

    // ⑤ 信封下沉，卡片显形
    setTimeout(() => {
      el.classList.add('gone');
      el.setAttribute('aria-hidden', 'true');
      after?.classList.add('show');
      document.dispatchEvent(new CustomEvent('card:revealed'));
    }, T(2280));
    setTimeout(() => { el.hidden = true; }, T(3400));
  }

  /* 裂缝里先落一点极细的蜡粉，让「裂」这一下不只靠线条 */
  function spawnCrackDust() {
    if (reduce) return;
    const sealEl = el.querySelector('.env-seal');
    if (!sealEl) return;
    const outer = el.getBoundingClientRect();
    const sb = sealEl.getBoundingClientRect();
    const cx = sb.left + sb.width / 2 - outer.left;
    const cy = sb.top + sb.height / 2 - outer.top;
    for (let i = 0; i < 16; i++) {
      const s = document.createElement('i');
      s.className = 'wax-shard';
      const size = 1.4 + Math.random() * 2.2;
      const dx = (Math.random() - 0.5) * sb.width * 0.7;
      const dy = (Math.random() - 0.5) * sb.height * 0.7 + 10;
      s.style.width = size.toFixed(1) + 'px';
      s.style.height = size.toFixed(1) + 'px';
      s.style.left = (cx + dx).toFixed(1) + 'px';
      s.style.top = (cy + dy).toFixed(1) + 'px';
      s.style.opacity = '0.9';
      el.appendChild(s);
      s.animate(
        [
          { transform: 'translate(-50%, -50%) scale(1)', opacity: 0.9 },
          { transform: `translate(calc(-50% + ${(dx * 0.4).toFixed(1)}px), calc(-50% + ${(dy * 0.5 + 8).toFixed(1)}px)) scale(.4)`, opacity: 0 },
        ],
        { duration: 420 + Math.random() * 260, easing: 'cubic-bezier(.3,.6,.4,1)', fill: 'forwards' },
      );
      setTimeout(() => s.remove(), 800);
    }
  }

  seal.addEventListener('pointerdown', begin);
  seal.addEventListener('pointerup', () => end(false));
  seal.addEventListener('pointercancel', () => end(false));
  seal.addEventListener('pointerleave', () => { if (!done) end(false); });
  seal.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    open();
  });
  addEventListener('keydown', (e) => {
    if ((e.key === 's' || e.key === 'S') && !done) open();
  });

  setRing(0);
}
