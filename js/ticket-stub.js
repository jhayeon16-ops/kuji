// 마지막에 뜯겨 나갈 때, 절취선(위에서 66.7%) 아래 조각이 분리되어 떨어진다.
// app.js는 수정하지 않고, #ticket에 'peeled' 클래스가 붙는 순간을 감지한다.
(() => {
  const ticket = document.getElementById("ticket");
  if (!ticket) return;
  let was = false;

  // 절취선을 따라 미세하게 들쭉날쭉한 윗변
  function tornEdge() {
    const pts = [];
    for (let x = 0; x <= 100; x += 2) pts.push(`${x}% ${(66 + Math.random() * 1.8).toFixed(2)}%`);
    return `polygon(${pts.join(",")}, 100% 100%, 0% 100%)`;
  }

  function dropStub() {
    const front = ticket.querySelector("#tk-cover .tkc-front");
    if (!front) return;
    const stub = front.cloneNode(true);
    stub.querySelectorAll("[id]").forEach(el => el.removeAttribute("id"));
    stub.classList.add("tkc-stub");
    stub.style.setProperty("clip-path", tornEdge(), "important");
    stub.style.zIndex = "4";
    stub.style.pointerEvents = "none";
    ticket.appendChild(stub);
    stub.animate([
      { transform: "translate(0, 0) rotate(0deg)", opacity: 1 },
      { transform: "translate(-6px, 14px) rotate(-3deg)", opacity: 1, offset: 0.25 },
      { transform: "translate(-30px, 130px) rotate(-13deg)", opacity: 0 }
    ], { duration: 900, easing: "cubic-bezier(.4,0,.8,.6)", fill: "forwards" })
      .finished.then(() => stub.remove(), () => stub.remove());
  }

  new MutationObserver(() => {
    const now = ticket.classList.contains("peeled");
    if (now && !was) dropStub();
    was = now;
  }).observe(ticket, { attributes: true, attributeFilter: ["class"] });
})();
