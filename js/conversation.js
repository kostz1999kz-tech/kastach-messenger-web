// Окно переписки: личный чат или группа (одна реализация на оба случая).
import { h, clear, avatarEl, groupAvatarEl, fmtClock, fmtDay, fmtSize, linkify, isImageFile, toast, errMsg, membersLabel } from "./util.js";
import * as chats from "./chats.js";
import * as groups from "./groups.js";
import * as files from "./files.js";
import { watchUser, getUser, userName } from "./users.js";
import { on } from "./bus.js";
import * as calls from "./calls.js";
import * as gcalls from "./gcalls.js";
import { icon, iconButton, confirmDialog, modal } from "./ui.js";
import { AUTO_IMAGE_MAX_BYTES, MAX_FILE_BYTES } from "./config.js";

const SENDER_COLORS = ["#FFB74D", "#81C784", "#64B5F6", "#F06292", "#4DD0E1", "#BA68C8"];
const DANGEROUS = ["exe", "bat", "cmd", "msi", "scr", "com", "js", "jse", "vbs", "ps1", "lnk", "jar", "apk", "dll", "reg"];

const senderColor = (uid) => {
  let n = 0;
  for (const ch of uid) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return SENDER_COLORS[n % SENDER_COLORS.length];
};

export class Conversation {
  /**
   * ctx: { myUid, me() — мой профиль, openGroupInfo(gid), showImage(url, name, onSave), onClosed() }
   * target: { kind: 'direct', otherUid } | { kind: 'group', id }
   */
  constructor(ctx, target) {
    this.ctx = ctx;
    this.kind = target.kind;
    this.myUid = ctx.myUid;
    this.otherUid = target.otherUid || null;
    this.groupId = target.id || null;
    this.id = this.kind === "direct" ? chats.chatId(this.myUid, this.otherUid) : this.groupId;
    this.group = null;
    this.messages = null; // null — загружается
    this.meta = { unread: 0, otherLastRead: null };
    this.unsubs = [];
    this.cache = new Map(); // key → { sig, node }
    this.wantSave = new Set();
    this.firstRender = true;
    this.build();
    this.subscribe();
  }

  get title() {
    if (this.kind === "group") return this.group?.name || "…";
    const u = getUser(this.otherUid);
    return u ? u.displayName || u.username : "…";
  }

  // ------------------------------------------------------------------ каркас

  build() {
    this.header = h("div", { class: "conv-header" });
    this.banner = h("div", { class: "call-banner", hidden: true });
    this.list = h("div", { class: "messages", tabIndex: 0 });
    this.input = h("textarea", {
      class: "msg-input",
      rows: 1,
      placeholder: "Введите сообщение",
      maxLength: 4000,
      "aria-label": "Сообщение",
      oninput: () => this.autosize(),
      onkeydown: (e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          this.sendText();
        }
      },
      onpaste: (e) => {
        const fl = [...(e.clipboardData?.files || [])];
        if (fl.length) {
          e.preventDefault();
          this.offerFiles(fl);
        }
      },
    });
    this.fileInput = h("input", {
      type: "file",
      multiple: true,
      hidden: true,
      onchange: (e) => {
        const fl = [...e.target.files];
        e.target.value = "";
        if (fl.length) this.sendFiles(fl);
      },
    });
    this.dropHint = h("div", { class: "drop-hint", hidden: true }, "Отпустите файлы, чтобы отправить");
    const composer = h(
      "div",
      { class: "composer" },
      h("div", { class: "input-wrap" }, this.input),
      iconButton("attach", "Прикрепить файл (до 10 МБ)", () => this.pickFile(), "tool"),
      iconButton("call", this.kind === "group" ? "Групповой звонок" : "Позвонить", () => this.startCall(), "tool"),
      h("button", { class: "send-btn", type: "button", title: "Отправить", "aria-label": "Отправить", onclick: () => this.sendText() }, icon("send", 20)),
      this.fileInput
    );
    this.el = h("section", { class: "conv" }, this.header, this.banner, this.list, composer, this.dropHint);

    // Перетаскивание файлов на окно чата
    let depth = 0;
    this.el.addEventListener("dragenter", (e) => {
      if (![...(e.dataTransfer?.types || [])].includes("Files")) return;
      e.preventDefault();
      depth++;
      this.dropHint.hidden = false;
    });
    this.el.addEventListener("dragover", (e) => e.preventDefault());
    this.el.addEventListener("dragleave", () => {
      if (--depth <= 0) {
        depth = 0;
        this.dropHint.hidden = true;
      }
    });
    this.el.addEventListener("drop", (e) => {
      e.preventDefault();
      depth = 0;
      this.dropHint.hidden = true;
      const fl = [...(e.dataTransfer?.files || [])];
      if (fl.length) this.offerFiles(fl);
    });

