// indkoebsliste.js — SAML indkøbsliste (lokal lagring + Firestore-synk + central brugerfarve/navn)
(function () {
  "use strict";

  const STORAGE_KEY = "saml_shopping_list_v1";
  const HISTORY_KEY = "saml_shopping_history_v1";
  const PREFS_KEY = "saml_shopping_prefs_v1";
  const MAX_HISTORY_ITEMS = 200;

  const STARTER_SUGGESTIONS = [
    "Mælk",
    "Rugbrød",
    "Smør",
    "Æg",
    "Ost",
    "Kaffe",
    "Agurk",
    "Bananer",
    "Hakket oksekød",
    "Pasta",
    "Tomater",
    "Yoghurt"
  ];

  let memoryFallback = [];
  let memoryHistory = {};
  let memoryPrefs = { suggestionsOpen: true };
  let storageAvailable = true;
  let unsubscribeRemote = null;
  let unsubscribeAuth = null;
  let unsubscribeTheme = null;
  let boundUserKey = "";
  let isApplyingRemote = false;
  let listListenerBound = false;
  let suggestListenerBound = false;

  function capitalizeFirst(str) {
    const clean = String(str ?? "").trim().replace(/\s+/g, " ");
    if (!clean) return "";
    return clean.charAt(0).toLocaleUpperCase("da-DK") + clean.slice(1);
  }

  function checkStorage() {
    try {
      const testKey = "saml_storage_test_v1";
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

  function getUserSessionKey(user) {
    if (!user) return "";
    const uid = String(user.uid || "").trim().toLowerCase();
    const email = String(user.email || "").trim().toLowerCase();
    return uid || email;
  }

  function getActiveUserMeta() {
    const user = getActiveUser();
    const theme = window.samlUserTheme;

    if (!user) {
      const fallbackKey =
        theme && typeof theme.getActiveUserKey === "function"
          ? theme.getActiveUserKey()
          : "";
      const fallbackName =
        fallbackKey && theme && typeof theme.formatUserName === "function"
          ? theme.formatUserName(fallbackKey)
          : "";
      return {
        ownerKey: String(fallbackKey || "").trim().toLowerCase(),
        ownerName: String(fallbackName || "").trim()
      };
    }

    const email = String(user.email || "").trim().toLowerCase();
    const uid = String(user.uid || "").trim();

    const ownerKey =
      theme && typeof theme.getUserKey === "function"
        ? theme.getUserKey(user)
        : email || uid;

    const ownerName =
      theme && typeof theme.formatUserName === "function"
        ? theme.formatUserName(user)
        : email
          ? email.split("@")[0]
          : "Bruger";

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
      return theme.getPaletteEntry("blue");
    }
    return null;
  }

  function getItemColorStyle(item) {
    const theme = window.samlUserTheme;
    const activeMeta = getActiveUserMeta();
    const key =
      (item && item.ownerKey ? String(item.ownerKey).trim().toLowerCase() : "") ||
      activeMeta.ownerKey;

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

  function parseQtyAndText(rawInput) {
    const trimmed = String(rawInput || "").trim();
    const match = trimmed.match(/^(\d+)\s*[xX*]?\s+(.+)$/);
    if (match) {
      const qty = Math.max(1, parseInt(match[1], 10) || 1);
      const text = capitalizeFirst(match[2] || trimmed);
      return { qty, text: text || capitalizeFirst(trimmed) };
    }
    return { qty: 1, text: capitalizeFirst(trimmed) };
  }

  function normalizeItem(item) {
    const qty = Math.max(1, parseInt(item && item.qty, 10) || 1);
    const id = item && item.id ? String(item.id) : `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const text = capitalizeFirst(item && item.text ? item.text : "");
    const done = Boolean(item && item.done);
    const ownerKey = item && item.ownerKey ? String(item.ownerKey).trim().toLowerCase() : "";
    const ownerName = item && item.ownerName ? String(item.ownerName).trim() : "";

    return {
      id,
      text,
      qty,
      done,
      ownerKey,
      ownerName
    };
  }

  function sortHistoryEntries(historyObj) {
    if (!historyObj || typeof historyObj !== "object") return [];
    return Object.entries(historyObj)
      .filter(
        ([key, val]) =>
          Boolean(String(key || "").trim()) && val && typeof val === "object"
      )
      .sort(([, a], [, b]) => {
        const countDiff = (Number(b.count) || 0) - (Number(a.count) || 0);
        if (countDiff !== 0) return countDiff;
        return (Number(b.lastUsed) || 0) - (Number(a.lastUsed) || 0);
      });
  }

  function trimHistory(historyObj, maxItems = MAX_HISTORY_ITEMS) {
    const entries = sortHistoryEntries(historyObj).slice(0, maxItems);
    const trimmed = {};
    for (const [key, val] of entries) {
      const cleanKey = String(key || "").trim().toLowerCase();
      const label = capitalizeFirst(val.label || cleanKey);
      trimmed[cleanKey] = {
        label,
        count: Math.max(1, Number(val.count) || 1),
        lastUsed: Number(val.lastUsed) || 0
      };
    }
    return trimmed;
  }

  function syncRemoteState(patch) {
    if (isApplyingRemote) return;
    if (
      window.samlFirestore &&
      typeof window.samlFirestore.saveSharedPatch === "function"
    ) {
      Promise.resolve(window.samlFirestore.saveSharedPatch(patch)).catch(() => {});
    }
  }

  function loadItems() {
    const source = !storageAvailable
      ? memoryFallback
      : (() => {
          try {
            const raw = window.localStorage.getItem(STORAGE_KEY);
            const parsed = raw ? JSON.parse(raw) : [];
            return Array.isArray(parsed) ? parsed : [];
          } catch {
            storageAvailable = false;
            return memoryFallback;
          }
        })();

    return (Array.isArray(source) ? source : [])
      .map(normalizeItem)
      .filter((x) => x.text);
  }

  function saveItems(items, options = {}) {
    const normalized = (Array.isArray(items) ? items : [])
      .map(normalizeItem)
      .filter((x) => x.text);

    memoryFallback = normalized.slice();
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

    if (!options.skipRemote) {
      syncRemoteState({ shoppingItems: normalized });
    }

    return ok;
  }

  function loadHistory() {
    if (!storageAvailable) return trimHistory(memoryHistory);
    try {
      const raw = window.localStorage.getItem(HISTORY_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return trimHistory(parsed && typeof parsed === "object" ? parsed : {});
    } catch {
      return trimHistory(memoryHistory);
    }
  }

  function saveHistory(historyObj, options = {}) {
    const trimmed = trimHistory(historyObj);
    memoryHistory = { ...trimmed };
    if (storageAvailable) {
      try {
        window.localStorage.setItem(HISTORY_KEY, JSON.stringify(trimmed));
      } catch {}
    }
    if (!options.skipRemote) {
      syncRemoteState({ shoppingHistory: trimmed });
    }
  }

  function recordHistory(text) {
    const formatted = capitalizeFirst(text);
    if (!formatted) return;
    const key = formatted.toLowerCase();
    const hist = loadHistory();
    const current = hist[key] || { label: formatted, count: 0, lastUsed: 0 };
    hist[key] = {
      label: capitalizeFirst(current.label || formatted),
      count: (Number(current.count) || 0) + 1,
      lastUsed: Date.now()
    };
    saveHistory(hist);
  }

  function loadPrefs() {
    if (!storageAvailable) return { ...memoryPrefs };
    try {
      const raw = window.localStorage.getItem(PREFS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return {
        suggestionsOpen:
          parsed && typeof parsed.suggestionsOpen === "boolean"
            ? parsed.suggestionsOpen
            : true
      };
    } catch {
      return { ...memoryPrefs };
    }
  }

  function savePrefs(prefs, options = {}) {
    const normalized = { suggestionsOpen: Boolean(prefs && prefs.suggestionsOpen) };
    memoryPrefs = { ...normalized };
    if (storageAvailable) {
      try {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify(normalized));
      } catch {}
    }
    if (!options.skipRemote) {
      syncRemoteState({ shoppingPrefs: normalized });
    }
  }

  function getSortedSuggestionLabels(historyObj) {
    const sortedLabels = sortHistoryEntries(historyObj)
      .map(([, val]) => capitalizeFirst(val.label || ""))
      .filter(Boolean);

    const seen = new Set();
    const result = [];

    for (const label of sortedLabels) {
      const lower = label.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        result.push(label);
      }
    }

    for (const starter of STARTER_SUGGESTIONS) {
      const cleanStarter = capitalizeFirst(starter);
      const lower = cleanStarter.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        result.push(cleanStarter);
      }
    }

    return result.slice(0, 12);
  }

  function bindSuggestionEvents() {
    if (suggestListenerBound) return;
    const chipsEl = document.getElementById("shopSuggestChips");
    if (!chipsEl) return;
    suggestListenerBound = true;

    chipsEl.addEventListener("click", (ev) => {
      const btn =
        ev.target && ev.target.closest
          ? ev.target.closest("[data-suggestion]")
          : null;
      if (!btn) return;
      ev.stopPropagation();
      const label = btn.getAttribute("data-suggestion") || "";
      if (label) {
        window.samlAddSuggestion(label);
      }
    });
  }

  function renderSuggestions(items) {
    bindSuggestionEvents();

    const countEl = document.getElementById("shopSuggestCount");
    const toggleEl = document.getElementById("shopSuggestToggle");
    const chipsEl = document.getElementById("shopSuggestChips");
    if (!countEl || !toggleEl || !chipsEl) return;

    const prefs = loadPrefs();
    const labels = getSortedSuggestionLabels(loadHistory());
    const activeTexts = new Set(
      (Array.isArray(items) ? items : []).map((x) => String(x.text || "").toLowerCase())
    );

    countEl.textContent = `Forslag (${labels.length})`;
    toggleEl.textContent = prefs.suggestionsOpen ? "Skjul" : "Vis";
    chipsEl.style.display = prefs.suggestionsOpen ? "" : "none";

    if (!prefs.suggestionsOpen) return;

    chipsEl.innerHTML = labels
      .map((label) => {
        const alreadyAdded = activeTexts.has(label.toLowerCase());
        return `<button type="button" class="shop-suggest-chip${alreadyAdded ? " is-added" : ""}" data-suggestion="${escapeHtml(label)}">+ ${escapeHtml(label)}</button>`;
      })
      .join("");
  }

  function claimUnownedItemsForActiveUser(items) {
    const meta = getActiveUserMeta();
    if (!meta.ownerKey) return { items, changed: false };

    let changed = false;
    const updated = (Array.isArray(items) ? items : []).map((item) => {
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

  function render(statusText = "") {
    let items = loadItems();
    const claimed = claimUnownedItemsForActiveUser(items);
    if (claimed.changed) {
      items = claimed.items;
      saveItems(items);
    }

    const headerCountEl = document.getElementById("shopHeaderCount");
    const countSubEl = document.getElementById("shopCountSub");
    const listEl = document.getElementById("shopList");
    const statusEl = document.getElementById("shopStatus");
    const clearBtnEl = document.getElementById("shopClearBtn");

    const totalCount = items.length;
    const totalQty = items.reduce((sum, x) => sum + (Number(x.qty) || 1), 0);
    const doneCount = items.filter((x) => x.done).length;

    if (headerCountEl) {
      headerCountEl.textContent = `${totalCount} varer`;
      headerCountEl.classList.toggle("has-items", totalCount > 0);
    }
    if (countSubEl) {
      countSubEl.textContent = `${totalCount} varer (${totalQty} stk)`;
    }
    if (clearBtnEl) {
      clearBtnEl.disabled = doneCount === 0;
    }
    if (statusEl) {
      statusEl.textContent =
        statusText || (totalCount > 0 ? `Gemt (${totalCount} varer)` : "");
    }

    renderSuggestions(items);

    if (!listEl) return;

    if (items.length === 0) {
      listEl.innerHTML = `<div class="shop-empty">Ingen varer på indkøbslisten endnu.</div>`;
      return;
    }

    listEl.innerHTML = items
      .map((item) => {
        const displayText = capitalizeFirst(item.text);
        const ownerName = resolveItemOwnerName(item);
        const palette = getItemColorStyle(item);
        const hasColor = Boolean(palette && (palette.border || palette.itemBg || palette.text));
        const classes = ["shop-item"];
        if (item.done) classes.push("is-done");
        if (hasColor && !item.done) classes.push("has-user-color");

        const cssVars = hasColor
          ? [
              palette.border ? `--item-user-border:${palette.border};` : "",
              palette.itemBg ? `--item-user-bg:${palette.itemBg};` : "",
              palette.text ? `--item-user-text:${palette.text};` : ""
            ].join("")
          : "";

        return `
          <div class="${classes.join(" ")}" data-item-id="${escapeHtml(item.id)}" style="${cssVars}">
            <label class="shop-check-label">
              <input
                type="checkbox"
                class="shop-checkbox"
                data-action="toggle"
                ${item.done ? "checked" : ""}
                aria-label="Markér ${escapeHtml(displayText)}"
              />
              <span class="shop-text">${escapeHtml(displayText)}</span>
            </label>
            ${
              ownerName
                ? `<span class="shop-owner-tag">${escapeHtml(ownerName)}</span>`
                : ""
            }
            <div class="shop-qty-box">
              <button type="button" class="shop-qty-btn" data-action="dec" aria-label="Mindsk antal">−</button>
              <span class="shop-qty-val">${Number(item.qty) || 1} stk</span>
              <button type="button" class="shop-qty-btn" data-action="inc" aria-label="Øg antal">+</button>
              <button type="button" class="shop-del-btn" data-action="delete" aria-label="Slet vare">×</button>
            </div>
          </div>
        `;
      })
      .join("");
  }

  function bindListEvents() {
    if (listListenerBound) return;
    const listEl = document.getElementById("shopList");
    if (!listEl) return;
    listListenerBound = true;

    listEl.addEventListener("change", (ev) => {
      const target = ev.target;
      if (!target || target.getAttribute("data-action") !== "toggle") return;
      const row = target.closest("[data-item-id]");
      const id = row ? row.getAttribute("data-item-id") : "";
      if (id) {
        window.samlToggleShopItem(id);
      }
    });

    listEl.addEventListener("click", (ev) => {
      const actionEl =
        ev.target && ev.target.closest ? ev.target.closest("[data-action]") : null;
      if (!actionEl) return;
      const action = actionEl.getAttribute("data-action");
      if (action === "toggle") return;
      const row = actionEl.closest("[data-item-id]");
      const id = row ? row.getAttribute("data-item-id") : "";
      if (!id) return;

      if (action === "dec") {
        window.samlChangeShopQty(id, -1);
      } else if (action === "inc") {
        window.samlChangeShopQty(id, 1);
      } else if (action === "delete") {
        window.samlDeleteShopItem(id);
      }
    });
  }

  function applyRemoteData(data) {
    if (!data || typeof data !== "object") return;
    isApplyingRemote = true;
    try {
      if (Array.isArray(data.shoppingItems)) {
        saveItems(data.shoppingItems, { skipRemote: true });
      }
      if (data.shoppingHistory && typeof data.shoppingHistory === "object") {
        saveHistory(data.shoppingHistory, { skipRemote: true });
      }
      if (data.shoppingPrefs && typeof data.shoppingPrefs === "object") {
        savePrefs(data.shoppingPrefs, { skipRemote: true });
      }
    } finally {
      isApplyingRemote = false;
    }
    render();
  }

  async function bindFirestoreSync(user) {
    const activeUser = user !== undefined ? user : getActiveUser();
    const fs = window.samlFirestore;
    const sessionKey = getUserSessionKey(activeUser);

    if (!activeUser || !fs) {
      if (unsubscribeRemote) {
        unsubscribeRemote();
        unsubscribeRemote = null;
      }
      boundUserKey = "";
      return;
    }

    if (boundUserKey === sessionKey && unsubscribeRemote) {
      return;
    }

    if (unsubscribeRemote) {
      unsubscribeRemote();
      unsubscribeRemote = null;
    }
    boundUserKey = sessionKey;

    try {
      if (typeof fs.getSharedState === "function") {
        const snap = await fs.getSharedState();
        if (snap && boundUserKey === sessionKey) {
          applyRemoteData(snap);
        }
      }
    } catch {}

    if (typeof fs.subscribeSharedState === "function") {
      unsubscribeRemote = fs.subscribeSharedState((snap) => {
        if (boundUserKey === sessionKey) {
          applyRemoteData(snap);
        }
      });
    }
  }

  window.samlToggleSuggestions = function (ev) {
    if (ev && ev.stopPropagation) ev.stopPropagation();
    const prefs = loadPrefs();
    prefs.suggestionsOpen = !prefs.suggestionsOpen;
    savePrefs(prefs);
    render();
  };

  window.samlAddSuggestion = function (label) {
    const clean = capitalizeFirst(label);
    if (!clean) return;
    recordHistory(clean);
    const meta = getActiveUserMeta();
    const items = loadItems();
    items.unshift({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      text: clean,
      qty: 1,
      done: false,
      ownerKey: meta.ownerKey,
      ownerName: meta.ownerName
    });
    const ok = saveItems(items);
    render(ok ? `Tilføjet: "${clean}"` : `Tilføjet uden lagring: "${clean}"`);
  };

  window.samlAddShopItem = function (ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    if (ev && ev.stopPropagation) ev.stopPropagation();
    const input = document.getElementById("shopInput");
    if (!input) return;

    const raw = String(input.value || "").trim();
    if (!raw) return;

    const parsed = parseQtyAndText(raw);
    recordHistory(parsed.text);
    const meta = getActiveUserMeta();
    const items = loadItems();
    items.unshift({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      text: parsed.text,
      qty: parsed.qty,
      done: false,
      ownerKey: meta.ownerKey,
      ownerName: meta.ownerName
    });

    const ok = saveItems(items);
    input.value = "";
    input.focus();
    render(
      ok
        ? `Gemt: ${parsed.qty} × "${parsed.text}"`
        : `Tilføjet uden lagring: ${parsed.qty} × "${parsed.text}"`
    );
  };

  window.samlChangeShopQty = function (id, delta) {
    const items = loadItems().map((x) => {
      if (x.id !== id) return x;
      return { ...x, qty: Math.max(1, x.qty + delta) };
    });
    saveItems(items);
    render();
  };

  window.samlToggleShopItem = function (id) {
    const items = loadItems().map((x) =>
      x.id === id ? { ...x, done: !x.done } : x
    );
    saveItems(items);
    render();
  };

  window.samlDeleteShopItem = function (id) {
    const items = loadItems().filter((x) => x.id !== id);
    saveItems(items);
    render();
  };

  window.samlClearDoneShopItems = function () {
    const items = loadItems().filter((x) => !x.done);
    saveItems(items);
    render();
  };

  window.addEventListener("resize", () => {
    renderSuggestions(loadItems());
  });

  function ensureThemeListener() {
    if (
      window.samlUserTheme &&
      typeof window.samlUserTheme.onUserColorsChange === "function" &&
      !unsubscribeTheme
    ) {
      unsubscribeTheme = window.samlUserTheme.onUserColorsChange(() => {
        render();
      });
    }
  }

  function ensureAuthListener() {
    if (
      window.samlAuth &&
      typeof window.samlAuth.onAuthChange === "function" &&
      !unsubscribeAuth
    ) {
      unsubscribeAuth = window.samlAuth.onAuthChange((user) => {
        bindFirestoreSync(user);
        render();
      });
    }
  }

  function init() {
    checkStorage();
    bindListEvents();
    bindSuggestionEvents();
    ensureThemeListener();
    render();
    ensureAuthListener();
    bindFirestoreSync();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.addEventListener("load", () => {
    ensureThemeListener();
    ensureAuthListener();
    bindFirestoreSync();
    render();
  });
})();
