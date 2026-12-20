// 사용자 페이지: 쿠지판 -> 쿠지 통 -> 종이 선택 -> 뜯기 -> 결과 -> 보관함
import {
  auth, db, GRADE_KEYS, gradeOf, STATUS, esc, toast, fmtDate, tsMs, wait,
  ensureUserDoc, checkAdmin, claimTicket, finalizeClaim, openModal, openAuthModal
} from "./common.js?v=4";
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  collection, doc, onSnapshot, query, where, getDoc, updateDoc, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const $ = (s, r = document) => r.querySelector(s);
// 실제 쿠지권 색상 (통 안의 종이 색 = 뽑은 쿠지권 색)
const TINTS = ["#b8a56a", "#1f6fc6", "#6a2d93", "#c8364b", "#2b8c62"];

const state = {
  user: null, userData: null, admin: false,
  kujis: [], kid: null, kuji: null,
  prizes: [], prizeMap: {}, prizesReady: Promise.resolve(),
  assets: {}, pending: [], items: [], coinLogs: [],
  view: "board", busy: false, draw: null, invFilter: "all"
};
const subs = {};
const paperEls = new Map();   // 티켓 번호 -> 종이 요소
const paperPos = new Map();   // 티켓 번호 -> 위치/각도/색 (화면 갱신 시 위치 유지)
const imgCache = new Map();   // 보관함용 상품 이미지 캐시
let resolvePrizes = null;

/* ================= 공통 화면 ================= */
function go(view) {
  // 1인당 한 번에 1장: 지금 뜯는 쿠지를 다 개봉하기 전에는 다른 화면으로 갈 수 없음
  if (state.draw && view !== "draw") { toast("지금 뜯고 있는 쿠지를 먼저 끝까지 개봉해 주세요."); return; }
  if (view === "box") {
    if (!state.kuji) return;
    const mine = otherPending();
    if (mine.length) { resumeClaim(mine[0]); return; }
  }
  state.view = view;
  for (const v of ["board", "box", "draw", "inventory"]) $("#view-" + v).hidden = v !== view;
  document.querySelectorAll(".nav-btn[data-nav]").forEach(b => {
    const target = b.dataset.nav;
    b.classList.toggle("active", target === view || (target === "board" && (view === "box" || view === "draw")));
  });
  if (view === "board") renderBoard();
  if (view === "box") syncPapers();
  if (view === "inventory") renderInventory();
  renderPendingBanner();
  window.scrollTo({ top: 0 });
}
document.addEventListener("click", e => {
  const b = e.target.closest("[data-nav]");
  if (b) { e.preventDefault(); go(b.dataset.nav); }
});

function renderHeader() {
  const u = state.user;
  $("#btn-login").hidden = !!u;
  $("#btn-logout").hidden = !u;
  $("#btn-name").hidden = !u;
  $("#coin-chip").hidden = !u;
  $("#nav-admin").hidden = !state.admin;
  if (u) {
    $("#btn-name").textContent = state.userData?.displayName || "내 정보";
    $("#coin-chip").textContent = `보유 코인 ${(state.userData?.coins || 0).toLocaleString()}`;
  }
}
$("#btn-login").onclick = () => openAuthModal();
$("#btn-logout").onclick = () => signOut(auth);
$("#btn-name").onclick = () => {
  const m = openModal(`
    <h3 class="modal-title">표시 이름 변경</h3>
    <p class="muted small">당첨 기록에 표시되는 이름입니다.</p>
    <form class="stack" data-f>
      <input class="input" name="n" maxlength="30" required value="${esc(state.userData?.displayName || "")}">
      <button class="btn btn-primary" type="submit">저장</button>
    </form>`);
  m.el.querySelector("[data-f]").addEventListener("submit", async e => {
    e.preventDefault();
    const name = e.target.n.value.trim().slice(0, 30);
    if (!name) return;
    try {
      await updateDoc(doc(db, "users", state.user.uid), { displayName: name, updatedAt: serverTimestamp() });
      m.close(); toast("이름을 변경했습니다.");
    } catch (ex) { toast("변경 실패: " + ex.message, "error"); }
  });
};

/* ================= 로그인 상태 ================= */
onAuthStateChanged(auth, async user => {
  for (const k of ["user", "pending", "items", "coins"]) { subs[k]?.(); subs[k] = null; }
  state.user = user;
  state.userData = null; state.pending = []; state.items = []; state.coinLogs = []; state.admin = false;
  if (user) {
    try { await ensureUserDoc(user); } catch (e) { console.error(e); }
    subs.user = onSnapshot(doc(db, "users", user.uid), s => { state.userData = s.data() || null; renderHeader(); if (state.view === "inventory") renderInventory(); if (state.view === "board") renderBoard(); });
    subs.pending = onSnapshot(
      query(collection(db, "claims"), where("uid", "==", user.uid), where("status", "==", "pending")),
      s => { state.pending = s.docs.map(d => ({ id: d.id, ...d.data() })); renderPendingBanner(); if (state.view === "board") renderBoard(); }
    );
    subs.items = onSnapshot(collection(db, "users", user.uid, "items"), s => {
      state.items = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => tsMs(b.createdAt) - tsMs(a.createdAt));
      if (state.view === "inventory") renderInventory();
    });
    subs.coins = onSnapshot(collection(db, "users", user.uid, "coinLogs"), s => {
      state.coinLogs = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => tsMs(b.createdAt) - tsMs(a.createdAt));
      if (state.view === "inventory") renderInventory();
    });
    state.admin = await checkAdmin(user.uid);
  }
  renderHeader(); renderPendingBanner();
  if (state.view === "inventory") renderInventory();
  if (state.view === "board") renderBoard();
});

