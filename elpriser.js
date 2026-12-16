// elpriser.js — SAML (Samlet elpris inkl. moms, glas-prisur, Lav/Mellem/Høj og sky-synk)
(() => {
  "use strict";

  const AREA = "DK1";
  const REFRESH_INTERVAL_MS = 15 * 60 * 1000;
  const STORAGE_KEY_RATES = "saml_elpriser_rates_v4";
  const MAX_ELAPSED_HOUR_MS = 30 * 60 * 1000;

  // Alle satser er ekskl. moms (kr./kWh); moms (25 %) lægges på til sidst
  const DEFAULT_RATES = {
    elafgift: 0.008,
    energinet: {
      systemTariff: 0.072,
      transmissionTariff: 0.043
    },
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
      energinet: { ...DEFAULT_RATES.energinet },
      n1: {
        summer: { ...DEFAULT_RATES.n1.summer },
        winter: { ...DEFAULT_RATES.n1.winter }
      },
      vatMultiplier: DEFAULT_RATES.vatMultiplier
    };
  }

  function parseDecimalString(raw) {
    if (typeof raw === "number") {
      return Number.isFinite(raw) ? raw : NaN;
    }
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed === "") return NaN;
      return Number(trimmed.replace(",", "."));
    }
    return NaN;
  }

  function parseRateNumber(raw, fallback) {
    const n = parseDecimalString(raw);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  }

  function normalizeRates(parsed) {
    const base = cloneDefaultRates();
    if (!parsed || typeof parsed !== "object") return base;
    return {
      elafgift: parseRateNumber(parsed.elafgift, base.elafgift),
      energinet: {
        systemTariff: parseRateNumber(
          parsed.energinet?.systemTariff,
          base.energinet.systemTariff
        ),
        transmissionTariff: parseRateNumber(
          parsed.energinet?.transmissionTariff,
          base.energinet.transmissionTariff
        )
      },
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

  const state = {
    todayRows: [],
    tomorrowRows: [],
    todayKey: "",
    tomorrowKey: "",
    clockDay: "today", // "today" | "tomorrow"
    selectedHour: null, // 0..23; null => følger aktuel time på "today" eller første time på "tomorrow"
    modalOpen: false,
    showManualRatesInModal: false,
    manualDrafts: {},
    n1Drafts: {},
    lastRateFeedback: "",
    lastRateFeedbackError: false,
    lastMinuteKey: "",
    loading: false,
    lastError: "",
    lastUpdatedAt: null,
    initialized: false
  };

  function hasActiveDrafts() {
    return (
      Object.keys(state.manualDrafts).length > 0 ||
      Object.keys(state.n1Drafts).length > 0
    );
  }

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
        if (state.modalOpen && !hasActiveDrafts()) {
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
    }
  }

  async function saveAllRates(newElafgift, newEnerginet, newN1) {
    activeRates = normalizeRates({
      ...activeRates,
      elafgift: newElafgift,
      energinet: newEnerginet,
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
    if (!Number.isFinite(val)) return "0";
    return String(val).replace(".", ",");
  }

  function fmtTimeOnly(d) {
    if (!(d instanceof Date) || Number.isNaN(d.getTime())) return "--:--";
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function formatEndHour(row) {
    if (!row || !(row.start instanceof Date) || !(row.end instanceof Date)) return "";
    return row.end.getHours() === 0 && row.end.getDate() !== row.start.getDate()
      ? "24"
      : pad2(row.end.getHours());
  }

  function fmtHourSpan(row) {
    if (!row || !(row.start instanceof Date) || !(row.end instanceof Date)) return "";
    return `${pad2(row.start.getHours())}–${formatEndHour(row)}`;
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

  function priceTierTheme(tier) {
    if (tier === "cheap") {
      return {
        color: "#2ee59d",
        bg: "rgba(46, 229, 157, 0.12)",
        border: "rgba(46, 229, 157, 0.38)"
      };
    }
    if (tier === "high") {
      return {
        color: "#ff5c77",
        bg: "rgba(255, 92, 119, 0.12)",
        border: "rgba(255, 92, 119, 0.38)"
      };
    }
    if (tier === "mid") {
      return {
        color: "#ffd166",
        bg: "rgba(255, 209, 102, 0.12)",
        border: "rgba(255, 209, 102, 0.36)"
      };
    }
    return {
      color: "#f3f6ff",
      bg: "#141b30",
      border: "rgba(255, 255, 255, 0.14)"
    };
  }

  function calculateBreakdown(spotExclVat, dateObj = new Date()) {
    const parsedSpot = Number(spotExclVat);
    const spot = Number.isFinite(parsedSpot) ? parsedSpot : 0;
    const elafgift = Number(activeRates.elafgift) || 0;
    const systemTariff = Number(activeRates.energinet?.systemTariff) || 0;
    const transmissionTariff = Number(activeRates.energinet?.transmissionTariff) || 0;
    const energinetTotal = systemTariff + transmissionTariff;
    const n1 = getN1PeriodInfo(dateObj);
    const exclVat = spot + elafgift + energinetTotal + n1.rateExclVat;
    const inclVat = exclVat * activeRates.vatMultiplier;
    return {
      dateObj,
      spot,
      elafgift,
      systemTariff,
      transmissionTariff,
      energinetTotal,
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

  function resolveThirdsTier(value, values) {
    if (typeof value !== "number" || Number.isNaN(value) || !Array.isArray(values) || !values.length) {
      return "mid";
    }
    const minV = Math.min(...values);
    const maxV = Math.max(...values);
    const span = maxV - minV;
    if (span === 0) return "cheap";
    const cMax = minV + span / 3;
    const mMax = minV + (span * 2) / 3;
    if (value <= cMax) return "cheap";
    if (value > mMax) return "high";
    return "mid";
  }

  function annotate(rows) {
    if (!Array.isArray(rows) || !rows.length) {
      return { items: [], cheap: [], mid: [], high: [] };
    }
    const totalVals = rows.map((r) => r.dkk);
    const spotVals = rows.map((r) => r.spot);

    const items = rows.map((r) => ({
      ...r,
      tier: resolveThirdsTier(r.dkk, totalVals),
      spotTier: resolveThirdsTier(r.spot, spotVals)
    }));

    return {
      items,
      cheap: items.filter((r) => r.tier === "cheap"),
      mid: items.filter((r) => r.tier === "mid"),
      high: items.filter((r) => r.tier === "high")
    };
  }

  // En time er gyldig, så længe der højst er gået 30 minutter siden timens start
  function isRowWithinThirtyMinRule(row, now = new Date()) {
    if (!row || !(row.start instanceof Date)) return false;
    const elapsedMs = now.getTime() - row.start.getTime();
    return elapsedMs <= MAX_ELAPSED_HOUR_MS;
  }

  function getWindowEndHourOnDay(lastRow) {
    if (!lastRow || !(lastRow.start instanceof Date) || !(lastRow.end instanceof Date)) {
      return 24;
    }
    const sameDay =
      lastRow.end.getFullYear() === lastRow.start.getFullYear() &&
      lastRow.end.getMonth() === lastRow.start.getMonth() &&
      lastRow.end.getDate() === lastRow.start.getDate();
    return sameDay ? lastRow.end.getHours() : 24;
  }

  function findBestConsecutiveWindow(rows, spanHours, maxEndHour = null) {
    if (!Array.isArray(rows) || rows.length < spanHours) return null;
    let best = null;

    for (let i = 0; i <= rows.length - spanHours; i++) {
      const slice = rows.slice(i, i + spanHours);
      let isConsecutive = true;
      for (let j = 1; j < slice.length; j++) {
        const diffMin = (slice[j].start.getTime() - slice[j - 1].end.getTime()) / 60000;
        if (Math.abs(diffMin) > 5) {
          isConsecutive = false;
          break;
        }
      }
      if (!isConsecutive) continue;

      const first = slice[0];
      const last = slice[slice.length - 1];
      if (typeof maxEndHour === "number") {
        const endHourVal = getWindowEndHourOnDay(last);
        if (endHourVal > maxEndHour) continue;
      }

      const avgDkk = slice.reduce((sum, r) => sum + r.dkk, 0) / spanHours;
      if (!best || avgDkk < best.avgDkk) {
        best = {
          slice,
          first,
          last,
          avgDkk
        };
      }
    }

    return best;
  }

  function formatWindowWithAvg(win) {
    if (!win) return "";
    const span = `kl. ${pad2(win.first.start.getHours())}–${formatEndHour(win.last)}`;
    return `${span} · gns. ${fmtKr(win.avgDkk, 2)}`;
  }

  function isRedundantAgainstReference(candidateWin, refWin) {
    if (!candidateWin || !refWin) return false;
    const diffHours = Math.abs(candidateWin.first.start.getTime() - refWin.first.start.getTime()) / 3600000;
    return diffHours <= 1.05;
  }

  function buildRecommendationHtml(todayItems, tomorrowItems, hasTomorrow, now = new Date()) {
    const todayKey = toDayKey(now);
    const tomorrowKey = toDayKey(addDays(now, 1));

    const eligibleTodayRows = todayItems.filter(
      (r) => toDayKey(r.start) === todayKey && isRowWithinThirtyMinRule(r, now)
    );
    const eligibleTomorrowRows = hasTomorrow
      ? tomorrowItems.filter(
          (r) => toDayKey(r.start) === tomorrowKey && isRowWithinThirtyMinRule(r, now)
        )
      : [];
    const eligibleCombinedRows = [...eligibleTodayRows, ...eligibleTomorrowRows];

    const bestOverall4 = findBestConsecutiveWindow(eligibleCombinedRows, 4, null);
    if (!bestOverall4) {
      return `
        <div class="saml-rec-box" aria-live="polite">
          <div class="saml-rec-title">Bedste 4 timer</div>
          <div class="saml-rec-line is-sub">Ingen prisdata tilgængelig til anbefaling endnu.</div>
        </div>
      `;
    }

    const horizonLabel = eligibleTomorrowRows.length > 0
      ? "Til i morgen midnat"
      : "Resten af dagen";

    const topLineHtml = `
      <div class="saml-rec-line is-primary">
        <strong>${horizonLabel}:</strong> ${formatWindowWithAvg(bestOverall4)}
      </div>
    `;

    const currentHour = now.getHours();
    const isBefore13 = currentHour < 13;
    const isFrom12 = currentHour >= 12;

    const rawBefore14 = isBefore13 ? findBestConsecutiveWindow(eligibleTodayRows, 4, 14) : null;
    const rawBefore22 = isFrom12 ? findBestConsecutiveWindow(eligibleTodayRows, 4, 22) : null;

    const validBefore14 =
      rawBefore14 && !isRedundantAgainstReference(rawBefore14, bestOverall4)
        ? rawBefore14
        : null;

    const validBefore22 =
      rawBefore22 &&
      !isRedundantAgainstReference(rawBefore22, bestOverall4) &&
      !isRedundantAgainstReference(rawBefore22, validBefore14)
        ? rawBefore22
        : null;

    const subLines = [];
    if (validBefore14) {
      subLines.push(
        `<div class="saml-rec-line is-sub">Inden kl. 14.00: ${formatWindowWithAvg(validBefore14)}</div>`
      );
    }
    if (validBefore22) {
      subLines.push(
        `<div class="saml-rec-line is-sub">Inden kl. 22.00: ${formatWindowWithAvg(validBefore22)}</div>`
      );
    }

    return `
      <div class="saml-rec-box" aria-live="polite">
        <div class="saml-rec-title">Bedste 4 timer</div>
        ${topLineHtml}
        ${subLines.join("")}
      </div>
    `;
  }

  function rangePlainText(list) {
    if (!Array.isArray(list) || !list.length) return "--";
    const vals = list.map((x) => x.dkk);
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    if (typeof lo !== "number" || Number.isNaN(lo) || typeof hi !== "number" || Number.isNaN(hi)) {
      return "--";
    }
    const loStr = lo.toFixed(2).replace(".", ",");
    if (lo === hi) {
      return loStr;
    }
    const hiStr = hi.toFixed(2).replace(".", ",");
    return `${loStr}–${hiStr}`;
  }

  function rangeText(list) {
    return rangePlainText(list);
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
        const hEnd = formatEndHour({ start: g[0].start, end: g[g.length - 1].end });
        return hStart === hEnd ? hStart : `${hStart}–${hEnd}`;
      })
      .join(", ");
  }

  function polarToCartesian(cx, cy, r, angleDeg) {
    const rad = ((angleDeg - 90) * Math.PI) / 180;
    return {
      x: cx + r * Math.cos(rad),
      y: cy + r * Math.sin(rad)
    };
  }

  function ringSectorPath(cx, cy, rInner, rOuter, startAngle, endAngle) {
    const outerStart = polarToCartesian(cx, cy, rOuter, startAngle);
    const outerEnd = polarToCartesian(cx, cy, rOuter, endAngle);
    const innerEnd = polarToCartesian(cx, cy, rInner, endAngle);
    const innerStart = polarToCartesian(cx, cy, rInner, startAngle);
    const largeArc = endAngle - startAngle > 180 ? 1 : 0;

    return [
      `M ${outerStart.x.toFixed(2)} ${outerStart.y.toFixed(2)}`,
      `A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${outerEnd.x.toFixed(2)} ${outerEnd.y.toFixed(2)}`,
      `L ${innerEnd.x.toFixed(2)} ${innerEnd.y.toFixed(2)}`,
      `A ${rInner} ${rInner} 0 ${largeArc} 0 ${innerStart.x.toFixed(2)} ${innerStart.y.toFixed(2)}`,
      "Z"
    ].join(" ");
  }

  function pointerTrianglePoints(cx, cy, rTip, rBase, angleDeg) {
    const tip = polarToCartesian(cx, cy, rTip, angleDeg);
    const left = polarToCartesian(cx, cy, rBase, angleDeg - 4.2);
    const right = polarToCartesian(cx, cy, rBase, angleDeg + 4.2);
    return `${tip.x.toFixed(2)},${tip.y.toFixed(2)} ${left.x.toFixed(2)},${left.y.toFixed(2)} ${right.x.toFixed(2)},${right.y.toFixed(2)}`;
  }

  function buildClockSvgHtml(items, now, isToday) {
    const cx = 140;
    const cy = 140;
    const rOuter = 102;
    const rInner = 59;
    const rTickLabel = 123;
    const stepDeg = 360 / 24;

    const currentRow = isToday ? findCurrentRow(items, now) : null;
    const nowHour = currentRow ? currentRow.start.getHours() : now.getHours();
    const defaultHour = isToday
      ? nowHour
      : (items[0]?.start?.getHours() ?? 0);

    const activeHour =
      typeof state.selectedHour === "number" && state.selectedHour >= 0 && state.selectedHour <= 23
        ? state.selectedHour
        : defaultHour;

    const isAtNow = Boolean(isToday && activeHour === nowHour);

    const byHour = new Map();
    items.forEach((r) => {
      if (r?.start instanceof Date) {
        byHour.set(r.start.getHours(), r);
      }
    });

    const sectors = [];
    const nowSectors = [];
    const tickLabels = [];

    for (let h = 0; h < 24; h++) {
      const startDeg = h * stepDeg + 1.25;
      const endDeg = (h + 1) * stepDeg - 1.25;
      const row = byHour.get(h) || null;
      const tier = row?.tier || "mid";
      const isNow = Boolean(isToday && row && now >= row.start && now < row.end);
      const isPast = Boolean(isToday && row && !isNow && now >= row.end);
      const isSelected = h === activeHour;

      const sectorClasses = ["clock-sector", `tier-${tier}`];
      if (isPast) sectorClasses.push("is-past");
      if (isNow) sectorClasses.push("is-now");
      if (isSelected) sectorClasses.push("is-selected");

      const dAttr = ringSectorPath(cx, cy, rInner, rOuter, startDeg, endDeg);
      const spanText = `${pad2(h)}–${pad2((h + 1) % 24)}`;
      const priceText = row ? fmtKr(row.dkk, 2) : "--";

      const sectorMarkup = `<path class="${sectorClasses.join(" ")}" data-clock-hour="${h}" d="${dAttr}" role="button" tabindex="0" aria-label="Kl. ${spanText}: ${priceText}"></path>`;

      if (isNow) {
        nowSectors.push(sectorMarkup);
      } else {
        sectors.push(sectorMarkup);
      }

      if (h % 2 === 0) {
        const boundaryDeg = h * stepDeg;
        const pos = polarToCartesian(cx, cy, rTickLabel, boundaryDeg);
        const prevRow = byHour.get((h + 23) % 24) || null;
        const nextRow = row;
        const prevPast = Boolean(isToday && prevRow && now >= prevRow.end);
        const nextPast = Boolean(isToday && nextRow && now >= nextRow.end);
        const isBoundaryPast = Boolean(isToday && prevPast && nextPast);
        const isBoundaryNow = Boolean(
          isToday &&
          ((prevRow && now >= prevRow.start && now < prevRow.end) ||
            (nextRow && now >= nextRow.start && now < nextRow.end))
        );
        const isBoundarySelected = h === activeHour || (h + 1) % 24 === activeHour;

        const lblClasses = ["clock-hour-label"];
        if (isBoundaryPast) lblClasses.push("is-past");
        if (isBoundaryNow) lblClasses.push("is-now");
        if (isBoundarySelected) lblClasses.push("is-selected");
        tickLabels.push(
          `<text class="${lblClasses.join(" ")}" x="${pos.x.toFixed(1)}" y="${pos.y.toFixed(1)}">${pad2(h)}</text>`
        );
      }
    }

    const pointerHour = isToday ? nowHour : activeHour;
    const pointerMidDeg = pointerHour * stepDeg + stepDeg / 2;
    const pointerPts = pointerTrianglePoints(cx, cy, rOuter + 2, rOuter + 8.5, pointerMidDeg);

    const focusRow = byHour.get(activeHour) || currentRow || items[0] || null;
    const focusTier = focusRow?.tier || "mid";
    const focusSpan = focusRow
      ? fmtHourSpan(focusRow)
      : `${pad2(activeHour)}–${pad2((activeHour + 1) % 24)}`;
    const focusPrice = focusRow ? fmtKr(focusRow.dkk, 2) : "--";

    const jumpToNowHtml = isAtNow
      ? ""
      : `<button type="button" class="clock-glass-now-btn" data-clock-now="1">Hop til nu</button>`;

    return `
      <div class="price-clock-wrap">
        <div class="price-clock-stage">
          <svg class="price-clock-svg" viewBox="0 0 280 280" aria-label="24-timers elprisur">
            <defs>
              <radialGradient id="samlClockBevelGrad" cx="50%" cy="35%" r="65%">
                <stop offset="0%" stop-color="#ffffff" stop-opacity="0.08"></stop>
                <stop offset="72%" stop-color="#000000" stop-opacity="0.12"></stop>
                <stop offset="100%" stop-color="#000000" stop-opacity="0.55"></stop>
              </radialGradient>
            </defs>
            <circle class="clock-outer-ring" cx="${cx}" cy="${cy}" r="${rOuter + 8}"></circle>
            <circle class="clock-outer-ring" cx="${cx}" cy="${cy}" r="${rOuter + 8}" fill="url(#samlClockBevelGrad)"></circle>
            <circle class="clock-well-ring" cx="${cx}" cy="${cy}" r="${rInner - 1}"></circle>
            ${sectors.join("")}
            ${nowSectors.join("")}
            <polygon class="clock-pointer" points="${pointerPts}"></polygon>
            ${tickLabels.join("")}
          </svg>
          <div class="clock-glass-core tier-${focusTier}${isAtNow ? "" : " has-now-btn"}" aria-live="polite">
            <div class="clock-center-span">${focusSpan}</div>
            <div class="clock-center-price">${focusPrice}</div>
            ${jumpToNowHtml}
          </div>
        </div>
      </div>
    `;
  }

  function buildClockTierSummaryHtml(annotated) {
    const tiers = [
      { key: "cheap", list: annotated.cheap },
      { key: "mid", list: annotated.mid },
      { key: "high", list: annotated.high }
    ];

    return `
      <div class="clock-tier-stack" aria-label="Prisniveauer i morgen">
        ${tiers
          .map((t) => {
            const firstHour = t.list?.[0]?.start instanceof Date ? t.list[0].start.getHours() : null;
            const hasHours = typeof firstHour === "number";
            const plainRange = rangePlainText(t.list);
            return `
              <button
                type="button"
                class="clock-tier-box tier-${t.key}"
                data-clock-tier-jump="${hasHours ? firstHour : ""}"
                ${hasHours ? "" : "disabled"}
                aria-label="${plainRange}"
              >
                <span class="clock-tier-range">${plainRange}</span>
              </button>
            `;
          })
          .join("")}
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

  function ensureModalStyles() {
    if (document.getElementById("samlCalcModalStyle")) return;
    const style = document.createElement("style");
    style.id = "samlCalcModalStyle";
    style.textContent = `
      @keyframes samlNowSoftFlash {
        0%, 100% {
          fill-opacity: 0.45;
          filter: drop-shadow(0 0 0 transparent);
        }
        50% {
          fill-opacity: 1;
          filter: drop-shadow(0 0 6px currentColor);
        }
      }
      #hoursList .price-clock-svg .clock-sector.is-now.tier-cheap {
        color: #2ee59d;
      }
      #hoursList .price-clock-svg .clock-sector.is-now.tier-mid {
        color: #ffd166;
      }
      #hoursList .price-clock-svg .clock-sector.is-now.tier-high {
        color: #ff5c77;
      }
      #hoursList .price-clock-svg .clock-sector.is-now {
        animation: samlNowSoftFlash 2.2s ease-in-out infinite !important;
      }
      @media (prefers-reduced-motion: reduce) {
        #hoursList .price-clock-svg .clock-sector.is-now {
          animation: none !important;
          fill-opacity: 1;
        }
      }
      #hoursList .clock-toolbar.has-tomorrow-tiers {
        display: flex !important;
        flex-direction: row !important;
        flex-wrap: nowrap !important;
        align-items: center !important;
        justify-content: flex-start !important;
        gap: 6px !important;
      }
      #hoursList .clock-toolbar.has-tomorrow-tiers .clock-day-switch {
        flex: 0 0 auto !important;
        flex-shrink: 0 !important;
      }
      #hoursList .clock-toolbar.has-tomorrow-tiers .clock-tier-stack {
        display: flex !important;
        flex-direction: row !important;
        flex-wrap: nowrap !important;
        align-items: center !important;
        flex: 0 1 auto !important;
        width: auto !important;
        max-width: 100% !important;
        min-width: 0 !important;
        gap: 4px !important;
      }
      #hoursList .clock-toolbar.has-tomorrow-tiers .clock-tier-box {
        display: inline-flex !important;
        flex-direction: row !important;
        align-items: center !important;
        justify-content: center !important;
        min-height: 24px !important;
        padding: 3px 7px !important;
        border-radius: 7px !important;
        gap: 0 !important;
        box-shadow: none !important;
        filter: none !important;
        outline: none !important;
      }
      #hoursList .clock-toolbar.has-tomorrow-tiers .clock-tier-box.is-active {
        box-shadow: none !important;
        filter: none !important;
      }
      #hoursList .clock-toolbar.has-tomorrow-tiers .clock-tier-range {
        font-size: 0.7rem !important;
        line-height: 1.15 !important;
        white-space: nowrap !important;
      }
      .saml-rec-box {
        margin: 8px 0 10px;
        padding: 8px 11px;
        border-radius: 10px;
        background: #141b30;
        border: 1px solid rgba(255, 255, 255, 0.09);
        color: #f3f6ff;
        font-size: 11.5px;
        line-height: 1.4;
        display: flex;
        flex-direction: column;
        gap: 3px;
      }
      .saml-rec-title {
        font-size: 11px;
        font-weight: 800;
        letter-spacing: 0.02em;
        color: #00f5d4;
      }
      .saml-rec-line.is-primary strong {
        color: #f3f6ff;
        font-weight: 700;
      }
      .saml-rec-line.is-sub {
        color: #9aa6c7;
        font-size: 11px;
      }
      .saml-modal-backdrop {
        position: fixed;
        inset: 0;
        z-index: 9999;
        display: none;
        align-items: center;
        justify-content: center;
        padding: 16px;
        background: rgba(7, 9, 17, 0.82);
        backdrop-filter: blur(5px);
      }
      .saml-modal-backdrop.is-open {
        display: flex;
      }
      .saml-modal-dialog {
        width: 100%;
        max-width: 440px;
        max-height: 88vh;
        display: flex;
        flex-direction: column;
        border-radius: 14px;
        border: 1px solid rgba(0, 245, 212, 0.34);
        background: #0e1322;
        color: #f3f6ff;
        box-shadow: 0 20px 50px rgba(0, 0, 0, 0.72);
        overflow: hidden;
      }
      .saml-modal-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 12px 16px;
        background: #141b30;
        border-bottom: 1px solid rgba(255, 255, 255, 0.1);
        flex-shrink: 0;
      }
      .saml-modal-title {
        margin: 0;
        font-size: 14px;
        font-weight: 800;
        letter-spacing: 0.02em;
        color: #f3f6ff;
      }
      .saml-modal-close {
        appearance: none;
        border: 1px solid rgba(255, 255, 255, 0.16);
        background: rgba(255, 255, 255, 0.06);
        color: #f3f6ff;
        border-radius: 8px;
        padding: 4px 10px;
        font-size: 12px;
        font-weight: 700;
        cursor: pointer;
        touch-action: manipulation;
      }
      .saml-modal-body {
        padding: 14px 16px;
        overflow-y: auto;
        flex: 1;
        min-height: 0;
      }
      .saml-modal-footer {
        padding: 10px 16px 14px;
        background: #141b30;
        border-top: 1px solid rgba(255, 255, 255, 0.1);
        display: none;
        flex-direction: column;
        gap: 6px;
        flex-shrink: 0;
      }
      .saml-modal-footer.is-visible {
        display: flex;
      }
      .saml-calc-stack {
        display: flex;
        flex-direction: column;
        gap: 6px;
        font-size: 12px;
      }
      .saml-calc-meta {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 11px;
        color: #9aa6c7;
        margin-bottom: 2px;
      }
      .saml-calc-muted {
        margin: 0;
        color: #9aa6c7;
      }
      .saml-calc-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 7px 10px;
        border-radius: 9px;
        background: var(--row-bg, #141b30);
        border: 1px solid var(--row-border, rgba(255, 255, 255, 0.08));
        color: var(--row-color, #f3f6ff);
      }
      .saml-calc-row-col {
        display: flex;
        flex-direction: column;
        gap: 1px;
        min-width: 0;
      }
      .saml-calc-row-label {
        font-weight: 600;
        white-space: nowrap;
      }
      .saml-calc-row-sub {
        font-size: 10.5px;
        color: #9aa6c7;
      }
      .saml-calc-row.has-theme .saml-calc-row-sub {
        color: inherit;
        opacity: 0.85;
      }
      .saml-calc-row-val {
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      .saml-calc-n1 {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 8px 10px;
        border-radius: 10px;
        background: var(--row-bg);
        border: 1px solid var(--row-border);
        color: var(--row-color);
      }
      .saml-calc-n1-title {
        font-size: 12px;
        font-weight: 700;
        white-space: nowrap;
      }
      .saml-calc-n1-sub {
        font-size: 10.5px;
        opacity: 0.85;
      }
      .saml-calc-n1-val {
        font-size: 12.5px;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      .saml-calc-total {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 9px 11px;
        margin-top: 2px;
        border-radius: 10px;
        background: var(--row-bg);
        border: 1px solid var(--row-border);
        color: var(--row-color);
      }
      .saml-calc-total-label {
        font-weight: 700;
      }
      .saml-calc-total-val {
        font-size: 14px;
        font-variant-numeric: tabular-nums;
      }
      .saml-manual-toggle {
        appearance: none;
        width: 100%;
        margin-top: 8px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: #141b30;
        color: #f3f6ff;
        border-radius: 9px;
        padding: 8px 11px;
        font-size: 11.5px;
        font-weight: 700;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: space-between;
        touch-action: manipulation;
      }
      .saml-manual-toggle-state {
        color: #9aa6c7;
      }
      .saml-manual-panel {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin-top: 8px;
      }
      .saml-rate-card {
        padding: 9px 11px;
        border-radius: 10px;
        background: #141b30;
        border: 1px solid rgba(255, 255, 255, 0.09);
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .saml-rate-card-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 2px;
      }
      .saml-rate-card-title {
        font-size: 11px;
        font-weight: 700;
        color: #00f5d4;
      }
      .saml-rate-card-unit {
        font-size: 10px;
        color: #9aa6c7;
      }
      .saml-manual-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 5px 0;
        border-top: 1px solid rgba(255, 255, 255, 0.05);
      }
      .saml-manual-row.is-first {
        padding-top: 2px;
        border-top: none;
      }
      .saml-manual-label {
        font-size: 11.5px;
        font-weight: 600;
        color: #f3f6ff;
        white-space: nowrap;
        cursor: pointer;
      }
      .saml-input-box {
        display: inline-flex;
        align-items: center;
        border-radius: 7px;
        border: 1px solid rgba(255, 255, 255, 0.16);
        background: #070911;
        overflow: hidden;
      }
      .saml-input-box input {
        padding: 3px 5px;
        border: none;
        background: transparent;
        color: #f3f6ff;
        font-size: 11.5px;
        font-weight: 700;
        text-align: right;
        font-variant-numeric: tabular-nums;
        outline: none;
      }
      .saml-input-box .samlManualRateInput {
        width: 72px;
      }
      .saml-input-box .samlN1Input {
        width: 68px;
      }
      .saml-input-suffix {
        padding: 3px 6px 3px 1px;
        font-size: 10.5px;
        color: #9aa6c7;
      }
      .saml-n1-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
        gap: 8px;
        margin-top: 4px;
      }
      .saml-n1-season {
        display: flex;
        flex-direction: column;
        gap: 5px;
        padding: 9px 10px;
        border-radius: 10px;
        background: #0e1322;
        border: 1px solid rgba(255, 255, 255, 0.08);
      }
      .saml-n1-season-title {
        font-size: 11px;
        font-weight: 700;
        color: #9aa6c7;
        margin-bottom: 1px;
      }
      .saml-n1-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 4px 0;
        border-top: 1px solid rgba(255, 255, 255, 0.05);
      }
      .saml-n1-name {
        font-size: 11.5px;
        font-weight: 600;
        color: #f3f6ff;
        white-space: nowrap;
      }
      .saml-n1-name.is-current {
        font-weight: 700;
        color: #00f5d4;
      }
      .saml-n1-hours {
        font-size: 10px;
        color: #9aa6c7;
      }
      .saml-save-btn {
        appearance: none;
        width: 100%;
        border: 1px solid rgba(0, 245, 212, 0.42);
        background: rgba(0, 245, 212, 0.14);
        color: #00f5d4;
        border-radius: 9px;
        padding: 8px 12px;
        font-size: 12px;
        font-weight: 700;
        cursor: pointer;
        touch-action: manipulation;
      }
      .saml-rate-status {
        font-size: 11px;
        color: #00f5d4;
        text-align: center;
      }
      .saml-rate-status.is-error {
        color: #ffd166;
      }
    `;
    document.head.appendChild(style);
  }

  function setModalOpen(open) {
    state.modalOpen = Boolean(open);
    if (!state.modalOpen) {
      state.manualDrafts = {};
      state.n1Drafts = {};
      state.lastRateFeedback = "";
      state.lastRateFeedbackError = false;
    }
    renderModal();
  }

  function bindPricePillToCalc(card) {
    const pill =
      (card && card.querySelector("#elHeaderPrice")) ||
      document.getElementById("elHeaderPrice");
    if (!pill) return;

    pill.classList.add("is-clickable");
    pill.setAttribute("role", "button");
    if (!pill.hasAttribute("tabindex")) {
      pill.setAttribute("tabindex", "0");
    }
    pill.setAttribute("title", "Åbn elpris-beregning");
    pill.setAttribute("aria-label", "Åbn elpris-beregning");

    if (pill.dataset.calcBound === "1") return;
    pill.dataset.calcBound = "1";

    pill.addEventListener("click", (ev) => {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      setModalOpen(true);
    });

    pill.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        if (ev && ev.stopPropagation) ev.stopPropagation();
        setModalOpen(true);
      }
    });
  }

  function ensureModal() {
    ensureModalStyles();
    let backdrop = document.getElementById("samlCalcModalBackdrop");
    if (backdrop) return backdrop;

    backdrop = document.createElement("div");
    backdrop.id = "samlCalcModalBackdrop";
    backdrop.className = "saml-modal-backdrop";
    backdrop.hidden = true;

    backdrop.innerHTML = `
      <div id="samlCalcModalDialog" class="saml-modal-dialog" role="dialog" aria-modal="true" aria-labelledby="samlCalcModalTitle">
        <div class="saml-modal-header">
          <h3 id="samlCalcModalTitle" class="saml-modal-title">Elpris-beregning</h3>
          <button type="button" id="samlCalcCloseBtn" class="saml-modal-close" aria-label="Luk">Luk</button>
        </div>
        <div id="samlCalcModalBody" class="saml-modal-body"></div>
        <div id="samlCalcModalFooter" class="saml-modal-footer"></div>
      </div>
    `;
    document.body.appendChild(backdrop);

    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) {
        setModalOpen(false);
      }
    });

    backdrop.querySelector("#samlCalcCloseBtn")?.addEventListener("click", (ev) => {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      setModalOpen(false);
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && state.modalOpen) {
        setModalOpen(false);
      }
    });

    return backdrop;
  }

  function themeVarsStyle(theme) {
    if (!theme) return "";
    return ` style="--row-bg:${theme.bg};--row-border:${theme.border};--row-color:${theme.color};"`;
  }

  function buildCalcLineRowHtml(label, valueText, subText = "", theme = null) {
    return `
      <div class="saml-calc-row${theme ? " has-theme" : ""}"${themeVarsStyle(theme)}>
        <div class="saml-calc-row-col">
          <span class="saml-calc-row-label">${label}</span>
          ${subText ? `<span class="saml-calc-row-sub">${subText}</span>` : ""}
        </div>
        <strong class="saml-calc-row-val">${valueText}</strong>
      </div>
    `;
  }

  function buildCurrentN1RowHtml(n1Info) {
    const theme = n1LevelTheme(n1Info.levelKey);
    return `
      <div class="saml-calc-n1"${themeVarsStyle(theme)}>
        <div class="saml-calc-row-col">
          <span class="saml-calc-n1-title">N1 · ${n1Info.seasonName} ${n1Info.levelName}</span>
          <span class="saml-calc-n1-sub">Kl. ${n1Info.hoursText} · ekskl. moms</span>
        </div>
        <strong class="saml-calc-n1-val">${fmtRateKr(n1Info.rateExclVat)}</strong>
      </div>
    `;
  }

  function buildRateInputBoxHtml({
    id = "",
    className,
    value,
    ariaLabel,
    dataAttrs = ""
  }) {
    return `
      <div class="saml-input-box">
        <input
          ${id ? `id="${id}"` : ""}
          type="text"
          inputmode="decimal"
          class="${className}"
          ${dataAttrs}
          value="${value}"
          aria-label="${ariaLabel}"
        />
        <span class="saml-input-suffix">kr.</span>
      </div>
    `;
  }

  function buildManualInputRowHtml(key, label, currentVal, isFirstRow = false) {
    const inputVal = key in state.manualDrafts ? state.manualDrafts[key] : fmtInputValue(currentVal);
    return `
      <div class="saml-manual-row${isFirstRow ? " is-first" : ""}">
        <label for="samlManual_${key}" class="saml-manual-label">${label}</label>
        ${buildRateInputBoxHtml({
          id: `samlManual_${key}`,
          className: "samlManualRateInput",
          value: inputVal,
          ariaLabel: `${label} i kr. pr. kWh ekskl. moms`,
          dataAttrs: `data-manual-key="${key}"`
        })}
      </div>
    `;
  }

  function buildSeasonN1BlockHtml(seasonKey, activeN1) {
    const entries = getSeasonN1Entries(seasonKey);
    const title = seasonKey === "winter" ? "Vinter (okt–mar)" : "Sommer (apr–sep)";
    return `
      <div class="saml-n1-season">
        <div class="saml-n1-season-title">${title}</div>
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
              <div class="saml-n1-row">
                <div class="saml-calc-row-col">
                  <span class="saml-n1-name${isCurrent ? " is-current" : ""}">${item.levelName}${isCurrent ? " · nu" : ""}</span>
                  <span class="saml-n1-hours">${item.hoursText}</span>
                </div>
                ${buildRateInputBoxHtml({
                  className: "samlN1Input",
                  value: inputVal,
                  ariaLabel: `${item.seasonName} ${item.levelName} ekskl. moms i kr.`,
                  dataAttrs: `data-n1-id="${item.id}" data-season="${item.seasonKey}" data-level="${item.levelKey}"`
                })}
              </div>
            `;
          })
          .join("")}
      </div>
    `;
  }

  function buildRateGroupCardHtml(title, rowsHtml) {
    return `
      <div class="saml-rate-card">
        <div class="saml-rate-card-head">
          <span class="saml-rate-card-title">${title}</span>
          <span class="saml-rate-card-unit">kr./kWh ekskl. moms</span>
        </div>
        ${rowsHtml}
      </div>
    `;
  }

  function buildAllManualRatesPanelHtml(activeN1) {
    const elafgiftVal = Number(activeRates.elafgift) || 0;
    const systemVal = Number(activeRates.energinet?.systemTariff) || 0;
    const transVal = Number(activeRates.energinet?.transmissionTariff) || 0;

    const n1GridHtml = `
      <div class="saml-n1-grid">
        ${buildSeasonN1BlockHtml("summer", activeN1)}
        ${buildSeasonN1BlockHtml("winter", activeN1)}
      </div>
    `;

    return `
      <div class="saml-manual-panel">
        ${buildRateGroupCardHtml(
          "Elafgift",
          buildManualInputRowHtml("elafgift", "Elafgift", elafgiftVal, true)
        )}
        ${buildRateGroupCardHtml(
          "Energinet",
          `${buildManualInputRowHtml("systemTariff", "Systemtarif", systemVal, true)}${buildManualInputRowHtml("transmissionTariff", "Transmissionstarif", transVal, false)}`
        )}
        ${buildRateGroupCardHtml("Netselskabet N1", n1GridHtml)}
      </div>
    `;
  }

  function buildFooterSaveHtml() {
    const errClass = state.lastRateFeedbackError ? " is-error" : "";
    return `
      <button type="button" id="samlSaveAllRatesBtn" class="saml-save-btn">Gem ændringer</button>
      ${state.lastRateFeedback ? `<span id="samlElafgiftStatus" class="saml-rate-status${errClass}">${state.lastRateFeedback}</span>` : ""}
    `;
  }

  function buildBreakdownHtml(row, now = new Date()) {
    const n1Info = getN1PeriodInfo(now);
    const manualToggleBtnHtml = `
      <button type="button" id="samlToggleManualRatesBtn" class="saml-manual-toggle">
        <span>Manuelle satser (ekskl. moms)</span>
        <span class="saml-manual-toggle-state">${state.showManualRatesInModal ? "Skjul ▴" : "Vis ▾"}</span>
      </button>
    `;
    const manualPanelHtml = state.showManualRatesInModal
      ? buildAllManualRatesPanelHtml(n1Info)
      : "";

    if (!row) {
      return `
        <div class="saml-calc-stack">
          <p class="saml-calc-muted">Ingen aktuel timepris fundet endnu.</p>
          ${buildCurrentN1RowHtml(n1Info)}
          ${manualToggleBtnHtml}
          ${manualPanelHtml}
        </div>
      `;
    }

    const c = calculateBreakdown(row.spot, now);
    const spotTheme = priceTierTheme(row.spotTier ?? row.tier);
    const totalTheme = priceTierTheme(row.tier);

    return `
      <div class="saml-calc-stack">
        <div class="saml-calc-meta">
          <span>Lige nu · ${fmtTimeOnly(now)}</span>
          <span>kr./kWh</span>
        </div>
        ${buildCalcLineRowHtml(`Spotpris (${AREA})`, fmtRateKr(c.spot), "ekskl. moms", spotTheme)}
        ${buildCalcLineRowHtml("Elafgift", fmtRateKr(c.elafgift), "ekskl. moms")}
        ${buildCalcLineRowHtml("Energinet", fmtRateKr(c.energinetTotal), "System- & transmissionstarif ekskl. moms")}
        ${buildCurrentN1RowHtml(c.n1)}
        <div class="saml-calc-total"${themeVarsStyle(totalTheme)}>
          <span class="saml-calc-total-label">Samlet elpris inkl. moms</span>
          <strong class="saml-calc-total-val">${fmtKr(c.inclVat, 2)}</strong>
        </div>
        ${manualToggleBtnHtml}
        ${manualPanelHtml}
      </div>
    `;
  }

  function renderModal() {
    try {
      const backdrop = ensureModal();
      const isOpen = Boolean(state.modalOpen);
      backdrop.hidden = !isOpen;
      backdrop.classList.toggle("is-open", isOpen);
      if (!isOpen) return;

      const now = new Date();
      const todayAnnotated = annotate(state.todayRows);
      const currentRow = findCurrentRow(todayAnnotated.items, now);
      const bodyEl = backdrop.querySelector("#samlCalcModalBody");
      const footerEl = backdrop.querySelector("#samlCalcModalFooter");

      if (bodyEl) {
        bodyEl.innerHTML = buildBreakdownHtml(currentRow, now);
      }

      const showFooter = state.showManualRatesInModal || Boolean(state.lastRateFeedback);
      if (footerEl) {
        footerEl.classList.toggle("is-visible", showFooter);
        footerEl.innerHTML = showFooter ? buildFooterSaveHtml() : "";
      }

      const saveAllBtn = footerEl?.querySelector("#samlSaveAllRatesBtn");
      const toggleManualBtn = bodyEl?.querySelector("#samlToggleManualRatesBtn");

      const bindDraftSync = (selector, attrName, draftMap) => {
        bodyEl?.querySelectorAll(selector).forEach((inputEl) => {
          const draftKey = inputEl.getAttribute(attrName) || "";
          const syncDraft = () => {
            draftMap[draftKey] = inputEl.value;
          };
          inputEl.addEventListener("focus", syncDraft);
          inputEl.addEventListener("input", syncDraft);
        });
      };

      bindDraftSync(".samlManualRateInput", "data-manual-key", state.manualDrafts);
      bindDraftSync(".samlN1Input", "data-n1-id", state.n1Drafts);

      const showRateValidationError = (message) => {
        state.lastRateFeedback = message;
        state.lastRateFeedbackError = true;
        renderModal();
      };

      const applyAllRates = async (ev) => {
        if (ev) ev.stopPropagation();

        const readManualVal = (key, fallbackNum) => {
          const domInput = bodyEl?.querySelector(`.samlManualRateInput[data-manual-key="${key}"]`);
          if (domInput) return domInput.value;
          if (key in state.manualDrafts) return state.manualDrafts[key];
          return fmtInputValue(fallbackNum);
        };

        const parsedElafgift = parseDecimalString(
          readManualVal("elafgift", activeRates.elafgift)
        );
        if (!Number.isFinite(parsedElafgift) || parsedElafgift < 0) {
          showRateValidationError("Indtast en gyldig elafgift (0 eller højere).");
          return;
        }

        const parsedSystem = parseDecimalString(
          readManualVal("systemTariff", activeRates.energinet?.systemTariff)
        );
        if (!Number.isFinite(parsedSystem) || parsedSystem < 0) {
          showRateValidationError("Indtast en gyldig Systemtarif (0 eller højere).");
          return;
        }

        const parsedTransmission = parseDecimalString(
          readManualVal("transmissionTariff", activeRates.energinet?.transmissionTariff)
        );
        if (!Number.isFinite(parsedTransmission) || parsedTransmission < 0) {
          showRateValidationError("Indtast en gyldig Transmissionstarif (0 eller højere).");
          return;
        }

        const nextN1 = {
          summer: { ...activeRates.n1.summer },
          winter: { ...activeRates.n1.winter }
        };

        for (const item of getAllSixN1Entries()) {
          const domInput = bodyEl?.querySelector(`.samlN1Input[data-n1-id="${item.id}"]`);
          const rawVal = domInput
            ? domInput.value
            : item.id in state.n1Drafts
            ? state.n1Drafts[item.id]
            : fmtInputValue(item.rateExclVat);
          const parsedVal = parseDecimalString(rawVal);
          if (!Number.isFinite(parsedVal) || parsedVal < 0) {
            showRateValidationError(`Ugyldig sats for ${item.seasonName} · ${item.levelName}.`);
            return;
          }
          nextN1[item.seasonKey][item.levelKey] = parsedVal;
        }

        const res = await saveAllRates(
          parsedElafgift,
          {
            systemTariff: parsedSystem,
            transmissionTariff: parsedTransmission
          },
          nextN1
        );
        state.manualDrafts = {};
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
      bodyEl?.querySelectorAll(".samlManualRateInput, .samlN1Input").forEach((inp) => {
        inp.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") {
            ev.preventDefault();
            applyAllRates(ev);
          }
        });
      });

      toggleManualBtn?.addEventListener("click", (ev) => {
        ev.stopPropagation();
        state.showManualRatesInModal = !state.showManualRatesInModal;
        if (!state.showManualRatesInModal) {
          state.lastRateFeedback = "";
          state.lastRateFeedbackError = false;
        }
        renderModal();
      });
    } catch (err) {
      console.error("fejl i renderModal:", err);
    }
  }

  function bindClockInteractions(card) {
    card.querySelectorAll("[data-clock-day]").forEach((btn) => {
      if (btn.dataset.clockBound === "1") return;
      btn.dataset.clockBound = "1";
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (btn.disabled) return;
        const nextDay = btn.getAttribute("data-clock-day");
        if (nextDay === "today" || nextDay === "tomorrow") {
          state.clockDay = nextDay;
          state.selectedHour = null;
          renderCard();
        }
      });
    });

    card.querySelectorAll("[data-clock-now]").forEach((btn) => {
      if (btn.dataset.clockBound === "1") return;
      btn.dataset.clockBound = "1";
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        state.clockDay = "today";
        state.selectedHour = null;
        renderCard();
      });
    });

    card.querySelectorAll("[data-clock-hour]").forEach((sector) => {
      if (sector.dataset.clockBound === "1") return;
      sector.dataset.clockBound = "1";

      const selectHour = (ev) => {
        if (ev && ev.stopPropagation) ev.stopPropagation();
        const h = Number(sector.getAttribute("data-clock-hour"));
        if (Number.isInteger(h) && h >= 0 && h <= 23) {
          state.selectedHour = h;
          renderCard();
        }
      };

      sector.addEventListener("click", selectHour);
      sector.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          selectHour(ev);
        }
      });
    });

    card.querySelectorAll("[data-clock-tier-jump]").forEach((btn) => {
      if (btn.dataset.clockTierBound === "1") return;
      btn.dataset.clockTierBound = "1";
      btn.addEventListener("click", (ev) => {
        if (ev && ev.stopPropagation) ev.stopPropagation();
        if (btn.disabled) return;
        const h = Number(btn.getAttribute("data-clock-tier-jump"));
        if (Number.isInteger(h) && h >= 0 && h <= 23) {
          state.selectedHour = h;
          renderCard();
        }
      });
    });
  }

  function ensureRecommendationContainer(card, tierRowEl) {
    let recEl = document.getElementById("samlPowerRecommendation");
    if (!recEl && card) {
      recEl = card.querySelector("#samlPowerRecommendation");
    }
    if (!recEl) {
      recEl = document.createElement("div");
      recEl.id = "samlPowerRecommendation";
    }

    if (tierRowEl && tierRowEl.parentNode) {
      if (recEl.parentNode !== tierRowEl.parentNode || recEl.previousElementSibling !== tierRowEl) {
        tierRowEl.parentNode.insertBefore(recEl, tierRowEl.nextSibling);
      }
    } else if (card) {
      const hoursListEl = document.getElementById("hoursList");
      if (hoursListEl && hoursListEl.parentNode && recEl.parentNode !== hoursListEl.parentNode) {
        hoursListEl.parentNode.insertBefore(recEl, hoursListEl);
      }
    }

    return recEl;
  }

  function renderCard() {
    try {
      ensureModalStyles();
      const card = findElCard();
      if (!card) return;

      bindPricePillToCalc(card);

      card.querySelectorAll(".module-heading-inline .badge").forEach((b) => {
        b.style.display = "none";
      });

      const now = new Date();
      const todayAnnotated = annotate(state.todayRows);
      const tomorrowAnnotated = annotate(state.tomorrowRows);
      const currentRow = findCurrentRow(todayAnnotated.items, now);

      const headerPriceEl = document.getElementById("elHeaderPrice");
      if (headerPriceEl) {
        if (currentRow) {
          const spanText = fmtHourSpan(currentRow);
          headerPriceEl.textContent = spanText
            ? `${fmtKr(currentRow.dkk, 2)} · ${spanText}`
            : fmtKr(currentRow.dkk, 2);
        } else {
          headerPriceEl.textContent = "--";
        }
        headerPriceEl.classList.remove("price-cheap", "price-mid", "price-high");
        if (currentRow?.tier === "cheap") headerPriceEl.classList.add("price-cheap");
        else if (currentRow?.tier === "high") headerPriceEl.classList.add("price-high");
        else headerPriceEl.classList.add("price-mid");
      }

      const nowCardEl = document.getElementById("nowCard");
      if (nowCardEl) {
        nowCardEl.style.display = "none";
      }

      const tierCards = [
        { el: document.getElementById("cheapCard"), label: "Lav", tier: "cheap", list: todayAnnotated.cheap, valId: "cheapVal", slotId: "cheapSlot" },
        { el: document.getElementById("midCard"), label: "Mellem", tier: "mid", list: todayAnnotated.mid, valId: "midVal", slotId: "midSlot" },
        { el: document.getElementById("highCard"), label: "Høj", tier: "high", list: todayAnnotated.high, valId: "highVal", slotId: "highSlot" }
      ];

      let tierRowEl = null;
      for (const t of tierCards) {
        if (t.el) {
          if (!tierRowEl) tierRowEl = t.el.parentElement;
          const lbl = t.el.querySelector(".stat-label");
          if (lbl) lbl.textContent = t.label;
          t.el.classList.toggle("is-current-tier", currentRow?.tier === t.tier);
        }
        const valEl = document.getElementById(t.valId);
        const slotEl = document.getElementById(t.slotId);
        if (valEl) valEl.textContent = rangePlainText(t.list);
        if (slotEl) slotEl.textContent = intervalsText(t.list);
      }

      const recEl = ensureRecommendationContainer(card, tierRowEl);
      if (recEl) {
        recEl.innerHTML = buildRecommendationHtml(
          todayAnnotated.items,
          tomorrowAnnotated.items,
          state.tomorrowRows.length > 0,
          now
        );
      }

      const hasTomorrow = state.tomorrowRows.length > 0;
      if (!hasTomorrow && state.clockDay === "tomorrow") {
        state.clockDay = "today";
      }

      const isShowingTomorrow = state.clockDay === "tomorrow" && hasTomorrow;
      const clockSourceRows = isShowingTomorrow ? state.tomorrowRows : state.todayRows;
      const clockAnnotated = annotate(clockSourceRows);

      const tomorrowTiersAsideHtml = isShowingTomorrow
        ? buildClockTierSummaryHtml(clockAnnotated)
        : "";

      const clockSectionHtml = `
        <div class="clock-split-layout ${isShowingTomorrow ? "has-tiers" : "is-single"}">
          <div class="clock-split-left">
            ${buildClockSvgHtml(clockAnnotated.items, now, !isShowingTomorrow)}
          </div>
        </div>
      `;

      const hoursListEl = document.getElementById("hoursList");
      if (hoursListEl) {
        hoursListEl.style.display = "block";
        hoursListEl.innerHTML = `
          <div class="clock-toolbar${isShowingTomorrow ? " has-tomorrow-tiers" : ""}">
            <div class="clock-day-switch" role="group" aria-label="Vælg dag på prisuret">
              <button type="button" class="clock-day-btn ${!isShowingTomorrow ? "is-active" : ""}" data-clock-day="today">I dag</button>
              <button type="button" class="clock-day-btn ${isShowingTomorrow ? "is-active" : ""}" data-clock-day="tomorrow" ${hasTomorrow ? "" : "disabled"}>I morgen${hasTomorrow ? "" : " (senere)"}</button>
            </div>
            ${tomorrowTiersAsideHtml}
          </div>
          ${clockSectionHtml}
        `;
      }

      const pastSection = document.getElementById("pastSection");
      if (pastSection) pastSection.style.display = "none";

      const tmListEl = document.getElementById("tomorrowHoursList");
      if (tmListEl) {
        tmListEl.style.display = "none";
        tmListEl.innerHTML = "";
      }

      const tmOverviewEl = document.getElementById("tomorrowOverview");
      if (tmOverviewEl) {
        tmOverviewEl.style.display = "none";
        tmOverviewEl.innerHTML = "";
      }

      card.querySelectorAll(".tomorrow-section, .tomorrow-heading").forEach((el) => {
        el.style.display = "none";
        if (el.classList.contains("tomorrow-section")) {
          el.innerHTML = "";
        }
      });

      bindClockInteractions(card);

      const statusEl = document.getElementById("statusMsg");
      if (statusEl) {
        const baseText = state.loading
          ? "Henter priser..."
          : `Opdateret ${fmtTimeOnly(state.lastUpdatedAt)}`;
        statusEl.textContent = state.lastError ? `${baseText} · ${state.lastError}` : baseText;
      }

      if (state.modalOpen && !hasActiveDrafts()) {
        renderModal();
      }
    } catch (err) {
      console.error("fejl i renderCard:", err);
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

    try {
      const [todayRes, tomorrowRes] = await Promise.all([
        fetchDay(now),
        fetchDay(tomorrowDate)
      ]);

      state.todayKey = todayKey;
      state.tomorrowKey = tomorrowKey;
      state.todayRows = todayRes.rows;
      state.tomorrowRows = tomorrowRes.missing ? [] : tomorrowRes.rows;
      state.lastError = todayRes.error || tomorrowRes.error || "";
    } catch (err) {
      state.todayRows = state.todayRows.length ? state.todayRows : fallbackRowsForDate(now);
      state.lastError = err?.message || "Kunne ikke hente priser";
    } finally {
      state.loading = false;
      state.lastUpdatedAt = new Date();
      renderCard();
    }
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
