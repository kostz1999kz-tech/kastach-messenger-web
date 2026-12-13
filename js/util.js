// Общие помощники: создание DOM без innerHTML (защита от XSS), форматирование, ошибки, всплывающие сообщения.

/** h('div', {class:'x', onclick: fn}, 'текст', child) — безопасное создание элементов. */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "for") el.htmlFor = v;
    else if (k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function $(sel, root = document) {
  return root.querySelector(sel);
}

// ----------------------------------------------------------------- аватары

const AVATAR_COLORS = ["#7C4DFF", "#E040A0", "#00A6A6", "#E8863A", "#3D8BFD", "#4CAF50", "#C2477F", "#8A6DF1"];

function hashColor(s) {
  let n = 0;
  for (const ch of String(s)) n = (n * 31 + ch.codePointAt(0)) >>> 0;
  return AVATAR_COLORS[n % AVATAR_COLORS.length];
}

/** Аватар: фото из профиля (base64 JPEG) или цветной кружок с буквой. */
export function avatarEl(user, size = 44, nameOverride = null) {
  const name = nameOverride ?? user?.displayName ?? user?.username ?? "?";
  const el = h("div", {
    class: "avatar",
    style: { width: size + "px", height: size + "px", fontSize: Math.round(size * 0.42) + "px" },
    "aria-hidden": "true",
  });
  if (user?.avatar) {
    el.style.backgroundImage = `url("data:image/jpeg;base64,${user.avatar}")`;
    el.classList.add("avatar-photo");
  } else {
    el.style.background = hashColor(user?.uid ?? name);
    el.textContent = [...name.trim()][0]?.toUpperCase() ?? "?";
  }
  return el;
}

/** Аватар группы: буква названия на цветном фоне. */
export function groupAvatarEl(group, size = 44) {
  const el = h("div", {
    class: "avatar",
    style: {
      width: size + "px",
      height: size + "px",
      fontSize: Math.round(size * 0.42) + "px",
      background: hashColor(group?.id ?? group?.name ?? "g"),
    },
    "aria-hidden": "true",
  });
  el.textContent = [...(group?.name ?? "?").trim()][0]?.toUpperCase() ?? "?";
  return el;
}

// ----------------------------------------------------------------- время и размеры

const pad = (n) => String(n).padStart(2, "0");

export function fmtClock(d) {
  return d ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : "";
}

const MONTHS = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];

/** Время в списке чатов: сегодня — часы, в этом году — «12 дек», раньше — дата. */
export function fmtChatTime(d) {
  if (!d) return "";
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return fmtClock(d);
  if (d.getFullYear() === now.getFullYear()) return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${String(d.getFullYear()).slice(2)}`;
}

/** Заголовок-разделитель дня в переписке. */
export function fmtDay(d) {
  const now = new Date();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return "Сегодня";
  if (d.toDateString() === yesterday.toDateString()) return "Вчера";
  const base = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return d.getFullYear() === now.getFullYear() ? base : `${base} ${d.getFullYear()}`;
}

export function fmtSize(bytes) {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

export function fmtTimer(sec) {
  return `${pad(Math.floor(sec / 60))}:${pad(sec % 60)}`;
}

export function membersLabel(n) {
  const m100 = n % 100;
  const m10 = n % 10;
  let word = "участников";
  if (m100 < 11 || m100 > 14) {
    if (m10 === 1) word = "участник";
    else if (m10 >= 2 && m10 <= 4) word = "участника";
  }
  return `${n} ${word}`;
}

// ----------------------------------------------------------------- ошибки

export class UsernameTakenError extends Error {
  constructor() {
    super("Этот ник уже занят");
    this.name = "UsernameTakenError";
  }
}

/** Превращает ошибку Firebase/сети в понятное сообщение (как в Android-версии). */
export function errMsg(e) {
  if (!e) return "Что-то пошло не так";
  if (e.name === "UsernameTakenError") return "Этот ник уже занят";
  const code = e.code || "";
  switch (code) {
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/invalid-email":
      return "Неверный email или пароль";
    case "auth/user-not-found":
    case "auth/user-disabled":
      return "Пользователь не найден или отключён";
    case "auth/email-already-in-use":
      return "Этот email уже зарегистрирован";
    case "auth/weak-password":
      return "Слишком простой пароль (минимум 6 символов)";
    case "auth/network-request-failed":
      return "Нет подключения к интернету";
    case "auth/too-many-requests":
      return "Слишком много попыток. Попробуйте позже";
    case "auth/unauthorized-domain":
      return "Этот адрес сайта не разрешён в Firebase (Authentication → Settings → Authorized domains)";
    case "permission-denied":
      return "Недостаточно прав для этого действия";
    case "unavailable":
      return "Сервер недоступен. Проверьте интернет";
  }
  if (e.userMessage) return e.userMessage;
  return `Что-то пошло не так: ${e.message || code || e}`;
}

// ----------------------------------------------------------------- всплывающие сообщения

let toastHost;

export function toast(text, ms = 3500) {
  if (!toastHost) {
    toastHost = h("div", { class: "toasts", role: "status", "aria-live": "polite" });
    document.body.append(toastHost);
  }
  const t = h("div", { class: "toast" }, text);
  toastHost.append(t);
  setTimeout(() => {
    t.classList.add("toast-out");
    setTimeout(() => t.remove(), 300);
  }, ms);
}

// ----------------------------------------------------------------- прочее

export function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

/** Текст сообщения с кликабельными ссылками (без innerHTML). */
export function linkify(text) {
  const out = [];
  const re = /(https?:\/\/[^\s<]+)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    let url = m[0];
    let tail = "";
    const trim = url.match(/[.,;:!?)\]]+$/);
    if (trim) {
      tail = trim[0];
      url = url.slice(0, -tail.length);
    }
    out.push(h("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, url));
    if (tail) out.push(tail);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function isImageFile(name, mime) {
  const ext = (name.split(".").pop() || "").toLowerCase();
  const byMime = !!mime && mime.startsWith("image/") && mime !== "image/svg+xml";
  return byMime || ["jpg", "jpeg", "png", "webp", "gif", "bmp"].includes(ext);
}

export const NICK_RE = /^[a-z][a-z0-9_]{2,19}$/;
