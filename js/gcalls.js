// Групповые голосовые звонки (WebRTC, «сетка»: каждый участник соединён с каждым).
// Сигнализация через Firestore — тот же протокол, что в Android-версии:
//   gcalls/{groupId}                — текущая сессия: участники и «пульс» каждого
//   gcalls/{groupId}/signals/{id}   — offer / answer / ice между парой участников
// Тот, кто входит в звонок, отправляет offer всем, кто уже в нём, — встречных offer не бывает.
import { db, F } from "./fb.js";
import { ICE_SERVERS, MAX_CALL_PARTICIPANTS } from "./config.js";
import { emit } from "./bus.js";
import { startRing } from "./sound.js";
import { call as directCall } from "./calls.js";

const {
  doc, collection, query, where, onSnapshot, addDoc, deleteDoc, updateDoc,
  runTransaction, serverTimestamp, arrayUnion, arrayRemove, deleteField,
} = F;

const HEARTBEAT_MS = 15000;
const BEAT_TTL_MS = 90000;
const INVITE_WINDOW_MS = 45000;

/** Состояние моего звонка. peers: uid → 'connecting' | 'connected' | 'failed' */
export const gcall = { phase: "idle", groupId: null, groupName: "", selfUid: "", peers: new Map(), muted: false, joinedAt: 0, message: null };
// idle | joining | active | ended

/** Идущие звонки во всех моих группах (groupId → инфо) и приглашение в только что начавшийся звонок. */
export const active = new Map();
export const inviteState = { invite: null };

let myUid = null;
let listUnsub = null;
let tick = null;
let lastDocs = [];
const dismissed = new Set();
let stopRingSound = null;

// текущий звонок
let groupId = null;
let session = null;
let ended = true;
let docUnsub = null;
let sigUnsub = null;
let heartbeat = null;
let localStream = null;
let seenInDoc = new Set();
const peers = new Map(); // uid → { pc, audio, remoteSet }
const candBuf = new Map(); // uid → [candidate]
const disconnectTimers = new Map();
let queue = Promise.resolve();

export const isBusy = () => gcall.phase === "joining" || gcall.phase === "active";

function setState(patch) {
  Object.assign(gcall, patch);
  emit("gcall");
}

// ================================================================== слушатель звонков моих групп

export function startListening(uid) {
  if (myUid === uid && listUnsub) return;
  stopListening();
  myUid = uid;
  listUnsub = onSnapshot(
    query(collection(db, "gcalls"), where("members", "array-contains", uid)),
    (snap) => {
      lastDocs = snap.docs;
      recompute();
    },
    () => {}
  );
  tick = setInterval(recompute, 10000); // документ может не меняться, а «пульс» устаревать
}

export function stopListening() {
  listUnsub?.();
  listUnsub = null;
  clearInterval(tick);
  tick = null;
  if (isBusy()) leave();
  lastDocs = [];
  active.clear();
  clearInvite();
  myUid = null;
  emit("gcall");
}

function freshParticipants(data, now) {
  const parts = Array.isArray(data.participants) ? data.participants : [];
  const beats = data.beats || {};
  return parts.filter((uid) => {
    const t = beats[uid]?.toMillis?.();
    return t != null && now - t < BEAT_TTL_MS;
  });
}

function parseInfo(d, now) {
  const data = d.data({ serverTimestamps: "estimate" });
  if (data.status !== "active" || !data.session) return null;
  const fresh = freshParticipants(data, now);
  if (!fresh.length) return null;
  return {
    groupId: d.id,
    groupName: data.groupName || "Группа",
    session: data.session,
    startedBy: data.startedBy || "",
    startedAt: data.startedAt?.toMillis?.() ?? now,
    participants: fresh,
    members: Array.isArray(data.members) ? data.members : [],
  };
}

function recompute() {
  const now = Date.now();
  active.clear();
  lastDocs.forEach((d) => {
    const info = parseInfo(d, now);
    if (info) active.set(d.id, info);
  });
  evaluateInvite();
  emit("gcall");
}

