// Группы — та же структура данных, что в Android-версии:
//   groups/{id} { name, ownerId, members[], createdAt, lastMessage, lastMessageAt, lastSenderId, lastSenderName, unread{uid} }
//   groups/{id}/messages/{id}
import { db, F } from "./fb.js";
import { toMessage } from "./chats.js";
import { MAX_GROUP_MEMBERS } from "./config.js";

const {
  doc, collection, onSnapshot, query, where, orderBy, limitToLast, limit, getDocs, getDoc,
  writeBatch, deleteDoc, updateDoc, setDoc, runTransaction, serverTimestamp, increment, arrayUnion, arrayRemove,
} = F;

const groupRef = (id) => doc(db, "groups", id);
const toDate = (ts) => (ts && typeof ts.toDate === "function" ? ts.toDate() : null);
const DELETE_BATCH = 15; // лимит проверок правил Firestore на один batch

export function toGroup(snap, myUid) {
  if (!snap.exists()) return null;
  const d = snap.data({ serverTimestamps: "estimate" });
  if (!Array.isArray(d.members)) return null;
  return {
    kind: "group",
    id: snap.id,
    name: d.name || "Группа",
    ownerId: d.ownerId || "",
    members: d.members,
    lastMessage: d.lastMessage || "",
    lastMessageAt: toDate(d.lastMessageAt),
    lastSenderId: d.lastSenderId || "",
    lastSenderName: d.lastSenderName || "",
    unread: Number(d.unread?.[myUid] || 0),
  };
}

export function observeGroups(myUid, cb, onError) {
  return onSnapshot(
    query(collection(db, "groups"), where("members", "array-contains", myUid)),
    (snap) => cb(snap.docs.map((d) => toGroup(d, myUid)).filter(Boolean)),
    onError
  );
}

/** Одна группа; cb(null) — группы нет. Ошибка доступа означает, что пользователя исключили. */
export function observeGroup(id, myUid, cb, onError) {
  return onSnapshot(groupRef(id), (snap) => cb(toGroup(snap, myUid)), onError);
}

export function observeMessages(id, cb, onError) {
  return onSnapshot(
    query(collection(db, "groups", id, "messages"), orderBy("createdAt", "asc"), limitToLast(200)),
    { includeMetadataChanges: true },
    (snap) => cb(snap.docs.map(toMessage)),
    onError
  );
}

export async function createGroup(ownerUid, name, memberUids) {
  const ref = doc(collection(db, "groups"));
  const members = [...new Set([ownerUid, ...memberUids])];
  await setDoc(ref, {
    name: name.trim().slice(0, 40),
    ownerId: ownerUid,
    members,
    createdAt: serverTimestamp(),
    lastMessage: "",
    lastMessageAt: serverTimestamp(),
    lastSenderId: "",
    lastSenderName: "",
    unread: {},
  });
  return ref.id;
}

/** Сообщение и обновление группы (последнее сообщение, счётчики непрочитанных) одним batch. */
export async function sendMessage(gid, myUid, myName, memberUids, text, extra = {}) {
  const ref = groupRef(gid);
  const message = doc(collection(db, "groups", gid, "messages"));
  const batch = writeBatch(db);
  batch.set(message, { senderId: myUid, text, createdAt: serverTimestamp(), ...extra });
  const updates = {
    lastMessage: text.slice(0, 200),
    lastMessageAt: serverTimestamp(),
    lastSenderId: myUid,
    lastSenderName: (myName || "").slice(0, 40),
  };
  for (const uid of memberUids) if (uid !== myUid) updates[`unread.${uid}`] = increment(1);
  batch.update(ref, updates);
  await batch.commit();
}

export async function markRead(gid, myUid) {
  await updateDoc(groupRef(gid), { [`unread.${myUid}`]: 0 });
}

export async function deleteMessage(gid, messageId) {
  const messages = collection(db, "groups", gid, "messages");
  await deleteDoc(doc(messages, messageId));
  const snap = await getDocs(query(messages, orderBy("createdAt", "desc"), limit(1)));
  const last = snap.docs[0]?.data();
  const updates = { lastMessage: (last?.text || "").slice(0, 200), lastSenderId: last?.senderId || "" };
  if (last?.createdAt) updates.lastMessageAt = last.createdAt;
  await updateDoc(groupRef(gid), updates);
}

export async function membersOf(gid) {
  const snap = await getDoc(groupRef(gid));
  return new Set(Array.isArray(snap.data()?.members) ? snap.data().members : []);
}

export async function addMembers(gid, uids) {
  if (!uids.length) return;
  await updateDoc(groupRef(gid), { members: arrayUnion(...uids) });
}

export async function renameGroup(gid, name) {
  await updateDoc(groupRef(gid), { name: name.trim().slice(0, 40) });
}

export async function removeMember(gid, uid) {
  await updateDoc(groupRef(gid), { members: arrayRemove(uid) });
}

/** Удалить группу у всех (владелец): сначала сообщения небольшими пачками, затем сам документ. */
export async function deleteGroup(gid) {
  const messages = collection(db, "groups", gid, "messages");
  for (;;) {
    const snap = await getDocs(query(messages, limit(DELETE_BATCH)));
    if (snap.empty) break;
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  await deleteDoc(groupRef(gid));
}

/** Выйти из группы. Если вышел владелец — владельцем становится следующий участник. */
export async function leaveGroup(gid, myUid) {
  const ref = groupRef(gid);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const members = Array.isArray(snap.data()?.members) ? snap.data().members : [];
    const rest = members.filter((m) => m !== myUid);
    const updates = { members: rest };
    if (snap.data()?.ownerId === myUid && rest.length) updates.ownerId = rest[0];
    tx.update(ref, updates);
  });
}

export { MAX_GROUP_MEMBERS };
