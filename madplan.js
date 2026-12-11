// indkoebsliste.js — SAML indkøbsliste (lokal lagring + Firestore-synk + brugerfarve/navn + Inspiration-popup)
(function () {
  "use strict";

  const STORAGE_KEY = "saml_shopping_list_v1";
  const HISTORY_KEY = "saml_shopping_history_v1";
  const PREFS_KEY = "saml_shopping_prefs_v1";
  const MEAL_PLAN_KEY = "saml_meal_plan_v1";
  const MEAL_HISTORY_KEY = "saml_meal_history_v1";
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

  const STARTER_DISHES = [
    "Lasagne",
    "Kylling i karry",
    "Pasta bolognese",
    "Tacos",
    "Fiskefrikadeller med kartofler",
    "Wok med grøntsager",
    "Burger & ovnkartofler",
    "Suppe med brød"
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
  let boundUserKey = "";
  let isApplyingRemote = false;
  let listListenerBound = false;
  let chipsListenerBound = false;
  let inspirationModalBound = false;
  let inspirationOpen = false;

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
      const text = match[2].trim();
      return { qty, text: text || trimmed };
    }
    return { qty: 1, text: trimmed };
  }

  function normalizeItem(item) {
    const qty = Math.max(1, parseInt(item && item.qty, 10) || 1);
    const id = item && item.id ? String(item.id) : createItemId();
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
      trimmed[key] = {
        label: String(val.label || key).trim(),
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

  function normalizePrefs(prefs) {
    return {
      suggestionsOpen:
        prefs && typeof prefs.suggestionsOpen === "boolean"
          ? prefs.suggestionsOpen
          : true
    };
  }

  function loadPrefs() {
    const rawPrefs = !storageAvailable
      ? memoryPrefs
      : readJsonStorage(PREFS_KEY, memoryPrefs);
    return normalizePrefs(rawPrefs && typeof rawPrefs === "object" ? rawPrefs : memoryPrefs);
  }

  function savePrefs(prefs, options = {}) {
    const normalized = normalizePrefs(prefs);
    memoryPrefs = { ...normalized };
    writeJsonStorage(PREFS_KEY, normalized);
    if (!options.skipRemote) {
      syncRemoteState({ shoppingPrefs: normalized });
    }
  }

  function getSortedSuggestionLabels(historyObj) {
    const seen = new Set();
    const result = [];

    for (const [, val] of sortHistoryEntries(historyObj)) {
      const label = String(val.label || "").trim();
      const lower = label.toLowerCase();
      if (label && !seen.has(lower)) {
        seen.add(lower);
        result.push(label);
      }
    }

    for (const starter of STARTER_SUGGESTIONS) {
      const lower = starter.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        result.push(starter);
      }
    }

    return result.slice(0, 12);
  }

  function getMealHistoryEntries() {
    const rawMealHist = readJsonStorage(MEAL_HISTORY_KEY, {});
    const sorted = sortHistoryEntries(rawMealHist);
    const seen = new Set();
    const list = [];

    for (const [, val] of sorted) {
      const label = String(val.label || "").trim();
      const lower = label.toLowerCase();
      if (label && !seen.has(lower)) {
        seen.add(lower);
        list.push({
          label,
          count: Math.max(1, Number(val.count) || 1),
          lastUsed: Number(val.lastUsed) || 0,
          fromHistory: true
        });
      }
    }

    for (const starter of STARTER_DISHES) {
      const lower = starter.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        list.push({
          label: starter,
          count: 0,
          lastUsed: 0,
          fromHistory: false
        });
      }
    }

    return list;
  }

  function getNextEmptyMealDayInfo() {
    const plan = readJsonStorage(MEAL_PLAN_KEY, {});
    const weekdays = ["Søn", "Man", "Tir", "Ons", "Tor", "Fre", "Lør"];
    const now = new Date();
    const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    for (let i = 0; i < 10; i++) {
      const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const entry = plan && typeof plan === "object" ? plan[key] : null;
      const isOccupied = Boolean(
        entry && (entry.eatingOut || String(entry.dish || "").trim())
      );
      if (!isOccupied) {
        return {
          key,
          label: `${weekdays[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1}`
        };
      }
    }

    return null;
  }

  function ensureInspirationModal() {
    let modal = document.getElementById("shopInspirationModal");
    if (modal) return modal;

    modal = document.createElement("div");
    modal.id = "shopInspirationModal";
    modal.className = "shop-insp-backdrop";
    modal.hidden = true;
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-labelledby", "shopInspirationTitle");

    modal.innerHTML = `
      <div class="shop-insp-dialog">
        <div class="shop-insp-head">
          <div>
            <h3 id="shopInspirationTitle" class="shop-insp-title">Inspiration</h3>
            <p id="shopInspirationSub" class="shop-insp-sub"></p>
          </div>
          <button type="button" class="shop-insp-close" data-insp-close aria-label="Luk Inspiration">×</button>
        </div>
        <div id="shopInspirationList" class="shop-insp-list"></div>
      </div>
    `;

    document.body.appendChild(modal);

    if (!inspirationModalBound) {
      inspirationModalBound = true;

      modal.addEventListener("click", (ev) => {
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target) return;

        if (target === modal || target.closest("[data-insp-close]")) {
          closeInspirationModal();
          return;
        }

        const addBtn = target.closest("[data-insp-add]");
        if (addBtn) {
          const dish = addBtn.getAttribute("data-insp-add") || "";
          addDishToNextMealDay(dish);
        }
      });

      document.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape" && inspirationOpen) {
          closeInspirationModal();
        }
      });
    }

    return modal;
  }

  function renderInspirationModal() {
    const modal = ensureInspirationModal();
    const subEl = document.getElementById("shopInspirationSub");
    const listEl = document.getElementById("shopInspirationList");
    if (!subEl || !listEl) return;

    const nextDay = getNextEmptyMealDayInfo();
    subEl.textContent = nextDay
      ? `Næste ledige dag i madplanen: ${nextDay.label}`
      : "Alle 10 dage i madplanen er udfyldt";

    const dishes = getMealHistoryEntries();
    if (!dishes.length) {
      listEl.innerHTML = `<div class="shop-empty">Ingen retter i historikken endnu.</div>`;
      return;
    }

    listEl.innerHTML = dishes
      .map((item) => {
        const metaText = item.fromHistory
          ? `Brugt ${item.count} ${item.count === 1 ? "gang" : "gange"}`
          : "Forslag";
        return `
          <div class="shop-insp-row">
            <div class="shop-insp-meta">
              <span class="shop-insp-dish">${escapeHtml(item.label)}</span>
              <span class="shop-insp-count">${escapeHtml(metaText)}</span>
            </div>
            <button
              type="button"
              class="shop-insp-add-btn"
              data-insp-add="${escapeHtml(item.label)}"
              ${nextDay ? "" : "disabled"}
            >Tilføj til madplan</button>
          </div>
        `;
      })
      .join("");
  }

  function openInspirationModal() {
    inspirationOpen = true;
    const modal = ensureInspirationModal();
    renderInspirationModal();
    modal.hidden = false;
  }

  function closeInspirationModal() {
    inspirationOpen = false;
    const modal = document.getElementById("shopInspirationModal");
    if (modal) {
      modal.hidden = true;
    }
  }

  function addDishToNextMealDay(dishLabel) {
    const clean = String(dishLabel || "").trim();
    if (!clean) return;

    if (typeof window.samlAddMealToNextFreeDay === "function") {
      const result = window.samlAddMealToNextFreeDay(clean);
      if (result && result.ok) {
        renderInspirationModal();
        render(`"${clean}" sat på ${result.dayLabel}`);
        return;
      }
      render(result && result.reason ? result.reason : "Ingen ledige dage i madplanen");
      renderInspirationModal();
      return;
    }

    const nextDay = getNextEmptyMealDayInfo();
    if (!nextDay) {
      render("Ingen ledige dage i madplanen");
      renderInspirationModal();
      return;
    }

    const plan = readJsonStorage(MEAL_PLAN_KEY, {});
    const safePlan = plan && typeof plan === "object" && !Array.isArray(plan) ? plan : {};
    const meta = getActiveUserMeta();

    safePlan[nextDay.key] = {
      type: "meal",
      dish: clean,
      eatingOut: false,
      ownerKey: meta.ownerKey,
      ownerName: meta.ownerName,
      updatedAt: Date.now()
    };

    writeJsonStorage(MEAL_PLAN_KEY, safePlan);
    syncRemoteState({ mealPlan: safePlan });
    renderInspirationModal();
    render(`"${clean}" sat på ${nextDay.label}`);
  }

  function ensureInspirationButton() {
    if (document.getElementById("shopInspirationBtn")) return;
    const clearBtn = document.getElementById("shopClearBtn");
    const addBtn = document.querySelector(".shop-add-btn");
    const formEl = document.querySelector(".shop-form");
    const footerEl = document.querySelector(".shop-footer");

    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "shopInspirationBtn";
    btn.className = "shop-insp-btn";
    btn.textContent = "Inspiration";
    btn.addEventListener("click", (ev) => {
      ev.preventDefault();
      openInspirationModal();
    });

    if (clearBtn && clearBtn.parentElement) {
      clearBtn.parentElement.insertBefore(btn, clearBtn);
    } else if (addBtn && addBtn.parentElement) {
      addBtn.parentElement.appendChild(btn);
    } else if (footerEl) {
      footerEl.appendChild(btn);
    } else if (formEl) {
      formEl.appendChild(btn);
    }
  }

  function addItemToList(rawText, qty = 1) {
    const clean = String(rawText || "").trim();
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

  function renderSuggestions(items) {
    const wrapEl = document.getElementById("shopSuggestions");
    const countEl = document.getElementById("shopSuggestCount");
    const toggleEl = document.getElementById("shopSuggestToggle");
    const chipsEl = document.getElementById("shopSuggestChips");
    if (!countEl || !toggleEl || !chipsEl) return;

    const prefs = loadPrefs();
    const labels = getSortedSuggestionLabels(loadHistory());
    const activeTexts = new Set(
      (Array.isArray(items) ? items : []).map((x) => String(x.text || "").toLowerCase())
    );

    if (wrapEl) {
      wrapEl.classList.toggle("is-collapsed", !prefs.suggestionsOpen);
    }
    countEl.textContent = `Forslag (${labels.length})`;
    toggleEl.textContent = prefs.suggestionsOpen ? "Skjul" : "Vis";

    if (!prefs.suggestionsOpen) {
      chipsEl.innerHTML = "";
      return;
    }

    chipsEl.innerHTML = labels
      .map((label) => {
        const alreadyAdded = activeTexts.has(label.toLowerCase());
        return `<button type="button" class="shop-suggest-chip${alreadyAdded ? " is-added" : ""}" data-suggestion="${escapeHtml(label)}">+ ${escapeHtml(label)}</button>`;
      })
      .join("");
  }

  function render(statusText = "") {
    ensureInspirationButton();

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

    renderSuggestions(items);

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
                aria-label="Markér ${escapeHtml(item.text)}"
              />
              <span class="shop-text">${escapeHtml(item.text)}</span>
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
    if (!listListenerBound) {
      const listEl = document.getElementById("shopList");
      if (listEl) {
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
    }

    if (!chipsListenerBound) {
      const chipsEl = document.getElementById("shopSuggestChips");
      if (chipsEl) {
        chipsListenerBound = true;
        chipsEl.addEventListener("click", (ev) => {
          const btn =
            ev.target && ev.target.closest ? ev.target.closest("[data-suggestion]") : null;
          if (!btn) return;
          const label = btn.getAttribute("data-suggestion") || "";
          if (label) {
            window.samlAddSuggestion(label);
          }
        });
      }
    }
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
      if (data.mealHistory && typeof data.mealHistory === "object") {
        writeJsonStorage(MEAL_HISTORY_KEY, data.mealHistory);
      }
      if (data.mealPlan && typeof data.mealPlan === "object") {
        writeJsonStorage(MEAL_PLAN_KEY, data.mealPlan);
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

  window.samlOpenShopInspiration = openInspirationModal;
  window.samlCloseShopInspiration = closeInspirationModal;

  window.addEventListener("resize", () => {
    renderSuggestions(loadItems());
  });

  window.addEventListener("storage", (ev) => {
    if (!ev || (ev.key !== MEAL_HISTORY_KEY && ev.key !== MEAL_PLAN_KEY)) return;
    if (inspirationOpen) {
      renderInspirationModal();
    }
  });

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
    ensureInspirationButton();
    ensureInspirationModal();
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