// ================================================================== приглашение

export function evaluateInvite() {
  const now = Date.now();
  const directIdle = directCall.phase === "idle" || directCall.phase === "ended";
  const canRing = !!myUid && !isBusy() && directIdle;
  let candidate = null;
  if (canRing) {
    for (const info of active.values()) {
      if (
        !info.participants.includes(myUid) &&
        info.startedBy !== myUid &&
        !dismissed.has(`${info.groupId}:${info.session}`) &&
        now - info.startedAt < INVITE_WINDOW_MS
      ) {
        candidate = info;
        break;
      }
    }
  }
  const cur = inviteState.invite;
  if (!candidate) {
    if (cur) clearInvite();
  } else if (!cur || cur.groupId !== candidate.groupId || cur.session !== candidate.session) {
    inviteState.invite = candidate;
    stopRingSound?.();
    stopRingSound = startRing();
    emit("gcall");
  } else {
    inviteState.invite = candidate;
  }
}

function clearInvite() {
  inviteState.invite = null;
  stopRingSound?.();
  stopRingSound = null;
  emit("gcall");
}

export function dismissInvite() {
  const inv = inviteState.invite;
  if (!inv) return;
  dismissed.add(`${inv.groupId}:${inv.session}`);
  clearInvite();
}

export function acceptInvite() {
  const inv = inviteState.invite;
  if (!inv) return;
  clearInvite();
  join(inv.groupId, inv.groupName, inv.members);
}

// ================================================================== вход в звонок / выход

/** Начать групповой звонок или присоединиться к уже идущему. */
export async function join(gid, groupName, members) {
  const me = myUid;
  if (!me || isBusy()) return;
  if (directCall.phase !== "idle" && directCall.phase !== "ended") {
    setState({ phase: "ended", groupId: gid, groupName, selfUid: me, message: "Сначала завершите текущий звонок" });
    resetLater();
    return;
  }
  clearInvite();
  ended = false;
  groupId = gid;
  session = null;
  seenInDoc = new Set();
  queue = Promise.resolve();
  setState({ phase: "joining", groupId: gid, groupName, selfUid: me, peers: new Map(), muted: false, joinedAt: 0, message: null });
  try {
    // Микрофон запрашиваем до входа в сессию: если доступ запрещён, в звонок мы даже не попадём.
    localStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const r = await joinSession(gid, groupName, members, me);
    if (ended) return;
    if (r.full) {
      finish(`В звонке уже максимум участников (${MAX_CALL_PARTICIPANTS})`);
      return;
    }
    session = r.session;
    listenSignals(gid, me);
    listenDoc(gid, me);
    startHeartbeat(gid, me);
    setState({ phase: "active", joinedAt: Date.now(), peers: new Map(r.others.map((u) => [u, "connecting"])) });
    r.others.forEach((u) => offerTo(u));
  } catch (e) {
    const mic = e && (e.name === "NotAllowedError" || e.name === "NotFoundError");
    leave(mic ? "Нет доступа к микрофону. Разрешите его в настройках сайта" : "Не удалось подключиться к звонку");
  }
}

export function leave(reason = "Вы вышли из звонка") {
  const gid = groupId;
  const me = myUid;
  if (gid && me && !ended && session) {
    updateDoc(doc(db, "gcalls", gid), { participants: arrayRemove(me), [`beats.${me}`]: deleteField() }).catch(() => {});
  }
  finish(reason);
}

export function toggleMute() {
  const muted = !gcall.muted;
  localStream?.getAudioTracks().forEach((t) => (t.enabled = !muted));
  setState({ muted });
}

