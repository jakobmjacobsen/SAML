(function () {
  let lastHourKey = null;
  let timerStarted = false;
  let visibilityBound = false;
  let ratesOpen = false;
  let lastCalcSummary = null;

  const STORAGE_KEY = "saml_elpriser_rates_v1";

  const DEFAULT_RATES_EXCL_VAT = {
    elafgift: 0.008,
    energinet: 0.115,
    vindstoedSpotFee: 0.0,
    n1: {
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
    },
    vatMultiplier: 1.25
  };

  function cloneDefaultRates() {
    return JSON.parse(JSON.stringify(DEFAULT_RATES_EXCL_VAT));
  }

  function loadRates() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return cloneDefaultRates();
      const parsed = JSON.parse(raw);
      const base = cloneDefaultRates();
      return {
        elafgift: typeof parsed.elafgift === "number" && !isNaN(parsed.elafgift) ? parsed.elafgift : base.elafgift,
        energinet: typeof parsed.energinet === "number" && !isNaN(parsed.energinet) ? parsed.energinet : base.energinet,
        vindstoedSpotFee: typeof parsed.vindstoedSpotFee === "number" && !isNaN(parsed.vindstoedSpotFee) ? parsed.vindstoedSpotFee : base.vindstoedSpotFee,
        n1: {
          summer: {
            low: typeof parsed.n1?.summer?.low === "number" && !isNaN(parsed.n1.summer.low) ? parsed.n1.summer.low : base.n1.summer.low,
            high: typeof parsed.n1?.summer?.high === "number" && !isNaN(parsed.n1.summer.high) ? parsed.n1.summer.high : base.n1.summer.high,
            peak: typeof parsed.n1?.summer?.peak === "number" && !isNaN(parsed.n1.summer.peak) ? parsed.n1.summer.peak : base.n1.summer.peak
          },
          winter: {
            low: typeof parsed.n1?.winter?.low === "number" && !isNaN(parsed.n1.winter.low) ? parsed.n1.winter.low : base.n1.winter.low,
            high: typeof parsed.n1?.winter?.high === "number" && !isNaN(parsed.n1.winter.high) ? parsed.n1.winter.high : base.n1.winter.high,
            peak: typeof parsed.n1?.winter?.peak === "number" && !isNaN(parsed.n1.winter.peak) ? parsed.n1.winter.peak : base.n1.winter.peak
          }
        },
        vatMultiplier: 1.25
      };
    } catch {
      return cloneDefaultRates();
    }
  }

  let activeRates = loadRates();

  function saveRates(nextRates) {
    activeRates = nextRates;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(activeRates));
    } catch {
      // Ignorer hvis localStorage ikke er tilgængelig
    }
  }

  function fmtKr(v) {
    return Number(v).toFixed(2).replace(".", ",") + " kr.";
  }

  function fmtRateKr(v) {
    return Number(v).toFixed(4).replace(".", ",") + " kr.";
  }

  function fmtTime(d) {
    return d.toLocaleTimeString("da-DK", { hour: "2-digit", minute: "2-digit" });
  }

  function isWinterSeason(dateObj) {
    const m = dateObj.getMonth();
    return m >= 9 || m <= 2;
  }

  function getN1PeriodInfo(dateObj) {
    const h = dateObj.getHours();
    const isWinter = isWinterSeason(dateObj);
    const season = isWinter ? activeRates.n1.winter : activeRates.n1.summer;
    const seasonName = isWinter ? "Vinter" : "Sommer";
    if (h >= 0 && h < 6) {
      return { rate: season.low, label: `N1 ${seasonName} Lav (00–06)` };
    }
    if (h >= 17 && h < 21) {
      return { rate: season.peak, label: `N1 ${seasonName} Spids (17–21)` };
    }
    return { rate: season.high, label: `N1 ${seasonName} Høj` };
  }

  function calculateConsumerBreakdown(spot, dateObj = new Date()) {
    const spotNum = Number(spot);
    const elafgift = Number(activeRates.elafgift);
    const energinet = Number(activeRates.energinet);
    const vindstoed = Number(activeRates.vindstoedSpotFee);
    const n1Info = getN1PeriodInfo(dateObj);
    const n1Tariff = Number(n1Info.rate);
    const exclVat = spotNum + elafgift + energinet + vindstoed + n1Tariff;
    const inclVat = exclVat * activeRates.vatMultiplier;

    return {
      dateObj,
      spot: spotNum,
      elafgift,
      energinet,
      vindstoed,
      n1Tariff,
      n1Label: n1Info.label,
      exclVat,
      inclVat
    };
  }

  function toConsumer(spot, dateObj = new Date()) {
    return calculateConsumerBreakdown(spot, dateObj).inclVat;
  }

  function buildBreakdownHtml() {
    if (!lastCalcSummary) {
      return `<div style="color:rgba(235,242,255,0.68);">Beregningen vises, så snart priserne er indlæst.</div>`;
    }

    const c = lastCalcSummary;
    const rows = [
      ["Spotpris (DK1)", fmtRateKr(c.spot)],
      [c.n1Label, fmtRateKr(c.n1Tariff)],
      ["Elafgift", fmtRateKr(c.elafgift)],
      ["Energinet", fmtRateKr(c.energinet)]
    ];

    if (c.vindstoed !== 0) {
      rows.push(["Spot-tillæg", fmtRateKr(c.vindstoed)]);
    }

    const linesHtml = rows
      .map(
        ([lbl, val]) => `
        <div style="display:flex;justify-content:space-between;gap:10px;">
          <span style="color:rgba(235,242,255,0.76);">${lbl}</span>
          <span style="font-weight:600;color:#eef4ff;">${val}</span>
        </div>`
      )
      .join("");

    return `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
        <span style="font-weight:700;color:#00f5d4;">Aktuel beregning (${fmtTime(c.dateObj)})</span>
        <span style="font-size:11px;color:rgba(235,242,255,0.65);">kr./kWh</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:5px;">
        ${linesHtml}
        <div style="border-top:1px dashed rgba(255,255,255,0.16);margin-top:4px;padding-top:6px;display:flex;justify-content:space-between;gap:10px;">
          <span style="color:rgba(235,242,255,0.8);">Samlet ekskl. moms</span>
          <span style="font-weight:700;color:#eef4ff;">${fmtRateKr(c.exclVat)}</span>
        </div>
        <div style="display:flex;justify-content:space-between;gap:10px;">
          <span style="color:rgba(235,242,255,0.8);">+ 25 % moms (× 1,25)</span>
          <span style="font-weight:800;color:#00f5d4;font-size:13px;">${fmtKr(c.inclVat)}</span>
        </div>
      </div>
    `;
  }

  function ensureCalcModal() {
    let backdrop = document.getElementById("samlCalcModalBackdrop");
    if (backdrop) return backdrop;

    backdrop = document.createElement("div");
    backdrop.id = "samlCalcModalBackdrop";
    backdrop.style.cssText =
      "display:none;position:fixed;inset:0;z-index:9999;background:rgba(3,6,14,0.78);backdrop-filter:blur(4px);align-items:center;justify-content:center;padding:16px;";

    backdrop.innerHTML = `
      <div id="samlCalcModalDialog" role="dialog" aria-modal="true" aria-labelledby="samlCalcModalTitle" style="width:100%;max-width:360px;border-radius:16px;border:1px solid rgba(0,245,212,0.34);background:rgba(12,17,32,0.97);box-shadow:0 16px 40px rgba(0,0,0,0.65),0 0 20px rgba(0,245,212,0.12);padding:16px;color:#f3f7ff;font-size:12.5px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;">
          <h3 id="samlCalcModalTitle" style="margin:0;font-size:14px;font-weight:700;color:#eef4ff;">Elpris-beregning lige nu</h3>
          <button type="button" id="samlCloseCalcModalBtn" aria-label="Luk vindue" style="appearance:none;border:1px solid rgba(255,255,255,0.18);background:rgba(255,255,255,0.06);color:#eef4ff;border-radius:8px;padding:4px 9px;font-size:12px;font-weight:700;cursor:pointer;">Luk</button>
        </div>
        <div id="samlCalcModalBody" style="padding:10px;border-radius:12px;background:rgba(5,8,18,0.65);border:1px solid rgba(0,245,212,0.18);"></div>
      </div>
    `;

    backdrop.addEventListener("click", (ev) => {
      if (ev.target === backdrop) {
        closeCalcModal();
      }
    });

    document.body.appendChild(backdrop);

    document.getElementById("samlCloseCalcModalBtn")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      closeCalcModal();
    });

    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        closeCalcModal();
      }
    });

    return backdrop;
  }

  function openCalcModal(ev) {
    if (ev && ev.stopPropagation) ev.stopPropagation();
    const backdrop = ensureCalcModal();
    const body = document.getElementById("samlCalcModalBody");
    if (body) {
      body.innerHTML = buildBreakdownHtml();
    }
    backdrop.style.display = "flex";
  }

  function closeCalcModal() {
    const backdrop = document.getElementById("samlCalcModalBackdrop");
    if (backdrop) {
      backdrop.style.display = "none";
    }
  }

  function removeTopDk1Badge() {
    try {
      const headerPrice = document.getElementById("elHeaderPrice");
      const moduleCard = headerPrice?.closest(".module") || headerPrice?.parentElement?.parentElement || document.body;
      const nodes = moduleCard.querySelectorAll("span, div, small, strong, badge, button, a");
      for (const el of nodes) {
        if (el.id === "samlOpenCalcBtn" || el.id === "elHeaderPrice") continue;
        if (el.children.length === 0 && el.textContent && el.textContent.trim().toUpperCase() === "DK1") {
          el.remove();
        }
      }
    } catch {
      // Ignorer fejl i oprydning
    }
  }

  function findTopHeaderOpenButton() {
    try {
      const headerPrice = document.getElementById("elHeaderPrice");
      const moduleCard = headerPrice?.closest(".module");
      const topHeader = moduleCard?.querySelector(".module-header");
      if (topHeader) {
        const btns = Array.from(topHeader.querySelectorAll("button")).filter((b) => b.id !== "samlOpenCalcBtn");
        const found = btns.find((b) => /^(åbn|luk)/i.test((b.textContent || "").trim()));
        if (found) return found;
      }

      const allBtns = Array.from(document.querySelectorAll("button")).filter(
        (b) => b.id !== "samlOpenCalcBtn" && b.id !== "openBtn"
      );
      return allBtns.find((b) => /^(åbn|luk)/i.test((b.textContent || "").trim())) || null;
    } catch {
      return null;
    }
  }

  function syncButtonStyleToOpen(btn, openBtn) {
    btn.className = openBtn.className || "";
    const cs = window.getComputedStyle(openBtn);
    btn.style.cssText = [
      `appearance:${cs.appearance || "none"}`,
      `-webkit-appearance:${cs.webkitAppearance || "none"}`,
      `font-family:${cs.fontFamily}`,
      `font-size:${cs.fontSize}`,
      `font-weight:${cs.fontWeight}`,
      `letter-spacing:${cs.letterSpacing}`,
      `line-height:${cs.lineHeight}`,
      `color:${cs.color}`,
      `background:${cs.background}`,
      `border:${cs.border}`,
      `border-radius:${cs.borderRadius}`,
      `padding:${cs.padding}`,
      `box-shadow:${cs.boxShadow}`,
      `cursor:pointer`,
      `margin-right:6px`,
      `white-space:nowrap`,
      `flex-shrink:0`
    ].join(";");
  }

  function ensureCalcButtonInHeader() {
    try {
      removeTopDk1Badge();
      const openBtn = findTopHeaderOpenButton();
      if (!openBtn || !openBtn.parentElement) return;

      let btn = document.getElementById("samlOpenCalcBtn");
      if (!btn) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.id = "samlOpenCalcBtn";
        btn.textContent = "Beregning";
        btn.title = "Se hvordan elprisen beregnes";
        btn.addEventListener("click", openCalcModal);
      }

      if (btn.parentElement !== openBtn.parentElement || btn.nextElementSibling !== openBtn) {
        openBtn.parentElement.insertBefore(btn, openBtn);
      }

      syncButtonStyleToOpen(btn, openBtn);
    } catch {
      // Ignorer fejl ved knap-placering
    }
  }

  function applyRatesCollapseState() {
    const body = document.getElementById("samlRateBody");
    const btn = document.getElementById("samlToggleRatesBtn");
    if (body) {
      body.style.display = ratesOpen ? "block" : "none";
    }
    if (btn) {
      btn.textContent = ratesOpen ? "Skjul ▴" : "Ret satser ▾";
    }
  }

  function setRateFeedback(msg, isError = false) {
    const el = document.getElementById("samlRateFeedback");
    if (!el) return;
    el.textContent = msg;
    el.style.color = isError ? "#ff8fa3" : "#00f5d4";
  }

  function normalizeTariffKr(rawVal) {
    const num = Number(rawVal);
    if (isNaN(num)) return null;
    const kr = Math.abs(num) > 5 ? num / 100 : num;
    return Number(kr.toFixed(4));
  }

  function pickWindowRate(hourPrices, hourIndices, fallbackVal) {
    const vals = hourIndices
      .map((h) => hourPrices[h])
      .filter((v) => typeof v === "number" && !isNaN(v));
    if (!vals.length) return fallbackVal;
    return vals[0];
  }

  function formatValidFromDate(rawValidFrom) {
    if (!rawValidFrom) return "aktuel periode";
    const dt = new Date(rawValidFrom);
    if (isNaN(dt.getTime())) return String(rawValidFrom).slice(0, 10);
    return dt.toLocaleDateString("da-DK", { day: "2-digit", month: "2-digit", year: "numeric" });
  }

  async function fetchCurrentN1RatesFromEds() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    const isoToday = `${y}-${m}-${d}T00:00`;

    const filterObj = {
      ChargeOwner: ["N1 A/S"],
      ChargeTypeDescription: ["Nettarif C"]
    };

    const url =
      `https://api.energidataservice.dk/dataset/DatahubPricelist` +
      `?start=${encodeURIComponent(isoToday)}` +
      `&filter=${encodeURIComponent(JSON.stringify(filterObj))}` +
      `&sort=${encodeURIComponent("ValidFrom DESC")}` +
      `&limit=20`;

    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) {
      throw new Error("Kunne ikke kontakte Energi Data Service lige nu.");
    }

    const data = await res.json();
    const records = Array.isArray(data?.records) ? data.records : [];
    if (!records.length) {
      throw new Error("Ingen aktuelle N1-tariffer fundet for i dag.");
    }

    const rec = records[0];
    const hourPrices = Array.from({ length: 24 }, (_, idx) => normalizeTariffKr(rec[`Price${idx + 1}`]));

    if (hourPrices.some((v) => v === null)) {
      throw new Error("Timepriserne fra N1 var ufuldstændige.");
    }

    const isWinter = isWinterSeason(now);
    const next = cloneDefaultRates();
    next.elafgift = readNum("rateElafgift", activeRates.elafgift);

    const targetSeason = isWinter ? next.n1.winter : next.n1.summer;
    targetSeason.low = pickWindowRate(hourPrices, [0, 1, 2, 3, 4, 5], targetSeason.low);
    targetSeason.high = pickWindowRate(hourPrices, [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 21, 22, 23], targetSeason.high);
    targetSeason.peak = pickWindowRate(hourPrices, [17, 18, 19, 20], targetSeason.peak);

    return {
      rates: next,
      seasonName: isWinter ? "vinter" : "sommer",
      validFromText: formatValidFromDate(rec.ValidFrom)
    };
  }

  function ensureRateControls() {
    try {
      if (document.getElementById("samlRatePanel")) {
        applyRatesCollapseState();
        return;
      }

      const host =
        document.getElementById("panel") ||
        document.getElementById("powerBox") ||
        document.getElementById("hoursList")?.parentElement ||
        document.body;

      const panel = document.createElement("div");
      panel.id = "samlRatePanel";
      panel.style.cssText =
        "margin-top:14px;padding:12px;border-radius:14px;border:1px solid rgba(0,245,212,0.22);background:rgba(12,17,32,0.72);box-shadow:inset 0 0 14px rgba(0,245,212,0.06);font-size:12px;";

      const seasonBoxStyle =
        "padding:10px;border-radius:12px;background:rgba(255,255,255,0.025);border:1px solid rgba(255,255,255,0.08);display:flex;flex-direction:column;gap:8px;";
      const seasonTitleStyle =
        "font-size:11px;font-weight:800;letter-spacing:0.03em;text-transform:uppercase;color:#00f5d4;";
      const threeColsStyle =
        "display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;";
      const fieldStyle =
        "display:flex;flex-direction:column;gap:4px;min-width:0;";
      const labelTextStyle =
        "font-size:10.5px;line-height:1.2;color:rgba(235,242,255,0.76);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
      const inputStyle =
        "width:100%;min-width:0;box-sizing:border-box;padding:5px 6px;border-radius:7px;border:1px solid rgba(0,245,212,0.26);background:rgba(5,8,18,0.85);color:#f3f7ff;font-size:12px;font-weight:600;outline:none;";
      const btnStyle =
        "appearance:none;border:1px solid rgba(0,245,212,0.42);background:rgba(0,245,212,0.14);color:#00f5d4;padding:6px 11px;border-radius:9px;font-size:12px;font-weight:700;cursor:pointer;";
      const secondaryBtnStyle =
        "appearance:none;border:1px solid rgba(255,255,255,0.18);background:rgba(255,255,255,0.06);color:#eef4ff;padding:6px 10px;border-radius:9px;font-size:12px;font-weight:700;cursor:pointer;";
      const toggleBtnStyle =
        "appearance:none;border:1px solid rgba(0,245,212,0.34);background:rgba(0,245,212,0.09);color:#00f5d4;padding:5px 10px;border-radius:9px;font-size:11.5px;font-weight:700;cursor:pointer;";

      panel.innerHTML = `
        <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;">
          <span style="font-weight:700;color:#eef4ff;">Satser (kr./kWh ekskl. moms · +25 % moms)</span>
          <button type="button" id="samlToggleRatesBtn" style="${toggleBtnStyle}">Ret satser ▾</button>
        </div>

        <div id="samlRateBody" style="display:none;margin-top:10px;">
          <div style="padding:9px 10px;border-radius:12px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);margin-bottom:10px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
            <div style="display:flex;flex-direction:column;gap:2px;">
              <span style="font-size:12px;font-weight:700;color:#eef4ff;">Elafgift</span>
              <span style="font-size:10.5px;color:rgba(235,242,255,0.68);">Statslig afgift pr. kWh (ekskl. moms)</span>
            </div>
            <div style="width:135px;max-width:100%;">
              <input id="rateElafgift" type="number" step="0.0001" style="${inputStyle}" />
            </div>
          </div>

          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:10px;">
            <div style="${seasonBoxStyle}">
              <div style="${seasonTitleStyle}">N1 Sommer</div>
              <div style="${threeColsStyle}">
                <label style="${fieldStyle}">
                  <span style="${labelTextStyle}">Lav (00–06)</span>
                  <input id="rateSumLow" type="number" step="0.0001" style="${inputStyle}" />
                </label>
                <label style="${fieldStyle}">
                  <span style="${labelTextStyle}">Høj</span>
                  <input id="rateSumHigh" type="number" step="0.0001" style="${inputStyle}" />
                </label>
                <label style="${fieldStyle}">
                  <span style="${labelTextStyle}">Spids (17–21)</span>
                  <input id="rateSumPeak" type="number" step="0.0001" style="${inputStyle}" />
                </label>
              </div>
            </div>

            <div style="${seasonBoxStyle}">
              <div style="${seasonTitleStyle}">N1 Vinter</div>
              <div style="${threeColsStyle}">
                <label style="${fieldStyle}">
                  <span style="${labelTextStyle}">Lav (00–06)</span>
                  <input id="rateWinLow" type="number" step="0.0001" style="${inputStyle}" />
                </label>
                <label style="${fieldStyle}">
                  <span style="${labelTextStyle}">Høj</span>
                  <input id="rateWinHigh" type="number" step="0.0001" style="${inputStyle}" />
                </label>
                <label style="${fieldStyle}">
                  <span style="${labelTextStyle}">Spids (17–21)</span>
                  <input id="rateWinPeak" type="number" step="0.0001" style="${inputStyle}" />
                </label>
              </div>
            </div>
          </div>

          <div id="samlRateFeedback" style="margin-top:8px;font-size:11px;line-height:1.35;color:#00f5d4;"></div>

          <div style="display:flex;flex-wrap:wrap;justify-content:flex-end;gap:6px;margin-top:10px;">
            <button type="button" id="samlFetchRatesBtn" style="${secondaryBtnStyle}">Hent satser</button>
            <button type="button" id="samlResetRatesBtn" style="${secondaryBtnStyle}">Nulstil</button>
            <button type="button" id="samlSaveRatesBtn" style="${btnStyle}">Opdater nettarif og afgift</button>
          </div>
        </div>
      `;

      host.appendChild(panel);
      syncInputsFromRates(activeRates);
      applyRatesCollapseState();

      document.getElementById("samlToggleRatesBtn")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        ratesOpen = !ratesOpen;
        applyRatesCollapseState();
      });

      document.getElementById("samlFetchRatesBtn")?.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        const fetchBtn = document.getElementById("samlFetchRatesBtn");
        if (fetchBtn) {
          fetchBtn.disabled = true;
          fetchBtn.textContent = "Henter...";
        }
        setRateFeedback("Henter aktuelle N1-tariffer fra Energi Data Service...", false);
        try {
          const result = await fetchCurrentN1RatesFromEds();
          saveRates(result.rates);
          syncInputsFromRates(result.rates);
          setRateFeedback(
            `Opdateret N1 (${result.seasonName}, gyldig fra ${result.validFromText}). Tjek evt. elafgift og tryk Opdater nettarif og afgift.`,
            false
          );
          window.samlLoadPrices();
        } catch (err) {
          setRateFeedback(err instanceof Error ? err.message : "Kunne ikke hente satser.", true);
        } finally {
          if (fetchBtn) {
            fetchBtn.disabled = false;
            fetchBtn.textContent = "Hent satser";
          }
        }
      });

      document.getElementById("samlResetRatesBtn")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const reset = cloneDefaultRates();
        saveRates(reset);
        syncInputsFromRates(reset);
        setRateFeedback("Satser nulstillet til standardværdier.", false);
        window.samlLoadPrices();
      });

      document.getElementById("samlSaveRatesBtn")?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const next = cloneDefaultRates();
        next.elafgift = readNum("rateElafgift", activeRates.elafgift);
        next.n1.winter.low = readNum("rateWinLow", activeRates.n1.winter.low);
        next.n1.winter.high = readNum("rateWinHigh", activeRates.n1.winter.high);
        next.n1.winter.peak = readNum("rateWinPeak", activeRates.n1.winter.peak);
        next.n1.summer.low = readNum("rateSumLow", activeRates.n1.summer.low);
        next.n1.summer.high = readNum("rateSumHigh", activeRates.n1.summer.high);
        next.n1.summer.peak = readNum("rate