/* ================= 쿠지 목록 / 선택 ================= */
const statusOrder = s => ({ open: 0, paused: 1, closed: 2 }[s] ?? 3);
onSnapshot(collection(db, "kujis"), s => {
  state.kujis = s.docs.map(d => ({ id: d.id, ...d.data() }))
    .filter(k => k.status && k.status !== "draft")
    .sort((a, b) => statusOrder(a.status) - statusOrder(b.status) || tsMs(b.createdAt) - tsMs(a.createdAt));
  if (!state.kid || !state.kujis.some(k => k.id === state.kid)) {
    const want = new URLSearchParams(location.search).get("k");
    const pick = state.kujis.find(k => k.id === want) || state.kujis.find(k => k.status === "open") || state.kujis[0];
    if (pick) selectKuji(pick.id); else { state.kid = null; }
  }
  state.kuji = state.kujis.find(k => k.id === state.kid) || null;
  renderKujiTabs();
  if (state.view === "board") renderBoard();
  if (state.view === "box") syncPapers();
}, err => {
  console.error(err);
  $("#board").innerHTML = `<div class="empty">데이터를 불러오지 못했습니다. Firebase 설정(js/firebase-config.js)과 보안 규칙을 확인해 주세요.</div>`;
});

function selectKuji(kid) {
  if (state.kid === kid) return;
  state.kid = kid;
  state.kuji = state.kujis.find(k => k.id === kid) || null;
  state.prizes = []; state.prizeMap = {};
  paperEls.forEach(el => el.remove()); paperEls.clear(); paperPos.clear();
  const url = new URL(location.href); url.searchParams.set("k", kid); history.replaceState(null, "", url);
  subs.prizes?.();
  state.prizesReady = new Promise(r => { resolvePrizes = r; });
  subs.prizes = onSnapshot(collection(db, "kujis", kid, "prizes"), s => {
    state.prizes = s.docs.map(d => ({ id: d.id, ...d.data() }));
    state.prizeMap = Object.fromEntries(state.prizes.map(p => [p.id, p]));
    resolvePrizes?.(); resolvePrizes = null;
    if (state.view === "board") renderBoard();
  });
  if (!(kid in state.assets)) {
    state.assets[kid] = {};
    getDoc(doc(db, "kujiAssets", kid)).then(s => {
      state.assets[kid] = s.exists() ? s.data() : {};
      if (state.view === "board" && state.kid === kid) renderBoard();
    }).catch(() => {});
  }
  renderKujiTabs();
}

function renderKujiTabs() {
  const el = $("#kuji-tabs");
  if (state.kujis.length < 2) { el.innerHTML = ""; return; }
  el.innerHTML = state.kujis.map(k =>
    `<button class="kuji-tab${k.id === state.kid ? " active" : ""}" type="button" data-kid="${k.id}">
      ${esc(k.name)}<small>${STATUS[k.status] || ""}</small></button>`).join("");
  el.querySelectorAll("[data-kid]").forEach(b => b.onclick = () => { selectKuji(b.dataset.kid); renderBoard(); });
}

/* ================= 1. 쿠지판 ================= */
function boardNumbers() {
  const k = state.kuji || {};
  const sold = k.sold || 0, remaining = k.remaining || 0;
  const opened = state.prizes.reduce((a, p) => a + ((p.quantity || 0) - (p.remaining || 0)), 0);
  return { sold, remaining, total: sold + remaining, pending: Math.max(0, sold - opened) };
}

