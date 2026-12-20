// 공통 모듈: Firebase 초기화, 등급 정의, 유틸, 쿠지 뽑기/개봉 트랜잭션, 로그인 모달
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup,
  signInWithEmailAndPassword, createUserWithEmailAndPassword
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, doc, getDoc, setDoc, runTransaction, serverTimestamp, FieldPath
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

/* ---------- 등급 정의 ---------- */
export const GRADES = [
  { key: "A", color: "#d7263d", name: "희귀 카드",   desc: "구하기 어려운 희귀 카드", coins: 0 },
  { key: "B", color: "#ee6a2c", name: "일본판 카드", desc: "디자인이 괜찮은 일본판 카드", coins: 0 },
  { key: "C", color: "#d9a400", name: "일본판 카드", desc: "평범한 일본판 카드", coins: 0 },
  { key: "D", color: "#2e9e5b", name: "최고급 카드", desc: "디자인이 예쁘거나 평범한 최고급 카드", coins: 0 },
  { key: "E", color: "#178f88", name: "최고급 카드", desc: "디자인이 예쁘지 않은 최고급 카드", coins: 0 },
  { key: "F", color: "#2d6cdf", name: "150코인",     desc: "150코인 지급", coins: 150 },
  { key: "G", color: "#7b4fd6", name: "50코인",      desc: "50코인 지급", coins: 50 },
  { key: "H", color: "#8a8f98", name: "꽝",          desc: "별도 상품 없음", coins: 0 }
];
export const GRADE_KEYS = GRADES.map(g => g.key);
export const gradeOf = k => GRADES.find(g => g.key === k) || GRADES[GRADES.length - 1];

export const STATUS = { draft: "준비 중", open: "판매 중", paused: "일시정지", closed: "판매 종료" };
export const VOID = "__void__"; // 관리자가 재고에서 제거한 종이 표시

/* ---------- 유틸 ---------- */
export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export function toast(msg, type = "info", ms = 2800) {
  let box = document.getElementById("toast-box");
  if (!box) { box = document.createElement("div"); box.id = "toast-box"; document.body.appendChild(box); }
  const t = document.createElement("div");
  t.className = `toast toast-${type}`;
  t.textContent = msg;
  box.appendChild(t);
  requestAnimationFrame(() => t.classList.add("show"));
  setTimeout(() => { t.classList.remove("show"); setTimeout(() => t.remove(), 300); }, ms);
}

export function fmtDate(ts) {
  if (!ts) return "-";
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
export const tsMs = ts => (ts && ts.toMillis ? ts.toMillis() : 0);
export const wait = ms => new Promise(r => setTimeout(r, ms));

// 업로드 이미지를 축소해서 data URL로 변환 (Firestore 문서에 저장, Spark 요금제에서 Storage 불필요)
export function resizeImage(file, max = 600, quality = 0.82) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith("image/")) return reject(new Error("이미지 파일만 업로드할 수 있습니다."));
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const w = Math.round(img.width * s), h = Math.round(img.height * s);
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL("image/jpeg", quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("이미지를 읽을 수 없습니다.")); };
    img.src = url;
  });
}

