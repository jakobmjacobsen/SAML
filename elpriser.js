// elpriser.js — SAML (fuld forbrugerberegning + redigerbar elafgift i beregning + stabil luk-knap)
(() => {
  "use strict";

  const AREA = "DK1";
  const REFRESH_INTERVAL_MS = 15 * 60 * 1000;
  const STORAGE_KEY_RATES = "saml_elpriser_rates_v1";

  const DEFAULT_RATES_EXCL_VAT = {
    elafgift: 0.008,
    energinet: 0.115,
    vindstoedSpotFee: 0.0,
    n1: {
      summer: { low: 0.1098, high: 0.1647, peak: 0.4283 },
      winter: { low: 0.1098, high: 0.3295, peak: 0.9884 }
    },
    vatMultiplier: 1.25
  };

  function cloneDefaultRates() {
    return JSON.parse(JSON.stringify(DEFAULT_RATES_EXCL_VAT));
  }

  function normalizeRates(parsed) {
    const base = cloneDefaultRates();
    if (!parsed || typeof parsed !== "object") return base;
    const parseNum = (v, fb) => {
      const n = typeof v === "number" ? v : Number(String(v ?? "").replace(",", "."));
      return Number.isFinite(n) && n >= 0 ? n : fb;
    };
    return {
      elafgift: parseNum(parsed.elafgift, base.elafgift),
      energinet: parseNum(parsed.energinet, base.energinet),
      vindstoedSpotFee: parseNum(parsed.vindstoedSpotFee, base.vindstoedSpotFee),
      n1: {
        summer: {
          low: parseNum(parsed.n1?.summer?.low, base.n1.summer.low),
          high: parseNum(parsed.n1?.summer?.high, base.n1.summer.high),
          peak: parseNum(parsed.n1?.summer?.peak, base.n1.summer.peak)
        },
        winter: {
          low: parseNum(parsed.n1?.winter?.low, base.n1.winter.low),
          high: parseNum(parsed.n1?.winter?.high, base.n1.winter.high),
          peak: parseNum(parsed.n1?.winter?.peak, base.n1.winter.peak)
        }
      },
      vatMultiplier: 1.25
    };
  }

  function loadRates() {
    try {
      const raw = window.localStorage?.getItem(STORAGE_KEY_RATES);
      if (!raw) return cloneDefaultRates();
      return normalizeRates(JSON.parse(raw));
    } catch {
      return cloneDefaultRates();
    }
  }

  function saveElafgiftToRates(newElafgift) {
    const clean = normalizeRates({ ...activeRates, elafgift: newElafgift }).elafgift;
    activeRates = { ...activeRates, elafgift: clean };
    try {
      window.localStorage?.setItem(STORAGE_KEY_RATES, JSON.stringify(activeRates));
    } catch {
      // Ignorer lagringsfejl
    }
    return clean;
  }

  let activeRates = loadRates();

  const state = {
    todayRows: [],
    tomorrowRows: [],
    todayKey: "",
    tomorrowKey: "",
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
    if (typeof num !== "number" || Number.isNaN(num)) return "--";
    return `${num.toFixed(decimals).replace(".", ",")} kr.`;
  }

  function fmtRateKr(num) {
    if (typeof num !== "number" || Number.isNaN(num)) return "--";
    return `${num.toFixed(4).replace(".", ",")} kr.`;
  }

  function fmtTimeOnly(d) {
    if (!(d instanceof Date) || Number.isNaN(d.getTime())) return "--:--";
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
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

  function calculateConsumerBreakdown(spotExclVat, dateObj) {
    const spot = Number(spotExclVat);
    const n1Info = getN1PeriodInfo(dateObj);
    const elafgift = Number(activeRates.elafgift) || 0;
    const energinet = Number(activeRates.energinet) || 0;
    const vindstoed = Number(activeRates.vindstoedSpotFee) || 0;
    const exclVat = spot + n1Info.rate + elafgift + energinet + vindstoed;
    const inclVat = exclVat * activeRates.vatMultiplier;
    return {
      dateObj,
      spot,
      n1Label: n1Info.label,
      n1Tariff: n1Info.rate,
      elafgift,
      energinet,
      vindstoed,
      exclVat,
      inclVat
    };
  }

  function toConsumer(spotExclVat, dateObj) {
    return calculateConsumerBreakdown(spotExclVat, dateObj).inclVat;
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
    const elafgiftVal = Number(activeRates.elafgift) || 0;
    if (!row) {
      return `<p style="margin:0;font-size:13px;color:rgba(238,244,255,0.72);">Ingen aktuel timepris fundet endnu.</p>`;
    }

    const c = calculateConsumerBreakdown(row.spot, now);
    const lines = [
      ["Spotpris (DK1)", fmtRateKr(c.spot)],
      [c.n1Label, fmtRateKr(c.n1Tariff)],
      ["Elafgift", fmtRateKr(c.elafgift)],
      ["Energinet", fmtRateKr(c.energinet)]
    ];
    if (c.vindstoed !== 0) {
      lines.push(["Spot-tillæg", fmtRateKr(c.vindstoed)]);
    }

    const linesHtml = lines
      .map(
        ([lbl, val]) => `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 10px;border-radius:9px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.07);">
          <span style="color:rgba(238,244,255,0.78);">${lbl}</span>
          <strong>${val}</strong>
        </div>
      `
      )
      .join("");

    return `
      <div style="display:flex;flex-direction:column;gap:8px;font-size:12.5px;">
        <div style="display:flex;align-items:center;justify-content:space-between;font-size:11.5px;color:rgba(238,244,255,0.72);">
          <span>Lige nu (${fmtTimeOnly(now)})</span>
          <span>kr./kWh</span>
        </div>
        ${linesHtml}
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:7px 10px;border-radius:9px;background:rgba(255,255,255,0.02);border-top:1px dashed rgba(255,255,255,0.16);">
          <span>Samlet ekskl. moms</span>
          <strong>${fmtRateKr(c.exclVat)}</strong>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:9px 10px;border-radius:10px;background:rgba(0,245,212,0.10);border:1px solid rgba(0,245,212,0.30);color:#00f5d4;">
          <span style="font-weight:700;">Inkl. 25 % moms</span>
          <strong style="font-size:14px;">${fmtKr(c.inclVat, 2)}</strong>
        </div>

        <form id="samlElafgiftForm" style="display:flex;flex-direction:column;gap:7px;margin-top:6px;padding-top:10px;border-top:1px solid rgba(255,255,255,0.09);">
          <label for="samlElafgiftInput" style="font-size:12px;font-weight:700;color:#eef4ff;">Ret elafgift (kr./kWh ekskl. moms)</label>
          <div style="display:flex;gap:8px;">
            <input id="samlElafgiftInput" type="number" step="0.0001" min="0" value="${elafgiftVal}" style="flex:1;min-width:0;padding:7px 10px;border-radius:9px;border:1px solid rgba(0,245,212,0.32);background:rgba(5,8,18,0.85);color:#eef4ff;font-size:13px;" />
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
    const todayAnnotated = annotate(state.todayRows);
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
        const saved = saveElafgiftToRates(parsed);
        state.todayRows = recalculateRows(state.todayRows);
        state.tomorrowRows = recalculateRows(state.tomorrowRows);
        renderCard();
        renderModal();
        const updatedStatusEl = backdrop.querySelector("#samlElafgiftStatus");
        if (updatedStatusEl) {
          updatedStatusEl.style.color = "#00f5d4";
          updatedStatusEl.textContent = `Gemt: ${fmtRateKr(saved)}`;
        }
      });
    }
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
      nowTierBadgeEl.textContent =
        currentRow?.tier === "cheap" ? "Billigst" : currentRow?.tier === "high" ? "Høj" : "Mellem";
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
        : `Elafgift: ${fmtRateKr(activeRates.elafgift)} · Opdateret ${fmtTimeOnly(state.lastUpdatedAt)}`;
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
