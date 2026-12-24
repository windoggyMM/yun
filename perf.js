/* perf.js — 自适应画质 + 屏幕上的帧率数字
 *
 * 思路：帧率掉下去就自动把渲染分辨率降一档（画面略软，但动起来跟手），
 *      帧率富裕了再慢慢爬回来。整个过程自己做，不需要使用者懂什么。
 *
 * 依赖 tree.html 里暴露的 window.__gl = { r: renderer, c: composer }
 */
(function () {
  'use strict';
  if (window.__perf) return;

  var chip = null, chipTimer = 0;
  var gl = null;
  var base = 1;                 // 原始像素比（打包里是 min(dpr,2)）
  var targets = [];             // 从高到低的像素比档位
  var level = 0;                // 当前档位
  var badAt = [];               // 每档被判定「跑不动」的时刻
  var fpsS = 0;                 // 平滑后的帧率
  var frames = 0, winStart = 0; // 统计窗口内的真实呈现帧数
  var coolUntil = 0;            // 降档后的冷却，避免连续猛降
  var upSince = 0;              // 连续高帧率起始时间
  var started = 0;
  var frozen = false;           // 调试用：锁定档位不自动调
  var introWas;                 // 上一次看到的入场状态
  var pinned = false;           // 手势开着时把读数钉在屏幕上
  var recent = [];              // 最近约 3 秒的帧率，用来看「最低掉到多少」

  function now() { return performance.now(); }

  /* ---------- 屏幕上的小读数 ---------- */
  function makeChip() {
    if (chip) return chip;
    var css = document.createElement('style');
    css.textContent =
      '#perf-chip{position:fixed;left:16px;bottom:14px;z-index:29;pointer-events:none;' +
      'padding:6px 11px 5px;border-radius:3px;' +
      'background:rgba(4,9,22,.46);border:1px solid rgba(159,216,255,.16);' +
      'backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);' +
      'font:400 11.5px/1 "BritishSerif",Georgia,"Noto Serif SC",serif;letter-spacing:.18em;' +
      'color:rgba(223,242,255,.88);text-shadow:0 0 10px rgba(120,180,255,.5);' +
      'opacity:0;transform:translateY(6px);transition:opacity .5s ease,transform .5s ease}' +
      '#perf-chip.on{opacity:1;transform:translateY(0)}' +
      '#perf-chip b{font-weight:400;font-size:15px;color:#eaf8ff;letter-spacing:.04em}' +
      '#perf-chip i{font-style:normal;opacity:.62;margin-left:7px;font-size:9.5px;letter-spacing:.16em}';
    document.head.appendChild(css);
    chip = document.createElement('div');
    chip.id = 'perf-chip';
    chip.innerHTML = '<b>--</b><i>FPS</i>';
    document.body.appendChild(chip);
    return chip;
  }

  function paint() {
    if (!chip) return;
    var v = Math.round(fpsS || 0);
    var ratio = targets[level] || base;
    var extra = '';
    try { if (window.__perfExtra) extra = window.__perfExtra() || ''; } catch (e) {}
    var low = '';
    if (recent.length > 4) {
      var mn = Math.min.apply(null, recent);
      if (mn < v * 0.7) low = ' · 最低 ' + Math.round(mn);
    }
    chip.innerHTML = '<b>' + v + '</b><i>FPS' +
      (ratio < base - 0.01 ? ' · ' + ratio.toFixed(1) + '×' : '') +
      (extra ? ' · ' + extra : '') + low + '</i>';
  }

  function show(ms) {
    makeChip();
    chip.classList.add('on');
    paint();
    clearTimeout(chipTimer);
    if (pinned) return;                 // 钉住了就不自动隐藏
    chipTimer = setTimeout(function () { chip.classList.remove('on'); }, ms || 9000);
  }

  /* ---------- 应用档位 ---------- */
  function apply(next) {
    if (!gl) return;
    level = Math.max(0, Math.min(targets.length - 1, next));
    var r = targets[level];
    try {
      if (gl.r && gl.r.setPixelRatio) gl.r.setPixelRatio(r);
      if (gl.c && gl.c.setPixelRatio) gl.c.setPixelRatio(r);
      else if (gl.c && gl.c.setSize) gl.c.setSize(innerWidth, innerHeight);
    } catch (e) { /* 渲染器还没准备好就跳过 */ }
    frames = 0; winStart = now();
    paint();
  }

  /* ---------- 每秒量一次，决定升还是降 ---------- */
  function decide() {
    if (!fpsS || frozen) return;
    var t = now();
    if (t < coolUntil || t - started < 3000) return;

    if (fpsS < 42 && level < targets.length - 1) {
      badAt[level] = t;
      apply(level + 1);
      coolUntil = t + 900;
      upSince = 0;
      return;
    }
    if (fpsS >= 56) {
      if (!upSince) upSince = t;
      if (level > 0 && t - upSince > 4000 && t - (badAt[level - 1] || 0) > 30000) {
        apply(level - 1);
        coolUntil = t + 2500;
        upSince = 0;
      }
    } else {
      upSince = 0;
    }
  }

  function tick() {
    requestAnimationFrame(tick);
    frames++;
  }

  function sample() {
    var t = now();
    if (document.hidden) { frames = 0; winStart = t; return; }

    // 入场动画结束的那一刻重新起算：那是另一套工作负载，别拿它的成绩压着圣诞树
    var ia = window.__introActive;
    if (ia === false && introWas === true) {
      badAt = []; upSince = 0;
      apply(targets.length > 1 && base >= 1.75 ? 1 : 0);
      coolUntil = t + 1200;
      fpsS = 0;
    }
    introWas = ia;

    var win = t - winStart;
    if (win < 380) return;
    var f = frames * 1000 / win;
    frames = 0; winStart = t;
    fpsS = fpsS ? fpsS * 0.4 + f * 0.6 : f;
    recent.push(f);
    if (recent.length > 12) recent.shift();      // 约 3 秒
    if (chip && chip.classList.contains('on')) paint();
    decide();
  }

  function boot() {
    gl = window.__gl;
    if (!gl) return false;
    base = Math.min(window.devicePixelRatio || 1, 2);
    var ladder = [base, 1.6, 1.3, 1.05, 0.85, 0.7, 0.62];
    targets = ladder.filter(function (v, i) {
      return v <= base + 0.001 && v >= 0.6 && ladder.indexOf(v) === i;
    });
    if (!targets.length) targets = [base];
    makeChip();
    started = now();
    winStart = now();
    frames = 0;
    // 高分屏（2×）起步就降到 1.6×：肉眼几乎看不出区别，但填充率省 36%
    if (targets.length > 1 && base >= 1.75) apply(1);
    requestAnimationFrame(tick);
    setInterval(sample, 260);
    return true;
  }

  // 渲染器可能在模块脚本之后才就绪，最多等 12 秒
  var tries = 0;
  (function wait() {
    if (boot()) return;
    if (++tries > 120) return;
    setTimeout(wait, 100);
  })();

  window.__perf = {
    show: show,
    hide: function () { if (chip) chip.classList.remove('on'); },
    /* 钉住读数：手势开着的时候一直显示，方便一眼看到帧率掉没掉 */
    pin: function (v) {
      makeChip();
      pinned = !!v;
      clearTimeout(chipTimer);
      chip.classList.toggle('on', pinned);
      if (pinned) paint();
    },
    low: function () { return recent.length ? Math.round(Math.min.apply(null, recent)) : 0; },
    fps: function () { return Math.round(fpsS || 0); },
    ratio: function () { return targets[level] || base; },
    base: function () { return base; },
    level: function () { return level; },
    freeze: function (l) {
      if (typeof l === 'number') { frozen = true; apply(l); }
      else { frozen = false; upSince = 0; }
    },
    reset: function () { apply(0); fpsS = 0; upSince = 0; started = now(); }
  };
})();
