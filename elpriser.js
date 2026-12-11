// elpriser.js — SAML (N1 ekskl. moms, moms til sidst, ryddeligt beregningsvindue + sky-synk via saveSharedPatch)
(() => {
  "use strict";

  const AREA = "DK1";
  const REFRESH_INTERVAL_MS = 15 * 60 * 1000;
  const STORAGE_KEY_RATES = "saml_elpriser_rates_v3";

  // Alle satser herunder er angivet ekskl. moms (kr./kWh); moms (25 %) lægges på til allersidst
  const DEFAULT_RATES = {
    elafgift: 0.008,
    n1: {
      summer: {
        low: 0.0878,
        high: 0.1318,
        peak: 0.3426
      },
      winter: {
        low: 0.0878,
        high: 0.2636,
        peak: 0.7907
      }
    },
    vatMultiplier: 1.25
  };

  function cloneDefaultRates() {
    return {
      elafgift: DEFAULT_RATES.elafgift,
      n1: {
        summer: { ...DEFAULT_RATES.n1.summer },
        winter: { ...DEFAULT_RATES.n1.winter }
      },
      vatMultiplier: DEFAULT_RATES.vatMultiplier
    };
  }

  function parseRateNumber(raw, fallback) {
    if (typeof raw === "number") {
      return Number.isFinite(raw) && raw >= 0 ? raw : fallback;
    }
    if (typeof raw === "string" && raw.trim() !== "") {
      const n = Number(raw.trim().replace(",", "."));
      return Number.isFinite(n) && n >= 0 ? n : fallback;
    }
    return fallback;
  }

  function normalizeRates(parsed) {
    const base = cloneDefaultRates();
    if (!parsed || typeof parsed !== "object") return base;
    return {
      elafgift: parseRateNumber(parsed.elafgift, base.elafgift),
      n1: {
        summer: {
          low: parseRateNumber(parsed.n1?.summer?.low, base.n1.summer.low),
          high: parseRateNumber(parsed.n1?.summer?.high, base.n1.summer.high),
          peak: parseRateNumber(parsed.n1?.summer?.peak, base.n1.summer.peak)
        },
        winter: {
          low: parseRateNumber(parsed.n1?.winter?.low, base.n1.winter.low),
          high: parseRateNumber(parsed.n1?.winter?.high, base.n1.winter.high),
          peak: parseRateNumber(parsed.n1?.winter?.peak, base.n1.winter.peak)
        }
      },
      vatMultiplier: base.vatMultiplier
    };
  }

  function loadLocalRates() {
    try {
      const raw = window.localStorage?.getItem(STORAGE_KEY_RATES);
      if (!raw) return cloneDefaultRates();
      return normalizeRates(JSON.parse(raw));
    } catch {
      return cloneDefaultRates();
    }
  }

  function writeLocalRates(ratesObj) {
    try {
      window.localStorage?.setItem(STORAGE_KEY_RATES, JSON.stringify(ratesObj));
    } catch {
      // Ignorer lagringsfejl
    }
  }

  let activeRates = loadLocalRates();
  let unsubscribeFirestore = null;
  let unsubscribeAuth = null;
  let cloudReadyTimer = null;

  const state = {
    todayRows: [],
    tomorrowRows: [],
    todayKey: "",
    tomorrowKey: "",
    modalOpen: false,
    showN1ListInModal: false,
    editingElafgift: false,
    elafgiftDraft: "",
    n1Drafts: {},
    lastRateFeedback: "",
    lastRateFeedbackError: false,
    lastMinuteKey: "",
    loading: false,
    lastError: "",
    lastUpdatedAt: null,
    initialized: false
  };

  function getActiveUser() {
    if (window.samlAuth && typeof window.samlAuth.getCurrentUser === "function") {
      return window.samlAuth.getCurrentUser();
    }
    return null;
  }

  async function syncRatesToCloud(ratesObj) {
    const fs = window.samlFirestore;
    const user = getActiveUser();
    if (!fs || !user) {
      return { savedToCloud: false, reason: !user ? "not_logged_in" : "no_firestore" };
    }

    const payload = { elpriserRates: normalizeRates(ratesObj) };

    if (typeof fs.saveSharedPatch === "function") {
      await fs.saveSharedPatch(payload);
      return { savedToCloud: true };
    }
    if (typeof fs.saveSharedState === "function") {
      await fs.saveSharedState(payload);
      return { savedToCloud: true };
    }
    if (typeof fs.updateSharedState === "function") {
      await fs.updateSharedState(payload);
      return { savedToCloud: true };
    }
    if (typeof fs.setSharedState === "function") {
      await fs.setSharedState(payload, { merge: true });
      return { savedToCloud: true };
    }
    return { savedToCloud: false, reason: "missing_write_method" };
  }

  function applyCloudSnapshot(data) {
    if (!data || typeof data !== "object") return;
    if (data.elpriserRates && typeof data.elpriserRates === "object") {
      const remoteRates = normalizeRates(data.elpriserRates);
      const changed = JSON.stringify(remoteRates) !== JSON.stringify(activeRates);
      activeRates = remoteRates;
      writeLocalRates(activeRates);
      if (changed) {
        state.todayRows = recalculateRows(state.todayRows);
        state.tomorrowRows = recalculateRows(state.tomorrowRows);
        renderCard();
        if (state.modalOpen && !state.editingElafgift && Object.keys(state.n1Drafts).length === 0) {
          renderModal();
        }
      }
    }
  }

  async function bindCloudSync(userOverride) {
    if (unsubscribeFirestore) {
      unsubscribeFirestore();
      unsubscribeFirestore = null;
    }

    const user = userOverride !== undefined ? userOverride : getActiveUser();
    const fs = window.samlFirestore;
    if (!user || !fs) return;

    try {
      if (typeof fs.getSharedState === "function") {
        const initial = await fs.getSharedState();
        if (initial) applyCloudSnapshot(initial);
      }
    } catch {
      // Ignorer netværksfejl ved opstart; lokal backup bruges
    }

    if (typeof fs.subscribeSharedState === "function") {
      unsubscribeFirestore = fs.subscribeSharedState((data) => {
        applyCloudSnapshot(data);
      });
    }
  }

  function initCloudSync() {
    if (window.samlAuth && typeof window.samlAuth.onAuthChange === "function" && !unsubscribeAuth) {
      unsubscribeAuth = window.samlAuth.onAuthChange((user) => {
        bindCloudSync(user);
      });
    }

    if (window.samlFirestore && getActiveUser()) {
      bindCloudSync();
      return;
    }

    if (!cloudReadyTimer) {
      let attempts = 0;
      cloudReadyTimer = setInterval(() => {
        attempts += 1;
        if (window.samlAuth && typeof window.samlAuth.onAuthChange === "function" && !unsubscribeAuth) {
          unsubscribeAuth = window.samlAuth.onAuthChange((user) => {
            bindCloudSync(user);
          });
        }
        if (window.samlFirestore && getActiveUser()) {
          bindCloudSync();
          clearInterval(cloudReadyTimer);
          cloudReadyTimer = null;
        } else if (attempts >= 20) {
          clearInterval(cloudReadyTimer);
          cloudReadyTimer = null;
        }
      }, 250);
    }
  }

  async function saveAllRates(newElafgift, newN1) {
    activeRates = normalizeRates({
      ...activeRates,
      elafgift: newElafgift,
      n1: newN1
    });
    writeLocalRates(activeRates);

    try {
      return await syncRatesToCloud(activeRates);
    } catch (err) {
      return {
        savedToCloud: false,
        reason: err?.message || "cloud_error"
      };
    }
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function toDayKey(d) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function addDays(d, days) {
    const copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    copy.setDate(copy.getDate() + days);
    return copy;
  }

  function fmtKr(num, decimals = 2) {
    if (typeof num !== "number" || Number.isNaN(num)) return "--";
    return `${num.toFixed(decimals).replace(".", ",")} kr.`;
  }

  function fmtRateKr(num) {
    if (typeof num !== "number" || Number.isNaN(num)) return "--";
    return `${num.toFixed(4).replace(".", ",")} kr.`;
  }

  function fmtInputValue(num) {
    const val = Number(num);
    if (!Number.isFinite(val)) return "0,008";
    return String(val).replace(".", ",");
  }

  function fmtTimeOnly(d) {
    if (!(d instanceof Date) || Number.isNaN(d.getTime())) return "--:--";
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  // N1 vinter: 1. oktober – 31. marts (måned 9–11 og 0–2) · sommer: 1. april – 30. september (måned 3–8)
  function isWinterSeason(dateObj) {
    const m = dateObj.getMonth();
    return m >= 9 || m <= 2;
  }

  function getN1PeriodInfo(dateObj = new Date()) {
    const h = dateObj.getHours();
    const winter = isWinterSeason(dateObj);
    const seasonKey = winter ? "winter" : "summer";
    const seasonName = winter ? "Vinter" : "Sommer";
    const rates = activeRates.n1[seasonKey];

    if (h >= 0 && h < 6) {
      return {
        seasonKey,
        seasonName,
        levelKey: "low",
        levelName: "Lav",
        hoursText: "00–06",
        label: `N1 ${seasonName} Lav (00–06)`,
        rateExclVat: rates.low
      };
    }
    if (h >= 17 && h < 21) {
      return {
        seasonKey,
        seasonName,
        levelKey: "peak",
        levelName: "Spids",
        hoursText: "17–21",
        label: `N1 ${seasonName} Spids (17–21)`,
        rateExclVat: rates.peak
      };
    }
    return {
      seasonKey,
      seasonName,
      levelKey: "high",
      levelName: "Høj",
      hoursText: "06–17, 21–24",
      label: `N1 ${seasonName} Høj (06–17, 21–24)`,
      rateExclVat: rates.high
    };
  }

  function getSeasonN1Entries(seasonKey) {
    const isWinter = seasonKey === "winter";
    const seasonName = isWinter ? "Vinter" : "Sommer";
    const periodText = isWinter ? "okt–mar" : "apr–sep";
    const bands = [
      { levelKey: "low", levelName: "Lav", hoursText: "00–06" },
      { levelKey: "high", levelName: "Høj", hoursText: "06–17, 21–24" },
      { levelKey: "peak", levelName: "Spids", hoursText: "17–21" }
    ];
    return bands.map((b) => ({
      id: `${seasonKey}_${b.levelKey}`,
      seasonKey,
      seasonName,
      periodText,
      levelKey: b.levelKey,
      levelName: b.levelName,
      hoursText: b.hoursText,
      rateExclVat: activeRates.n1[seasonKey][b.levelKey]
    }));
  }

  function getAllSixN1Entries() {
    return [...getSeasonN1Entries("summer"), ...getSeasonN1Entries("winter")];
  }

  function n1LevelTheme(levelKey) {
    if (levelKey === "low") {
      return {
        color: "#2ee59d",
        bg: "rgba(46, 229, 157, 0.11)",
        border: "rgba(46, 229, 157, 0.34)"
      };
    }
    if (levelKey === "peak") {
      return {
        color: "#ff5c77",
        bg: "rgba(255, 92, 119, 0.12)",
        border: "rgba(255, 92, 119, 0.36)"
      };
    }
    return {
      color: "#ffd166",
      bg: "rgba(255, 209, 102, 0.12)",
      border: "rgba(255, 209, 102, 0.34)"
    };
  }

  function calculateBreakdown(spotExclVat, dateObj = new Date()) {
    const spot = Number(spotExclVat);
    const elafgift = Number(activeRates.elafgift) || 0;
    const n1 = getN1PeriodInfo(dateObj);
    const exclVat = spot + elafgift + n1.rateExclVat;
    const inclVat = exclVat * activeRates.vatMultiplier;
    return {
      dateObj,
      spot,
      elafgift,
      n1,
      exclVat,
      inclVat
    };
  }

  function toConsumer(spotExclVat, dateObj = new Date()) {
    return calculateBreakdown(spotExclVat, dateObj).inclVat;
  }

  function fallbackRowsForDate(baseDate) {
    const profile = [
      0.35, 0.30, 0.28, 0.26, 0.28, 0.38,
      0.58, 0.78, 0.85, 0.72, 0.62, 0.56,
      0.52, 0.48, 0.46, 0.54, 0.74, 0.98,
      1.12, 0.96, 0.78, 0.64, 0.50, 0.40
    ];
    return profile.map((spot, idx) => {
      const start = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), idx, 0, 0);
      const end = new Date(start.getTime() + 60 * 60 * 1000);
      return {
        start,
        end,
        spot,
        dkk: toConsumer(spot, start),
        isFallback: true
      };
    });
  }

  function normalizeApiRows(rawList, fallbackDate) {
    if (!Array.isArray(rawList) || rawList.length === 0) {
      return fallbackRowsForDate(fallbackDate);
    }
    const rows = rawList
      .map((item) => {
        const startRaw = item?.time_start || item?.HourDK || item?.hour_dk;
        const endRaw = item?.time_end;
        const start = startRaw ? new Date(startRaw) : null;
        const end = endRaw ? new Date(endRaw) : null;
        const spotRaw = item?.DKK_per_kWh ?? item?.SpotPriceDKK;
        const spot = typeof spotRaw === "number" ? spotRaw : Number(spotRaw);
        if (!start || Number.isNaN(start.getTime()) || !Number.isFinite(spot)) return null;
        const safeEnd = end && !Number.isNaN(end.getTime()) ? end : new Date(start.getTime() + 60 * 60 * 1000);
        return {
          start,
          end: safeEnd,
          spot,
          dkk: toConsumer(spot, start),
          isFallback: false
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.start - b.start);

    return rows.length ? rows : fallbackRowsForDate(fallbackDate);
  }

  async function fetchDay(dateObj) {
    const y = dateObj.getFullYear();
    const m = pad2(dateObj.getMonth() + 1);
    const d = pad2(dateObj.getDate());
    const url = `https://www.elprisenligenu.dk/api/v1/prices/${y}/${m}-${d}_${AREA}.json`;
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) {
        if (res.status === 404) return { rows: [], missing: true };
        throw new Error(`HTTP ${res.status}`);
      }
      const json = await res.json();
      return { rows: normalizeApiRows(json, dateObj), missing: false };
    } catch (err) {
      return {
        rows: fallbackRowsForDate(dateObj),
        missing: false,
        error: err?.message || "Bruger reservepriser"
      };
    }
  }

  function recalculateRows(rows) {
    return rows.map((r) => ({
      ...r,
      dkk: toConsumer(r.spot, r.start)
    }));
  }

  function findCurrentRow(rows, now = new Date()) {
    if (!Array.isArray(rows) || !rows.length) return null;
    const exact = rows.find((r) => now >= r.start && now < r.end);
    if (exact) return exact;
    const currentHour = now.getHours();
    return rows.find((r) => r.start.getHours() === currentHour) || rows[0];
  }

  function annotate(rows) {
    if (!Array.isArray(rows) || !rows.length) {
      return { items: [], cheap: [], mid: [], high: [] };
    }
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

  function rangeText(list) {
    if (!Array.isArray(list) || !list.length) return "--";
    const vals = list.map((x) => x.dkk);
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    return lo === hi ? fmtKr(lo) : `${fmtKr(lo)}–${fmtKr(hi)}`;
  }

  function intervalsText(items) {
    if (!Array.isArray(items) || !items.length) return "Ingen";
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
        const hStart = pad2(g[0].start.getHours());
        const endD = g[g.length - 1].end;
        const hEnd = endD.getHours() === 0 && endD.getDate() !== g[0].start.getDate()
          ? "24"
          : pad2(endD.getHours());
        return hStart === hEnd ? hStart : `${hStart}–${hEnd}`;
      })
      .join(", ");
  }

  function hourCardHtml(r, isNow, isPast) {
    const classes = ["hour-item", `tier-${r.tier}`];
    if (isNow) classes.push("is-now");
    if (isPast) classes.push("is-past");
    return `
      <div class="${classes.join(" ")}">
        <span>${fmtTimeOnly(r.start)}${isNow ? " · Nu" : ""}</span>
        <span>${fmtKr(r.dkk)}</span>
      </div>
    `;
  }

  function findElCard() {
    return (
      document.getElementById("powerBox") ||
      Array.from(document.querySelectorAll(".module, .card, section, article, .box, .panel")).find((el) => {
        const heading = el.querySelector("h1, h2, h3, h4, .module-title, .card-title, .title");
        return heading && /elpriser/i.test(heading.textContent || "");
      }) ||
      null
    );
  }

  function setModalOpen(open) {
    state.modalOpen = Boolean(open);
    if (!state.modalOpen) {
      state.editingElafgift = false;
      state.n1Drafts = {};
      state.lastRateFeedback = "";
      state.lastRateFeedbackError = false;
    }
    renderModal();
  }

  function ensureCalcButton(card) {
    if (!card) return;
    let btn = card.querySelector("#samlCalcBtn");
    if (!btn) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.id = "samlCalcBtn";
      btn.className = "collapse-btn";
      btn.textContent = "Beregning";
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        setModalOpen(true);
      });
    }

    const actions = card.querySelector(".module-actions, .card-header, .box-header, header");
    if (actions) {
      const firstAction = actions.querySelector("a, button:not(#samlCalcBtn)");
      if (firstAction && firstAction.parentNode === actions) {
        actions.insertBefore(btn, firstAction);
      } else if (btn.parentNode !== actions) {
        actions.appendChild(btn);
      }
    } else if (btn.parentNode !== card) {
      card.insertBefore(btn, card.firstChild);
    }
  }

  function ensureModal() {
    let backdrop = document.getElementById("samlCalcModalBackdrop");
    if (backdrop) return backdrop;

    backdrop = document.createElement("div");
    backdrop.id = "samlCalcModalBackdrop";
    backdrop.hidden = true;
    backdrop.style.cssText = [
      "position:fixed",
      "inset:0",
      "z-index:9999",
      "display:none",
      "align-items:center",
      "justify-content:center",
      "padding:16px",
      "background:rgba(7,9,17,0.82)",
      "backdrop-filter:blur(5px)"
    ].join(";");

    backdrop.innerHTML = `
      <div id="samlCalcModalDialog" role="dialog" aria-modal="true" aria-labelledby="samlCalcModalTitle" style="width:100%;max-width:440px;max-height:88vh;display:flex;flex-direction:column;border-radius:14px;border:1px solid rgba(0,245,212,0.34);background:#0e1322;color:#f3f6ff;box-shadow:0 20px 50px rgba(0,0,0,0.72);overflow:hidden;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;background:#141b30;border-bottom:1px solid rgba(255,255,255,0.1);flex-shrink:0;">
          <h3 id="samlCalcModalTitle" style="margin:0;font-size:14px;font-weight:800;letter-spacing:0.02em;color:#f3f6ff;">Elpris-beregning</h3>
          <button type="button" id="samlCalcCloseBtn" aria-label="Luk" style="appearance:none;border:1px solid rgba(255,255,255,0.16);background:rgba(255,255,255,0.06);color:#f3f6ff;border-radius:8px;padding:4px 10px;font-size:12px;font-weight:700;cursor:pointer;">Luk</button>
        </div>
        <div id="samlCalcModalBody" style="padding:14px 16px;overflow-y:auto;flex:1;min-height:0;"></div>
        <div id="samlCalcModalFooter" style="padding:10px 16px 14px;background:#141b30;border-top:1px solid rgba(255,255,255,0.1);display:flex;flex-direction:column;gap:6px;flex-shrink:0;"></div>
      </div>
    `;
    document.body.appendChild(backdrop);

    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) {
        setModalOpen(false);
      }
    });

    backdrop.querySelector("#samlCalcCloseBtn")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setModalOpen(false);
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && state.modalOpen) {
        setModalOpen(false);
      }
    });

    return backdrop;
  }

  function buildElafgiftCardHtml(elafgiftVal) {
    const draftVal = state.editingElafgift ? state.elafgiftDraft : fmtInputValue(elafgiftVal);
    return `
      <div style="margin-top:12px;padding:10px 12px;border-radius:10px;background:#141b30;border:1px solid rgba(255,255,255,0.1);display:flex;flex-direction:column;gap:6px;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <label for="samlElafgiftInput" style="font-size:12px;font-weight:700;color:#f3f6ff;cursor:pointer;">Elafgift (redigerbar)</label>
          <span style="font-size:10.5px;color:#9aa6c7;">ekskl. moms</span>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
          <span style="font-size:11px;color:#9aa6c7;">Fast sats pr. kWh</span>
          <div style="display:inline-flex;align-items:center;border-radius:8px;border:1px solid rgba(0,245,212,0.34);background:#070911;overflow:hidden;">
            <input
              id="samlElafgiftInput"
              type="text"
              inputmode="decimal"
              value="${draftVal}"
              aria-label="Elafgift i kr. pr. kWh"
              style="width:78px;padding:4px 6px;border:none;background:transparent;color:#f3f6ff;font-size:12px;font-weight:700;text-align:right;font-variant-numeric:tabular-nums;outline:none;"
            />
            <span style="padding:4px 7px 4px 2px;font-size:11px;font-weight:700;color:#00f5d4;background:transparent;white-space:nowrap;">kr./kWh</span>
          </div>
        </div>
      </div>
    `;
  }

  function buildCurrentN1RowHtml(n1Info) {
    const theme = n1LevelTheme(n1Info.levelKey);
    return `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border-radius:10px;background:${theme.bg};border:1px solid ${theme.border};color:${theme.color};">
        <div style="display:flex;flex-direction:column;gap:1px;min-width:0;">
          <span style="font-size:12px;font-weight:700;white-space:nowrap;">N1 · ${n1Info.seasonName} ${n1Info.levelName}</span>
          <span style="font-size:10.5px;opacity:0.85;">Kl. ${n1Info.hoursText} · ekskl. moms</span>
        </div>
        <strong style="font-size:12.5px;font-variant-numeric:tabular-nums;white-space:nowrap;">${fmtRateKr(n1Info.rateExclVat)}</strong>
      </div>
    `;
  }

  function buildSeasonN1BlockHtml(seasonKey, activeN1) {
    const entries = getSeasonN1Entries(seasonKey);
    const title = seasonKey === "winter" ? "Vinter (okt–mar)" : "Sommer (apr–sep)";
    return `
      <div style="display:flex;flex-direction:column;gap:5px;padding:9px 10px;border-radius:10px;background:#141b30;border:1px solid rgba(255,255,255,0.09);">
        <div style="font-size:11px;font-weight:700;color:#9aa6c7;margin-bottom:1px;">${title}</div>
        ${entries
          .map((item) => {
            const isCurrent =
              activeN1 &&
              item.seasonKey === activeN1.seasonKey &&
              item.levelKey === activeN1.levelKey;
            const inputVal =
              item.id in state.n1Drafts
                ? state.n1Drafts[item.id]
                : fmtInputValue(item.rateExclVat);
            return `
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 0;border-top:1px solid rgba(255,255,255,0.05);">
                <div style="display:flex;flex-direction:column;min-width:0;">
                  <span style="font-size:11.5px;font-weight:${isCurrent ? "700" : "600"};color:${isCurrent ? "#00f5d4" : "#f3f6ff"};white-space:nowrap;">${item.levelName}${isCurrent ? " · nu" : ""}</span>
                  <span style="font-size:10px;color:#9aa6c7;">${item.hoursText}</span>
                </div>
                <div style="display:inline-flex;align-items:center;border-radius:7px;border:1px solid rgba(255,255,255,0.16);background:#070911;overflow:hidden;">
                  <input
                    type="text"
                    inputmode="decimal"
                    class="samlN1Input"
                    data-n1-id="${item.id}"
                    data-season="${item.seasonKey}"
                    data-level="${item.levelKey}"
                    value="${inputVal}"
                    aria-label="${item.seasonName} ${item.levelName} ekskl. moms i kr."
                    style="width:68px;padding:3px 5px;border:none;background:transparent;color:#f3f6ff;font-size:11.5px;font-weight:700;text-align:right;font-variant-numeric:tabular-nums;outline:none;"
                  />
                  <span style="padding:3px 6px 3px 1px;font-size:10.5px;color:#9aa6c7;">kr.</span>
                </div>
              </div>
            `;
          })
          .join("")}
      </div>
    `;
  }

  function buildSixN1RatesListHtml(activeN1) {
    return `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:8px;margin-top:8px;">
        ${buildSeasonN1BlockHtml("summer", activeN1)}
        ${buildSeasonN1BlockHtml("winter", activeN1)}
      </div>
    `;
  }

  function buildFooterSaveHtml() {
    const feedbackColor = state.lastRateFeedbackError ? "#ffd166" : "#00f5d4";
    return `
      <button
        type="button"
        id="samlSaveAllRatesBtn"
        style="appearance:none;width:100%;border:1px solid rgba(0,245,212,0.42);background:rgba(0,245,212,0.14);color:#00f5d4;border-radius:9px;padding:8px 12px;font-size:12px;font-weight:700;cursor:pointer;"
      >Gem ændringer</button>
      <span id="samlElafgiftStatus" style="font-size:11px;color:${feedbackColor};min-height:14px;text-align:center;">${state.lastRateFeedback}</span>
    `;
  }

  function buildBreakdownHtml(row, now = new Date()) {
    const elafgiftVal = Number(activeRates.elafgift) || 0;
    const n1Info = getN1PeriodInfo(now);
    const n1BtnHtml = `
      <button
        type="button"
        id="samlToggleN1ListBtn"
        style="appearance:none;width:100%;margin-top:10px;border:1px solid rgba(255,255,255,0.14);background:#141b30;color:#f3f6ff;border-radius:9px;padding:7px 11px;font-size:11.5px;font-weight:700;cursor:pointer;display:flex;align-items:center;justify-content:space-between;"
      >
        <span>N1 priser (6 satser · ekskl. moms)</span>
        <span style="color:#9aa6c7;">${state.showN1ListInModal ? "Skjul ▴" : "Vis ▾"}</span>
      </button>
    `;
    const n1ListHtml = state.showN1ListInModal ? buildSixN1RatesListHtml(n1Info) : "";

    if (!row) {
      return `
        <div style="display:flex;flex-direction:column;gap:6px;font-size:12px;">
          <p style="margin:0;color:#9aa6c7;">Ingen aktuel timepris fundet endnu.</p>
          ${buildCurrentN1RowHtml(n1Info)}
          ${buildElafgiftCardHtml(elafgiftVal)}
          ${n1BtnHtml}
          ${n1ListHtml}
        </div>
      `;
    }

    const c = calculateBreakdown(row.spot, now);

    return `
      <div style="display:flex;flex-direction:column;gap:6px;font-size:12px;">
        <div style="display:flex;align-items:center;justify-content:space-between;font-size:11px;color:#9aa6c7;margin-bottom:2px;">
          <span>Lige nu · ${fmtTimeOnly(now)}</span>
          <span>kr./kWh</span>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:7px 10px;border-radius:9px;background:#141b30;border:1px solid rgba(255,255,255,0.08);">
          <span style="color:#9aa6c7;">Spotpris (${AREA})</span>
          <strong style="font-variant-numeric:tabular-nums;color:#f3f6ff;">${fmtRateKr(c.spot)}</strong>
        </div>
        ${buildCurrentN1RowHtml(c.n1)}
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:9px 11px;margin-top:2px;border-radius:10px;background:rgba(0,245,212,0.1);border:1px solid rgba(0,245,212,0.34);color:#00f5d4;">
          <span style="font-weight:700;">Samlet inkl. 25 % moms</span>
          <strong style="font-size:14px;font-variant-numeric:tabular-nums;">${fmtKr(c.inclVat, 2)}</strong>
        </div>
        ${buildElafgiftCardHtml(c.elafgift)}
        ${n1BtnHtml}
        ${n1ListHtml}
      </div>
    `;
  }

  function renderModal() {
    const backdrop = ensureModal();
    backdrop.hidden = !state.modalOpen;
    backdrop.style.display = state.modalOpen ? "flex" : "none";
    if (!state.modalOpen) return;

    const now = new Date();
    const todayAnnotated = annotate(state.todayRows);
    const currentRow = findCurrentRow(todayAnnotated.items, now);
    const bodyEl = backdrop.querySelector("#samlCalcModalBody");
    const footerEl = backdrop.querySelector("#samlCalcModalFooter");

    if (bodyEl) {
      bodyEl.innerHTML = buildBreakdownHtml(currentRow, now);
    }
    if (footerEl) {
      footerEl.innerHTML = buildFooterSaveHtml();
    }

    const inputEl = bodyEl?.querySelector("#samlElafgiftInput");
    const saveAllBtn = footerEl?.querySelector("#samlSaveAllRatesBtn");
    const toggleN1Btn = bodyEl?.querySelector("#samlToggleN1ListBtn");

    inputEl?.addEventListener("focus", () => {
      state.editingElafgift = true;
      state.elafgiftDraft = inputEl.value;
    });

    inputEl?.addEventListener("input", () => {
      state.editingElafgift = true;
      state.elafgiftDraft = inputEl.value;
    });

    bodyEl?.querySelectorAll(".samlN1Input").forEach((n1Input) => {
      const n1Id = n1Input.getAttribute("data-n1-id") || "";
      n1Input.addEventListener("focus", () => {
        state.n1Drafts[n1Id] = n1Input.value;
      });
      n1Input.addEventListener("input", () => {
        state.n1Drafts[n1Id] = n1Input.value;
      });
    });

    const applyAllRates = async (ev) => {
      if (ev) ev.stopPropagation();

      const rawElafgift = inputEl
        ? inputEl.value
        : state.editingElafgift
        ? state.elafgiftDraft
        : fmtInputValue(activeRates.elafgift);
      const parsedElafgift = Number(String(rawElafgift).trim().replace(",", "."));
      if (!Number.isFinite(parsedElafgift) || parsedElafgift < 0) {
        state.lastRateFeedback = "Indtast en gyldig elafgift (0 eller højere).";
        state.lastRateFeedbackError = true;
        renderModal();
        return;
      }

      const nextN1 = {
        summer: { ...activeRates.n1.summer },
        winter: { ...activeRates.n1.winter }
      };

      const entries = getAllSixN1Entries();
      for (const item of entries) {
        const domInput = bodyEl?.querySelector(`.samlN1Input[data-n1-id="${item.id}"]`);
        const rawVal = domInput
          ? domInput.value
          : item.id in state.n1Drafts
          ? state.n1Drafts[item.id]
          : fmtInputValue(item.rateExclVat);
        const parsedVal = Number(String(rawVal).trim().replace(",", "."));
        if (!Number.isFinite(parsedVal) || parsedVal < 0) {
          state.lastRateFeedback = `Ugyldig sats for ${item.seasonName} · ${item.levelName}.`;
          state.lastRateFeedbackError = true;
          renderModal();
          return;
        }
        nextN1[item.seasonKey][item.levelKey] = parsedVal;
      }

      const res = await saveAllRates(parsedElafgift, nextN1);
      state.editingElafgift = false;
      state.elafgiftDraft = "";
      state.n1Drafts = {};
      state.lastRateFeedback = res.savedToCloud
        ? "Gemt i skyen for alle"
        : "Gemt lokalt (log ind for at gemme i skyen)";
      state.lastRateFeedbackError = false;
      state.todayRows = recalculateRows(state.todayRows);
      state.tomorrowRows = recalculateRows(state.tomorrowRows);
      renderCard();
      renderModal();
    };

    saveAllBtn?.addEventListener("click", applyAllRates);
    inputEl?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        applyAllRates(ev);
      }
    });
    bodyEl?.querySelectorAll(".samlN1Input").forEach((n1Input) => {
      n1Input.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          applyAllRates(ev);
        }
      });
    });

    toggleN1Btn?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      state.showN1ListInModal = !state.showN1ListInModal;
      renderModal();
    });
  }

  function renderCard() {
    const card = findElCard();
    if (!card) return;

    ensureCalcButton(card);

    const now = new Date();
    const todayAnnotated = annotate(state.todayRows);
    const currentRow = findCurrentRow(todayAnnotated.items, now);

    const headerPriceEl = document.getElementById("elHeaderPrice");
    if (headerPriceEl) {
      headerPriceEl.textContent = currentRow ? fmtKr(currentRow.dkk, 2) : "--";
      headerPriceEl.classList.remove("price-cheap", "price-mid", "price-high");
      if (currentRow?.tier === "cheap") headerPriceEl.classList.add("price-cheap");
      else if (currentRow?.tier === "high") headerPriceEl.classList.add("price-high");
      else headerPriceEl.classList.add("price-mid");
    }

    const nowCardEl = document.getElementById("nowCard");
    if (nowCardEl) {
      nowCardEl.classList.remove("tier-cheap", "tier-mid", "tier-high");
      if (currentRow?.tier) nowCardEl.classList.add(`tier-${currentRow.tier}`);
    }

    const nowValEl = document.getElementById("nowVal");
    const nowSlotEl = document.getElementById("nowSlot");
    const nowTierBadgeEl = document.getElementById("nowTierBadge");
    if (nowValEl) nowValEl.textContent = currentRow ? fmtKr(currentRow.dkk, 2) : "--";
    if (nowSlotEl) nowSlotEl.textContent = currentRow ? `${fmtTimeOnly(currentRow.start)}–${fmtTimeOnly(currentRow.end)}` : "--:--";
    if (nowTierBadgeEl) {
      nowTierBadgeEl.textContent = "";
      nowTierBadgeEl.style.display = "none";
    }

    const cheapCardEl = document.getElementById("cheapCard");
    const midCardEl = document.getElementById("midCard");
    const highCardEl = document.getElementById("highCard");
    if (cheapCardEl) cheapCardEl.classList.toggle("is-current-tier", currentRow?.tier === "cheap");
    if (midCardEl) midCardEl.classList.toggle("is-current-tier", currentRow?.tier === "mid");
    if (highCardEl) highCardEl.classList.toggle("is-current-tier", currentRow?.tier === "high");

    const cheapValEl = document.getElementById("cheapVal");
    const cheapSlotEl = document.getElementById("cheapSlot");
    if (cheapValEl) cheapValEl.textContent = rangeText(todayAnnotated.cheap);
    if (cheapSlotEl) cheapSlotEl.textContent = intervalsText(todayAnnotated.cheap);

    const midValEl = document.getElementById("midVal");
    const midSlotEl = document.getElementById("midSlot");
    if (midValEl) midValEl.textContent = rangeText(todayAnnotated.mid);
    if (midSlotEl) midSlotEl.textContent = intervalsText(todayAnnotated.mid);

    const highValEl = document.getElementById("highVal");
    const highSlotEl = document.getElementById("highSlot");
    if (highValEl) highValEl.textContent = rangeText(todayAnnotated.high);
    if (highSlotEl) highSlotEl.textContent = intervalsText(todayAnnotated.high);

    const pastItems = [];
    const activeItems = [];
    todayAnnotated.items.forEach((r) => {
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

    const hoursListEl = document.getElementById("hoursList");
    if (hoursListEl) {
      hoursListEl.innerHTML = activeItems.map((item) => hourCardHtml(item.row, item.isNow, false)).join("");
    }

    const tmOverviewEl = document.getElementById("tomorrowOverview");
    const tmListEl = document.getElementById("tomorrowHoursList");
    if (state.tomorrowRows.length > 0) {
      const tmAnnotated = annotate(state.tomorrowRows);
      if (tmOverviewEl) {
        tmOverviewEl.innerHTML = `
          <div class="tomorrow-title">I morgen</div>
          <div class="tomorrow-tiers">
            <div class="tm-tier cheap"><span class="tm-lbl">Billigst:</span> ${rangeText(tmAnnotated.cheap)} (${intervalsText(tmAnnotated.cheap)})</div>
            <div class="tm-tier mid"><span class="tm-lbl">Mellem:</span> ${rangeText(tmAnnotated.mid)} (${intervalsText(tmAnnotated.mid)})</div>
            <div class="tm-tier high"><span class="tm-lbl">Høj:</span> ${rangeText(tmAnnotated.high)} (${intervalsText(tmAnnotated.high)})</div>
          </div>
        `;
      }
      if (tmListEl) {
        tmListEl.innerHTML = tmAnnotated.items.map((r) => hourCardHtml(r, false, false)).join("");
      }
    } else {
      if (tmOverviewEl) {
        tmOverviewEl.innerHTML = `<div class="tomorrow-title">I morgen</div><div>Ikke offentliggjort endnu (vises typisk efter kl. 13:00).</div>`;
      }
      if (tmListEl) tmListEl.innerHTML = "";
    }

    const statusEl = document.getElementById("statusMsg");
    if (statusEl) {
      const baseText = state.loading
        ? "Henter priser..."
        : `Opdateret ${fmtTimeOnly(state.lastUpdatedAt)}`;
      statusEl.textContent = state.lastError ? `${baseText} · ${state.lastError}` : baseText;
    }

    const isEditingAnyN1 = Object.keys(state.n1Drafts).length > 0;
    if (state.modalOpen && !state.editingElafgift && !isEditingAnyN1) {
      renderModal();
    }
  }

  async function loadPrices(force = false) {
    const now = new Date();
    const todayKey = toDayKey(now);
    const tomorrowDate = addDays(now, 1);
    const tomorrowKey = toDayKey(tomorrowDate);

    if (!force && state.todayKey === todayKey && state.todayRows.length && state.tomorrowKey === tomorrowKey) {
      renderCard();
      return;
    }

    state.loading = true;
    state.lastError = "";
    renderCard();

    const [todayRes, tomorrowRes] = await Promise.all([
      fetchDay(now),
      fetchDay(tomorrowDate)
    ]);

    state.todayKey = todayKey;
    state.tomorrowKey = tomorrowKey;
    state.todayRows = todayRes.rows;
    state.tomorrowRows = tomorrowRes.missing ? [] : tomorrowRes.rows;
    state.loading = false;
    state.lastUpdatedAt = new Date();
    state.lastError = todayRes.error || tomorrowRes.error || "";

    renderCard();
  }

  function tickMinute() {
    const now = new Date();
    const minuteKey = `${toDayKey(now)} ${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
    if (minuteKey !== state.lastMinuteKey) {
      state.lastMinuteKey = minuteKey;
      renderCard();
    }
    if (toDayKey(now) !== state.todayKey) {
      loadPrices(true);
    }
  }

  window.samlTogglePower = function (ev) {
    if (ev && ev.stopPropagation) ev.stopPropagation();
    const box = document.getElementById("powerBox");
    const btn = document.getElementById("openBtn");
    if (!box || !btn) return;
    const isOpen = box.classList.toggle("is-open");
    btn.textContent = isOpen ? "Luk ▴" : "Åbn ▾";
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

  window.samlLoadPrices = loadPrices;

  function init() {
    if (state.initialized) return;
    state.initialized = true;

    loadPrices(true);
    initCloudSync();
    window.addEventListener("load", initCloudSync, { once: true });
    setInterval(tickMinute, 15 * 1000);
    setInterval(() => loadPrices(false), REFRESH_INTERVAL_MS);

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        tickMinute();
        loadPrices(false);
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