    this.renderHeader();
    this.renderMessages();
  }

  subscribe() {
    const err = (e) => {
      if (this.destroyed) return;
      if (this.kind === "group") return; // для групп «вышли/исключили» обрабатывается ниже
      toast(errMsg(e));
    };
    if (this.kind === "direct") {
      watchUser(this.otherUid);
      this.unsubs.push(
        chats.observeMessages(this.id, (list) => {
          this.messages = list;
          this.renderMessages();
          this.markReadIfNeeded();
        }, err),
        chats.observeChatMeta(this.id, this.myUid, this.otherUid, (meta) => {
          this.meta = meta;
          this.renderMessages();
          this.markReadIfNeeded();
        })
      );
    } else {
      this.unsubs.push(
        groups.observeGroup(
          this.id,
          this.myUid,
          (g) => {
            if (!g || !g.members.includes(this.myUid)) return this.closedByServer();
            this.group = g;
            g.members.forEach(watchUser);
            this.renderHeader();
            this.renderBanner();
            this.markReadIfNeeded();
          },
          () => this.closedByServer()
        ),
        groups.observeMessages(this.id, (list) => {
          this.messages = list;
          this.renderMessages();
          this.markReadIfNeeded();
        }, () => {})
      );
    }
    this.unsubs.push(
      on("users", () => {
        this.renderHeader();
        this.renderMessages();
      }),
      on("files", (fileId) => this.onFilesChanged(fileId)),
      on("gcall", () => this.renderBanner()),
      on("call", () => this.renderHeader())
    );
    this.onVisible = () => this.markReadIfNeeded();
    document.addEventListener("visibilitychange", this.onVisible);
    window.addEventListener("focus", this.onVisible);
  }

  closedByServer() {
    if (this.destroyed) return;
    toast(this.group ? "Группа удалена или вас исключили из неё" : "Группа недоступна");
    this.ctx.onClosed();
  }

  destroy() {
    this.destroyed = true;
    this.unsubs.forEach((u) => u());
    this.unsubs = [];
    document.removeEventListener("visibilitychange", this.onVisible);
    window.removeEventListener("focus", this.onVisible);
  }

  markReadIfNeeded() {
    if (document.hidden || this.destroyed) return;
    const unread = this.kind === "direct" ? this.meta.unread : this.group?.unread || 0;
    if (unread <= 0) return;
    const p = this.kind === "direct" ? chats.markRead(this.id, this.myUid) : groups.markRead(this.id, this.myUid);
    p.catch(() => {});
  }

  // ------------------------------------------------------------------ шапка и баннер

  renderHeader() {
    clear(this.header);
    const back = h("button", { class: "icon-btn back-btn", type: "button", title: "К списку чатов", "aria-label": "К списку чатов", onclick: () => this.ctx.onClosed() }, icon("back"));
    let av;
    let sub;
    if (this.kind === "direct") {
      const u = getUser(this.otherUid);
      av = avatarEl(u, 40);
      sub = u ? `@${u.username}` : "";
    } else {
      av = groupAvatarEl(this.group || { id: this.id, name: "?" }, 40);
      sub = this.group ? membersLabel(this.group.members.length) : "";
    }
    const titleBox = h("div", { class: "conv-title" }, h("div", { class: "conv-name" }, this.title), h("div", { class: "conv-sub" }, sub));
    const who = h("div", { class: "conv-who" + (this.kind === "group" ? " clickable" : "") }, av, titleBox);
    if (this.kind === "group") {
      who.addEventListener("click", () => this.ctx.openGroupInfo(this.id));
      who.tabIndex = 0;
      who.setAttribute("role", "button");
      who.addEventListener("keydown", (e) => {
        if (e.key === "Enter") this.ctx.openGroupInfo(this.id);
      });
    }
    this.header.append(back, who);
    if (this.kind === "group") this.header.append(iconButton("info", "О группе", () => this.ctx.openGroupInfo(this.id)));
  }

  renderBanner() {
    if (this.kind !== "group") return;
    const info = gcalls.active.get(this.id);
    const inIt = info && info.participants.includes(this.myUid);
    if (!info || inIt || gcalls.isBusy()) {
      this.banner.hidden = true;
      return;
    }
    this.banner.hidden = false;
    clear(this.banner).append(
      icon("call", 18),
      h("span", { class: "grow" }, `Идёт звонок · в нём ${info.participants.length}`),
      h("button", { class: "btn small primary", type: "button", onclick: () => this.startCall() }, "Присоединиться")
    );
  }

  startCall() {
    if (this.kind === "direct") {
      if (!this.checkCallPossible()) return;
      calls.startCall(this.otherUid);
    } else if (this.group) {
      if (!this.checkCallPossible()) return;
      gcalls.join(this.group.id, this.group.name, this.group.members);
    }
  }

  checkCallPossible() {
    if (!navigator.mediaDevices?.getUserMedia) {
      toast("Звонки в этом браузере недоступны (нужен защищённый адрес https://)");
      return false;
    }
    if (calls.call.phase !== "idle" && calls.call.phase !== "ended") return false;
    return true;
  }

  // ------------------------------------------------------------------ отправка

  autosize() {
    this.input.style.height = "auto";
    this.input.style.height = Math.min(this.input.scrollHeight, 140) + "px";
  }

  async sendText() {
    if (this.sendingText) return;

    const text = this.input.value.trim();
    if (!text) return;

    this.sendingText = true;

    this.input.value = "";
    this.autosize();
    this.stick = true;

    try {
      if (this.kind === "direct") {
        await chats.sendMessage(
          this.myUid,
          this.otherUid,
          text.slice(0, 4000)
        );
      } else {
        if (!this.group) return;

       await groups.sendMessage(
          this.id,
          this.myUid,
          this.ctx.me()?.displayName || "",
          this.group.members,
          text.slice(0, 4000)
        );
      }
  } catch (e) {
    toast(errMsg(e));
  } finally {
    this.sendingText = false;
    this.input.focus();
  }
}

  fileTarget() {
    if (this.kind === "direct") return { kind: "direct", myUid: this.myUid, otherUid: this.otherUid };
    if (!this.group) return null;
    return { kind: "group", myUid: this.myUid, gid: this.id, myName: this.ctx.me()?.displayName || "", members: this.group.members };
  }

  pickFile() {
    if (!files.isConfigured()) return toast("Отправка файлов не настроена (адрес скрипта в js/config.js)");
    this.fileInput.click();
  }

  /** Перетащили или вставили файлы — просим подтвердить отправку (с превью картинки). */
  offerFiles(list) {
    if (!files.isConfigured()) return toast("Отправка файлов не настроена (адрес скрипта в js/config.js)");
    const rows = list.map((f) => {
      const url = f.type.startsWith("image/") && f.size < 8 * 1024 * 1024 ? URL.createObjectURL(f) : null;
      return h(
        "div",
        { class: "offer-row" },
        url ? h("img", { class: "offer-thumb", src: url, alt: "" }) : h("div", { class: "offer-thumb file" }, icon("file", 28)),
        h("div", { class: "offer-info" }, h("div", { class: "file-name" }, f.name || "Изображение"), h("div", { class: "file-status" }, fmtSize(f.size)))
      );
    });
    modal({
      title: list.length === 1 ? "Отправить файл?" : `Отправить файлы (${list.length})?`,
      body: h("div", { class: "offer-list" }, rows),
      buttons: [
        { label: "Отмена", kind: "ghost" },
        { label: "Отправить", kind: "primary", onClick: (close) => { close(); this.sendFiles(list); } },
      ],
    });
  }

  sendFiles(list) {
    const target = this.fileTarget();
    if (!target) return;
    this.stick = true;
    for (const f of list) {
      const file = f.name ? f : new File([f], `image-${Date.now()}.${(f.type.split("/")[1] || "png").replace("jpeg", "jpg")}`, { type: f.type });
      files.sendFile(target, file);
    }
  }

  async confirmDelete(m) {
    const ok = await confirmDialog("Удалить сообщение?", this.kind === "group" ? "Сообщение будет удалено у всех участников группы." : "Сообщение будет удалено у обоих собеседников.", "Удалить", true);
    if (!ok) return;
    try {
      if (m.fileId) files.deleteMeta(m.fileId);
      if (this.kind === "direct") await chats.deleteMessage(this.id, m.id);
      else await groups.deleteMessage(this.id, m.id);
    } catch (e) {
      toast(errMsg(e));
    }
  }

  // ------------------------------------------------------------------ файлы

  onFilesChanged(fileId) {
    if (this.wantSave.has(fileId) && files.downloads.get(fileId)?.state === "done") {
      this.wantSave.delete(fileId);
      const m = this.messages?.find((x) => x.fileId === fileId);
      if (m) files.saveToDisk(fileId, m.fileName || "file");
    }
    this.renderMessages();
  }

  async saveFile(m) {
    const name = m.fileName || "file";
    const ext = (name.split(".").pop() || "").toLowerCase();
    if (DANGEROUS.includes(ext)) {
      const ok = await confirmDialog("Сохранить файл?", `Файл «${name}» может быть исполняемым и опасным. Сохраняйте его, только если доверяете отправителю.`, "Сохранить", true);
      if (!ok) return;
    }
    files.saveToDisk(m.fileId, name);
  }

  onFileClick(m) {
    const dl = files.downloads.get(m.fileId);
    if (dl?.state === "running") return files.cancelDownload(m.fileId);
    if (files.blobUrlOf(m.fileId)) return this.saveFile(m);
    this.wantSave.add(m.fileId);
    files.download(m.fileId, m.fileName || "file", m.fileSize, m.fileMime);
  }

  fileBlock(m) {
    const fileId = m.fileId;
    const name = m.fileName || "file";
    const size = m.fileSize;
    const url = files.blobUrlOf(fileId);
    const dl = files.downloads.get(fileId);

    if (isImageFile(name, m.fileMime)) {
      files.ensureImage(fileId, name, size, m.fileMime);
      if (url) {
        const img = h("img", {
          class: "chat-img",
          src: url,
          alt: name,
          loading: "lazy",
          onload: () => this.keepBottom(),
          onclick: () => this.ctx.showImage(url, name, () => this.saveFile(m)),
        });
        const save = h("button", { class: "img-save", type: "button", title: "Сохранить", "aria-label": "Сохранить", onclick: (e) => { e.stopPropagation(); this.saveFile(m); } }, icon("download", 18));
        return h("div", { class: "img-wrap" }, img, save);
      }
      if (dl?.state === "running" || (!dl && size > 0 && size <= AUTO_IMAGE_MAX_BYTES)) {
        return h("div", { class: "img-placeholder", "aria-label": "Загрузка изображения" }, h("div", { class: "spinner" }));
      }
    }

    let status;
    if (dl?.state === "running") status = `Скачивание ${Math.round(dl.progress * 100)}% · ${fmtSize(size)}`;
    else if (dl?.state === "failed") status = `${dl.error}. Нажмите, чтобы повторить`;
    else if (url) status = `${fmtSize(size)} · Сохранить`;
    else status = `${fmtSize(size)} · Скачать`;
    const info = h("div", { class: "file-info" }, h("div", { class: "file-name" }, name), h("div", { class: "file-status" + (dl?.state === "failed" ? " err" : "") }, status));
    if (dl?.state === "running") info.append(h("div", { class: "bar" }, h("i", { style: { width: Math.round(dl.progress * 100) + "%" } })));
    return h(
      "div",
      {
        class: "file-card",
        role: "button",
        tabIndex: 0,
        onclick: () => this.onFileClick(m),
        onkeydown: (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            this.onFileClick(m);
          }
        },
      },
      h("div", { class: "file-icon" }, icon(url ? "file" : dl?.state === "running" ? "close" : "download", 24)),
      info
    );
  }

  // ------------------------------------------------------------------ список сообщений

  keepBottom() {
    if (this.stickToBottom) this.list.scrollTop = this.list.scrollHeight;
  }

  buildUpload(u) {
    const statusText =
      u.stage === "failed" ? u.error || "Не удалось отправить" : u.stage === "sending" ? "Отправка…" : `Загрузка ${Math.round(u.progress * 100)}% · ${fmtSize(u.size)}`;
    const body = h("div", { class: "file-info" }, h("div", { class: "file-name" }, u.name), h("div", { class: "file-status" + (u.stage === "failed" ? " err" : "") }, statusText));
    if (u.stage !== "failed") body.append(h("div", { class: "bar" + (u.stage === "sending" ? " indeterminate" : "") }, h("i", { style: { width: Math.round(u.progress * 100) + "%" } })));
    const actions = h("div", { class: "upload-actions" });
    if (u.stage === "failed" && u.canRetry) actions.append(iconButton("refresh", "Повторить", () => files.retry(u.fileId), "small"));
    actions.append(iconButton("close", "Отменить", () => files.dismiss(u.fileId), "small"));
    return h("div", { class: "msg-row mine" }, h("div", { class: "bubble upload" }, h("div", { class: "file-icon" }, icon("file", 24)), body, actions));
  }

  buildMessage(m) {
    const mine = m.senderId === this.myUid;
    const bubble = h("div", { class: "bubble" });
    if (this.kind === "group" && !mine) {
      bubble.append(h("div", { class: "sender", style: { color: senderColor(m.senderId) } }, userName(m.senderId)));
    }
    bubble.append(m.fileId ? this.fileBlock(m) : h("div", { class: "text" }, linkify(m.text)));
    const read = this.kind === "direct" && mine && !m.pending && this.meta.otherLastRead && m.createdAt && m.createdAt <= this.meta.otherLastRead;
    const tick = mine ? h("span", { class: "tick" + (read ? " read" : ""), title: m.pending ? "Отправляется" : read ? "Прочитано" : "Отправлено" }, m.pending ? "○" : read ? "✓✓" : "✓") : null;
    bubble.append(h("div", { class: "meta" }, h("span", { class: "time" }, fmtClock(m.createdAt)), tick));
    const row = h("div", { class: "msg-row " + (mine ? "mine" : "theirs") });
    if (mine) {
      row.append(h("button", { class: "msg-del", type: "button", title: "Удалить сообщение", "aria-label": "Удалить сообщение", onclick: () => this.confirmDelete(m) }, icon("trash", 16)));
      bubble.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        this.confirmDelete(m);
      });
    }
    row.append(bubble);
    return row;
  }

  messageSig(m) {
    const mine = m.senderId === this.myUid;
    let sig = [m.id, m.text, m.pending, m.createdAt?.getTime(), mine ? "m" : userName(m.senderId)].join("|");
    if (this.kind === "direct" && mine) sig += "|" + (this.meta.otherLastRead?.getTime() || 0);
    if (m.fileId) {
      const dl = files.downloads.get(m.fileId);
      sig += `|f:${files.blobUrlOf(m.fileId) ? 1 : 0}:${dl?.state || ""}:${Math.round((dl?.progress || 0) * 100)}`;
    }
    return sig;
  }

  renderMessages() {
    const list = this.messages;
    const container = this.list;
    this.stickToBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 90;

    const wanted = [];
    if (list === null) {
      wanted.push({ key: "loading", sig: "loading", make: () => h("div", { class: "empty-note" }, "Загрузка…") });
    } else {
      const uploads = files.uploadsFor(files.targetKey(this.kind === "direct" ? { kind: "direct", myUid: this.myUid, otherUid: this.otherUid } : { kind: "group", gid: this.id }));
      if (!list.length && !uploads.length) {
        wanted.push({
          key: "empty",
          sig: "empty",
          make: () => h("div", { class: "empty-note" }, this.kind === "group" ? "Сообщений пока нет. Напишите первое сообщение в группу" : "Сообщений пока нет. Напишите первое сообщение"),
        });
      }
      let lastDay = "";
      for (const m of list) {
        const day = m.createdAt ? m.createdAt.toDateString() : lastDay;
        if (day && day !== lastDay) {
          lastDay = day;
          const label = fmtDay(m.createdAt);
          wanted.push({ key: "day:" + day, sig: label, make: () => h("div", { class: "day-sep" }, h("span", null, label)) });
        }
        wanted.push({ key: "m:" + m.id, sig: this.messageSig(m), make: () => this.buildMessage(m) });
      }
      for (const u of uploads) {
        wanted.push({ key: "u:" + u.fileId, sig: JSON.stringify([u.stage, Math.round(u.progress * 100), u.error, u.canRetry]), make: () => this.buildUpload(u) });
      }
    }

    const next = new Map();
    wanted.forEach(({ key, sig, make }) => {
      const old = this.cache.get(key);
      next.set(key, old && old.sig === sig ? old : { sig, node: make() });
    });
    // убираем лишнее и расставляем узлы по порядку
    // убираем старые и лишние узлы
for (const [key, v] of this.cache) {
  const newEntry = next.get(key);

  if (!newEntry || newEntry.node !== v.node) {
    v.node.remove();
  }
}
    let i = 0;
    for (const { node } of next.values()) {
      if (container.children[i] !== node) container.insertBefore(node, container.children[i] || null);
      i++;
    }
    this.cache = next;

    if (this.firstRender && list !== null) {
      this.firstRender = false;
      container.scrollTop = container.scrollHeight;
    } else if (this.stickToBottom || this.stick) {
      container.scrollTop = container.scrollHeight;
      this.stick = false;
    }
  }
}
