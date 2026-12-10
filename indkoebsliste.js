(function () {
  const STORAGE_KEY = "saml_shopping_list_v1";
  const HISTORY_KEY = "saml_shopping_history_v1";
  const PREFS_KEY = "saml_shopping_prefs_v1";
  const PREFIX = "SAML_LISTE:";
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
  let unsubscribeFirestore = null;
  let unsubscribeAuth = null;
  let firestoreHydratedOnce = false;

  function checkStorage() {
    try {
      const testKey = "saml_storage_test";
      window.localStorage.setItem(testKey, "1");
      window.localStorage.removeItem(testKey);
      storageAvailable = true;
    } catch {
      storageAvailable = false;
    }
    return storageAvailable;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getCurrentUserInfo() {
    const user =
      window.samlAuth && typeof window.samlAuth.getCurrentUser === "function"
        ? window.samlAuth.getCurrentUser()
        : null;
    if (!user) return { key: "mine", label: "" };

    const email = String(user.email || "").trim().toLowerCase();
    const displayName = String(user.displayName || "").trim();

    if (email.includes("heidi") || displayName.toLowerCase().includes("heidi")) {
      return { key: "heidi", label: "Heidi" };
    }

    const shortLabel = displayName || (email ? email.split("@")[0] : "Dig");
    return { key: "mine", label: shortLabel };
  }

  function resolveItemOwnerRole(item) {
    const rawRole = String(item?.addedBy || item?.owner || "").trim().toLowerCase();
    if (rawRole === "heidi") return "heidi";
    if (rawRole === "mine") return "mine";

    const email = String(item?.addedByEmail || "").trim().toLowerCase();
    if (email.includes("heidi")) return "heidi";
    if (email) return "mine";

    return "mine";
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
    const addedBy = resolveItemOwnerRole(item);
    const addedByEmail = item && typeof item.addedByEmail === "string" ? item.addedByEmail : "";
    return {
      id: item && item.id ? String(item.id) : String(Date.now()) + "_" + Math.random().toString(36).slice(2, 7),
      text: item && item.text ? String(item.text) : "",
      qty,
      done: Boolean(item && item.done),
      addedBy,
      addedByEmail
    };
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
    return (Array.isArray(source) ? source : []).map(normalizeItem).filter((x) => x.text);
  }

  function syncPatchToFirestore(patch) {
    if (!window.samlFirestore || typeof window.samlFirestore.saveSharedPatch !== "function") return;
    if (window.samlAuth && typeof window.samlAuth.getCurrentUser === "function" && !window.samlAuth.getCurrentUser()) {
      return;
    }
    window.samlFirestore.saveSharedPatch(patch).catch(() => {});
  }

  function saveItems(items, options = {}) {
    const normalized = (Array.isArray(items) ? items : []).map(normalizeItem).filter((x) => x.text);
    memoryFallback = normalized.slice();
    let ok = false;
    if (storageAvailable) {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
        ok = true;
      } catch {
        storageAvailable = false;
        ok = false;
      }
    }
    if (!options.skipFirestore) {
      syncPatchToFirestore({ shoppingItems: normalized });
    }
    return ok || !storageAvailable;
  }

  function loadHistory() {
    if (!storageAvailable) return { ...memoryHistory };
    try {
      const raw = window.localStorage.getItem(HISTORY_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return { ...memoryHistory };
    }
  }

  function saveHistory(historyObj, options = {}) {
    memoryHistory = { ...historyObj };
    if (storageAvailable) {
      try {
        window.localStorage.setItem(HISTORY_KEY, JSON.stringify(historyObj));
      } catch {
        // Ignorer fejl ved lokal lagring
      }
    }
    if (!options.skipFirestore) {
      syncPatchToFirestore({ shoppingHistory: memoryHistory });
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
      count: (current.count || 0) + 1,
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
        suggestionsOpen: parsed && typeof parsed.suggestionsOpen === "boolean" ? parsed.suggestionsOpen : true
      };
    } catch {
      return { ...memoryPrefs };
    }
  }

  function savePrefs(prefs, options = {}) {
    memoryPrefs = { ...prefs };
    if (storageAvailable) {
      try {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify(memoryPrefs));
      } catch {
        // Ignorer fejl ved lokal lagring
      }
    }
    if (!options.skipFirestore) {
      syncPatchToFirestore({ shoppingPrefs: memoryPrefs });
    }
  }

  function getCandidateSuggestions(currentItems, limit = 12) {
    const activeNames = new Set(
      (currentItems || []).filter((x) => !x.done).map((x) => x.text.trim().toLowerCase())
    );
    const hist = loadHistory();
    const histEntries = Object.values(hist || {})
      .filter((entry) => entry && entry.label)
      .sort((a, b) => (b.count || 0) - (a.count || 0) || (b.lastUsed || 0) - (a.lastUsed || 0));

    const result = [];
    const seen = new Set();

    for (const entry of histEntries) {
      const label = String(entry.label).trim();
      const lower = label.toLowerCase();
      if (!lower || activeNames.has(lower) || seen.has(lower)) continue;
      seen.add(lower);
      result.push(label);
      if (result.length >= limit) return result;
    }

    for (const starter of STARTER_SUGGESTIONS) {
      const lower = starter.toLowerCase();
      if (activeNames.has(lower) || seen.has(lower)) continue;
      seen.add(lower);
      result.push(starter);
      if (result.length >= limit) return result;
    }

    return result;
  }

  function encodeListPayload(items) {
    const compact = (items || []).map((x) => ({
      t: x.text,
      q: x.qty,
      d: x.done ? 1 : 0,
      o: x.addedBy === "heidi" ? "h" : "m"
    }));
    return PREFIX + btoa(unescape(encodeURIComponent(JSON.stringify(compact))));
  }

  function decodeListPayload(rawText) {
    const text = String(rawText || "").trim();
    if (!text.startsWith(PREFIX)) return null;
    try {
      const jsonStr = decodeURIComponent(escape(atob(text.slice(PREFIX.length))));
      const arr = JSON.parse(jsonStr);
      if (!Array.isArray(arr)) return null;
      return arr
        .map((x) =>
          normalizeItem({
            text: x.t ?? x.text,
            qty: x.q ?? x.qty,
            done: Boolean(x.d ?? x.done),
            addedBy: x.o === "h" ? "heidi" : "mine"
          })
        )
        .filter((x) => x.text);
    } catch {
      return null;
    }
  }

  function mergeImportedItems(existingItems, importedItems) {
    const current = (existingItems || []).map(normalizeItem);
    for (const inc of importedItems || []) {
      const match = current.find(
        (x) => !x.done && x.text.trim().toLowerCase() === inc.text.trim().toLowerCase()
      );
      if (match) {
        match.qty += inc.qty;
      } else {
        current.unshift(normalizeItem(inc));
      }
    }
    return current;
  }

  function toggleImportBox(forceOpen) {
    const box = document.getElementById("shopImportBox");
    if (!box) return;
    if (typeof forceOpen === "boolean") {
      box.classList.toggle("is-hidden", !forceOpen);
    } else {
      box.classList.toggle("is-hidden");
    }
  }

  function renderSuggestions(items) {
    const wrap = document.getElementById("shopSuggestions");
    const chipsEl = document.getElementById("shopSuggestChips");
    const countEl = document.getElementById("shopSuggestCount");
    const toggleBtn = document.getElementById("shopSuggestToggle");
    if (!wrap || !chipsEl) return;

    const prefs = loadPrefs();
    const candidates = getCandidateSuggestions(items, 12);

    if (toggleBtn) {
      toggleBtn.textContent = prefs.suggestionsOpen ? "Skjul" : "Vis";
    }

    wrap.classList.toggle("is-collapsed", !prefs.suggestionsOpen);
    chipsEl.innerHTML = "";

    if (!candidates.length) {
      if (countEl) countEl.textContent = "Forslag (0)";
      chipsEl.innerHTML = `<span class="shop-suggest-empty">Ingen nye forslag lige nu</span>`;
      return;
    }

    let shownCount = 0;
    let firstRowTop = null;

    for (const label of candidates) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "shop-suggest-chip";
      btn.textContent = `+ ${label}`;
      btn.onclick = () => window.samlAddSuggestion(label);
      chipsEl.appendChild(btn);

      if (firstRowTop === null) {
        firstRowTop = btn.offsetTop;
      }

      const rowGap = 5;
      const singleRowHeight = btn.offsetHeight || 24;
      const maxBottom = firstRowTop + singleRowHeight * 2 + rowGap;
      const chipBottom = btn.offsetTop + btn.offsetHeight;

      if (chipBottom > maxBottom) {
        chipsEl.removeChild(btn);
        break;
      }

      shownCount += 1;
    }

    if (shownCount === 0 && candidates[0]) {
      const fallbackBtn = document.createElement("button");
      fallbackBtn.type = "button";
      fallbackBtn.className = "shop-suggest-chip";
      fallbackBtn.textContent = `+ ${candidates[0]}`;
      fallbackBtn.onclick = () => window.samlAddSuggestion(candidates[0]);
      chipsEl.appendChild(fallbackBtn);
      shownCount = 1;
    }

    if (countEl) {
      countEl.textContent = `Forslag (${shownCount})`;
    }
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
        : `${remainingCount} ${remainingCount === 1 ? "ting" : "ting"} (${remainingUnits} stk)`;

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
        const ownerClass = item.addedBy === "heidi" ? "is-user-heidi" : "is-user-mine";
        const ownerTagText = item.addedBy === "heidi" ? "Heidi" : "Dig";
        return `
      <div class="shop-item ${ownerClass}${item.done ? " is-done" : ""}">
        <label class="shop-check-label">
          <input
            type="checkbox"
            class="shop-checkbox"
            ${item.done ? "checked" : ""}
            onchange="samlToggleShopItem('${item.id}')"
          />
          <span class="shop-text">${escapeHtml(item.text)}</span>
          <span class="shop-owner-tag">${ownerTagText}</span>
        </label>
        <div class="shop-qty-box">
          <button
            type="button"
            class="shop-qty-btn"
            title="Mindsk antal"
            aria-label="Mindsk antal"
            onclick="samlChangeShopQty('${item.id}', -1)"
          >−</button>
          <span class="shop-qty-val">${item.qty} stk</span>
          <button
            type="button"
            class="shop-qty-btn"
            title="Øg antal"
            aria-label="Øg antal"
            onclick="samlChangeShopQty('${item.id}', 1)"
          >+</button>
        </div>
        <button
          type="button"
          class="shop-del-btn"
          title="Fjern vare"
          aria-label="Fjern vare"
          onclick="samlDeleteShopItem('${item.id}')"
        >×</button>
      </div>
    `;
      })
      .join("");
  }

  function applyFirestoreSnapshot(data) {
    if (!data || typeof data !== "object") return;

    let changed = false;

    if (Array.isArray(data.shoppingItems)) {
      const remoteItems = data.shoppingItems.map(normalizeItem).filter((x) => x.text);
      if (JSON.stringify(remoteItems) !== JSON.stringify(loadItems())) {
        saveItems(remoteItems, { skipFirestore: true });
        changed = true;
      }
    } else if (!firestoreHydratedOnce) {
      const localItems = loadItems();
      if (localItems.length) syncPatchToFirestore({ shoppingItems: localItems });
    }

    if (data.shoppingHistory && typeof data.shoppingHistory === "object") {
      if (JSON.stringify(data.shoppingHistory) !== JSON.stringify(loadHistory())) {
        saveHistory(data.shoppingHistory, { skipFirestore: true });
        changed = true;
      }
    }

    if (data.shoppingPrefs && typeof data.shoppingPrefs === "object") {
      const nextPrefs = {
        suggestionsOpen:
          typeof data.shoppingPrefs.suggestionsOpen === "boolean"
            ? data.shoppingPrefs.suggestionsOpen
            : loadPrefs().suggestionsOpen
      };
      if (JSON.stringify(nextPrefs) !== JSON.stringify(loadPrefs())) {
        savePrefs(nextPrefs, { skipFirestore: true });
        changed = true;
      }
    }

    firestoreHydratedOnce = true;
    if (changed) render();
  }

  function bindFirestoreSync() {
    if (unsubscribeFirestore) {
      unsubscribeFirestore();
      unsubscribeFirestore = null;
    }

    const user =
      window.samlAuth && typeof window.samlAuth.getCurrentUser === "function"
        ? window.samlAuth.getCurrentUser()
        : null;

    if (!user || !window.samlFirestore) {
      firestoreHydratedOnce = false;
      render();
      return;
    }

    if (typeof window.samlFirestore.getSharedState === "function") {
      window.samlFirestore
        .getSharedState()
        .then((data) => {
          if (data) applyFirestoreSnapshot(data);
          else firestoreHydratedOnce = true;
        })
        .catch(() => {});
    }

    if (typeof window.samlFirestore.subscribeSharedState === "function") {
      unsubscribeFirestore = window.samlFirestore.subscribeSharedState((data) => {
        applyFirestoreSnapshot(data);
      });
    }

    render();
  }

  function initFirestoreIntegration() {
    if (window.samlAuth && typeof window.samlAuth.onAuthChange === "function") {
      if (unsubscribeAuth) unsubscribeAuth();
      unsubscribeAuth = window.samlAuth.onAuthChange(() => {
        bindFirestoreSync();
      });
    } else {
      window.addEventListener("load", () => {
        if (window.samlAuth && typeof window.samlAuth.onAuthChange === "function" && !unsubscribeAuth) {
          unsubscribeAuth = window.samlAuth.onAuthChange(() => {
            bindFirestoreSync();
          });
        }
      });
    }
  }

  function createNewItem(text, qty) {
    const user =
      window.samlAuth && typeof window.samlAuth.getCurrentUser === "function"
        ? window.samlAuth.getCurrentUser()
        : null;
    const ownerInfo = getCurrentUserInfo();
    return normalizeItem({
      id: String(Date.now()) + "_" + Math.random().toString(36).slice(2, 7),
      text,
      qty,
      done: false,
      addedBy: ownerInfo.key,
      addedByEmail: user && user.email ? String(user.email) : ""
    });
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
    const items = loadItems();
    items.unshift(createNewItem(clean, 1));
    saveItems(items);
    render(`Tilføjet fra forslag: "${clean}"`);
  };

  window.samlSendShopList = async function (ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    if (ev && ev.stopPropagation) ev.stopPropagation();
    const items = loadItems();
    if (!items.length) {
      render("Ingen varer at sende");
      return;
    }

    const payload = encodeListPayload(items);

    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(payload);
        render("Liste kopieret — klar til besked");
        return;
      }
    } catch {
      // Falder tilbage til prompt
    }

    window.prompt("Kopiér listen og send den i f.eks. Messenger:", payload);
    render("Liste klar til at sende");
  };

  window.samlFetchShopList = async function (ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    if (ev && ev.stopPropagation) ev.stopPropagation();
    const input = document.getElementById("shopImportInput");
    const box = document.getElementById("shopImportBox");

    if (input && input.value.trim()) {
      const imported = decodeListPayload(input.value.trim());
      if (imported && imported.length) {
        const merged = mergeImportedItems(loadItems(), imported);
        saveItems(merged);
        input.value = "";
        toggleImportBox(false);
        render(`Indlæst ${imported.length} varer`);
        return;
      }
      render("Ugyldig liste-kode");
      return;
    }

    try {
      if (navigator.clipboard && navigator.clipboard.readText) {
        const clipText = await navigator.clipboard.readText();
        const imported = decodeListPayload(clipText);
        if (imported && imported.length) {
          const merged = mergeImportedItems(loadItems(), imported);
          saveItems(merged);
          toggleImportBox(false);
          render(`Indlæst ${imported.length} varer`);
          return;
        }
      }
    } catch {
      // Ignorer hvis udklipsholder ikke er tilgængelig
    }

    if (box && box.classList.contains("is-hidden")) {
      toggleImportBox(true);
      render("Indsæt den modtagne liste herunder");
    } else {
      render("Ingen gyldig liste fundet");
    }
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
    const items = loadItems();
    items.unshift(createNewItem(parsed.text, parsed.qty));

    const ok = saveItems(items);
    input.value = "";
    input.focus();
    render(ok ? `Gemt: ${parsed.qty} × "${parsed.text}"` : `Tilføjet uden lagring: ${parsed.qty} × "${parsed.text}"`);
  };

  window.samlChangeShopQty = function (id, delta) {
    const items = loadItems().map((x) => {
      if (x.id !== id) return x;
      const nextQty = Math.max(1, x.qty + delta);
      return { ...x, qty: nextQty };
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

  checkStorage();
  initFirestoreIntegration();
  render();
})();
