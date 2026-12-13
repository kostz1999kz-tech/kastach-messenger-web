// Отправка и получение файлов до 10 МБ через Google Apps Script (тот же сервер и протокол, что в Android-версии).
//
// Отправка: документ files/{id} (pending) → загрузка на сервер → files/{id}.status = ready → сообщение.
// Получатель видит файл только после последнего шага. Доступ к скачиванию определяют правила Firestore:
// скрипт читает files/{id} с токеном пользователя.
import { db, auth, F } from "./fb.js";
import { SCRIPT_URL, MAX_FILE_BYTES, AUTO_IMAGE_MAX_BYTES, RETENTION_DAYS } from "./config.js";
import * as chats from "./chats.js";
import * as groups from "./groups.js";
import { emit } from "./bus.js";
import { fileCache } from "./filecache.js";
import { isImageFile, errMsg } from "./util.js";

const { doc, collection, setDoc, updateDoc, deleteDoc, serverTimestamp, Timestamp } = F;

export const isConfigured = () => !!SCRIPT_URL;

/** Исходящие, которые ещё не стали сообщениями. fileId → { fileId, key, name, size, stage, progress, error, canRetry, startedAt } */
export const uploads = new Map();
/** Скачивания: fileId → { state: 'running' | 'failed' | 'done', progress, error } */
export const downloads = new Map();

const blobUrls = new Map(); // fileId → object URL (на время сессии)
const pending = new Map(); // fileId → { target, file, mime, name, steps..., xhr }
const MESSAGES = {
  auth: "Нужно заново войти в аккаунт",
  forbidden: "Нет доступа к файлу",
  not_found: "Файл удалён с сервера (срок хранения истёк)",
  too_large: "Файл больше 10 МБ",
  quota: "На сервере закончилось место. Сообщите владельцу приложения",
  rate: "Слишком много файлов за час. Попробуйте позже",
  bad_request: "Сервер отклонил запрос",
  config: "Файловый сервер недоступен. Проверьте публикацию скрипта (доступ «Все»)",
};

class FileError extends Error {
  constructor(code, message) {
    super(message || MESSAGES[code] || "Ошибка файлового сервера");
    this.code = code;
    this.userMessage = this.message;
  }
}

const NO_RETRY = new Set(["too_large", "forbidden", "quota"]);

export function targetKey(t) {
  return t.kind === "direct" ? `d:${chats.chatId(t.myUid, t.otherUid)}` : `g:${t.gid}`;
}

export function uploadsFor(key) {
  return [...uploads.values()].filter((u) => u.key === key).sort((a, b) => a.startedAt - b.startedAt);
}

function setUpload(fileId, patch) {
  const cur = uploads.get(fileId);
  if (!cur) return;
  uploads.set(fileId, { ...cur, ...patch });
  emit("files", fileId);
}

function removeUpload(fileId) {
  uploads.delete(fileId);
  emit("files", fileId);
}

function setDownload(fileId, value) {
  if (value) downloads.set(fileId, value);
  else downloads.delete(fileId);
  emit("files", fileId);
}

async function idToken() {
  const u = auth.currentUser;
  if (!u) throw new FileError("auth");
  return u.getIdToken();
}

