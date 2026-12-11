// indkoebsliste.js — SAML indkøbsliste (lokal lagring + Firestore-synk + brugerfarve/navn)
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

  const DEFAULT_COLOR_PALETTES = {
    blue: {
      border: "rgba(96, 165, 250, 0.36)",
      itemBg: "rgba(96, 165, 250, 0.08)",
      qty: "#93c5fd"
    },
    green: {
      border: "rgba(46, 229, 157, 0.36)",
      itemBg: "rgba(46, 229, 157, 0.08)",
      qty: "#2ee59d"
    },
    purple: {
      border: "rgba(167, 139, 250, 0.38)",
      itemBg: "rgba(167, 139, 250, 0.09)",
      qty: "#c4b5fd"
    },
    amber: {
      border: "rgba(255, 209, 102, 0.38)",
      itemBg: "rgba(255, 209, 102, 0.08)",
      qty: "#ffd166"
    },
    rose: {
      border: "rgba(255, 92, 119, 0.38)",
      itemBg: "rgba(255, 92, 119, 0.08)",
      qty: "#ff8fa3"
    }
  };

  let memoryFallback = [];
  let memoryHistory = {};
  let memoryPrefs = { suggestionsOpen: true };
  let storageAvailable = true;
  let unsubscribeRemote = null;
  let unsubscribeAuth = null;
  let isApplyingRemote = false;
  let listListenerBound = false;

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

  function getActiveUserMeta() {
    const user = getActiveUser();
    if (!user) {
      return { ownerKey: "", ownerName: "" };
    }

    const email = String(user.email || "").trim().toLowerCase();
    const uid = String(user.uid || "").trim();
    const theme = window.samlUserTheme;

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

  function getItemColorStyle(item) {
    const theme = window.samlUserTheme;
    const activeMeta = getActiveUserMeta();
    const key =
      (item && item.ownerKey ? String(item.ownerKey).trim().toLowerCase() : "") ||
      activeMeta.ownerKey;

    if (theme && typeof theme.getUserPalette === "function") {
      const customPalette = theme.getUserPalette(key);
      if (customPalette && typeof customPalette === "object") {
        return customPalette;
      }
    }

    let colorId = "blue";
    if (theme && typeof theme.getUserColorId === "function") {
      colorId = theme.getUserColorId(key) || "blue";
    }

    return DEFAULT_COLOR_PALETTES[colorId] || DEFAULT_COLOR_PALETTES.blue;
  }

  function parseQtyAndText(rawInput) {
    const trimmed = String(rawInput || "").trim();
    const match = trimmed.match(/^(\d+)\s*[xX*]?\s+(.+)$/);
    if (match) {
      const qty = Math.max(1, parseInt(match[1], 10) || 1);
      const text = match[2].trim();
      return { qty, text: text || trimmed };
    }
    return { qty: 1, text: trimmed };
  }

  function normalizeItem(item) {
    const qty = Math.max(1, parseInt(item && item.qty, 10) || 1);
    const id =
      item && item.id
        ? String(item.id)
        : `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const text = item && item.text ? String(item.text).trim() : "";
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

  function trimHistory(historyObj, maxItems = MAX_HISTORY_ITEMS) {
    if (!historyObj || typeof historyObj !== "object") return {};
    const entries = Object.entries(historyObj)
      .filter(([key, val]) => Boolean(String(key || "").trim()) && val && typeof val === "object")
      .sort(([, a], [, b]) => {
        const countDiff = (Number(b.count) || 0) - (Number(a.count) || 0);
        if (countDiff !== 0) return countDiff;
        return (Number(b.lastUsed) || 0) - (Number(a.lastUsed) || 0);
      })
      .slice(0, maxItems);

    const trimmed = {};
    for (const [key, val] of entries) {
      trimmed[key] = {
        label: String(val.label || key).trim(),
        count: Math.max(1, Number(val.count) || 1),
        lastUsed: Number(val.lastUsed) || 0
      };
    }
    return trimmed;
  }

  function syncRemoteState(patch) {
    if (isApplyingRemote) return;
    if (window.samlFirestore && typeof window.samlFirestore.saveSharedPatch === "function") {
      window.samlFirestore.saveSharedPatch(patch).catch(() => {});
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
    const clean = String(text || "").trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    const hist = loadHistory();
    const current = hist[key] || { label: clean, count: 0, lastUsed: 0 };
    hist[key] = {
      label: current.label || clean,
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
    const normalized = {
      suggestionsOpen: Boolean(prefs && prefs.suggestionsOpen)
    };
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

  function getCandidateSuggestions(currentItems, limit = 12) {
    const activeNames = new Set(
      (currentItems || [])
        .filter((x) => !x.done)
        .map((x) => x.text.trim().toLowerCase())
    );

    const hist = loadHistory();
    const learned = Object.values(hist)
      .filter((entry) => entry && entry.label)
      .sort((a, b) => {
        const countDiff = (Number(b.count) || 0) - (Number(a.count) || 0);
        if (countDiff !== 0) return countDiff;
        return (Number(b.lastUsed) || 0) - (Number(a.lastUsed) || 0);
      })
      .map((entry) => String(entry.label).trim());

    const combined = [];
    const seen = new Set();

    for (const candidate of [...learned, ...STARTER_SUGGESTIONS]) {
      const clean = String(candidate || "").trim();
      const lower = clean.toLowerCase();
      if (!clean || seen.has(lower) || activeNames.has(lower)) continue;
      seen.add(lower);
      combined.push(clean);
      if (combined.length >= limit) break;
    }

    return combined;
  }

  function renderSuggestions(currentItems) {
    const wrap = document.getElementById("shopSuggestions");
    const countEl = document.getElementById("shopSuggestCount");
    const toggleBtn = document.getElementById("shopSuggestToggle");
    const chipsEl = document.getElementById("shopSuggestChips");
    if (!wrap || !chipsEl) return;

    const prefs = loadPrefs();
    const isOpen = Boolean(prefs.suggestionsOpen);
    const limit = window.innerWidth <= 480 ? 8 : 12;
    const suggestions = getCandidateSuggestions(currentItems, limit);

    wrap.classList.toggle("is-collapsed", !isOpen);
    if (toggleBtn) {
      toggleBtn.textContent = isOpen ? "Skjul" : "Vis";
    }
    if (countEl) {
      countEl.textContent = `Forslag (${suggestions.length})`;
    }

    if (!suggestions.length) {
      chipsEl.innerHTML = `<span class="shop-suggest-empty">Ingen nye forslag lige nu</span>`;
      return;
    }

    chipsEl.innerHTML = suggestions
      .map(
        (label) => `
          <button
            type="button"
            class="shop-suggest-chip"
            onclick="samlAddSuggestion('${escapeHtml(label)}')"
          >+ ${escapeHtml(label)}</button>
        `
      )
      .join("");
  }

  function render(extraStatus) {
    const listEl = document.getElementById("shopList");
    const subEl = document.getElementById("shopCountSub");
    const headerPill = document.getElementById("shopHeaderCount");
    const clearBtn = document.getElementById("shopClearBtn");
    const statusEl = document.getElementById("shopStatus");
    if (!listEl) return;

    const items = loadItems();
    const remainingItems = items.filter((x) => !x.done);
    const remainingCount = remainingItems.length;
    const remainingUnits = remainingItems.reduce((sum, x) => sum + x.qty, 0);
    const doneCount = items.filter((x) => x.done).length;

    const summaryText =
      remainingCount === 0
        ? "0 ting"
        : `${remainingCount} ting (${remainingUnits} stk)`;

    if (subEl) {
      subEl.textContent = summaryText;
    }
    if (headerPill) {
      headerPill.textContent = remainingCount === 0 ? "0 ting" : `${remainingCount} ting`;
      headerPill.classList.toggle("has-items", remainingCount > 0);
    }
    if (clearBtn) {
      clearBtn.disabled = doneCount === 0;
    }
    if (statusEl) {
      if (extraStatus) {
        statusEl.textContent = extraStatus;
      } else if (!storageAvailable) {
        statusEl.textContent = "Kun midlertidigt";
      } else if (items.length) {
        statusEl.textContent = `Gemt (${items.length} varer)`;
      } else {
        statusEl.textContent = "";
      }
    }

    renderSuggestions(items);

    if (!items.length) {
      listEl.innerHTML = `<div class="shop-empty">Ingen varer endnu — skriv f.eks. "2 mælk" herover.</div>`;
      return;
    }

    const ordered = [
      ...items.filter((x) => !x.done),
      ...items.filter((x) => x.done)
    ];

    listEl.innerHTML = ordered
      .map((item) => {
        const palette = getItemColorStyle(item);
        const ownerName = resolveItemOwnerName(item);
        const hasColorClass = palette ? " has-user-color" : "";
        const styleAttr = palette
          ? ` style="--item-user-border: ${escapeHtml(palette.border)}; --item-user-bg: ${escapeHtml(palette.itemBg)}; --item-user-text: ${escapeHtml(palette.qty)};"`
          : "";
        const ownerTagHtml = ownerName
          ? `<span class="shop-owner-tag">${escapeHtml(ownerName)}</span>`
          : "";

        return `
          <div class="shop-item${item.done ? " is-done" : ""}${hasColorClass}" data-item-id="${escapeHtml(item.id)}"${styleAttr}>
            <label class="shop-check-label">
              <input
                type="checkbox"
                class="shop-checkbox"
                data-action="toggle"
                ${item.done ? "checked" : ""}
              />
              <span class="shop-text">${escapeHtml(item.text)}</span>
              ${ownerTagHtml}
            </label>
            <div class="shop-qty-box">
              <button
                type="button"
                class="shop-qty-btn"
                data-action="dec"
                title="Mindsk antal"
                aria-label="Mindsk antal"
              >−</button>
              <span class="shop-qty-val">${item.qty} stk</span>
              <button
                type="button"
                class="shop-qty-btn"
                data-action="inc"
                title="Øg antal"
                aria-label="Øg antal"
              >+</button>
            </div>
            <button
              type="button"
              class="shop-del-btn"
              data-action="delete"
              title="Fjern vare"
              aria-label="Fjern vare"
            >×</button>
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
      const actionEl = ev.target && ev.target.closest ? ev.target.closest("[data-action]") : null;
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
    if (unsubscribeRemote) {
      unsubscribeRemote();
      unsubscribeRemote = null;
    }

    const fs = window.samlFirestore;
    if (!user || !fs) return;

    try {
      if (typeof fs.getSharedState === "function") {
        const snap = await fs.getSharedState();
        if (snap) {
          applyRemoteData(snap);
        }
      }
    } catch {}

    if (typeof fs.subscribeSharedState === "function") {
      unsubscribeRemote = fs.subscribeSharedState((snap) => {
        applyRemoteData(snap);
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
    const clean = String(label || "").trim();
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

    const raw = (input.value || "").trim();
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
    render(ok ? `Gemt: ${parsed.qty} × "${parsed.text}"` : `Tilføjet uden lagring: ${parsed.qty} × "${parsed.text}"`);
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
    const items = loadItems().map((x) => (x.id === id ? { ...x, done: !x.done } : x));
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

  if (window.samlUserTheme && typeof window.samlUserTheme.onUserColorsChange === "function") {
    window.samlUserTheme.onUserColorsChange(() => {
      render();
    });
  }

  if (window.samlAuth && typeof window.samlAuth.onAuthChange === "function" && !unsubscribeAuth) {
    unsubscribeAuth = window.samlAuth.onAuthChange((user) => {
      bindFirestoreSync(user);
      render();
    });
  }

  function init() {
    checkStorage();
    bindListEvents();
    render();
    const user = getActiveUser();
    if (user && window.samlFirestore) {
      bindFirestoreSync(user);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