function renderBoard() {
  const el = $("#board");
  const k = state.kuji;
  if (!k) { el.innerHTML = `<div class="empty">진행 중인 쿠지가 없습니다.</div>`; return; }
  const { sold, remaining, total } = boardNumbers();
  const banner = state.assets[k.id]?.boardImage;
  const accent = esc(k.accentColor || "#d7263d");
  const canDraw = k.status === "open" && remaining > 0;
  const price = Math.max(0, Number(k.price) || 0);
  const myCoins = state.userData?.coins || 0;
  const myPending = otherPending();

  let cta;
  if (myPending.length) cta = `<button class="btn btn-primary btn-lg" type="button" data-act="resume">뜯지 않은 쿠지 이어서 개봉하기</button>`;
  else if (canDraw && state.user && myCoins < price) cta = `<button class="btn btn-dark btn-lg" type="button" disabled>코인 부족 (1회 ${price.toLocaleString()}코인)</button>
    <span class="muted small">보유 ${myCoins.toLocaleString()}코인 · 코인은 관리자에게 지급받을 수 있습니다.</span>`;
  else if (canDraw) cta = `<button class="btn btn-primary btn-lg" type="button" data-nav="box">쿠지 뽑기 · ${price.toLocaleString()}코인</button>
    ${state.user ? "" : `<span class="muted small">쿠지를 뽑으려면 로그인이 필요합니다.</span>`}`;
  else cta = `<button class="btn btn-dark btn-lg" type="button" disabled>${remaining <= 0 ? "완판되었습니다" : (STATUS[k.status] || "판매 중지")}</button>`;

  const groups = GRADE_KEYS.map(g => ({
    g, items: state.prizes.filter(p => p.grade === g && (p.quantity || 0) > 0).sort((a, b) => (a.order || 0) - (b.order || 0))
  })).filter(x => x.items.length);

  el.innerHTML = `
  <div class="board-top" style="--accent:${accent}">
    <div class="bt-info">
      <span class="status-badge st-${k.status}">${STATUS[k.status] || ""}</span>
      <div class="bt-stats">
        <span>1회 <b class="price">${price.toLocaleString()}</b>코인</span>
        <span>전체 <b>${total}</b></span>
        <span>남은 쿠지 <b class="hl">${remaining}</b></span>
        <span>판매 <b>${sold}</b></span>
      </div>
    </div>
    <div class="bt-cta">${cta}</div>
  </div>
  <article class="kboard" style="--accent:${accent}">
    <div class="kboard-bg"${banner ? ` style="background-image:url('${banner}')"` : ""}></div>
    <div class="kboard-inner">
      <header class="kboard-head">
        <h1 class="kboard-title">${esc(k.name)}</h1>
        ${k.description ? `<p class="kboard-desc">${esc(k.description)}</p>` : ""}
      </header>
      <div class="kboard-grid">
        ${groups.map(gradeBlock).join("") || `<div class="empty span-all">등록된 상품이 없습니다.</div>`}
      </div>
    </div>
  </article>`;
  el.querySelector("[data-act=resume]")?.addEventListener("click", () => resumeClaim(myPending[0]));
}

// 실물 쿠지판의 등급 블록: 상품 사진 + 화살표/등급 + "N장" 탭 (당첨될 때마다 큰 숫자부터 떼어짐)
function gradeBlock({ g, items }) {
  const rem = items.reduce((a, p) => a + (p.remaining || 0), 0);
  const ini = items.reduce((a, p) => a + (p.quantity || 0), 0);
  const layout = ini <= 10 ? "v" : (ini <= 20 ? "h" : "h kg-l");
  const tabs = [];
  for (let i = ini; i >= 1; i--) tabs.push(`<span class="ktab${i > rem ? " torn" : ""}"><i>${i}</i>장</span>`);
  const fw = items.length === 1 ? 104 : items.length <= 3 ? 78 : 58;
  return `
  <section class="kg kg-${layout}${layout === "v" && items.length >= 3 ? " kg-wide" : ""}${rem <= 0 ? " soldout" : ""}" style="--fw:${fw}px;--rows:${Math.min(ini, 5)}">
    <div class="kg-figs">
      ${items.map(p => {
        const out = (p.remaining || 0) <= 0;
        return `<figure class="kg-fig${out ? " out" : ""}" title="${esc(p.description || p.name)}">
          <div class="kg-img">${p.image ? `<img src="${p.image}" alt="" loading="lazy">` : `<span class="ph">${g}</span>`}
            ${out ? `<span class="kg-out">SOLD OUT</span>` : ""}</div>
          <figcaption>${g}상 ${esc(p.name)}${items.length > 1 ? `<em>${p.remaining || 0}/${p.quantity || 0}</em>` : ""}${p.coins ? `<em>+${p.coins}코인</em>` : ""}</figcaption>
        </figure>`;
      }).join("")}
    </div>
    <div class="kg-panel">
      <div class="kg-label"><span class="kg-arrow" aria-hidden="true"></span><b>${g}</b><small>${rem}/${ini}</small></div>
      <div class="kg-tabs" aria-label="${g}상 남은 ${rem}장, 최초 ${ini}장">${tabs.join("")}</div>
      ${rem <= 0 ? `<span class="kg-stamp">SOLD OUT</span>` : ""}
    </div>
  </section>`;
}

/* ================= 2. 쿠지 통 ================= */
function paperSize(count) {
  const inner = $("#box-inner");
  const w = inner.clientWidth || 560, h = inner.clientHeight || 420;
  const per = (w * h) / Math.max(1, count);
  return Math.max(16, Math.min(50, Math.sqrt(per) * 1.15));
}

