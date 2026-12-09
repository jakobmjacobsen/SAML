(function () {
  const STORAGE_KEY = "saml_shopping_list_v1";
  let memoryFallback = [];
  let storageAvailable = true;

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

  function loadItems() {
    if (!storageAvailable) {
      return Array.isArray(memoryFallback) ? memoryFallback : [];
    }
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      storageAvailable = false;
      return Array.isArray(memoryFallback) ? memoryFallback : [];
    }
  }

  function saveItems(items) {
    memoryFallback = items.slice();
    if (!storageAvailable) return false;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
      return true;
    } catch (err) {
      storageAvailable = false;
      return false;
    }
  }

  function render(extraStatus) {
    const listEl = document.getElementById("shopList");
    const subEl = document.getElementById("shopCountSub");
    const clearBtn = document.getElementById("shopClearBtn");
    const statusEl = document.getElementById("shopStatus");
    if (!listEl) return;

    const items = loadItems();
    const remaining = items.filter((x) => !x.done).length;
    const doneCount = items.filter((x) => x.done).length;

    if (subEl) {
      subEl.textContent = remaining === 1 ? "1 mangler" : `${remaining} mangler`;
    }
    if (clearBtn) {
      clearBtn.disabled = doneCount === 0;
    }
    if (statusEl) {
      if (extraStatus) {
        statusEl.textContent = extraStatus;
      } else if (!storageAvailable) {
        statusEl.textContent = "Kun midlertidigt (ingen lagring i browser)";
      } else if (items.length) {
        statusEl.textContent = `Gemt (${items.length} varer)`;
      } else {
        statusEl.textContent = "Klar · Gemmes lokalt";
      }
    }

    if (!items.length) {
      listEl.innerHTML = `<div class="shop-empty">Ingen varer endnu — skriv en vare herover.</div>`;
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

  window.samlAddShopItem = function (ev) {
    if (ev && ev.preventDefault) ev.preventDefault();
    if (ev && ev.stopPropagation) ev.stopPropagation();

    const input = document.getElementById("shopInput");
    if (!input) return;
    const text = (input.value || "").trim();
    if (!text) return;

    const items = loadItems();
    items.unshift({
      id: String(Date.now()) + "_" + Math.random().toString(36).slice(2, 7),
      text,
      done: false
    });

    const ok = saveItems(items);
    input.value = "";
    input.focus();
    render(ok ? `Gemt: "${text}"` : `Tilføjet uden lagring: "${text}"`);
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

  checkStorage();
  render();
})();
