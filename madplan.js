// madplan.js — SAML madplan (lokal lagring + Firestore-synk + historik-forslag)
(function () {
  "use strict";

  const PLAN_KEY = "saml_meal_plan_v1";
  const HISTORY_KEY = "saml_meal_history_v1";
  const PREFS_KEY = "saml_meal_prefs_v1";
  const MAX_HISTORY_ITEMS = 200;
  const ROLLING_DAYS = 10;

  let memoryPlan = {};
  let memoryHistory = {};
  let memoryPrefs = { suggestionsOpen: true };
  let storageAvailable = true;
  let unsubscribeRemote = null;
  let unsubscribeAuth = null;
  let boundUserKey = "";
  let isApplyingRemote = false;
  let selectedDateKey = "";
  let editingDateKey = null;

  function checkStorage() {
    try {
      const testKey = "saml_meal_storage_test_v1";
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

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function toDateKey(dateObj) {
    return `${dateObj.getFullYear()}-${pad2(dateObj.getMonth() + 1)}-${pad2(dateObj.getDate())}`;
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

  function resolveEntryOwnerName(entry) {
    const key = entry && entry.ownerKey ? String(entry.ownerKey).trim().toLowerCase() : "";
    const theme = window.samlUserTheme;
    if (key && theme && typeof theme.formatUserName === "function") {
      const liveName = theme.formatUserName(key);
      if (liveName && String(liveName).trim()) {
        return String(liveName).trim();
      }
    }
    return entry && entry.ownerName ? String(entry.ownerName).trim() : "";
  }

  function normalizeEntry(entry) {
    if (!entry) return null;
    if (typeof entry === "string") {
      const dish = entry.trim();
      return dish ? { dish, ownerKey: "", ownerName: "" } : null;
    }
    if (typeof entry === "object") {
      const dish = String(entry.dish || entry.text || entry.name || "").trim();
      if (!dish) return null;
      return {
        dish,
        ownerKey: entry.ownerKey ? String(entry.ownerKey).trim().toLowerCase() : "",
        ownerName: entry.ownerName ? String(entry.ownerName).trim() : ""
      };
    }
    return null;
  }

  function normalizePlan(planObj) {
    if (!planObj || typeof planObj !== "object") return {};
    const clean = {};
    for (const [dateKey, val] of Object.entries(planObj)) {
      const norm = normalizeEntry(val);
      if (norm) {
        clean[dateKey] = norm;
      }
    }
    return clean;
  }

  function trimHistoryToLimit(historyObj, maxItems = MAX_HISTORY_ITEMS) {
    if (!historyObj || typeof historyObj !== "object") return {};
    const entries = Object.entries(historyObj)
      .filter(
        ([key, val]) =>
          Boolean(String(key || "").trim()) && val && typeof val === "object"
      )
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
    if (
      window.samlFirestore &&
      typeof window.samlFirestore.saveSharedPatch === "function"
    ) {
      Promise.resolve(window.samlFirestore.saveSharedPatch(patch)).catch(() => {});
    }
  }

  function loadPlan() {
    if (!storageAvailable) return normalizePlan(memoryPlan);
    try {
      const raw = window.localStorage.getItem(PLAN_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return normalizePlan(parsed);
    } catch {
      return normalizePlan(memoryPlan);
    }
  }

  function savePlan(planObj, statusMessage = "", options = {}) {
    const clean = normalizePlan(planObj);
    memoryPlan = { ...clean };
    if (storageAvailable) {
      try {
        window.localStorage.setItem(PLAN_KEY, JSON.stringify(clean));
      } catch {}
    }
    if (!options.skipRemote) {
      syncRemoteState({ mealPlan: clean });
    }
    render(statusMessage);
  }

  function loadHistory() {
    if (!storageAvailable) return trimHistoryToLimit(memoryHistory);
    try {
      const raw = window.localStorage.getItem(HISTORY_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return trimHistoryToLimit(parsed);
    } catch {
      return trimHistoryToLimit(memoryHistory);
    }
  }

  function saveHistory(historyObj, options = {}) {
    const trimmed = trimHistoryToLimit(historyObj);
    memoryHistory = { ...trimmed };
    if (storageAvailable) {
      try {
        window.localStorage.setItem(HISTORY_KEY, JSON.stringify(trimmed));
      } catch {}
    }
    if (!options.skipRemote) {
      syncRemoteState({ mealHistory: trimmed });
    }
  }

  function recordDishHistory(dishName) {
    const clean = String(dishName || "").trim();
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

  function savePrefs(prefs) {
    const normalized = {
      suggestionsOpen: Boolean(prefs && prefs.suggestionsOpen)
    };
    memoryPrefs = { ...normalized };
    if (storageAvailable) {
      try {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify(normalized));
      } catch {}
    }
  }

  function getRollingTenDays() {
    const days = [];
    const now = new Date();
    const formatter = new Intl.DateTimeFormat("da-DK", {
      weekday: "short",
      day: "numeric",
      month: "short"
    });
    for (let i = 0; i < ROLLING_DAYS; i++) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
      const key = toDateKey(d);
      const label =
        i === 0
          ? `I dag (${formatter.format(d)})`
          : i === 1
            ? `I morgen (${formatter.format(d)})`
            : formatter.format(d);
      days.push({ key, label, date: d });
    }
    return days;
  }

  function ensureSelectedDay(days) {
    if (!Array.isArray(days) || days.length === 0) return "";
    if (!days.some((d) => d.key === selectedDateKey)) {
      selectedDateKey = days[0].key;
    }
    return selectedDateKey;
  }

  function setDayDish(dateKey, dishName) {
    const clean = String(dishName || "").trim();
    const plan = loadPlan();
    if (!clean) {
      delete plan[dateKey];
      editingDateKey = null;
      savePlan(plan, "Ret fjernet");
      return;
    }
    const meta = getActiveUserMeta();
    plan[dateKey] = {
      dish: clean,
      ownerKey: meta.ownerKey,
      ownerName: meta.ownerName
    };
    recordDishHistory(clean);
    editingDateKey = null;
    savePlan(plan, `Gemt: ${clean}`);
  }

  function clearDayPlan(dateKey) {
    const days = getRollingTenDays();
    const targetKey = dateKey || ensureSelectedDay(days);
    if (!targetKey) return;
    const plan = loadPlan();
    delete plan[targetKey];
    if (editingDateKey === targetKey) editingDateKey = null;
    savePlan(plan, "Dag tømt");
  }

  function renderSuggestions() {
    const countEl = document.getElementById("mealSuggestCount");
    const toggleEl = document.getElementById("mealSuggestToggle");
    const chipsEl = document.getElementById("mealSuggestChips");
    if (!countEl || !toggleEl || !chipsEl) return;

    const prefs = loadPrefs();
    const hist = loadHistory();
    const entries = Object.entries(hist)
      .filter(
        ([key, val]) =>
          Boolean(String(key || "").trim()) && val && typeof val === "object"
      )
      .sort(([, a], [, b]) => {
        const countDiff = (Number(b.count) || 0) - (Number(a.count) || 0);
        if (countDiff !== 0) return countDiff;
        return (Number(b.lastUsed) || 0) - (Number(a.lastUsed) || 0);
      })
      .map(([, val]) => String(val.label || "").trim())
      .filter(Boolean)
      .slice(0, 12);

    countEl.textContent = `Historik-forslag (${Object.keys(hist).length}/${MAX_HISTORY_ITEMS})`;
    toggleEl.textContent = prefs.suggestionsOpen ? "Skjul" : "Vis";
    chipsEl.style.display = prefs.suggestionsOpen ? "" : "none";

    if (!prefs.suggestionsOpen) return;

    if (entries.length === 0) {
      chipsEl.innerHTML = `<span class="meal-empty-hint">Ingen tidligere retter endnu.</span>`;
      return;
    }

    chipsEl.innerHTML = entries
      .map(
        (dish) =>
          `<button type="button" class="meal-chip" onclick="window.samlPickMealSuggestion('${escapeHtml(dish).replace(/'/g, "&#39;")}')">+ ${escapeHtml(dish)}</button>`
      )
      .join("");
  }

  function render(statusMessage = "") {
    const days = getRollingTenDays();
    const activeKey = ensureSelectedDay(days);
    const plan = loadPlan();
    const todayKey = days[0] ? days[0].key : "";

    const headerCountEl = document.getElementById("mealHeaderCount");
    const countSubEl = document.getElementById("mealCountSub");
    const listEl = document.getElementById("mealTenDayList");
    const statusEl = document.getElementById("mealStatus");

    const plannedCount = days.filter((d) => Boolean(plan[d.key])).length;
    const todayDish = todayKey && plan[todayKey] ? plan[todayKey].dish : "";

    if (headerCountEl) {
      headerCountEl.textContent = todayDish ? todayDish : "Ingen ret i dag";
    }
    if (countSubEl) {
      countSubEl.textContent = `${plannedCount}/${ROLLING_DAYS} dage planlagt`;
    }
    if (statusEl && statusMessage) {
      statusEl.textContent = statusMessage;
    }

    renderSuggestions();

    if (!listEl) return;

    listEl.innerHTML = days
      .map((day) => {
        const entry = plan[day.key] || null;
        const dishText = entry ? entry.dish : "";
        const ownerName = entry ? resolveEntryOwnerName(entry) : "";
        const isSelected = day.key === activeKey;
        const isEditing = editingDateKey === day.key;

        return `
          <div class="meal-day-row${isSelected ? " is-selected" : ""}" onclick="window.samlSelectMealDay('${escapeHtml(day.key)}', event)">
            <div class="meal-day-head">
              <span class="meal-day-label">${escapeHtml(day.label)}</span>
              ${
                ownerName
                  ? `<span class="meal-owner-tag">${escapeHtml(ownerName)}</span>`
                  : ""
              }
            </div>
            ${
              isEditing
                ? `<div class="meal-edit-form" onclick="event.stopPropagation()">
                    <input
                      id="mealInput_${escapeHtml(day.key)}"
                      class="meal-edit-input"
                      type="text"
                      value="${escapeHtml(dishText)}"
                      placeholder="Skriv aftensmad..."
                      onkeydown="if (event.key === 'Enter') { event.preventDefault(); window.samlSaveMealDay('${escapeHtml(day.key)}'); } else if (event.key === 'Escape') { window.samlCancelMealEdit(); }"
                    />
                    <button type="button" class="meal-save-btn" onclick="window.samlSaveMealDay('${escapeHtml(day.key)}')">Gem</button>
                  </div>`
                : `<div class="meal-day-body">
                    <span class="meal-dish-name">${dishText ? escapeHtml(dishText) : "Ikke planlagt"}</span>
                    <div class="meal-day-actions" onclick="event.stopPropagation()">
                      <button type="button" class="meal-edit-btn" onclick="window.samlStartMealEdit('${escapeHtml(day.key)}')">${dishText ? "Ret" : "Planlæg"}</button>
                      ${
                        dishText
                          ? `<button type="button" class="meal-clear-btn" onclick="window.samlClearSpecificMealDay('${escapeHtml(day.key)}')">Ryd</button>`
                          : ""
                      }
                    </div>
                  </div>`
            }
          </div>
        `;
      })
      .join("");

    if (editingDateKey) {
      const inputEl = document.getElementById(`mealInput_${editingDateKey}`);
      if (inputEl && document.activeElement !== inputEl) {
        inputEl.focus();
      }
    }
  }

  function applyRemoteData(remoteData) {
    if (!remoteData || typeof remoteData !== "object") return;
    isApplyingRemote = true;
    try {
      if (remoteData.mealPlan && typeof remoteData.mealPlan === "object") {
        const cleanPlan = normalizePlan(remoteData.mealPlan);
        memoryPlan = { ...cleanPlan };
        if (storageAvailable) {
          try {
            window.localStorage.setItem(PLAN_KEY, JSON.stringify(cleanPlan));
          } catch {}
        }
      }
      if (remoteData.mealHistory && typeof remoteData.mealHistory === "object") {
        const cleanHist = trimHistoryToLimit(remoteData.mealHistory);
        memoryHistory = { ...cleanHist };
        if (storageAvailable) {
          try {
            window.localStorage.setItem(HISTORY_KEY, JSON.stringify(cleanHist));
          } catch {}
        }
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
      if (typeof unsubscribeRemote === "function") {
        unsubscribeRemote();
        unsubscribeRemote = null;
      }
      boundUserKey = "";
      return;
    }

    if (boundUserKey === sessionKey && typeof unsubscribeRemote === "function") {
      return;
    }

    if (typeof unsubscribeRemote === "function") {
      unsubscribeRemote();
      unsubscribeRemote = null;
    }
    boundUserKey = sessionKey;

    try {
      if (typeof fs.getSharedState === "function") {
        const initial = await fs.getSharedState();
        if (initial && boundUserKey === sessionKey) {
          applyRemoteData(initial);
        }
      }
    } catch {}

    if (typeof fs.subscribeSharedState === "function") {
      unsubscribeRemote = fs.subscribeSharedState((remoteData) => {
        if (boundUserKey === sessionKey) {
          applyRemoteData(remoteData);
        }
      });
    }
  }

  window.samlSelectMealDay = function (dateKey, ev) {
    if (ev && ev.stopPropagation) ev.stopPropagation();
    selectedDateKey = dateKey;
    render();
  };

  window.samlStartMealEdit = function (dateKey) {
    selectedDateKey = dateKey;
    editingDateKey = dateKey;
    render();
  };

  window.samlCancelMealEdit = function () {
    editingDateKey = null;
    render();
  };

  window.samlSaveMealDay = function (dateKey) {
    const inputEl = document.getElementById(`mealInput_${dateKey}`);
    if (!inputEl) return;
    setDayDish(dateKey, inputEl.value);
  };

  window.samlClearSpecificMealDay = function (dateKey) {
    clearDayPlan(dateKey);
  };

  window.samlPickMealSuggestion = function (dishName) {
    const days = getRollingTenDays();
    const targetKey = ensureSelectedDay(days);
    if (!targetKey) return;
    setDayDish(targetKey, dishName);
  };

  window.samlClearMealDay = function (ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    if (ev && ev.stopPropagation) ev.stopPropagation();
    const days = getRollingTenDays();
    const activeKey = ensureSelectedDay(days);
    if (activeKey) {
      clearDayPlan(activeKey);
    }
  };

  window.samlToggleMealSuggestions = function (ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    if (ev && ev.stopPropagation) ev.stopPropagation();
    const prefs = loadPrefs();
    savePrefs({ suggestionsOpen: !prefs.suggestionsOpen });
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
