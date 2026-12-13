// Каркас приложения: список чатов слева, переписка справа, маршруты по адресу (#/chat/uid, #/group/id).
import { onSession } from "./auth.js";
import { renderAuth } from "./auth-view.js";
import { h, clear, avatarEl, groupAvatarEl, fmtChatTime, errMsg, toast, membersLabel } from "./util.js";
import { icon, iconButton } from "./ui.js";
import { watchUser, getUser } from "./users.js";
import * as chats from "./chats.js";
import * as groups from "./groups.js";
import * as calls from "./calls.js";
import * as gcalls from "./gcalls.js";
import { on } from "./bus.js";
import { Conversation } from "./conversation.js";
import { openNewChat, openNewGroup, openGroupInfo, openProfile, openImageViewer } from "./dialogs.js";
import { mountCallUI } from "./callui.js";
import { notifyMessage, setBadge } from "./notify.js";

let root;
const S = {
  uid: null,
  chats: [],
  groups: [],
  chatsLoaded: false,
  groupsLoaded: false,
  openKey: null,
  conv: null,
  filter: "",
  prevUnread: new Map(),
  unsubs: [],
  els: null,
};

const ctx = {
  get myUid() {
    return S.uid;
  },
  me: () => getUser(S.uid),
  openDirect: (uid) => (location.hash = `#/chat/${uid}`),
  openGroup: (id) => (location.hash = `#/group/${id}`),
  openGroupInfo: (gid) => openGroupInfo(ctx, gid),
  afterLeave: (gid) => {
    if (S.openKey === `group:${gid}`) location.hash = "";
  },
  showImage: openImageViewer,
  onClosed: () => {
    location.hash = "";
  },
};

export function start(rootEl) {
  root = rootEl;
  onSession((uid) => (uid ? enter(uid) : leave()));
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}

// ----------------------------------------------------------------- вход и выход

function enter(uid) {
  if (S.uid === uid) return;
  leave(true);
  S.uid = uid;
  watchUser(uid);
  buildShell();

  calls.setExternalBusy(gcalls.isBusy);
  calls.startListening(uid);
  gcalls.startListening(uid);

  S.unsubs.push(
    chats.observeChats(uid, (list) => onList("chats", list), (e) => toast(errMsg(e))),
    groups.observeGroups(uid, (list) => onList("groups", list), (e) => toast(errMsg(e))),
    on("users", () => {
      renderList();
      renderMe();
    }),
    on("gcall", renderList)
  );
  window.addEventListener("hashchange", route);
  route();
}

function leave(silent = false) {
  S.unsubs.forEach((u) => u());
  S.unsubs = [];
  window.removeEventListener("hashchange", route);
  closeConversation();
  if (S.uid) {
    calls.stopListening();
    gcalls.stopListening();
  }
  S.uid = null;
  S.chats = [];
  S.groups = [];
  S.chatsLoaded = S.groupsLoaded = false;
  S.prevUnread.clear();
  S.els = null;
  document.getElementById("call-root")?.remove();
  setBadge(0);
  if (!silent) {
    location.hash = "";
    renderAuth(root);
  }
}

// ----------------------------------------------------------------- каркас

function buildShell() {
  const meBtn = h("button", { class: "me-btn", type: "button", title: "Профиль и настройки", onclick: () => openProfile(ctx) });
  const options = h(
    "div",
    { class: "options" },
    meBtn,
    h("div", { class: "grow" }),
    iconButton("personAdd", "Новый чат", () => openNewChat(ctx)),
    iconButton("groupAdd", "Новая группа", () => openNewGroup(ctx)),
    iconButton("settings", "Профиль и настройки", () => openProfile(ctx))
  );
  const filter = h("input", {
    class: "filter",
    type: "search",
    placeholder: "Поиск по чатам",
    "aria-label": "Поиск по чатам",
    oninput: (e) => {
      S.filter = e.target.value.trim().toLowerCase();
      renderList();
    },
  });
  const list = h("div", { class: "chat-list", role: "list" });
  const sidebar = h("aside", { class: "sidebar" }, options, h("div", { class: "filter-wrap" }, filter), list);
  const placeholder = h("div", { class: "placeholder" }, h("div", { class: "logo big" }, "K"), h("p", null, "Выберите чат слева или начните новый"));
  const main = h("main", { class: "main" }, placeholder);
  const app = h("div", { class: "app" }, sidebar, main);
  const callRoot = h("div", { id: "call-root" });
  root.replaceChildren(app);
  document.body.append(callRoot);
  mountCallUI(callRoot, S.uid);
  S.els = { app, list, main, placeholder, meBtn };
  renderMe();
  renderList();
}

function renderMe() {
  if (!S.els) return;
  const me = getUser(S.uid);
  clear(S.els.meBtn).append(avatarEl(me, 36), h("span", { class: "me-name" }, me?.displayName || me?.username || "…"));
}

// ----------------------------------------------------------------- список чатов

function entryName(e) {
  if (e.kind === "group") return e.name;
  const u = getUser(e.otherUid);
  return u ? u.displayName || u.username : "…";
}