function syncPapers() {
  const k = state.kuji;
  const inner = $("#box-inner");
  if (!k) return;
  const drawn = k.drawn || {};
  const want = [];
  for (let i = 0; i < (k.totalTickets || 0); i++) {
    const n = String(i);
    if (drawn[n] === undefined) want.push(n);
  }
  const wantSet = new Set(want);
  for (const [n, el] of paperEls) {
    if (!wantSet.has(n) && !(state.draw && state.draw.n === n)) {
      el.classList.add("gone");
      setTimeout(() => el.remove(), 320);
      paperEls.delete(n);
    }
  }
  // 새 종이는 무작위 순서로 넣어서 번호와 위치가 연관되지 않게 한다
  const fresh = want.filter(n => !paperEls.has(n));
  for (let i = fresh.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [fresh[i], fresh[j]] = [fresh[j], fresh[i]]; }
  for (const n of fresh) {
    let pos = paperPos.get(n);
    if (!pos) {
      pos = {
        x: 7 + Math.random() * 86, y: 9 + Math.random() * 82,
        r: Math.round(-50 + Math.random() * 100), c: TINTS[Math.floor(Math.random() * TINTS.length)],
        z: 1 + Math.floor(Math.random() * 400)
      };
      paperPos.set(n, pos);
    }
    const b = document.createElement("button");
    b.type = "button";
    b.className = "paper";
    b.setAttribute("aria-label", "쿠지 종이");
    b.style.setProperty("--x", pos.x);
    b.style.setProperty("--y", pos.y);
    b.style.setProperty("--r", pos.r);
    b.style.setProperty("--c", pos.c);
    b.style.setProperty("--z", pos.z);
    b.addEventListener("click", () => pickPaper(n, b));
    inner.appendChild(b);
    paperEls.set(n, b);
  }
  inner.style.setProperty("--pw", paperSize(want.length) + "px");
  $("#box-count").textContent = want.length;
  $("#box-price").textContent = (Math.max(0, Number(k.price) || 0)).toLocaleString();

  let closed = inner.querySelector(".box-closed");
  const msg = want.length === 0 ? "통 안에 남은 쿠지가 없습니다." : (k.status !== "open" ? `현재 ${STATUS[k.status] || "판매 중지"} 상태입니다.` : "");
  if (msg) {
    if (!closed) { closed = document.createElement("div"); closed.className = "box-closed"; inner.appendChild(closed); }
    closed.textContent = msg;
  } else closed?.remove();
}
window.addEventListener("resize", () => {
  if (state.view === "box") $("#box-inner").style.setProperty("--pw", paperSize(paperEls.size) + "px");
});

async function pickPaper(n, el) {
  if (state.busy) return;
  if (!state.user) { toast("로그인 후 쿠지를 뽑을 수 있습니다."); openAuthModal(); return; }
  if (otherPending().length) { toast("아직 뜯지 않은 쿠지가 있습니다. 먼저 개봉해 주세요."); return; }
  if (state.kuji?.status !== "open") { toast("지금은 쿠지를 뽑을 수 없습니다.", "error"); return; }
  const price = Math.max(0, Number(state.kuji?.price) || 0);
  if ((state.userData?.coins || 0) < price) { toast(`코인이 부족합니다. (1회 ${price.toLocaleString()}코인)`, "error"); return; }

  state.busy = true;
  const inner = $("#box-inner");
  inner.classList.add("locked");
  el.classList.add("selected");
  const fly = flyOut(el);
  const kid = state.kid;
  let cid;
  try {
    cid = await claimTicket(kid, n, state.user.uid, state.userData?.displayName || "", state.kuji?.name || "");
  } catch (e) {
    console.error(e);
    await fly.cancel();
    el.classList.remove("selected");
    inner.classList.remove("locked");
    state.busy = false;
    toast(e.message || "쿠지를 뽑지 못했습니다.", "error");
    return;
  }
  state.draw = { cid, kid, n, tint: el.style.getPropertyValue("--c") || "#fff" };
  await fly.done;
  inner.classList.remove("locked");
  state.busy = false;
  startTear(state.draw);
  fly.remove();
}

// 종이가 통 밖으로 나오는 애니메이션
function flyOut(el) {
  const r = el.getBoundingClientRect();
  const rot = Number(el.style.getPropertyValue("--r")) || 0;
  const c = document.createElement("div");
  c.className = "paper paper-fly";
  c.style.setProperty("--c", el.style.getPropertyValue("--c"));
  c.style.left = r.left + r.width / 2 + "px";
  c.style.top = r.top + r.height / 2 + "px";
  c.style.width = el.offsetWidth + "px";
  c.style.height = el.offsetHeight + "px";
  document.body.appendChild(c);
  el.style.visibility = "hidden";
  const tx = innerWidth / 2 - (r.left + r.width / 2);
  const ty = innerHeight * 0.45 - (r.top + r.height / 2);
  const scale = Math.min(6, 220 / Math.max(20, el.offsetWidth));
  const anim = c.animate([
    { transform: `translate(-50%,-50%) rotate(${rot}deg) scale(1)` },
    { transform: `translate(-50%,-50%) translateY(-50px) rotate(${rot * 0.6}deg) scale(1.7)`, offset: 0.35 },
    { transform: `translate(calc(-50% + ${tx}px), calc(-50% + ${ty}px)) rotate(0deg) scale(${scale})`, opacity: 1 }
  ], { duration: 800, easing: "cubic-bezier(.25,.7,.2,1)", fill: "forwards" });
  return {
    done: anim.finished.catch(() => {}),
    remove: () => { c.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 200, fill: "forwards" }).finished.then(() => c.remove()); },
    cancel: async () => {
      try { await anim.finished; } catch {}
      anim.reverse();
      try { await anim.finished; } catch {}
      c.remove();
      el.style.visibility = "";
    }
  };
}

