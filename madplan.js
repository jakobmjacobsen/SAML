// madplan.js — SAML Madplan (rullende 10 dage, inline-skrivning med historik-autocomplete, brugerfarve og "Spiser ude")
(function () {
  "use strict";

  const PLAN_KEY = "saml_meal_plan_v1";
  const HISTORY_KEY = "saml_meal_history_v1";
  const PREFS_KEY = "saml_meal_prefs_v1";
  const VISIBLE_DAYS = 10;
  const MAX_HISTORY_ITEMS = 200;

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

  const WEEKDAYS_SHORT = ["Søn", "Man", "Tir", "Ons", "Tor", "Fre", "Lør"];

  let memoryPlan = {};
  let memoryHistory = {};
  let memoryPrefs = { suggestionsOpen: true };
  let storageAvailable = true;
  let editingDateKey = null;
  let activeAutocompleteIndex = -1;
  let unsubscribeRemote = null;
  let unsubscribeAuth = null;
  let isApplyingRemote = false;
  let eventsBound = false;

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

  function getRollingTenDays() {
    const now = new Date();
    const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const days = [];
    for (let i = 0; i < VISIBLE_DAYS; i++) {
      const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i);
      const key = toDateKey(d);
      const wd = WEEKDAYS_SHORT[d.getDay()];
      const dayMonth = `${d.getDate()}/${d.getMonth() + 1}`;
      days.push({
        index: i,
        isToday: i === 0,
        key,
        weekday: wd,
        dateShort: dayMonth,
        fullLabel: `${wd} ${dayMonth}`
      });
    }
    return days;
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

  function getUserColorStyle(entry) {
    const key = entry && entry.ownerKey ? String(entry.ownerKey).trim().toLowerCase() : "";
    if (!key) return null;

    const theme = window.samlUserTheme;
    if (!theme) return null;

    let pal = null;
    if (typeof theme.getUserPalette === "function") {
      pal = theme.getUserPalette(key);
    } else if (typeof theme.getPaletteForUser === "function") {
      pal = theme.getPaletteForUser(key);
    } else if (typeof theme.getUserColorId === "function" && typeof theme.getPaletteEntry === "function") {
      pal = theme.getPaletteEntry(theme.getUserColorId(key));
    }

    if (!pal || typeof pal !== "object") return null;

    const border = pal.border || "";
    const itemBg = pal.itemBg || pal.badgeBg || "";
    const text = pal.qty || pal.text || pal.badgeText || pal.swatch || "";
    if (!border && !itemBg && !text) return null;

    return {
      border: border || "rgba(0, 245, 212, 0.35)",
      itemBg: itemBg || "rgba(0, 245, 212, 0.08)",
      text: text || "#00f5d4"
    };
  }

  function loadPlan() {
    if (!storageAvailable) {
      return memoryPlan && typeof memoryPlan === "object" ? { ...memoryPlan } : {};
    }
    try {
      const raw = window.localStorage.getItem(PLAN_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      storageAvailable = false;
      return memoryPlan && typeof memoryPlan === "object" ? { ...memoryPlan } : {};
    }
  }

  function savePlan(planObj, extraStatus) {
    const cleanPlan = planObj && typeof planObj === "object" ? planObj : {};
    memoryPlan = { ...cleanPlan };
    let ok = true;
    if (storageAvailable) {
      try {
        window.localStorage.setItem(PLAN_KEY, JSON.stringify(cleanPlan));
      } catch {
        storageAvailable = false;
        ok = false;
      }
    } else {
      ok = false;
    }
    syncRemoteState({ mealPlan: cleanPlan });
    render(extraStatus);
    return ok;
  }

  function loadHistory() {
    if (!storageAvailable) {
      return memoryHistory && typeof memoryHistory === "object" ? { ...memoryHistory } : {};
    }
    try {
      const raw = window.localStorage.getItem(HISTORY_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      storageAvailable = false;
      return memoryHistory && typeof memoryHistory === "object" ? { ...memoryHistory } : {};
    }
  }

  function trimHistoryToLimit(histObj) {
    const entries = Object.entries(histObj || {});
    if (entries.length <= MAX_HISTORY_ITEMS) {
      return histObj || {};
    }
    entries.sort((a, b) => {
      const aCount = Number(a[1]?.count || 1);
      const bCount = Number(b[1]?.count || 1);
      if (aCount !== bCount) return bCount - aCount;
      const aTime = Number(a[1]?.lastUsed || 0);
      const bTime = Number(b[1]?.lastUsed || 0);
      return bTime - aTime;
    });
    const kept = entries.slice(0, MAX_HISTORY_ITEMS);
    const next = {};
    for (const [k, v] of kept) {
      next[k] = v;
    }
    return next;
  }

  function saveHistory(histObj) {
    const trimmed = trimHistoryToLimit(histObj);
    memoryHistory = { ...trimmed };
    if (storageAvailable) {
      try {
        window.localStorage.setItem(HISTORY_KEY, JSON.stringify(trimmed));
      } catch {
        storageAvailable = false;
      }
    }
    syncRemoteState({ mealHistory: trimmed });
    return trimmed;
  }

  function recordDishInHistory(dishLabel) {
    const clean = String(dishLabel || "").trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    const hist = loadHistory();
    const existing = hist[key];
    hist[key] = {
      label: existing && existing.label ? existing.label : clean,
      count: existing ? Number(existing.count || 0) + 1 : 1,
      lastUsed: Date.now()
    };
    saveHistory(hist);
  }

  function getAllHistoryAndStarterDishes() {
    const hist = loadHistory();
    const sortedHist = Object.values(hist || {})
      .filter((x) => x && x.label)
      .sort((a, b) => {
        const cDiff = Number(b.count || 0) - Number(a.count || 0);
        if (cDiff !== 0) return cDiff;
        return Number(b.lastUsed || 0) - Number(a.lastUsed || 0);
      })
      .map((x) => x.label);

    const combined = [...sortedHist];
    for (const starter of STARTER_DISHES) {
      const exists = combined.some((item) => item.toLowerCase() === starter.toLowerCase());
      if (!exists) combined.push(starter);
    }
    return combined;
  }

  function getSuggestedDishes(limit) {
    const maxItems = limit || 8;
    return getAllHistoryAndStarterDishes().slice(0, maxItems);
  }

  function getMatchingHistorySuggestions(query, limit) {
    const maxItems = limit || 6;
    const q = String(query || "").trim().toLowerCase();
    const pool = getAllHistoryAndStarterDishes();

    if (!q) {
      return pool.slice(0, maxItems);
    }

    const prefixMatches = [];
    const substringMatches = [];

    for (const dish of pool) {
      const low = dish.toLowerCase();
      if (low === q) continue;
      if (low.startsWith(q)) {
        prefixMatches.push(dish);
      } else if (low.includes(q)) {
        substringMatches.push(dish);
      }
    }

    return [...prefixMatches, ...substringMatches].slice(0, maxItems);
  }

  function loadPrefs() {
    if (!storageAvailable) {
      return { suggestionsOpen: true, ...(memoryPrefs || {}) };
    }
    try {
      const raw = window.localStorage.getItem(PREFS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return {
        suggestionsOpen: parsed && typeof parsed.suggestionsOpen === "boolean" ? parsed.suggestionsOpen : true
      };
    } catch {
      return { suggestionsOpen: true };
    }
  }

  function savePrefs(prefsObj) {
    const next = { suggestionsOpen: Boolean(prefsObj && prefsObj.suggestionsOpen) };
    memoryPrefs = { ...next };
    if (storageAvailable) {
      try {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {
        storageAvailable = false;
      }
    }
  }

  function syncRemoteState(patch) {
    if (isApplyingRemote) return;
    if (window.samlFirestore && typeof window.samlFirestore.saveSharedPatch === "function") {
      window.samlFirestore.saveSharedPatch(patch).catch(() => {});
    }
  }

  function bindFirestoreSync(user) {
    if (typeof unsubscribeRemote === "function") {
      unsubscribeRemote();
      unsubscribeRemote = null;
    }
    if (!user || !window.samlFirestore || typeof window.samlFirestore.subscribeSharedState !== "function") {
      return;
    }
    unsubscribeRemote = window.samlFirestore.subscribeSharedState((remoteData) => {
      if (!remoteData || typeof remoteData !== "object") return;
      isApplyingRemote = true;
      try {
        if (remoteData.mealPlan && typeof remoteData.mealPlan === "object") {
          memoryPlan = { ...remoteData.mealPlan };
          if (storageAvailable) {
            try {
              window.localStorage.setItem(PLAN_KEY, JSON.stringify(memoryPlan));
            } catch {}
          }
        }
        if (remoteData.mealHistory && typeof remoteData.mealHistory === "object") {
          memoryHistory = trimHistoryToLimit(remoteData.mealHistory);
          if (storageAvailable) {
            try {
              window.localStorage.setItem(HISTORY_KEY, JSON.stringify(memoryHistory));
            } catch {}
          }
        }
        render();
      } finally {
        isApplyingRemote = false;
      }
    });
  }

  function setDayDish(dateKey, dishText) {
    if (!dateKey) return;
    const clean = String(dishText || "").trim();
    const plan = loadPlan();
    const meta = getActiveUserMeta();

    if (!clean) {
      delete plan[dateKey];
      if (editingDateKey === dateKey) {
        editingDateKey = null;
        activeAutocompleteIndex = -1;
      }
      savePlan(plan, "");
      return;
    }

    plan[dateKey] = {
      type: "meal",
      dish: clean,
      eatingOut: false,
      ownerKey: meta.ownerKey,
      ownerName: meta.ownerName,
      updatedAt: Date.now()
    };
    recordDishInHistory(clean);
    editingDateKey = null;
    activeAutocompleteIndex = -1;
    savePlan(plan, "");
  }

  function toggleDayEatingOut(dateKey) {
    if (!dateKey) return;
    const plan = loadPlan();
    const current = plan[dateKey];
    const meta = getActiveUserMeta();

    if (current && current.eatingOut) {
      delete plan[dateKey];
      if (editingDateKey === dateKey) {
        editingDateKey = null;
        activeAutocompleteIndex = -1;
      }
      savePlan(plan, "");
      return;
    }

    plan[dateKey] = {
      type: "out",
      dish: "",
      eatingOut: true,
      ownerKey: meta.ownerKey,
      ownerName: meta.ownerName,
      updatedAt: Date.now()
    };
    if (editingDateKey === dateKey) {
      editingDateKey = null;
      activeAutocompleteIndex = -1;
    }
    savePlan(plan, "");
  }

  function clearDayPlan(dateKey) {
    if (!dateKey) return;
    const plan = loadPlan();
    delete plan[dateKey];
    if (editingDateKey === dateKey) {
      editingDateKey = null;
      activeAutocompleteIndex = -1;
    }
    savePlan(plan, "");
  }

  function sendDishToShoppingList(dishName) {
    const clean = String(dishName || "").trim();
    if (!clean) return;
    if (typeof window.samlAddSuggestion === "function") {
      window.samlAddSuggestion(clean);
      render("");
      return;
    }
    try {
      const shopKey = "saml_shopping_list_v1";
      const raw = window.localStorage.getItem(shopKey);
      const list = raw ? JSON.parse(raw) : [];
      const meta = getActiveUserMeta();
      list.unshift({
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        text: clean,
        qty: 1,
        done: false,
        ownerKey: meta.ownerKey,
        ownerName: meta.ownerName
      });
      window.localStorage.setItem(shopKey, JSON.stringify(list));
      window.dispatchEvent(new CustomEvent("samlShoppingListUpdated", { detail: { item: clean } }));
      render("");
    } catch {
      render("");
    }
  }

  function formatHighlightedSuggestion(dish, query) {
    const q = String(query || "").trim();
    if (!q) return escapeHtml(dish);
    const lowDish = dish.toLowerCase();
    const lowQ = q.toLowerCase();
    const idx = lowDish.indexOf(lowQ);
    if (idx === -1) return escapeHtml(dish);

    const before = dish.slice(0, idx);
    const match = dish.slice(idx, idx + q.length);
    const after = dish.slice(idx + q.length);
    return `${escapeHtml(before)}<strong class="meal-ac-match">${escapeHtml(match)}</strong>${escapeHtml(after)}`;
  }

  function renderAutocompleteDropdown(dateKey, query) {
    const matches = getMatchingHistorySuggestions(query, 6);
    if (!matches.length) {
      return "";
    }

    if (activeAutocompleteIndex >= matches.length) {
      activeAutocompleteIndex = matches.length - 1;
    }

    const itemsHtml = matches
      .map((dish, i) => {
        const activeCls = i === activeAutocompleteIndex ? " is-active" : "";
        return `
          <button
            type="button"
            class="meal-ac-item${activeCls}"
            data-ac-dish="${escapeHtml(dish)}"
            data-ac-date="${escapeHtml(dateKey)}"
          >
            ${formatHighlightedSuggestion(dish, query)}
          </button>
        `;
      })
      .join("");

    return `<div class="meal-ac-dropdown" data-ac-list="${escapeHtml(dateKey)}">${itemsHtml}</div>`;
  }

  function updateAutocompleteForInput(inputEl) {
    if (!(inputEl instanceof HTMLInputElement)) return;
    const dateKey = inputEl.getAttribute("data-inline-input") || "";
    if (!dateKey) return;

    const wrapEl = inputEl.closest(".meal-inline-edit");
    if (!wrapEl) return;

    let dropdownEl = wrapEl.querySelector(".meal-ac-dropdown");
    const html = renderAutocompleteDropdown(dateKey, inputEl.value);

    if (!html) {
      if (dropdownEl) dropdownEl.remove();
      return;
    }

    const temp = document.createElement("div");
    temp.innerHTML = html;
    const nextDropdown = temp.firstElementChild;

    if (dropdownEl && nextDropdown) {
      dropdownEl.replaceWith(nextDropdown);
    } else if (nextDropdown) {
      wrapEl.appendChild(nextDropdown);
    }
  }

  function renderSuggestions() {
    const chipsEl = document.getElementById("mealSuggestChips");
    const countEl = document.getElementById("mealSuggestCount");
    const toggleBtn = document.getElementById("mealSuggestToggle");
    if (!chipsEl) return;

    const prefs = loadPrefs();
    const histCount = Object.keys(loadHistory()).length;
    const suggestions = getSuggestedDishes(8);

    if (countEl) {
      countEl.textContent = `Historik-forslag (${histCount}/${MAX_HISTORY_ITEMS})`;
    }
    if (toggleBtn) {
      toggleBtn.textContent = prefs.suggestionsOpen ? "Skjul" : "Vis";
    }

    if (!prefs.suggestionsOpen) {
      chipsEl.innerHTML = "";
      chipsEl.style.display = "none";
      return;
    }

    chipsEl.style.display = "flex";
    if (!suggestions.length) {
      chipsEl.innerHTML = `<span class="meal-suggest-empty">Ingen gemte retter endnu.</span>`;
      return;
    }

    chipsEl.innerHTML = suggestions
      .map(
        (dish) =>
          `<button type="button" class="meal-chip" data-suggest-dish="${escapeHtml(dish)}">+ ${escapeHtml(dish)}</button>`
      )
      .join("");
  }

  function render(extraStatus) {
    const listEl = document.getElementById("mealTenDayList");
    const subEl = document.getElementById("mealCountSub");
    const headerPill = document.getElementById("mealHeaderCount");
    const statusEl = document.getElementById("mealStatus");

    if (!listEl) return;

    const days = getRollingTenDays();
    const plan = loadPlan();

    const todayObj = days[0];
    const todayEntry = todayObj ? plan[todayObj.key] : null;
    const todayDishText = todayEntry && !todayEntry.eatingOut ? String(todayEntry.dish || "").trim() : "";
    const todayIsOut = Boolean(todayEntry && todayEntry.eatingOut);
    const headerDishLabel = todayIsOut
      ? "Spiser ude"
      : todayDishText || "Ingen ret i dag";

    const plannedCount = days.reduce((acc, d) => {
      const entry = plan[d.key];
      return acc + (entry && (entry.eatingOut || String(entry.dish || "").trim()) ? 1 : 0);
    }, 0);

    if (subEl) {
      subEl.textContent = `${plannedCount}/10 dage planlagt`;
    }
    if (headerPill) {
      headerPill.textContent = headerDishLabel;
      headerPill.classList.toggle("has-items", Boolean(todayDishText || todayIsOut));
    }

    if (statusEl) {
      if (extraStatus) {
        statusEl.textContent = extraStatus;
      } else if (!storageAvailable) {
        statusEl.textContent = "Kun midlertidigt i denne fane";
      } else {
        statusEl.textContent = "";
      }
    }

    renderSuggestions();

    listEl.innerHTML = days
      .map((day) => {
        const entry = plan[day.key] || null;
        const isEditing = editingDateKey === day.key;
        const isEatingOut = Boolean(entry && entry.eatingOut);
        const dishText = entry && !entry.eatingOut ? String(entry.dish || "").trim() : "";
        const hasContent = isEatingOut || Boolean(dishText);

        const palette = hasContent ? getUserColorStyle(entry) : null;
        const ownerName = hasContent ? resolveEntryOwnerName(entry) : "";
        const colorClass = palette ? " has-user-color" : "";
        const todayClass = day.isToday ? " is-today" : "";
        const styleAttr = palette
          ? ` style="--item-user-border: ${escapeHtml(palette.border)}; --item-user-bg: ${escapeHtml(palette.itemBg)}; --item-user-text: ${escapeHtml(palette.text)};"`
          : "";

        const ownerTagHtml = ownerName
          ? `<span class="meal-owner-tag">${escapeHtml(ownerName)}</span>`
          : "";

        let contentHtml = "";
        if (isEditing) {
          contentHtml = `
            <div class="meal-inline-edit">
              <div class="meal-inline-input-wrap">
                <input
                  type="text"
                  class="meal-inline-input"
                  data-inline-input="${escapeHtml(day.key)}"
                  value="${escapeHtml(dishText)}"
                  placeholder="Skriv dagens ret..."
                  autocomplete="off"
                />
                ${renderAutocompleteDropdown(day.key, dishText)}
              </div>
              <div class="meal-inline-btns">
                <button type="button" class="meal-mini-btn meal-mini-save" data-action="save-inline" data-date="${escapeHtml(day.key)}">Gem</button>
                <button type="button" class="meal-mini-btn" data-action="cancel-inline" data-date="${escapeHtml(day.key)}">Annuller</button>
              </div>
            </div>
          `;
        } else if (isEatingOut) {
          contentHtml = `
            <div class="meal-entry-main">
              <span class="meal-out-badge">Spiser ude</span>
              ${ownerTagHtml}
            </div>
          `;
        } else if (dishText) {
          contentHtml = `
            <div class="meal-entry-main">
              <span class="meal-dish-text meal-clickable-slot" data-action="edit-day" data-date="${escapeHtml(day.key)}">${escapeHtml(dishText)}</span>
              ${ownerTagHtml}
            </div>
          `;
        } else {
          contentHtml = `
            <div class="meal-entry-main">
              <button type="button" class="meal-empty-btn" data-action="edit-day" data-date="${escapeHtml(day.key)}">Ingen ret valgt</button>
            </div>
          `;
        }

        const shopBtnHtml = dishText
          ? `<button type="button" class="meal-mini-btn" data-action="to-shop" data-dish="${escapeHtml(dishText)}" title="Send til indkøbsliste" aria-label="Send til indkøbsliste">Til indkøb</button>`
          : "";

        const clearBtnHtml = hasContent
          ? `<button type="button" class="meal-mini-btn meal-mini-del" data-action="clear-day" data-date="${escapeHtml(day.key)}" title="Ryd dag" aria-label="Ryd dag">×</button>`
          : "";

        const editBtnLabel = hasContent && !isEatingOut ? "Ret ret" : "Vælg ret";
        const outBtnLabel = isEatingOut ? "Hjemme" : "Spiser ude";

        return `
          <div
            class="meal-day-row${todayClass}${isEatingOut ? " is-eating-out" : ""}${colorClass}"
            data-date-row="${escapeHtml(day.key)}"${styleAttr}
          >
            <div class="meal-day-col">
              <span class="meal-day-name">${escapeHtml(day.weekday)}</span>
              <span class="meal-day-date">${escapeHtml(day.dateShort)}</span>
            </div>
            <div class="meal-day-content">
              ${contentHtml}
            </div>
            <div class="meal-day-actions">
              ${!isEditing ? `<button type="button" class="meal-mini-btn" data-action="edit-day" data-date="${escapeHtml(day.key)}">${editBtnLabel}</button>` : ""}
              <button type="button" class="meal-mini-btn${isEatingOut ? " is-on" : ""}" data-action="toggle-out" data-date="${escapeHtml(day.key)}">${outBtnLabel}</button>
              ${shopBtnHtml}
              ${clearBtnHtml}
            </div>
          </div>
        `;
      })
      .join("");
  }

  function focusInlineInput(dateKey) {
    if (!dateKey) return;
    const focusNow = () => {
      const boxEl = document.getElementById("mealBox");
      if (!boxEl) return;
      const inputs = boxEl.querySelectorAll("[data-inline-input]");
      for (const el of inputs) {
        if (el.getAttribute("data-inline-input") === dateKey && el instanceof HTMLInputElement) {
          el.focus();
          const len = el.value.length;
          try {
            el.setSelectionRange(len, len);
          } catch {}
          break;
        }
      }
    };
    window.requestAnimationFrame(() => {
      focusNow();
      window.setTimeout(focusNow, 20);
    });
  }

  function startEditingDay(dateKey) {
    if (!dateKey) return;
    editingDateKey = dateKey;
    activeAutocompleteIndex = -1;
    render();
    focusInlineInput(dateKey);
  }

  function bindEvents() {
    if (eventsBound) return;
    eventsBound = true;

    document.addEventListener("click", (ev) => {
      const rawTarget = ev.target instanceof Element ? ev.target : null;
      if (!rawTarget) return;
      const mealBox = rawTarget.closest("#mealBox");
      if (!mealBox) return;

      const acBtn = rawTarget.closest("[data-ac-dish]");
      if (acBtn) {
        ev.preventDefault();
        ev.stopPropagation();
        const dish = acBtn.getAttribute("data-ac-dish") || "";
        const dateKey = acBtn.getAttribute("data-ac-date") || editingDateKey;
        if (dish && dateKey) {
          setDayDish(dateKey, dish);
        }
        return;
      }

      const suggestBtn = rawTarget.closest("[data-suggest-dish]");
      if (suggestBtn) {
        ev.preventDefault();
        ev.stopPropagation();
        const dish = suggestBtn.getAttribute("data-suggest-dish") || "";
        const days = getRollingTenDays();
        const targetKey = editingDateKey || (days[0] && days[0].key);
        if (dish && targetKey) {
          setDayDish(targetKey, dish);
        }
        return;
      }

      const actionBtn = rawTarget.closest("[data-action]");
      if (actionBtn) {
        ev.preventDefault();
        ev.stopPropagation();
        const action = actionBtn.getAttribute("data-action");
        const dateKey = actionBtn.getAttribute("data-date");

        if (action === "edit-day" && dateKey) {
          startEditingDay(dateKey);
          return;
        }
        if (action === "cancel-inline") {
          editingDateKey = null;
          activeAutocompleteIndex = -1;
          render();
          return;
        }
        if (action === "save-inline" && dateKey) {
          let val = "";
          const inputs = mealBox.querySelectorAll("[data-inline-input]");
          for (const el of inputs) {
            if (el.getAttribute("data-inline-input") === dateKey && el instanceof HTMLInputElement) {
              val = el.value;
              break;
            }
          }
          setDayDish(dateKey, val);
          return;
        }
        if (action === "toggle-out" && dateKey) {
          toggleDayEatingOut(dateKey);
          return;
        }
        if (action === "clear-day" && dateKey) {
          clearDayPlan(dateKey);
          return;
        }
        if (action === "to-shop") {
          const dish = actionBtn.getAttribute("data-dish") || "";
          sendDishToShoppingList(dish);
          return;
        }
      }
    });

    document.addEventListener("input", (ev) => {
      const rawTarget = ev.target instanceof Element ? ev.target : null;
      if (!rawTarget) return;
      if (!rawTarget.closest("#mealBox")) return;
      if (!rawTarget.matches("[data-inline-input]")) return;

      activeAutocompleteIndex = -1;
      updateAutocompleteForInput(rawTarget);
    });

    document.addEventListener("keydown", (ev) => {
      const rawTarget = ev.target instanceof Element ? ev.target : null;
      if (!rawTarget) return;
      if (!rawTarget.closest("#mealBox")) return;
      if (!rawTarget.matches("[data-inline-input]")) return;
      if (!(rawTarget instanceof HTMLInputElement)) return;

      const dateKey = rawTarget.getAttribute("data-inline-input") || "";
      const matches = getMatchingHistorySuggestions(rawTarget.value, 6);

      if (ev.key === "ArrowDown" && matches.length > 0) {
        ev.preventDefault();
        activeAutocompleteIndex = (activeAutocompleteIndex + 1) % matches.length;
        updateAutocompleteForInput(rawTarget);
        return;
      }

      if (ev.key === "ArrowUp" && matches.length > 0) {
        ev.preventDefault();
        activeAutocompleteIndex = (activeAutocompleteIndex - 1 + matches.length) % matches.length;
        updateAutocompleteForInput(rawTarget);
        return;
      }

      if (ev.key === "Escape") {
        ev.preventDefault();
        editingDateKey = null;
        activeAutocompleteIndex = -1;
        render();
        return;
      }

      if (ev.key === "Enter") {
        ev.preventDefault();
        ev.stopPropagation();
        if (activeAutocompleteIndex >= 0 && matches[activeAutocompleteIndex]) {
          setDayDish(dateKey, matches[activeAutocompleteIndex]);
        } else {
          setDayDish(dateKey, rawTarget.value);
        }
      }
    });
  }

  window.samlToggleMealSuggestions = function (ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    if (ev && ev.stopPropagation) ev.stopPropagation();
    const prefs = loadPrefs();
    savePrefs({ suggestionsOpen: !prefs.suggestionsOpen });
    render();
  };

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
    bindEvents();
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
