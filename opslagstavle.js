// opslagstavle.js — SAML Opslagstavle (fælles huskeliste, redigering, træk-og-slip, stjerne-fremhævning & private noter)
(() => {
  "use strict";

  const STORAGE_KEY = "saml_opslagstavle_v1";

  let memoryItems = [];
  let storageAvailable = true;
  let editingNoteId = null;
  let unsubscribeFirestore = null;
  let unsubscribeAuth = null;
  let unsubscribeTheme = null;
  let isApplyingRemote = false;
  let listEventsBound = false;
  let lastStatus = "";
  let pointerDragState = null;
  let suppressNextClickUntil = 0;

  function capitalizeFirst(str) {
    const clean = String(str ?? "").trim().replace(/\s+/g, " ");
    if (!clean) return "";
    return clean.charAt(0).toLocaleUpperCase("da-DK") + clean.slice(1);
  }

  function checkStorage() {
    try {
      const testKey = "saml_board_storage_test_v1";
      window.localStorage.setItem(testKey, "1");
      window.localStorage.removeItem(testKey);
      storageAvailable = true;
    } catch {
      storageAvailable = false;
    }
    return storageAvailable;
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function renderStarIcon(active) {
    if (active) {
      return `
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            fill="currentColor"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linejoin="round"
            d="M12 2.9l2.82 5.72 6.31.92-4.56 4.45 1.08 6.29L12 17.31l-5.65 2.97 1.08-6.29-4.56-4.45 6.31-.92L12 2.9z"
          />
        </svg>
      `;
    }

    return `
      <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          stroke="currentColor"
          stroke-width="1.85"
          stroke-linejoin="round"
          d="M12 2.9l2.82 5.72 6.31.92-4.56 4.45 1.08 6.29L12 17.31l-5.65 2.97 1.08-6.29-4.56-4.45 6.31-.92L12 2.9z"
        />
      </svg>
    `;
  }

  function getActiveUser() {
    if (window.samlAuth && typeof window.samlAuth.getCurrentUser === "function") {
      return window.samlAuth.getCurrentUser();
    }
    return null;
  }

  function getActiveUserMeta() {
    const user = getActiveUser();
    const theme = window.samlUserTheme;
    let ownerKey = "";
    let ownerName = "";

    if (user) {
      const email = String(user.email || "").trim().toLowerCase();
      const uid = String(user.uid || "").trim().toLowerCase();
      ownerKey =
        theme && typeof theme.getUserKey === "function"
          ? theme.getUserKey(user)
          : email || uid;
      ownerName =
        theme && typeof theme.formatUserName === "function"
          ? theme.formatUserName(user)
          : email
            ? email.split("@")[0]
            : "Bruger";
    } else if (theme) {
      if (typeof theme.getActiveUserKey === "function") {
        ownerKey = theme.getActiveUserKey();
      }
      if (typeof theme.formatUserName === "function") {
        ownerName = theme.formatUserName(ownerKey);
      }
    }

    return {
      ownerKey: String(ownerKey || "").trim().toLowerCase(),
      ownerName: String(ownerName || "").trim()
    };
  }

  function resolveItemOwnerName(item) {
    const key = item && item.ownerKey ? String(item.ownerKey).trim().toLowerCase() : "";
    const theme = window.samlUserTheme;
    if (key && theme && typeof theme.formatUserName === "function") {
      const liveName = theme.formatUserName(key);
      if (liveName && String(liveName).trim()) {
        return String(liveName).trim();
      }
    }
    return item && item.ownerName ? String(item.ownerName).trim() : "";
  }

  function getFallbackUserPalette() {
    const theme = window.samlUserTheme;
    if (theme && typeof theme.getFallbackPalette === "function") {
      return theme.getFallbackPalette();
    }
    if (theme && typeof theme.getPaletteEntry === "function") {
      return theme.getPaletteEntry("sky");
    }
    return null;
  }

  function getItemColorStyle(item) {
    const key = item && item.ownerKey ? String(item.ownerKey).trim().toLowerCase() : "";
    if (!key) return null;

    const theme = window.samlUserTheme;
    const basePalette = getFallbackUserPalette();

    if (!theme) {
      return basePalette
        ? {
            border: basePalette.border,
            itemBg: basePalette.itemBg,
            text: basePalette.qty || basePalette.badgeText || basePalette.swatch
          }
        : null;
    }

    let pal = null;
    if (typeof theme.getUserPalette === "function") {
      pal = theme.getUserPalette(key);
    } else if (typeof theme.getPaletteForUser === "function") {
      pal = theme.getPaletteForUser(key);
    } else if (
      typeof theme.getUserColorId === "function" &&
      typeof theme.getPaletteEntry === "function"
    ) {
      pal = theme.getPaletteEntry(theme.getUserColorId(key));
    }

    const merged = {
      ...(basePalette || {}),
      ...(pal && typeof pal === "object" ? pal : {})
    };

    if (!merged.border && !merged.itemBg && !merged.qty && !merged.badgeText && !merged.swatch) {
      return null;
    }

    return {
      border: merged.border || "",
      itemBg: merged.itemBg || merged.badgeBg || "",
      text: merged.qty || merged.badgeText || merged.swatch || ""
    };
  }

  function normalizeItem(raw, index = 0) {
    if (!raw || typeof raw !== "object") return null;
    const text = capitalizeFirst(raw.text || "");
    if (!text) return null;

    const isPrivate = Boolean(raw.isPrivate);
    const ownerKey = String(raw.ownerKey || "").trim().toLowerCase();
    const privateOwnerKey = isPrivate
      ? String(raw.privateOwnerKey || ownerKey || getActiveUserMeta().ownerKey || "").trim().toLowerCase()
      : "";

    return {
      id: String(raw.id || `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`),
      text,
      done: Boolean(raw.done),
      pinned: Boolean(raw.pinned),
      isPrivate,
      privateOwnerKey,
      ownerKey,
      ownerName: String(raw.ownerName || "").trim(),
      createdAt: Number(raw.createdAt) || Date.now(),
      sortOrder: Number.isFinite(Number(raw.sortOrder)) ? Number(raw.sortOrder) : index
    };
  }

  function canViewItem(item) {
    if (!item) return false;
    if (!item.isPrivate) return true;
    const currentKey = getActiveUserMeta().ownerKey;
    if (!currentKey) return true;
    return Boolean(item.privateOwnerKey && item.privateOwnerKey === currentKey);
  }

  function getSortedVisibleItems(items) {
    return (Array.isArray(items) ? items : [])
      .filter(canViewItem)
      .slice()
      .sort((a, b) => {
        if (a.done !== b.done) return a.done ? 1 : -1;
        if (!a.done && a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
        return b.createdAt - a.createdAt;
      });
  }

  function isSameGroup(a, b) {
    if (!a || !b) return false;
    if (Boolean(a.done) !== Boolean(b.done)) return false;
    if (!a.done) {
      return Boolean(a.pinned) === Boolean(b.pinned);
    }
    return true;
  }

  function loadItems() {
    if (!storageAvailable) return memoryItems.slice();
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) return memoryItems.slice();
      const clean = parsed.map((item, idx) => normalizeItem(item, idx)).filter(Boolean);
      memoryItems = clean.slice();
      return clean;
    } catch {
      storageAvailable = false;
      return memoryItems.slice();
    }
  }

  function saveItems(items, options = {}) {
    const normalized = (Array.isArray(items) ? items : [])
      .map((item, idx) => normalizeItem(item, idx))
      .filter(Boolean);
    memoryItems = normalized.slice();

    let ok = true;
    if (!storageAvailable) {
      ok = false;
    } else {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
      } catch {
        storageAvailable = false;
        ok = false;
      }
    }

    if (!options.skipRemote && !isApplyingRemote) {
      if (window.samlFirestore && typeof window.samlFirestore.saveSharedPatch === "function") {
        window.samlFirestore.saveSharedPatch({ boardNotes: normalized }).catch(() => {});
      }
    }

    return ok;
  }

  function claimUnownedNotes(items) {
    const meta = getActiveUserMeta();
    if (!meta.ownerKey || !Array.isArray(items)) {
      return { items, changed: false };
    }

    let changed = false;
    const updated = items.map((item) => {
      if (item.ownerKey) return item;
      changed = true;
      return {
        ...item,
        ownerKey: meta.ownerKey,
        ownerName: item.ownerName || meta.ownerName
      };
    });

    return { items: updated, changed };
  }

  function focusEditInput(noteId) {
    const listEl = document.getElementById("boardList");
    if (!listEl || !noteId) return;
    const input = listEl.querySelector(`[data-edit-input="${CSS.escape(noteId)}"]`);
    if (input instanceof HTMLInputElement) {
      input.focus();
      const len = input.value.length;
      try {
        input.setSelectionRange(len, len);
      } catch {}
    }
  }

  function moveNoteInVisibleOrder(sourceId, targetId) {
    if (!sourceId || !targetId || sourceId === targetId) return;

    const allItems = loadItems();
    const sourceItem = allItems.find((x) => x.id === sourceId);
    const targetItem = allItems.find((x) => x.id === targetId);
    if (!sourceItem || !targetItem) return;

    // Fremhævede forbliver øverst: må kun flyttes mellem fremhævede, og ikke-fremhævede kun mellem ikke-fremhævede
    if (!isSameGroup(sourceItem, targetItem)) {
      return;
    }

    const groupItems = getSortedVisibleItems(allItems).filter((x) => isSameGroup(x, sourceItem));
    const fromIdx = groupItems.findIndex((x) => x.id === sourceId);
    const toIdx = groupItems.findIndex((x) => x.id === targetId);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;

    const reordered = groupItems.slice();
    const [moved] = reordered.splice(fromIdx, 1);
    reordered.splice(toIdx, 0, moved);

    const baseOrders = groupItems.map((x) => x.sortOrder);
    const orderMap = new Map();
    reordered.forEach((item, i) => {
      orderMap.set(item.id, baseOrders[i]);
    });

    const nextItems = allItems.map((item) =>
      orderMap.has(item.id) ? { ...item, sortOrder: orderMap.get(item.id) } : item
    );

    saveItems(nextItems);
    render(`Flyttede "${moved.text}"`);
  }

  function clearDragHighlights() {
    const listEl = document.getElementById("boardList");
    if (listEl) {
      listEl.querySelectorAll(".board-drag-target").forEach((el) => el.classList.remove("board-drag-target"));
      listEl.querySelectorAll(".board-drag-source").forEach((el) => el.classList.remove("board-drag-source"));
    }
    if (pointerDragState && pointerDragState.ghostEl) {
      pointerDragState.ghostEl.remove();
    }
    pointerDragState = null;
  }

  function findNoteRowAtPoint(clientX, clientY) {
    const listEl = document.getElementById("boardList");
    if (!listEl) return null;
    const rows = listEl.querySelectorAll("[data-note-id]");
    for (const row of rows) {
      const rect = row.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        return row;
      }
    }
    return null;
  }

  function createDragGhost(label, clientX, clientY) {
    const ghost = document.createElement("div");
    ghost.className = "board-drag-ghost";
    ghost.textContent = label;
    ghost.style.left = `${clientX}px`;
    ghost.style.top = `${clientY}px`;
    document.body.appendChild(ghost);
    return ghost;
  }

  function updateDragGhostPosition(ghostEl, clientX, clientY) {
    if (!ghostEl) return;
    ghostEl.style.left = `${clientX}px`;
    ghostEl.style.top = `${clientY}px`;
  }

  function render(statusOverride) {
    let allItems = loadItems();
    const claimed = claimUnownedNotes(allItems);
    if (claimed.changed) {
      allItems = claimed.items;
      saveItems(allItems);
    }

    const visible = getSortedVisibleItems(allItems);

    if (editingNoteId && !visible.some((x) => x.id === editingNoteId)) {
      editingNoteId = null;
    }

    const headerCountEl = document.getElementById("boardHeaderCount");
    const subCountEl = document.getElementById("boardCountSub");
    const listEl = document.getElementById("boardList");
    const statusEl = document.getElementById("boardStatus");
    const clearBtnEl = document.getElementById("boardClearBtn");

    const openCount = visible.filter((x) => !x.done).length;
    const doneCount = visible.filter((x) => x.done).length;
    const pinnedCount = visible.filter((x) => !x.done && x.pinned).length;
    const countLabel = `${openCount} ${openCount === 1 ? "note" : "noter"}`;

    if (headerCountEl) {
      headerCountEl.textContent = countLabel;
      headerCountEl.classList.toggle("has-items", openCount > 0);
    }

    if (subCountEl) {
      if (pinnedCount > 0) {
        subCountEl.textContent = `${countLabel} · ${pinnedCount} fremhævet`;
      } else if (doneCount > 0) {
        subCountEl.textContent = `${openCount} aktive · ${doneCount} krydset`;
      } else {
        subCountEl.textContent = countLabel;
      }
    }

    if (clearBtnEl) {
      clearBtnEl.disabled = doneCount === 0;
    }

    if (typeof statusOverride === "string") {
      lastStatus = statusOverride;
    }

    if (statusEl) {
      if (lastStatus) {
        statusEl.textContent = lastStatus;
      } else if (!storageAvailable) {
        statusEl.textContent = "Kun midlertidigt i denne fane";
      } else if (visible.length > 0) {
        statusEl.textContent = `Gemt (${visible.length} ${visible.length === 1 ? "note" : "noter"})`;
      } else {
        statusEl.textContent = "";
      }
    }

    if (!listEl) return;

    if (!visible.length) {
      listEl.innerHTML = `<div class="board-empty">Ingen noter på opslagstavlen endnu.</div>`;
      return;
    }

    listEl.innerHTML = visible
      .map((item) => {
        const displayText = capitalizeFirst(item.text);
        const isEditing = editingNoteId === item.id;
        const ownerName = resolveItemOwnerName(item);
        const palette = !item.done ? getItemColorStyle(item) : null;
        const hasColor = Boolean(palette && (palette.border || palette.itemBg || palette.text));
        const isPinnedActive = Boolean(item.pinned && !item.done);

        const classes = ["board-item"];
        if (item.done) classes.push("is-done");
        if (isPinnedActive) classes.push("is-pinned");
        if (item.isPrivate && !item.done) classes.push("is-private");
        if (hasColor && !item.done) classes.push("has-user-color");

        const cssVars = hasColor
          ? [
              palette.border ? `--item-user-border:${palette.border};` : "",
              palette.itemBg ? `--item-user-bg:${palette.itemBg};` : "",
              palette.text ? `--item-user-text:${palette.text};` : ""
            ].join("")
          : "";
        const styleAttr = cssVars ? ` style="${escapeHtml(cssVars)}"` : "";

        const tags = [];
        if (isPinnedActive) {
          tags.push(`<span class="board-tag is-pinned">★ Fremhævet</span>`);
        }
        if (item.isPrivate) {
          tags.push(`<span class="board-tag is-private">Privat</span>`);
        }
        if (ownerName) {
          tags.push(`<span class="board-tag board-owner-tag">${escapeHtml(ownerName)}</span>`);
        }

        const starLabel = item.pinned
          ? `Fjern fremhævning af ${displayText}`
          : `Fremhæv ${displayText}`;

        const bodyHtml = isEditing
          ? `
            <div class="board-edit-row">
              <input
                type="text"
                class="board-input"
                maxlength="240"
                data-edit-input="${escapeHtml(item.id)}"
                value="${escapeHtml(displayText)}"
                autocomplete="off"
              />
              <button type="button" class="board-mini-btn" data-action="save-edit">Gem</button>
              <button type="button" class="board-mini-btn" data-action="cancel-edit">Annuller</button>
            </div>
          `
          : `
            <div class="board-item-top">
              <button
                type="button"
                class="board-drag-handle"
                data-drag-source="${escapeHtml(item.id)}"
                title="Træk for at ændre rækkefølge"
                aria-label="Træk note ${escapeHtml(displayText)}"
              >☰</button>
              <label class="board-check-label">
                <input
                  type="checkbox"
                  class="board-checkbox"
                  data-action="toggle-done"
                  ${item.done ? "checked" : ""}
                  aria-label="Markér ${escapeHtml(displayText)}"
                />
                <span class="board-text">${escapeHtml(displayText)}</span>
              </label>
              <div class="board-meta">${tags.join("")}</div>
            </div>
          `;

        return `
          <div class="${classes.join(" ")}" data-note-id="${escapeHtml(item.id)}"${styleAttr}>
            ${bodyHtml}
            <div class="board-item-actions">
              <button
                type="button"
                class="board-star-btn${item.pinned ? " is-starred" : ""}"
                data-action="toggle-pin"
                aria-pressed="${item.pinned ? "true" : "false"}"
                aria-label="${escapeHtml(starLabel)}"
                title="${escapeHtml(starLabel)}"
              >${renderStarIcon(Boolean(item.pinned))}</button>
              <button
                type="button"
                class="board-mini-btn"
                data-action="start-edit"
              >Rediger</button>
              <button
                type="button"
                class="board-mini-btn${item.isPrivate ? " is-active-private" : ""}"
                data-action="toggle-private"
              >${item.isPrivate ? "Gør fælles" : "Gør privat"}</button>
              <button
                type="button"
                class="board-mini-btn board-mini-del"
                data-action="delete"
              >Slet</button>
            </div>
          </div>
        `;
      })
      .join("");
  }

  window.samlAddBoardNote = function (ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    if (ev && ev.stopPropagation) ev.stopPropagation();

    const input = document.getElementById("boardInput");
    if (!input) return;

    const text = capitalizeFirst(input.value || "");
    if (!text) return;

    const meta = getActiveUserMeta();
    const items = loadItems();
    const minSortOrder = items.reduce(
      (min, x) => Math.min(min, Number.isFinite(Number(x.sortOrder)) ? Number(x.sortOrder) : 0),
      0
    );

    items.unshift({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      text,
      done: false,
      pinned: false,
      isPrivate: false,
      privateOwnerKey: "",
      ownerKey: meta.ownerKey,
      ownerName: meta.ownerName,
      createdAt: Date.now(),
      sortOrder: minSortOrder - 1
    });

    const ok = saveItems(items);
    input.value = "";
    input.focus();
    render(ok ? `Gemt note: "${text}"` : `Tilføjet uden lagring: "${text}"`);
  };

  window.samlStartEditBoardNote = function (id) {
    if (!id) return;
    editingNoteId = id;
    render("");
    focusEditInput(id);
  };

  window.samlCancelEditBoardNote = function () {
    editingNoteId = null;
    render("");
  };

  window.samlSaveEditBoardNote = function (id) {
    if (!id) return;
    const listEl = document.getElementById("boardList");
    const input = listEl
      ? listEl.querySelector(`[data-edit-input="${CSS.escape(id)}"]`)
      : null;
    const nextText = input instanceof HTMLInputElement ? capitalizeFirst(input.value) : "";

    editingNoteId = null;
    if (!nextText) {
      render("Tom tekst blev ikke gemt");
      return;
    }

    const items = loadItems().map((x) =>
      x.id === id ? { ...x, text: nextText } : x
    );
    saveItems(items);
    render(`Opdateret note: "${nextText}"`);
  };

  window.samlToggleBoardDone = function (id) {
    const items = loadItems().map((x) =>
      x.id === id ? { ...x, done: !x.done } : x
    );
    saveItems(items);
    render("");
  };

  window.samlToggleBoardPin = function (id) {
    let nowPinned = false;
    const items = loadItems().map((x) => {
      if (x.id !== id) return x;
      nowPinned = !x.pinned;
      return { ...x, pinned: nowPinned };
    });
    saveItems(items);
    render(nowPinned ? "Note fremhævet i toppen" : "Fremhævning fjernet");
  };

  window.samlToggleBoardPrivate = function (id) {
    const meta = getActiveUserMeta();
    const currentKey = meta.ownerKey;
    let nowPrivate = false;

    const items = loadItems().map((x) => {
      if (x.id !== id) return x;
      if (!x.isPrivate) {
        nowPrivate = true;
        return {
          ...x,
          isPrivate: true,
          privateOwnerKey: currentKey || x.ownerKey || "",
          ownerKey: x.ownerKey || currentKey,
          ownerName: x.ownerName || meta.ownerName
        };
      }
      nowPrivate = false;
      return {
        ...x,
        isPrivate: false,
        privateOwnerKey: ""
      };
    });

    saveItems(items);
    render(nowPrivate ? "Noten er nu privat for dig" : "Noten er nu fælles");
  };

  window.samlDeleteBoardNote = function (id) {
    if (editingNoteId === id) editingNoteId = null;
    const items = loadItems().filter((x) => x.id !== id);
    saveItems(items);
    render("Note slettet");
  };

  window.samlClearDoneBoardNotes = function () {
    const visibleDoneIds = new Set(
      getSortedVisibleItems(loadItems())
        .filter((x) => x.done)
        .map((x) => x.id)
    );
    if (!visibleDoneIds.size) return;
    if (visibleDoneIds.has(editingNoteId)) editingNoteId = null;
    const items = loadItems().filter((x) => !visibleDoneIds.has(x.id));
    saveItems(items);
    render("Krydsede noter ryddet");
  };

  function bindPointerDrag(listEl) {
    listEl.addEventListener("pointerdown", (ev) => {
      if (ev.button !== undefined && ev.button !== 0 && ev.pointerType === "mouse") return;
      const target = ev.target instanceof Element ? ev.target : null;
      const handle = target ? target.closest("[data-drag-source]") : null;
      if (!handle) return;

      const sourceId = handle.getAttribute("data-drag-source") || "";
      const sourceItem = loadItems().find((x) => x.id === sourceId);
      if (!sourceId || !sourceItem) return;

      ev.preventDefault();
      clearDragHighlights();

      const sourceRow = listEl.querySelector(`[data-note-id="${CSS.escape(sourceId)}"]`);
      if (sourceRow) {
        sourceRow.classList.add("board-drag-source");
      }

      pointerDragState = {
        pointerId: ev.pointerId,
        sourceId,
        targetId: null,
        ghostEl: createDragGhost(capitalizeFirst(sourceItem.text), ev.clientX, ev.clientY)
      };

      try {
        handle.setPointerCapture(ev.pointerId);
      } catch {}
    });

    listEl.addEventListener("pointermove", (ev) => {
      if (!pointerDragState || ev.pointerId !== pointerDragState.pointerId) return;
      ev.preventDefault();
      updateDragGhostPosition(pointerDragState.ghostEl, ev.clientX, ev.clientY);

      const allItems = loadItems();
      const sourceItem = allItems.find((x) => x.id === pointerDragState.sourceId);
      const overRow = findNoteRowAtPoint(ev.clientX, ev.clientY);
      const candidateId = overRow ? overRow.getAttribute("data-note-id") : null;
      const targetItem = candidateId ? allItems.find((x) => x.id === candidateId) : null;

      const validTarget =
        Boolean(candidateId && targetItem && sourceItem) &&
        candidateId !== pointerDragState.sourceId &&
        isSameGroup(sourceItem, targetItem);

      listEl.querySelectorAll(".board-drag-target").forEach((el) => el.classList.remove("board-drag-target"));
      if (validTarget && overRow) {
        overRow.classList.add("board-drag-target");
        pointerDragState.targetId = candidateId;
      } else {
        pointerDragState.targetId = null;
      }
    });

    function finishPointerDrag(ev) {
      if (!pointerDragState || ev.pointerId !== pointerDragState.pointerId) return;
      ev.preventDefault();

      const sourceId = pointerDragState.sourceId;
      const overRow = findNoteRowAtPoint(ev.clientX, ev.clientY);
      const targetId =
        (overRow ? overRow.getAttribute("data-note-id") : null) || pointerDragState.targetId;

      suppressNextClickUntil = Date.now() + 250;
      clearDragHighlights();

      if (sourceId && targetId && sourceId !== targetId) {
        moveNoteInVisibleOrder(sourceId, targetId);
      }
    }

    listEl.addEventListener("pointerup", finishPointerDrag);
    listEl.addEventListener("pointercancel", finishPointerDrag);
  }

  function bindListEvents() {
    if (listEventsBound) return;
    const listEl = document.getElementById("boardList");
    if (!listEl) return;
    listEventsBound = true;

    bindPointerDrag(listEl);

    listEl.addEventListener("change", (ev) => {
      if (Date.now() < suppressNextClickUntil) return;
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target || target.getAttribute("data-action") !== "toggle-done") return;
      const row = target.closest("[data-note-id]");
      const id = row ? row.getAttribute("data-note-id") : "";
      if (id) {
        window.samlToggleBoardDone(id);
      }
    });

    listEl.addEventListener("click", (ev) => {
      if (Date.now() < suppressNextClickUntil) return;
      const actionEl =
        ev.target instanceof Element ? ev.target.closest("[data-action]") : null;
      if (!actionEl) return;
      const action = actionEl.getAttribute("data-action");
      if (action === "toggle-done") return;
      const row = actionEl.closest("[data-note-id]");
      const id = row ? row.getAttribute("data-note-id") : "";
      if (!id) return;

      if (action === "start-edit") {
        window.samlStartEditBoardNote(id);
      } else if (action === "save-edit") {
        window.samlSaveEditBoardNote(id);
      } else if (action === "cancel-edit") {
        window.samlCancelEditBoardNote();
      } else if (action === "toggle-pin") {
        window.samlToggleBoardPin(id);
      } else if (action === "toggle-private") {
        window.samlToggleBoardPrivate(id);
      } else if (action === "delete") {
        window.samlDeleteBoardNote(id);
      }
    });

    listEl.addEventListener("keydown", (ev) => {
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target || !target.matches("[data-edit-input]")) return;
      const id = target.getAttribute("data-edit-input") || "";
      if (ev.key === "Enter") {
        ev.preventDefault();
        window.samlSaveEditBoardNote(id);
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        window.samlCancelEditBoardNote();
      }
    });
  }

  function applyRemoteData(data) {
    if (!data || typeof data !== "object" || !Array.isArray(data.boardNotes)) return;
    isApplyingRemote = true;
    try {
      saveItems(data.boardNotes, { skipRemote: true });
    } finally {
      isApplyingRemote = false;
    }
    render("");
  }

  async function bindFirestoreSync(user) {
    if (typeof unsubscribeFirestore === "function") {
      unsubscribeFirestore();
      unsubscribeFirestore = null;
    }

    const activeUser = user !== undefined ? user : getActiveUser();
    const fs = window.samlFirestore;
    if (!activeUser || !fs) {
      render("");
      return;
    }

    try {
      if (typeof fs.getSharedState === "function") {
        const snap = await fs.getSharedState();
        if (snap) applyRemoteData(snap);
      }
    } catch {}

    if (typeof fs.subscribeSharedState === "function") {
      unsubscribeFirestore = fs.subscribeSharedState((snap) => {
        applyRemoteData(snap);
      });
    }
  }

  function init() {
    checkStorage();
    loadItems();
    bindListEvents();
    render("");

    if (window.samlAuth && typeof window.samlAuth.onAuthChange === "function" && !unsubscribeAuth) {
      unsubscribeAuth = window.samlAuth.onAuthChange((user) => {
        bindFirestoreSync(user);
        render("");
      });
    } else {
      bindFirestoreSync(getActiveUser());
    }

    if (
      window.samlUserTheme &&
      typeof window.samlUserTheme.onUserColorsChange === "function" &&
      !unsubscribeTheme
    ) {
      unsubscribeTheme = window.samlUserTheme.onUserColorsChange(() => {
        render("");
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.addEventListener("load", () => {
    bindFirestoreSync(getActiveUser());
    render("");
  });
})();
