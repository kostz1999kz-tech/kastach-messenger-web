// Экран входа и регистрации.
import { h } from "./util.js";
import { errMsg } from "./util.js";
import { login, register } from "./auth.js";

export function renderAuth(root) {
  let mode = "login";
  const error = h("div", { class: "form-error", role: "alert" });
  const email = h("input", { class: "input", type: "email", placeholder: "Email", autocomplete: "email", required: true });
  const password = h("input", { class: "input", type: "password", placeholder: "Пароль (минимум 6 символов)", autocomplete: "current-password", required: true });
  const nick = h("input", { class: "input", type: "text", placeholder: "Ник (латиница, цифры, «_»)", autocomplete: "username", autocapitalize: "off", spellcheck: false });
  const name = h("input", { class: "input", type: "text", placeholder: "Имя, которое увидят другие", maxLength: 40 });
  const submit = h("button", { class: "btn primary wide-btn", type: "submit" }, "Войти");
  const tabLogin = h("button", { type: "button", class: "tab active", onclick: () => setMode("login") }, "Вход");
  const tabReg = h("button", { type: "button", class: "tab", onclick: () => setMode("register") }, "Регистрация");
  const regOnly = [nick, name];

  nick.addEventListener("input", () => {
    nick.value = nick.value.toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 20);
  });

  function setMode(m) {
    mode = m;
    tabLogin.classList.toggle("active", m === "login");
    tabReg.classList.toggle("active", m === "register");
    regOnly.forEach((f) => (f.hidden = m === "login"));
    submit.textContent = m === "login" ? "Войти" : "Создать аккаунт";
    password.autocomplete = m === "login" ? "current-password" : "new-password";
    error.textContent = "";
  }

  const form = h(
    "form",
    {
      class: "auth-form",
      novalidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        error.textContent = "";
        submit.disabled = true;
        try {
          if (mode === "login") await login(email.value, password.value);
          else await register(email.value, password.value, nick.value, name.value);
        } catch (err) {
          error.textContent = errMsg(err);
        } finally {
          submit.disabled = false;
        }
      },
    },
    email,
    nick,
    name,
    password,
    error,
    submit
  );
  setMode("login");

  root.replaceChildren(
    h(
      "div",
      { class: "auth-screen" },
      h(
        "div",
        { class: "auth-card" },
        h("div", { class: "logo" }, "K"),
        h("h1", null, "Kastach Messenger"),
        h("p", { class: "auth-sub" }, "Сообщения, файлы и звонки"),
        h("div", { class: "tabs" }, tabLogin, tabReg),
        form
      )
    )
  );
  email.focus();
}
