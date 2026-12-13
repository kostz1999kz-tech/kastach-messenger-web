// Диалоги: профиль и настройки, новый чат, новая группа, информация о группе, просмотр картинки.
import { h, clear, avatarEl, groupAvatarEl, toast, errMsg, membersLabel } from "./util.js";
import { modal, confirmDialog, icon, iconButton, memberPicker } from "./ui.js";
import { auth } from "./fb.js";
import { signOut } from "./auth.js";
import { watchUser, getUser, userName, searchUsers, updateDisplayName, updateAvatar, changeUsername, encodeAvatar } from "./users.js";
import * as groups from "./groups.js";
import { on } from "./bus.js";
import { MAX_GROUP_MEMBERS } from "./config.js";
import { notificationsEnabled, setNotificationsEnabled, notificationPermission, requestNotificationPermission } from "./notify.js";

// ----------------------------------------------------------------- просмотр картинки

export function openImageViewer(url, name, onSave) {
  const img = h("img", { class: "viewer-img", src: url, alt: name });
  const bar = h(
    "div",
    { class: "viewer-bar" },
    h("div", { class: "viewer-name" }, name),
    iconButton("download", "Сохранить", () => onSave?.()),
    iconButton("close", "Закрыть", () => m.close())
  );
  const m = modal({ body: [bar, h("div", { class: "viewer-stage", onclick: (e) => e.target === e.currentTarget && m.close() }, img)] });
  m.el.classList.add("viewer");
}

// ----------------------------------------------------------------- ввод текста

function promptDialog(title, initial, okLabel = "Сохранить", maxLength = 40) {
  return new Promise((resolve) => {
    let answered = false;
    const input = h("input", { class: "input", type: "text", value: initial, maxLength });
    const done = (v, close) => {
      answered = true;
      resolve(v);
      close();
    };
    const m = modal({
      title,
      body: h("form", { onsubmit: (e) => { e.preventDefault(); if (input.value.trim()) done(input.value.trim(), m.close); } }, input),
      buttons: [
        { label: "Отмена", kind: "ghost", onClick: (close) => done(null, close) },
        { label: okLabel, kind: "primary", onClick: (close) => input.value.trim() && done(input.value.trim(), close) },
      ],
      onClose: () => !answered && resolve(null),
    });
    input.focus();
    input.select();
  });
}

// ----------------------------------------------------------------- новый чат

export function openNewChat(ctx) {
  const results = h("div", { class: "picker-results" }, h("p", { class: "hint" }, "Введите ник пользователя"));
  let seq = 0;
  let timer;
  const input = h("input", {
    class: "input",
    type: "search",
    placeholder: "Ник собеседника",
    autocomplete: "off",
    autocapitalize: "off",
    spellcheck: false,
    oninput: (e) => {
      e.target.value = e.target.value.toLowerCase().replace(/[^a-z0-9_@]/g, "").slice(0, 21);
      clearTimeout(timer);
      timer = setTimeout(() => search(e.target.value), 300);
    },
  });
  async function search(text) {
    const my = ++seq;
    if (!text.trim().replace(/^@/, "")) return clear(results).append(h("p", { class: "hint" }, "Введите ник пользователя"));
    try {
      const found = await searchUsers(text, ctx.myUid);
      if (my !== seq) return;
      clear(results);
      if (!found.length) return results.append(h("p", { class: "hint" }, "Никого не нашли"));
      for (const u of found) {
        results.append(
          h(
            "button",
            { class: "user-row selectable", type: "button", onclick: () => { m.close(); ctx.openDirect(u.uid); } },
            avatarEl(u, 40),
            h("div", { class: "user-row-text" }, h("div", { class: "user-row-name" }, u.displayName || u.username), h("div", { class: "user-row-sub" }, `@${u.username}`))
          )
        );
      }
    } catch (e) {
      if (my === seq) clear(results).append(h("p", { class: "form-error" }, errMsg(e)));
    }
  }
  const m = modal({ title: "Новый чат", body: h("div", { class: "picker" }, input, results) });
  input.focus();
}

// ----------------------------------------------------------------- новая группа

export function openNewGroup(ctx) {
  const name = h("input", { class: "input", type: "text", placeholder: "Название группы", maxLength: 40 });
  const picker = memberPicker({ myUid: ctx.myUid, onChange: () => refresh() });
  let busy = false;
  const create = async (close) => {
    const title = name.value.trim();
    if (!title || !picker.selected.size || busy) return;
    busy = true;
    refresh();
    try {
      const id = await groups.createGroup(ctx.myUid, title, [...picker.selected.keys()]);
      close();
      ctx.openGroup(id);
    } catch (e) {
      toast(errMsg(e));
      busy = false;
      refresh();
    }
  };
  const m = modal({
    title: "Новая группа",
    body: h("div", null, name, picker.el),
    wide: true,
    buttons: [
      { label: "Отмена", kind: "ghost" },
      { label: "Создать группу", kind: "primary", disabled: true, onClick: create },
    ],
  });
  const createBtn = m.footer.lastChild;
  function refresh() {
    createBtn.disabled = busy || !name.value.trim() || picker.selected.size === 0;
    createBtn.textContent = busy ? "Создаём…" : `Создать группу (${picker.selected.size + 1})`;
  }
  name.addEventListener("input", refresh);
  name.focus();
}