function safeName(raw) {
  const cleaned = String(raw || "")
    .split(/[\\/]/)
    .pop()
    .replace(/[\u0000-\u001f<>:"|?*]/g, "")
    .trim()
    .slice(0, 120);
  return cleaned || "file";
}

// ===================================================================== отправка

export function sendFile(target, file) {
  const fileId = doc(collection(db, "files")).id;
  const name = safeName(file.name);
  const key = targetKey(target);
  const item = { fileId, key, name, size: file.size, stage: "uploading", progress: 0, error: null, canRetry: true, startedAt: Date.now() };
  uploads.set(fileId, item);
  emit("files", fileId);

  if (file.size > MAX_FILE_BYTES) {
    setUpload(fileId, { stage: "failed", error: MESSAGES.too_large, canRetry: false });
    pending.set(fileId, { target, file, name, mime: file.type, done: {} });
    return fileId;
  }
  if (file.size === 0) {
    setUpload(fileId, { stage: "failed", error: "Файл пустой", canRetry: false });
    pending.set(fileId, { target, file, name, mime: file.type, done: {} });
    return fileId;
  }
  pending.set(fileId, { target, file, name, mime: file.type || "application/octet-stream", done: {} });
  run(fileId);
  return fileId;
}

export function retry(fileId) {
  const p = pending.get(fileId);
  const u = uploads.get(fileId);
  if (!p || !u || u.stage !== "failed" || !u.canRetry) return;
  setUpload(fileId, { stage: "uploading", error: null, progress: 0 });
  run(fileId);
}

/** Отмена или закрытие «неудавшейся» отправки. */
export function dismiss(fileId) {
  const p = pending.get(fileId);
  p?.xhr?.abort();
  pending.delete(fileId);
  removeUpload(fileId);
  if (p?.done?.meta && !p.done.sent) deleteDoc(doc(db, "files", fileId)).catch(() => {});
}

async function run(fileId) {
  const p = pending.get(fileId);
  if (!p) return;
  try {
    if (!p.done.meta) {
      await createMeta(fileId, p);
      p.done.meta = true;
    }
    if (!p.done.uploaded) {
      setUpload(fileId, { stage: "uploading" });
      await upload(fileId, p);
      p.done.uploaded = true;
    }
    if (!p.done.ready) {
      await updateDoc(doc(db, "files", fileId), { status: "ready" });
      p.done.ready = true;
    }
    if (!p.done.sent) {
      setUpload(fileId, { stage: "sending", progress: 1 });
      await sendMessage(fileId, p);
      p.done.sent = true;
    }
    // Файл остаётся у отправителя в кэше — чтобы не скачивать его заново.
    await fileCache.put(fileId, p.file, { name: p.name, mime: p.mime });
    pending.delete(fileId);
    removeUpload(fileId);
  } catch (e) {
    if (!pending.has(fileId)) return; // отменено пользователем
    const code = e instanceof FileError ? e.code : "";
    setUpload(fileId, { stage: "failed", error: e instanceof FileError ? e.message : errMsg(e), canRetry: !NO_RETRY.has(code) });
  }
}

async function createMeta(fileId, p) {
  const t = p.target;
  const data = {
    senderId: t.myUid,
    name: p.name,
    size: p.file.size,
    mime: p.mime,
    status: "pending",
    createdAt: serverTimestamp(),
    expiresAt: Timestamp.fromDate(new Date(Date.now() + RETENTION_DAYS * 86400000)),
  };
  if (t.kind === "direct") {
    data.kind = "direct";
    data.members = [t.myUid, t.otherUid];
  } else {
    data.kind = "group";
    data.groupId = t.gid;
  }
  await setDoc(doc(db, "files", fileId), data);
}

async function sendMessage(fileId, p) {
  const extra = { fileId, fileName: p.name, fileSize: p.file.size, fileMime: p.mime };
  const text = `\uD83D\uDCCE ${p.name}`;
  const t = p.target;
  if (t.kind === "direct") await chats.sendMessage(t.myUid, t.otherUid, text, extra);
  else await groups.sendMessage(t.gid, t.myUid, t.myName, t.members, text, extra);
}

function readBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] || "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

/** Загрузка одним POST (простой запрос text/plain — без предварительного CORS-запроса), с прогрессом. */
async function upload(fileId, p) {
  const token = await idToken();
  const b64 = await readBase64(p.file);
  const body = new Blob([
    `{"action":"upload","idToken":"${token}","fileId":"${fileId}","data":"`,
    b64,
    `"}`,
  ]);
  const json = await new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    p.xhr = xhr;
    let last = -1;
    xhr.open("POST", SCRIPT_URL);
    xhr.setRequestHeader("Content-Type", "text/plain;charset=utf-8");
    xhr.timeout = 180000;
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      const pct = Math.floor((e.loaded * 100) / e.total);
      if (pct !== last) {
        last = pct;
        setUpload(fileId, { progress: e.loaded / e.total });
      }
    };
    xhr.onload = () => {
      try {
        resolve(JSON.parse(xhr.responseText));
      } catch (e) {
        reject(new FileError("config"));
      }
    };
    xhr.onerror = () => reject(new FileError("net", "Ошибка сети. Проверьте подключение"));
    xhr.ontimeout = () => reject(new FileError("net", "Сервер не ответил вовремя. Повторите отправку"));
    xhr.onabort = () => reject(new FileError("abort", "Отменено"));
    xhr.send(body);
  });
  p.xhr = null;
  if (!json.ok) throw new FileError(json.error || "server");
}

// ===================================================================== скачивание

class Semaphore {
  constructor(n) {
    this.n = n;
    this.q = [];
  }
  async acquire() {
    if (this.n > 0) {
      this.n--;
      return;
    }
    await new Promise((r) => this.q.push(r));
  }
  release() {
    const next = this.q.shift();
    if (next) next();
    else this.n++;
  }
}

