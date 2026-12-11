// indkoebsliste.js — SAML indkøbsliste (lokal lagring + Firestore-synk + brugerfarve/navn + Inspiration-popup)
(function () {
  "use strict";

  const STORAGE_KEY = "saml_shopping_list_v1";
  const HISTORY_KEY = "saml_shopping_history_v1";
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
  let storageAvailable = true;
  let inspirationOpen = false;
  let unsubscribeRemote = null;
  let unsubscribeAuth = null;
  let boundUserKey = "";
  let isApplyingRemote = false;
  let listListenerBound = false;
  let inspirationModalBound = false;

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

  function capitalizeFirst(str) {
    const clean = String(str ?? "").trim().replace(/\s+/g, " ");
    if (!clean) return "";
    return clean.charAt(0).toLocaleUpperCase("da-DK") + clean.slice(1);
  }

  function createItemId() {
    return `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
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
      const text = capitalizeFirst(match[2]);
      return { qty, text: text || capitalizeFirst(trimmed) };
    }
    return { qty: 1, text: capitalizeFirst(trimmed) };
  }

  function normalizeItem(item) {
    const qty = Math.max(1, parseInt(item && item.qty, 10) || 1);
    const id = item && item.id ? String(item.id) : createItemId();
    const text = item && item.text ? capitalizeFirst(item.text) : "";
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
      const cleanLabel = capitalizeFirst(val.label || key);
      const cleanKey = cleanLabel.toLowerCase();
      trimmed[cleanKey] = {
        label: cleanLabel,
        count: Math.max(1, Number(val.count) || 1),
        lastUsed: Number(val.lastUsed) || 0
      };
    }
    return trimmed;
  }

  function readJsonStorage(key, fallback) {
    if (!storageAvailable) return fallback;
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  function writeJsonStorage(key, value) {
    if (!storageAvailable) return false;
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      storageAvailable = false;
      return false;
    }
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
    const rawItems = !storageAvailable
      ? memoryFallback
      : readJsonStorage(STORAGE_KEY, memoryFallback);
    const list = Array.isArray(rawItems) ? rawItems : memoryFallback;
    return list.map(normalizeItem).filter((x) => x.text);
  }

  function saveItems(items, options = {}) {
    const normalized = (Array.isArray(items) ? items : [])
      .map(normalizeItem)
      .filter((x) => x.text);

    memoryFallback = normalized.slice();
    const ok = writeJsonStorage(STORAGE_KEY, normalized);

    if (!options.skipRemote) {
      syncRemoteState({ shoppingItems: normalized });
    }

    return ok;
  }

  function loadHistory() {
    const rawHist = !storageAvailable
      ? memoryHistory
      : readJsonStorage(HISTORY_KEY, memoryHistory);
    return trimHistory(rawHist && typeof rawHist === "object" ? rawHist : memoryHistory);
  }

  function saveHistory(historyObj, options = {}) {
    const trimmed = trimHistory(historyObj);
    memoryHistory = { ...trimmed };
    writeJsonStorage(HISTORY_KEY, trimmed);
    if (!options.skipRemote) {
      syncRemoteState({ shoppingHistory: trimmed });
    }
  }

  function recordHistory(text) {
    const clean = capitalizeFirst(text);
    if (!clean) return;
    const key = clean.toLowerCase();
    const hist = loadHistory();
    const current = hist[key] || { label: clean, count: 0, lastUsed: 0 };
    hist[key] = {
      label: capitalizeFirst(current.label || clean),
      count: (Number(current.count) || 0) + 1,
      lastUsed: Date.now()
    };
    saveHistory(hist);
  }

  function getHistoryDetailedEntries() {
    const hist = loadHistory();
    const seen = new Set();
    const list = [];

    for (const [, val] of sortHistoryEntries(hist)) {
      const label = capitalizeFirst(val.label || "");
      const lower = label.toLowerCase();
      if (label && !seen.has(lower)) {
        seen.add(lower);
        list.push({
          label,
          count: Math.max(1, Number(val.count) || 1),
          lastUsed: Number(val.lastUsed || 0),
          fromHistory: true
        });
      }
    }

    for (const starter of STARTER_SUGGESTIONS) {
      const formattedStarter = capitalizeFirst(starter);
      const lower = formattedStarter.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        list.push({
          label: formattedStarter,
          count: 0,
          lastUsed: 0,
          fromHistory: false
        });
      }
    }

    return list;
  }

  function addItemToList(rawText, qty = 1) {
    const clean = capitalizeFirst(rawText);
    if (!clean) return false;
    const safeQty = Math.max(1, parseInt(qty, 10) || 1);
    recordHistory(clean);
    const meta = getActiveUserMeta();
    const items = loadItems();
    items.unshift({
      id: createItemId(),
      text: clean,
      qty: safeQty,
      done: false,
      ownerKey: meta.ownerKey,
      ownerName: meta.ownerName
    });
    const ok = saveItems(items);
    render(
      safeQty > 1
        ? ok
          ? `Gemt: ${safeQty} × "${clean}"`
          : `Tilføjet uden lagring: ${safeQty} × "${clean}"`
        : ok
          ? `Tilføjet: "${clean}"`
          : `Tilføjet uden lagring: "${clean}"`
    );
    return true;
  }

  function ensureInspirationUi() {
    const suggestBox = document.getElementById("shopSuggestions");
    if (suggestBox) {
      suggestBox.remove();
    }

    const shopBody = document.querySelector("#shopBox .module-body");
    const shopList = document.getElementById("shopList");
    if (shopBody && shopList && !document.getElementById("shopInspirationBar")) {
      const bar = document.createElement("div");
      bar.id = "shopInspirationBar";
      bar.className = "meal-insp-bar";

      const inspBtn = document.createElement("button");
      inspBtn.type = "button";
      inspBtn.id = "shopInspirationBtn";
      inspBtn.className = "meal-insp-btn";
      inspBtn.textContent = "Inspiration";
      inspBtn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        openInspirationModal();
      });

      bar.appendChild(inspBtn);
      shopBody.insertBefore(bar, shopList);
    }

    let modal = document.getElementById("shopInspirationModal");
    if (!modal) {
      modal = document.createElement("div");
      modal.id = "shopInspirationModal";
      modal.className = "meal-insp-backdrop shop-insp-backdrop";
      modal.hidden = true;
      modal.setAttribute("role", "dialog");
      modal.setAttribute("aria-modal", "true");
      modal.setAttribute("aria-labelledby", "shopInspirationTitle");

      modal.innerHTML = `
        <div class="meal-insp-dialog">
          <div class="meal-insp-head">
            <div>
              <h3 id="shopInspirationTitle" class="meal-insp-title">Inspiration</h3>
              <p id="shopInspirationSub" class="meal-insp-sub"></p>
            </div>
            <button type="button" class="meal-insp-close" data-shop-insp-close aria-label="Luk Inspiration">×</button>
          </div>
          <div id="shopInspirationList" class="meal-insp-list"></div>
        </div>
      `;

      document.body.appendChild(modal);
    }

    if (!inspirationModalBound && modal) {
      inspirationModalBound = true;

      modal.addEventListener("click", (ev) => {
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target) return;

        if (target === modal || target.closest("[data-shop-insp-close]")) {
          closeInspirationModal();
          return;
        }

        const addBtn = target.closest("[data-shop-insp-add]");
        if (addBtn) {
          const label = addBtn.getAttribute("data-shop-insp-add") || "";
          if (label) {
            addItemToList(label, 1);
            if (inspirationOpen) {
              renderInspirationModal();
            }
          }
        }
      });

      document.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape" && inspirationOpen) {
          closeInspirationModal();
        }
      });
    }
  }

  function renderInspirationModal() {
    ensureInspirationUi();
    const subEl = document.getElementById("shopInspirationSub");
    const listEl = document.getElementById("shopInspirationList");
    if (!subEl || !listEl) return;

    const items = loadItems();
    const activeTexts = new Set(
      items.map((x) => capitalizeFirst(x.text || "").toLowerCase())
    );

    subEl.textContent = "Klik Tilføj for at lægge varen på indkøbslisten";

    const entries = getHistoryDetailedEntries();
    if (!entries.length) {
      listEl.innerHTML = `<div class="meal-suggest-empty">Ingen gemte varer endnu.</div>`;
      return;
    }

    listEl.innerHTML = entries
      .map((item) => {
        const metaLabel = item.fromHistory
          ? `Købt ${item.count} ${item.count === 1 ? "gang" : "gange"}`
          : "Fra hukommelsen";
        const onList = activeTexts.has(item.label.toLowerCase());
        return `
          <div class="meal-insp-row">
            <div class="meal-insp-meta">
              <span class="meal-insp-dish">${escapeHtml(item.label)}</span>
              <span class="meal-insp-count">${escapeHtml(metaLabel)}${onList ? " · På listen" : ""}</span>
            </div>
            <button
              type="button"
              class="meal-insp-add-btn"
              data-shop-insp-add="${escapeHtml(item.label)}"
            >Tilføj</button>
          </div>
        `;
      })
      .join("");
  }

  function openInspirationModal() {
    inspirationOpen = true;
    ensureInspirationUi();
    renderInspirationModal();
    const modal = document.getElementById("shopInspirationModal");
    if (modal) {
      modal.hidden = false;
    }
  }

  function closeInspirationModal() {
    inspirationOpen = false;
    const modal = document.getElementById("shopInspirationModal");
    if (modal) {
      modal.hidden = true;
    }
  }

  function render(statusText = "") {
    ensureInspirationUi();

    const items = loadItems();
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

    if (inspirationOpen) {
      renderInspirationModal();
    }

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
        const hasColor = Boolean(palette && palette.border && palette.itemBg);
        const classes = ["shop-item"];
        if (item.done) classes.push("is-done");
        if (hasColor && !item.done) classes.push("has-user-color");

        const cssVars = hasColor
          ? `--item-user-border:${palette.border};--item-user-bg:${palette.itemBg};--item-user-text:${palette.qty};`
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

  window.samlOpenShopInspiration = openInspirationModal;
  window.samlCloseShopInspiration = closeInspirationModal;

  window.samlAddSuggestion = function (label) {
    addItemToList(label, 1);
  };

  window.samlAddShopItem = function (ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    if (ev && ev.stopPropagation) ev.stopPropagation();
    const input = document.getElementById("shopInput");
    if (!input) return;

    const raw = (input.value || "").trim();
    if (!raw) return;

    const parsed = parseQtyAndText(raw);
    if (!addItemToList(parsed.text, parsed.qty)) return;

    input.value = "";
    input.focus();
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

  if (
    window.samlUserTheme &&
    typeof window.samlUserTheme.onUserColorsChange === "function"
  ) {
    window.samlUserTheme.onUserColorsChange(() => {
      render();
    });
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
    ensureInspirationUi();
    bindListEvents();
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
    ensureAuthListener();
    bindFirestoreSync();
    render();
  });
})();
