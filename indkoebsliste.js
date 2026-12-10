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
      const testKey = "__saml_storage_test__";
      window.localStorage.setItem(testKey, "1");
      window.localStorage.removeItem(testKey);
      storageAvailable = true;
    } catch (err) {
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
    return {
      id: item && item.id ? String(item.id) : String(Date.now()) + "_" + Math.random().toString(36).slice(2, 7),
      text: item && item.text ? String(item.text) : "",
      qty,
      done: Boolean(item && item.done)
    };
  }

  function normalizeHistory(rawHist) {
    if (!rawHist || typeof rawHist !== "object" || Array.isArray(rawHist)) return {};
    const cleanHist = {};
    Object.entries(rawHist).forEach(([key, entry]) => {
      if (!entry || typeof entry !== "object") return;
      const label = String(entry.label || key || "").trim();
      if (!label) return;
      cleanHist[String(key).toLowerCase()] = {
        label,
        count: Math.max(0, parseInt(entry.count, 10) || 0),
        lastUsed: Math.max(0, Number(entry.lastUsed) || 0)
      };
    });
    return cleanHist;
  }

  function normalizePrefs(rawPrefs) {
    return {
      suggestionsOpen:
        rawPrefs && typeof rawPrefs.suggestionsOpen === "boolean" ? rawPrefs.suggestionsOpen : true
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
          } catch (err) {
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
    let localOk = false;
    if (storageAvailable) {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
        localOk = true;
      } catch (err) {
        storageAvailable = false;
        localOk = false;
      }
    }
    if (!options.skipFirestore) {
      syncPatchToFirestore({ shoppingItems: normalized });
    }
    return localOk || Boolean(window.samlFirestore);
  }

  function loadHistory() {
    if (!storageAvailable) return normalizeHistory(memoryHistory);
    try {
      const raw = window.localStorage.getItem(HISTORY_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return normalizeHistory(parsed);
    } catch (err) {
      return normalizeHistory(memoryHistory);
    }
  }

  function saveHistory(historyObj, options = {}) {
    const normalized = normalizeHistory(historyObj);
    memoryHistory = { ...normalized };
    if (storageAvailable) {
      try {
        window.localStorage.setItem(HISTORY_KEY, JSON.stringify(normalized));
      } catch (err) {}
    }
    if (!options.skipFirestore) {
      syncPatchToFirestore({ shoppingHistory: normalized });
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
    if (!storageAvailable) return normalizePrefs(memoryPrefs);
    try {
      const raw = window.localStorage.getItem(PREFS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return normalizePrefs(parsed);
    } catch (err) {
      return normalizePrefs(memoryPrefs);
    }
  }

  function savePrefs(prefs, options = {}) {
    const normalized = normalizePrefs(prefs);
    memoryPrefs = { ...normalized };
    if (storageAvailable) {
      try {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify(normalized));
      } catch (err) {}
    }
    if (!options.skipFirestore) {
      syncPatchToFirestore({ shoppingPrefs: normalized });
    }
  }

  function getCandidateSuggestions(currentItems, limit = 12) {
    const activeNames = new Set(
      (currentItems || []).filter((x) => !x.done).map((x) => x.text.trim().toLowerCase())
    );
    const hist = loadHistory();

    const learned = Object.entries(hist)
      .filter(([key]) => !activeNames.has(key))
      .sort((a, b) => {
        const diffCount = (b[1].count || 0) - (a[1].count || 0);
        if (diffCount !== 0) return diffCount;
        return (b[1].lastUsed || 0) - (a[1].lastUsed || 0);
      })
      .map(([, entry]) => entry.label);

    const candidates = [];
    for (const name of learned) {
      if (!activeNames.has(name.toLowerCase()) && !candidates.some((p) => p.toLowerCase() === name.toLowerCase())) {
        candidates.push(name);
      }
      if (candidates.length >= limit) return candidates;
    }

    for (const starter of STARTER_SUGGESTIONS) {
      if (!activeNames.has(starter.toLowerCase()) && !candidates.some((p) => p.toLowerCase() === starter.toLowerCase())) {
        candidates.push(starter);
      }
      if (candidates.length >= limit) return candidates;
    }

    return candidates;
  }

  function encodeListPayload(items) {
    const compact = items.map((x) => [x.text, x.qty, x.done ? 1 : 0]);
    const json = JSON.stringify(compact);
    const bytes = new TextEncoder().encode(json);
    let binary = "";
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return PREFIX + btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function decodeListPayload(rawText) {
    if (!rawText) return null;
    const match = String(rawText).match(/SAML_LISTE:([A-Za-z0-9\-_]+)/);
    const encoded = match ? match[1] : String(rawText).trim();
    if (!encoded) return null;
    try {
      const padded = encoded.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((encoded.length + 3) % 4);
      const binary = atob(padded);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const json = new TextDecoder().decode(bytes);
      const parsed = JSON.parse(json);
      if (!Array.isArray(parsed)) return null;
      return parsed
        .map((row) => {
          if (Array.isArray(row)) {
            return normalizeItem({
              text: row[0],
              qty: row[1],
              done: Boolean(row[2])
            });
          }
          return normalizeItem(row);
        })
        .filter((x) => x.text);
    } catch (err) {
      return null;
    }
  }

  function mergeImportedItems(existing, imported) {
    const result = existing.map(normalizeItem);
    imported.forEach((inc) => {
      recordHistory(inc.text);
      const match = result.find(
        (cur) => cur.text.toLowerCase() === inc.text.toLowerCase() && cur.done === inc.done
      );
      if (match) {
        match.qty = Math.max(match.qty, inc.qty);
      } else {
        result.unshift(normalizeItem(inc));
      }
    });
    return result;
  }

  function toggleImportBox(forceState) {
    const box = document.getElementById("shopImportBox");
    if (!box) return;
    const open = typeof forceState === "boolean" ? forceState : box.classList.contains("is-hidden");
    box.classList.toggle("is-hidden", !open);
    if (open) {
      const input = document.getElementById("shopImportInput");
      if (input) input.focus();
    }
  }

  function renderSuggestions(items) {
    const wrap = document.getElementById("shopSuggestions");
    const chipsEl = document.getElementById("shopSuggestionChips");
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
    const isSignedIn = Boolean(
      window.samlAuth && typeof window.samlAuth.getCurrentUser === "function" && window.samlAuth.getCurrentUser()
    );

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
        statusEl.textContent = isSignedIn
          ? `Synkroniseret (${items.length} varer)`
          : `Gemt lokalt (${items.length} varer)`;
      } else {
        statusEl.textContent = isSignedIn ? "Klar til synkronisering" : "";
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
      .map(
        (item) => `
          <div class="shop-item${item.done ? " is-done" : ""}">
            <label class="shop-check-label">
              <input
                type="checkbox"
                class="shop-checkbox"
                ${item.done ? "checked" : ""}
                onchange="samlToggleShopItem('${item.id}')"
              />
              <span class="shop-text">${escapeHtml(item.text)}</span>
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
        `
      )
      .join("");
  }

  function applyFirestoreSnapshot(data) {
    if (!data || typeof data !== "object") return;
    let changed = false;

    if (Array.isArray(data.shoppingItems)) {
      const remoteItems = data.shoppingItems.map(normalizeItem).filter((x) => x.text);
      const localItems = loadItems();
      if (JSON.stringify(remoteItems) !== JSON.stringify(localItems)) {
        saveItems(remoteItems, { skipFirestore: true });
        changed = true;
      }
    } else if (!firestoreHydratedOnce) {
      const localItems = loadItems();
      if (localItems.length > 0) {
        syncPatchToFirestore({ shoppingItems: localItems });
      }
    }

    if (data.shoppingHistory && typeof data.shoppingHistory === "object" && !Array.isArray(data.shoppingHistory)) {
      const remoteHist = normalizeHistory(data.shoppingHistory);
      const localHist = loadHistory();
      if (JSON.stringify(remoteHist) !== JSON.stringify(localHist)) {
        saveHistory(remoteHist, { skipFirestore: true });
        changed = true;
      }
    } else if (!firestoreHydratedOnce) {
      const localHist = loadHistory();
      if (Object.keys(localHist).length > 0) {
        syncPatchToFirestore({ shoppingHistory: localHist });
      }
    }

    if (data.shoppingPrefs && typeof data.shoppingPrefs === "object") {
      const remotePrefs = normalizePrefs(data.shoppingPrefs);
      const localPrefs = loadPrefs();
      if (JSON.stringify(remotePrefs) !== JSON.stringify(localPrefs)) {
        savePrefs(remotePrefs, { skipFirestore: true });
        changed = true;
      }
    }

    firestoreHydratedOnce = true;
    if (changed) {
      render();
    }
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
          render();
        })
        .catch(() => {
          render();
        });
    }

    if (typeof window.samlFirestore.subscribeSharedState === "function") {
      unsubscribeFirestore = window.samlFirestore.subscribeSharedState((data) => {
        applyFirestoreSnapshot(data);
      });
    }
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
    items.unshift({
      id: String(Date.now()) + "_" + Math.random().toString(36).slice(2, 7),
      text: clean,
      qty: 1,
      done: false
    });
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
    } catch (err) {}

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
    } catch (err) {}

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
    items.unshift({
      id: String(Date.now()) + "_" + Math.random().toString(36).slice(2, 7),
      text: parsed.text,
      qty: parsed.qty,
      done: false
    });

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
  render();
  initFirestoreIntegration();
})();