/** В одной транзакции: либо новая сессия звонка, либо добавляемся в идущую (исключает «двойной старт»). */
async function joinSession(gid, groupName, members, me) {
  const ref = doc(db, "gcalls", gid);
  const newSession = crypto.randomUUID();
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    const now = Date.now();
    const data = snap.exists() ? snap.data() : null;
    const fresh = data && data.status === "active" ? freshParticipants(data, now) : [];
    if (fresh.length) {
      const others = fresh.filter((u) => u !== me);
      if (others.length + 1 > MAX_CALL_PARTICIPANTS) return { session: "", others, full: true };
      tx.update(ref, { participants: arrayUnion(me), [`beats.${me}`]: serverTimestamp() });
      return { session: data.session || newSession, others, full: false };
    }
    tx.set(ref, {
      session: newSession,
      status: "active",
      groupName,
      members,
      startedBy: me,
      startedAt: serverTimestamp(),
      participants: [me],
      beats: { [me]: serverTimestamp() },
    });
    return { session: newSession, others: [], full: false };
  });
}

// ================================================================== сигнализация

function listenDoc(gid, me) {
  docUnsub?.();
  docUnsub = onSnapshot(
    doc(db, "gcalls", gid),
    (snap) => {
      if (ended || !snap.exists()) return;
      const data = snap.data({ serverTimestamps: "estimate" });
      if (data.session !== session) {
        finish("Звонок завершён"); // сессию заменили (нас сочли вылетевшими)
        return;
      }
      const others = new Set(freshParticipants(data, Date.now()).filter((u) => u !== me));
      const gone = [...seenInDoc].filter((u) => !others.has(u));
      seenInDoc = others;
      gone.forEach(closePeer);
      const map = new Map(gcall.peers);
      gone.forEach((u) => map.delete(u));
      others.forEach((u) => {
        if (!map.has(u)) map.set(u, "connecting");
      });
      setState({ peers: map });
    },
    () => {}
  );
}

function listenSignals(gid, me) {
  sigUnsub?.();
  sigUnsub = onSnapshot(
    query(collection(db, "gcalls", gid, "signals"), where("to", "==", me)),
    (snap) => {
      snap.docChanges().forEach((ch) => {
        if (ch.type !== "added") return;
        const d = ch.doc.data();
        deleteDoc(ch.doc.ref).catch(() => {}); // сигнал прочитан — убираем
        if (d.session !== session || !d.from || !d.type) return;
        // Обрабатываем строго по очереди: offer, ice и answer не должны перегонять друг друга.
        queue = queue.then(() => handleSignal(d)).catch(() => setPeer(d.from, "failed"));
      });
    },
    () => {}
  );
}

function sendSignal(to, type, payload = {}) {
  if (!groupId || !myUid || !session) return;
  addDoc(collection(db, "gcalls", groupId, "signals"), {
    from: myUid,
    to,
    type,
    session,
    createdAt: serverTimestamp(),
    ...payload,
  }).catch(() => {});
}

async function handleSignal(s) {
  if (ended) return;
  if (s.type === "offer") {
    if (!s.sdp) return;
    if (!gcall.peers.has(s.from)) {
      const map = new Map(gcall.peers);
      map.set(s.from, "connecting");
      setState({ peers: map });
    }
    const peer = createPeer(s.from);
    await peer.pc.setRemoteDescription({ type: "offer", sdp: s.sdp });
    peer.remoteSet = true;
    drainCandidates(s.from, peer);
    const answer = await peer.pc.createAnswer();
    await peer.pc.setLocalDescription(answer);
    sendSignal(s.from, "answer", { sdp: answer.sdp });
  } else if (s.type === "answer") {
    const peer = peers.get(s.from);
    if (!peer || !s.sdp) return;
    await peer.pc.setRemoteDescription({ type: "answer", sdp: s.sdp });
    peer.remoteSet = true;
    drainCandidates(s.from, peer);
  } else if (s.type === "ice") {
    if (!s.candidate) return;
    const ice = { candidate: s.candidate, sdpMid: s.sdpMid ?? null, sdpMLineIndex: s.sdpMLineIndex ?? 0 };
    const peer = peers.get(s.from);
    if (peer && peer.remoteSet) peer.pc.addIceCandidate(ice).catch(() => {});
    else {
      if (!candBuf.has(s.from)) candBuf.set(s.from, []);
      candBuf.get(s.from).push(ice);
    }
  }
}

