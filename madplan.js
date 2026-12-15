// madplan.js — SAML Madplan (rullende 10 dage, central brugerfarve, "Spiser ude", touch-drag for retter, gemte retter til senere brug & Inspiration-popup)
(function () {
  "use strict";

  const PLAN_KEY = "saml_meal_plan_v1";
  const HISTORY_KEY = "saml_meal_history_v1";
  const SAVED_DISHES_KEY = "saml_saved_dishes_v1";
  const VISIBLE_DAYS = 10;
  const MAX_HISTORY_ITEMS = 200;
  const MAX_SAVED_DISHES = 100;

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
  let memorySavedDishes = [];
  let storageAvailable = true;
  let editingDateKey = null;
  let activeAcIndex = -1;
  let inspirationOpen = false;
  let quickSaveOpen = false;
  let quickSaveDraft = "";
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
      const testKey = "saml_storage_test_v1";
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

  function capitalizeFirst(str) {
    const clean = String(str ?? "").trim().replace(/\s+/g, " ");
    if (!clean) return "";
    return clean.charAt(0).toLocaleUpperCase("da-DK") + clean.slice(1);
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

  function getUserColorStyle(entry) {
    const key = entry && entry.ownerKey ? String(entry.ownerKey).trim().toLowerCase() : "";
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
    } else if (typeof theme.getUserColorId === "function" && typeof theme.getPaletteEntry === "function") {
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

  function claimUnownedPlanEntries(planObj) {
    const meta = getActiveUserMeta();
    if (!meta.ownerKey || !planObj || typeof planObj !== "object") {
      return { plan: planObj, changed: false };
    }

    let changed = false;
    const nextPlan = { ...planObj };

    for (const [dateKey, entry] of Object.entries(nextPlan)) {
      if (!entry || typeof entry !== "object") continue;
      if (!entry.ownerKey) {
        changed = true;
        nextPlan[dateKey] = {
          ...entry,
          ownerKey: meta.ownerKey,
          ownerName: entry.ownerName || meta.ownerName
        };
      }
    }

    return { plan: nextPlan, changed };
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

  function normalizeSavedDishes(rawList) {
    if (!Array.isArray(rawList)) return [];
    const seen = new Set();
    const cleaned = [];

    for (const item of rawList) {
      const obj = typeof item === "string" ? { label: item } : item;
      if (!obj || typeof obj !== "object") continue;
      const label = capitalizeFirst(obj.label || obj.dish || "");
      const low = label.toLowerCase();
      if (!label || seen.has(low)) continue;
      seen.add(low);
      cleaned.push({
        id: String(obj.id || `saved_${low.replace(/[^a-z0-9æøå]+/gi, "_")}_${cleaned.length}`),
        label,
        ownerKey: String(obj.ownerKey || "").trim().toLowerCase(),
        ownerName: String(obj.ownerName || "").trim(),
        createdAt: Number(obj.createdAt || 0)
      });
      if (cleaned.length >= MAX_SAVED_DISHES) break;
    }

    return cleaned;
  }

  function loadSavedDishes() {
    const fallback = Array.isArray(memorySavedDishes) ? [...memorySavedDishes] : [];
    const parsed = readJsonStorage(SAVED_DISHES_KEY, fallback);
    return normalizeSavedDishes(parsed);
  }

  function saveSavedDishes(list) {
    const cleanList = normalizeSavedDishes(list);
    memorySavedDishes = [...cleanList];
    writeJsonStorage(SAVED_DISHES_KEY, cleanList);
    syncRemoteState({ savedDishes: cleanList });
    return cleanList;
  }

  function addSavedDishForLater(dishText) {
    const clean = capitalizeFirst(dishText);
    if (!clean) return false;
    const meta = getActiveUserMeta();
    const current = loadSavedDishes();
    const low = clean.toLowerCase();
    const existingIdx = current.findIndex((item) => item.label.toLowerCase() === low);

    let next;
    if (existingIdx >= 0) {
      const existing = current[existingIdx];
      const updated = {
        ...existing,
        label: clean,
        ownerKey: existing.ownerKey || meta.ownerKey,
        ownerName: existing.ownerName || meta.ownerName,
        createdAt: Date.now()
      };
      next = [updated, ...current.filter((_, idx) => idx !== existingIdx)];
    } else {
      next = [
        {
          id: `saved_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          label: clean,
          ownerKey: meta.ownerKey,
          ownerName: meta.ownerName,
          createdAt: Date.now()
        },
        ...current
      ];
    }

    saveSavedDishes(next);
    quickSaveDraft = "";
    quickSaveOpen = false;
    render(`Gemte "${clean}" til senere`);
    return true;
  }

  function removeSavedDish(dishLabel) {
    const clean = capitalizeFirst(dishLabel);
    if (!clean) return;
    const low = clean.toLowerCase();
    const current = loadSavedDishes();
    const next = current.filter((item) => item.label.toLowerCase() !== low);
    saveSavedDishes(next);
    render(`Fjernede "${clean}" fra gemte retter`);
  }

  function recordDishInHistory(dishLabel) {
    const clean = capitalizeFirst(dishLabel);
    if (!clean) return;
    const key = clean.toLowerCase();
    const hist = loadHistory();
    const existing = hist[key];
    const preferredLabel =
      existing && existing.label ? capitalizeFirst(existing.label) : clean;
    hist[key] = {
      label: preferredLabel,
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
      const label = capitalizeFirst(val.label || "");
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
      const formattedStarter = capitalizeFirst(starter);
      const low = formattedStarter.toLowerCase();
      if (!seen.has(low)) {
        seen.add(low);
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

  function getAllHistoryAndStarterDishes() {
    const savedLabels = loadSavedDishes().map((item) => item.label);
    const histLabels = getHistoryDetailedEntries().map((item) => item.label);
    const seen = new Set();
    const combined = [];

    for (const label of [...savedLabels, ...histLabels]) {
      const clean = capitalizeFirst(label);
      const low = clean.toLowerCase();
      if (!clean || seen.has(low)) continue;
      seen.add(low);
      combined.push(clean);
    }

    return combined;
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
        if (Array.isArray(remoteData.savedDishes)) {
          memorySavedDishes = normalizeSavedDishes(remoteData.savedDishes);
          writeJsonStorage(SAVED_DISHES_KEY, memorySavedDishes);
        }
        render();
      } finally {
        isApplyingRemote = false;
      }
    });
  }

  function hasDraggableEntry(entry) {
    if (!entry) return false;
    return Boolean(entry.eatingOut) || Boolean(capitalizeFirst(entry.dish || ""));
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
    return capitalizeFirst(entry.dish || "");
  }

  function normalizeMovedEntry(entry, now) {
    const isOut = Boolean(entry && entry.eatingOut);
    return {
      ...entry,
      type: isOut ? "out" : "meal",
      dish: isOut ? "" : capitalizeFirst(entry && entry.dish ? entry.dish : ""),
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
    const clean = capitalizeFirst(dishText);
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
    const clean = capitalizeFirst(dishText);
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

  function focusQuickSaveInput() {
    const input = document.getElementById("mealQuickSaveInput");
    if (input instanceof HTMLInputElement) {
      input.focus();
      const len = input.value.length;
      try {
        input.setSelectionRange(len, len);
      } catch {}
    }
  }

  function renderQuickSaveBox(mealBody, tenDayList) {
    let box = document.getElementById("mealQuickSaveBox");
    if (!quickSaveOpen) {
      if (box) box.remove();
      return;
    }

    if (!box) {
      box = document.createElement("div");
      box.id = "mealQuickSaveBox";
      box.className = "meal-quick-save-box";

      box.innerHTML = `
        <div class="meal-quick-save-row">
          <input
            type="text"
            id="mealQuickSaveInput"
            class="meal-inline-input meal-quick-save-input"
            placeholder="Skriv en ret til senere..."
            autocomplete="off"
          />
          <button type="button" id="mealQuickSaveConfirmBtn" class="meal-mini-btn meal-mini-save">Gem</button>
          <button type="button" id="mealQuickSaveCancelBtn" class="meal-mini-btn">Luk</button>
        </div>
      `;

      const bar = document.getElementById("mealInspirationBar");
      if (bar && bar.parentNode === mealBody) {
        mealBody.insertBefore(box, bar.nextSibling);
      } else {
        mealBody.insertBefore(box, tenDayList);
      }

      const inputEl = box.querySelector("#mealQuickSaveInput");
      const confirmBtn = box.querySelector("#mealQuickSaveConfirmBtn");
      const cancelBtn = box.querySelector("#mealQuickSaveCancelBtn");

      const submitQuickSave = (ev) => {
        if (ev) {
          ev.preventDefault();
          ev.stopPropagation();
        }
        const currentInput = document.getElementById("mealQuickSaveInput");
        const val = currentInput instanceof HTMLInputElement ? currentInput.value : quickSaveDraft;
        if (!capitalizeFirst(val)) {
          focusQuickSaveInput();
          return;
        }
        addSavedDishForLater(val);
      };

      inputEl?.addEventListener("input", (ev) => {
        const el = ev.target instanceof HTMLInputElement ? ev.target : null;
        if (el) quickSaveDraft = el.value;
      });

      inputEl?.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          submitQuickSave(ev);
        } else if (ev.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation();
          quickSaveOpen = false;
          render();
        }
      });

      confirmBtn?.addEventListener("click", submitQuickSave);
      cancelBtn?.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        quickSaveOpen = false;
        render();
      });
    }

    const inputEl = box.querySelector("#mealQuickSaveInput");
    if (inputEl instanceof HTMLInputElement && inputEl.value !== quickSaveDraft) {
      inputEl.value = quickSaveDraft;
    }
  }

  function ensureInspirationUi() {
    const suggestBox = document.getElementById("mealSuggestions");
    if (suggestBox) {
      suggestBox.remove();
    }

    const mealBody = document.querySelector("#mealBox .module-body");
    const tenDayList = document.getElementById("mealTenDayList");
    if (mealBody && tenDayList && !document.getElementById("mealInspirationBar")) {
      const bar = document.createElement("div");
      bar.id = "mealInspirationBar";
      bar.className = "meal-insp-bar";

      const inspBtn = document.createElement("button");
      inspBtn.type = "button";
      inspBtn.id = "mealInspirationBtn";
      inspBtn.className = "meal-insp-btn";
      inspBtn.textContent = "Jeg er helt idéforladt! 😔";
      inspBtn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        openInspirationModal();
      });

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.id = "mealSaveDishBtn";
      saveBtn.className = "meal-save-later-btn";
      saveBtn.textContent = "Gem ret";
      saveBtn.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        quickSaveOpen = !quickSaveOpen;
        render();
        if (quickSaveOpen) {
          focusQuickSaveInput();
        }
      });

      bar.appendChild(inspBtn);
      bar.appendChild(saveBtn);
      mealBody.insertBefore(bar, tenDayList);
    }

    if (mealBody && tenDayList) {
      renderQuickSaveBox(mealBody, tenDayList);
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

        const delSavedBtn = target.closest("[data-meal-saved-del]");
        if (delSavedBtn) {
          const dish = delSavedBtn.getAttribute("data-meal-saved-del") || "";
          removeSavedDish(dish);
          if (inspirationOpen) {
            renderInspirationModal();
          }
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

    const savedDishes = loadSavedDishes();
    const entries = getHistoryDetailedEntries();

    const savedSectionHtml = savedDishes.length
      ? `
        <div class="meal-insp-section-title">Gemt til senere</div>
        ${savedDishes
          .map((item) => {
            const ownerText = resolveEntryOwnerName(item);
            const countText = ownerText ? `Gemt af ${ownerText}` : "Gemt til senere";
            return `
              <div class="meal-insp-row is-saved">
                <div class="meal-insp-meta">
                  <span class="meal-insp-dish">${escapeHtml(item.label)}</span>
                  <span class="meal-insp-count">${escapeHtml(countText)}</span>
                </div>
                <div class="meal-insp-row-actions">
                  <button
                    type="button"
                    class="meal-insp-add-btn"
                    data-meal-insp-add="${escapeHtml(item.label)}"
                    ${freeDay ? "" : "disabled"}
                  >Tilføj</button>
                  <button
                    type="button"
                    class="meal-mini-btn meal-mini-del"
                    data-meal-saved-del="${escapeHtml(item.label)}"
                    title="Fjern gemt ret"
                    aria-label="Fjern ${escapeHtml(item.label)}"
                  >×</button>
                </div>
              </div>
            `;
          })
          .join("")}
      `
      : "";

    const historySectionHtml = entries.length
      ? `
        <div class="meal-insp-section-title">Tidligere &amp; idéer</div>
        ${entries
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
          .join("")}
      `
      : `<div class="meal-suggest-empty">Ingen gemte retter endnu.</div>`;

    listEl.innerHTML = `${savedSectionHtml}${historySectionHtml}`;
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

  function render(extraStatus) {
    ensureInspirationUi();

    const listEl = document.getElementById("mealTenDayList");
    const subEl = document.getElementById("mealCountSub");
    const headerPill = document.getElementById("mealHeaderCount");
    const statusEl = document.getElementById("mealStatus");

    if (!listEl) return;

    const days = getRollingTenDays();
    let plan = loadPlan();
    const claimed = claimUnownedPlanEntries(plan);
    if (claimed.changed) {
      plan = claimed.plan;
      memoryPlan = { ...plan };
      writeJsonStorage(PLAN_KEY, plan);
      syncRemoteState({ mealPlan: plan });
    }

    const todayObj = days[0];
    const todayEntry = todayObj ? plan[todayObj.key] : null;
    const todayDishText = todayEntry && !todayEntry.eatingOut ? capitalizeFirst(todayEntry.dish || "") : "";
    const todayIsOut = Boolean(todayEntry && todayEntry.eatingOut);
    const headerDishLabel = todayIsOut
      ? "Spiser ude"
      : todayDishText || "Ingen ret i dag";

    const plannedCount = days.reduce((acc, d) => {
      const entry = plan[d.key];
      return acc + (entry && (entry.eatingOut || capitalizeFirst(entry.dish || "")) ? 1 : 0);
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

    if (inspirationOpen) {
      renderInspirationModal();
    }

    listEl.innerHTML = days
      .map((day) => {
        const entry = plan[day.key] || null;
        const isEditing = editingDateKey === day.key;
        const isEatingOut = Boolean(entry && entry.eatingOut);
        const dishText = entry && !entry.eatingOut ? capitalizeFirst(entry.dish || "") : "";
        const hasContent = isEatingOut || Boolean(dishText);

        const palette = hasContent ? getUserColorStyle(entry) : null;
        const ownerName = hasContent ? resolveEntryOwnerName(entry) : "";
        const colorClass = palette ? " has-user-color" : "";
        const todayClass = day.isToday ? " is-today" : "";
        const cssVars = palette
          ? [
              palette.border ? `--item-user-border:${palette.border};` : "",
              palette.itemBg ? `--item-user-bg:${palette.itemBg};` : "",
              palette.text ? `--item-user-text:${palette.text};` : ""
            ].join("")
          : "";
        const styleAttr = cssVars ? ` style="${escapeHtml(cssVars)}"` : "";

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
            <div class="meal-entry-main">
              <span class="meal-entry-primary">
                ${dragHandleHtml}
                <span class="meal-out-badge meal-clickable-slot" data-action="edit-day" data-date="${escapeHtml(day.key)}">Spiser ude</span>
              </span>
              <span class="meal-entry-meta">
                ${ownerTagHtml}
                ${clearBtnHtml}
              </span>
            </div>
          `;
        } else if (dishText) {
          contentHtml = `
            <div class="meal-entry-main">
              <span class="meal-entry-primary">
                ${dragHandleHtml}
                <span class="meal-dish-text meal-clickable-slot" data-action="edit-day" data-date="${escapeHtml(day.key)}">${escapeHtml(dishText)}</span>
              </span>
              <span class="meal-entry-meta">
                ${ownerTagHtml}
                ${clearBtnHtml}
              </span>
            </div>
          `;
        } else {
          contentHtml = `
            <div class="meal-empty-actions">
              <button type="button" class="meal-mini-btn meal-fill-btn" data-action="edit-day" data-date="${escapeHtml(day.key)}">Vælg ret</button>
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
            <div class="meal-day-actions"${actionsHtml ? "" : ' hidden'}>${actionsHtml}</div>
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

  window.samlOpenMealInspiration = openInspirationModal;
  window.samlCloseMealInspiration = closeInspirationModal;

  function bindEvents() {
    if (eventsBound) return;
    const listEl = document.getElementById("mealTenDayList");
    if (!listEl) return;
    eventsBound = true;

    bindPointerDrag(listEl);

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
        const chosen = pickedFromList || target.value.trim() || matches[0] || "";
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
      if (target.closest("[data-date-row]")) return;
      editingDateKey = null;
      activeAcIndex = -1;
      render();
    });
  }

  function init() {
    checkStorage();
    memoryPlan = loadPlan();
    memoryHistory = trimHistoryToLimit(loadHistory());
    memorySavedDishes = loadSavedDishes();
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
