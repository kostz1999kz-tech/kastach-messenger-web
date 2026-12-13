// Точка входа. Если конфиг Firebase ещё не заполнен — показываем подсказку, иначе запускаем приложение.
import { configured } from "./config.js";

const root = document.getElementById("root");

if (!configured) {
  const wrap = document.createElement("div");
  wrap.className = "auth-screen";
  const card = document.createElement("div");
  card.className = "auth-card setup";
  const title = document.createElement("h1");
  title.textContent = "Нужна настройка Firebase";
  const p1 = document.createElement("p");
  p1.textContent = "Откройте файл js/config.js и вставьте туда firebaseConfig веб-приложения: Firebase Console → ⚙ Project settings → General → Your apps → Add app (</>).";
  const p2 = document.createElement("p");
  p2.className = "muted";
  p2.textContent = "Подробная инструкция — в файле README-WEB.md.";
  card.append(title, p1, p2);
  wrap.append(card);
  root.replaceChildren(wrap);
} else {
  import("./main.js")
    .then((m) => m.start(root))
    .catch((e) => {
      console.error(e);
      root.textContent = "Не удалось запустить приложение: " + (e && e.message ? e.message : e);
    });
}
