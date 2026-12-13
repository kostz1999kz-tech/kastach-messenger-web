// Уведомления о новых сообщениях (пока вкладка открыта) и счётчик непрочитанных в заголовке вкладки.
import { ping } from "./sound.js";

const KEY = "km.notify";
const BASE_TITLE = "Kastach Messenger";

export const notificationPermission = () => ("Notification" in window ? Notification.permission : "unsupported");

export function notificationsEnabled() {
  return notificationPermission() === "granted" && localStorage.getItem(KEY) !== "0";
}

export function setNotificationsEnabled(v) {
  localStorage.setItem(KEY, v ? "1" : "0");
}

export async function requestNotificationPermission() {
  if (!("Notification" in window)) return "unsupported";
  try {
    return await Notification.requestPermission();
  } catch (e) {
    return Notification.permission;
  }
}

/** Новое сообщение, пока пользователь смотрит не на этот чат: звук + системное уведомление (если разрешено). */
export function notifyMessage(title, body, onClick) {
  ping();
  if (!notificationsEnabled() || !document.hidden) return;
  try {
    const n = new Notification(title, { body, icon: "icons/icon-192.png", tag: "km-" + title, renotify: true });
    n.onclick = () => {
      window.focus();
      onClick?.();
      n.close();
    };
  } catch (e) { /* некоторые браузеры требуют Service Worker — тогда просто без всплывающего окна */ }
}

export function setBadge(total) {
  document.title = total > 0 ? `(${total > 99 ? "99+" : total}) ${BASE_TITLE}` : BASE_TITLE;
  if ("setAppBadge" in navigator) {
    (total > 0 ? navigator.setAppBadge(total) : navigator.clearAppBadge()).catch(() => {});
  }
}
