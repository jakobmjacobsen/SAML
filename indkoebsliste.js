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
  let unsubscribeRemote = null;
  let isApplyingRemote = false;

  function checkStorage() {
    try {
      const testKey = "saml_storage_test";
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

  function getActiveUser() {
    if (window.samlAuth && typeof window.samlAuth.getCurrentUser === "function") {
      return window.samlAuth.getCurrentUser();
    }
    return null;
  }

  function getActiveUserMeta() {
    const user = getActiveUser();
    if (!user) {
      return {
        ownerKey: "",
        ownerEmail: "",
        ownerName: ""
      };
    }
    const email = String(user.email || "").trim().toLowerCase();
    const uid = String(user.uid || "").trim();
    const ownerKey = email || uid;
    const ownerName = window.samlUserTheme && typeof window.samlUserTheme.formatUserName === "function"
      ? window.samlUserTheme.formatUserName(user)
      : (email ? email.split("@")[0] : "Bruger");

    return {
      ownerKey,
      ownerEmail: email,
      ownerName
    };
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
    const ownerKey = item && item.ownerKey
      ? String(item.ownerKey).trim().toLowerCase()
      : (item && item.addedByEmail ? String(item.addedByEmail).trim().toLowerCase() : "");
    const ownerName = item && item.ownerName ? String(item.ownerName).trim() : "";

    return {
      id: item && item.id
        ? String(item.id)
        : String(Date.now()) + "_" + Math.random().toString(36).slice(2, 7),
      text: item && item.text ? String(item.text) : "",
      qty,
      done: Boolean(item && item.done),
      ownerKey,
      ownerName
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

    return (Array.isArray(source) ? source : [])
      .map(normalizeItem)
      .filter((x) => x.text);
  }

  function syncRemoteState(patch) {
    if (isApplyingRemote) return;
    if (window.samlFirestore && typeof window.samlFirestore.saveSharedPatch === "function") {
      window.samlFirestore.saveSharedPatch(patch).catch(() => {});
    }
  }

  function saveItems(items, options = {}) {
    const normalized = (Array.isArray(items) ? items : []).map(normalizeItem);
    memoryFallback = normalized.slice();

    let savedLocal = false;
    if (storageAvailable) {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
        savedLocal = true;
      } catch (err) {
        storageAvailable = false;
      }
    }

    if (!options.skipRemote) {
      syncRemoteState({ shoppingItems: normalized });
    }

    return savedLocal || !storageAvailable;
  }

  function loadHistory() {
    if (!storageAvailable) return { ...memoryHistory };
    try {
      const raw = window.localStorage.getItem(HISTORY_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (err) {
      return { ...memoryHistory };
    }
  }

  function saveHistory(historyObj, options = {}) {
    memoryHistory = { ...historyObj };
    if (storageAvailable) {
      try {
        window.localStorage.setItem(HISTORY_KEY, JSON.stringify(memoryHistory));
      } catch (err) {}
    }
    if (!options.skipRemote) {
      syncRemoteState({ shoppingHistory: memoryHistory });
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
        suggestionsOpen: parsed && typeof parsed.suggestionsOpen === "boolean"
          ? parsed.suggestionsOpen
          : true
      };
    } catch (err) {
      return { ...memoryPrefs };
    }
  }

  function savePrefs(prefs, options = {}) {
    memoryPrefs = {
      suggestionsOpen: Boolean(prefs && typeof prefs.suggestionsOpen === "boolean" ? prefs.suggestionsOpen : true)
    };
    if (storageAvailable) {
      try {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify(memoryPrefs));
      } catch (err) {}
    }
    if (!options.skipRemote) {
      syncRemoteState({ shoppingPrefs: memoryPrefs });
    }
  }

  function getCandidateSuggestions(currentItems, limit = 12) {
    const activeNames = new Set(
      (currentItems || [])
        .filter((x) => !x.done)
        .map((x) => x.text.trim().toLowerCase())
    );
    const hist = loadHistory();
    const scored = new Map();

    Object.values(hist).forEach((entry) => {
      if (!entry || !entry.label) return;
      const label = String(entry.label).trim();
      const key = label.toLowerCase();
      if (!key || activeNames.has(key)) return;
      const score = (entry.count || 1) * 1000000 + (entry.lastUsed || 0);
      scored.set(key, { label, score });
    });

    STARTER_SUGGESTIONS.forEach((starter, idx) => {
      const key = starter.toLowerCase();
      if (!activeNames.has(key) && !scored.has(key)) {
        scored.set(key, { label: starter, score: 100 - idx });
      }
    });

    return Array.from(scored.values())
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((x) => x.label);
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

  function encodeListPayload(items) {
    const slim = (items || []).map((x) => ({
      t: x.text,
      q: x.qty,
      d: x.done ? 1 : 0,
      o: x.ownerKey || "",
      n: x.ownerName || ""
    }));
    const jsonStr = JSON.stringify(slim);
    const bytes = new TextEncoder().encode(jsonStr);
    let binary = "";
    bytes.forEach((b) => {
      binary += String.fromCharCode(b);
    });
    return PREFIX + btoa(binary);
  }

  function decodeListPayload(rawText) {
    const clean = String(rawText || "").trim();
    if (!clean.startsWith(PREFIX)) return null;
    const base64 = clean.slice(PREFIX.length).trim();
    if (!base64) return null;

    try {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      const jsonStr = new TextDecoder().decode(bytes);
      const parsed = JSON.parse(jsonStr);
      if (!Array.isArray(parsed)) return null;

      return parsed
        .map((x) =>
          normalizeItem({
            text: x.t ?? x.text,
            qty: x.q ?? x.qty,
            done: Boolean(x.d ?? x.done),
            ownerKey: x.o ?? x.ownerKey ?? "",
            ownerName: x.n ?? x.ownerName ?? ""
          })
        )
        .filter((x) => x.text);
    } catch (err) {
      return null;
    }
  }

  function mergeImportedItems(existingItems, importedItems) {
    const current = (existingItems || []).map(normalizeItem);
    const byName = new Map();
    current.forEach((item) => {
      byName.set(item.text.trim().toLowerCase(), item);
    });

    (importedItems || []).forEach((imp) => {
      const key = imp.text.trim().toLowerCase();
      if (!key) return;
      const existing = byName.get(key);
      if (existing) {
        existing.qty = Math.max(existing.qty, imp.qty);
        existing.done = existing.done && imp.done;
      } else {
        const added = normalizeItem(imp);
        current.unshift(added);
        byName.set(key, added);
      }
    });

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

  function getItemColorStyle(item) {
    if (!window.samlUserTheme) return null;
    const activeUser = getActiveUser();
    const activeKey = window.samlUserTheme.getUserKey
      ? window.samlUserTheme.getUserKey(activeUser)
      : "";
    const target = (item && item.ownerKey) || activeKey || activeUser;
    if (!target) return null;

    const colorId = typeof window.samlUserTheme.getUserColorId === "function"
      ? window.samlUserTheme.getUserColorId(target)
      : "blue";
    return typeof window.samlUserTheme.getPaletteEntry === "function"
      ? window.samlUserTheme.getPaletteEntry(colorId)
      : null;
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
        const palette = getItemColorStyle(item);
        const hasColorClass = palette ? " has-user-color" : "";
        const styleAttr = palette
          ? ` style="--item-user-border: ${palette.border}; --item-user-bg: ${palette.itemBg}; --item-user-text: ${palette.qty};"`
          : "";
        const ownerTagHtml = item.ownerName
          ? `<span class="shop-owner-tag">${escapeHtml(item.ownerName)}</span>`
          : "";

        return `
          <div class="shop-item${item.done ? " is-done" : ""}${hasColorClass}"${styleAttr}>
            <label class="shop-check-label">
              <input
                type="checkbox"
                class="shop-checkbox"
                ${item.done ? "checked" : ""}
                onchange="samlToggleShopItem('${item.id}')"
              />
              <span class="shop-text">${escapeHtml(item.text)}</span>
              ${ownerTagHtml}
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

  function applyRemoteSharedState(data) {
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
      render();
    } finally {
      isApplyingRemote = false;
    }
  }

  async function bindFirestoreSync(user) {
    if (unsubscribeRemote) {
      unsubscribeRemote();
      unsubscribeRemote = null;
    }

    if (!user || !window.samlFirestore) return;

    try {
      const initial = await window.samlFirestore.getSharedState();
      if (initial) {
        applyRemoteSharedState(initial);
      }
    } catch {}

    if (typeof window.samlFirestore.subscribeSharedState === "function") {
      unsubscribeRemote = window.samlFirestore.subscribeSharedState((data) => {
        applyRemoteSharedState(data);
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
      id: String(Date.now()) + "_" + Math.random().toString(36).slice(2, 7),
      text: clean,
      qty: 1,
      done: false,
      ownerKey: meta.ownerKey,
      ownerName: meta.ownerName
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
    const meta = getActiveUserMeta();
    const items = loadItems();
    items.unshift({
      id: String(Date.now()) + "_" + Math.random().toString(36).slice(2, 7),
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

  if (window.samlUserTheme && typeof window.samlUserTheme.onUserColorsChange === "function") {
    window.samlUserTheme.onUserColorsChange(() => {
      render();
    });
  }

  if (window.samlAuth && typeof window.samlAuth.onAuthChange === "function") {
    window.samlAuth.onAuthChange((user) => {
      bindFirestoreSync(user);
      render();
    });
  }

  checkStorage();
  render();
})();
