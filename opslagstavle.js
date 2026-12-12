// opslagstavle.js — SAML Opslagstavle (fælles huskeliste, redigering, fremhævning i top & private noter)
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
  let lastStatus = "";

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

  function normalizeItem(raw) {
    if (!raw || typeof raw !== "object") return null;
    const text = String(raw.text || "").trim();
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
      createdAt: Number(raw.createdAt) || Date.now()
    };
  }

  function canViewItem(item) {
    if (!item) return false;
    if (!item.isPrivate) return true;
    const currentKey = getActiveUserMeta().ownerKey;
    return Boolean(currentKey && item.privateOwnerKey && item.privateOwnerKey === currentKey);
  }

  function getSortedVisibleItems(items) {
    return (Array.isArray(items) ? items : [])
      .filter(canViewItem)
      .slice()
      .sort((a, b) => {
        if (a.done !== b.done) return a.done ? 1 : -1;
        if (!a.done && a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.createdAt - a.createdAt;
      });
  }

  function loadItems() {
    if (!storageAvailable) return memoryItems.slice();
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(parsed)) return memoryItems.slice();
      const clean = parsed.map(normalizeItem).filter(Boolean);
      memoryItems = clean.slice();
      return clean;
    } catch {
      storageAvailable = false;
      return memoryItems.slice();
    }
  }

  function saveItems(items, options = {}) {
    const normalized = (Array.isArray(items) ? items : [])
      .map(normalizeItem)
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

  function render(statusOverride) {
    const allItems = loadItems();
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
          tags.push(`<span class="board-tag is-pinned">Fremhævet</span>`);
        }
        if (item.isPrivate) {
          tags.push(`<span class="board-tag is-private">Privat</span>`);
        }
        if (ownerName) {
          tags.push(`<span class="board-tag board-owner-tag">${escapeHtml(ownerName)}</span>`);
        }

        const bodyHtml = isEditing
          ? `
            <div class="board-edit-row">
              <input
                type="text"
                class="board-input"
                maxlength="240"
                data-edit-input="${escapeHtml(item.id)}"
                value="${escapeHtml(item.text)}"
                autocomplete="off"
              />
              <button type="button" class="board-mini-btn" data-action="save-edit">Gem</button>
              <button type="button" class="board-mini-btn" data-action="cancel-edit">Annuller</button>
            </div>
          `
          : `
            <div class="board-item-top">
              <label class="board-check-label">
                <input
                  type="checkbox"
                  class="board-checkbox"
                  data-action="toggle-done"
                  ${item.done ? "checked" : ""}
                  aria-label="Markér ${escapeHtml(item.text)}"
                />
                <span class="board-text">${escapeHtml(item.text)}</span>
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
                class="board-mini-btn"
                data-action="start-edit"
              >Rediger</button>
              <button
                type="button"
                class="board-mini-btn${item.pinned ? " is-active-pin" : ""}"
                data-action="toggle-pin"
              >${item.pinned ? "Fjern fremhæv" : "Fremhæv"}</button>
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

    const text = String(input.value || "").trim();
    if (!text) return;

    const meta = getActiveUserMeta();
    const items = loadItems();
    items.unshift({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      text,
      done: false,
      pinned: false,
      isPrivate: false,
      privateOwnerKey: "",
      ownerKey: meta.ownerKey,
      ownerName: meta.ownerName,
      createdAt: Date.now()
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
    const nextText = input instanceof HTMLInputElement ? input.value.trim() : "";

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

  function bindListEvents() {
    const listEl = document.getElementById("boardList");
    if (!listEl) return;

    listEl.addEventListener("change", (ev) => {
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target || target.getAttribute("data-action") !== "toggle-done") return;
      const row = target.closest("[data-note-id]");
      const id = row ? row.getAttribute("data-note-id") : "";
      if (id) {
        window.samlToggleBoardDone(id);
      }
    });

    listEl.addEventListener("click", (ev) => {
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
