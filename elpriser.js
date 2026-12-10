(function () {
  const STORAGE_KEY = "saml_n1_rates_v2";

  const DEFAULT_RATES_EXCL_VAT = {
    elafgift: 0.008, // 0,8 øre/kWh ekskl. moms (2026-sats)
    energinet: 0.132, // Energinet transmission + systemtarif (ca. 13,2 øre/kWh ekskl. moms)
    supplierMarkup: 0.0, // Vindstød via Elforbundet (0 kr./kWh)
    summer: {
      low: 0.1098,  // 00-06
      high: 0.1647, // 06-17 og 21-24
      peak: 0.4283  // 17-21
    },
    winter: {
      low: 0.1098,  // 00-06
      high: 0.3295, // 06-17 og 21-24
      peak: 0.9884  // 17-21
    }
  };

  let currentRates = loadRates();
  let cachedRawPrices = { today: [], tomorrow: [] };
  let ratesPanelOpen = false;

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
    const num = parseFloat(cleaned);
    return isFinite(num) && num >= 0 ? num : fallback;
  }

  function formatDanishNumber(num, decimals = 4) {
    return Number(num).toFixed(decimals).replace(".", ",");
  }

  function isSummerMonth(dateObj) {
    const m = dateObj.getMonth() + 1; // 1-12
    return m >= 4 && m <= 9; // apr-sep
  }

  function getN1TariffExclVat(dateObj, rates) {
    const hour = dateObj.getHours();
    const season = isSummerMonth(dateObj) ? rates.summer : rates.winter;

    if (hour >= 0 && hour < 6) {
      return season.low;
    }
    if (hour >= 17 && hour < 21) {
      return season.peak;
    }
    return season.high; // 06-17 og 21-24
  }

  function calculateTotalInclVat(spotExclVat, dateObj, rates) {
    const n1 = getN1TariffExclVat(dateObj, rates);
    const subtotalExclVat =
      spotExclVat +
      n1 +
      (rates.elafgift || 0) +
      (rates.energinet || 0) +
      (rates.supplierMarkup || 0);

    return subtotalExclVat * 1.25; // +25 % moms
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
    if (span < 0.05) return "low";
    const ratio = (price - minPrice) / span;
    if (ratio <= 0.33) return "low";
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
      <div class="saml-rates-accordion" style="margin-top: 12px; border: 1px solid rgba(0, 255, 170, 0.25); border-radius: 12px; background: rgba(10, 18, 28, 0.85); overflow: hidden;">
        <button type="button" id="samlToggleRatesBtn" style="width: 100%; display: flex; justify-content: space-between; align-items: center; padding: 10px 14px; background: transparent; border: none; color: #e6f4f1; font-weight: 600; font-size: 0.92rem; cursor: pointer; text-align: left;">
          <span>Satser (kr./kWh ekskl. moms)</span>
          <span id="samlRatesChevron" style="color: #00f5a0; font-size: 0.85rem;">${ratesPanelOpen ? "Skjul ▲" : "Ret satser ▼"}</span>
        </button>

        <div id="samlRatesBody" style="display: ${ratesPanelOpen ? "block" : "none"}; padding: 0 14px 14px 14px; border-top: 1px solid rgba(255,255,255,0.08);">
          <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 12px 0;">
            <button type="button" id="samlSaveRatesBtn" style="padding: 8px 14px; border-radius: 8px; border: 1px solid #00f5a0; background: rgba(0, 245, 160, 0.14); color: #00f5a0; font-weight: 700; cursor: pointer; font-size: 0.9rem;">
              Opdater nettarif og afgift
            </button>
            <span id="samlRatesStatus" style="font-size: 0.82rem; color: #00f5a0;"></span>
          </div>

          <div style="padding: 10px 12px; border-radius: 10px; border: 1px solid rgba(255,255,255,0.1); background: rgba(255,255,255,0.02); margin-bottom: 10px;">
            <div style="font-weight: 700; color: #ffffff; font-size: 0.92rem;">Elafgift</div>
            <div style="font-size: 0.78rem; color: #9fb3c8; margin-bottom: 6px;">Statslig afgift pr. kWh (ekskl. moms)</div>
            <input id="rateElafgift" type="text" inputmode="decimal" value="${formatDanishNumber(currentRates.elafgift, 4)}"
              style="width: 120px; padding: 6px 10px; border-radius: 8px; border: 1px solid rgba(0,245,160,0.4); background: #071019; color: #fff; font-weight: 700; font-size: 0.95rem;" />
          </div>

          <div style="padding: 10px 12px; border-radius: 10px; border: 1px solid rgba(255,255,255,0.1); background: rgba(255,255,255,0.02); margin-bottom: 10px;">
            <div style="font-weight: 700; color: #00f5a0; font-size: 0.88rem; letter-spacing: 0.03em; margin-bottom: 8px;">N1 SOMMER (apr–sep)</div>
            <div style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px;">
              <div>
                <label for="rateSummerLow" style="display: block; font-size: 0.74rem; color: #9fb3c8; margin-bottom: 4px;">Lav (00–06)</label>
                <input id="rateSummerLow" type="text" inputmode="decimal" value="${formatDanishNumber(currentRates.summer.low, 4)}"
                  style="width: 100%; box-sizing: border-box; padding: 6px 8px; border-radius: 8px; border: 1px solid rgba(0,245,160,0.35); background: #071019; color: #fff; font-weight: 700;" />
              </div>
              <div>
                <label for="rateSummerHigh" style="display: block; font-size: 0.74rem; color: #9fb3c8; margin-bottom: 4px;">Høj (06–17, 21–24)</label>
                <input id="rateSummerHigh" type="text" inputmode="decimal" value="${formatDanishNumber(currentRates.summer.high, 4)}"
                  style="width: 100%; box-sizing: border-box; padding: 6px 8px; border-radius: 8px; border: 1px solid rgba(0,245,160,0.35); background: #071019; color: #fff; font-weight: 700;" />
              </div>
              <div>
                <label for="rateSummerPeak" style="display: block; font-size: 0.74rem; color: #9fb3c8; margin-bottom: 4px;">Spids (17–21)</label>
                <input id="rateSummerPeak" type="text" inputmode="decimal" value="${formatDanishNumber(currentRates.summer.peak, 4)}"
                  style="width: 100%; box-sizing: border-box; padding: 6px 8px; border-radius: 8px; border: 1px solid rgba(0,245,160,0.35); background: #071019; color: #fff; font-weight: 700;" />
              </div>
            </div>
          </div>

          <div style="padding: 10px 12px; border-radius: 10px; border: 1px solid rgba(255,255,255,0.1); background: rgba(255,255,255,0.02);">
            <div style="font-weight: 700; color: #00f5a0; font-size: 0.88rem; letter-spacing: 0.03em; margin-bottom: 8px;">N1 VINTER (okt–mar)</div>
            <div style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px;">
              <div>
                <label for="rateWinterLow" style="display: block; font-size: 0.74rem; color: #9fb3c8; margin-bottom: 4px;">Lav (00–06)</label>
                <input id="rateWinterLow" type="text" inputmode="decimal" value="${formatDanishNumber(currentRates.winter.low, 4)}"
                  style="width: 100%; box-sizing: border-box; padding: 6px 8px; border-radius: 8px; border: 1px solid rgba(0,245,160,0.35); background: #071019; color: #fff; font-weight: 700;" />
              </div>
              <div>
                <label for="rateWinterHigh" style="display: block; font-size: 0.74rem; color: #9fb3c8; margin-bottom: 4px;">Høj (06–17, 21–24)</label>
                <input id="rateWinterHigh" type="text" inputmode="decimal" value="${formatDanishNumber(currentRates.winter.high, 4)}"
                  style="width: 100%; box-sizing: border-box; padding: 6px 8px; border-radius: 8px; border: 1px solid rgba(0,245,160,0.35); background: #071019; color: #fff; font-weight: 700;" />
              </div>
              <div>
                <label for="rateWinterPeak" style="display: block; font-size: 0.74rem; color: #9fb3c8; margin-bottom: 4px;">Spids (17–21)</label>
                <input id="rateWinterPeak" type="text" inputmode="decimal" value="${formatDanishNumber(currentRates.winter.peak, 4)}"
                  style="width: 100%; box-sizing: border-box; padding: 6px 8px; border-radius: 8px; border: 1px solid rgba(0,245,160,0.35); background: #071019; color: #fff; font-weight: 700;" />
              </div>
            </div>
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
        bodyEl.style.display = ratesPanelOpen ? "block" : "none";
        chevronEl.textContent = ratesPanelOpen ? "Skjul ▲" : "Ret satser ▼";
      });
    }

    const saveBtn = document.getElementById("samlSaveRatesBtn");
    if (saveBtn) {
      saveBtn.addEventListener("click", function () {
        const updatedRates = {
          ...currentRates,
          elafgift: parseDanishNumber(document.getElementById("rateElafgift")?.value, currentRates.elafgift),
          summer: {
            low: parseDanishNumber(document.getElementById("rateSummerLow")?.value, currentRates.summer.low),
            high: parseDanishNumber(document.getElementById("rateSummerHigh")?.value, currentRates.summer.high),
            peak: parseDanishNumber(document.getElementById("rateSummerPeak")?.value, currentRates.summer.peak)
          },
          winter: {
            low: parseDanishNumber(document.getElementById("rateWinterLow")?.value, currentRates.winter.low),
            high: parseDanishNumber(document.getElementById("rateWinterHigh")?.value, currentRates.winter.high),
            peak: parseDanishNumber(document.getElementById("rateWinterPeak")?.value, currentRates.winter.peak)
          }
        };

        saveRates(updatedRates);
        renderAll();

        const statusEl = document.getElementById("samlRatesStatus");
        if (statusEl) {
          statusEl.textContent = "Satser gemt og priser opdateret ✓";
          setTimeout(() => {
            if (statusEl) statusEl.textContent = "";
          }, 3000);
        }
      });
    }
  }

  function renderAll() {
    const todayHours = buildProcessedHours(cachedRawPrices.today);
    const tomorrowHours = buildProcessedHours(cachedRawPrices.tomorrow);

    const nowHour = new Date().getHours();
    const currentHourObj = todayHours.find((h) => h.hour === nowHour);

    const nowPriceEl = document.getElementById("powerNowPrice");
    if (nowPriceEl && currentHourObj) {
      nowPriceEl.textContent = `${formatDanishNumber(currentHourObj.totalDkk, 2)} kr.`;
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
        if (tier === "low") lowH.push(h.hour);
        else if (tier === "mid") midH.push(h.hour);
        else highH.push(h.hour);
      });

      if (summaryEl) {
        summaryEl.innerHTML = `
          <div style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; margin-top: 8px;">
            <div style="padding: 6px 8px; border-radius: 8px; border: 1px solid rgba(0,245,160,0.4); background: rgba(0,245,160,0.08);">
              <div style="font-size: 0.72rem; color: #00f5a0; font-weight: 700;">Billigst</div>
              <div style="font-size: 0.8rem; color: #fff; font-weight: 600;">${groupHourRanges(lowH)}</div>
            </div>
            <div style="padding: 6px 8px; border-radius: 8px; border: 1px solid rgba(255,209,102,0.4); background: rgba(255,209,102,0.08);">
              <div style="font-size: 0.72rem; color: #ffd166; font-weight: 700;">Mellem</div>
              <div style="font-size: 0.8rem; color: #fff; font-weight: 600;">${groupHourRanges(midH)}</div>
            </div>
            <div style="padding: 6px 8px; border-radius: 8px; border: 1px solid rgba(255,107,107,0.4); background: rgba(255,107,107,0.08);">
              <div style="font-size: 0.72rem; color: #ff6b6b; font-weight: 700;">Høj</div>
              <div style="font-size: 0.8rem; color: #fff; font-weight: 600;">${groupHourRanges(highH)}</div>
            </div>
          </div>
        `;
      }

      if (detailsEl) {
        const cardsHtml = todayHours
          .map((h) => {
            const tier = getPriceTier(h.totalDkk, minP, maxP);
            const isPast = h.hour < nowHour;
            const isNow = h.hour === nowHour;
            const borderColor = isPast
              ? "rgba(255,255,255,0.12)"
              : tier === "low"
              ? "rgba(0,245,160,0.5)"
              : tier === "mid"
              ? "rgba(255,209,102,0.5)"
              : "rgba(255,107,107,0.5)";

            return `
              <div style="padding: 5px 7px; border-radius: 8px; border: 1px solid ${borderColor}; opacity: ${isPast ? "0.45" : "1"}; background: ${isNow ? "rgba(0,245,160,0.14)" : "rgba(255,255,255,0.03)"}; display: flex; justify-content: space-between; font-size: 0.82rem;">
                <span>${String(h.hour).padStart(2, "0")}:00${isNow ? " (Nu)" : ""}</span>
                <strong>${formatDanishNumber(h.totalDkk, 2)} kr.</strong>
              </div>
            `;
          })
          .join("");

        detailsEl.innerHTML = `
          <div style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 5px; margin-top: 8px;">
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
  }

  document.addEventListener("DOMContentLoaded", () => {
    loadAllPrices();
  });

  window.samlReloadPowerPrices = loadAllPrices;
})();