// ----------------------------------------------------------------- информация о группе

export function openGroupInfo(ctx, gid) {
  let group = null;
  const body = h("div", { class: "group-info" }, h("p", { class: "hint" }, "Загрузка…"));
  let busy = false;

  const run = async (fn) => {
    if (busy) return;
    busy = true;
    try {
      await fn();
    } catch (e) {
      toast(errMsg(e));
    } finally {
      busy = false;
    }
  };

  function render() {
    clear(body);
    if (!group) return body.append(h("p", { class: "hint" }, "Загрузка…"));
    const isOwner = group.ownerId === ctx.myUid;
    const head = h(
      "div",
      { class: "group-head" },
      groupAvatarEl(group, 84),
      h(
        "div",
        { class: "group-title" },
        h("span", null, group.name),
        isOwner ? iconButton("edit", "Переименовать группу", () => run(async () => {
          const next = await promptDialog("Название группы", group.name);
          if (next && next !== group.name) await groups.renameGroup(gid, next);
        }), "small") : null
      ),
      h("div", { class: "muted" }, membersLabel(group.members.length))
    );
    body.append(head);

    if (isOwner && group.members.length < MAX_GROUP_MEMBERS) {
      body.append(h("button", { class: "row-action", type: "button", onclick: () => openAddMembers(ctx, gid, group) }, icon("groupAdd", 24), h("span", null, "Добавить участников")));
    }

    const list = h("div", { class: "members" });
    for (const uid of group.members) {
      const u = getUser(uid);
      list.append(
        h(
          "div",
          { class: "user-row" },
          avatarEl(u, 40),
          h("div", { class: "user-row-text" }, h("div", { class: "user-row-name" }, (u?.displayName || u?.username || "…") + (uid === ctx.myUid ? " (вы)" : "")), h("div", { class: "user-row-sub" }, u ? `@${u.username}` : "")),
          uid === group.ownerId
            ? h("span", { class: "badge-owner" }, "владелец")
            : isOwner
              ? iconButton("close", "Исключить из группы", () => run(async () => {
                  const ok = await confirmDialog("Исключить из группы?", `${userName(uid)} больше не увидит переписку группы. Вернуть его сможет только владелец.`, "Исключить", true);
                  if (ok) await groups.removeMember(gid, uid);
                }), "small danger")
              : null
        )
      );
    }
    body.append(list);

    body.append(
      h("button", { class: "row-action danger", type: "button", onclick: () => run(async () => {
        const ok = await confirmDialog("Покинуть группу?", "Вы перестанете получать сообщения и не сможете читать переписку. Вернуться можно только по приглашению владельца.", "Покинуть", true);
        if (!ok) return;
        await groups.leaveGroup(gid, ctx.myUid);
        m.close();
        ctx.afterLeave(gid);
      }) }, icon("logout", 24), h("span", null, "Покинуть группу"))
    );
    if (isOwner) {
      body.append(
        h("button", { class: "row-action danger", type: "button", onclick: () => run(async () => {
          const ok = await confirmDialog("Удалить группу?", "Группа и вся её переписка будут удалены у всех участников. Это нельзя отменить.", "Удалить", true);
          if (!ok) return;
          toast("Удаляем группу…");
          await groups.deleteGroup(gid);
          m.close();
          ctx.afterLeave(gid);
        }) }, icon("trash", 24), h("span", null, "Удалить группу для всех"))
      );
    }
  }

  const unsubs = [];
  const m = modal({ title: "О группе", body, onClose: () => unsubs.forEach((u) => u()) });
  unsubs.push(
    groups.observeGroup(gid, ctx.myUid, (g) => {
      if (!g) return m.close();
      group = g;
      g.members.forEach(watchUser);
      render();
    }, () => m.close()),
    on("users", () => group && render())
  );
}

