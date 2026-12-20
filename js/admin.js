// 관리자 페이지: 쿠지/상품/재고/당첨/사용자·코인 관리
import {
  auth, db, GRADES, GRADE_KEYS, gradeOf, STATUS, VOID, esc, toast, fmtDate, tsMs,
  resizeImage, shuffle, checkAdmin, finalizeClaim, openModal, openAuthModal
} from "./common.js?v=4";
import { onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  collection, doc, onSnapshot, getDoc, getDocs, addDoc, setDoc, updateDoc, deleteDoc,
  writeBatch, runTransaction, serverTimestamp, increment, query, where, FieldPath
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const $ = (s, r = document) => r.querySelector(s);
const st = {
  user: null, tab: "kuji", sub: "info",
  kujis: [], kid: null, prizes: [], assets: {},
  claims: [], users: [],
  cf: { kuji: "all", status: "all", q: "" }, uq: ""
};
const subs = {};
const kuji = () => st.kujis.find(k => k.id === st.kid) || null;
const kref = kid => doc(db, "kujis", kid);
const pcol = kid => collection(db, "kujis", kid, "prizes");
const tcol = kid => collection(db, "kujis", kid, "tickets");

/* ================= 접근 권한 ================= */
$("#btn-logout").onclick = () => signOut(auth);

onAuthStateChanged(auth, async user => {
  Object.values(subs).forEach(u => u && u());
  st.user = user;
  $("#btn-logout").hidden = !user;
  $("#panel").hidden = true;
  $("#admin-nav").hidden = true;
  const gate = $("#gate");
  gate.hidden = false;
  if (!user) {
    gate.innerHTML = `<div class="gate-card"><h2>관리자 로그인</h2><p class="muted">관리자 계정으로 로그인해 주세요.</p>
      <button class="btn btn-primary" type="button" id="g-login">로그인</button></div>`;
    $("#g-login").onclick = () => openAuthModal();
    return;
  }
  if (!(await checkAdmin(user.uid))) {
    gate.innerHTML = `<div class="gate-card"><h2>접근 권한이 없습니다</h2>
      <p class="muted">이 계정은 관리자로 등록되어 있지 않습니다.</p>
      <p class="small">관리자로 등록하려면 Firebase 콘솔의 Firestore에서 <code>admins</code> 컬렉션에 아래 UID를 문서 ID로 하는 문서를 만들어 주세요.</p>
      <code class="uid-box">${esc(user.uid)}</code></div>`;
    return;
  }
  gate.hidden = true;
  $("#panel").hidden = false;
  $("#admin-nav").hidden = false;
  startAdmin();
});

function startAdmin() {
  subs.kujis = onSnapshot(collection(db, "kujis"), s => {
    st.kujis = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => tsMs(b.createdAt) - tsMs(a.createdAt));
    renderKujiList();
    if (st.kid && !kuji()) { st.kid = null; renderEditor(); }
    else if (st.kid && st.sub !== "stock") renderEditorHead();
    if (st.tab === "claims") renderClaims();
  });
  subs.claims = onSnapshot(collection(db, "claims"), s => {
    st.claims = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => tsMs(b.createdAt) - tsMs(a.createdAt));
    if (st.tab === "claims") renderClaims();
  });
  subs.users = onSnapshot(collection(db, "users"), s => {
    st.users = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => tsMs(b.createdAt) - tsMs(a.createdAt));
    if (st.tab === "users") renderUsers();
  });
}

document.querySelectorAll("[data-tab]").forEach(b => b.onclick = () => {
  st.tab = b.dataset.tab;
  document.querySelectorAll("[data-tab]").forEach(x => x.classList.toggle("active", x === b));
  for (const t of ["kuji", "claims", "users"]) $("#tab-" + t).hidden = t !== st.tab;
  if (st.tab === "claims") renderClaims();
  if (st.tab === "users") renderUsers();
});

/* 많은 문서를 나눠서 쓰기 */
async function commitOps(ops) {
  for (let i = 0; i < ops.length; i += 400) {
    const b = writeBatch(db);
    ops.slice(i, i + 400).forEach(fn => fn(b));
    await b.commit();
  }
}
async function guard(fn, okMsg) {
  try { await fn(); if (okMsg) toast(okMsg, "success"); }
  catch (e) { console.error(e); toast(e.message || "오류가 발생했습니다.", "error", 4000); }
}

/* ================= 쿠지 목록 ================= */
function renderKujiList() {
  $("#kuji-list").innerHTML = st.kujis.map(k => `
    <button class="kuji-li${k.id === st.kid ? " active" : ""}" type="button" data-kid="${k.id}">
      <span class="kl-name">${esc(k.name)}</span>
      <span class="kl-meta"><span class="status-badge sm st-${k.status}">${STATUS[k.status] || k.status}</span>
      ${k.ticketsGenerated ? `남은 ${k.remaining || 0} / ${(k.sold || 0) + (k.remaining || 0)}` : "통 미생성"}</span>
    </button>`).join("") || `<p class="muted small center">쿠지가 없습니다.</p>`;
  document.querySelectorAll("#kuji-list [data-kid]").forEach(b => b.onclick = () => selectKuji(b.dataset.kid));
}

function selectKuji(kid) {
  st.kid = kid;
  subs.prizes?.();
  st.prizes = [];
  subs.prizes = onSnapshot(pcol(kid), s => {
    st.prizes = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.order || 0) - (b.order || 0));
    if (st.sub === "prizes") renderPrizes();
    renderEditorHead();
  });
  if (!(kid in st.assets)) {
    st.assets[kid] = {};
    getDoc(doc(db, "kujiAssets", kid)).then(s => { st.assets[kid] = s.exists() ? s.data() : {}; if (st.sub === "info" && st.kid === kid) renderInfo(); });
  }
  renderKujiList();
  renderEditor();
}

document.addEventListener("click", e => {
  const a = e.target.closest("[data-act]");
  if (!a) return;
  const act = a.dataset.act;
  if (act === "kuji-new") createKuji();
});

