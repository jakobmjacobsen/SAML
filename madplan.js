// madplan.js — SAML Madplan (rullende 10 dage, brugerfarve, "Spiser ude", touch-drag for retter, op til 200 retter & Inspiration-popup)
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
  let activeAcIndex = -1;
  let inspirationOpen = false;
  let unsubscribeRemote = null;
  let unsubscribeAuth = null;
  let unsubscribeTheme = null;
  let isApplyingRemote = false;
  let eventsBound = false;
  let inspirationModalBound = false;

  let pointerDragState = null;
  let suppressNextClickUntil = 0;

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

  function readJsonStorage(key, fallback) {
    if (!storageAvailable) return fallback;
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch {
      storageAvailable = false;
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
    const fallback = memoryPlan && typeof memoryPlan === "object" ? { ...memoryPlan } : {};
    const parsed = readJsonStorage(PLAN_KEY, fallback);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : fallback;
  }

  function savePlan(planObj, extraStatus) {
    const cleanPlan = planObj && typeof planObj === "object" ? planObj : {};
    memoryPlan = { ...cleanPlan };
    const ok = writeJsonStorage(PLAN_KEY, cleanPlan);
    syncRemoteState({ mealPlan: cleanPlan });
    render(extraStatus);
    return ok;
  }

  function loadHistory() {
    const fallback = memoryHistory && typeof memoryHistory === "object" ? { ...memoryHistory } : {};
    const parsed = readJsonStorage(HISTORY_KEY, fallback);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : fallback;
  }

  function sortHistoryEntries(histObj) {
    return Object.entries(histObj || {})
      .filter(([key, val]) => Boolean(String(key || "").trim()) && val && typeof val === "object")
      .sort((a, b) => {
        const aCount = Number(a[1]?.count || 1);
        const bCount = Number(b[1]?.count || 1);
        if (aCount !== bCount) return bCount - aCount;
        const aTime = Number(a[1]?.lastUsed || 0);
        const bTime = Number(b[1]?.lastUsed || 0);
        return bTime - aTime;
      });
  }

  function trimHistoryToLimit(histObj) {
    const entries = sortHistoryEntries(histObj);
    if (entries.length <= MAX_HISTORY_ITEMS) {
      return histObj && typeof histObj === "object" ? histObj : {};
    }
    const next = {};
    for (const [k, v] of entries.slice(0, MAX_HISTORY_ITEMS)) {
      next[k] = v;
    }
    return next;
  }

  function saveHistory(histObj) {
    const trimmed = trimHistoryToLimit(histObj);
    memoryHistory = { ...trimmed };
    writeJsonStorage(HISTORY_KEY, trimmed);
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

  function getHistoryDetailedEntries() {
    const hist = loadHistory();
    const sortedHist = sortHistoryEntries(hist);
    const seen = new Set();
    const list = [];

    for (const [, val] of sortedHist) {
      const label = String(val.label || "").trim();
      const low = label.toLowerCase();
      if (label && !seen.has(low)) {
        seen.add(low);
        list.push({
          label,
          count: Math.max(1, Number(val.count || 1)),
          lastUsed: Number(val.lastUsed || 0),
          fromHistory: true
        });
      }
    }

    for (const starter of STARTER_DISHES) {
      const low = starter.toLowerCase();
      if (!seen.has(low)) {
        seen.add(low);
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

  function getAllHistoryAndStarterDishes() {
    return getHistoryDetailedEntries().map((item) => item.label);
  }

  function getSuggestedDishes(limit) {
    return getAllHistoryAndStarterDishes().slice(0, limit || 8);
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
    const parsed = readJsonStorage(PREFS_KEY, memoryPrefs);
    return {
      suggestionsOpen:
        parsed && typeof parsed.suggestionsOpen === "boolean"
          ? parsed.suggestionsOpen
          : true
    };
  }

  function savePrefs(prefsObj) {
    const next = { suggestionsOpen: Boolean(prefsObj && prefsObj.suggestionsOpen) };
    memoryPrefs = { ...next };
    writeJsonStorage(PREFS_KEY, next);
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
          writeJsonStorage(PLAN_KEY, memoryPlan);
        }
        if (remoteData.mealHistory && typeof remoteData.mealHistory === "object") {
          memoryHistory = trimHistoryToLimit(remoteData.mealHistory);
          writeJsonStorage(HISTORY_KEY, memoryHistory);
        }
        render();
      } finally {
        isApplyingRemote = false;
      }
    });
  }

  function hasDraggableEntry(entry) {
    if (!entry) return false;
    return Boolean(entry.eatingOut) || Boolean(String(entry.dish || "").trim());
  }

  function isDayOccupied(entry) {
    return hasDraggableEntry(entry);
  }

  function findFirstFreeDay() {
    const days = getRollingTenDays();
    const plan = loadPlan();
    return days.find((day) => !isDayOccupied(plan[day.key])) || null;
  }

  function getEntryLabel(entry) {
    if (!entry) return "";
    if (entry.eatingOut) return "Spiser ude";
    return String(entry.dish || "").trim();
  }

  function normalizeMovedEntry(entry, now) {
    const isOut = Boolean(entry && entry.eatingOut);
    return {
      ...entry,
      type: isOut ? "out" : "meal",
      dish: isOut ? "" : String(entry && entry.dish ? entry.dish : "").trim(),
      eatingOut: isOut,
      updatedAt: now
    };
  }

  function updateDayEntry(plan, dateKey, nextEntry, statusMsg) {
    if (!dateKey) return;
    if (nextEntry) {
      plan[dateKey] = nextEntry;
    } else {
      delete plan[dateKey];
    }
    if (editingDateKey === dateKey) {
      editingDateKey = null;
      activeAcIndex = -1;
    }
    savePlan(plan, statusMsg);
  }

  function moveOrSwapDish(sourceKey, targetKey) {
    if (!sourceKey || !targetKey || sourceKey === targetKey) return;
    const plan = loadPlan();
    const sourceEntry = plan[sourceKey];
    if (!hasDraggableEntry(sourceEntry)) return;

    const targetEntry = plan[targetKey];
    const targetHasEntry = hasDraggableEntry(targetEntry);
    const sourceLabel = getEntryLabel(sourceEntry);
    const now = Date.now();

    if (targetHasEntry) {
      const targetLabel = getEntryLabel(targetEntry);
      plan[targetKey] = normalizeMovedEntry(sourceEntry, now);
      plan[sourceKey] = normalizeMovedEntry(targetEntry, now);
      if (editingDateKey === sourceKey) editingDateKey = targetKey;
      savePlan(plan, `Byttede "${sourceLabel}" med "${targetLabel}"`);
    } else {
      plan[targetKey] = normalizeMovedEntry(sourceEntry, now);
      delete plan[sourceKey];
      if (editingDateKey === sourceKey) editingDateKey = targetKey;
      savePlan(plan, `Flyttede "${sourceLabel}"`);
    }
  }

  function setDayDish(dateKey, dishText) {
    if (!dateKey) return;
    const clean = String(dishText || "").trim();
    const plan = loadPlan();
    const meta = getActiveUserMeta();

    if (!clean) {
      updateDayEntry(plan, dateKey, null, "Dag ryddet");
      return;
    }

    recordDishInHistory(clean);
    updateDayEntry(
      plan,
      dateKey,
      {
        type: "meal",
        dish: clean,
        eatingOut: false,
        ownerKey: meta.ownerKey,
        ownerName: meta.ownerName,
        updatedAt: Date.now()
      },
      `Gemte: "${clean}"`
    );
  }

  function addDishToFirstFreeDay(dishText) {
    const clean = String(dishText || "").trim();
    if (!clean) return;

    const freeDay = findFirstFreeDay();
    if (!freeDay) {
      render("Alle 10 dage i madplanen er optaget");
      return;
    }

    const plan = loadPlan();
    const meta = getActiveUserMeta();
    recordDishInHistory(clean);
    updateDayEntry(
      plan,
      freeDay.key,
      {
        type: "meal",
        dish: clean,
        eatingOut: false,
        ownerKey: meta.ownerKey,
        ownerName: meta.ownerName,
        updatedAt: Date.now()
      },
      `"${clean}" tilføjet på ${freeDay.fullLabel}`
    );
  }

  function ensureInspirationUi() {
    const suggestHead = document.querySelector("#mealSuggestions .meal-suggestions-head");
    if (suggestHead && !document.getElementById("mealInspirationBtn")) {
      const inspBtn = document.createElement("button");
      inspBtn.type = "button";
      inspBtn.id = "mealInspirationBtn";
      inspBtn.className = "meal-insp-btn";
      inspBtn.textContent = "Inspiration";
      inspBtn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        openInspirationModal();
      });

      const toggleBtn = document.getElementById("mealSuggestToggle");
      if (toggleBtn && toggleBtn.parentElement === suggestHead) {
        suggestHead.insertBefore(inspBtn, toggleBtn);
      } else {
        suggestHead.appendChild(inspBtn);
      }
    }

    let modal = document.getElementById("mealInspirationModal");
    if (!modal) {
      modal = document.createElement("div");
      modal.id = "mealInspirationModal";
      modal.className = "meal-insp-backdrop";
      modal.hidden = true;
      modal.setAttribute("role", "dialog");
      modal.setAttribute("aria-modal", "true");
      modal.setAttribute("aria-labelledby", "mealInspirationTitle");

      modal.innerHTML = `
        <div class="meal-insp-dialog">
          <div class="meal-insp-head">
            <div>
              <h3 id="mealInspirationTitle" class="meal-insp-title">Inspiration</h3>
              <p id="mealInspirationSub" class="meal-insp-sub"></p>
            </div>
            <button type="button" class="meal-insp-close" data-meal-insp-close aria-label="Luk Inspiration">×</button>
          </div>
          <div id="mealInspirationList" class="meal-insp-list"></div>
        </div>
      `;

      document.body.appendChild(modal);
    }

    if (!inspirationModalBound && modal) {
      inspirationModalBound = true;

      modal.addEventListener("click", (ev) => {
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target) return;

        if (target === modal || target.closest("[data-meal-insp-close]")) {
          closeInspirationModal();
          return;
        }

        const addBtn = target.closest("[data-meal-insp-add]");
        if (addBtn) {
          const dish = addBtn.getAttribute("data-meal-insp-add") || "";
          addDishToFirstFreeDay(dish);
          if (inspirationOpen) {
            renderInspirationModal();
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
    const subEl = document.getElementById("mealInspirationSub");
    const listEl = document.getElementById("mealInspirationList");
    if (!subEl || !listEl) return;

    const freeDay = findFirstFreeDay();
    subEl.textContent = freeDay
      ? `Førstkommende ledige dag: ${freeDay.fullLabel}`
      : "Alle 10 dage i madplanen er optaget";

    const entries = getHistoryDetailedEntries();
    if (!entries.length) {
      listEl.innerHTML = `<div class="meal-suggest-empty">Ingen gemte retter endnu.</div>`;
      return;
    }

    listEl.innerHTML = entries
      .map((item) => {
        const metaLabel = item.fromHistory
          ? `Brugt ${item.count} ${item.count === 1 ? "gang" : "gange"}`
          : "Fra hukommelsen";
        return `
          <div class="meal-insp-row">
            <div class="meal-insp-meta">
              <span class="meal-insp-dish">${escapeHtml(item.label)}</span>
              <span class="meal-insp-count">${escapeHtml(metaLabel)}</span>
            </div>
            <button
              type="button"
              class="meal-insp-add-btn"
              data-meal-insp-add="${escapeHtml(item.label)}"
              ${freeDay ? "" : "disabled"}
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
    const modal = document.getElementById("mealInspirationModal");
    if (modal) {
      modal.hidden = false;
    }
  }

  function closeInspirationModal() {
    inspirationOpen = false;
    const modal = document.getElementById("mealInspirationModal");
    if (modal) {
      modal.hidden = true;
    }
  }

  function toggleDayEatingOut(dateKey) {
    if (!dateKey) return;
    const plan = loadPlan();
    const current = plan[dateKey];
    const meta = getActiveUserMeta();

    if (current && current.eatingOut) {
      updateDayEntry(plan, dateKey, null, "Sat til hjemme");
      return;
    }

    updateDayEntry(
      plan,
      dateKey,
      {
        type: "out",
        dish: "",
        eatingOut: true,
        ownerKey: meta.ownerKey,
        ownerName: meta.ownerName,
        updatedAt: Date.now()
      },
      "Sat til spiser ude"
    );
  }

  function clearDayPlan(dateKey) {
    if (!dateKey) return;
    updateDayEntry(loadPlan(), dateKey, null, "Dag ryddet");
  }

  function renderAutocompleteDropdown(dateKey, query) {
    const matches = getMatchingHistorySuggestions(query, 6);
    if (!matches.length) return "";

    return `
      <div class="meal-ac-dropdown">
        ${matches
          .map(
            (dish, idx) =>
              `<button type="button" class="meal-ac-item${idx === activeAcIndex ? " is-active" : ""}" data-ac-dish="${escapeHtml(dish)}" data-ac-date="${escapeHtml(dateKey)}">+ ${escapeHtml(dish)}</button>`
          )
          .join("")}
      </div>
    `;
  }

  function updateAutocompleteForInput(inputEl) {
    if (!(inputEl instanceof HTMLInputElement)) return;
    const dateKey = inputEl.getAttribute("data-inline-input") || "";
    if (!dateKey) return;

    const wrapEl = inputEl.closest(".meal-inline-input-wrap");
    if (!wrapEl) return;

    const existing = wrapEl.querySelector(".meal-ac-dropdown");
    const html = renderAutocompleteDropdown(dateKey, inputEl.value);

    if (!html) {
      if (existing) existing.remove();
      return;
    }

    const temp = document.createElement("div");
    temp.innerHTML = html;
    const nextDropdown = temp.firstElementChild;
    if (existing && nextDropdown) {
      existing.replaceWith(nextDropdown);
    } else if (nextDropdown) {
      wrapEl.appendChild(nextDropdown);
    }
  }

  function renderSuggestions() {
    ensureInspirationUi();
    const containerEl = document.getElementById("mealSuggestions");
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
    if (containerEl) {
      containerEl.classList.toggle("is-collapsed", !prefs.suggestionsOpen);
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
    ensureInspirationUi();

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

    if (inspirationOpen) {
      renderInspirationModal();
    }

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

        const dragHandleHtml =
          hasContent && !isEditing
            ? `<button type="button" class="meal-drag-handle" data-drag-source="${escapeHtml(day.key)}" title="Træk til anden dag" aria-label="Træk til anden dag">⋮⋮</button>`
            : "";

        const clearBtnHtml = hasContent
          ? `<button type="button" class="meal-mini-btn meal-mini-del" data-action="clear-day" data-date="${escapeHtml(day.key)}" title="Ryd dag" aria-label="Ryd dag">×</button>`
          : "";

        let contentHtml = "";
        let actionsHtml = "";

        if (isEditing) {
          contentHtml = `
            <div class="meal-inline-edit">
              <div class="meal-inline-input-wrap">
                <input
                  type="text"
                  class="meal-inline-input"
                  data-inline-input="${escapeHtml(day.key)}"
                  value="${escapeHtml(dishText)}"
                  placeholder="Skriv eller vælg dagens ret..."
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
          const outBtnLabel = isEatingOut ? "Hjemme" : "Spiser ude";
          actionsHtml = `
            <button type="button" class="meal-mini-btn${isEatingOut ? " is-on" : ""}" data-action="toggle-out" data-date="${escapeHtml(day.key)}">${outBtnLabel}</button>
            ${clearBtnHtml}
          `;
        } else if (isEatingOut) {
          contentHtml = `
            <div class="meal-entry-main" style="display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;">
              <span style="display:inline-flex;align-items:center;gap:7px;min-width:0;flex:1 1 auto;">
                ${dragHandleHtml}
                <span class="meal-out-badge meal-clickable-slot" data-action="edit-day" data-date="${escapeHtml(day.key)}">Spiser ude</span>
              </span>
              <span style="display:inline-flex;align-items:center;gap:6px;flex-shrink:0;">
                ${ownerTagHtml}
                ${clearBtnHtml}
              </span>
            </div>
          `;
        } else if (dishText) {
          contentHtml = `
            <div class="meal-entry-main" style="display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;">
              <span style="display:inline-flex;align-items:center;gap:7px;min-width:0;flex:1 1 auto;">
                ${dragHandleHtml}
                <span class="meal-dish-text meal-clickable-slot" data-action="edit-day" data-date="${escapeHtml(day.key)}">${escapeHtml(dishText)}</span>
              </span>
              <span style="display:inline-flex;align-items:center;gap:6px;flex-shrink:0;">
                ${ownerTagHtml}
                ${clearBtnHtml}
              </span>
            </div>
          `;
        } else {
          contentHtml = `
            <div class="meal-empty-actions" style="display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;">
              <button type="button" class="meal-mini-btn meal-fill-btn" style="flex:1 1 auto;width:auto;text-align:left;" data-action="edit-day" data-date="${escapeHtml(day.key)}">Vælg ret</button>
              <button type="button" class="meal-mini-btn" data-action="toggle-out" data-date="${escapeHtml(day.key)}">Spiser ude</button>
            </div>
          `;
        }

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
            <div class="meal-day-actions"${actionsHtml ? "" : ' style="display:none;"'}>${actionsHtml}</div>
          </div>
        `;
      })
      .join("");
  }

  function focusInlineInput(dateKey) {
    if (!dateKey) return;
    const listEl = document.getElementById("mealTenDayList");
    if (!listEl) return;
    const inputs = listEl.querySelectorAll("[data-inline-input]");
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
  }

  function clearDragHighlights() {
    const listEl = document.getElementById("mealTenDayList");
    if (listEl) {
      listEl.querySelectorAll(".meal-drag-target").forEach((el) => el.classList.remove("meal-drag-target"));
      listEl.querySelectorAll(".meal-drag-source").forEach((el) => el.classList.remove("meal-drag-source"));
    }
    if (pointerDragState && pointerDragState.ghostEl) {
      pointerDragState.ghostEl.remove();
    }
    pointerDragState = null;
  }

  function findDayRowAtPoint(clientX, clientY) {
    const listEl = document.getElementById("mealTenDayList");
    if (!listEl) return null;
    const rows = listEl.querySelectorAll("[data-date-row]");
    for (const row of rows) {
      const rect = row.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        return row;
      }
    }
    return null;
  }

  function createDragGhost(dishLabel, clientX, clientY) {
    const ghost = document.createElement("div");
    ghost.className = "meal-drag-ghost";
    ghost.textContent = dishLabel;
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

  function bindPointerDrag(listEl) {
    listEl.addEventListener("pointerdown", (ev) => {
      if (ev.button !== undefined && ev.button !== 0 && ev.pointerType === "mouse") return;
      const target = ev.target instanceof Element ? ev.target : null;
      const handle = target ? target.closest("[data-drag-source]") : null;
      if (!handle) return;

      const sourceKey = handle.getAttribute("data-drag-source") || "";
      const plan = loadPlan();
      const sourceEntry = plan[sourceKey];
      if (!sourceKey || !hasDraggableEntry(sourceEntry)) return;

      ev.preventDefault();
      clearDragHighlights();

      const sourceRow = listEl.querySelector(`[data-date-row="${CSS.escape(sourceKey)}"]`);
      if (sourceRow) {
        sourceRow.classList.add("meal-drag-source");
      }

      const dragLabel = getEntryLabel(sourceEntry);

      pointerDragState = {
        pointerId: ev.pointerId,
        sourceKey,
        dishLabel: dragLabel,
        targetKey: null,
        ghostEl: createDragGhost(dragLabel, ev.clientX, ev.clientY)
      };

      try {
        handle.setPointerCapture(ev.pointerId);
      } catch {}
    });

    listEl.addEventListener("pointermove", (ev) => {
      if (!pointerDragState || ev.pointerId !== pointerDragState.pointerId) return;
      ev.preventDefault();
      updateDragGhostPosition(pointerDragState.ghostEl, ev.clientX, ev.clientY);

      const overRow = findDayRowAtPoint(ev.clientX, ev.clientY);
      const nextTargetKey = overRow ? overRow.getAttribute("data-date-row") : null;

      listEl.querySelectorAll(".meal-drag-target").forEach((el) => el.classList.remove("meal-drag-target"));
      if (nextTargetKey && nextTargetKey !== pointerDragState.sourceKey && overRow) {
        overRow.classList.add("meal-drag-target");
        pointerDragState.targetKey = nextTargetKey;
      } else {
        pointerDragState.targetKey = null;
      }
    });

    function finishPointerDrag(ev) {
      if (!pointerDragState || ev.pointerId !== pointerDragState.pointerId) return;
      ev.preventDefault();

      const sourceKey = pointerDragState.sourceKey;
      const overRow = findDayRowAtPoint(ev.clientX, ev.clientY);
      const targetKey =
        (overRow ? overRow.getAttribute("data-date-row") : null) || pointerDragState.targetKey;

      suppressNextClickUntil = Date.now() + 250;
      clearDragHighlights();

      if (sourceKey && targetKey && sourceKey !== targetKey) {
        moveOrSwapDish(sourceKey, targetKey);
      }
    }

    listEl.addEventListener("pointerup", finishPointerDrag);
    listEl.addEventListener("pointercancel", finishPointerDrag);
  }

  function applySuggestionDish(dish) {
    const clean = String(dish || "").trim();
    if (!clean) return;
    const days = getRollingTenDays();
    const targetDateKey = editingDateKey || (days[0] ? days[0].key : "");
    if (!targetDateKey) return;
    setDayDish(targetDateKey, clean);
  }

  window.samlToggleMealSuggestions = function (ev) {
    if (ev && ev.stopPropagation) ev.stopPropagation();
    const current = loadPrefs();
    savePrefs({ suggestionsOpen: !current.suggestionsOpen });
    renderSuggestions();
  };

  window.samlOpenMealInspiration = openInspirationModal;
  window.samlCloseMealInspiration = closeInspirationModal;

  function bindEvents() {
    if (eventsBound) return;
    const listEl = document.getElementById("mealTenDayList");
    const suggestChipsEl = document.getElementById("mealSuggestChips");
    if (!listEl) return;
    eventsBound = true;

    bindPointerDrag(listEl);

    if (suggestChipsEl) {
      suggestChipsEl.addEventListener("click", (ev) => {
        if (Date.now() < suppressNextClickUntil) return;
        const target = ev.target instanceof Element ? ev.target : null;
        const chip = target ? target.closest("[data-suggest-dish]") : null;
        if (!chip) return;
        const dish = chip.getAttribute("data-suggest-dish") || "";
        applySuggestionDish(dish);
      });
    }

    listEl.addEventListener("click", (ev) => {
      if (Date.now() < suppressNextClickUntil) return;
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target) return;

      if (target.closest("[data-drag-source]")) return;

      const acBtn = target.closest("[data-ac-dish]");
      if (acBtn) {
        const dish = acBtn.getAttribute("data-ac-dish") || "";
        const dateKey = acBtn.getAttribute("data-ac-date") || editingDateKey;
        if (dish && dateKey) {
          setDayDish(dateKey, dish);
        }
        return;
      }

      const actionEl = target.closest("[data-action]");
      if (!actionEl) return;

      const action = actionEl.getAttribute("data-action");
      const dateKey = actionEl.getAttribute("data-date");

      if (action === "edit-day" && dateKey) {
        editingDateKey = dateKey;
        activeAcIndex = -1;
        render();
        focusInlineInput(dateKey);
        return;
      }
      if (action === "cancel-inline") {
        editingDateKey = null;
        activeAcIndex = -1;
        render();
        return;
      }
      if (action === "save-inline" && dateKey) {
        const input = listEl.querySelector(`[data-inline-input="${CSS.escape(dateKey)}"]`);
        const val = input instanceof HTMLInputElement ? input.value : "";
        setDayDish(dateKey, val);
        return;
      }
      if (action === "toggle-out" && dateKey) {
        toggleDayEatingOut(dateKey);
        return;
      }
      if (action === "clear-day" && dateKey) {
        clearDayPlan(dateKey);
      }
    });

    listEl.addEventListener("input", (ev) => {
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target || !target.matches("[data-inline-input]")) return;
      activeAcIndex = -1;
      updateAutocompleteForInput(target);
    });

    listEl.addEventListener("keydown", (ev) => {
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target || !target.matches("[data-inline-input]") || !(target instanceof HTMLInputElement)) return;
      const dateKey = target.getAttribute("data-inline-input");
      const matches = getMatchingHistorySuggestions(target.value, 6);

      if (ev.key === "ArrowDown" && matches.length) {
        ev.preventDefault();
        activeAcIndex = (activeAcIndex + 1) % matches.length;
        updateAutocompleteForInput(target);
      } else if (ev.key === "ArrowUp" && matches.length) {
        ev.preventDefault();
        activeAcIndex = activeAcIndex <= 0 ? matches.length - 1 : activeAcIndex - 1;
        updateAutocompleteForInput(target);
      } else if (ev.key === "Enter") {
        ev.preventDefault();
        const pickedFromList = activeAcIndex >= 0 ? matches[activeAcIndex] : "";
        const chosen = target.value.trim() || pickedFromList || matches[0] || "";
        activeAcIndex = -1;
        if (dateKey) {
          setDayDish(dateKey, chosen);
        }
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        activeAcIndex = -1;
        editingDateKey = null;
        render();
      }
    });

    document.addEventListener("click", (ev) => {
      if (!editingDateKey) return;
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target) return;
      if (target.closest("[data-date-row]") || target.closest("[data-suggest-dish]")) return;
      editingDateKey = null;
      activeAcIndex = -1;
      render();
    });
  }

  function init() {
    checkStorage();
    memoryPlan = loadPlan();
    memoryHistory = trimHistoryToLimit(loadHistory());
    memoryPrefs = loadPrefs();
    ensureInspirationUi();
    bindEvents();
    render();

    if (window.samlAuth && typeof window.samlAuth.onAuthChange === "function") {
      if (typeof unsubscribeAuth === "function") {
        unsubscribeAuth();
      }
      unsubscribeAuth = window.samlAuth.onAuthChange((user) => {
        bindFirestoreSync(user);
        render();
      });
    } else {
      bindFirestoreSync(getActiveUser());
    }

    if (window.samlUserTheme && typeof window.samlUserTheme.onUserColorsChange === "function") {
      if (typeof unsubscribeTheme === "function") {
        unsubscribeTheme();
      }
      unsubscribeTheme = window.samlUserTheme.onUserColorsChange(() => {
        render();
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
