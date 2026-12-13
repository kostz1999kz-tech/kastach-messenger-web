// Вход и регистрация — та же схема, что в Android-версии: email + пароль, ник резервируется в usernames/{ник}.
import { auth, db, A, F } from "./fb.js";
import { UsernameTakenError, NICK_RE } from "./util.js";

const { doc, runTransaction, serverTimestamp } = F;

let registering = false;
let rawUid; // undefined — Firebase ещё не сообщил состояние; null — не вошли
const listeners = new Set();

/** uid текущего пользователя; во время регистрации (пока не создан профиль) — null. */
function emitSession() {
  const uid = registering ? null : rawUid ?? null;
  listeners.forEach((cb) => cb(uid));
}

A.onAuthStateChanged(auth, (user) => {
  rawUid = user ? user.uid : null;
  emitSession();
});

export function onSession(cb) {
  listeners.add(cb);
  if (rawUid !== undefined) cb(registering ? null : rawUid);
  return () => listeners.delete(cb);
}

export async function login(email, password) {
  await A.signInWithEmailAndPassword(auth, email.trim(), password);
}

export async function register(email, password, username, displayName) {
  const nick = username.trim().toLowerCase();
  const name = displayName.trim();
  if (!name) throw Object.assign(new Error("name"), { userMessage: "Введите отображаемое имя" });
  if (name.length > 40) throw Object.assign(new Error("name"), { userMessage: "Имя не длиннее 40 символов" });
  if (!NICK_RE.test(nick)) throw Object.assign(new Error("nick"), { userMessage: "Ник: 3–20 символов, латиница, цифры и «_», первая — буква" });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) throw Object.assign(new Error("email"), { userMessage: "Некорректный email" });
  if (password.length < 6) throw Object.assign(new Error("pass"), { userMessage: "Пароль — минимум 6 символов" });

  registering = true;
  try {
    const cred = await A.createUserWithEmailAndPassword(auth, email.trim(), password);
    const user = cred.user;
    try {
      const nickRef = doc(db, "usernames", nick);
      const userRef = doc(db, "users", user.uid);
      const ok = await runTransaction(db, async (tx) => {
        if ((await tx.get(nickRef)).exists()) return false;
        tx.set(nickRef, { uid: user.uid });
        tx.set(userRef, { uid: user.uid, username: nick, displayName: name, createdAt: serverTimestamp() });
        return true;
      });
      if (!ok) throw new UsernameTakenError();
    } catch (e) {
      // Ник занят или ошибка — откатываем созданный аккаунт.
      try { await A.deleteUser(user); } catch (_) {}
      await A.signOut(auth);
      throw e;
    }
  } finally {
    registering = false;
    emitSession(); // сообщаем приложению, что регистрация закончилась и профиль уже создан
  }
}

export async function signOut() {
  await A.signOut(auth);
}