const slots = new Semaphore(3); // превью картинок не должны заваливать скрипт запросами
const aborters = new Map();

function b64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function fetchChunk(fileId, offset, signal) {
  for (let attempt = 1; ; attempt++) {
    try {
      const resp = await fetch(SCRIPT_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ action: "download", idToken: await idToken(), fileId, offset }),
        signal,
      });
      let json;
      try {
        json = await resp.json();
      } catch (e) {
        throw new FileError("config");
      }
      if (!json.ok) throw new FileError(json.error || "server");
      return json;
    } catch (e) {
      if (e.name === "AbortError") throw e;
      const retriable = !(e instanceof FileError) || e.code === "server";
      if (!retriable || attempt >= 3) {
        throw e instanceof FileError ? e : new FileError("net", "Ошибка сети. Проверьте подключение");
      }
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}

export function blobUrlOf(fileId) {
  return blobUrls.get(fileId) || null;
}

function putBlobUrl(fileId, blob) {
  const old = blobUrls.get(fileId);
  if (old) URL.revokeObjectURL(old);
  const url = URL.createObjectURL(blob);
  blobUrls.set(fileId, url);
  return url;
}

/** Если файл уже есть в локальном кэше — готовим его к показу. true — файл доступен локально. */
export async function loadLocal(fileId) {
  if (blobUrls.has(fileId)) return true;
  const rec = await fileCache.get(fileId);
  if (!rec) return false;
  putBlobUrl(fileId, rec.blob);
  emit("files", fileId);
  return true;
}

export function download(fileId, name, size, mime) {
  if (downloads.get(fileId)?.state === "running" || blobUrls.has(fileId)) return;
  setDownload(fileId, { state: "running", progress: 0 });
  const ctl = new AbortController();
  aborters.set(fileId, ctl);
  (async () => {
    await slots.acquire();
    try {
      const parts = [];
      let offset = 0;
      let total = size || 0;
      for (;;) {
        const json = await fetchChunk(fileId, offset, ctl.signal);
        const bytes = b64ToBytes(json.data || "");
        parts.push(bytes);
        offset += bytes.length;
        total = json.total || total;
        setDownload(fileId, { state: "running", progress: total ? Math.min(1, offset / total) : 0 });
        if (json.done || bytes.length === 0) break;
      }
      const blob = new Blob(parts, { type: mime || "application/octet-stream" });
      await fileCache.put(fileId, blob, { name, mime });
      putBlobUrl(fileId, blob);
      setDownload(fileId, { state: "done", progress: 1 });
    } catch (e) {
      if (e.name === "AbortError") setDownload(fileId, null);
      else setDownload(fileId, { state: "failed", progress: 0, error: e instanceof FileError ? e.message : errMsg(e) });
    } finally {
      aborters.delete(fileId);
      slots.release();
    }
  })();
}

export function cancelDownload(fileId) {
  aborters.get(fileId)?.abort();
}

const localChecks = new Map(); // fileId → Promise: кэш проверяем один раз за сессию

/** Для превью: если картинка небольшая и ещё не скачана — скачиваем один раз (после ошибки заново не пытаемся). */
export async function ensureImage(fileId, name, size, mime) {
  if (!isImageFile(name, mime) || blobUrls.has(fileId)) return;
  if (!localChecks.has(fileId)) localChecks.set(fileId, loadLocal(fileId));
  if (await localChecks.get(fileId)) return;
  if (size > 0 && size <= AUTO_IMAGE_MAX_BYTES && !downloads.has(fileId) && !blobUrls.has(fileId)) {
    download(fileId, name, size, mime);
  }
}

/** Сохранить скачанный файл на диск (обычная загрузка браузером). */
export function saveToDisk(fileId, name) {
  const url = blobUrls.get(fileId);
  if (!url) return;
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
}

/** Удаление сообщения с файлом: убираем документ доступа, и сервер перестаёт отдавать файл. */
export function deleteMeta(fileId) {
  deleteDoc(doc(db, "files", fileId)).catch(() => {});
  fileCache.delete(fileId);
  const url = blobUrls.get(fileId);
  if (url) URL.revokeObjectURL(url);
  blobUrls.delete(fileId);
  downloads.delete(fileId);
  localChecks.delete(fileId);
  emit("files", fileId);
}

fileCache.cleanup(RETENTION_DAYS * 86400000);
