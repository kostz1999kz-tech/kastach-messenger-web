// Общие элементы интерфейса: иконки, модальные окна, подтверждение, выбор участников.
import { h, clear, debounce, avatarEl, errMsg } from "./util.js";
import { searchUsers } from "./users.js";
import { MAX_GROUP_MEMBERS } from "./config.js";

const NS = "http://www.w3.org/2000/svg";

const PATHS = {
  call: "M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z",
  callEnd: "M12 9c-1.6 0-3.15.25-4.6.72v3.1c0 .39-.23.74-.56.9-.98.49-1.87 1.12-2.66 1.85-.18.18-.43.28-.7.28-.28 0-.53-.11-.71-.29L.29 13.08c-.18-.17-.29-.42-.29-.7 0-.28.11-.53.29-.71C3.34 8.78 7.46 7 12 7s8.66 1.78 11.71 4.67c.18.18.29.43.29.71 0 .28-.11.53-.29.71l-2.48 2.48c-.18.18-.43.29-.71.29-.27 0-.52-.11-.7-.28-.79-.74-1.69-1.36-2.67-1.85-.33-.16-.56-.5-.56-.9v-3.1C15.15 9.25 13.6 9 12 9z",
  attach: "M16.5 6v11.5c0 2.21-1.79 4-4 4s-4-1.79-4-4V5c0-1.38 1.12-2.5 2.5-2.5s2.5 1.12 2.5 2.5v10.5c0 .55-.45 1-1 1s-1-.45-1-1V6H10v9.5c0 1.38 1.12 2.5 2.5 2.5s2.5-1.12 2.5-2.5V5c0-2.21-1.79-4-4-4S7 2.79 7 5v12.5c0 3.04 2.46 5.5 5.5 5.5s5.5-2.46 5.5-5.5V6h-1.5z",
  send: "M2.01 21L23 12 2.01 3 2 10l15 2-15 2z",
  settings: "M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z",
  groupAdd: "M8 10H5V7H3v3H0v2h3v3h2v-3h3v-2zm10 1c1.66 0 2.99-1.34 2.99-3S19.66 5 18 5c-.32 0-.63.05-.91.14.57.81.9 1.79.9 2.86s-.34 2.04-.9 2.86c.28.09.59.14.91.14zm-5 0c1.66 0 2.99-1.34 2.99-3S14.66 5 13 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm6.62 2.16c.83.73 1.38 1.66 1.38 2.84v2h3v-2c0-1.54-2.37-2.49-4.38-2.84zM13 13c-2 0-6 1-6 3v2h12v-2c0-2-4-3-6-3z",
  personAdd: "M15 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm-9-2V7H4v3H1v2h3v3h2v-3h3v-2H6zm9 4c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z",
  close: "M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z",
  back: "M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z",
  mic: "M12 14c1.66 0 2.99-1.34 2.99-3L15 5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3zm5.3-3c0 3-2.54 5.1-5.3 5.1S6.7 14 6.7 11H5c0 3.41 2.72 6.23 6 6.72V21h2v-3.28c3.28-.48 6-3.3 6-6.72h-1.7z",
  micOff: "M19 11h-1.7c0 .74-.16 1.43-.43 2.05l1.23 1.23c.56-.98.9-2.09.9-3.28zm-4.02.17c0-.06.02-.11.02-.17V5c0-1.66-1.34-3-3-3S9 3.34 9 5v.18l5.98 5.99zM4.27 3L3 4.27l6.01 6.01V11c0 1.66 1.33 3 2.99 3 .22 0 .44-.03.65-.08l1.66 1.66c-.71.33-1.5.52-2.31.52-2.76 0-5.3-2.1-5.3-5.1H5c0 3.41 2.72 6.23 6 6.72V21h2v-3.28c.91-.13 1.77-.45 2.54-.9L19.73 21 21 19.73 4.27 3z",
  download: "M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z",
  file: "M14 2H6c-1.1 0-1.99.9-1.99 2L4 20c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z",
  edit: "M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z",
  trash: "M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z",
  info: "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z",
  logout: "M17 7l-1.41 1.41L18.17 11H8v2h10.17l-2.58 2.58L17 17l5-5zM4 5h8V3H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h8v-2H4V5z",
  search: "M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z",
  refresh: "M17.65 6.35C16.2 4.9 14.21 4 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08c-.82 2.33-3.04 4-5.65 4-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z",
};

export function icon(name, size = 22) {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", size);
  svg.setAttribute("height", size);
  svg.setAttribute("fill", "currentColor");
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(NS, "path");
  p.setAttribute("d", PATHS[name] || "");
  svg.append(p);
  return svg;
}

export function iconButton(name, title, onclick, cls = "") {
  return h("button", { class: `icon-btn ${cls}`.trim(), type: "button", title, "aria-label": title, onclick }, icon(name));
}

// ----------------------------------------------------------------- модальные окна

