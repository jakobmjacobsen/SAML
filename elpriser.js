(function () {
  const STORAGE_KEY = "saml_n1_rates_v2";

  const DEFAULT_RATES_EXCL_VAT = {
    elafgift: 0.008, // 0,8 øre/kWh ekskl. moms
    energinet: 0.132,
    supplierMarkup: 0.0,
    summer: {
      low: 0.1098,
      high: 0.1647,
      peak: 0.4283
    },
    winter: {
      low: 0.1098,
      high: 0.3295,
      peak: 0.9884
    }
  };

  let currentRates = loadRates();
  let cachedRawPrices = { today: [], tomorrow: [] };
  let ratesPanelOpen = false;
  let detailsOpen = false;

  function loadRates() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (!saved) return JSON.parse(JSON.stringify(DEFAULT_RATES_EXCL_VAT));
      const parsed = JSON.parse(saved);
      return {
        ...DEFAULT_RATES_EXCL_VAT,
        ...parsed,
        summer: { ...DEFAULT_RATES_EXCL_VAT.summer, ...(parsed.summer || {}) },
        winter: { ...DEFAULT_RATES_EXCL_VAT.winter, ...(parsed.winter || {}) }
      };
    } catch (e) {
      return JSON.parse(JSON.stringify(DEFAULT_RATES_EXCL_VAT));
    }
  }

  function saveRates(rates) {
    currentRates = rates;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(rates));
    } catch (e) {
      console.warn("Kunne ikke gemme satser i localStorage:", e);
    }
  }

  function parseDanishNumber(val, fallback) {
    if (typeof val === "number") return isFinite(val) ? val : fallback;
    const cleaned = String(val || "").trim().replace(/\s+/g, "").replace(",", ".");
    if (cleaned === "") return fallback;
    const num = parseFloat(cleaned);
    return isFinite(num) && num >= 0 ? num : fallback;
  }

  function formatDanishNumber(num, decimals = 4) {
    return Number(num).toFixed(decimals).replace(".", ",");
  }

  function isSummerMonth(dateObj) {
    const m = dateObj.getMonth() + 1;
    return m >= 4 && m <= 9; // apr-sep
  }

  function getN1TariffExclVat(dateObj, rates) {
    const hour = dateObj.getHours();
    const season = isSummerMonth(dateObj) ? rates.summer : rates.winter;

    if (hour >= 0 && hour < 6) return season.low;
    if (hour >= 17 && hour < 21) return season.peak;
    return season.high; // 06-17, 21-24
  }

  function calculateTotalInclVat(spotExclVat, dateObj, rates) {
    const n1 = getN1TariffExclVat(dateObj, rates);
    const subtotalExclVat =
      spotExclVat +
      n1 +
      (rates.elafgift || 0) +
      (rates.energinet || 0) +
      (rates.supplierMarkup || 0);

    return subtotalExclVat * 1.25;
  }

  function formatDatePath(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, "0");
    const d = String(dateObj.getDate()).padStart(2, "0");
    return `${y}/${m}-${d}_DK1.json`;
  }

  async function fetchDaySpotPrices(dateObj) {
    const url = `https://www.elprisenligenu.dk/api/v1/prices/${formatDatePath(dateObj)}`;
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) return [];
      const data = await res.json();
      if (!Array.isArray(data)) return [];
      return data.map((item) => ({
        timeStart: new Date(item.time_start),
        spotDkk: Number(item.DKK_per_kWh) || 0
      }));
    } catch (e) {
      return [];
    }
  }

  async function loadAllPrices() {
    const now = new Date();
    const tomorrow = new Date(now);
    tomorrow.setDate(now.getDate() + 1);

    const [todayRaw, tomorrowRaw] = await Promise.all([
      fetchDaySpotPrices(now),
      fetchDaySpotPrices(tomorrow)
    ]);

    cachedRawPrices = { today: todayRaw, tomorrow: tomorrowRaw };
    renderAll();
  }

  function buildProcessedHours(rawList) {
    return rawList.map((entry) => {
      const total = calculateTotalInclVat(entry.spotDkk, entry.timeStart, currentRates);
      return {
        hour: entry.timeStart.getHours(),
        timeStart: entry.timeStart,
        spotDkk: entry.spotDkk,
        totalDkk: total
      };
    });
  }

  function getPriceTier(price, minPrice, maxPrice) {
    const span = maxPrice - minPrice;
    if (span < 0.05) return "cheap";
    const ratio = (price - minPrice) / span;
    if (ratio <= 0.33) return "cheap";
    if (ratio <= 0.66) return "mid";
    return "high";
  }

  function groupHourRanges(hoursList) {
    if (!hoursList.length) return "—";
    const sorted = [...hoursList].sort((a, b) => a - b);
    const ranges = [];
    let start = sorted[0];
    let prev = sorted[0];

    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i] === prev + 1) {
        prev = sorted[i];
      } else {
        ranges.push(`${String(start).padStart(2, "0")}–${String(prev + 1).padStart(2, "0")}`);
        start = sorted[i];
        prev = sorted[i];
      }
    }
    ranges.push(`${String(start).padStart(2, "0")}–${String(prev + 1).padStart(2, "0")}`);
    return ranges.join(", ");
  }

  function renderRatesPanel(container) {
    if (!container) return;

    container.innerHTML = `
      <div class="rates-box">
        <button type="button" id="samlToggleRatesBtn" class="rates-toggle-btn">
          <span>Satser (kr./kWh ekskl. moms)</span>
          <span id="samlRatesChevron">${ratesPanelOpen ? "Skjul ▲" : "Ret satser ▼"}</span>
        </button>

        <div id="samlRatesBody" class="rates-panel${ratesPanelOpen ? " is-open" : ""}">
          <div class="rates-title">Opdater satser</div>

          <div class="rate-field">
            <label for="rateElafgift">Elafgift (ekskl. moms · standard 0,008)</label>
            <input id="rateElafgift" class="rate-input" type="text" inputmode="decimal" value="${formatDanishNumber(currentRates.elafgift, 4)}" />
          </div>

          <div class="rates-group">
            <div class="rates-group-title">N1 SOMMER (apr–sep)</div>
            <div class="rates-grid">
              <div class="rate-field">
                <label for="rateSummerLow">Lav (00–06)</label>
                <input id="rateSummerLow" class="rate-input" type="text" inputmode="decimal" value="${formatDanishNumber(currentRates.summer.low, 4)}" />
              </div>
              <div class="rate-field">
                <label for="rateSummerHigh">Høj (06–17, 21–24)</label>
                <input id="rateSummerHigh" class="rate-input" type="text" inputmode="decimal" value="${formatDanishNumber(currentRates.summer.high, 4)}" />
              </div>
              <div class="rate-field">
                <label for="rateSummerPeak">Spids (17–21)</label>
                <input id="rateSummerPeak" class="rate-input" type="text" inputmode="decimal" value="${formatDanishNumber(currentRates.summer.peak, 4)}" />
              </div>
            </div>
          </div>

          <div class="rates-group">
            <div class="rates-group-title">N1 VINTER (okt–mar)</div>
            <div class="rates-grid">
              <div class="rate-field">
                <label for="rateWinterLow">Lav (00–06)</label>
                <input id="rateWinterLow" class="rate-input" type="text" inputmode="decimal" value="${formatDanishNumber(currentRates.winter.low, 4)}" />
              </div>
              <div class="rate-field">
                <label for="rateWinterHigh">Høj (06–17, 21–24)</label>
                <input id="rateWinterHigh" class="rate-input" type="text" inputmode="decimal" value="${formatDanishNumber(currentRates.winter.high, 4)}" />
              </div>
              <div class="rate-field">
                <label for="rateWinterPeak">Spids (17–21)</label>
                <input id="rateWinterPeak" class="rate-input" type="text" inputmode="decimal" value="${formatDanishNumber(currentRates.winter.peak, 4)}" />
              </div>
            </div>
          </div>

          <div class="rates-actions">
            <button type="button" id="samlSaveRatesBtn" class="rates-save-btn">Opdater nettarif og afgift</button>
            <span id="samlRatesStatus" class="rates-msg"></span>
          </div>
        </div>
      </div>
    `;

    const toggleBtn = document.getElementById("samlToggleRatesBtn");
    const bodyEl = document.getElementById("samlRatesBody");
    const chevronEl = document.getElementById("samlRatesChevron");

    if (toggleBtn && bodyEl && chevronEl) {
      toggleBtn.addEventListener("click", function () {
        ratesPanelOpen = !ratesPanelOpen;
        bodyEl.classList.toggle("is-open", ratesPanelOpen);
        chevronEl.textContent = ratesPanelOpen ? "Skjul ▲" : "Ret satser ▼";
      });
    }

    const saveBtn = document.getElementById("samlSaveRatesBtn");
    if (saveBtn) {
      saveBtn.addEventListener("click", function () {
        ratesPanelOpen = true;
        detailsOpen = true;
        const updatedRates = {
          ...currentRates,
          elafgift: parseDanishNumber(document.getElementById("rateElafgift")?.value, DEFAULT_RATES_EXCL_VAT.elafgift),
          summer: {
            low: parseDanishNumber(document.getElementById("rateSummerLow")?.value, DEFAULT_RATES_EXCL_VAT.summer.low),
            high: parseDanishNumber(document.getElementById("rateSummerHigh")?.value, DEFAULT_RATES_EXCL_VAT.summer.high),
            peak: parseDanishNumber(document.getElementById("rateSummerPeak")?.value, DEFAULT_RATES_EXCL_VAT.summer.peak)
          },
          winter: {
            low: parseDanishNumber(document.getElementById("rateWinterLow")?.value, DEFAULT_RATES_EXCL_VAT.winter.low),
            high: parseDanishNumber(document.getElementById("rateWinterHigh")?.value, DEFAULT_RATES_EXCL_VAT.winter.high),
            peak: parseDanishNumber(document.getElementById("rateWinterPeak")?.value, DEFAULT_RATES_EXCL_VAT.winter.peak)
          }
        };

        saveRates(updatedRates);
        renderAll();

        const statusEl = document.getElementById("samlRatesStatus");
        if (statusEl) {
          statusEl.textContent = "Satser gemt og priser opdateret";
          setTimeout(() => {
            const el = document.getElementById("samlRatesStatus");
            if (el) el.textContent = "";
          }, 3000);
        }
      });
    }
  }

  function renderAll() {
    const moduleEl = document.getElementById("powerModule");
    if (moduleEl) {
      moduleEl.classList.toggle("is-open", detailsOpen);
    }

    const todayHours = buildProcessedHours(cachedRawPrices.today);
    const nowHour = new Date().getHours();
    const currentHourObj = todayHours.find((h) => h.hour === nowHour);

    const nowPriceEl = document.getElementById("powerNowPrice");
    if (nowPriceEl && currentHourObj) {
      nowPriceEl.textContent = `${formatDanishNumber(currentHourObj.totalDkk, 2)} kr.`;
      const tier = getPriceTier(
        currentHourObj.totalDkk,
        Math.min(...todayHours.map((h) => h.totalDkk)),
        Math.max(...todayHours.map((h) => h.totalDkk))
      );
      nowPriceEl.classList.remove("price-cheap", "price-mid", "price-high");
      nowPriceEl.classList.add(tier === "cheap" ? "price-cheap" : tier === "mid" ? "price-mid" : "price-high");
    }

    const summaryEl = document.getElementById("powerSummary");
    const detailsEl = document.getElementById("powerDetails");

    if (todayHours.length > 0) {
      const prices = todayHours.map((h) => h.totalDkk);
      const minP = Math.min(...prices);
      const maxP = Math.max(...prices);

      const lowH = [];
      const midH = [];
      const highH = [];

      todayHours.forEach((h) => {
        const tier = getPriceTier(h.totalDkk, minP, maxP);
        if (tier === "cheap") lowH.push(h.hour);
        else if (tier === "mid") midH.push(h.hour);
        else highH.push(h.hour);
      });

      if (summaryEl) {
        summaryEl.innerHTML = `
          <div class="summary-grid">
            <div class="stat-card cheap-card">
              <div class="stat-label">Billigst</div>
              <div class="stat-slots">${groupHourRanges(lowH)}</div>
            </div>
            <div class="stat-card mid-card">
              <div class="stat-label">Mellem</div>
              <div class="stat-slots">${groupHourRanges(midH)}</div>
            </div>
            <div class="stat-card exp-card">
              <div class="stat-label">Høj</div>
              <div class="stat-slots">${groupHourRanges(highH)}</div>
            </div>
          </div>
          <div class="expand-bar">
            <span>Døgnets timepriser &amp; satser</span>
            <button type="button" id="powerInnerToggleBtn" class="toggle-btn">${detailsOpen ? "Skjul" : "Vis"}</button>
          </div>
        `;
      }

      if (detailsEl) {
        const cardsHtml = todayHours
          .map((h) => {
            const tier = getPriceTier(h.totalDkk, minP, maxP);
            const isPast = h.hour < nowHour;
            const isNow = h.hour === nowHour;
            const tierClass = tier === "cheap" ? "tier-cheap" : tier === "mid" ? "tier-mid" : "tier-high";

            return `
              <div class="hour-item ${tierClass}${isPast ? " is-past" : ""}${isNow ? " is-now" : ""}">
                <span>${String(h.hour).padStart(2, "0")}:00${isNow ? " (Nu)" : ""}</span>
                <strong>${formatDanishNumber(h.totalDkk, 2)} kr.</strong>
              </div>
            `;
          })
          .join("");

        detailsEl.innerHTML = `
          <div class="hours-list">
            ${cardsHtml}
          </div>
          <div id="samlRatesContainer"></div>
        `;

        renderRatesPanel(document.getElementById("samlRatesContainer"));
      }
    } else if (detailsEl) {
      detailsEl.innerHTML = `<div id="samlRatesContainer"></div>`;
      renderRatesPanel(document.getElementById("samlRatesContainer"));
    }

    const headerBtn = document.getElementById("powerDetailsBtn");
    const innerBtn = document.getElementById("powerInnerToggleBtn");

    function toggleDetails() {
      detailsOpen = !detailsOpen;
      renderAll();
    }

    if (headerBtn) headerBtn.onclick = toggleDetails;
    if (innerBtn) innerBtn.onclick = toggleDetails;
  }

  document.addEventListener("DOMContentLoaded", () => {
    loadAllPrices();
  });

  window.samlReloadPowerPrices = loadAllPrices;
})();