export function randInt(n) {
  const a = new Uint32Array(1);
  const lim = Math.floor(0x100000000 / n) * n;
  let x;
  do { crypto.getRandomValues(a); x = a[0]; } while (x >= lim);
  return x % n;
}
export function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/* ---------- 사용자 ---------- */
export async function ensureUserDoc(user) {
  const ref = doc(db, "users", user.uid);
  const s = await getDoc(ref);
  if (!s.exists()) {
    const name = (user.displayName || (user.email || "").split("@")[0] || "사용자").slice(0, 30);
    await setDoc(ref, {
      displayName: name, email: user.email || "", coins: 0,
      createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
  }
}

export async function checkAdmin(uid) {
  try { return (await getDoc(doc(db, "admins", uid))).exists(); }
  catch { return false; }
}

/* ---------- 쿠지 뽑기 (1단계: 코인으로 구매 + 종이 확보) ----------
   쿠지 1회 가격만큼 코인을 차감하고 종이 번호를 확보한다. 결과는 읽지 않는다. 결과(티켓 문서)는 이 단계가 끝난 뒤
   본인에게만 읽기가 허용된다. 같은 종이를 동시에 고르면 한 명만 성공한다. */
export class KujiError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

export async function claimTicket(kid, n, uid, userName, kujiName) {
  const kref = doc(db, "kujis", kid);
  const cid = `${kid}_${n}`;
  const cref = doc(db, "claims", cid);
  const uref = doc(db, "users", uid);
  await runTransaction(db, async tx => {
    const ks = await tx.get(kref);
    if (!ks.exists()) throw new KujiError("not-found", "쿠지를 찾을 수 없습니다.");
    const us = await tx.get(uref);
    if (!us.exists()) throw new KujiError("no-user", "사용자 정보를 찾을 수 없습니다. 다시 로그인해 주세요.");
    const k = ks.data();
    const price = Math.max(0, Number(k.price) || 0);
    const coins = Number(us.data().coins) || 0;
    if (k.status !== "open") throw new KujiError("closed", "지금은 쿠지를 뽑을 수 없습니다.");
    if ((k.drawn || {})[n] !== undefined) throw new KujiError("taken", "방금 다른 분이 뽑은 종이입니다. 다른 종이를 골라주세요.");
    if (Number(n) >= k.totalTickets || (k.remaining || 0) <= 0) throw new KujiError("empty", "남은 쿠지가 없습니다.");
    if (coins < price) throw new KujiError("coins", `코인이 부족합니다. (1회 ${price.toLocaleString()}코인, 보유 ${coins.toLocaleString()}코인)`);
    tx.update(kref,
      new FieldPath("drawn", n), uid,
      "remaining", k.remaining - 1,
      "sold", (k.sold || 0) + 1,
      "lastDrawn", n,
      "updatedAt", serverTimestamp()
    );
    tx.set(cref, {
      uid, userName: String(userName || "").slice(0, 30), kujiId: kid, kujiName: String(kujiName || "").slice(0, 60),
      ticket: n, price, status: "pending", createdAt: serverTimestamp()
    });
    if (price > 0) {
      tx.update(uref, { coins: coins - price, lastClaim: cid, updatedAt: serverTimestamp() });
      tx.set(doc(db, "users", uid, "coinLogs", cid + "_buy"), {
        amount: -price, reason: `쿠지 구매${kujiName ? " - " + String(kujiName).slice(0, 60) : ""} No.${Number(n) + 1}`,
        kujiId: kid, createdAt: serverTimestamp()
      });
    }
  });
  return cid;
}

/* ---------- 쿠지 개봉 (2단계: 결과 확정) ----------
   종이를 다 뜯은 뒤 호출. 재고 차감, 보관함 추가, 코인 적립을 하나의 트랜잭션으로 처리한다.
   관리자 페이지의 '강제 개봉 처리'도 같은 함수를 사용한다. */
export async function finalizeClaim(cid) {
  const cref = doc(db, "claims", cid);
  return runTransaction(db, async tx => {
    const cs = await tx.get(cref);
    if (!cs.exists()) throw new Error("뽑기 기록을 찾을 수 없습니다.");
    const c = cs.data();
    if (c.status !== "pending") return { ...c, id: cid, already: true };

    const ts = await tx.get(doc(db, "kujis", c.kujiId, "tickets", String(c.ticket)));
    if (!ts.exists()) throw new Error("쿠지 종이 정보를 찾을 수 없습니다.");
    const prizeId = ts.data().prizeId;
    const pref = doc(db, "kujis", c.kujiId, "prizes", prizeId);
    const ps = await tx.get(pref);
    if (!ps.exists()) throw new Error("상품 정보를 찾을 수 없습니다.");
    const p = ps.data();
    const coins = Number(p.coins) || 0;
    const uref = doc(db, "users", c.uid);
    const us = coins > 0 ? await tx.get(uref) : null;

    const result = { prizeId, grade: p.grade, prizeName: p.name, coins };
    tx.update(cref, { status: "done", ...result, openedAt: serverTimestamp() });
    tx.update(pref, { remaining: (p.remaining || 0) - 1, lastClaim: cid, updatedAt: serverTimestamp() });
    tx.set(doc(db, "users", c.uid, "items", cid), {
      kujiId: c.kujiId, kujiName: c.kujiName || "", prizeId, grade: p.grade,
      name: p.name, description: p.description || "", coins, ticket: c.ticket,
      createdAt: serverTimestamp()
    });
    if (coins > 0) {
      const before = us && us.exists() ? (Number(us.data().coins) || 0) : 0;
      tx.set(uref, { coins: before + coins, lastClaim: cid, updatedAt: serverTimestamp() }, { merge: true });
      tx.set(doc(db, "users", c.uid, "coinLogs", cid), {
        amount: coins, reason: `${p.grade}상 당첨${c.kujiName ? " - " + c.kujiName : ""}`,
        kujiId: c.kujiId, createdAt: serverTimestamp()
      });
    }
    return { ...c, ...result, id: cid, prize: p };
  });
}

/* ---------- 모달 ---------- */
export function openModal(html, { wide = false } = {}) {
  const wrap = document.createElement("div");
  wrap.className = "modal";
  wrap.innerHTML = `<div class="modal-card${wide ? " wide" : ""}" role="dialog" aria-modal="true">
    <button class="modal-x" type="button" aria-label="닫기">&times;</button>${html}</div>`;
  document.body.appendChild(wrap);
  document.body.classList.add("modal-open");
  const close = () => {
    wrap.remove();
    if (!document.querySelector(".modal")) document.body.classList.remove("modal-open");
  };
  wrap.addEventListener("click", e => {
    if (e.target === wrap || e.target.closest(".modal-x")) close();
  });
  return { el: wrap.querySelector(".modal-card"), close };
}

const AUTH_ERR = {
  "auth/invalid-credential": "이메일 또는 비밀번호가 올바르지 않습니다.",
  "auth/wrong-password": "이메일 또는 비밀번호가 올바르지 않습니다.",
  "auth/user-not-found": "가입되지 않은 이메일입니다.",
  "auth/email-already-in-use": "이미 가입된 이메일입니다. 로그인해 주세요.",
  "auth/weak-password": "비밀번호는 6자 이상이어야 합니다.",
  "auth/invalid-email": "이메일 형식이 올바르지 않습니다.",
  "auth/popup-closed-by-user": "로그인 창이 닫혔습니다.",
  "auth/unauthorized-domain": "이 도메인이 Firebase 인증 허용 도메인에 등록되어 있지 않습니다.",
  "auth/too-many-requests": "시도가 너무 많습니다. 잠시 후 다시 시도해 주세요."
};

export function openAuthModal() {
  const m = openModal(`
    <h3 class="modal-title">로그인</h3>
    <p class="muted small">로그인하면 쿠지를 뽑고 보관함과 코인을 확인할 수 있습니다.</p>
    <button class="btn btn-outline btn-block" type="button" data-google>Google 계정으로 계속하기</button>
    <div class="divider"><span>또는 이메일</span></div>
    <form class="stack" data-form>
      <input class="input" type="email" name="email" placeholder="이메일" required autocomplete="email">
      <input class="input" type="password" name="pw" placeholder="비밀번호 (6자 이상)" required minlength="6" autocomplete="current-password">
      <p class="form-err" data-err></p>
      <div class="row-2">
        <button class="btn btn-primary" type="submit" data-mode="login">로그인</button>
        <button class="btn btn-ghost" type="submit" data-mode="signup">회원가입</button>
      </div>
    </form>`);
  const err = m.el.querySelector("[data-err]");
  const fail = e => { err.textContent = AUTH_ERR[e.code] || ("로그인 실패: " + (e.message || e.code)); };
  m.el.querySelector("[data-google]").onclick = async () => {
    try { await signInWithPopup(auth, new GoogleAuthProvider()); m.close(); } catch (e) { fail(e); }
  };
  m.el.querySelector("[data-form]").addEventListener("submit", async e => {
    e.preventDefault();
    const f = e.target, mode = e.submitter?.dataset.mode || "login";
    const email = f.email.value.trim(), pw = f.pw.value;
    err.textContent = "";
    try {
      if (mode === "signup") await createUserWithEmailAndPassword(auth, email, pw);
      else await signInWithEmailAndPassword(auth, email, pw);
      m.close();
    } catch (ex) { fail(ex); }
  });
  return m;
}
