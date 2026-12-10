(function () {
  let lastHourKey = null;
  let timerStarted = false;
  let visibilityBound = false;
  let ratesOpen = false;
  let lastCalcSummary = null;
  let unsubscribeFirestore = null;
  let unsubscribeAuth = null;
  let firestoreHydratedOnce = false;

  const STORAGE_KEY = "saml_elpriser_rates_v1";
  const SOURCE_MODE_KEY = "saml_elpriser_rate_source_v1";

  // N1-satserne er angivet inkl. 25 % moms (som i N1's prisoversigt, f.eks. 0,3295 kr. for Vinter Høj).
  // Elafgift, energinet og vindstoedSpotFee er angivet ekskl. moms.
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

  function normalizeRates(parsed) {
    const base = cloneDefaultRates();
    if (!parsed || typeof parsed !== "object") return base;
    return {
      elafgift: typeof parsed.elafgift === "number" && !isNaN(parsed.elafgift) ? parsed.elafgift : base.elafgift,
      energinet: typeof parsed.energinet === "number" && !isNaN(parsed.energinet) ? parsed.energinet : base.energinet,
      vindstoedSpotFee:
        typeof parsed.vindstoedSpotFee === "number" && !isNaN(parsed.vindstoedSpotFee)
          ? parsed.vindstoedSpotFee
          : base.vindstoedSpotFee,
      n1: {
        summer: {
          low:
            typeof parsed.n1?.summer?.low === "number" && !isNaN(parsed.n1.summer.low)
              ? parsed.n1.summer.low
              : base.n1.summer.low,
          high:
            typeof parsed.n1?.summer?.high === "number" && !isNaN(parsed.n1.summer.high)
              ? parsed.n1.summer.high
              : base.n1.summer.high,
          peak:
            typeof parsed.n1?.summer?.peak === "number" && !isNaN(parsed.n1.summer.peak)
              ? parsed.n1.summer.peak
              : base.n1.summer.peak
        },
        winter: {
          low:
            typeof parsed.n1?.winter?.low === "number" && !isNaN(parsed.n1.winter.low)
              ? parsed.n1.winter.low
              : base.n1.winter.low,
          high:
            typeof parsed.n1?.winter?.high === "number" && !isNaN(parsed.n1.winter.high)
              ? parsed.n1.winter.high
              : base.n1.winter.high,
          peak:
            typeof parsed.n1?.winter?.peak === "number" && !isNaN(parsed.n1.winter.peak)
              ? parsed.n1.winter.peak
              : base.n1.winter.peak
        }
      },
      vatMultiplier: 1.25
    };
  }

  function loadRateSourceMode() {
    try {
      const m = localStorage.getItem(SOURCE_MODE_KEY);
      return m === "local" ? "local" : "firestore";
    } catch {
      return "firestore";
    }
  }

  let rateSourceMode = loadRateSourceMode();

  function setRateSourceMode(mode) {
    rateSourceMode = mode === "local" ? "local" : "firestore";
    try {
      localStorage.setItem(SOURCE_MODE_KEY, rateSourceMode);
    } catch {}
    syncSourceSelectUi();
  }

  function loadRates() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return cloneDefaultRates();
      return normalizeRates(JSON.parse(raw));
    } catch {
      return cloneDefaultRates();
    }
  }

  let activeRates = loadRates();

  function hasAuthenticatedFirestore() {
    if (!window.samlFirestore || typeof window.samlFirestore.saveSharedPatch !== "function") return false;
    if (window.samlAuth && typeof window.samlAuth.getCurrentUser === "function" && !window.samlAuth.getCurrentUser()) {
      return false;
    }
    return true;
  }

  function syncRatesToFirestore(ratesObj) {
    if (rateSourceMode !== "firestore") return;
    if (!hasAuthenticatedFirestore()) return;
    window.samlFirestore.saveSharedPatch({ elpriserRates: ratesObj }).catch(() => {});
  }

  function saveRates(nextRates, options = {}) {
    activeRates = normalizeRates(nextRates);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(activeRates));
    } catch {
      // Ignorer hvis localStorage ikke er tilgængelig
    }
    if (!options.skipFirestore && rateSourceMode === "firestore") {
      syncRatesToFirestore(activeRates);
    }
  }

  function fmtKr(v) {
    const num = Number(v);
    if (isNaN(num)) return "--";
    return num.toFixed(2).replace(".", ",") + " kr.";
  }

  function fmtRateKr(v) {
    const num = Number(v);
    if (isNaN(num)) return "--";
    return num.toFixed(4).replace(".", ",") + " kr.";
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
    const vat = activeRates.vatMultiplier || 1.25;

    if (h >= 0 && h < 6) {
      const inclRate = Number(season.low);
      return {
        rateInclVat: inclRate,
        rateExclVat: inclRate / vat,
        label: `N1 ${seasonName} Lav (00–06)`
      };
    }
    if (h >= 17 && h < 21) {
      const inclRate = Number(season.peak);
      return {
        rateInclVat: inclRate,
        rateExclVat: inclRate / vat,
        label: `N1 ${seasonName} Spids (17–21)`
      };
    }
    const inclRate = Number(season.high);
    return {
      rateInclVat: inclRate,
      rateExclVat: inclRate / vat,
      label: `N1 ${seasonName} Høj`
    };
  }

  function calculateConsumerBreakdown(spot, dateObj = new Date()) {
    const spotNum = Number(spot);
    const elafgift = Number(activeRates.elafgift);
    const energinet = Number(activeRates.energinet);
    const vindstoed = Number(activeRates.vindstoedSpotFee);
    const n1Info = getN1PeriodInfo(dateObj);
    const n1TariffExclVat = Number(n1Info.rateExclVat);
    const n1TariffInclVat = Number(n1Info.rateInclVat);
    const exclVat = spotNum + elafgift + energinet + vindstoed + n1TariffExclVat;
    const inclVat = exclVat * activeRates.vatMultiplier;

    return {
      dateObj,
      spot: spotNum,
      elafgift,
      energinet,
      vindstoed,
      n1Tariff: n1TariffExclVat,
      n1TariffInclVat,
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
    const headerPrice = document.getElementById("elHeaderPrice");
    const root = headerPrice?.parentElement?.parentElement || headerPrice?.parentElement || document.body;
    const nodes = root.querySelectorAll("span, div, small, strong, badge, button, a");
    for (const el of nodes) {
      if (el.id === "samlOpenCalcBtn" || el.id === "elHeaderPrice") continue;
      if (el.children.length === 0 && el.textContent && el.textContent.trim().toUpperCase() === "DK1") {
        el.remove();
      }
    }
  }

  function findTopHeaderOpenButton() {
    const headerPrice = document.getElementById("elHeaderPrice");
    let container = headerPrice?.parentElement || null;

    for (let i = 0; i < 4 && container; i++) {
      const btns = Array.from(container.querySelectorAll("button")).filter((b) => b.id !== "samlOpenCalcBtn");
      const topBtn = btns.find((b) => {
        if (b.id === "openBtn") return false;
        const t = (b.textContent || "").trim();
        return /^(åbn|luk)/i.test(t);
      });
      if (topBtn) return topBtn;
      container = container.parentElement;
    }

    const allBtns = Array.from(document.querySelectorAll("button")).filter((b) => b.id !== "samlOpenCalcBtn" && b.id !== "openBtn");
    return allBtns.find((b) => /^(åbn|luk)/i.test((b.textContent || "").trim())) || null;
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
  }

  function applyRatesCollapseState() {
    const body = document.getElementById("samlRateBody");
    const btn = document.getElementById("samlToggleRatesBtn");
    if (body) {
      body.style.display = ratesOpen ? "block" : "none";
    }
    if (btn) {
      btn.textContent = ratesOpen ? "Skjul ▴" : "Opdater satser";
    }
  }

  function setRateFeedback(msg, isError = false) {
    const el = document.getElementById("samlRateFeedback");
    if (!el) return;
    el.textContent = msg;
    el.style.color = isError ? "#ff8fa3" : "#00f5d4";
  }

  function syncSourceSelectUi() {
    const sel = document.getElementById("samlRateSourceSelect");
    if (sel && sel.value !== rateSourceMode) {
      sel.value = rateSourceMode;
    }
  }

  function parseSeasonLevelsFromRecord(rec) {
    if (!rec || typeof rec !== "object") return null;
    const hourCols = Array.from({ length: 24 }, (_, h) => `Hour${h + 1}`);
    const priceCols = Array.from({ length: 24 }, (_, h) => `Price${h + 1}`);
    const rawVals = hourCols.every((c) => c in rec)
      ? hourCols.map((c) => Number(rec[c]))
      : priceCols.map((c) => Number(rec[c]));

    const valid = rawVals.filter((v) => typeof v === "number" && !isNaN(v) && v > 0);
    if (valid.length < 24) return null;

    const sortedUnique = Array.from(new Set(valid.map((v) => Number(v.toFixed(4))))).sort((a, b) => a - b);
    if (!sortedUnique.length) return null;

    const low = sortedUnique[0];
    const peak = sortedUnique[sortedUnique.length - 1];
    const high = sortedUnique.length >= 3
      ? sortedUnique[Math.floor(sortedUnique.length / 2)]
      : sortedUnique.length === 2
        ? sortedUnique[0]
        : low;

    return {
      low: Number(low.toFixed(4)),
      high: Number(high.toFixed(4)),
      peak: Number(peak.toFixed(4))
    };
  }

  async function fetchSeasonRatesFromEds(isoStart) {
    const filter = JSON.stringify({
      ChargeOwner: ["N1 A/S"],
      ChargeTypeDescription: ["Nettarif C"]
    });
    const url = `https://api.energidataservice.dk/dataset/DatahubPricelist?start=${encodeURIComponent(isoStart)}&filter=${encodeURIComponent(filter)}&limit=50`;
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const data = await res.json();
    const records = Array.isArray(data?.records) ? data.records : [];
    for (const rec of records) {
      const levels = parseSeasonLevelsFromRecord(rec);
      if (levels) return levels;
    }
    return null;
  }

  async function fetchLiveRatesFromWeb() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, "0");
    const d = String(now.getDate()).padStart(2, "0");
    const isoToday = `${y}-${m}-${d}T00:00`;
    const isoSummer = `${y}-07-01T00:00`;
    const isoWinter = `${y}-12-01T00:00`;

    const next = JSON.parse(JSON.stringify(activeRates));
    const updatedSeasons = [];

    try {
      const isWinter = isWinterSeason(now);
      const primaryLevels = await fetchSeasonRatesFromEds(isoToday);
      if (primaryLevels) {
        if (isWinter) next.n1.winter = primaryLevels;
        else next.n1.summer = primaryLevels;
        updatedSeasons.push(isWinter ? "Vinter" : "Sommer");
      }

      if (!updatedSeasons.includes("Sommer")) {
        const sumLevels = await fetchSeasonRatesFromEds(isoSummer);
        if (sumLevels) {
          next.n1.summer = sumLevels;
          updatedSeasons.push("Sommer");
        }
      }

      if (!updatedSeasons.includes("Vinter")) {
        const winLevels = await fetchSeasonRatesFromEds(isoWinter);
        if (winLevels) {
          next.n1.winter = winLevels;
          updatedSeasons.push("Vinter");
        }
      }
    } catch {
      // Håndteres via statusbesked uden at kaste unødvendig fejl
    }

    return {
      rates: next,
      updatedSeasons
    };
  }

  function setVal(id, v) {
    const el = document.getElementById(id);
    if (el) el.value = String(v);
  }

  function readNum(id, fallback) {
    const el = document.getElementById(id);
    if (!el) return fallback;
    const n = parseFloat(String(el.value).replace(",", "."));
    return isNaN(n) ? fallback : n;
  }

  function syncInputsFromRates(r) {
    setVal("rateElafgift", r.elafgift);
    setVal("rateWinLow", r.n1.winter.low);
    setVal("rateWinHigh", r.n1.winter.high);
    setVal("rateWinPeak", r.n1.winter.peak);
    setVal("rateSumLow", r.n1.summer.low);
    setVal("rateSumHigh", r.n1.summer.high);
    setVal("rateSumPeak", r.n1.summer.peak);
  }

  function ensureRateControls() {
    if (document.getElementById("samlRatePanel")) {
      syncInputsFromRates(activeRates);
      syncSourceSelectUi();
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
      "display:flex;flex-direction:column;gap:4px;min-width:0;align-items:center;";
    const labelTextStyle =
      "font-size:10px;line-height:1.15;color:rgba(235,242,255,0.78);text-align:center;white-space:nowrap;width:100%;";
    const inputStyle =
      "width:100%;min-width:0;box-sizing:border-box;padding:5px 6px;border-radius:7px;border:1px solid rgba(0,245,212,0.26);background:rgba(5,8,18,0.85);color:#f3f7ff;font-size:12px;font-weight:600;outline:none;text-align:center;";
    const selectStyle =
      "padding:4px 8px;border-radius:8px;border:1px solid rgba(0,245,212,0.28);background:rgba(5,8,18,0.9);color:#f3f7ff;font-size:11.5px;font-weight:600;outline:none;cursor:pointer;";
    const btnStyle =
      "appearance:none;border:1px solid rgba(0,245,212,0.42);background:rgba(0,245,212,0.14);color:#00f5d4;padding:6px 11px;border-radius:9px;font-size:12px;font-weight:700;cursor:pointer;";
    const secondaryBtnStyle =
      "appearance:none;border:1px solid rgba(255,255,255,0.18);background:rgba(255,255,255,0.06);color:#eef4ff;padding:6px 10px;border-radius:9px;font-size:12px;font-weight:700;cursor:pointer;";
    const toggleBtnStyle =
      "appearance:none;border:1px solid rgba(0,245,212,0.34);background:rgba(0,245,212,0.09);color:#00f5d4;padding:5px 10px;border-radius:9px;font-size:11.5px;font-weight:700;cursor:pointer;";

    panel.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <span style="font-weight:700;color:#eef4ff;">Satser</span>
        <div style="display:flex;align-items:center;gap:6px;">
          <select id="samlRateSourceSelect" aria-label="Database og kilde for satser" style="${selectStyle}">
            <option value="firestore">Database (Firestore)</option>
            <option value="local">Kun denne enhed</option>
          </select>
          <button type="button" id="samlToggleRatesBtn" style="${toggleBtnStyle}">Opdater satser</button>
        </div>
      </div>

      <div id="samlRateBody" style="display:none;margin-top:10px;">
        <div style="padding:8px 10px;border-radius:12px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);margin-bottom:10px;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:nowrap;">
          <span style="font-size:12px;font-weight:700;color:#eef4ff;white-space:nowrap;">Elafgift</span>
          <div style="width:135px;max-width:55%;flex-shrink:0;">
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
                <span style="${labelTextStyle}">Høj (06–17, 21–24)</span>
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
                <span style="${labelTextStyle}">Høj (06–17, 21–24)</span>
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
    syncSourceSelectUi();
    applyRatesCollapseState();

    document.getElementById("samlRateSourceSelect")?.addEventListener("change", (ev) => {
      ev.stopPropagation();
      const chosen = ev.target?.value === "local" ? "local" : "firestore";
      setRateSourceMode(chosen);
      if (chosen === "firestore") {
        firestoreHydratedOnce = false;
        bindFirestoreRatesSync();
        syncRatesToFirestore(activeRates);
        setRateFeedback("Kilde sat til Database (Firestore).", false);
      } else {
        setRateFeedback("Kilde sat til Kun denne enhed (lokal).", false);
      }
    });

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
      setRateFeedback("Tjekker tilgængelige satser...", false);
      try {
        const result = await fetchLiveRatesFromWeb();
        if (result.updatedSeasons.length > 0) {
          saveRates(result.rates);
          syncInputsFromRates(activeRates);
          const targetLabel = rateSourceMode === "firestore" ? "database og enhed" : "denne enhed";
          setRateFeedback(`Opdaterede ${result.updatedSeasons.join(" og ")} i ${targetLabel}.`, false);
          window.samlLoadPrices();
        } else {
          setRateFeedback("Ingen nye satser fundet fra ekstern kilde — nuværende satser er bevaret.", false);
        }
      } catch {
        setRateFeedback("Ingen nye satser fundet fra ekstern kilde — nuværende satser er bevaret.", false);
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
      next.n1.summer.peak = readNum("rateSumPeak", activeRates.n1.summer.peak);
      saveRates(next);
      syncInputsFromRates(next);
      const targetLabel = rateSourceMode === "firestore" ? "Firestore-database" : "denne enhed";
      setRateFeedback(`Satser gemt i ${targetLabel}.`, false);
      window.samlLoadPrices();
    });
  }

  function applyFirestoreRatesSnapshot(data) {
    if (!data || typeof data !== "object") return;
    if (rateSourceMode !== "firestore") return;
    if (data.elpriserRates && typeof data.elpriserRates === "object") {
      const remoteRates = normalizeRates(data.elpriserRates);
      if (JSON.stringify(remoteRates) !== JSON.stringify(activeRates)) {
        saveRates(remoteRates, { skipFirestore: true });
        syncInputsFromRates(activeRates);
        window.samlLoadPrices();
      }
    } else if (!firestoreHydratedOnce) {
      syncRatesToFirestore(activeRates);
    }
    firestoreHydratedOnce = true;
  }

  function bindFirestoreRatesSync() {
    if (unsubscribeFirestore) {
      unsubscribeFirestore();
      unsubscribeFirestore = null;
    }

    const user =
      window.samlAuth && typeof window.samlAuth.getCurrentUser === "function"
        ? window.samlAuth.getCurrentUser()
        : null;

    if (!user || !window.samlFirestore || rateSourceMode !== "firestore") {
      firestoreHydratedOnce = false;
      return;
    }

    if (typeof window.samlFirestore.getSharedState === "function") {
      window.samlFirestore
        .getSharedState()
        .then((data) => {
          if (data) applyFirestoreRatesSnapshot(data);
          else firestoreHydratedOnce = true;
        })
        .catch(() => {});
    }

    if (typeof window.samlFirestore.subscribeSharedState === "function") {
      unsubscribeFirestore = window.samlFirestore.subscribeSharedState((data) => {
        applyFirestoreRatesSnapshot(data);
      });
    }
  }

  function initFirestoreRatesIntegration() {
    if (window.samlAuth && typeof window.samlAuth.onAuthChange === "function") {
      if (unsubscribeAuth) unsubscribeAuth();
      unsubscribeAuth = window.samlAuth.onAuthChange(() => {
        bindFirestoreRatesSync();
      });
    } else {
      window.addEventListener("load", () => {
        if (window.samlAuth && typeof window.samlAuth.onAuthChange === "function" && !unsubscribeAuth) {
          unsubscribeAuth = window.samlAuth.onAuthChange(() => {
            bindFirestoreRatesSync();
          });
        }
      });
    }
  }

  function fallbackRows(dateObj) {
    const p = [0.35, 0.30, 0.28, 0.26, 0.28, 0.38, 0.58, 0.78, 0.85, 0.72, 0.62, 0.56, 0.52, 0.48, 0.46, 0.54, 0.74, 0.98, 1.12, 0.96, 0.78, 0.64, 0.50, 0.40];
    return p.map((s, h) => {
      const start = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate(), h, 0, 0);
      return {
        start,
        end: new Date(start.getTime() + 3600000),
        spot: s,
        dkk: toConsumer(s, start)
      };
    });
  }

  function rangeText(list) {
    if (!list.length) return "--";
    const vals = list.map((x) => x.dkk);
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    return lo === hi ? fmtKr(lo) : fmtKr(lo) + "–" + fmtKr(hi);
  }

  function intervalsText(items) {
    if (!items.length) return "Ingen";
    const groups = [];
    let cur = [items[0]];
    for (let i = 1; i < items.length; i++) {
      const diffMin = Math.abs(items[i].start.getTime() - cur[cur.length - 1].end.getTime()) / 60000;
      if (diffMin <= 5) cur.push(items[i]);
      else {
        groups.push(cur);
        cur = [items[i]];
      }
    }
    groups.push(cur);
    return groups
      .map((g) => {
        const hStart = String(g[0].start.getHours()).padStart(2, "0");
        const endD = g[g.length - 1].end;
        const hEnd = endD.getHours() === 0 && endD.getDate() !== g[0].start.getDate()
          ? "24"
          : String(endD.getHours()).padStart(2, "0");
        return hStart === hEnd ? hStart : hStart + "–" + hEnd;
      })
      .join(", ");
  }

  function annotate(rows) {
    const vals = rows.map((r) => r.dkk);
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const span = maxV - minV;
    const cMax = minV + span / 3;
    const mMax = minV + (span * 2) / 3;

    const items = rows.map((r) => ({
      ...r,
      tier: span === 0 || r.dkk <= cMax ? "cheap" : r.dkk > mMax ? "high" : "mid"
    }));

    return {
      items,
      cheap: items.filter((r) => r.tier === "cheap"),
      mid: items.filter((r) => r.tier === "mid"),
      high: items.filter((r) => r.tier === "high")
    };
  }

  function hourCardHtml(r, isNow, isPast) {
    return `<div class="hour-item tier-${r.tier}${isNow ? " is-now" : ""}${isPast ? " is-past" : ""}">
      <span>${fmtTime(r.start)}${isNow ? " · Nu" : ""}</span>
      <span>${fmtKr(r.dkk)}</span>
    </div>`;
  }

  function renderTodayLists(info) {
    const now = new Date();
    const pastItems = [];
    const activeItems = [];

    info.items.forEach((r) => {
      const isNow = now >= r.start && now < r.end;
      const isPast = !isNow && now >= r.end;
      if (isPast) pastItems.push(r);
      else activeItems.push({ row: r, isNow });
    });

    const pastSection = document.getElementById("pastSection");
    const pastList = document.getElementById("pastHoursList");
    const pastLabel = document.getElementById("pastLabel");

    if (pastSection && pastList && pastLabel) {
      if (pastItems.length > 0) {
        pastSection.style.display = "block";
        pastLabel.textContent = `Passerede timer (${pastItems.length})`;
        pastList.innerHTML = pastItems.map((r) => hourCardHtml(r, false, true)).join("");
      } else {
        pastSection.style.display = "none";
        pastList.innerHTML = "";
      }
    }

    const hoursEl = document.getElementById("hoursList");
    if (hoursEl) {
      hoursEl.innerHTML = activeItems.map((item) => hourCardHtml(item.row, item.isNow, false)).join("");
    }
  }

  function renderTomorrowList(gridEl, info) {
    if (!gridEl) return;
    gridEl.innerHTML = info.items.map((r) => hourCardHtml(r, false, false)).join("");
  }

  function updateHeaderPriceBadge(cur) {
    const badge = document.getElementById("elHeaderPrice");
    if (!badge || !cur) return;
    badge.textContent = fmtKr(cur.dkk);
    badge.classList.remove("price-cheap", "price-mid", "price-high");
    if (cur.tier === "cheap") badge.classList.add("price-cheap");
    else if (cur.tier === "high") badge.classList.add("price-high");
    else badge.classList.add("price-mid");
  }

  function currentHourKey(d) {
    return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}-${d.getHours()}`;
  }

  function checkHourlyUpdate() {
    const now = new Date();
    const key = currentHourKey(now);
    if (lastHourKey && key !== lastHourKey) {
      window.samlLoadPrices();
    }
  }

  function startAutoRefreshWatcher() {
    if (!timerStarted) {
      timerStarted = true;
      setInterval(checkHourlyUpdate, 30000);
    }
    if (!visibilityBound) {
      visibilityBound = true;
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) checkHourlyUpdate();
      });
    }
  }

  async function fetchDay(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, "0");
    const d = String(dateObj.getDate()).padStart(2, "0");

    try {
      const r = await fetch(`https://www.elprisenligenu.dk/api/v1/prices/${y}/${m}-${d}_DK1.json`, { cache: "no-store" });
      if (!r.ok) return null;
      const arr = await r.json();
      if (!Array.isArray(arr) || !arr.length) return null;

      const rows = arr
        .map((x) => {
          const start = new Date(x.time_start);
          const end = new Date(x.time_end);
          const spot = Number(x.DKK_per_kWh);
          return { start, end, spot, dkk: toConsumer(spot, start) };
        })
        .filter((x) => !isNaN(x.start) && !isNaN(x.end) && !isNaN(x.spot) && !isNaN(x.dkk));

      return rows.length ? rows : null;
    } catch {
      return null;
    }
  }

  window.samlTogglePower = function (ev) {
    if (ev && ev.stopPropagation) ev.stopPropagation();
    const box = document.getElementById("powerBox");
    const btn = document.getElementById("openBtn");
    if (!box || !btn) return;
    const isOpen = box.classList.toggle("is-open");
    btn.textContent = isOpen ? "Luk ▴" : "Åbn ▾";
    ensureCalcButtonInHeader();
    if (window.samlSelectBox) window.samlSelectBox(box);
  };

  window.samlTogglePastHours = function (ev) {
    if (ev && ev.stopPropagation) ev.stopPropagation();
    const wrap = document.getElementById("pastHoursWrap");
    const arrow = document.getElementById("pastArrow");
    if (!wrap || !arrow) return;
    const isOpen = wrap.classList.toggle("is-open");
    arrow.textContent = isOpen ? "Skjul ▴" : "Vis ▾";
  };

  window.samlLoadPrices = async function (ev) {
    if (ev && ev.stopPropagation) ev.stopPropagation();
    ensureRateControls();
    ensureCalcButtonInHeader();

    const now = new Date();
    lastHourKey = currentHourKey(now);
    startAutoRefreshWatcher();

    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);

    const initialToday = annotate(fallbackRows(now));
    const initialCur = initialToday.items.find((r) => now >= r.start && now < r.end) || initialToday.items[0];
    updateHeaderPriceBadge(initialCur);
    if (initialCur && typeof initialCur.spot === "number") {
      lastCalcSummary = calculateConsumerBreakdown(initialCur.spot, now);
    }

    const [todayRows, tomorrowRows] = await Promise.all([fetchDay(now), fetchDay(tomorrow)]);

    const rows = todayRows || fallbackRows(now);
    const source = todayRows ? "elprisenligenu.dk · N1 DK1" : "lokal backup-profil · N1 DK1";
    const today = annotate(rows);
    const cur = today.items.find((r) => now >= r.start && now < r.end) || today.items[0];

    updateHeaderPriceBadge(cur);
    if (cur && typeof cur.spot === "number") {
      lastCalcSummary = calculateConsumerBreakdown(cur.spot, now);
    }

    const nowCard = document.getElementById("nowCard");
    if (nowCard) {
      nowCard.classList.remove("tier-cheap", "tier-mid", "tier-high");
      nowCard.classList.add("tier-" + cur.tier);
    }

    const tierBadge = document.getElementById("nowTierBadge");
    if (tierBadge) {
      tierBadge.textContent = cur.tier === "cheap" ? "Billigst" : cur.tier === "high" ? "Høj" : "Mellem";
    }
    ensureCalcButtonInHeader();

    const cheapCard = document.getElementById("cheapCard");
    const midCard = document.getElementById("midCard");
    const highCard = document.getElementById("highCard");
    if (cheapCard) cheapCard.classList.toggle("is-current-tier", cur.tier === "cheap");
    if (midCard) midCard.classList.toggle("is-current-tier", cur.tier === "mid");
    if (highCard) highCard.classList.toggle("is-current-tier", cur.tier === "high");

    const nowVal = document.getElementById("nowVal");
    const nowSlot = document.getElementById("nowSlot");
    if (nowVal) nowVal.textContent = fmtKr(cur.dkk);
    if (nowSlot) nowSlot.textContent = fmtTime(cur.start) + "–" + fmtTime(cur.end);

    const cheapVal = document.getElementById("cheapVal");
    const cheapSlot = document.getElementById("cheapSlot");
    if (cheapVal) cheapVal.textContent = rangeText(today.cheap);
    if (cheapSlot) cheapSlot.textContent = intervalsText(today.cheap);

    const midVal = document.getElementById("midVal");
    const midSlot = document.getElementById("midSlot");
    if (midVal) midVal.textContent = rangeText(today.mid);
    if (midSlot) midSlot.textContent = intervalsText(today.mid);

    const highVal = document.getElementById("highVal");
    const highSlot = document.getElementById("highSlot");
    if (highVal) highVal.textContent = rangeText(today.high);
    if (highSlot) highSlot.textContent = intervalsText(today.high);

    const tmOverview = document.getElementById("tomorrowOverview");
    const tmList = document.getElementById("tomorrowHoursList");
    if (tomorrowRows && tomorrowRows.length) {
      const tm = annotate(tomorrowRows);
      if (tmOverview) {
        tmOverview.innerHTML = `
          <div class="tomorrow-title">I morgen</div>
          <div class="tomorrow-tiers">
            <div class="tm-tier cheap"><span class="tm-lbl">Billigst:</span> ${rangeText(tm.cheap)} (${intervalsText(tm.cheap)})</div>
            <div class="tm-tier mid"><span class="tm-lbl">Mellem:</span> ${rangeText(tm.mid)} (${intervalsText(tm.mid)})</div>
            <div class="tm-tier high"><span class="tm-lbl">Høj:</span> ${rangeText(tm.high)} (${intervalsText(tm.high)})</div>
          </div>
        `;
      }
      renderTomorrowList(tmList, tm);
    } else {
      if (tmOverview) {
        tmOverview.innerHTML = `<div class="tomorrow-title">I morgen</div><div>Ikke offentliggjort endnu (vises typisk efter kl. 13:00).</div>`;
      }
      if (tmList) tmList.innerHTML = "";
    }

    renderTodayLists(today);

    const statusMsg = document.getElementById("statusMsg");
    if (statusMsg) {
      statusMsg.textContent = `Kilde: ${source} · Opdateret ${fmtTime(now)}`;
    }

    const modalBackdrop = document.getElementById("samlCalcModalBackdrop");
    if (modalBackdrop && modalBackdrop.style.display === "flex") {
      const modalBody = document.getElementById("samlCalcModalBody");
      if (modalBody) modalBody.innerHTML = buildBreakdownHtml();
    }
  };

  ensureRateControls();
  ensureCalcButtonInHeader();
  initFirestoreRatesIntegration();
  window.samlLoadPrices();
})();