/* ================= 3. 쿠지 뜯기 ================= */
// 실제 쿠지권처럼 오른쪽 화살표 부분을 잡고 왼쪽으로 넘기면, 찢어진 테두리 안쪽의 결과 면이 나온다.
const tear = { p: 0, target: 0, dragging: false, done: false, nudging: false, startX: 0, startP: 0, moved: false };
const ticket = $("#ticket");
const cover = $("#tk-cover");

function hashStr(s) {
  let h = 2166136261;
  for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function seeded(seed) {
  let x = seed || 1;
  return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; };
}
function starPolygon(points = 14, inner = 0.8) {
  const a = [];
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 ? inner : 1, t = Math.PI * i / points - Math.PI / 2;
    a.push(`${(50 + 50 * r * Math.cos(t)).toFixed(1)}% ${(50 + 50 * r * Math.sin(t)).toFixed(1)}%`);
  }
  return `polygon(${a.join(",")})`;
}
// 찢어진 종이 테두리 모양
function raggedPolygon(rand, scale = 1) {
  const pts = [], step = 2.6, j = (m = 3) => (rand() * m * scale).toFixed(2);
  for (let x = 0; x <= 100; x += step) pts.push(`${x.toFixed(1)}% ${j()}%`);
  for (let y = 0; y <= 100; y += step * 0.8) pts.push(`${(100 - j(3.6)).toString()}% ${y.toFixed(1)}%`);
  for (let x = 100; x >= 0; x -= step) pts.push(`${x.toFixed(1)}% ${(100 - j()).toString()}%`);
  for (let y = 100; y >= 0; y -= step * 0.8) pts.push(`${j(3.6)}% ${y.toFixed(1)}%`);
  return `polygon(${pts.join(",")})`;
}
function barcode(rand) {
  const s = [];
  let x = 2;
  while (x < 98) {
    const w = 0.7 + rand() * 2.4, gap = 0.6 + rand() * 1.8;
    s.push(`transparent ${x.toFixed(2)}%`, `#111 ${x.toFixed(2)}%`, `#111 ${(x + w).toFixed(2)}%`, `transparent ${(x + w).toFixed(2)}%`);
    x += w + gap;
  }
  return `linear-gradient(90deg, ${s.join(",")})`;
}
$("#tkc-burst").style.clipPath = starPolygon();

function startTear(d) {
  state.draw = d;
  tear.p = 0; tear.target = 0; tear.done = false; tear.dragging = false; tear.nudging = false;
  ticket.querySelectorAll(".tk-crumb").forEach(c => c.remove());
  const tint = TINTS.includes((d.tint || "").trim()) ? d.tint.trim() : TINTS[hashStr(d.cid) % TINTS.length];
  ticket.className = "tk";
  ticket.style.setProperty("--tk", tint);
  cover.style.setProperty("--p", 0);
  cover.setAttribute("aria-valuenow", "0");
  $("#tear-bar").style.width = "0%";

  const rs = seeded(hashStr(d.cid)), rk = seeded(hashStr(d.kid));
  const L = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const store = Array.from({ length: 4 }, () => L[Math.floor(rk() * L.length)]).join("");
  const digits = n => Array.from({ length: n }, () => Math.floor(rs() * 10)).join("");
  $("#tkc-name").textContent = (state.kujis.find(x => x.id === d.kid) || state.kuji || {}).name || "";
  $("#tkc-store").textContent = store;
  $("#tkc-no").textContent = "No." + String(Number(d.n) + 1).padStart(4, "0");
  const tkKuji = state.kujis.find(x => x.id === d.kid) || state.kuji || {};
  $("#tkc-price").textContent = `1회 ${(Math.max(0, Number(tkKuji.price) || 0)).toLocaleString()}코인`;
  $("#tkc-bars").style.background = barcode(rs);
  $("#tkc-digits").textContent = "4 " + digits(6) + " " + digits(6);
  $("#tk-tear").style.clipPath = raggedPolygon(rs);
  cover.style.setProperty("--rag", raggedPolygon(rs, 0.45)); // 찢기 시작하면 겉면 가장자리도 거칠어짐
  $("#tki-code").textContent = store + "-" + digits(10);
  $("#tki-band").innerHTML = `<div class="tki-wait">끝까지 넘기면<br>결과가 나타납니다</div>`;

  $("#draw-guide").textContent = "오른쪽 화살표를 잡고 왼쪽으로 끌어서 쿠지 종이를 넘겨주세요.";
  $("#result").hidden = true;
  $("#result").innerHTML = "";
  go("draw");
}