/** modal({title, body, buttons:[{label, kind, onClick(close), disabled}], wide}) → { el, body, close } */
export function modal({ title, body, buttons = [], wide = false, onClose } = {}) {
  let closed = false;
  const backdrop = h("div", { class: "modal-backdrop" });
  const bodyEl = h("div", { class: "modal-body" }, body);
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKey);
    backdrop.remove();
    onClose?.();
  };
  const onKey = (e) => {
    if (e.key === "Escape") close();
  };
  const footer = buttons.length
    ? h(
        "div",
        { class: "modal-footer" },
        buttons.map((b) =>
          h(
            "button",
            {
              type: "button",
              class: `btn ${b.kind || "ghost"}`,
              disabled: !!b.disabled,
              onclick: () => (b.onClick ? b.onClick(close) : close()),
            },
            b.label
          )
        )
      )
    : null;
  const box = h(
    "div",
    { class: wide ? "modal wide" : "modal", role: "dialog", "aria-modal": "true", "aria-label": title || "" },
    title
      ? h("div", { class: "modal-head" }, h("h2", null, title), iconButton("close", "Закрыть", close))
      : null,
    bodyEl,
    footer
  );
  backdrop.append(box);
  backdrop.addEventListener("mousedown", (e) => {
    if (e.target === backdrop) close();
  });
  document.addEventListener("keydown", onKey);
  document.body.append(backdrop);
  return { el: box, body: bodyEl, close, footer };
}

/** Подтверждение действия → Promise<boolean>. */
export function confirmDialog(title, text, okLabel = "Да", danger = false) {
  return new Promise((resolve) => {
    let answered = false;
    const answer = (v, close) => {
      answered = true;
      resolve(v);
      close();
    };
    modal({
      title,
      body: h("p", { class: "confirm-text" }, text),
      buttons: [
        { label: "Отмена", kind: "ghost", onClick: (close) => answer(false, close) },
        { label: okLabel, kind: danger ? "danger" : "primary", onClick: (close) => answer(true, close) },
      ],
      onClose: () => {
        if (!answered) resolve(false);
      },
    });
  });
}

// ----------------------------------------------------------------- выбор участников

/**
 * Поиск по нику + «чипы» выбранных. Возвращает { el, selected: Map(uid → user), setLimit(n) }.
 * excluded() — функция, возвращающая множество uid, которых показывать не надо.
 */
export function memberPicker({ myUid, excluded = () => new Set(), limit = MAX_GROUP_MEMBERS - 1, onChange = () => {} }) {
  const selected = new Map();
  let maxCount = limit;
  const chips = h("div", { class: "chips" });
  const results = h("div", { class: "picker-results" }, h("p", { class: "hint" }, "Введите ник человека, которого хотите добавить"));
  const error = h("div", { class: "form-error", role: "alert" });
  let seq = 0;

  function drawChips() {
    clear(chips);
    for (const u of selected.values()) {
      chips.append(
        h(
          "button",
          { type: "button", class: "chip", title: "Убрать", onclick: () => toggle(u) },
          avatarEl(u, 22),
          h("span", null, u.displayName || u.username),
          icon("close", 14)
        )
      );
    }
  }

  function toggle(u) {
    error.textContent = "";
    if (selected.has(u.uid)) selected.delete(u.uid);
    else if (selected.size >= maxCount) {
      error.textContent = `Максимум ${MAX_GROUP_MEMBERS} участников в группе`;
      return;
    } else selected.set(u.uid, u);
    drawChips();
    onChange(selected);
    renderResults();
  }

  let lastFound = [];
  function renderResults() {
    clear(results);
    if (!lastFound.length) return;
    for (const u of lastFound) {
      const cb = h("input", { type: "checkbox", checked: selected.has(u.uid), tabIndex: -1 });
      results.append(
        h(
          "label",
          { class: "user-row selectable" },
          avatarEl(u, 40),
          h("div", { class: "user-row-text" }, h("div", { class: "user-row-name" }, u.displayName || u.username), h("div", { class: "user-row-sub" }, `@${u.username}`)),
          cb
        )
      );
      results.lastChild.addEventListener("click", (e) => {
        e.preventDefault();
        toggle(u);
      });
    }
  }

  const doSearch = debounce(async (text) => {
    const my = ++seq;
    const q = text.trim().replace(/^@/, "");
    if (!q) {
      lastFound = [];
      clear(results).append(h("p", { class: "hint" }, "Введите ник человека, которого хотите добавить"));
      return;
    }
    try {
      const ex = excluded();
      const found = (await searchUsers(q, myUid)).filter((u) => !ex.has(u.uid));
      if (my !== seq) return;
      lastFound = found;
      if (!found.length) clear(results).append(h("p", { class: "hint" }, "Никого не нашли"));
      else renderResults();
    } catch (e) {
      if (my === seq) clear(results).append(h("p", { class: "form-error" }, errMsg(e)));
    }
  }, 300);

  const input = h("input", {
    class: "input",
    type: "search",
    placeholder: "Найти по нику",
    autocomplete: "off",
    autocapitalize: "off",
    spellcheck: false,
    oninput: (e) => {
      e.target.value = e.target.value.toLowerCase().replace(/[^a-z0-9_@]/g, "").slice(0, 21);
      doSearch(e.target.value);
    },
  });

  const el = h("div", { class: "picker" }, input, chips, error, results);
  return {
    el,
    selected,
    focus: () => input.focus(),
    setLimit: (n) => (maxCount = n),
  };
}