function openAddMembers(ctx, gid, group) {
  const picker = memberPicker({
    myUid: ctx.myUid,
    excluded: () => new Set(group.members),
    limit: MAX_GROUP_MEMBERS - group.members.length,
    onChange: () => refresh(),
  });
  let busy = false;
  const m = modal({
    title: "Добавить участников",
    body: picker.el,
    wide: true,
    buttons: [
      { label: "Отмена", kind: "ghost" },
      {
        label: "Добавить",
        kind: "primary",
        disabled: true,
        onClick: async (close) => {
          if (busy || !picker.selected.size) return;
          busy = true;
          refresh();
          try {
            await groups.addMembers(gid, [...picker.selected.keys()]);
            close();
          } catch (e) {
            toast(errMsg(e));
            busy = false;
            refresh();
          }
        },
      },
    ],
  });
  const btn = m.footer.lastChild;
  function refresh() {
    btn.disabled = busy || picker.selected.size === 0;
    btn.textContent = busy ? "Добавляем…" : `Добавить (${picker.selected.size})`;
  }
  picker.focus();
}

// ----------------------------------------------------------------- профиль и настройки

export function openProfile(ctx) {
  const me = ctx.me();
  if (!me) return;
  const avatarBox = h("div", { class: "profile-avatar" });
  const fileInput = h("input", {
    type: "file",
    accept: "image/*",
    hidden: true,
    onchange: async (e) => {
      const f = e.target.files[0];
      e.target.value = "";
      if (!f) return;
      try {
        await updateAvatar(ctx.myUid, await encodeAvatar(f));
        toast("Фото обновлено");
      } catch (err) {
        toast(errMsg(err));
      }
    },
  });
  const drawAvatar = () => {
    const cur = getUser(ctx.myUid) || me;
    clear(avatarBox).append(avatarEl(cur, 96), h("button", { class: "btn small ghost", type: "button", onclick: () => fileInput.click() }, "Сменить фото"), fileInput);
  };
  drawAvatar();
  const unsub = on("users", (uid) => uid === ctx.myUid && drawAvatar());

  const nameInput = h("input", { class: "input", type: "text", value: me.displayName, maxLength: 40 });
  const nickInput = h("input", {
    class: "input",
    type: "text",
    value: me.username,
    autocapitalize: "off",
    spellcheck: false,
    oninput: (e) => (e.target.value = e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 20)),
  });
  const saveBtn = h("button", { class: "btn primary", type: "button" }, "Сохранить");
  saveBtn.addEventListener("click", async () => {
    saveBtn.disabled = true;
    try {
      const cur = getUser(ctx.myUid) || me;
      if (nameInput.value.trim() && nameInput.value.trim() !== cur.displayName) await updateDisplayName(ctx.myUid, nameInput.value);
      if (nickInput.value && nickInput.value !== cur.username) await changeUsername(ctx.myUid, cur.username, nickInput.value);
      toast("Сохранено");
    } catch (e) {
      toast(errMsg(e));
    } finally {
      saveBtn.disabled = false;
    }
  });

  const notifyState = h("span", { class: "muted" });
  const notifyBtn = h("button", { class: "btn small ghost", type: "button" });
  const drawNotify = () => {
    const perm = notificationPermission();
    if (perm === "unsupported") {
      notifyState.textContent = "Браузер не поддерживает уведомления";
      notifyBtn.hidden = true;
    } else if (perm === "denied") {
      notifyState.textContent = "Запрещены в настройках браузера для этого сайта";
      notifyBtn.hidden = true;
    } else if (perm === "granted") {
      notifyState.textContent = notificationsEnabled() ? "Включены" : "Выключены";
      notifyBtn.hidden = false;
      notifyBtn.textContent = notificationsEnabled() ? "Выключить" : "Включить";
    } else {
      notifyState.textContent = "Не включены";
      notifyBtn.hidden = false;
      notifyBtn.textContent = "Включить";
    }
  };
  notifyBtn.addEventListener("click", async () => {
    if (notificationPermission() === "granted") setNotificationsEnabled(!notificationsEnabled());
    else if ((await requestNotificationPermission()) === "granted") setNotificationsEnabled(true);
    drawNotify();
  });
  drawNotify();

  const body = h(
    "div",
    { class: "profile" },
    avatarBox,
    h("label", { class: "field" }, h("span", null, "Имя"), nameInput),
    h("label", { class: "field" }, h("span", null, "Ник"), nickInput),
    h("div", { class: "field" }, h("span", null, "Email"), h("div", { class: "muted" }, auth.currentUser?.email || "")),
    saveBtn,
    h("hr"),
    h("div", { class: "field" }, h("span", null, "Уведомления на рабочем столе"), h("div", { class: "row" }, notifyState, notifyBtn)),
    h("hr"),
    h("button", { class: "btn danger", type: "button", onclick: async () => {
      if (await confirmDialog("Выйти из аккаунта?", "Чтобы снова войти, понадобятся email и пароль.", "Выйти", true)) {
        m.close();
        await signOut();
      }
    } }, "Выйти из аккаунта")
  );
  const m = modal({ title: "Профиль и настройки", body, onClose: unsub });
}
