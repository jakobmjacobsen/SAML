// boks-auto-luk.js — Lukker andre åbne bokse, når en boks åbnes
(function () {
  "use strict";

  function getAllBoxes() {
    const grid = document.getElementById("boxesGrid");
    if (grid) {
      return Array.from(grid.querySelectorAll(":scope > .module"));
    }
    return Array.from(document.querySelectorAll(".module"));
  }

  function syncBoxButtonText(box, isCollapsed) {
    if (!box) return;
    const btn =
      box.querySelector(".collapse-btn") ||
      (box.id ? document.getElementById("collapse-" + box.id) : null);
    if (btn) {
      btn.textContent = isCollapsed ? "Åbn" : "Luk";
      btn.setAttribute("aria-expanded", String(!isCollapsed));
    }
  }

  function closeOtherBoxes(activeBox) {
    const boxes = getAllBoxes();
    for (const box of boxes) {
      if (!box || box === activeBox) continue;

      if (!box.classList.contains("is-collapsed")) {
        box.classList.add("is-collapsed");
        syncBoxButtonText(box, true);
      }

      if (box.classList.contains("is-open")) {
        box.classList.remove("is-open");
        const openBtn = box.querySelector("#openBtn");
        if (openBtn) {
          openBtn.textContent = "Åbn ▾";
        }
      }
    }
  }

  function attachAutoClose() {
    const originalToggle = window.samlToggleCollapse;
    if (typeof originalToggle !== "function" || originalToggle._samlAutoCloseWrapped) {
      return false;
    }

    const wrappedToggle = function (boxIdOrEl, ev) {
      const box =
        typeof boxIdOrEl === "string"
          ? document.getElementById(boxIdOrEl)
          : boxIdOrEl;

      const willOpen = Boolean(box && box.classList.contains("is-collapsed"));
      if (willOpen) {
        closeOtherBoxes(box);
      }

      const result = originalToggle.apply(this, arguments);

      if (box) {
        syncBoxButtonText(box, box.classList.contains("is-collapsed"));
      }

      return result;
    };

    wrappedToggle._samlAutoCloseWrapped = true;
    window.samlToggleCollapse = wrappedToggle;
    return true;
  }

  function init() {
    if (attachAutoClose()) return;

    // Hvis samlToggleCollapse indlæses efter dette script, prøver vi kort igen
    let tries = 0;
    const timer = window.setInterval(() => {
      tries += 1;
      if (attachAutoClose() || tries >= 40) {
        window.clearInterval(timer);
      }
    }, 50);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
