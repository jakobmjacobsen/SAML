// madplan.js — SAML Madplan (rullende 10 dage, brugerfarve, "Spiser ude" og op til 200 gemte retter)
(function () {
  "use strict";

  const PLAN_KEY = "saml_meal_plan_v1";
  const HISTORY_KEY = "saml_meal_history_v1";
  const PREFS_KEY = "saml_meal_prefs_v1";
  const VISIBLE_DAYS = 10;
  const MAX_HISTORY_ITEMS = 200;

  const DEFAULT_COLOR_PALETTES = {
    blue: {
      border: "rgba(96, 165, 250, 0.36)",
      itemBg: "rgba(96, 165, 250, 0.08)",
      text: "#93c5fd"
    },
    green: {
      border: "rgba(46, 229, 157, 0.36)",
      itemBg: "rgba(46, 229, 157, 0.08)",
      text: "#2ee59d"
    },
    purple: {
      border: "rgba(167, 139, 250, 0.38)",
      itemBg: "rgba(167, 139, 250, 0.09)",
      text: "#c4b5fd"
    },
    amber: {
      border: "rgba(255, 209, 102, 0.38)",
      itemBg: "rgba(255, 209, 102, 0.08)",
      text: "#ffd166"
    },
    rose: {
      border: "rgba(255, 92, 119, 0.38)",
      itemBg: "rgba(255, 92, 119, 0.08)",
      text: "#ff8fa3"
    }
  };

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
  let selectedDateKey = null;
  let editingDateKey = null;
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
      let relLabel = "";
      if (i === 0) relLabel = " · I dag";
      else if (i === 1) relLabel = " · I morgen";
      days.push({
        index: i,
        key,
        weekday: wd,
        dateShort: dayMonth,
        fullLabel: `${wd} ${dayMonth}${relLabel}`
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
      const uid = String(user.uid || "").trim();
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
    } else if (theme && typeof theme.getActiveUserKey === "function") {
      ownerKey = theme.getActiveUserKey();
      ownerName =
        typeof theme.formatUserName === "function"
          ? theme.formatUserName(ownerKey)
          : "";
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
    const theme = window.samlUserTheme;
    const activeMeta = getActiveUserMeta();
    const key =
      (entry && entry.ownerKey ? String(entry.ownerKey).trim().toLowerCase() : "") ||
      activeMeta.ownerKey;

    if (theme && typeof theme.getPaletteForUser === "function") {
      const pal = theme.getPaletteForUser(key);
      if (pal && (pal.border || pal.itemBg || pal.qty || pal.text)) {
        return {
          border: pal.border || "rgba(0, 245, 212, 0.35)",
          itemBg: pal.itemBg || "rgba(0, 245, 212, 0.07)",
          text: pal.qty || pal.text || "#00f5d4"
        };
      }
    }

    if (theme && typeof theme.getColorForUser === "function") {
      const colorName = theme.getColorForUser(key);
      if (colorName && DEFAULT_COLOR_PALETTES[colorName]) {
        return DEFAULT_COLOR_PALETTES[colorName];
      }
    }

    return null;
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

  function getSuggestedDishes(limit) {
    const maxItems = limit || 8;
    const hist = loadHistory();
    const list = Object.values(hist || {})
      .filter((x) => x && x.label)
      .sort((a, b) => {
        const cDiff = Number(b.count || 0) - Number(a.count || 0);
        if (cDiff !== 0) return cDiff;
        return Number(b.lastUsed || 0) - Number(a.lastUsed || 0);
      })
      .map((x) => x.label);

    for (const starter of STARTER_DISHES) {
      if (list.length >= maxItems) break;
      const exists = list.some((item) => item.toLowerCase() === starter.toLowerCase());
      if (!exists) list.push(starter);
    }

    return list.slice(0, maxItems);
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

  function ensureSelectedDay(days) {
    if (!Array.isArray(days) || !days.length) return null;
    const found = days.find((d) => d.key === selectedDateKey);
    if (found) return found.key;
    selectedDateKey = days[0].key;
    return selectedDateKey;
  }

  function setDayDish(dateKey, dishText) {
    const days = getRollingTenDays();
    const targetKey = dateKey || ensureSelectedDay(days);
    if (!targetKey) return;
    const clean = String(dishText || "").trim();
    const plan = loadPlan();
    const meta = getActiveUserMeta();

    if (!clean) {
      delete plan[targetKey];
      if (editingDateKey === targetKey) editingDateKey = null;
      savePlan(plan, "Dag ryddet");
      return;
    }

    plan[targetKey] = {
      type: "meal",
      dish: clean,
      eatingOut: false,
      ownerKey: meta.ownerKey,
      ownerName: meta.ownerName,
      updatedAt: Date.now()
    };
    recordDishInHistory(clean);
    editingDateKey = null;
    savePlan(plan, `Gemt: ${clean}`);
  }

  function toggleDayEatingOut(dateKey) {
    const days = getRollingTenDays();
    const targetKey = dateKey || ensureSelectedDay(days);
    if (!targetKey) return;
    const plan = loadPlan();
    const current = plan[targetKey];
    const meta = getActiveUserMeta();

    if (current && current.eatingOut) {
      delete plan[targetKey];
      if (editingDateKey === targetKey) editingDateKey = null;
      savePlan(plan, "Spiser ude fjernet");
      return;
    }

    plan[targetKey] = {
      type: "out",
      dish: "",
      eatingOut: true,
      ownerKey: meta.ownerKey,
      ownerName: meta.ownerName,
      updatedAt: Date.now()
    };
    if (editingDateKey === targetKey) editingDateKey = null;
    savePlan(plan, "Markeret som spiser ude");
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

  function sendDishToShoppingList(dishName) {
    const clean = String(dishName || "").trim();
    if (!clean) return;
    if (typeof window.samlAddSuggestion === "function") {
      window.samlAddSuggestion(clean);
      render(`Sendt til indkøbsliste: ${clean}`);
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
      render(`Sendt til indkøbsliste: ${clean}`);
    } catch {
      render("Kunne ikke sende til indkøbsliste");
    }
  }

  function renderSuggestions(plan) {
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
    const activeDayLabelEl = document.getElementById("mealActiveDayLabel");
    const inputEl = document.getElementById("mealInput");
    const outBtn = document.getElementById("mealEatOutBtn");

    if (!listEl) return;

    const days = getRollingTenDays();
    const activeKey = ensureSelectedDay(days);
    const activeDayObj = days.find((d) => d.key === activeKey) || days[0];
    const plan = loadPlan();

    const plannedCount = days.reduce((acc, d) => {
      const entry = plan[d.key];
      return acc + (entry && (entry.eatingOut || String(entry.dish || "").trim()) ? 1 : 0);
    }, 0);

    if (subEl) {
      subEl.textContent = `${plannedCount}/10 dage planlagt`;
    }
    if (headerPill) {
      headerPill.textContent = `${plannedCount}/10 dage`;
      headerPill.classList.toggle("has-items", plannedCount > 0);
    }
    if (activeDayLabelEl && activeDayObj) {
      activeDayLabelEl.textContent = `Valgt dag: ${activeDayObj.fullLabel}`;
    }

    const activeEntry = activeKey ? plan[activeKey] : null;
    if (inputEl && document.activeElement !== inputEl) {
      inputEl.value = activeEntry && !activeEntry.eatingOut && activeEntry.dish ? activeEntry.dish : "";
    }
    if (outBtn) {
      const isOut = Boolean(activeEntry && activeEntry.eatingOut);
      outBtn.classList.toggle("is-active", isOut);
      outBtn.textContent = isOut ? "Spiser ude (aktiv)" : "Spiser ude";
    }

    if (statusEl) {
      if (extraStatus) {
        statusEl.textContent = extraStatus;
      } else if (!storageAvailable) {
        statusEl.textContent = "Kun midlertidigt i denne fane";
      } else {
        const histCount = Object.keys(loadHistory()).length;
        statusEl.textContent = `Rullende 10 dage · ${histCount}/${MAX_HISTORY_ITEMS} retter i historik`;
      }
    }

    renderSuggestions(plan);

    listEl.innerHTML = days
      .map((day) => {
        const entry = plan[day.key] || null;
        const isSelected = day.key === activeKey;
        const isEditing = editingDateKey === day.key;
        const isEatingOut = Boolean(entry && entry.eatingOut);
        const dishText = entry && !entry.eatingOut ? String(entry.dish || "").trim() : "";
        const hasContent = isEatingOut || Boolean(dishText);

        const palette = hasContent ? getUserColorStyle(entry) : null;
        const ownerName = hasContent ? resolveEntryOwnerName(entry) : "";
        const colorClass = palette ? " has-user-color" : "";
        const styleAttr = palette
          ? ` style="--item-user-border: ${escapeHtml(palette.border)}; --item-user-bg: ${escapeHtml(palette.itemBg)}; --item-user-text: ${escapeHtml(palette.text)};"`
          : "";

        const ownerTagHtml = ownerName
          ? `<span class="meal-owner-tag">${escapeHtml(ownerName)}</span>`
          : "";

        let contentHtml = "";
        if (isEditing) {
          contentHtml = `
            <div class="meal-inline-edit" onclick="event.stopPropagation()">
              <input
                type="text"
                class="meal-inline-input"
                data-inline-input="${escapeHtml(day.key)}"
                value="${escapeHtml(dishText)}"
                placeholder="Skriv dagens ret..."
                autocomplete="off"
              />
              <button type="button" class="meal-mini-btn meal-mini-save" data-action="save-inline" data-date="${escapeHtml(day.key)}">Gem</button>
              <button type="button" class="meal-mini-btn" data-action="cancel-inline" data-date="${escapeHtml(day.key)}">Annuller</button>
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
              <span class="meal-dish-text">${escapeHtml(dishText)}</span>
              ${ownerTagHtml}
            </div>
          `;
        } else {
          contentHtml = `
            <div class="meal-entry-main">
              <span class="meal-empty-label">Ingen ret valgt</span>
            </div>
          `;
        }

        const shopBtnHtml = dishText
          ? `<button type="button" class="meal-mini-btn" data-action="to-shop" data-dish="${escapeHtml(dishText)}" title="Send til indkøbsliste" aria-label="Send til indkøbsliste">Til indkøb</button>`
          : "";

        const clearBtnHtml = hasContent
          ? `<button type="button" class="meal-mini-btn meal-mini-del" data-action="clear-day" data-date="${escapeHtml(day.key)}" title="Ryd dag" aria-label="Ryd dag">×</button>`
          : "";

        return `
          <div
            class="meal-day-row${isSelected ? " is-selected" : ""}${isEatingOut ? " is-eating-out" : ""}${colorClass}"
            data-date-row="${escapeHtml(day.key)}"${styleAttr}
          >
            <button type="button" class="meal-day-btn" data-action="select-day" data-date="${escapeHtml(day.key)}">
              <span class="meal-day-name">${escapeHtml(day.weekday)}</span>
              <span class="meal-day-date">${escapeHtml(day.dateShort)}${day.index === 0 ? " · Nu" : ""}</span>
            </button>
            <div class="meal-day-content">
              ${contentHtml}
            </div>
            <div class="meal-day-actions" onclick="event.stopPropagation()">
              ${!isEditing ? `<button type="button" class="meal-mini-btn" data-action="edit-day" data-date="${escapeHtml(day.key)}">${hasContent && !isEatingOut ? "Ret" : "Vælg"}</button>` : ""}
              <button type="button" class="meal-mini-btn${isEatingOut ? " is-on" : ""}" data-action="toggle-out" data-date="${escapeHtml(day.key)}">${isEatingOut ? "Hjemme" : "Ude"}</button>
              ${shopBtnHtml}
              ${clearBtnHtml}
            </div>
          </div>
        `;
      })
      .join("");
  }

  function bindEvents() {
    if (eventsBound) return;
    eventsBound = true;

    const boxEl = document.getElementById("mealBox");
    if (!boxEl) return;

    boxEl.addEventListener("click", (ev) => {
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target) return;

      const suggestBtn = target.closest("[data-suggest-dish]");
      if (suggestBtn) {
        ev.preventDefault();
        ev.stopPropagation();
        const dish = suggestBtn.getAttribute("data-suggest-dish") || "";
        const days = getRollingTenDays();
        const activeKey = ensureSelectedDay(days);
        if (dish && activeKey) {
          setDayDish(activeKey, dish);
        }
        return;
      }

      const actionBtn = target.closest("[data-action]");
      if (actionBtn) {
        const action = actionBtn.getAttribute("data-action");
        const dateKey = actionBtn.getAttribute("data-date") || selectedDateKey;

        if (action === "select-day") {
          selectedDateKey = dateKey;
          render();
          return;
        }
        if (action === "edit-day") {
          selectedDateKey = dateKey;
          editingDateKey = dateKey;
          render();
          const input = boxEl.querySelector(`[data-inline-input="${CSS.escape(dateKey)}"]`);
          if (input) input.focus();
          return;
        }
        if (action === "cancel-inline") {
          editingDateKey = null;
          render();
          return;
        }
        if (action === "save-inline") {
          const input = boxEl.querySelector(`[data-inline-input="${CSS.escape(dateKey)}"]`);
          const val = input ? input.value : "";
          setDayDish(dateKey, val);
          return;
        }
        if (action === "toggle-out") {
          selectedDateKey = dateKey;
          toggleDayEatingOut(dateKey);
          return;
        }
        if (action === "clear-day") {
          clearDayPlan(dateKey);
          return;
        }
        if (action === "to-shop") {
          const dish = actionBtn.getAttribute("data-dish") || "";
          sendDishToShoppingList(dish);
          return;
        }
      }

      const row = target.closest("[data-date-row]");
      if (row) {
        const dk = row.getAttribute("data-date-row");
        if (dk && dk !== selectedDateKey) {
          selectedDateKey = dk;
          render();
        }
      }
    });

    boxEl.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter") return;
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target || !target.matches("[data-inline-input]")) return;
      ev.preventDefault();
      const dateKey = target.getAttribute("data-inline-input");
      if (dateKey) {
        setDayDish(dateKey, target.value);
      }
    });
  }

  window.samlSaveMealDay = function (ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    if (ev && ev.stopPropagation) ev.stopPropagation();
    const input = document.getElementById("mealInput");
    const days = getRollingTenDays();
    const activeKey = ensureSelectedDay(days);
    if (!input || !activeKey) return;
    setDayDish(activeKey, input.value);
  };

  window.samlToggleMealEatOut = function (ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    if (ev && ev.stopPropagation) ev.stopPropagation();
    const days = getRollingTenDays();
    const activeKey = ensureSelectedDay(days);
    if (activeKey) {
      toggleDayEatingOut(activeKey);
    }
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

  window.samlSendMealToShop = function (ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    if (ev && ev.stopPropagation) ev.stopPropagation();
    const input = document.getElementById("mealInput");
    const days = getRollingTenDays();
    const activeKey = ensureSelectedDay(days);
    const plan = loadPlan();
    const entry = activeKey ? plan[activeKey] : null;
    const dish =
      (input && input.value.trim()) ||
      (entry && !entry.eatingOut ? String(entry.dish || "").trim() : "");
    if (!dish) {
      render("Vælg eller skriv en ret først");
      return;
    }
    sendDishToShoppingList(dish);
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
    const days = getRollingTenDays();
    ensureSelectedDay(days);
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