/* ----- 거칠게 뜯기: 손가락을 그대로 따라가지 않고 '드득' 하며 한 칸씩 걸려 넘어간다 ----- */
let actx = null;
let soundOn = true;
try { soundOn = localStorage.getItem("kujiSound") !== "off"; } catch {}
function renderSoundBtn() { $("#btn-sound").textContent = soundOn ? "소리 켜짐" : "소리 꺼짐"; }
$("#btn-sound").onclick = () => {
  soundOn = !soundOn;
  try { localStorage.setItem("kujiSound", soundOn ? "on" : "off"); } catch {}
  renderSoundBtn();
};
renderSoundBtn();

// 판지 찢는 소리 (파일 없이 브라우저에서 합성)
function crackle(strength = 1) {
  if (!soundOn) return;
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === "suspended") actx.resume();
    const dur = (0.045 + Math.random() * 0.05) * strength;
    const n = Math.floor(actx.sampleRate * dur);
    const buf = actx.createBuffer(1, n, actx.sampleRate);
    const d = buf.getChannelData(0);
    let hold = 0;
    for (let i = 0; i < n; i++) {
      if (Math.random() < 0.04) hold = Math.random() * 2 - 1; // 섬유가 끊기는 딱딱 소리
      const env = Math.pow(1 - i / n, 1.6);
      d[i] = ((Math.random() * 2 - 1) * 0.45 + hold * 0.75) * env;
      hold *= 0.92;
    }
    const src = actx.createBufferSource(); src.buffer = buf;
    const bp = actx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 900 + Math.random() * 1500; bp.Q.value = 0.8;
    const g = actx.createGain(); g.gain.value = Math.min(0.9, 0.35 * strength);
    src.connect(bp).connect(g).connect(actx.destination);
    src.start();
  } catch {}
}

// 찢어질 때 튀는 판지 부스러기
function crumbs(count, atEnd = false) {
  const w = ticket.offsetWidth, h = ticket.offsetHeight;
  const ang = Math.min(90, tear.p * 1.78) * Math.PI / 180;
  const x = atEnd ? w * 0.5 : w * Math.cos(ang); // 지금 찢어지고 있는 지점
  const colors = [getComputedStyle(ticket).getPropertyValue("--tk").trim() || "#b8a56a", "#ece4d3", "#d9cdb4", "#c9a87c"];
  for (let i = 0; i < count; i++) {
    const c = document.createElement("i");
    c.className = "tk-crumb";
    const top = Math.random() < 0.5;
    const s = 2 + Math.random() * 4;
    c.style.cssText = `left:${x + (Math.random() - 0.5) * (atEnd ? w * 0.9 : 18)}px;top:${atEnd ? Math.random() * h : (top ? 10 : h - 22)}px;width:${s}px;height:${s * (0.5 + Math.random())}px;background:${colors[i % colors.length]}`;
    ticket.appendChild(c);
    const dx = (Math.random() - 0.5) * 70, dy = 40 + Math.random() * 110;
    c.animate([
      { transform: "translate(0,0) rotate(0deg)", opacity: 1 },
      { transform: `translate(${dx * 0.4}px,${-10 - Math.random() * 20}px) rotate(${Math.random() * 200}deg)`, opacity: 1, offset: 0.25 },
      { transform: `translate(${dx}px,${dy}px) rotate(${Math.random() * 540}deg)`, opacity: 0 }
    ], { duration: 650 + Math.random() * 400, easing: "cubic-bezier(.3,.1,.7,1)" }).finished.then(() => c.remove());
  }
}

// 한 칸 찢기: 종이가 툭 걸리며 넘어가고, 떨리고, 소리와 진동
function tick() {
  const step = 4 + Math.random() * 5;
  tear.p = Math.min(100, tear.p + step);
  if (tear.p >= 90) tear.p = 100;
  ticket.classList.add("tearing");
  cover.style.setProperty("--p", tear.p.toFixed(1));
  cover.style.setProperty("--jx", ((Math.random() - 0.5) * 4).toFixed(1) + "px");
  cover.style.setProperty("--jy", ((Math.random() - 0.5) * 3).toFixed(1) + "px");
  cover.style.setProperty("--jr", ((Math.random() - 0.5) * 2.4).toFixed(2) + "deg");
  cover.setAttribute("aria-valuenow", String(Math.round(tear.p)));
  $("#tear-bar").style.width = tear.p + "%";
  crackle(1 + Math.random() * 0.5);
  crumbs(2 + Math.floor(Math.random() * 3));
  try { navigator.vibrate?.(12); } catch {}
  if (tear.p >= 100) completeTear();
}

