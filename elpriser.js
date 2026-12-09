(function () {
  let lastHourKey = null;
  let timerStarted = false;
  let visibilityBound = false;

  // Satser i kr./kWh ekskl. moms (tilpasset 2026 for DK1 / N1 / Vindstød via Elforbundet)
  const RATES_EXCL_VAT = {
    elafgift2026: 0.008, // 0,8 øre/kWh i 2026-2027
    energinet: 0.115, // 4,3 øre transmission + 7,2 øre system i 2026
    vindstoedSpotFee: 0.0, // Elforbundet-aftale uden selskabstillæg på kWh-pris
    n1: {
      summer: {
        low: 0.1098, // 00-06 lavlast sommer
        high: 0.1647, // 06-17 og 21-24 højlast sommer
        peak: 0.4283 // 17-21 spidslast sommer
      },
      winter: {
        low: 0.1098, // 00-06 lavlast vinter
        high: 0.3295, // 06-17 og 21-24 højlast vinter
        peak: 0.9884 // 17-21 spidslast vinter
      }
    },
    vatMultiplier: 1.25 // 25 % moms
  };

  function fmtKr(v) {
    return v.toFixed(2).replace(".", ",") + " kr.";
  }

  function fmtTime(d) {
    return d.toLocaleTimeString("da-DK", { hour: "2-digit", minute: "2-digit" });
  }

  function isWinterSeason(dateObj) {
    // Vintertarif: oktober (9) t.o.m. marts (2)
    const m = dateObj.getMonth();
    return m >= 9 || m <= 2;
  }

  function getN1TariffExclVat(dateObj) {
    const h = dateObj.getHours();
    const season = isWinterSeason(dateObj) ? RATES_EXCL_VAT.n1.winter : RATES_EXCL_VAT.n1.summer;
    if (h >= 0 && h < 6) return season.low;
    if (h >= 17 && h < 21) return season.peak;
    return season.high;
  }

  function toConsumer(spot, dateObj = new Date()) {
    const n1Tariff = getN1TariffExclVat(dateObj);
    const exclVat =
      Number(spot) +
      RATES_EXCL_VAT.elafgift2026 +
      RATES_EXCL_VAT.energinet +
      RATES_EXCL_VAT.vindstoedSpotFee +
      n1Tariff;
    return exclVat * RATES_EXCL_VAT.vatMultiplier;
  }

  function fallbackRows(dateObj) {
    const p = [0.35, 0.30, 0.28, 0.26, 0.28, 0.38, 0.58, 0.78, 0.85, 0.72, 0.62, 0.56, 0.52, 0.48, 0.46, 0.54, 0.74, 0.98, 1.12, 0.96, 0.78, 0.64, 0.50, 0.40];
    return p.map((s, h) => {
      const start = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate(), h, 0, 0);
      return { start, end: new Date(start.getTime() + 3600000), dkk: toConsumer(s, start) };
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
          return { start, end, dkk: toConsumer(Number(x.DKK_per_kWh), start) };
        })
        .filter((x) => !isNaN(x.start) && !isNaN(x.end) && !isNaN(x.dkk));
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
    const now = new Date();
    lastHourKey = currentHourKey(now);
    startAutoRefreshWatcher();

    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);

    const initialToday = annotate(fallbackRows(now));
    updateHeaderPriceBadge(initialToday.items.find((r) => now >= r.start && now < r.end) || initialToday.items[0]);

    const liveToday = await fetchDay(now);
    const liveTomorrow = await fetchDay(tomorrow);

    const rows = liveToday || fallbackRows(now);
    const source = liveToday ? "elprisenligenu.dk · N1 DK1" : "lokal backup-profil · N1 DK1";
    const today = annotate(rows);
    const cur = today.items.find((r) => now >= r.start && now < r.end) || today.items[0];

    updateHeaderPriceBadge(cur);

    const nowCard = document.getElementById("nowCard");
    if (nowCard) {
      nowCard.classList.remove("tier-cheap", "tier-mid", "tier-high");
      nowCard.classList.add("tier-" + cur.tier);
    }

    const tierBadge = document.getElementById("nowTierBadge");
    if (tierBadge) {
      tierBadge.textContent = cur.tier === "cheap" ? "Billigst" : cur.tier === "high" ? "Høj" : "Mellem";
    }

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

    renderTodayLists(today);

    const tmBanner = document.getElementById("tomorrowOverview");
    const tmGrid = document.getElementById("tomorrowHoursList");

    if (tmBanner && tmGrid) {
      if (liveTomorrow && liveTomorrow.length) {
        const tm = annotate(liveTomorrow);
        tmBanner.innerHTML =
          `<div class="tomorrow-title">I morgen</div>` +
          `<div class="tomorrow-tiers">` +
          `<div class="tm-tier cheap"><span class="tm-lbl">Billigst:</span> ${rangeText(tm.cheap)} (${intervalsText(tm.cheap)})</div>` +
          `<div class="tm-tier mid"><span class="tm-lbl">Mellem:</span> ${rangeText(tm.mid)} (${intervalsText(tm.mid)})</div>` +
          `<div class="tm-tier high"><span class="tm-lbl">Dyrest:</span> ${rangeText(tm.high)} (${intervalsText(tm.high)})</div>` +
          `</div>`;
        renderTomorrowList(tmGrid, tm);
      } else {
        tmBanner.innerHTML = `<div class="tomorrow-title">I morgen</div><div>Ikke offentliggjort endnu</div>`;
        tmGrid.innerHTML = "";
      }
    }

    const statusMsg = document.getElementById("statusMsg");
    if (statusMsg) {
      statusMsg.textContent = "Opdateret " + fmtTime(new Date()) + " · " + source;
    }
  };

  window.samlLoadPrices();
})();