async function createKuji() {
  await guard(async () => {
    const ref = await addDoc(collection(db, "kujis"), {
      name: "새 쿠지", description: "", status: "draft", accentColor: "#d7263d", targetTotal: 80, price: 100,
      ticketsGenerated: false, totalTickets: 0, remaining: 0, sold: 0, drawn: {},
      createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
    const b = writeBatch(db);
    GRADES.forEach((g, i) => b.set(doc(pcol(ref.id)), {
      grade: g.key, name: g.name, description: g.desc, image: "", coins: g.coins,
      quantity: 0, remaining: 0, order: i * 1000, createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    }));
    await b.commit();
    st.sub = "info";
    selectKuji(ref.id);
  }, "새 쿠지를 만들었습니다. A~H상 기본 상품이 추가되었습니다.");
}

/* ================= 쿠지 편집기 ================= */
function renderEditor() {
  const el = $("#kuji-editor");
  if (!kuji()) { el.innerHTML = `<div class="empty">왼쪽에서 쿠지를 선택하거나 새로 만들어 주세요.</div>`; return; }
  el.innerHTML = `<div id="ed-head"></div>
    <div class="subtabs">
      <button type="button" data-sub="info">기본 설정</button>
      <button type="button" data-sub="prizes">상품 관리</button>
      <button type="button" data-sub="stock">재고 관리</button>
    </div>
    <div id="sub-panel"></div>`;
  el.querySelectorAll("[data-sub]").forEach(b => b.onclick = () => { st.sub = b.dataset.sub; renderSub(); });
  renderEditorHead();
  renderSub();
}
function renderEditorHead() {
  const k = kuji(), h = $("#ed-head");
  if (!k || !h) return;
  const qty = st.prizes.reduce((a, p) => a + (p.quantity || 0), 0);
  h.innerHTML = `<div class="ed-head"><h2>${esc(k.name)}</h2><span class="status-badge st-${k.status}">${STATUS[k.status]}</span>
    <span class="muted small">1회 ${(Number(k.price) || 0).toLocaleString()}코인 · ${k.ticketsGenerated ? `전체 ${(k.sold || 0) + (k.remaining || 0)} · 남은 ${k.remaining || 0} · 판매 ${k.sold || 0}` : `상품 수량 합계 ${qty}장 · 쿠지 통 미생성`}</span>
    <a class="btn btn-ghost btn-sm" href="./?k=${k.id}" target="_blank" rel="noopener">사이트에서 보기</a></div>`;
}
function renderSub() {
  document.querySelectorAll("[data-sub]").forEach(b => b.classList.toggle("active", b.dataset.sub === st.sub));
  if (st.sub === "info") renderInfo();
  if (st.sub === "prizes") renderPrizes();
  if (st.sub === "stock") renderStock();
}

/* ----- 기본 설정 ----- */
function renderInfo() {
  const k = kuji(), el = $("#sub-panel");
  if (!k || !el) return;
  const banner = st.assets[k.id]?.boardImage || "";
  el.innerHTML = `
  <form class="card form-grid" id="f-info">
    <label class="span-2">쿠지 이름<input class="input" name="name" maxlength="60" required value="${esc(k.name)}"></label>
    <label class="span-2">설명<textarea class="input" name="description" rows="3" maxlength="500">${esc(k.description || "")}</textarea></label>
    <label>진행 상태
      <select class="input" name="status">
        ${Object.entries(STATUS).map(([v, t]) => `<option value="${v}"${k.status === v ? " selected" : ""}>${t}</option>`).join("")}
      </select>
      <small class="muted">판매 중으로 바꾸려면 먼저 재고 관리에서 쿠지 통을 만들어야 합니다.</small>
    </label>
    <label>1회 가격 (코인)
      <input class="input" type="number" name="price" min="0" step="1" required value="${Number(k.price) || 0}">
      <small class="muted">사용자가 쿠지 1장을 뽑을 때 차감되는 코인입니다.</small>
    </label>
    <label>목표 전체 수량
      <input class="input" type="number" name="targetTotal" min="0" value="${k.targetTotal || 0}">
      <small class="muted">상품 수량 합계와 비교용입니다. 실제 수량은 상품별 수량의 합입니다.</small>
    </label>
    <label>쿠지판 강조 색상<input class="input color" type="color" name="accentColor" value="${esc(k.accentColor || "#d7263d")}"></label>
    <div class="span-2">
      <div class="label">쿠지판 배너 이미지</div>
      <div class="banner-edit">
        ${banner ? `<img src="${banner}" alt="">` : `<div class="ph-box">이미지 없음</div>`}
        <div class="stack">
          <input type="file" accept="image/*" id="banner-file">
          ${banner ? `<button class="btn btn-ghost btn-sm" type="button" id="banner-del">배너 삭제</button>` : ""}
        </div>
      </div>
    </div>
    <div class="span-2 form-actions"><button class="btn btn-primary" type="submit">저장</button></div>
  </form>
  <div class="card danger-zone">
    <div><b>쿠지 복제</b><p class="muted small">이름, 설명, 상품 구성을 그대로 복사해 새 쿠지(준비 중)를 만듭니다.</p></div>
    <button class="btn btn-ghost" type="button" id="kuji-dup">복제</button>
  </div>
  <div class="card danger-zone">
    <div><b>쿠지 삭제</b><p class="muted small">한 장도 판매되지 않은 쿠지만 삭제할 수 있습니다.</p></div>
    <button class="btn btn-danger" type="button" id="kuji-del">삭제</button>
  </div>`;

  $("#f-info").addEventListener("submit", e => {
    e.preventDefault();
    const f = e.target;
    const status = f.status.value;
    guard(async () => {
      const cur = (await getDoc(kref(k.id))).data();
      if (status === "open" && !cur.ticketsGenerated) throw new Error("먼저 재고 관리에서 쿠지 통을 만들어 주세요.");
      if (status === "open" && (cur.remaining || 0) <= 0) throw new Error("남은 쿠지가 없어 판매를 시작할 수 없습니다.");
      if (status === "draft" && cur.ticketsGenerated && (cur.sold || 0) > 0) throw new Error("판매가 시작된 쿠지는 준비 중으로 되돌릴 수 없습니다.");
      await updateDoc(kref(k.id), {
        name: f.name.value.trim() || "이름 없음", description: f.description.value.trim(),
        status, price: Math.max(0, parseInt(f.price.value, 10) || 0), accentColor: f.accentColor.value, targetTotal: Math.max(0, parseInt(f.targetTotal.value, 10) || 0),
        updatedAt: serverTimestamp()
      });
    }, "저장했습니다.");
  });
  $("#banner-file").onchange = e => guard(async () => {
    const file = e.target.files[0]; if (!file) return;
    const url = await resizeImage(file, 1200, 0.8);
    await setDoc(doc(db, "kujiAssets", k.id), { boardImage: url, updatedAt: serverTimestamp() });
    st.assets[k.id] = { boardImage: url }; renderInfo();
  }, "배너를 저장했습니다.");
  $("#banner-del")?.addEventListener("click", () => guard(async () => {
    await setDoc(doc(db, "kujiAssets", k.id), { boardImage: "", updatedAt: serverTimestamp() });
    st.assets[k.id] = { boardImage: "" }; renderInfo();
  }, "배너를 삭제했습니다."));
  $("#kuji-dup").onclick = () => duplicateKuji(k);
  $("#kuji-del").onclick = () => deleteKuji(k);
}

async function duplicateKuji(k) {
  await guard(async () => {
    const ref = await addDoc(collection(db, "kujis"), {
      name: k.name + " (복제)", description: k.description || "", status: "draft",
      accentColor: k.accentColor || "#d7263d", targetTotal: k.targetTotal || 0, price: Number(k.price) || 0,
      ticketsGenerated: false, totalTickets: 0, remaining: 0, sold: 0, drawn: {},
      createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
    const ps = await getDocs(pcol(k.id));
    const ops = ps.docs.map(d => b => {
      const p = d.data();
      b.set(doc(pcol(ref.id)), {
        grade: p.grade, name: p.name, description: p.description || "", image: p.image || "",
        coins: Number(p.coins) || 0, quantity: p.quantity || 0, remaining: 0, order: p.order || 0,
        createdAt: serverTimestamp(), updatedAt: serverTimestamp()
      });
    });
    const asset = st.assets[k.id]?.boardImage;
    if (asset) ops.push(b => b.set(doc(db, "kujiAssets", ref.id), { boardImage: asset, updatedAt: serverTimestamp() }));
    await commitOps(ops);
    selectKuji(ref.id);
  }, "쿠지를 복제했습니다.");
}

async function deleteKuji(k) {
  const fresh = (await getDoc(kref(k.id))).data();
  if ((fresh.sold || 0) > 0 || st.claims.some(c => c.kujiId === k.id)) {
    toast("판매 기록이 있는 쿠지는 삭제할 수 없습니다. 판매 종료 상태로 바꿔주세요.", "error", 4000); return;
  }
  if (!confirm(`'${k.name}' 쿠지와 모든 상품/종이 데이터를 삭제합니다. 되돌릴 수 없습니다. 계속할까요?`)) return;
  await guard(async () => {
    const [ts, ps] = await Promise.all([getDocs(tcol(k.id)), getDocs(pcol(k.id))]);
    const ops = [...ts.docs, ...ps.docs].map(d => b => b.delete(d.ref));
    ops.push(b => b.delete(doc(db, "kujiAssets", k.id)));
    await commitOps(ops);
    subs.prizes?.(); subs.prizes = null;
    await deleteDoc(kref(k.id));
    st.kid = null; renderEditor();
  }, "쿠지를 삭제했습니다.");
}

/* ----- 상품 관리 ----- */
function renderPrizes() {
  const k = kuji(), el = $("#sub-panel");
  if (!k || !el) return;
  el.innerHTML = `
  ${k.ticketsGenerated ? `<div class="notice small">쿠지 통이 이미 만들어져서 상품 수량은 <b>재고 관리</b>에서만 조정할 수 있습니다. 이름, 설명, 이미지, 코인은 언제든 수정할 수 있습니다.</div>` : ""}
  ${GRADES.map(g => {
    const items = st.prizes.filter(p => p.grade === g.key);
    const qty = items.reduce((a, p) => a + (p.quantity || 0), 0);
    return `<div class="card admin-grade" style="--gc:${g.color}">
      <div class="ag-head">
        <span class="grade-pill">${g.key}상</span>
        <span class="muted small">상품 ${items.length}종 · 수량 ${qty}장</span>
        <button class="btn btn-ghost btn-sm" type="button" data-padd="${g.key}">상품 추가</button>
      </div>
      <div class="ag-items">
        ${items.map(p => `<div class="ag-item">
          <div class="ag-img">${p.image ? `<img src="${p.image}" alt="">` : `<span class="ph">${g.key}</span>`}</div>
          <div class="ag-info">
            <b>${esc(p.name)}</b>
            <span class="muted small">${esc(p.description || "")}</span>
            <span class="small">수량 ${p.quantity || 0}${k.ticketsGenerated ? ` · 남은 ${p.remaining || 0}` : ""}${p.coins ? ` · ${p.coins}코인` : ""}</span>
          </div>
          <div class="ag-btns">
            <button class="btn btn-ghost btn-sm" type="button" data-pedit="${p.id}">수정</button>
            <button class="btn btn-danger btn-sm" type="button" data-pdel="${p.id}">삭제</button>
          </div>
        </div>`).join("") || `<p class="muted small">등록된 상품이 없습니다.</p>`}
      </div>
    </div>`;
  }).join("")}`;
  el.querySelectorAll("[data-padd]").forEach(b => b.onclick = () => prizeModal(null, b.dataset.padd));
  el.querySelectorAll("[data-pedit]").forEach(b => b.onclick = () => prizeModal(st.prizes.find(p => p.id === b.dataset.pedit)));
  el.querySelectorAll("[data-pdel]").forEach(b => b.onclick = () => deletePrize(st.prizes.find(p => p.id === b.dataset.pdel)));
}

function prizeModal(p, grade) {
  const k = kuji();
  const isNew = !p;
  const g0 = gradeOf(p ? p.grade : grade);
  let image = p?.image || "";
  const qtyLocked = k.ticketsGenerated;
  const m = openModal(`
    <h3 class="modal-title">${isNew ? "상품 추가" : "상품 수정"}</h3>
    <form class="form-grid" data-f>
      <label>등급<select class="input" name="grade">${GRADE_KEYS.map(x => `<option value="${x}"${x === g0.key ? " selected" : ""}>${x}상</option>`).join("")}</select></label>
      <label>지급 코인<input class="input" type="number" name="coins" min="0" value="${p ? (p.coins || 0) : g0.coins}"></label>
      <label class="span-2">상품명<input class="input" name="name" maxlength="60" required value="${esc(p ? p.name : g0.name)}"></label>
      <label class="span-2">설명<textarea class="input" name="description" rows="2" maxlength="300">${esc(p ? (p.description || "") : g0.desc)}</textarea></label>
      <label>수량<input class="input" type="number" name="quantity" min="0" value="${p ? (p.quantity || 0) : 1}" ${qtyLocked ? "disabled" : ""}>
        ${qtyLocked ? `<small class="muted">${isNew ? "새 상품은 0장으로 추가됩니다. 재고 관리에서 수량을 추가해 주세요." : "재고 관리에서 조정하세요."}</small>` : ""}</label>
      <div class="span-2">
        <div class="label">상품 이미지</div>
        <div class="img-edit">
          <div class="img-prev" data-prev></div>
          <div class="stack">
            <input type="file" accept="image/*" data-file>
            <input class="input" name="imageUrl" placeholder="또는 이미지 주소(URL) 붙여넣기">
            <button class="btn btn-ghost btn-sm" type="button" data-imgdel>이미지 제거</button>
          </div>
        </div>
      </div>
      <p class="form-err span-2" data-err></p>
      <div class="span-2 form-actions"><button class="btn btn-primary" type="submit">${isNew ? "추가" : "저장"}</button></div>
    </form>`, { wide: true });
  const f = m.el.querySelector("[data-f]");
  const prev = () => { m.el.querySelector("[data-prev]").innerHTML = image ? `<img src="${esc(image)}" alt="">` : `<span class="ph">${f.grade.value}</span>`; };
  prev();
  let coinsTouched = !isNew;
  f.coins.addEventListener("input", () => { coinsTouched = true; });
  f.grade.addEventListener("change", () => { if (!coinsTouched) f.coins.value = gradeOf(f.grade.value).coins; prev(); });
  m.el.querySelector("[data-file]").onchange = async e => {
    try { image = await resizeImage(e.target.files[0], 600, 0.82); prev(); }
    catch (ex) { m.el.querySelector("[data-err]").textContent = ex.message; }
  };
  f.imageUrl.addEventListener("change", () => { const v = f.imageUrl.value.trim(); if (/^https?:\/\//.test(v)) { image = v; prev(); } });
  m.el.querySelector("[data-imgdel]").onclick = () => { image = ""; f.imageUrl.value = ""; prev(); };
  f.addEventListener("submit", e => {
    e.preventDefault();
    const data = {
      grade: f.grade.value, name: f.name.value.trim() || "상품", description: f.description.value.trim(),
      coins: Math.max(0, parseInt(f.coins.value, 10) || 0), image, updatedAt: serverTimestamp()
    };
    guard(async () => {
      if (!qtyLocked) {
        const q = Math.max(0, parseInt(f.quantity.value, 10) || 0);
        data.quantity = q; data.remaining = q;
      }
      if (isNew) {
        if (qtyLocked) { data.quantity = 0; data.remaining = 0; }
        const maxOrder = st.prizes.reduce((a, x) => Math.max(a, x.order || 0), 0);
        await addDoc(pcol(k.id), { ...data, order: maxOrder + 1, createdAt: serverTimestamp() });
      } else {
        await updateDoc(doc(pcol(k.id), p.id), data);
      }
      m.close();
    }, isNew ? "상품을 추가했습니다." : "상품을 저장했습니다.");
  });
}

async function deletePrize(p) {
  const k = kuji();
  if (k.ticketsGenerated && (p.quantity || 0) > 0) {
    toast("쿠지 통이 만들어진 뒤에는 수량이 0인 상품만 삭제할 수 있습니다. 재고 관리에서 남은 수량을 먼저 제거해 주세요.", "error", 5000);
    return;
  }
  if (!confirm(`'${p.name}' 상품을 삭제할까요?`)) return;
  await guard(() => deleteDoc(doc(pcol(k.id), p.id)), "상품을 삭제했습니다.");
}

/* ----- 재고 관리 ----- */
async function loadTickets(kid) {
  const s = await getDocs(tcol(kid));
  const map = {};
  s.docs.forEach(d => { map[d.id] = d.data().prizeId; });
  return map;
}

async function renderStock() {
  const k0 = kuji(), el = $("#sub-panel");
  if (!k0 || !el) return;
  el.innerHTML = `<div class="empty">재고 정보를 불러오는 중...</div>`;
  const k = { id: k0.id, ...(await getDoc(kref(k0.id))).data() };
  const prizes = (await getDocs(pcol(k.id))).docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => GRADE_KEYS.indexOf(a.grade) - GRADE_KEYS.indexOf(b.grade) || (a.order || 0) - (b.order || 0));
  const qtySum = prizes.reduce((a, p) => a + (p.quantity || 0), 0);
  if (st.kid !== k.id || st.sub !== "stock") return;

  if (!k.ticketsGenerated) {
    el.innerHTML = `
    <div class="card">
      <h3>쿠지 통 만들기</h3>
      <p>상품별 수량만큼 쿠지 종이를 만들고, 각 종이에 당첨 등급을 무작위로 미리 배정합니다. 사용자는 이 종이 중 하나를 골라 뜯게 됩니다.</p>
      <div class="kv"><span>상품 수량 합계</span><b>${qtySum}장</b></div>
      <div class="kv"><span>목표 전체 수량</span><b>${k.targetTotal || 0}장</b></div>
      ${k.targetTotal && k.targetTotal !== qtySum ? `<p class="warn">상품 수량 합계가 목표 수량과 다릅니다. 상품 관리에서 수량을 확인해 주세요.</p>` : ""}
      <table class="table compact">
        <thead><tr><th>등급</th><th>상품</th><th class="num">수량</th></tr></thead>
        <tbody>${prizes.map(p => `<tr><td><span class="grade-pill sm" style="--gc:${gradeOf(p.grade).color}">${p.grade}상</span></td><td>${esc(p.name)}</td><td class="num">${p.quantity || 0}</td></tr>`).join("")}</tbody>
      </table>
      <div class="form-actions"><button class="btn btn-primary" type="button" id="gen" ${qtySum ? "" : "disabled"}>쿠지 통 만들기 (${qtySum}장)</button></div>
    </div>`;
    $("#gen").onclick = () => generateTickets(k, prizes);
    return;
  }

  const tickets = await loadTickets(k.id);
  const drawn = k.drawn || {};
  const undrawnBy = {};
  let undrawnTotal = 0, voided = 0;
  for (let i = 0; i < (k.totalTickets || 0); i++) {
    const n = String(i);
    if (drawn[n] === undefined) { undrawnTotal++; const pid = tickets[n]; undrawnBy[pid] = (undrawnBy[pid] || 0) + 1; }
    else if (drawn[n] === VOID) voided++;
  }
  const opened = prizes.reduce((a, p) => a + ((p.quantity || 0) - (p.remaining || 0)), 0);
  const pending = Math.max(0, (k.sold || 0) - opened);
  const total = (k.sold || 0) + (k.remaining || 0);
  const pct = total ? Math.round((k.sold || 0) / total * 100) : 0;
  const ok = undrawnTotal === (k.remaining || 0) && qtySum === total;
  const locked = k.status === "open";

  el.innerHTML = `
  <div class="card">
    <div class="stat-grid">
      <div class="stat"><b>${total}</b><span>전체</span></div>
      <div class="stat highlight"><b>${k.remaining || 0}</b><span>남은 쿠지</span></div>
      <div class="stat"><b>${k.sold || 0}</b><span>판매</span></div>
      <div class="stat"><b>${pending}</b><span>개봉 대기</span></div>
    </div>
    <div class="progress"><span style="width:${pct}%;background:${esc(k.accentColor || "#d7263d")}"></span></div>
    <p class="small ${ok ? "ok" : "warn"}">${ok
      ? `정합성 확인: 쿠지판 남은 수량(${k.remaining || 0})과 통 안의 종이 수(${undrawnTotal})가 일치합니다.`
      : `정합성 경고: 쿠지판 남은 수량 ${k.remaining || 0}, 통 안의 종이 ${undrawnTotal}, 상품 수량 합계 ${qtySum}, 전체 ${total}. 아래 '정합성 복구'를 실행해 주세요.`}</p>
    ${locked ? `<div class="notice small">재고 추가/제거와 섞기는 <b>일시정지</b> 또는 <b>판매 종료</b> 상태에서만 할 수 있습니다. (뽑는 도중 종이가 바뀌는 것을 막기 위함)</div>` : ""}
  </div>
  <div class="card">
    <h3>상품별 재고</h3>
    <div class="table-wrap">
    <table class="table">
      <thead><tr><th>등급</th><th>상품</th><th class="num">최초</th><th class="num">당첨(개봉)</th><th class="num">개봉 대기</th><th class="num">통 안 남은</th><th>수동 조정</th></tr></thead>
      <tbody>
        ${prizes.map(p => {
          const und = undrawnBy[p.id] || 0;
          const pend = Math.max(0, (p.remaining || 0) - und);
          return `<tr>
            <td><span class="grade-pill sm" style="--gc:${gradeOf(p.grade).color}">${p.grade}상</span></td>
            <td>${esc(p.name)}</td>
            <td class="num">${p.quantity || 0}</td>
            <td class="num">${(p.quantity || 0) - (p.remaining || 0)}</td>
            <td class="num">${pend}</td>
            <td class="num"><b>${und}</b></td>
            <td><div class="adj">
              <input class="input sm" type="number" min="1" value="1" id="adj-${p.id}" ${locked ? "disabled" : ""}>
              <button class="btn btn-ghost btn-sm" type="button" data-add="${p.id}" ${locked ? "disabled" : ""}>추가</button>
              <button class="btn btn-ghost btn-sm" type="button" data-rm="${p.id}" ${locked || !und ? "disabled" : ""}>제거</button>
            </div></td>
          </tr>`;
        }).join("")}
      </tbody>
    </table>
    </div>
    <p class="muted small">추가하면 새 종이가 통에 들어가고 남은 종이 전체를 다시 섞습니다. 제거하면 해당 상품의 아직 뽑히지 않은 종이를 통에서 뺍니다. 제거된 종이 ${voided}장.</p>
  </div>
  <div class="card row-actions">
    <button class="btn btn-ghost" type="button" id="reshuffle" ${locked ? "disabled" : ""}>남은 종이 다시 섞기</button>
    <button class="btn btn-ghost" type="button" id="repair" ${locked ? "disabled" : ""}>정합성 복구</button>
    ${(k.sold || 0) === 0 ? `<button class="btn btn-danger" type="button" id="regen" ${locked ? "disabled" : ""}>쿠지 통 다시 만들기</button>` : ""}
  </div>`;

  el.querySelectorAll("[data-add]").forEach(b => b.onclick = () => {
    const n = parseInt($("#adj-" + b.dataset.add).value, 10);
    if (!(n > 0)) return toast("1 이상의 수를 입력해 주세요.", "error");
    stockOp(() => reshufflePool(k.id, { pid: b.dataset.add, n }), `${n}장을 추가하고 다시 섞었습니다.`);
  });
  el.querySelectorAll("[data-rm]").forEach(b => b.onclick = () => {
    const n = parseInt($("#adj-" + b.dataset.rm).value, 10);
    if (!(n > 0)) return toast("1 이상의 수를 입력해 주세요.", "error");
    stockOp(() => removeStock(k.id, b.dataset.rm, n), `${n}장을 제거했습니다.`);
  });
  $("#reshuffle").onclick = () => stockOp(() => reshufflePool(k.id, null), "남은 종이를 다시 섞었습니다.");
  $("#repair").onclick = () => stockOp(() => repairCounts(k.id), "수량을 실제 종이 기준으로 다시 계산했습니다.");
  $("#regen")?.addEventListener("click", () => {
    if (!confirm("쿠지 통을 지우고 현재 상품 수량으로 다시 만듭니다. 계속할까요?")) return;
    stockOp(async () => {
      await updateDoc(kref(k.id), { ticketsGenerated: false, updatedAt: serverTimestamp() });
      const ps = (await getDocs(pcol(k.id))).docs.map(d => ({ id: d.id, ...d.data() }));
      await generateTickets({ ...k, ticketsGenerated: false }, ps, true);
    });
  });
}

async function stockOp(fn, msg) {
  await guard(fn, msg);
  renderStock();
  renderEditorHead();
}

async function assertNotOpen(kid) {
  const k = (await getDoc(kref(kid))).data();
  if (k.status === "open") throw new Error("판매 중에는 재고를 바꿀 수 없습니다. 먼저 일시정지해 주세요.");
  return k;
}

async function generateTickets(k, prizes, silent) {
  const run = async () => {
    const cur = (await getDoc(kref(k.id))).data();
    if ((cur.sold || 0) > 0 || st.claims.some(c => c.kujiId === k.id)) throw new Error("이미 판매 기록이 있어 쿠지 통을 다시 만들 수 없습니다.");
    if (cur.status === "open") throw new Error("판매 중에는 쿠지 통을 만들 수 없습니다.");
    const ids = [];
    prizes.forEach(p => { for (let i = 0; i < (p.quantity || 0); i++) ids.push(p.id); });
    if (!ids.length) throw new Error("상품 수량이 0입니다.");
    shuffle(ids);
    const old = await getDocs(tcol(k.id));
    await commitOps(old.docs.map(d => b => b.delete(d.ref)));
    const ops = ids.map((pid, i) => b => b.set(doc(tcol(k.id), String(i)), { prizeId: pid }));
    prizes.forEach(p => ops.push(b => b.update(doc(pcol(k.id), p.id), { remaining: p.quantity || 0, updatedAt: serverTimestamp() })));
    await commitOps(ops);
    await updateDoc(kref(k.id), {
      ticketsGenerated: true, totalTickets: ids.length, remaining: ids.length, sold: 0, drawn: {},
      updatedAt: serverTimestamp()
    });
  };
  if (silent) return run();
  if (!confirm(`상품 수량대로 ${prizes.reduce((a, p) => a + (p.quantity || 0), 0)}장의 쿠지 종이를 만들고 결과를 무작위로 배정합니다. 계속할까요?`)) return;
  await stockOp(run, "쿠지 통을 만들었습니다. 기본 설정에서 상태를 '판매 중'으로 바꾸면 판매가 시작됩니다.");
}

// 남은(뽑히지 않은) 종이 전체를 다시 섞는다. add가 있으면 해당 상품 종이를 n장 추가한 뒤 섞는다.
async function reshufflePool(kid, add) {
  const k = await assertNotOpen(kid);
  const tickets = await loadTickets(kid);
  const drawn = k.drawn || {};
  const total = k.totalTickets || 0;
  const pool = [];
  for (let i = 0; i < total; i++) if (drawn[String(i)] === undefined) pool.push(String(i));
  const assign = pool.map(n => tickets[n]);
  const slots = pool.slice();
  if (add) for (let j = 0; j < add.n; j++) { slots.push(String(total + j)); assign.push(add.pid); }
  shuffle(assign);
  await commitOps(slots.map((n, i) => b => b.set(doc(tcol(kid), n), { prizeId: assign[i] })));
  if (add) {
    const b = writeBatch(db);
    b.update(kref(kid), { totalTickets: total + add.n, remaining: (k.remaining || 0) + add.n, updatedAt: serverTimestamp() });
    b.update(doc(pcol(kid), add.pid), { quantity: increment(add.n), remaining: increment(add.n), updatedAt: serverTimestamp() });
    await b.commit();
  }
}

async function removeStock(kid, pid, n) {
  const k = await assertNotOpen(kid);
  const drawn = k.drawn || {};
  const s = await getDocs(query(tcol(kid), where("prizeId", "==", pid)));
  const cand = s.docs.map(d => d.id).filter(id => drawn[id] === undefined);
  if (cand.length < n) throw new Error(`통 안에 남은 해당 상품 종이는 ${cand.length}장뿐입니다.`);
  shuffle(cand);
  const pick = cand.slice(0, n);
  const args = [];
  pick.forEach(id => args.push(new FieldPath("drawn", id), VOID));
  args.push("remaining", (k.remaining || 0) - n, "updatedAt", serverTimestamp());
  const b = writeBatch(db);
  b.update(kref(kid), ...args);
  b.update(doc(pcol(kid), pid), { quantity: increment(-n), remaining: increment(-n), updatedAt: serverTimestamp() });
  await b.commit();
}

// 실제 종이/뽑기 기록을 기준으로 쿠지와 상품 수량을 다시 계산한다 (중간에 작업이 끊겼을 때 사용)
async function repairCounts(kid) {
  const k = await assertNotOpen(kid);
  const tickets = await loadTickets(kid);
  const drawn = k.drawn || {};
  const total = Object.keys(tickets).length;
  const claims = (await getDocs(query(collection(db, "claims"), where("kujiId", "==", kid)))).docs.map(d => d.data());
  const doneBy = {};
  claims.filter(c => c.status === "done").forEach(c => { doneBy[c.prizeId] = (doneBy[c.prizeId] || 0) + 1; });
  const qty = {}, rem = {};
  let remaining = 0, sold = 0;
  for (let i = 0; i < total; i++) {
    const n = String(i), pid = tickets[n];
    if (drawn[n] === VOID) continue;
    qty[pid] = (qty[pid] || 0) + 1;
    if (drawn[n] === undefined) remaining++; else sold++;
  }
  const prizes = (await getDocs(pcol(kid))).docs;
  const b = writeBatch(db);
  prizes.forEach(d => {
    const q = qty[d.id] || 0;
    b.update(d.ref, { quantity: q, remaining: q - (doneBy[d.id] || 0), updatedAt: serverTimestamp() });
  });
  b.update(kref(kid), { totalTickets: total, remaining, sold, updatedAt: serverTimestamp() });
  await b.commit();
}

/* ================= 당첨 관리 ================= */
function renderClaims() {
  const el = $("#tab-claims");
  const cf = st.cf;
  const q = cf.q.trim().toLowerCase();
  const list = st.claims.filter(c =>
    (cf.kuji === "all" || c.kujiId === cf.kuji) &&
    (cf.status === "all" || (cf.status === "undelivered" ? c.status === "done" && !c.delivered && !c.coins && c.grade !== "H" : c.status === cf.status)) &&
    (!q || (c.userName || "").toLowerCase().includes(q) || (c.uid || "").toLowerCase().includes(q) || (c.prizeName || "").toLowerCase().includes(q))
  );
  const pendingCount = st.claims.filter(c => c.status === "pending").length;
  const shown = list.slice(0, 500);
  el.innerHTML = `
  <div class="card filters">
    <select class="input" id="cf-kuji"><option value="all">전체 쿠지</option>${st.kujis.map(k => `<option value="${k.id}"${cf.kuji === k.id ? " selected" : ""}>${esc(k.name)}</option>`).join("")}</select>
    <select class="input" id="cf-status">
      <option value="all"${cf.status === "all" ? " selected" : ""}>전체 상태</option>
      <option value="done"${cf.status === "done" ? " selected" : ""}>개봉 완료</option>
      <option value="pending"${cf.status === "pending" ? " selected" : ""}>개봉 대기 (${pendingCount})</option>
      <option value="undelivered"${cf.status === "undelivered" ? " selected" : ""}>상품 미지급</option>
    </select>
    <input class="input" id="cf-q" placeholder="사용자 이름, UID, 상품명 검색" value="${esc(cf.q)}">
    <span class="muted small">${list.length}건</span>
  </div>
  <div class="card">
    <div class="table-wrap">
    <table class="table">
      <thead><tr><th>뽑은 시각</th><th>쿠지</th><th>No.</th><th>사용자</th><th>등급</th><th>상품</th><th class="num">코인</th><th>상태</th><th>상품 지급</th></tr></thead>
      <tbody>
        ${shown.map(c => {
          const g = c.grade ? gradeOf(c.grade) : null;
          return `<tr>
            <td class="nowrap">${fmtDate(c.createdAt)}</td>
            <td>${esc(c.kujiName || "")}</td>
            <td class="num">${Number(c.ticket) + 1}</td>
            <td><button class="link" type="button" data-user="${esc(c.uid)}">${esc(c.userName || c.uid.slice(0, 8))}</button></td>
            <td>${g ? `<span class="grade-pill sm" style="--gc:${g.color}">${g.key}상</span>` : "-"}</td>
            <td>${esc(c.prizeName || "-")}</td>
            <td class="num">${c.coins || 0}</td>
            <td>${c.status === "done" ? `<span class="tag ok">개봉 ${fmtDate(c.openedAt)}</span>` : `<span class="tag warn">개봉 대기</span> <button class="btn btn-ghost btn-sm" type="button" data-fin="${c.id}">강제 개봉 처리</button>`}</td>
            <td>${c.status === "done" ? `<label class="check"><input type="checkbox" data-deliv="${c.id}"${c.delivered ? " checked" : ""}> 지급 완료</label>` : "-"}</td>
          </tr>`;
        }).join("") || `<tr><td colspan="9" class="center muted">기록이 없습니다.</td></tr>`}
      </tbody>
    </table>
    </div>
    ${list.length > 500 ? `<p class="muted small">최근 500건만 표시합니다. 필터로 범위를 좁혀주세요.</p>` : ""}
  </div>`;
  $("#cf-kuji").onchange = e => { cf.kuji = e.target.value; renderClaims(); };
  $("#cf-status").onchange = e => { cf.status = e.target.value; renderClaims(); };
  $("#cf-q").oninput = e => { cf.q = e.target.value; clearTimeout(renderClaims._t); renderClaims._t = setTimeout(() => { renderClaims(); const i = $("#cf-q"); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }, 300); };
  el.querySelectorAll("[data-fin]").forEach(b => b.onclick = () => {
    if (!confirm("사용자 대신 이 쿠지를 개봉 처리합니다. 재고 차감, 보관함 추가, 코인 지급이 함께 처리됩니다. 계속할까요?")) return;
    guard(async () => { const r = await finalizeClaim(b.dataset.fin); toast(`개봉 처리: ${r.grade}상 ${r.prizeName || ""}`, "success"); });
  });
  el.querySelectorAll("[data-deliv]").forEach(cb => cb.onchange = () => guard(() =>
    updateDoc(doc(db, "claims", cb.dataset.deliv), { delivered: cb.checked, deliveredAt: cb.checked ? serverTimestamp() : null })
  ));
  el.querySelectorAll("[data-user]").forEach(b => b.onclick = () => userModal(b.dataset.user));
}

/* ================= 사용자·코인 ================= */
function renderUsers() {
  const el = $("#tab-users");
  const q = st.uq.trim().toLowerCase();
  const list = st.users.filter(u => !q || (u.displayName || "").toLowerCase().includes(q) || (u.email || "").toLowerCase().includes(q) || u.id.toLowerCase().includes(q));
  const winCount = uid => st.claims.filter(c => c.uid === uid && c.status === "done").length;
  el.innerHTML = `
  <div class="card filters">
    <input class="input" id="uq" placeholder="이름, 이메일, UID 검색" value="${esc(st.uq)}">
    <span class="muted small">${list.length}명</span>
  </div>
  <div class="card">
    <div class="table-wrap">
    <table class="table">
      <thead><tr><th>이름</th><th>이메일</th><th>UID</th><th class="num">당첨</th><th class="num">보유 코인</th><th>가입일</th><th></th></tr></thead>
      <tbody>
        ${list.map(u => `<tr>
          <td><b>${esc(u.displayName || "-")}</b></td>
          <td>${esc(u.email || "-")}</td>
          <td class="mono small">${esc(u.id)}</td>
          <td class="num">${winCount(u.id)}</td>
          <td class="num"><b>${(u.coins || 0).toLocaleString()}</b></td>
          <td class="nowrap">${fmtDate(u.createdAt)}</td>
          <td><button class="btn btn-ghost btn-sm" type="button" data-user="${u.id}">상세 / 코인 조정</button></td>
        </tr>`).join("") || `<tr><td colspan="7" class="center muted">사용자가 없습니다.</td></tr>`}
      </tbody>
    </table>
    </div>
  </div>`;
  $("#uq").oninput = e => { st.uq = e.target.value; clearTimeout(renderUsers._t); renderUsers._t = setTimeout(() => { renderUsers(); const i = $("#uq"); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }, 300); };
  el.querySelectorAll("[data-user]").forEach(b => b.onclick = () => userModal(b.dataset.user));
}

async function userModal(uid) {
  const m = openModal(`<div class="empty">불러오는 중...</div>`, { wide: true });
  const load = async () => {
    const [us, items, logs] = await Promise.all([
      getDoc(doc(db, "users", uid)),
      getDocs(collection(db, "users", uid, "items")),
      getDocs(collection(db, "users", uid, "coinLogs"))
    ]);
    const u = us.data() || {};
    const it = items.docs.map(d => d.data()).sort((a, b) => tsMs(b.createdAt) - tsMs(a.createdAt));
    const lg = logs.docs.map(d => d.data()).sort((a, b) => tsMs(b.createdAt) - tsMs(a.createdAt));
    m.el.innerHTML = `<button class="modal-x" type="button" aria-label="닫기">&times;</button>
      <h3 class="modal-title">${esc(u.displayName || "사용자")}</h3>
      <p class="muted small">${esc(u.email || "")} · <span class="mono">${esc(uid)}</span></p>
      <div class="coin-box inline"><span>보유 코인</span><b>${(u.coins || 0).toLocaleString()}</b></div>
      <form class="adj-form" data-f>
        <input class="input" type="number" name="amount" placeholder="지급(+) / 차감(-)" required>
        <input class="input" name="reason" placeholder="사유 (예: 이벤트 보상)" maxlength="80" required>
        <button class="btn btn-primary" type="submit">코인 조정</button>
      </form>
      <h4 class="section-title sm">당첨 내역 (${it.length})</h4>
      <div class="table-wrap"><table class="table compact">
        <thead><tr><th>일시</th><th>쿠지</th><th>등급</th><th>상품</th><th class="num">코인</th></tr></thead>
        <tbody>${it.map(i => `<tr><td class="nowrap">${fmtDate(i.createdAt)}</td><td>${esc(i.kujiName || "")}</td>
          <td><span class="grade-pill sm" style="--gc:${gradeOf(i.grade).color}">${i.grade}상</span></td><td>${esc(i.name)}</td><td class="num">${i.coins || 0}</td></tr>`).join("")
          || `<tr><td colspan="5" class="center muted">없음</td></tr>`}</tbody>
      </table></div>
      <h4 class="section-title sm">코인 내역 (${lg.length})</h4>
      <div class="table-wrap"><table class="table compact">
        <thead><tr><th>일시</th><th>내용</th><th class="num">코인</th></tr></thead>
        <tbody>${lg.map(l => `<tr><td class="nowrap">${fmtDate(l.createdAt)}</td><td>${esc(l.reason || "")}${l.by === "admin" ? ` <span class="tag">관리자</span>` : ""}</td>
          <td class="num ${l.amount < 0 ? "minus" : "plus"}">${l.amount > 0 ? "+" : ""}${l.amount}</td></tr>`).join("")
          || `<tr><td colspan="3" class="center muted">없음</td></tr>`}</tbody>
      </table></div>`;
    m.el.querySelector("[data-f]").addEventListener("submit", e => {
      e.preventDefault();
      const amount = parseInt(e.target.amount.value, 10);
      const reason = e.target.reason.value.trim();
      if (!amount) return toast("0이 아닌 숫자를 입력해 주세요.", "error");
      guard(async () => {
        await runTransaction(db, async tx => {
          const ref = doc(db, "users", uid);
          const s = await tx.get(ref);
          const before = s.exists() ? (Number(s.data().coins) || 0) : 0;
          if (before + amount < 0 && !confirm(`조정 후 코인이 ${before + amount}이 됩니다. 계속할까요?`)) throw new Error("취소했습니다.");
          tx.set(ref, { coins: before + amount, updatedAt: serverTimestamp() }, { merge: true });
          tx.set(doc(collection(db, "users", uid, "coinLogs")), {
            amount, reason, by: "admin", adminUid: st.user.uid, createdAt: serverTimestamp()
          });
        });
        await load();
      }, "코인을 조정했습니다.");
    });
  };
  try { await load(); } catch (e) { m.el.innerHTML = `<p class="form-err">불러오기 실패: ${esc(e.message)}</p>`; }
}

