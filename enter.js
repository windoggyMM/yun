// 贺卡 → 圣诞树 的衔接：
// 卡片先缩小虚化退场 → 深蓝底呼吸等待 → iframe 里第一帧渲染好再淡入（背景同色，无跳变）
// 圣诞树准备好会 postMessage('tree-ready')，收不到就 6 秒兜底。

const btn = document.getElementById('enter-tree');
const stage = document.getElementById('tree-stage');
const frame = document.getElementById('tree-frame');
const main = document.querySelector('main');
// 带版本号：tree.html 有 42MB，浏览器会缓存，改过内容后要能强制拿新的
const TREE_URL = 'https://windoggymm.github.io/yun/tree.html?v=54';

if (btn && stage && frame) {
  /* ── Enter 按钮：翻开内页后浮现 ── */
  const sync = () => {
    const open = main?.dataset.open === 'true';
    btn.hidden = !open;
    requestAnimationFrame(() => btn.classList.toggle('show', open));
  };
  new MutationObserver(sync).observe(main, { attributes: true, attributeFilter: ['data-open'] });
  sync();

  let entered = false;
  let revealed = false;

  /* 贺卡音乐：淡出而不是硬停。
   * 注意不能只判断 bgm.paused —— 点 Enter 的那一下 pointerdown 会触发补播，
   * 音乐可能在我们开始淡出之后才真正 play()。所以：
   *   ① 淡出照做；② body.going-tree 一旦挂上，music.js 里的 play/fadeIn 会自杀；
   *   ③ 这里再补几次 pause 兜住迟到的 play()。 */
  function fadeOutBgm(ms) {
    const bgm = document.getElementById('bgm');
    if (!bgm) return;
    const from = bgm.paused ? 0 : Math.max(bgm.volume, 0.001);
    if (from > 0) {
      const t0 = performance.now();
      const step = (now) => {
        const k = Math.min(1, (now - t0) / ms);
        bgm.volume = Math.max(0, from * (1 - k));
        if (k < 1 && !bgm.paused) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }
    // 这里再补几次 pause，兜住迟到的 play()（第一次正好落在淡出结束点上）
    [ms, ms + 240, ms + 900].forEach((delay) => {
      setTimeout(() => {
        if (!bgm.paused) { bgm.pause(); bgm.currentTime = 0; }
        bgm.volume = 0;
      }, delay);
    });
  }

  /* 树就绪：淡入 */
  function reveal() {
    if (revealed) return;
    revealed = true;
    stage.classList.remove('preparing');
    requestAnimationFrame(() => {
      stage.classList.add('in');
      stage.setAttribute('aria-hidden', 'false');
    });
  }

  addEventListener('message', (e) => {
    if (e.data === 'tree-ready') reveal();
  });

  function enterTree() {
    if (entered) return;
    entered = true;

    document.body.classList.add('going-tree');   // 卡片缩小虚化 + 锁死贺卡音乐
    fadeOutBgm(280);                       // 音乐先走一步（放这里，锁已就位）
    stage.hidden = false;
    stage.classList.add('preparing');      // 深蓝底 + 呼吸等待

    // 等卡片退场动画走一小段再挂 iframe，避免同时抢帧
    setTimeout(() => {
      frame.src = TREE_URL;
    }, 420);

    setTimeout(reveal, 6000);              // 兜底
  }

  btn.addEventListener('click', enterTree);

  /* Esc 返回：反向过渡 */
  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !entered) return;
    stage.classList.remove('in');
    stage.classList.add('preparing');
    document.body.classList.remove('going-tree');
    setTimeout(() => {
      stage.hidden = true;
      frame.src = 'about:blank';
      entered = false;
      revealed = false;
      // 回到贺卡：把音乐交还给贺卡（Esc 本身就是一次手势，play() 不会被拦）
      const bgm = document.getElementById('bgm');
      if (bgm) bgm.volume = 0.42;
      window.__cardMusic?.start();
    }, 900);
  });
}
