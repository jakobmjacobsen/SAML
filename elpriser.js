// elpriser.js — SAML (DK1 spotpris + manuel elafgift i beregningen)
(() => {
  "use strict";

  const AREA = "DK1";
  const REFRESH_INTERVAL_MS = 15 * 60 * 1000;

  // Manuel elafgift i kr./kWh ekskl. moms (ret tallet her efter behov).
  // For 2026–2027 er satserne angivet til 0,8 øre/kWh (= 0.008 kr./kWh ekskl. moms).
  const MANUAL_ELAFGIFT_EX_VAT = 0.008;

  const state = {
    todayRows: [],
    tomorrowRows: [],
    todayKey: "",
    tomorrowKey: "",
    activeTab: "today",
    modalOpen: false,
    lastMinuteKey: "",
    loading: false,
    lastError: "",
    lastUpdatedAt: null,
    initialized: false
  };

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

  function fmtHourRange(startDate, endDate) {
    const s = `${pad2(startDate.getHours())}:${pad2(startDate.getMinutes())}`;
    const e = endDate
      ? `${pad2(endDate.getHours())}:${pad2(endDate.getMinutes())}`
      : `${pad2((startDate.getHours() + 1) % 24)}:00`;
    return `${s}–${e}`;
  }

  function fmtKr(num, decimals = 2) {
    if (typeof num !== "number" || Number.isNaN(num)) return "–";
    return `${num.toFixed(decimals).replace(".", ",")} kr.`;
  }

  function fmtTimeOnly(d) {
    if (!(d instanceof Date) || Number.isNaN(d.getTime())) return "–";
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function getElafgiftExclVat() {
    const val = Number(MANUAL_ELAFGIFT_EX_VAT);
    return Number.isFinite(val) && val >= 0 ? val : 0;
  }

  function getTotalExclVat(spotExclVat) {
    return spotExclVat + getElafgiftExclVat();
  }

  function fallbackRowsForDate(baseDate) {
    const profile = [
      0.52, 0.48, 0.45, 0.43, 0.46, 0.58,
      0.79, 1.04, 1.12, 0.96, 0.82, 0.74,
      0.69, 0.65, 0.63, 0.68, 0.88, 1.18,
      1.29, 1.08, 0.86, 0.71, 0.59, 0.50
    ];
    return profile.map((price, idx) => {
      const start = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), idx, 0, 0);
      const end = new Date(start.getTime() + 60 * 60 * 1000);
      return {
        start,
        end,
        priceExclVat: price,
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
        const start = item?.time_start ? new Date(item.time_start) : null;
        const end = item?.time_end ? new Date(item.time_end) : null;
        const price = typeof item?.DKK_per_kWh === "number" ? item.DKK_per_kWh : Number(item?.DKK_per_kWh);
        if (!start || Number.isNaN(start.getTime()) || !Number.isFinite(price)) return null;
        return {
          start,
          end: end && !Number.isNaN(end.getTime()) ? end : new Date(start.getTime() + 60 * 60 * 1000),
          priceExclVat: price,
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
        error: err?.message || "Kunne ikke hente priser"
      };
    }
  }

  function findCurrentRow(rows, now = new Date()) {
    if (!Array.isArray(rows) || !rows.length) return null;
    const exact = rows.find((r) => now >= r.start && now < r.end);
    if (exact) return exact;
    const currentHour = now.getHours();
    return rows.find((r) => r.start.getHours() === currentHour) || rows[0];
  }

  function classifyRows(rows) {
    if (!rows.length) return [];
    const sortedPrices = [...rows].map((r) => r.priceExclVat).sort((a, b) => a - b);
    const lowCut = sortedPrices[Math.floor(sortedPrices.length * 0.33)] ?? sortedPrices[0];
    const highCut = sortedPrices[Math.floor(sortedPrices.length * 0.67)] ?? sortedPrices[sortedPrices.length - 1];

    return rows.map((r) => {
      let tier = "mid";
      let tierLabel = "Mellem";
      if (r.priceExclVat <= lowCut) {
        tier = "low";
        tierLabel = "Billigst";
      } else if (r.priceExclVat >= highCut) {
        tier = "high";
        tierLabel = "Høj";
      }
      return { ...r, tier, tierLabel };
    });
  }

  function findElCard() {
    const cards = Array.from(document.querySelectorAll(".card, section, article, .box, .panel"));
    for (const card of cards) {
      const heading = card.querySelector("h1, h2, h3, h4, .card-title, .title");
      if (heading && /elpriser/i.test(heading.textContent || "")) {
        return card;
      }
    }
    return null;
  }

  function ensureHeaderCalcButton(card) {
    const header = card.querySelector(".card-header, .box-header, header") || card;
    let btn = card.querySelector("#samlCalcBtn");
    if (!btn) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.id = "samlCalcBtn";
      btn.className = "saml-calc-btn";
      btn.textContent = "Beregning";
      btn.addEventListener("click", () => {
        state.modalOpen = true;
        renderModal();
      });
      header.appendChild(btn);
    }
    return btn;
  }

  function ensureModal() {
    let backdrop = document.getElementById("samlCalcModalBackdrop");
    if (backdrop) return backdrop;

    backdrop = document.createElement("div");
    backdrop.id = "samlCalcModalBackdrop";
    backdrop.className = "saml-modal-backdrop";
    backdrop.hidden = true;
    backdrop.innerHTML = `
      <div class="saml-modal" role="dialog" aria-modal="true" aria-labelledby="samlCalcModalTitle">
        <div class="saml-modal-header">
          <h3 id="samlCalcModalTitle">Elpris-beregning lige nu</h3>
          <button type="button" class="saml-modal-close" id="samlCalcCloseBtn" aria-label="Luk">Luk</button>
        </div>
        <div class="saml-modal-body" id="samlCalcModalBody"></div>
      </div>
    `;
    document.body.appendChild(backdrop);

    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) {
        state.modalOpen = false;
        renderModal();
      }
    });

    backdrop.querySelector("#samlCalcCloseBtn")?.addEventListener("click", () => {
      state.modalOpen = false;
      renderModal();
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && state.modalOpen) {
        state.modalOpen = false;
        renderModal();
      }
    });

    return backdrop;
  }

  function buildBreakdownHtml(row, now = new Date()) {
    if (!row) {
      return `<p class="saml-muted">Ingen aktuel timepris fundet endnu.</p>`;
    }
    const spotExcl = row.priceExclVat;
    const elafgiftExcl = getElafgiftExclVat();
    const totalExcl = getTotalExclVat(spotExcl);

    return `
      <div class="saml-calc-summary">
        <div class="saml-calc-head">
          <span class="saml-calc-time">Aktuel beregning (${fmtTimeOnly(now)})</span>
          <span class="saml-calc-unit">kr./kWh</span>
        </div>
        <div class="saml-calc-row">
          <span>Spotpris (${AREA})</span>
          <strong>${fmtKr(spotExcl, 4)}</strong>
        </div>
        <div class="saml-calc-row">
          <span>Elafgift</span>
          <strong>${fmtKr(elafgiftExcl, 4)}</strong>
        </div>
        <hr class="saml-calc-sep" />
        <div class="saml-calc-row saml-calc-total">
          <span>Samlet ekskl. moms</span>
          <strong>${fmtKr(totalExcl, 2)}</strong>
        </div>
      </div>
    `;
  }

  function renderModal() {
    const backdrop = ensureModal();
    backdrop.hidden = !state.modalOpen;
    if (!state.modalOpen) return;

    const now = new Date();
    const currentRow = findCurrentRow(state.todayRows, now);
    const bodyEl = backdrop.querySelector("#samlCalcModalBody");
    if (bodyEl) {
      bodyEl.innerHTML = buildBreakdownHtml(currentRow, now);
    }
  }

  function renderCard() {
    const card = findElCard();
    if (!card) return;

    ensureHeaderCalcButton(card);

    let container = card.querySelector("#samlElpriserApp");
    if (!container) {
      container = document.createElement("div");
      container.id = "samlElpriserApp";
      container.className = "saml-el-app";
      const header = card.querySelector(".card-header, .box-header, header");
      if (header && header.nextSibling) {
        header.parentNode.insertBefore(container, header.nextSibling);
      } else {
        card.appendChild(container);
      }
    }

    const now = new Date();
    const currentRow = findCurrentRow(state.todayRows, now);
    const activeRows = state.activeTab === "tomorrow" ? state.tomorrowRows : state.todayRows;
    const classified = classifyRows(activeRows);
    const hasTomorrow = state.tomorrowRows.length > 0;

    const currentPriceText = currentRow ? fmtKr(currentRow.priceExclVat, 2) : "–";
    const currentRangeText = currentRow ? fmtHourRange(currentRow.start, currentRow.end) : "";

    const rowsHtml = classified
      .map((r) => {
        const isCurrent =
          state.activeTab === "today" &&
          currentRow &&
          r.start.getTime() === currentRow.start.getTime();
        const isPast = state.activeTab === "today" && r.end <= now && !isCurrent;
        const classes = [
          "saml-hour-row",
          `is-${r.tier}`,
          isCurrent ? "is-current" : "",
          isPast ? "is-past" : ""
        ]
          .filter(Boolean)
          .join(" ");

        return `
          <div class="${classes}">
            <span class="saml-hour-time">${fmtHourRange(r.start, r.end)}</span>
            <span class="saml-hour-badge">${r.tierLabel}</span>
            <strong class="saml-hour-price">${fmtKr(r.priceExclVat, 2)}</strong>
          </div>
        `;
      })
      .join("");

    container.innerHTML = `
      <div class="saml-el-now">
        <div>
          <div class="saml-el-now-label">Lige nu (${AREA})</div>
          <div class="saml-el-now-range">${currentRangeText}</div>
        </div>
        <div class="saml-el-now-value">${currentPriceText}</div>
      </div>

      <div class="saml-el-tabs" role="tablist">
        <button type="button" class="saml-el-tab ${state.activeTab === "today" ? "is-active" : ""}" data-tab="today">
          I dag
        </button>
        <button type="button" class="saml-el-tab ${state.activeTab === "tomorrow" ? "is-active" : ""}" data-tab="tomorrow" ${hasTomorrow ? "" : "disabled"}>
          I morgen
        </button>
      </div>

      <div class="saml-el-list">
        ${rowsHtml || `<p class="saml-muted">${state.loading ? "Henter priser…" : "Ingen timepriser tilgængelige."}</p>`}
      </div>

      <div class="saml-el-footer">
        <span>Opdateret: ${state.lastUpdatedAt ? fmtTimeOnly(state.lastUpdatedAt) : "–"}</span>
        ${state.lastError ? `<span class="saml-el-warn">${state.lastError}</span>` : ""}
      </div>
    `;

    container.querySelectorAll(".saml-el-tab").forEach((tabBtn) => {
      tabBtn.addEventListener("click", () => {
        const nextTab = tabBtn.getAttribute("data-tab");
        if (nextTab && !tabBtn.disabled) {
          state.activeTab = nextTab;
          renderCard();
        }
      });
    });

    if (state.modalOpen) {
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

    if (state.activeTab === "tomorrow" && !state.tomorrowRows.length) {
      state.activeTab = "today";
    }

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

  function init() {
    if (state.initialized) return;
    state.initialized = true;

    loadPrices(true);
    setInterval(tickMinute, 15 * 1000);
    setInterval(() => loadPrices(false), REFRESH_INTERVAL_MS);

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        tickMinute();
        loadPrices(false);
      }
    });
  }

  window.samlLoadPrices = loadPrices;

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
