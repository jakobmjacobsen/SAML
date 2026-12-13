// boks-grid.js — Central touch- og pointer-drag af alle bokse i #boxesGrid (klar til 10+ bokse)
(function () {
  "use strict";

  const ORDER_KEY = "saml_box_order_v1";
  const CLOUD_FIELD = "boxOrder";

  let dragState = null;
  let suppressClickUntil = 0;
  let bound = false;
  let unsubscribeFirestore = null;
  let unsubscribeAuth = null;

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

  function normalizeIds(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const raw of list) {
      const id = String(raw || "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out;
  }

  function getCurrentOrderIds(grid = getGrid()) {
    return normalizeIds(getBoxes(grid).map((b) => b.id));
  }

  function applyOrderIds(grid, ids) {
    const targetGrid = grid || getGrid();
    const cleanIds = normalizeIds(ids);
    if (!targetGrid || !cleanIds.length) return false;

    const currentBoxes = getBoxes(targetGrid);
    if (!currentBoxes.length) return false;

    const currentIds = getCurrentOrderIds(targetGrid);
    const map = new Map(currentBoxes.map((b) => [b.id, b]));
    let changed = false;

    for (const id of cleanIds) {
      const box = map.get(id);
      if (box && box.parentElement === targetGrid) {
        const before = getCurrentOrderIds(targetGrid).join(",");
        targetGrid.appendChild(box);
        const after = getCurrentOrderIds(targetGrid).join(",");
        if (before !== after) changed = true;
      }
    }

    const updatedIds = getCurrentOrderIds(targetGrid);
    return changed || JSON.stringify(currentIds) !== JSON.stringify(updatedIds);
  }

  function writeLocalOrder(ids) {
    const cleanIds = normalizeIds(ids);
    if (!cleanIds.length) return;
    try {
      window.localStorage.setItem(ORDER_KEY, JSON.stringify(cleanIds));
    } catch {}
  }

  function readLocalOrder() {
    try {
      const raw = window.localStorage.getItem(ORDER_KEY);
      if (!raw) return [];
      return normalizeIds(JSON.parse(raw));
    } catch {
      return [];
    }
  }

  function getActiveUser() {
    if (window.samlAuth && typeof window.samlAuth.getCurrentUser === "function") {
      return window.samlAuth.getCurrentUser();
    }
    return null;
  }

  async function syncOrderToCloud(ids) {
    const cleanIds = normalizeIds(ids);
    if (!cleanIds.length) return;
    const fs = window.samlFirestore;
    const user = getActiveUser();
    if (!fs || !user) return;

    try {
      if (typeof fs.saveBoxOrder === "function") {
        await fs.saveBoxOrder(cleanIds);
      } else if (typeof fs.saveSharedPatch === "function") {
        await fs.saveSharedPatch({ [CLOUD_FIELD]: cleanIds });
      } else if (typeof fs.saveSharedState === "function") {
        await fs.saveSharedState({ [CLOUD_FIELD]: cleanIds });
      }
    } catch {}
  }

  function saveOrder(grid, options = {}) {
    const ids = getCurrentOrderIds(grid);
    if (!ids.length) return;
    writeLocalOrder(ids);
    if (!options.skipCloud) {
      syncOrderToCloud(ids);
    }
  }

  function restoreOrder(grid) {
    const savedIds = readLocalOrder();
    if (!savedIds.length) return;
    applyOrderIds(grid, savedIds);
  }

  function applyCloudSnapshot(data) {
    if (!data || typeof data !== "object") return;
    const remoteIds = normalizeIds(data[CLOUD_FIELD]);
    if (!remoteIds.length) return;

    const grid = getGrid();
    if (!grid) return;

    const localIds = readLocalOrder();
    const currentIds = getCurrentOrderIds(grid);
    if (JSON.stringify(remoteIds) !== JSON.stringify(localIds)) {
      writeLocalOrder(remoteIds);
    }
    if (JSON.stringify(remoteIds) !== JSON.stringify(currentIds)) {
      applyOrderIds(grid, remoteIds);
      ensureHandles(grid);
    }
  }

  async function bindCloudSync(userOverride) {
    if (unsubscribeFirestore) {
      unsubscribeFirestore();
      unsubscribeFirestore = null;
    }

    const user = userOverride !== undefined ? userOverride : getActiveUser();
    const fs = window.samlFirestore;
    if (!user || !fs) return;

    try {
      if (typeof fs.getSharedState === "function") {
        const initial = await fs.getSharedState();
        if (initial) applyCloudSnapshot(initial);
      }
    } catch {}

    if (typeof fs.subscribeSharedState === "function") {
      unsubscribeFirestore = fs.subscribeSharedState((data) => {
        applyCloudSnapshot(data);
      });
    }
  }

  function initCloudSync() {
    if (window.samlAuth && typeof window.samlAuth.onAuthChange === "function" && !unsubscribeAuth) {
      unsubscribeAuth = window.samlAuth.onAuthChange((user) => {
        bindCloudSync(user);
      });
    }

    if (window.samlFirestore && getActiveUser()) {
      bindCloudSync();
    }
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
    ghost.className = "box-drag-ghost meal-drag-ghost";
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
    restoreOrder(grid);
    ensureHandles(grid);
  };

  function init() {
    const grid = getGrid();
    if (!grid) return;
    restoreOrder(grid);
    ensureHandles(grid);
    bindDrag(grid);
    initCloudSync();
    window.addEventListener("load", initCloudSync, { once: true });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
