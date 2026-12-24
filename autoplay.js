// 进站即播：页面一加载就尝试播放；被浏览器拦截时，交给第一次任何交互补上。
// 音乐实例由 app.js 暴露到 window.__cardMusic，这里只做时机控制。

const audio = document.getElementById('bgm');

function kick() {
  // 已经进了圣诞树阶段就别再放贺卡音乐，免得和树里的音乐叠在一起
  if (document.body.classList.contains('going-tree')) return;
  window.__cardMusic?.start();
}

// ① 卡片配置一就绪就试（load() 里已经 start 过一次，这里兜底）
if (audio) {
  if (audio.readyState >= 2) kick();
  else audio.addEventListener('canplay', kick, { once: true });
}

// ② 任何一次交互都补一次（music.js 内部会判断是否已在播，安全）
['pointerdown', 'keydown', 'touchstart', 'wheel'].forEach((type) => {
  addEventListener(type, kick, { once: true, passive: true });
});

// ③ 标签页重新可见时也试一次（有些浏览器切回来才允许播放）
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) kick();
});
