// Полноэкранные окна звонков: личный звонок, групповой звонок и приглашение в групповой.
import { h, clear, avatarEl, groupAvatarEl, fmtTimer, membersLabel } from "./util.js";
import { icon } from "./ui.js";
import { getUser, userName, watchUser } from "./users.js";
import { on } from "./bus.js";
import * as calls from "./calls.js";
import * as gcalls from "./gcalls.js";

function roundBtn(name, label, cls, onclick) {
  return h("button", { class: `round-btn ${cls}`, type: "button", title: label, "aria-label": label, onclick }, icon(name, 28));
}

export function mountCallUI(root, myUid) {
  let timer = null;
  let timerEl = null;
  let timerStart = 0;

  function stopTimer() {
    clearInterval(timer);
    timer = null;
    timerEl = null;
  }

  function startTimer(el, from) {
    if (timer && timerEl === el && timerStart === from) return;
    stopTimer();
    timerEl = el;
    timerStart = from;
    const tick = () => (el.textContent = fmtTimer(Math.max(0, Math.floor((Date.now() - from) / 1000))));
    tick();
    timer = setInterval(tick, 1000);
  }

  function render() {
    const c = calls.call;
    const g = gcalls.gcall;
    const inv = gcalls.inviteState.invite;
    stopTimer();

    if (c.phase !== "idle") return clear(root).append(renderDirect(c));
    if (g.phase !== "idle") return clear(root).append(renderGroup(g));
    if (inv) return clear(root).append(renderInvite(inv));
    clear(root);
  }

  function shell(...children) {
    return h("div", { class: "call-screen", role: "dialog", "aria-modal": "true" }, ...children);
  }

  function renderDirect(c) {
    watchUser(c.otherUid);
    const u = getUser(c.otherUid);
    const status = h("div", { class: "call-status" });
    switch (c.phase) {
      case "incoming": status.textContent = "Входящий звонок"; break;
      case "outgoing": status.textContent = "Вызов…"; break;
      case "connecting": status.textContent = "Соединение…"; break;
      case "ended": status.textContent = c.message || "Звонок завершён"; break;
      case "active": startTimer(status, c.startedAt); break;
    }
    let buttons;
    if (c.phase === "incoming") {
      buttons = [roundBtn("callEnd", "Отклонить", "red", () => calls.hangUp()), roundBtn("call", "Принять", "green", () => calls.accept())];
    } else if (c.phase === "ended") {
      buttons = [];
    } else {
      buttons = [
        roundBtn(c.muted ? "micOff" : "mic", c.muted ? "Включить микрофон" : "Выключить микрофон", c.muted ? "accent" : "grey", () => calls.toggleMute()),
        roundBtn("callEnd", "Завершить", "red", () => calls.hangUp()),
      ];
    }
    return shell(
      h("div", { class: "call-center" }, avatarEl(u, 140), h("h2", null, u ? u.displayName || u.username : "…"), status),
      h("div", { class: "call-buttons" }, buttons)
    );
  }

  function renderGroup(g) {
    const status = h("div", { class: "call-status" });
    if (g.phase === "joining") status.textContent = "Подключение…";
    else if (g.phase === "ended") status.textContent = g.message || "Звонок завершён";
    else if (g.peers.size === 0) status.textContent = "Ждём участников…";
    else {
      status.textContent = membersLabel(g.peers.size + 1);
      const t = h("span", { class: "timer" });
      status.append(" · ", t);
      startTimer(t, g.joinedAt);
    }
    const rows = [];
    const row = (uid, text, cls, suffix = "") => {
      watchUser(uid);
      const u = getUser(uid);
      return h("div", { class: "call-row" }, avatarEl(u, 48), h("div", { class: "call-row-text" }, h("div", { class: "user-row-name" }, userName(uid) + suffix), h("div", { class: "call-row-status " + cls }, text)));
    };
    if (g.phase !== "ended") {
      rows.push(row(g.selfUid, g.muted ? "Микрофон выключен" : "На связи", "", " (вы)"));
      for (const [uid, st] of g.peers) {
        rows.push(row(uid, st === "connected" ? "На связи" : st === "failed" ? "Нет связи" : "Подключение…", st === "connected" ? "ok" : st === "failed" ? "bad" : ""));
      }
    }
    const buttons =
      g.phase === "ended"
        ? []
        : [
            roundBtn(g.muted ? "micOff" : "mic", g.muted ? "Включить микрофон" : "Выключить микрофон", g.muted ? "accent" : "grey", () => gcalls.toggleMute()),
            roundBtn("callEnd", "Выйти из звонка", "red", () => gcalls.leave()),
          ];
    return shell(
      h("div", { class: "call-center small" }, groupAvatarEl({ id: g.groupId, name: g.groupName }, 96), h("h2", null, g.groupName), status),
      h("div", { class: "call-rows" }, rows),
      h("div", { class: "call-buttons" }, buttons)
    );
  }

  function renderInvite(inv) {
    return shell(
      h("div", { class: "call-center" }, groupAvatarEl({ id: inv.groupId, name: inv.groupName }, 140), h("h2", null, inv.groupName), h("div", { class: "call-status" }, `Групповой звонок · сейчас в нём ${inv.participants.length}`)),
      h("div", { class: "call-buttons" }, [roundBtn("callEnd", "Отклонить", "red", () => gcalls.dismissInvite()), roundBtn("call", "Присоединиться", "green", () => gcalls.acceptInvite())])
    );
  }

  on("call", () => {
    gcalls.evaluateInvite();
    render();
  });
  on("gcall", render);
  on("users", () => {
    if (calls.call.phase !== "idle" || gcalls.gcall.phase !== "idle") render();
  });
  render();
}