cover.addEventListener("pointerdown", e => {
  if (tear.done || !state.draw) return;
  tear.dragging = true; tear.moved = false;
  tear.startX = e.clientX; tear.startP = tear.p; tear.target = tear.p;
  ticket.classList.add("dragging");
  cover.setPointerCapture(e.pointerId);
});
cover.addEventListener("pointermove", e => {
  if (!tear.dragging || tear.done) return;
  const dx = tear.startX - e.clientX; // 왼쪽으로 끌수록 넘어감
  if (Math.abs(dx) > 5) tear.moved = true;
  // 판지라서 손가락보다 덜 따라오고(저항), 일정 거리마다 한 칸씩 툭 찢어짐
  tear.target = Math.max(tear.target, tear.startP + Math.max(0, dx) / (ticket.offsetWidth * 0.85) * 100 * 0.85);
  let guard = 0;
  while (!tear.done && tear.target - tear.p >= 6 && guard++ < 3) tick();
});
const endDrag = () => {
  if (!tear.dragging) return;
  tear.dragging = false;
  ticket.classList.remove("dragging");
  if (!tear.moved) nudgeTear(); // 탭하면 드드득 하고 조금 찢어짐
};
cover.addEventListener("pointerup", endDrag);
cover.addEventListener("pointercancel", () => { tear.dragging = false; ticket.classList.remove("dragging"); });
cover.addEventListener("keydown", e => {
  if (["ArrowLeft", "Enter", " "].includes(e.key)) { e.preventDefault(); nudgeTear(); }
});

function nudgeTear() {
  if (tear.done || tear.nudging) return;
  tear.nudging = true;
  let n = 0;
  const run = () => {
    if (tear.done || n++ >= 3) { tear.nudging = false; return; }
    tick();
    setTimeout(run, 70 + Math.random() * 60);
  };
  run();
}

async function completeTear() {
  if (tear.done) return;
  tear.done = true;
  ticket.classList.remove("dragging");
  // 마지막은 한 번에 확 뜯겨 나감
  crackle(2.6);
  setTimeout(() => crackle(2), 90);
  setTimeout(() => crackle(1.4), 170);
  crumbs(18, true);
  try { navigator.vibrate?.([20, 30, 40]); } catch {}
  ticket.classList.add("peeled");
  $("#draw-guide").textContent = "개봉 중...";
  await revealResult();
}

async function revealResult() {
  const d = state.draw;
  if (!d) return;
  let res;
  try {
    const [r] = await Promise.all([finalizeClaim(d.cid), wait(500)]);
    res = r;
  } catch (e) {
    console.error(e);
    $("#draw-guide").textContent = "결과를 확인하지 못했습니다.";
    const box = $("#result");
    box.hidden = false;
    box.innerHTML = `<div class="result-card"><p>네트워크 오류로 결과를 불러오지 못했습니다. 이 쿠지는 사라지지 않으니 다시 시도해 주세요.</p>
      <button class="btn btn-primary" type="button" data-retry>다시 시도</button></div>`;
    box.querySelector("[data-retry]").onclick = () => { box.hidden = true; $("#draw-guide").textContent = "개봉 중..."; revealResult(); };
    return;
  }
  if (d.kid === state.kid) await state.prizesReady;
  const p = state.prizeMap[res.prizeId] || res.prize || { name: res.prizeName, grade: res.grade, coins: res.coins };
  const g = gradeOf(res.grade || p.grade);
  $("#tki-band").style.setProperty("--gc", g.color);
  $("#tki-band").innerHTML = `
    <div class="tki-grade"><b>${g.key}</b><small>상</small></div>
    <div class="tki-prize">${esc(p.name || res.prizeName || "")}</div>`;
  ticket.classList.add("opened");
  $("#draw-guide").textContent = "개봉 완료!";
  await wait(1000);
  showResult(res, p, g);
  state.draw = null;
}