function drainCandidates(uid, peer) {
  (candBuf.get(uid) || []).forEach((c) => peer.pc.addIceCandidate(c).catch(() => {}));
  candBuf.delete(uid);
}

// ================================================================== соединения

async function offerTo(uid) {
  try {
    const peer = createPeer(uid);
    const offer = await peer.pc.createOffer();
    await peer.pc.setLocalDescription(offer);
    sendSignal(uid, "offer", { sdp: offer.sdp });
  } catch (e) {
    setPeer(uid, "failed");
  }
}

function createPeer(uid) {
  releasePeer(uid); // участник вышел и зашёл снова — старое соединение заменяем
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  const peer = { pc, audio: null, remoteSet: false };
  localStream?.getAudioTracks().forEach((t) => pc.addTrack(t, localStream));
  pc.onicecandidate = (e) => {
    if (!e.candidate || ended || peers.get(uid) !== peer) return;
    sendSignal(uid, "ice", {
      sdpMid: e.candidate.sdpMid ?? null,
      sdpMLineIndex: e.candidate.sdpMLineIndex ?? 0,
      candidate: e.candidate.candidate,
    });
  };
  pc.ontrack = (e) => {
    if (!peer.audio) {
      peer.audio = document.createElement("audio");
      peer.audio.autoplay = true;
      peer.audio.playsInline = true;
      document.body.append(peer.audio);
    }
    peer.audio.srcObject = e.streams[0] || new MediaStream([e.track]);
    peer.audio.play().catch(() => {});
  };
  pc.oniceconnectionstatechange = () => {
    if (ended || peers.get(uid) !== peer) return;
    const s = pc.iceConnectionState;
    if (s === "connected" || s === "completed") {
      clearTimeout(disconnectTimers.get(uid));
      setPeer(uid, "connected");
    } else if (s === "disconnected") {
      setPeer(uid, "connecting");
      clearTimeout(disconnectTimers.get(uid));
      disconnectTimers.set(uid, setTimeout(() => setPeer(uid, "failed"), 15000));
    } else if (s === "failed") {
      setPeer(uid, "failed");
    }
  };
  peers.set(uid, peer);
  return peer;
}

function setPeer(uid, status) {
  if (!gcall.peers.has(uid)) return;
  const map = new Map(gcall.peers);
  map.set(uid, status);
  setState({ peers: map });
}

function releasePeer(uid) {
  clearTimeout(disconnectTimers.get(uid));
  disconnectTimers.delete(uid);
  const peer = peers.get(uid);
  if (!peer) return;
  peers.delete(uid);
  try { peer.pc.close(); } catch (e) {}
  if (peer.audio) {
    peer.audio.srcObject = null;
    peer.audio.remove();
  }
}

function closePeer(uid) {
  releasePeer(uid);
  candBuf.delete(uid);
}

function startHeartbeat(gid, me) {
  clearInterval(heartbeat);
  heartbeat = setInterval(() => {
    updateDoc(doc(db, "gcalls", gid), { [`beats.${me}`]: serverTimestamp() }).catch(() => {});
  }, HEARTBEAT_MS);
}

// ================================================================== завершение

function finish(reason) {
  if (ended) return;
  ended = true;
  clearInterval(heartbeat);
  heartbeat = null;
  docUnsub?.();
  docUnsub = null;
  sigUnsub?.();
  sigUnsub = null;
  [...peers.keys()].forEach(releasePeer);
  candBuf.clear();
  seenInDoc = new Set();
  localStream?.getTracks().forEach((t) => t.stop());
  localStream = null;
  const prev = { groupId: gcall.groupId, groupName: gcall.groupName, selfUid: gcall.selfUid };
  groupId = null;
  session = null;
  setState({ ...prev, phase: "ended", peers: new Map(), message: reason });
  resetLater();
}

function resetLater() {
  setTimeout(() => {
    if (gcall.phase === "ended") {
      setState({ phase: "idle", groupId: null, groupName: "", peers: new Map(), message: null });
      recompute();
    }
  }, 1500);
}
