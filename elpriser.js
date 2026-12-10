// elpriser.js — SAML (stabil prisvisning + Gem i midten + ingen tal-pile)
(() => {
  "use strict";

  const AREA = "DK1";
  const REFRESH_INTERVAL_MS = 15 * 60 * 1000;
  const STORAGE_KEY_RATES = "saml_elpriser_rates_v1";

  const DEFAULT_RATES = {
    elafgift: 0.008,
    vatMultiplier: 1.25
  };

  function cloneDefaultRates() {
    return { ...DEFAULT_RATES };
  }

  function normalizeRates(parsed) {
    const base = cloneDefaultRates();
    if (!parsed || typeof parsed !== "object") return base;
    const rawElafgift =
      typeof parsed.elafgift === "number"
        ? parsed.elafgift
        : Number(String(parsed.elafgift ?? "").replace(",", "."));
    const elafgift = Number.isFinite(rawElafgift) && rawElafgift >= 0 ? rawElafgift : base.elafgift;
    return {
      elafgift,
      vatMultiplier: base.vatMultiplier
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

  function saveElafgift(newElafgift) {
    const clean = normalizeRates({ elafgift: newElafgift }).elafgift;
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
    editingElafgift: false,
    elafgiftDraft: "",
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

  function calculateBreakdown(spotExclVat, dateObj = new Date()) {
    const spot = Number(spotExclVat);
    const elafgift = Number(activeRates.elafgift) || 0;
    const inclVat = (spot + elafgift) * activeRates.vatMultiplier;
    return {
      dateObj,
      spot,
      elafgift,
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
      .map((x) => {
        const start = new Date(x?.time_start);
        const end = x?.time_end ? new Date(x.time_end) : new Date(start.getTime() + 60 * 60 * 1000);
        const spot = Number(x?.DKK_per_kWh);
        if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || !Number.isFinite(spot)) {
          return null;
        }
        const dkk = toConsumer(spot, start);
        if (!Number.isFinite(dkk)) return null;
        return {
          start,
          end,
          spot,
          dkk,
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
      const r = await fetch(url, { cache: "no-store" });
      if (!r.ok) {
        if (r.status === 404) return { rows: [], missing: true };
        throw new Error(`HTTP ${r.status}`);
      }
      const arr = await r.json();
      if (!Array.isArray(arr) || !arr.length) {
        return { rows: fallbackRowsForDate(dateObj), missing: false };
      }
      return { rows: normalizeApiRows(arr, dateObj), missing: false };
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

  function buildElafgiftRowHtml(elafgiftVal) {
    const draftVal = state.editingElafgift ? state.elafgiftDraft : fmtInputValue(elafgiftVal);
    return `
      <div style="display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:10px;padding:7px 10px;border-radius:9px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.07);">
        <span style="color:rgba(238,244,255,0.78);white-space:nowrap;">Elafgift</span>
        <button type="button" id="samlElafgiftSaveBtn" style="appearance:none;border:1px solid rgba(0,245,212,0.42);background:rgba(0,245,212,0.16);color:#00f5d4;border-radius:7px;padding:3px 9px;font-size:11px;font-weight:700;cursor:pointer;justify-self:center;">Gem</button>
        <div style="display:flex;align-items:center;justify-content:flex-end;gap:4px;min-width:0;">
          <input
            id="samlElafgiftInput"
            type="text"
            inputmode="decimal"
            value="${draftVal}"
            aria-label="Elafgift i kr. pr. kWh"
            style="width:74px;padding:2px 4px;border-radius:6px;border:1px solid rgba(0,245,212,0.28);background:rgba(5,8,18,0.75);color:#eef4ff;font-size:12.5px;font-weight:700;text-align:right;font-variant-numeric:tabular-nums;outline:none;"
          />
          <strong style="font-variant-numeric:tabular-nums;white-space:nowrap;">kr.</strong>
        </div>
      </div>
    `;
  }

  function buildBreakdownHtml(row, now = new Date()) {
    const elafgiftVal = Number(activeRates.elafgift) || 0;
    if (!row) {
      return `
        <div style="display:flex;flex-direction:column;gap:8px;font-size:12.5px;">
          <p style="margin:0;color:rgba(238,244,255,0.72);">Ingen aktuel timepris fundet endnu.</p>
          ${buildElafgiftRowHtml(elafgiftVal)}
          <span id="samlElafgiftStatus" style="font-size:11px;color:#00f5d4;min-height:14px;"></span>
        </div>
      `;
    }

    const c = calculateBreakdown(row.spot, now);

    return `
      <div style="display:flex;flex-direction:column;gap:8px;font-size:12.5px;">
        <div style="display:flex;align-items:center;justify-content:space-between;font-size:11.5px;color:rgba(238,244,255,0.72);">
          <span>Lige nu (${fmtTimeOnly(now)})</span>
          <span>kr./kWh</span>
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:7px 10px;border-radius:9px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.07);">
          <span style="color:rgba(238,244,255,0.78);">Spotpris (${AREA})</span>
          <strong style="font-variant-numeric:tabular-nums;">${fmtRateKr(c.spot)}</strong>
        </div>
        ${buildElafgiftRowHtml(c.elafgift)}
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:9px 10px;border-radius:10px;background:rgba(0,245,212,0.10);border:1px solid rgba(0,245,212,0.30);color:#00f5d4;">
          <span style="font-weight:700;">Inkl. 25 % moms</span>
          <strong style="font-size:14px;font-variant-numeric:tabular-nums;">${fmtKr(c.inclVat, 2)}</strong>
        </div>
        <span id="samlElafgiftStatus" style="font-size:11px;color:#00f5d4;min-height:14px;"></span>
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
      const inputEl = bodyEl.querySelector("#samlElafgiftInput");
      const saveBtn = bodyEl.querySelector("#samlElafgiftSaveBtn");
      const statusEl = bodyEl.querySelector("#samlElafgiftStatus");

      inputEl?.addEventListener("focus", () => {
        state.editingElafgift = true;
        state.elafgiftDraft = inputEl.value;
      });

      inputEl?.addEventListener("input", () => {
        state.editingElafgift = true;
        state.elafgiftDraft = inputEl.value;
      });

      const applyElafgift = (ev) => {
        if (ev) ev.stopPropagation();
        const raw = inputEl ? inputEl.value : state.elafgiftDraft;
        const parsed = Number(String(raw).trim().replace(",", "."));
        if (!Number.isFinite(parsed) || parsed < 0) {
          if (statusEl) {
            statusEl.style.color = "#fbbf24";
            statusEl.textContent = "Indtast et gyldigt tal (0 eller højere).";
          }
          return;
        }
        const saved = saveElafgift(parsed);
        state.editingElafgift = false;
        state.elafgiftDraft = "";
        state.todayRows = recalculateRows(state.todayRows);
        state.tomorrowRows = recalculateRows(state.tomorrowRows);
        renderCard();
        renderModal();
        const updatedStatusEl = backdrop.querySelector("#samlElafgiftStatus");
        if (updatedStatusEl) {
          updatedStatusEl.style.color = "#00f5d4";
          updatedStatusEl.textContent = `Gemt: ${fmtRateKr(saved)}`;
        }
      };

      saveBtn?.addEventListener("click", applyElafgift);
      inputEl?.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          applyElafgift(ev);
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
        : `Elafgift: ${fmtRateKr(activeRates.elafgift)} · Opdateret ${fmtTimeOnly(state.lastUpdatedAt)}`;
      statusEl.textContent = state.lastError ? `${baseText} · ${state.lastError}` : baseText;
    }

    if (state.modalOpen && !state.editingElafgift) {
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
