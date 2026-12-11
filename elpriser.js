// elpriser.js — SAML (Samlet ELpris inkl. moms + samlet fold-ud-område til alle Manuelle satser)
(() => {
  "use strict";

  const AREA = "DK1";
  const REFRESH_INTERVAL_MS = 15 * 60 * 1000;
  const STORAGE_KEY_RATES = "saml_elpriser_rates_v4";

  // Alle satser herunder er angivet ekskl. moms (kr./kWh); moms (25 %) lægges på til allersidst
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
  let cloudReadyTimer = null;

  const state = {
    todayRows: [],
    tomorrowRows: [],
    todayKey: "",
    tomorrowKey: "",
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
    if (typeof num
