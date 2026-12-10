// elpriser.js — SAML (elafgift direkte i beregningsvinduet + stabil luk-knap)
(() => {
  "use strict";

  const AREA = "DK1";
  const REFRESH_INTERVAL_MS = 15 * 60 * 1000;
  const STORAGE_KEY_ELAFGIFT = "saml_manual_elafgift_ex_vat_v1";

  // Standard elafgift i kr./kWh ekskl. moms (kan også rettes direkte i beregningen).
  const DEFAULT_ELAFGIFT_EX_VAT = 0.008;

  const state = {
    todayRows: [],
    tomorrowRows: [],
    todayKey: "",
    tomorrowKey: "",
    elafgiftExclVat: loadSavedElafgift(),
    modalOpen: false,
    lastMinuteKey: "",
    loading: false,
    lastError: "",
    lastUpdatedAt: null,
    initialized: false
  };

  function loadSavedElafgift() {
    try {
      const raw = window.localStorage?.getItem(STORAGE_KEY_ELAFGIFT);
      if (raw === null || raw === "") return DEFAULT_ELAFGIFT_EX_VAT;
      const num = Number(String(raw).replace(",", "."));
      return Number.isFinite(num) && num >= 0 ? num : DEFAULT_ELAFGIFT_EX_VAT;
    } catch {
      return DEFAULT_ELAFGIFT_EX_VAT;
    }
  }

  function saveElafgift(val) {
    const num = Number(String(val).replace(",", "."));
    const clean = Number.isFinite(num) && num >= 0 ? num : 0;
    state.elafgiftExclVat = clean;
    try {
      window.localStorage?.setItem(STORAGE_KEY_ELAFGIFT, String(clean));
    } catch {
      // Ignorer lagringsfejl i private/begrænsede kontekster
    }
    return clean;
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
    const val = Number(state.elafgiftExclVat);
    return Number.isFinite(val) && val >= 0 ? val : 0;
  }

  function toTotalExclVat(spotExclVat) {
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
    return profile.map((spot, idx) => {
      const start = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), idx, 0, 0);
      const end = new Date(start.getTime() + 60 * 60 * 1000);
      return {
        start,
        end,
        spot,
        totalExclVat: toTotalExclVat(spot),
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
        return {
          start,
          end: end && !Number.isNaN(end.getTime()) ? end : new Date(start.getTime() + 60 * 60 * 1000),
          spot,
          totalExclVat: toTotalExclVat(spot),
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

  function findCurrentRow(rows, now = new Date()) {
    if (!Array.isArray(rows) || !rows.length) return null;
    const exact = rows.find((r) => now >= r.start && now < r.end);
    if (exact) return exact;
    const currentHour = now.getHours();
    return rows.find((r) => r.start.getHours() === currentHour) || rows[0];
  }

  function annotateDay(rows) {
    if (!Array.isArray(rows) || !rows.length) {
      return { items: [], cheap: [], mid: [], high: [] };
    }
    const totals = rows.map((r) => toTotalExclVat(r.spot));
    const sorted = [...totals].sort((a, b) => a - b);
    const lowCut = sorted[Math.floor(sorted.length * 0.33)] ?? sorted[0];
    const highCut = sorted[Math.floor(sorted.length * 0.67)] ?? sorted[sorted.length - 1];

    const cheap = [];
    const mid = [];
    const high = [];

    const items = rows.map((r, idx) => {
      const totalExclVat = totals[idx];
      let tier = "mid";
      let tierLabel = "Mellem";
      if (totalExclVat <= lowCut) {
        tier = "cheap";
        tierLabel = "Billigst";
      } else if (totalExclVat >= highCut) {
        tier = "high";
        tierLabel = "Høj";
      }
      const item = { ...r, totalExclVat, tier, tierLabel };
      if (tier === "cheap") cheap.push(item);
      else if (tier === "high") high.push(item);
      else mid.push(item);
      return item;
    });

    return { items, cheap, mid, high };
  }

  function avgPrice(list) {
    if (!Array.isArray(list) || !list.length) return NaN;
    const sum = list.reduce((acc, item) => acc + item.totalExclVat, 0);
    return sum / list.length;
  }

  function slotsText(list) {
    if (!Array.isArray(list) || !list.length) return "–";
    return list.map((r) => `${pad2(r.start.getHours())}`).join(", ");
  }

  function hourRowHtml(r, isNow, isPast) {
    const tierClass = r.tier === "cheap" ? "tier-cheap" : r.tier === "high" ? "tier-high" : "tier-mid";
    const classes = ["hour-row", tierClass];
    if (isNow) classes.push("is-now");
    if (isPast) classes.push("is-past");

    return `
      <div class="${classes.join(" ")}">
        <span class="hour-time">${fmtHourRange(r.start, r.end)}</span>
        <span class="hour-tier">${r.tierLabel}</span>
        <strong class="hour-price">${fmtKr(r.totalExclVat, 2)}</strong>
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
      "background:rgba(3,7,18,0.78)",
      "backdrop-filter:blur(4px)"
    ].join(";");

    backdrop.innerHTML = `
      <div id="samlCalcModalDialog" role="dialog" aria-modal="true" aria-labelledby="samlCalcModalTitle" style="width:100%;max-width:380px;border-radius:16px;border:1px solid rgba(0,245,212,0.34);background:#0c1324;color:#eef4ff;box-shadow:0 20px 50px rgba(0,0,0,0.65);overflow:hidden;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 16px;border-bottom:1px solid rgba(255,255,255,0.09);">
          <h3 id="samlCalcModalTitle" style="margin:0;font-size:15px;font-weight:700;color:#eef4ff;">Elpris-beregning</h3>
          <button type="button" id="samlCalcCloseBtn" aria-label="Luk" style="appearance:none;border:1px solid rgba(255,255,255,0.18);background:rgba(255,255,255,0.08);color:#eef4ff;border-radius:8px;padding:5px 11px;font-size:12px;font-weight:700;cursor:pointer;">Luk</button>
        </div>
        <div id="samlCalcModalBody" style="padding:16px;"></div>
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

  function buildBreakdownHtml(row, now = new Date()) {
    const currentElafgift = getElafgiftExclVat();
    const inputVal = String(currentElafgift);

    if (!row) {
      return `
        <div style="display:flex;flex-direction:column;gap:12px;font-size:13px;">
          <p style="margin:0;color:rgba(238,244,255,0.72);">Ingen aktuel timepris fundet endnu.</p>
          <form id="samlElafgiftForm" style="display:flex;flex-direction:column;gap:8px;padding-top:8px;border-top:1px solid rgba(255,255,255,0.09);">
            <label for="samlElafgiftInput" style="font-size:12px;font-weight:700;color:#eef4ff;">Elafgift (kr./kWh ekskl. moms)</label>
            <div style="display:flex;gap:8px;">
              <input id="samlElafgiftInput" type="number" step="0.0001" min="0" value="${inputVal}" style="flex:1;min-width:0;padding:7px 10px;border-radius:9px;border:1px solid rgba(0,245,212,0.32);background:rgba(5,8,18,0.85);color:#eef4ff;font-size:13px;" />
              <button type="submit" style="appearance:none;border:1px solid rgba(0,245,212,0.42);background:rgba(0,245,212,0.16);color:#00f5d4;border-radius:9px;padding:7px 12px;font-size:12px;font-weight:700;cursor:pointer;">Gem</button>
            </div>
          </form>
        </div>
      `;
    }

    const spotExcl = Number(row.spot);
    const totalExcl = toTotalExclVat(spotExcl);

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
          <strong>${fmtKr(currentElafgift, 4)}</strong>
        </div>
        <div style="height:1px;background:rgba(255,255,255,0.10);margin:2px 0;"></div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:9px 10px;border-radius:10px;background:rgba(0,245,212,0.09);border:1px solid rgba(0,245,212,0.28);color:#00f5d4;">
          <span style="font-weight:700;">Samlet ekskl. moms</span>
          <strong style="font-size:14px;">${fmtKr(totalExcl, 2)}</strong>
        </div>

        <form id="samlElafgiftForm" style="display:flex;flex-direction:column;gap:8px;margin-top:4px;padding-top:10px;border-top:1px solid rgba(255,255,255,0.09);">
          <label for="samlElafgiftInput" style="font-size:12px;font-weight:700;color:#eef4ff;">Ret elafgift (kr./kWh ekskl. moms)</label>
          <div style="display:flex;gap:8px;">
            <input id="samlElafgiftInput" type="number" step="0.0001" min="0" value="${inputVal}" style="flex:1;min-width:0;padding:7px 10px;border-radius:9px;border:1px solid rgba(0,245,212,0.32);background:rgba(5,8,18,0.85);color:#eef4ff;font-size:13px;" />
            <button type="submit" style="appearance:none;border:1px solid rgba(0,245,212,0.42);background:rgba(0,245,212,0.16);color:#00f5d4;border-radius:9px;padding:7px 12px;font-size:12px;font-weight:700;cursor:pointer;">Gem</button>
          </div>
          <span id="samlElafgiftStatus" style="font-size:11px;color:rgba(238,244,255,0.65);min-height:14px;"></span>
        </form>
      </div>
    `;
  }

  function renderModal() {
    const backdrop = ensureModal();
    backdrop.hidden = !state.modalOpen;
    backdrop.style.display = state.modalOpen ? "flex" : "none";
    if (!state.modalOpen) return;

    const now = new Date();
    const todayAnnotated = annotateDay(state.todayRows);
    const currentRow = findCurrentRow(todayAnnotated.items, now);
    const bodyEl = backdrop.querySelector("#samlCalcModalBody");
    if (bodyEl) {
      bodyEl.innerHTML = buildBreakdownHtml(currentRow, now);
      const formEl = bodyEl.querySelector("#samlElafgiftForm");
      const inputEl = bodyEl.querySelector("#samlElafgiftInput");
      const statusEl = bodyEl.querySelector("#samlElafgiftStatus");

      formEl?.addEventListener("submit", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const raw = inputEl ? inputEl.value : "";
        const parsed = Number(String(raw).replace(",", "."));
        if (!Number.isFinite(parsed) || parsed < 0) {
          if (statusEl) {
            statusEl.style.color = "#fbbf24";
            statusEl.textContent = "Indtast et gyldigt tal (0 eller højere).";
          }
          return;
        }
        const saved = saveElafgift(parsed);
        renderCard();
        renderModal();
        const updatedStatusEl = backdrop.querySelector("#samlElafgiftStatus");
        if (updatedStatusEl) {
          updatedStatusEl.style.color = "#00f5d4";
          updatedStatusEl.textContent = `Gemt: ${fmtKr(saved, 4)} pr. kWh`;
        }
      });
    }
  }

  function renderCard() {
    const card = findElCard();
    if (!card) return;

    ensureCalcButton(card);

    const now = new Date();
    const todayAnnotated = annotateDay(state.todayRows);
    const currentRow = findCurrentRow(todayAnnotated.items, now);

    const headerPriceEl = document.getElementById("elHeaderPrice");
    if (headerPriceEl) {
      headerPriceEl.textContent = currentRow ? fmtKr(currentRow.totalExclVat, 2) : "–";
      headerPriceEl.classList.remove("price-cheap", "price-mid", "price-high");
      if (currentRow?.tier === "cheap") headerPriceEl.classList.add("price-cheap");
      else if (currentRow?.tier === "high") headerPriceEl.classList.add("price-high");
      else headerPriceEl.classList.add("price-mid");
    }

    const nowValEl = document.getElementById("nowVal");
    const nowSlotEl = document.getElementById("nowSlot");
    const nowTierBadgeEl = document.getElementById("nowTierBadge");
    if (nowValEl) nowValEl.textContent = currentRow ? fmtKr(currentRow.totalExclVat, 2) : "–";
    if (nowSlotEl) nowSlotEl.textContent = currentRow ? fmtHourRange(currentRow.start, currentRow.end) : "--:--";
    if (nowTierBadgeEl) nowTierBadgeEl.textContent = currentRow ? currentRow.tierLabel : "--";

    const cheapValEl = document.getElementById("cheapVal");
    const cheapSlotEl = document.getElementById("cheapSlot");
    if (cheapValEl) cheapValEl.textContent = fmtKr(avgPrice(todayAnnotated.cheap), 2);
    if (cheapSlotEl) cheapSlotEl.textContent = slotsText(todayAnnotated.cheap);

    const midValEl = document.getElementById("midVal");
    const midSlotEl = document.getElementById("midSlot");
    if (midValEl) midValEl.textContent = fmtKr(avgPrice(todayAnnotated.mid), 2);
    if (midSlotEl) midSlotEl.textContent = slotsText(todayAnnotated.mid);

    const highValEl = document.getElementById("highVal");
    const highSlotEl = document.getElementById("highSlot");
    if (highValEl) highValEl.textContent = fmtKr(avgPrice(todayAnnotated.high), 2);
    if (highSlotEl) highSlotEl.textContent = slotsText(todayAnnotated.high);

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
        pastList.innerHTML = pastItems.map((r) => hourRowHtml(r, false, true)).join("");
      } else {
        pastSection.style.display = "none";
        pastList.innerHTML = "";
      }
    }

    const hoursListEl = document.getElementById("hoursList");
    if (hoursListEl) {
      hoursListEl.innerHTML = activeItems.map((item) => hourRowHtml(item.row, item.isNow, false)).join("");
    }

    const tmOverviewEl = document.getElementById("tomorrowOverview");
    const tmListEl = document.getElementById("tomorrowHoursList");
    if (state.tomorrowRows.length > 0) {
      const tmAnnotated = annotateDay(state.tomorrowRows);
      if (tmOverviewEl) {
        tmOverviewEl.innerHTML = `
          <div class="tomorrow-title">I morgen</div>
          <div>Billigst: ${fmtKr(avgPrice(tmAnnotated.cheap), 2)} · Høj: ${fmtKr(avgPrice(tmAnnotated.high), 2)}</div>
        `;
      }
      if (tmListEl) {
        tmListEl.innerHTML = tmAnnotated.items.map((r) => hourRowHtml(r, false, false)).join("");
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
        : `Elafgift: ${fmtKr(getElafgiftExclVat(), 4)} · Opdateret ${fmtTimeOnly(state.lastUpdatedAt)}`;
      statusEl.textContent = state.lastError ? `${baseText} · ${state.lastError}` : baseText;
    }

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
