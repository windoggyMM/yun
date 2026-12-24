/**
 * Card background music.
 *
 * card.json names a file inside the card's own music/ folder, e.g.
 * "music": "./music/silent-night.mp3". Anything else (remote URLs, other
 * folders, path traversal) is ignored so the card stays fully local.
 *
 * 进站就尝试播放；浏览器若拦截自动播放，会在第一次任何交互时补放。
 */

const LOCAL_MUSIC = /^(?:\.\/)?music\/[^/\\]+\.(?:mp3|m4a|ogg|wav)$/i;
const TARGET_VOLUME = 0.42;
const FADE_MS = 1600;

export function isLocalMusic(src) {
  return typeof src === 'string' && LOCAL_MUSIC.test(src) && !src.includes('..');
}

function syncButton(button, muted) {
  button.setAttribute('aria-pressed', String(muted));
  button.setAttribute('aria-label', muted ? '播放背景音乐' : '静音背景音乐');
  button.setAttribute('title', muted ? '播放音乐' : '静音');
}

/* 一旦进了圣诞树阶段（body.going-tree），贺卡音乐就不许再响 ——
 * 这是唯一的判定口，enter.js / autoplay.js / 淡入循环全都问它。 */
function blockedByTree() {
  return document.body.classList.contains('going-tree');
}

function fadeIn(audio) {
  const start = performance.now();
  audio.volume = 0;
  const step = (now) => {
    // 淡入过程中被「进入圣诞树」打断：立刻杀掉，绝不让两段音乐叠在一起
    if (blockedByTree()) { audio.pause(); audio.currentTime = 0; audio.volume = 0; return; }
    // Frame timestamps can predate `start`; a negative volume would throw.
    const t = Math.min(1, Math.max(0, (now - start) / FADE_MS));
    audio.volume = TARGET_VOLUME * t;
    if (t < 1 && !audio.paused) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/**
 * Wire the <audio> element and mute button. Returns { start, stop }.
 * start() 可以反复调用：被自动播放策略拦下时不会锁死，之后的手势能补上。
 */
export function createMusic(src, audio, button) {
  const noop = { start() {}, stop() {} };
  if (src === undefined) return noop;
  if (!isLocalMusic(src)) {
    console.warn('card.json music ignored: use a file in ./music/ (mp3, m4a, ogg, wav)');
    return noop;
  }

  let muted = false;
  let resumeOnShow = false;

  const play = () => {
    if (muted || blockedByTree()) return;
    audio.play().then(() => fadeIn(audio)).catch(() => {
      // 被自动播放策略拦下：保持暂停状态，等下一次用户手势再试
      resumeOnShow = false;
    });
  };

  audio.src = src;
  audio.loop = true;
  audio.preload = 'auto';
  button.hidden = false;
  syncButton(button, muted);

  button.addEventListener('click', () => {
    muted = !muted;
    syncButton(button, muted);
    if (muted) {
      audio.pause();
    } else {
      play();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      resumeOnShow = !audio.paused;
      audio.pause();
    } else if (resumeOnShow && !muted && !blockedByTree()) {
      play();
    }
  });

  return {
    start() {
      if (muted || blockedByTree() || !audio.paused) return;
      play();
    },
    stop() {
      audio.pause();
      audio.currentTime = 0;
      audio.volume = 0;
    },
  };
}
