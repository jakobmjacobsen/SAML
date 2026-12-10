// elpriser.js — SAML (ren spotpris + manuel elafgift, bevarer SAML-design)
(() => {
  "use strict";

  const AREA = "DK1";
  const REFRESH_INTERVAL_MS = 15 * 60 * 1000;

  // Manuel elafgift i kr./kWh ekskl. moms (ret tallet her efter behov).
  // For 2026–2027 er standardsatsen 0,8 øre/kWh (= 0.008 kr./kWh ekskl. moms).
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
    const spot = Number(spotExclVat);
    if (!Number.isFinite(spot)) return NaN;
    return spot + getElafgiftExclVat();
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
    const totals = rows.map((r) => getTotalExclVat(r.priceExclVat));
    const sortedPrices = [...totals].sort((a, b) => a - b);
    const lowCut = sortedPrices[Math.floor(sortedPrices.length * 0.33)] ?? sortedPrices[0];
    const highCut = sortedPrices[Math.floor(sortedPrices.length * 0.67)] ?? sortedPrices[sortedPrices.length - 1];

    return rows.map((r, idx) => {
      const totalExclVat = totals[idx];
      let tier = "mid";
      let tierLabel = "Mellem";
      if (totalExclVat <= lowCut) {
        tier = "low";
        tierLabel = "Billigst";
      } else if (totalExclVat >= highCut) {
        tier = "high";
        tierLabel = "Høj";
      }
      return { ...r, totalExclVat, tier, tierLabel };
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

  function ensureCalcButton(card) {
    let btn = card.querySelector("#samlCalcBtn");
    if (!btn) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.id = "samlCalcBtn";
      btn.textContent = "Beregning";
      btn.style.cssText = [
        "appearance:none",
        "border:1px solid rgba(0,245,212,0.34)",
        "background:rgba(0,245,212,0.10)",
        "color:#00f5d4",
        "border-radius:9px",
        "padding:5px 10px",
        "font-size:11.5px",
        "font-weight:700",
        "cursor:pointer"
      ].join(";");
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        state.modalOpen = true;
        renderModal();
      });
    }

    const header = card.querySelector(".card-header, .box-header, header");
    if (header) {
      const openBtn = header.querySelector("a, button:not(#samlCalcBtn)");
      if (openBtn && openBtn.parentNode === header) {
        header.insertBefore(btn, openBtn);
      } else if (btn.parentNode !== header) {
        header.appendChild(btn);
      }
    } else if (btn.parentNode !== card) {
      card.insertBefore(btn, card.firstChild);
    }

    return btn;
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
      "display:flex",
      "align-items:center",
      "justify-content:center",
      "padding:16px",
      "background:rgba(3,7,18,0.76)",
      "backdrop-filter:blur(4px)"
    ].join(";");

    backdrop.innerHTML = `
      <div id="samlCalcModalDialog" role="dialog" aria-modal="true" aria-labelledby="samlCalcModalTitle" style="width:100%;max-width:380px;border-radius:16px;border:1px solid rgba(0,245,212,0.28);background:#0c1324;color:#eef4ff;box-shadow:0 20px 50px rgba(0,0,0,0.55);overflow:hidden;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 16px;border-bottom:1px solid rgba(255,255,255,0.09);">
          <h3 id="samlCalcModalTitle" style="margin:0;font-size:15px;font-weight:700;color:#eef4ff;">Elpris-beregning</h3>
          <button type="button" id="samlCalcCloseBtn" aria-label="Luk" style="appearance:none;border:1px solid rgba(255,255,255,0.16);background:rgba(255,255,255,0.06);color:#eef4ff;border-radius:8px;padding:4px 10px;font-size:12px;font-weight:600;cursor:pointer;">Luk</button>
        </div>
        <div id="samlCalcModalBody" style="padding:16px;"></div>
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
      return `<p style="margin:0;font-size:13px;color:rgba(238,244,255,0.72);">Ingen aktuel timepris fundet endnu.</p>`;
    }
    const spotExcl = row.priceExclVat;
    const elafgiftExcl = getElafgiftExclVat();
    const totalExcl = getTotalExclVat(spotExcl);

    return `
      <div style="display:flex;flex-direction:column;gap:10px;font-size:13px;">
        <div style="display:flex;align-items:center;justify-content:space-between;font-size:12px;color:rgba(238,244,255,0.72);">
          <span>Lige nu (${fmtTimeOnly(now)})</span>
          <span>kr./kWh</span>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 10px;border-radius:10px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.07);">
          <span>Spotpris (${AREA})</span>
          <strong>${fmtKr(spotExcl, 4)}</strong>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 10px;border-radius:10px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.07);">
          <span>Elafgift</span>
          <strong>${fmtKr(elafgiftExcl, 4)}</strong>
        </div>
        <div style="height:1px;background:rgba(255,255,255,0.10);margin:2px 0;"></div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:9px 10px;border-radius:10px;background:rgba(0,245,212,0.09);border:1px solid rgba(0,245,212,0.28);color:#00f5d4;">
          <span style="font-weight:700;">Samlet ekskl. moms</span>
          <strong style="font-size:14px;">${fmtKr(totalExcl, 2)}</strong>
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

  function findTargetContentContainer(card) {
    return (
      card.querySelector("#hoursList")?.parentElement ||
      card.querySelector(".card-body, .box-body, .content, .panel-body") ||
      card
    );
  }

  function renderCard() {
    const card = findElCard();
    if (!card) return;

    ensureCalcButton(card);

    const host = findTargetContentContainer(card);
    let container = card.querySelector("#samlElpriserContent");
    if (!container) {
      container = document.createElement("div");
      container.id = "samlElpriserContent";
      host.appendChild(container);
    }

    const now = new Date();
    const currentRow = findCurrentRow(state.todayRows, now);
    const activeRows = state.activeTab === "tomorrow" ? state.tomorrowRows : state.todayRows;
    const classified = classifyRows(activeRows);
    const hasTomorrow = state.tomorrowRows.length > 0;

    const currentTotal = currentRow ? getTotalExclVat(currentRow.priceExclVat) : NaN;
    const currentPriceText = Number.isFinite(currentTotal) ? fmtKr(currentTotal, 2) : "–";
    const currentRangeText = currentRow ? fmtHourRange(currentRow.start, currentRow.end) : "";

    const rowsHtml = classified
      .map((r) => {
        const isCurrent =
          state.activeTab === "today" &&
          currentRow &&
          r.start.getTime() === currentRow.start.getTime();
        const isPast = state.activeTab === "today" && r.end <= now && !isCurrent;

        const badgeBg =
          r.tier === "low"
            ? "rgba(16,185,129,0.16)"
            : r.tier === "high"
              ? "rgba(245,158,11,0.16)"
              : "rgba(148,163,184,0.14)";
        const badgeColor =
          r.tier === "low"
            ? "#34d399"
            : r.tier === "high"
              ? "#fbbf24"
              : "#cbd5e1";

        const rowBg = isCurrent
          ? "rgba(0,245,212,0.10)"
          : "rgba(255,255,255,0.025)";
        const rowBorder = isCurrent
          ? "1px solid rgba(0,245,212,0.34)"
          : "1px solid rgba(255,255,255,0.06)";
        const opacityStyle = isPast ? "opacity:0.65;" : "";

        return `
          <div style="display:grid;grid-template-columns:84px auto 1fr;align-items:center;gap:8px;padding:7px 10px;border-radius:10px;background:${rowBg};border:${rowBorder};${opacityStyle}font-size:12.5px;">
            <span style="font-variant-numeric:tabular-nums;color:rgba(238,244,255,0.85);">${fmtHourRange(r.start, r.end)}</span>
            <span style="justify-self:start;padding:2px 8px;border-radius:999px;background:${badgeBg};color:${badgeColor};font-size:11px;font-weight:700;">${r.tierLabel}</span>
            <strong style="justify-self:end;font-variant-numeric:tabular-nums;color:#f8fafc;">${fmtKr(r.totalExclVat, 2)}</strong>
          </div>
        `;
      })
      .join("");

    container.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 14px;margin-top:10px;border-radius:14px;background:rgba(255,255,255,0.035);border:1px solid rgba(255,255,255,0.08);">
        <div>
          <div style="font-size:11.5px;font-weight:700;letter-spacing:0.02em;color:rgba(238,244,255,0.70);">Lige nu (${AREA})</div>
          <div style="font-size:12px;color:rgba(238,244,255,0.62);margin-top:2px;">${currentRangeText}</div>
        </div>
        <div style="font-size:22px;font-weight:800;font-variant-numeric:tabular-nums;color:#00f5d4;">${currentPriceText}</div>
      </div>

      <div style="display:flex;gap:6px;margin-top:10px;">
        <button type="button" data-tab="today" style="appearance:none;border:1px solid ${state.activeTab === "today" ? "rgba(0,245,212,0.42)" : "rgba(255,255,255,0.12)"};background:${state.activeTab === "today" ? "rgba(0,245,212,0.14)" : "rgba(255,255,255,0.04)"};color:${state.activeTab === "today" ? "#00f5d4" : "#cbd5e1"};border-radius:9px;padding:6px 12px;font-size:12px;font-weight:700;cursor:pointer;">
          I dag
        </button>
        <button type="button" data-tab="tomorrow" ${hasTomorrow ? "" : "disabled"} style="appearance:none;border:1px solid ${state.activeTab === "tomorrow" ? "rgba(0,245,212,0.42)" : "rgba(255,255,255,0.12)"};background:${state.activeTab === "tomorrow" ? "rgba(0,245,212,0.14)" : "rgba(255,255,255,0.04)"};color:${state.activeTab === "tomorrow" ? "#00f5d4" : "rgba(203,213,225,0.45)"};border-radius:9px;padding:6px 12px;font-size:12px;font-weight:700;cursor:${hasTomorrow ? "pointer" : "not-allowed"};">
          I morgen
        </button>
      </div>

      <div style="display:flex;flex-direction:column;gap:5px;margin-top:10px;max-height:360px;overflow-y:auto;padding-right:2px;">
        ${rowsHtml || `<p style="margin:8px 0;font-size:12.5px;color:rgba(238,244,255,0.65);">${state.loading ? "Henter priser…" : "Ingen timepriser tilgængelige."}</p>`}
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:10px;padding-top:8px;border-top:1px solid rgba(255,255,255,0.07);font-size:11px;color:rgba(238,244,255,0.58);">
        <span>Opdateret: ${state.lastUpdatedAt ? fmtTimeOnly(state.lastUpdatedAt) : "–"}</span>
        ${state.lastError ? `<span style="color:#fbbf24;">${state.lastError}</span>` : ""}
      </div>
    `;

    container.querySelectorAll("button[data-tab]").forEach((tabBtn) => {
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
