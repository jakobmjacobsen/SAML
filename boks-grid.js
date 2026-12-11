// boks-grid.js — Central touch- og pointer-drag af alle bokse i #boxesGrid (klar til 10+ bokse)
(function () {
  "use strict";

  const ORDER_KEY = "saml_boxes_order_v1";
  let dragState = null;
  let suppressClickUntil = 0;
  let bound = false;

  function getGrid() {
    return document.getElementById("boxesGrid");
  }

  function getBoxes(grid) {
    if (!grid) return [];
    return Array.from(grid.querySelectorAll(":scope > .module"));
  }

  function getBoxLabel(box) {
    if (!box) return "Boks";
    const titleEl = box.querySelector(".module-title");
    const txt = titleEl ? String(titleEl.textContent || "").trim() : "";
    return txt || box.id || "Boks";
  }

  function saveOrder(grid) {
    const ids = getBoxes(grid)
      .map((b) => b.id)
      .filter(Boolean);
    if (!ids.length) return;
    try {
      window.localStorage.setItem(ORDER_KEY, JSON.stringify(ids));
    } catch {}
  }

  function restoreOrder(grid) {
    try {
      const raw = window.localStorage.getItem(ORDER_KEY);
      if (!raw) return;
      const savedIds = JSON.parse(raw);
      if (!Array.isArray(savedIds) || !savedIds.length) return;

      const currentBoxes = getBoxes(grid);
      const map = new Map(currentBoxes.map((b) => [b.id, b]));
      for (const id of savedIds) {
        const box = map.get(id);
        if (box) grid.appendChild(box);
      }
    } catch {}
  }

  function ensureHandles(grid) {
    for (const box of getBoxes(grid)) {
      const heading = box.querySelector(".module-heading-inline");
      if (!heading) continue;
      let handle = heading.querySelector("[data-box-drag-source]");
      if (!handle) {
        handle = document.createElement("button");
        handle.type = "button";
        handle.className = "box-drag-handle";
        handle.setAttribute("data-box-drag-source", box.id || "");
        handle.setAttribute("title", `Træk ${getBoxLabel(box)}`);
        handle.setAttribute("aria-label", `Træk ${getBoxLabel(box)}`);
        handle.textContent = "⋮⋮";
        heading.insertBefore(handle, heading.firstChild);
      } else {
        handle.setAttribute("data-box-drag-source", box.id || "");
      }
    }
  }

  function clearHighlights(grid) {
    if (grid) {
      grid.querySelectorAll(".box-drag-target").forEach((el) => el.classList.remove("box-drag-target"));
      grid.querySelectorAll(".box-drag-source").forEach((el) => el.classList.remove("box-drag-source"));
    }
    if (dragState && dragState.ghostEl) {
      dragState.ghostEl.remove();
    }
    dragState = null;
  }

  function findBoxAtPoint(grid, clientX, clientY, excludeBox) {
    for (const box of getBoxes(grid)) {
      if (box === excludeBox) continue;
      const rect = box.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        return box;
      }
    }
    return null;
  }

  function createGhost(label, clientX, clientY) {
    const ghost = document.createElement("div");
    ghost.className = "meal-drag-ghost";
    ghost.textContent = label;
    ghost.style.left = `${clientX}px`;
    ghost.style.top = `${clientY}px`;
    document.body.appendChild(ghost);
    return ghost;
  }

  function moveBoxes(grid, sourceBox, targetBox) {
    if (!grid || !sourceBox || !targetBox || sourceBox === targetBox) return;
    const boxes = getBoxes(grid);
    const srcIdx = boxes.indexOf(sourceBox);
    const tgtIdx = boxes.indexOf(targetBox);
    if (srcIdx === -1 || tgtIdx === -1) return;

    if (srcIdx < tgtIdx) {
      grid.insertBefore(sourceBox, targetBox.nextSibling);
    } else {
      grid.insertBefore(sourceBox, targetBox);
    }

    saveOrder(grid);
    if (typeof window.samlSelectBox === "function") {
      window.samlSelectBox(sourceBox);
    }
  }

  function bindDrag(grid) {
    if (bound) return;
    bound = true;

    grid.addEventListener("pointerdown", (ev) => {
      if (ev.button !== undefined && ev.button !== 0 && ev.pointerType === "mouse") return;
      const target = ev.target instanceof Element ? ev.target : null;
      const handle = target ? target.closest("[data-box-drag-source]") : null;
      if (!handle) return;

      const sourceBox = handle.closest(".module");
      if (!sourceBox) return;

      ev.preventDefault();
      ev.stopPropagation();
      clearHighlights(grid);

      sourceBox.classList.add("box-drag-source");
      dragState = {
        pointerId: ev.pointerId,
        sourceBox,
        targetBox: null,
        ghostEl: createGhost(getBoxLabel(sourceBox), ev.clientX, ev.clientY)
      };

      try {
        handle.setPointerCapture(ev.pointerId);
      } catch {}
    });

    grid.addEventListener("pointermove", (ev) => {
      if (!dragState || ev.pointerId !== dragState.pointerId) return;
      ev.preventDefault();
      if (dragState.ghostEl) {
        dragState.ghostEl.style.left = `${ev.clientX}px`;
        dragState.ghostEl.style.top = `${ev.clientY}px`;
      }

      const overBox = findBoxAtPoint(grid, ev.clientX, ev.clientY, dragState.sourceBox);
      grid.querySelectorAll(".box-drag-target").forEach((el) => el.classList.remove("box-drag-target"));
      if (overBox) {
        overBox.classList.add("box-drag-target");
        dragState.targetBox = overBox;
      } else {
        dragState.targetBox = null;
      }
    });

    function finishDrag(ev) {
      if (!dragState || ev.pointerId !== dragState.pointerId) return;
      ev.preventDefault();
      ev.stopPropagation();

      const sourceBox = dragState.sourceBox;
      const overBox = findBoxAtPoint(grid, ev.clientX, ev.clientY, sourceBox) || dragState.targetBox;

      suppressClickUntil = Date.now() + 250;
      clearHighlights(grid);

      if (sourceBox && overBox && sourceBox !== overBox) {
        moveBoxes(grid, sourceBox, overBox);
      }
    }

    grid.addEventListener("pointerup", finishDrag);
    grid.addEventListener("pointercancel", finishDrag);

    grid.addEventListener(
      "click",
      (ev) => {
        if (Date.now() < suppressClickUntil) {
          ev.preventDefault();
          ev.stopPropagation();
        }
      },
      true
    );
  }

  window.samlRefreshBoxGrid = function () {
    const grid = getGrid();
    if (!grid) return;
    ensureHandles(grid);
  };

  function init() {
    const grid = getGrid();
    if (!grid) return;
    restoreOrder(grid);
    ensureHandles(grid);
    bindDrag(grid);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
