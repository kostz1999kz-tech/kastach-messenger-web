// Инициализация Firebase (modular SDK с CDN, без сборки).
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import * as A from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import * as F from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { firebaseConfig } from "./config.js";

export const app = initializeApp(firebaseConfig);
export const auth = A.getAuth(app);

let database;
try {
  // Локальный кэш: быстрый старт и работа при кратком обрыве связи (в том числе в нескольких вкладках).
  database = F.initializeFirestore(app, {
    localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }),
  });
} catch (e) {
  database = F.getFirestore(app);
}
export const db = database;

export { A, F };
