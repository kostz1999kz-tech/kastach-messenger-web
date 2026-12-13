// Личные голосовые звонки (WebRTC). Сигнализация через Firestore — тот же протокол, что в Android-версии:
//   calls/{id} { callerId, calleeId, status, offer{type,sdp}, answer{type,sdp}, createdAt }
//   calls/{id}/candidates/{id} { from, sdpMid, sdpMLineIndex, candidate }
// Поэтому ПК и телефон звонят друг другу. Работает, пока вкладка открыта.
import { db, F } from "./fb.js";
import { ICE_SERVERS } from "./config.js";
import { emit } from "./bus.js";
import { startRing, startRingback } from "./sound.js";

const { doc, collection, query, where, onSnapshot, addDoc, setDoc, updateDoc, serverTimestamp } = F;

export const call = { phase: "idle", otherUid: null, muted: false, startedAt: 0, message: null };
// idle | outgoing | incoming | connecting | active | ended

/** Подставляется снаружи: true, если идёт групповой звонок. */
export let externalBusy = () => false;
export function setExternalBusy(fn) {
  externalBusy = fn;
}

let myUid = null;
let incomingUnsub = null;
let callId = null;
let isCaller = false;
let ended = true;
let pc = null;
let localStream = null;
let remoteAudio = null;
let pendingOffer = null;
let docReady = false;
let answerApplied = false;
const pendingCandidates = [];
let callUnsub = null;
let candUnsub = null;
let timeout = null;
let disconnectTimer = null;
let stopSound = null;

function set(patch) {
  Object.assign(call, patch);
  emit("call");
}

const isIdle = () => call.phase === "idle" || call.phase === "ended";

// ------------------------------------------------------------------ входящие

export function startListening(uid) {
  if (myUid === uid && incomingUnsub) return;
  stopListening();
  myUid = uid;
  incomingUnsub = onSnapshot(
    query(collection(db, "calls"), where("calleeId", "==", uid), where("status", "==", "ringing")),
    (snap) => {
      const d = snap.docs.find(isFresh);
      if (!d) return;
      if (!isIdle() || externalBusy()) {
        if (d.id !== callId) updateDoc(d.ref, { status: "declined" }).catch(() => {}); // занято
        return;
      }
      onIncoming(d);
    },
    () => {}
  );
}

export function stopListening() {
  incomingUnsub?.();
  incomingUnsub = null;
  if (!isIdle()) hangUp();
  myUid = null;
}

function isFresh(d) {
  const t = d.data({ serverTimestamps: "estimate" }).createdAt;
  const ms = t && t.toMillis ? t.toMillis() : null;
  return ms == null || Math.abs(Date.now() - ms) < 90000;
}

function onIncoming(d) {
  const data = d.data();
  const sdp = data.offer?.sdp;
  if (!sdp) return;
  pendingOffer = { type: "offer", sdp };
  callId = d.id;
  isCaller = false;
  ended = false;
  set({ phase: "incoming", otherUid: data.callerId, muted: false, startedAt: 0, message: null });
  stopSound?.();
  stopSound = startRing();
  watchCall(d.id);
  clearTimeout(timeout);
  // Если звонящий не отменил, а просто пропал — сами сбросим через минуту.
  timeout = setTimeout(() => {
    if (call.phase === "incoming") hangUp("Пропущенный вызов");
  }, 60000);
}

export async function accept() {
  const id = callId;
  if (!id || !pendingOffer || call.phase !== "incoming") return;
  clearTimeout(timeout);
  stopSound?.();
  stopSound = null;
  set({ phase: "connecting" });
  try {
    await setupPeer();
    await pc.setRemoteDescription(pendingOffer);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    docReady = true;
    flushCandidates();
    await updateDoc(doc(db, "calls", id), { status: "accepted", answer: { type: "answer", sdp: answer.sdp } });
    listenCandidates(id);
  } catch (e) {
    hangUp(micError(e) || "Не удалось принять звонок");
  }
}

// ------------------------------------------------------------------ исходящие

export async function startCall(otherUid) {
  if (!myUid || !isIdle() || externalBusy()) return;
  ended = false;
  isCaller = true;
  answerApplied = false;
  docReady = false;
  pendingCandidates.length = 0;
  set({ phase: "outgoing", otherUid, muted: false, startedAt: 0, message: null });
  stopSound?.();
  stopSound = startRingback();
  clearTimeout(timeout);
  timeout = setTimeout(() => {
    if (call.phase === "outgoing") hangUp("Нет ответа");
  }, 45000);
  try {
    await setupPeer();
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (ended) return;
    const ref = doc(collection(db, "calls"));
    callId = ref.id;
    await setDoc(ref, {
      callerId: myUid,
      calleeId: otherUid,
      status: "ringing",
      offer: { type: "offer", sdp: offer.sdp },
      createdAt: serverTimestamp(),
    });
    docReady = true;
    flushCandidates();
    watchCall(ref.id);
  } catch (e) {
    hangUp(micError(e) || "Не удалось начать звонок");
  }
}

