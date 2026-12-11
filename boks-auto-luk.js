// boks-auto-luk.js — Lukker andre åbne bokse i #boxesGrid, når en boks åbnes
(function () {
  "use strict";

  function getGridBoxes() {
    const grid = document.getElementById("boxesGrid");
    if (!grid) return [];
    return Array.from(grid.querySelectorAll(":scope > .module"));
  }

  function findCollapseButton(box) {
    if (!box) return null;
    if (box.id) {
      const byId = document.getElementById("collapse-" + box.id);
      if (byId) return byId;
    }
    const actions = box.querySelector(".module-actions");
    if (actions) {
      const actionBtn = actions.querySelector("button:not(#samlCalcBtn)");
      if (actionBtn) return actionBtn;
    }
    return box.querySelector(".collapse-btn:not(#samlCalcBtn)");
  }

  function syncBoxButtonText(box, isCollapsed) {
    if (!box) return;
    const btn = findCollapseButton(box);
    if (btn) {
      btn.textContent = isCollapsed ? "Åbn" : "Luk";
      btn.setAttribute("aria-expanded", String(!isCollapsed));
    }
  }

  function closeOtherBoxes(activeBox) {
    const boxes = getGridBoxes();
    for (const box of boxes) {
      if (!box || box === activeBox) continue;
      if (!box.classList.contains("is-collapsed")) {
        box.classList.add("is-collapsed");
        syncBoxButtonText(box, true);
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
