// ============================================================================
//  Настройки Kastach Messenger (веб-версия)
// ============================================================================

// 1) Конфиг веб-приложения Firebase.
//    Firebase Console → ⚙ Project settings → General → Your apps → Add app (</>) → скопируйте firebaseConfig сюда.
export const firebaseConfig = {
  apiKey: "AIzaSyBMwKDG44s1FZq8agKxVawewmCk-RwKWeA",
  authDomain: "kastach-messenger.firebaseapp.com",
  projectId: "kastach-messenger",
  storageBucket: "kastach-messenger.firebasestorage.app",
  messagingSenderId: "566751089250",
  appId: "1:566751089250:web:bd74bef4b24543d706f73b"
}

// 2) Файловый сервер (Google Apps Script) — тот же адрес, что и в Android-версии.
export const SCRIPT_URL =
  "https://script.google.com/macros/s/AKfycbxvG1G_Wo4Ip0DYFhQNPbmHp9WTSfA3nnx7c8iAo-exOC-rlMA8_-oPPVZjF9-NcyVE/exec";

// 3) Звонки. STUN бесплатный; если есть TURN-сервер, добавьте его сюда:
//    { urls: "turn:turn.example.com:3478", username: "...", credential: "..." }
export const ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }];

// Лимиты (должны совпадать с Android-версией, правилами Firestore и скриптом)
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const AUTO_IMAGE_MAX_BYTES = 3 * 1024 * 1024; // картинки до 3 МБ скачиваются сами для превью
export const RETENTION_DAYS = 30;
export const MAX_GROUP_MEMBERS = 30;
export const MAX_CALL_PARTICIPANTS = 6;

export const configured = !String(firebaseConfig.apiKey).startsWith("ВСТАВЬТЕ");
