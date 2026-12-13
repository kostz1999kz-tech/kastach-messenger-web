// Звуки без файлов: рингтон звонка и короткий сигнал нового сообщения (WebAudio).
let ctx;

function audio() {
  try {
    ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    return ctx;
  } catch (e) {
    return null;
  }
}

function tone(freq, start, dur, gain = 0.12) {
  const c = audio();
  if (!c) return;
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = "sine";
  osc.frequency.value = freq;
  g.gain.setValueAtTime(0, c.currentTime + start);
  g.gain.linearRampToValueAtTime(gain, c.currentTime + start + 0.02);
  g.gain.linearRampToValueAtTime(0, c.currentTime + start + dur);
  osc.connect(g).connect(c.destination);
  osc.start(c.currentTime + start);
  osc.stop(c.currentTime + start + dur + 0.05);
}

/** Звонок входящего вызова. Возвращает функцию остановки. */
export function startRing() {
  const play = () => {
    tone(440, 0, 0.4);
    tone(480, 0, 0.4);
    tone(440, 0.6, 0.4);
    tone(480, 0.6, 0.4);
  };
  play();
  const t = setInterval(play, 2400);
  return () => clearInterval(t);
}

/** Гудки исходящего вызова. */
export function startRingback() {
  const play = () => tone(425, 0, 1.0, 0.06);
  play();
  const t = setInterval(play, 3000);
  return () => clearInterval(t);
}

export function ping() {
  tone(880, 0, 0.12, 0.08);
  tone(1175, 0.1, 0.16, 0.08);
}
