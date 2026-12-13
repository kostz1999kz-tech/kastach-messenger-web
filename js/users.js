// Пользователи: подписка на профили (с кэшем), поиск по нику, профиль.
import { db, F } from "./fb.js";
import { emit } from "./bus.js";
import { UsernameTakenError, NICK_RE } from "./util.js";

const { doc, collection, onSnapshot, query, where, orderBy, limit, getDocs, updateDoc, runTransaction } = F;

const cache = new Map(); // uid -> user | null (загружается)
const started = new Set();

function toUser(snap) {
  if (!snap.exists()) return null;
  const d = snap.data();
  return { uid: snap.id, username: d.username || "", displayName: d.displayName || "", avatar: d.avatar || null };
}

/** Начинает следить за профилем (один раз на uid; обновления приходят через bus 'users'). */
export function watchUser(uid) {
  if (!uid || started.has(uid)) return;
  started.add(uid);
  onSnapshot(
    doc(db, "users", uid),
    (snap) => {
      cache.set(uid, toUser(snap));
      emit("users", uid);
    },
    () => {}
  );
}

export function getUser(uid) {
  return cache.get(uid) || null;
}

export function userName(uid) {
  const u = cache.get(uid);
  return u ? u.displayName || u.username : "…";
}

/** Поиск по началу ника (без учёта регистра и «@»). Себя не показываем. */
export async function searchUsers(text, myUid) {
  const q = text.trim().replace(/^@/, "").toLowerCase();
  if (!q) return [];
  const snap = await getDocs(
    query(collection(db, "users"), where("username", ">=", q), where("username", "<=", q + "\uf8ff"), orderBy("username"), limit(20))
  );
  const list = snap.docs.map(toUser).filter((u) => u && u.uid !== myUid);
  list.forEach((u) => cache.set(u.uid, u));
  return list;
}

export async function updateDisplayName(uid, name) {
  await updateDoc(doc(db, "users", uid), { displayName: name.trim() });
}

export async function updateAvatar(uid, b64) {
  await updateDoc(doc(db, "users", uid), { avatar: b64 });
}

/** Смена ника: атомарно освобождаем старый, занимаем новый и обновляем профиль. */
export async function changeUsername(uid, oldNick, newNickRaw) {
  const newNick = newNickRaw.trim().toLowerCase();
  if (newNick === oldNick) return;
  if (!NICK_RE.test(newNick)) throw Object.assign(new Error("bad nick"), { userMessage: "Ник: 3–20 символов, латиница, цифры и «_», первая — буква" });
  const newRef = doc(db, "usernames", newNick);
  const oldRef = doc(db, "usernames", oldNick);
  const userRef = doc(db, "users", uid);
  const ok = await runTransaction(db, async (tx) => {
    if ((await tx.get(newRef)).exists()) return false;
    tx.delete(oldRef);
    tx.set(newRef, { uid });
    tx.update(userRef, { username: newNick });
    return true;
  });
  if (!ok) throw new UsernameTakenError();
}

/** Квадратная обрезка по центру, 256×256, JPEG 80% → base64 без префикса (как в Android-версии). */
export async function encodeAvatar(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const side = Math.min(bmp.width, bmp.height);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, 256, 256);
  bmp.close?.();
  const blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.8));
  if (!blob) throw new Error("Не удалось обработать изображение");
  const dataUrl = await new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });
  return String(dataUrl).split(",")[1];
}