function micError(e) {
  if (e && (e.name === "NotAllowedError" || e.name === "SecurityError")) return "Нет доступа к микрофону. Разрешите его в настройках сайта";
  if (e && e.name === "NotFoundError") return "Микрофон не найден";
  return null;
}

// ------------------------------------------------------------------ управление

export function hangUp(reason = "Звонок завершён") {
  const id = callId;
  if (id && !ended) {
    const status = call.phase === "incoming" ? "declined" : "ended";
    updateDoc(doc(db, "calls", id), { status }).catch(() => {});
  }
  finish(reason);
}

export function toggleMute() {
  const muted = !call.muted;
  localStream?.getAudioTracks().forEach((t) => (t.enabled = !muted));
  set({ muted });
}

// ------------------------------------------------------------------ сигнализация

function watchCall(id) {
  callUnsub?.();
  callUnsub = onSnapshot(
    doc(db, "calls", id),
    (snap) => {
      if (!snap.exists() || ended) return;
      switch (snap.data().status) {
        case "declined":
          if (isCaller) finish("Абонент отклонил вызов");
          break;
        case "ended":
          finish(call.phase === "incoming" ? "Пропущенный вызов" : "Звонок завершён");
          break;
        case "accepted":
          if (isCaller && !answerApplied) applyAnswer(snap.data());
          break;
      }
    },
    () => {}
  );
}

async function applyAnswer(data) {
  const sdp = data.answer?.sdp;
  if (!sdp) return;
  answerApplied = true;
  clearTimeout(timeout);
  stopSound?.();
  stopSound = null;
  try {
    await pc.setRemoteDescription({ type: "answer", sdp });
    set({ phase: "connecting" });
    listenCandidates(callId);
  } catch (e) {
    hangUp("Не удалось установить соединение");
  }
}

function listenCandidates(id) {
  candUnsub?.();
  candUnsub = onSnapshot(
    collection(db, "calls", id, "candidates"),
    (snap) => {
      snap.docChanges().forEach((ch) => {
        if (ch.type !== "added") return;
        const d = ch.doc.data();
        if (d.from === myUid || !d.candidate) return;
        pc?.addIceCandidate({ candidate: d.candidate, sdpMid: d.sdpMid ?? null, sdpMLineIndex: d.sdpMLineIndex ?? 0 }).catch(() => {});
      });
    },
    () => {}
  );
}

function sendCandidate(c) {
  if (!callId || !myUid) return;
  addDoc(collection(db, "calls", callId, "candidates"), {
    from: myUid,
    sdpMid: c.sdpMid ?? null,
    sdpMLineIndex: c.sdpMLineIndex ?? 0,
    candidate: c.candidate,
  }).catch(() => {});
}

function flushCandidates() {
  pendingCandidates.splice(0).forEach(sendCandidate);
}

// ------------------------------------------------------------------ WebRTC

async function setupPeer() {
  localStream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  localStream.getAudioTracks().forEach((t) => pc.addTrack(t, localStream));
  pc.onicecandidate = (e) => {
    if (!e.candidate) return;
    if (docReady) sendCandidate(e.candidate);
    else pendingCandidates.push(e.candidate);
  };
  pc.ontrack = (e) => {
    if (!remoteAudio) {
      remoteAudio = document.createElement("audio");
      remoteAudio.autoplay = true;
      remoteAudio.playsInline = true;
      document.body.append(remoteAudio);
    }
    remoteAudio.srcObject = e.streams[0] || new MediaStream([e.track]);
    remoteAudio.play().catch(() => {});
  };
  pc.oniceconnectionstatechange = () => {
    const s = pc.iceConnectionState;
    if (s === "connected" || s === "completed") {
      clearTimeout(disconnectTimer);
      if (call.phase !== "active") set({ phase: "active", startedAt: Date.now() });
    } else if (s === "disconnected") {
      clearTimeout(disconnectTimer);
      disconnectTimer = setTimeout(() => {
        if (pc && pc.iceConnectionState !== "connected" && pc.iceConnectionState !== "completed") hangUp("Связь потеряна");
      }, 8000);
    } else if (s === "failed") {
      hangUp("Не удалось установить соединение");
    }
  };
}

function finish(reason) {
  if (ended) return;
  ended = true;
  clearTimeout(timeout);
  clearTimeout(disconnectTimer);
  stopSound?.();
  stopSound = null;
  callUnsub?.();
  callUnsub = null;
  candUnsub?.();
  candUnsub = null;
  try { pc?.close(); } catch (e) {}
  pc = null;
  localStream?.getTracks().forEach((t) => t.stop());
  localStream = null;
  if (remoteAudio) {
    remoteAudio.srcObject = null;
    remoteAudio.remove();
    remoteAudio = null;
  }
  pendingCandidates.length = 0;
  pendingOffer = null;
  callId = null;
  docReady = false;
  set({ phase: "ended", message: reason });
  setTimeout(() => {
    if (call.phase === "ended") set({ phase: "idle", otherUid: null, message: null });
  }, 1500);
}
