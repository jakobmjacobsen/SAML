(function () {
  let lastHourKey = null;
  let timerStarted = false;
  let visibilityBound = false;
  let lastCalcSummary = null;

  function removeRatePanelIfPresent() {
    document.getElementById("samlRatePanel")?.remove();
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

  function calculatePriceSummary(spot, dateObj = new Date()) {
    const spotNum = Number(spot);
    return {
      dateObj,
      spot: spotNum,
      price: spotNum
    };
  }

  function toDisplayPrice(spot, dateObj = new Date()) {
    return calculatePriceSummary(spot, dateObj).price;
  }

  function buildBreakdownHtml() {
    if (!lastCalcSummary) {
      return `<div style="color:rgba(235,242,255,0.68);">Beregningen vises, så snart priserne er indlæst.</div>`;
    }

    const c = lastCalcSummary;

    return `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
        <span style="font-weight:700;color:#00f5d4;">Aktuel beregning (${fmtTime(c.dateObj)})</span>
        <span style="font-size:11px;color:rgba(235,242,255,0.65);">kr./kWh</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:5px;">
        <div style="display:flex;justify-content:space-between;gap:10px;">
          <span style="color:rgba(235,242,255,0.76);">Spotpris (DK1)</span>
          <span style="font-weight:600;color:#eef4ff;">${fmtRateKr(c.spot)}</span>
        </div>
        <div style="border-top:1px dashed rgba(255,255,255,0.16);margin-top:4px;padding-top:6px;display:flex;justify-content:space-between;gap:10px;">
          <span style="color:rgba(235,242,255,0.8);">Aktuel pris</span>
          <span style="font-weight:800;color:#00f5d4;font-size:13px;">${fmtKr(c.price)}</span>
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

  function fallbackRows(dateObj) {
    const p = [0.35, 0.30, 0.28, 0.26, 0.28, 0.38, 0.58, 0.78, 0.85, 0.72, 0.62, 0.56, 0.52, 0.48, 0.46, 0.54, 0.74, 0.98, 1.12, 0.96, 0.78, 0.64, 0.50, 0.40];
    return p.map((s, h) => {
      const start = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate(), h, 0, 0);
      return {
        start,
        end: new Date(start.getTime() + 3600000),
        spot: s,
        dkk: toDisplayPrice(s, start)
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
          return { start, end, spot, dkk: toDisplayPrice(spot, start) };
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
    removeRatePanelIfPresent();
    ensureCalcButtonInHeader();

    const now = new Date();
    lastHourKey = currentHourKey(now);
    startAutoRefreshWatcher();

    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);

    const initialToday = annotate(fallbackRows(now));
    const initialCur = initialToday.items.find((r) => now >= r.start && now < r.end) || initialToday.items[0];
    updateHeaderPriceBadge(initialCur);
    if (initialCur && typeof initialCur.spot === "number") {
      lastCalcSummary = calculatePriceSummary(initialCur.spot, now);
    }

    const [todayRows, tomorrowRows] = await Promise.all([fetchDay(now), fetchDay(tomorrow)]);

    const rows = todayRows || fallbackRows(now);
    const source = todayRows ? "elprisenligenu.dk · DK1" : "lokal backup-profil · DK1";
    const today = annotate(rows);
    const cur = today.items.find((r) => now >= r.start && now < r.end) || today.items[0];

    updateHeaderPriceBadge(cur);
    if (cur && typeof cur.spot === "number") {
      lastCalcSummary = calculatePriceSummary(cur.spot, now);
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

  removeRatePanelIfPresent();
  ensureCalcButtonInHeader();
  window.samlLoadPrices();
})();