/* ================= 4. 결과 ================= */
function showResult(res, p, g) {
  const coins = Number(res.coins ?? p.coins) || 0;
  const box = $("#result");
  box.hidden = false;
  box.innerHTML = `
  <div class="result-card" style="--gc:${g.color}">
    <div class="result-grade">${g.key}상 당첨</div>
    <div class="result-img">${p.image ? `<img src="${p.image}" alt="">` : `<span class="ph">${g.key}</span>`}</div>
    <h2 class="result-name">${esc(p.name || res.prizeName || "")}</h2>
    ${p.description ? `<p class="result-desc">${esc(p.description)}</p>` : ""}
    ${coins ? `<p class="result-coins">+${coins.toLocaleString()} 코인 적립</p>` : ""}
    <p class="muted small">당첨 상품은 보관함에 자동으로 추가되었습니다.</p>
    <div class="result-actions">
      ${state.kuji?.status === "open" && (state.kuji?.remaining || 0) > 0 && state.kid === res.kujiId
        ? `<button class="btn btn-primary" type="button" data-nav="box">한 장 더 뽑기</button>` : ""}
      <button class="btn btn-ghost" type="button" data-nav="board">쿠지판 보기</button>
      <button class="btn btn-ghost" type="button" data-nav="inventory">보관함</button>
    </div>
  </div>`;
  box.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

/* ================= 개봉하지 않은 쿠지 이어서 뜯기 ================= */
function otherPending() {
  return state.pending.filter(c => !(state.draw && state.draw.cid === c.id));
}
function renderPendingBanner() {
  const el = $("#pending-banner");
  const list = otherPending();
  if (!list.length || state.view === "draw") { el.hidden = true; return; }
  el.hidden = false;
  el.innerHTML = `<span>아직 뜯지 않은 쿠지가 <b>${list.length}</b>장 있습니다.</span>
    <button class="btn btn-primary btn-sm" type="button">이어서 개봉하기</button>`;
  el.querySelector("button").onclick = () => resumeClaim(list[0]);
}
async function resumeClaim(c) {
  if (!c) return;
  if (state.kid !== c.kujiId) selectKuji(c.kujiId);
  startTear({ cid: c.id, kid: c.kujiId, n: String(c.ticket), tint: "" });
}

/* ================= 보관함 ================= */
async function prizeImage(kid, pid) {
  const key = kid + "/" + pid;
  if (kid === state.kid && state.prizeMap[pid]) return state.prizeMap[pid].image || "";
  if (imgCache.has(key)) return imgCache.get(key);
  const pr = getDoc(doc(db, "kujis", kid, "prizes", pid)).then(s => (s.exists() ? s.data().image || "" : "")).catch(() => "");
  imgCache.set(key, pr);
  return pr;
}

function renderInventory() {
  const el = $("#inventory");
  if (!state.user) {
    el.innerHTML = `<div class="empty">보관함을 보려면 로그인해 주세요.<br><br><button class="btn btn-primary" type="button" data-login>로그인</button></div>`;
    el.querySelector("[data-login]").onclick = () => openAuthModal();
    return;
  }
  const f = state.invFilter;
  const items = state.items.filter(i => f === "all" || i.grade === f);
  const counts = Object.fromEntries(GRADE_KEYS.map(g => [g, state.items.filter(i => i.grade === g).length]));
  el.innerHTML = `
  <div class="inv-head">
    <div>
      <h1 class="page-title">내 보관함</h1>
      <p class="muted small">당첨된 상품 ${state.items.length}개</p>
    </div>
    <div class="coin-box"><span>보유 코인</span><b>${(state.userData?.coins || 0).toLocaleString()}</b></div>
  </div>
  <div class="filter-row">
    <button class="chip${f === "all" ? " active" : ""}" type="button" data-f="all">전체 ${state.items.length}</button>
    ${GRADE_KEYS.filter(g => counts[g]).map(g => `<button class="chip${f === g ? " active" : ""}" type="button" data-f="${g}" style="--gc:${gradeOf(g).color}">${g}상 ${counts[g]}</button>`).join("")}
  </div>
  <div class="inv-grid">
    ${items.map(i => {
      const g = gradeOf(i.grade);
      return `<div class="inv-item" style="--gc:${g.color}">
        <div class="inv-img" data-img="${esc(i.kujiId)}/${esc(i.prizeId)}"><span class="ph">${g.key}</span></div>
        <div class="inv-body">
          <span class="grade-pill">${g.key}상</span>
          <div class="inv-name">${esc(i.name)}</div>
          ${i.coins ? `<div class="coin-tag">+${i.coins} 코인</div>` : ""}
          <div class="inv-meta">${esc(i.kujiName || "")}</div>
          <div class="inv-meta">${fmtDate(i.createdAt)}</div>
        </div>
      </div>`;
    }).join("") || `<div class="empty span-all">아직 당첨된 상품이 없습니다.</div>`}
  </div>
  <h2 class="section-title">코인 내역</h2>
  <div class="table-wrap">
    <table class="table">
      <thead><tr><th>일시</th><th>내용</th><th class="num">코인</th></tr></thead>
      <tbody>
        ${state.coinLogs.map(l => `<tr><td>${fmtDate(l.createdAt)}</td><td>${esc(l.reason || "")}</td>
          <td class="num ${l.amount < 0 ? "minus" : "plus"}">${l.amount > 0 ? "+" : ""}${(l.amount || 0).toLocaleString()}</td></tr>`).join("")
          || `<tr><td colspan="3" class="muted center">코인 내역이 없습니다.</td></tr>`}
      </tbody>
    </table>
  </div>`;
  el.querySelectorAll("[data-f]").forEach(b => b.onclick = () => { state.invFilter = b.dataset.f; renderInventory(); });
  el.querySelectorAll("[data-img]").forEach(async box => {
    const [kid, pid] = box.dataset.img.split("/");
    const src = await prizeImage(kid, pid);
    if (src && box.isConnected) box.innerHTML = `<img src="${src}" alt="" loading="lazy">`;
  });
}
