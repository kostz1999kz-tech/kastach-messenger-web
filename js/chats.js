// Личные чаты — та же структура данных, что в Android-версии:
//   chats/{chatId}  { participants[2], lastMessage, lastMessageAt, lastSenderId, unread{uid}, lastRead{uid} }
//   chats/{chatId}/messages/{id}  { senderId, text, createdAt, [fileId, fileName, fileSize, fileMime] }
import { db, F } from "./fb.js";

const {
  doc, collection, onSnapshot, query, where, orderBy, limitToLast, limit, getDocs,
  writeBatch, deleteDoc, updateDoc, serverTimestamp, increment,
} = F;

export const chatId = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);

const chatRef = (id) => doc(db, "chats", id);
const toDate = (ts) => (ts && typeof ts.toDate === "function" ? ts.toDate() : null);

/** Все диалоги пользователя в реальном времени. cb(список), onError(e) */
export function observeChats(myUid, cb, onError) {
  return onSnapshot(
    query(collection(db, "chats"), where("participants", "array-contains", myUid)),
    (snap) => {
      const list = [];
      snap.forEach((d) => {
        const data = d.data({ serverTimestamps: "estimate" });
        const other = (data.participants || []).find((p) => p !== myUid);
        if (!other) return;
        list.push({
          kind: "direct",
          id: d.id,
          otherUid: other,
          lastMessage: data.lastMessage || "",
          lastMessageAt: toDate(data.lastMessageAt),
          lastSenderId: data.lastSenderId || "",
          unread: Number(data.unread?.[myUid] || 0),
        });
      });
      cb(list);
    },
    onError
  );
}

export function observeMessages(id, cb, onError) {
  return onSnapshot(
    query(collection(db, "chats", id, "messages"), orderBy("createdAt", "asc"), limitToLast(200)),
    { includeMetadataChanges: true },
    (snap) => cb(snap.docs.map(toMessage)),
    onError
  );
}

export function toMessage(d) {
  const x = d.data({ serverTimestamps: "estimate" });
  return {
    id: d.id,
    senderId: x.senderId || "",
    text: x.text || "",
    createdAt: toDate(x.createdAt),
    pending: d.metadata.hasPendingWrites,
    fileId: x.fileId || null,
    fileName: x.fileName || null,
    fileSize: Number(x.fileSize || 0),
    fileMime: x.fileMime || null,
  };
}

/** unreadForMe и время, когда собеседник читал диалог (для галочек «прочитано»). */
export function observeChatMeta(id, myUid, otherUid, cb) {
  return onSnapshot(
    chatRef(id),
    (snap) => {
      const d = snap.data() || {};
      cb({ unread: Number(d.unread?.[myUid] || 0), otherLastRead: toDate(d.lastRead?.[otherUid]) });
    },
    () => {}
  );
}

/**
 * Отправка: сообщение и обновление диалога одним batch. Диалог создаётся при первом сообщении;
 * id детерминирован, поэтому два пользователя всегда получают один и тот же диалог.
 */
export async function sendMessage(myUid, otherUid, text, extra = {}) {
  const id = chatId(myUid, otherUid);
  const chat = chatRef(id);
  const message = doc(collection(db, "chats", id, "messages"));
  const batch = writeBatch(db);
  batch.set(message, { senderId: myUid, text, createdAt: serverTimestamp(), ...extra });
  batch.set(
    chat,
    {
      participants: [myUid, otherUid].sort(),
      lastMessage: text.slice(0, 200),
      lastMessageAt: serverTimestamp(),
      lastSenderId: myUid,
      unread: { [otherUid]: increment(1) },
    },
    { merge: true }
  );
  await batch.commit();
}

export async function markRead(id, myUid) {
  await updateDoc(chatRef(id), { [`unread.${myUid}`]: 0, [`lastRead.${myUid}`]: serverTimestamp() });
}

/** Удаление своего сообщения (у обоих) и пересчёт «последнего сообщения». */
export async function deleteMessage(id, messageId) {
  const messages = collection(db, "chats", id, "messages");
  await deleteDoc(doc(messages, messageId));
  const snap = await getDocs(query(messages, orderBy("createdAt", "desc"), limit(1)));
  const last = snap.docs[0]?.data();
  const updates = { lastMessage: (last?.text || "").slice(0, 200), lastSenderId: last?.senderId || "" };
  if (last?.createdAt) updates.lastMessageAt = last.createdAt;
  await updateDoc(chatRef(id), updates);
}