function entryPreview(e) {
  if (e.kind === "group") {
    if (!e.lastMessage) return membersLabel(e.members.length);
    if (e.lastSenderId === S.uid) return `Вы: ${e.lastMessage}`;
    return e.lastSenderName ? `${e.lastSenderName}: ${e.lastMessage}` : e.lastMessage;
  }
  return e.lastSenderId === S.uid ? `Вы: ${e.lastMessage}` : e.lastMessage;
}

function sortedEntries() {
  const all = [...S.chats, ...S.groups];
  const t = (e) => (e.lastMessageAt ? e.lastMessageAt.getTime() : Number.MAX_SAFE_INTEGER); // пустые чаты — сверху, как в Android
  all.sort((a, b) => t(b) - t(a));
  return S.filter ? all.filter((e) => entryName(e).toLowerCase().includes(S.filter)) : all;
}

function renderList() {
  if (!S.els) return;
  const box = clear(S.els.list);
  if (!S.chatsLoaded || !S.groupsLoaded) return box.append(h("p", { class: "hint pad" }, "Загрузка…"));
  const entries = sortedEntries();
  if (!entries.length) {
    return box.append(
      h(
        "div",
        { class: "empty-list" },
        S.filter ? h("p", null, "Ничего не найдено") : [h("p", null, "У вас пока нет чатов"), h("p", { class: "muted" }, "Найдите человека по нику или создайте группу")],
        S.filter ? null : h("div", { class: "row center" }, h("button", { class: "btn primary small", type: "button", onclick: () => openNewChat(ctx) }, "Найти пользователя"), h("button", { class: "btn ghost small", type: "button", onclick: () => openNewGroup(ctx) }, "Создать группу"))
      )
    );
  }
  for (const e of entries) {
    const key = e.kind === "group" ? `group:${e.id}` : `chat:${e.otherUid}`;
    const calling = e.kind === "group" && gcalls.active.has(e.id) && !gcalls.active.get(e.id).participants.includes(S.uid);
    const av = e.kind === "group" ? groupAvatarEl(e, 48) : avatarEl(getUser(e.otherUid), 48);
    box.append(
      h(
        "button",
        {
          class: "chat-item" + (S.openKey === key ? " active" : ""),
          type: "button",
          role: "listitem",
          onclick: () => (location.hash = e.kind === "group" ? `#/group/${e.id}` : `#/chat/${e.otherUid}`),
        },
        av,
        h(
          "div",
          { class: "chat-item-body" },
          h("div", { class: "chat-item-top" }, h("span", { class: "chat-item-name" }, entryName(e)), h("span", { class: "chat-item-time" + (e.unread ? " accent" : "") }, fmtChatTime(e.lastMessageAt))),
          h(
            "div",
            { class: "chat-item-bottom" },
            calling ? h("span", { class: "calling" }, icon("call", 14), " Идёт звонок") : h("span", { class: "chat-item-preview" }, entryPreview(e)),
            e.unread ? h("span", { class: "badge" }, e.unread > 99 ? "99+" : String(e.unread)) : null
          )
        )
      )
    );
  }
}

function onList(which, list) {
  const kindKey = (e) => (e.kind === "group" ? `group:${e.id}` : `chat:${e.otherUid}`);
  const firstLoad = which === "chats" ? !S.chatsLoaded : !S.groupsLoaded;
  if (which === "chats") {
    S.chats = list;
    S.chatsLoaded = true;
    list.forEach((e) => watchUser(e.otherUid));
  } else {
    S.groups = list;
    S.groupsLoaded = true;
  }
  // Уведомления: непрочитанных стало больше, а этот чат сейчас не открыт на экране.
  for (const e of list) {
    const key = kindKey(e);
    const prev = S.prevUnread.get(key);
    if (!firstLoad && prev !== undefined && e.unread > prev) {
      const visibleHere = S.openKey === key && !document.hidden;
      if (!visibleHere) notifyMessage(entryName(e), entryPreview(e), () => (location.hash = e.kind === "group" ? `#/group/${e.id}` : `#/chat/${e.otherUid}`));
    }
    S.prevUnread.set(key, e.unread);
  }
  setBadge([...S.chats, ...S.groups].reduce((s, e) => s + e.unread, 0));
  renderList();
}

// ----------------------------------------------------------------- маршруты

function route() {
  if (!S.els) return;
  const m = location.hash.match(/^#\/(chat|group)\/([A-Za-z0-9_-]+)$/);
  if (!m) return closeConversation();
  const key = m[1] === "group" ? `group:${m[2]}` : `chat:${m[2]}`;
  if (S.openKey === key) {
    S.els.app.classList.add("show-chat");
    return;
  }
  closeConversation(true);
  S.openKey = key;
  S.conv = new Conversation(ctx, m[1] === "group" ? { kind: "group", id: m[2] } : { kind: "direct", otherUid: m[2] });
  S.els.main.replaceChildren(S.conv.el);
  S.els.app.classList.add("show-chat");
  if (window.matchMedia("(min-width: 801px)").matches) S.conv.input.focus();
  renderList();
}

function closeConversation(keepLayout = false) {
  if (S.conv) {
    S.conv.destroy();
    S.conv = null;
  }
  S.openKey = null;
  if (S.els && !keepLayout) {
    S.els.main.replaceChildren(S.els.placeholder);
    S.els.app.classList.remove("show-chat");
    renderList();
  }
}
