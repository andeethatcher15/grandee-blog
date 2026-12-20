document.addEventListener("DOMContentLoaded", () => {
  const dayCards = Array.from(document.querySelectorAll("details.day-card"));
  if (!dayCards.length) return;

  // 1. Open target <details> card when jumping via #hash links
  function openCardById(hashOrId) {
    if (!hashOrId) return;
    const cleanId = hashOrId.replace(/^#/, "");
    const target = document.getElementById(cleanId);
    if (target && target.matches("details.day-card")) {
      target.open = true;
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  if (window.location.hash) {
    openCardById(window.location.hash);
  }

  window.addEventListener("hashchange", () => {
    openCardById(window.location.hash);
  });

  document.addEventListener("click", (event) => {
    const link = event.target.closest('a[href^="#day-"]');
    if (!link) return;
    const href = link.getAttribute("href");
    if (href && href.length > 1) {
      event.preventDefault();
      history.pushState(null, "", href);
      openCardById(href);
    }
  });

  // 2. Optional Expand / Collapse All controls if a [data-day-controls] bar exists
  const controlsHost = document.querySelector("[data-day-controls]");
  if (controlsHost) {
    const expandBtn = document.createElement("button");
    expandBtn.type = "button";
    expandBtn.className = "day-control-btn";
    expandBtn.textContent = "Expand all days";
    expandBtn.addEventListener("click", () => {
      dayCards.forEach((card) => {
        card.open = true;
      });
    });

    const collapseBtn = document.createElement("button");
    collapseBtn.type = "button";
    collapseBtn.className = "day-control-btn";
    collapseBtn.textContent = "Collapse all days";
    collapseBtn.addEventListener("click", () => {
      dayCards.forEach((card) => {
        card.open = false;
      });
    });

    controlsHost.append(expandBtn, collapseBtn);
  }
});

/**
 * Interactive GPX Route Explorer
 * Desktop (>= 768px): 2-column map + docked summary & SVG elevation profile
 * Mobile (< 768px): Map + slide-up bottom sheet with #day-X jump link
 */
function renderTmbGpxMap(mapElementId, tracks = []) {
  const mapEl = document.getElementById(mapElementId);
  if (!mapEl) return;

  if (typeof L === "undefined") {
    mapEl.innerHTML =
      '<p style="padding:1rem;margin:0;color:#555;">Leaflet could not load. Check your connection or script tags.</p>';
    return;
  }

  const pillsEl = document.getElementById("stagePills");
  const summaryPanel = document.getElementById("summaryPanel");
  const isDesktop = () => window.matchMedia("(min-width: 768px)").matches;
  const canHover = () => window.matchMedia("(hover: hover) and (pointer: fine)").matches;

  let selectedId = null;
  const routeState = new Map();

  function formatSignedStat(val, fallbackPrefix) {
    const str = String(val ?? "").trim();
    if (!str) return "";
    if (str.startsWith("+") || str.startsWith("-")) return str;
    return `${fallbackPrefix}${str}`;
  }

  function escapeHtml(val) {
    return String(val ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  const map = L.map(mapElementId, { scrollWheelZoom: false });
  L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}", {
    maxZoom: 18,
    attribution: "Tiles &copy; Esri",
  }).addTo(map);

  map.setView([45.9237, 6.8694], 11);

  new ResizeObserver(() => map.invalidateSize()).observe(mapEl);

  const combinedBounds = L.latLngBounds();

  function extendMapBounds(layerBounds) {
    if (layerBounds && layerBounds.isValid()) {
      combinedBounds.extend(layerBounds);
      map.fitBounds(combinedBounds, { padding: [24, 24] });
    }
  }

  // Haversine helper (miles) + elevation profile builder from <ele> tags
  function haversineMiles(lat1, lon1, lat2, lon2) {
    const R = 3958.8;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  function parseGpxData(xmlText) {
    const doc = new DOMParser().parseFromString(xmlText, "application/xml");
    if (doc.querySelector("parsererror")) {
      throw new Error("Invalid GPX XML");
    }

    const segments = [];
    const rawProfile = [];
    let cumMiles = 0;
    let prevPt = null;

    doc.querySelectorAll("trkseg").forEach((seg) => {
      const segCoords = [];
      seg.querySelectorAll("trkpt").forEach((pt) => {
        const lat = parseFloat(pt.getAttribute("lat"));
        const lon = parseFloat(pt.getAttribute("lon"));
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

        segCoords.push([lat, lon]);
        if (prevPt) {
          cumMiles += haversineMiles(prevPt[0], prevPt[1], lat, lon);
        }
        prevPt = [lat, lon];

        const eleNode = pt.querySelector("ele");
        if (eleNode) {
          const eleMeters = parseFloat(eleNode.textContent);
          if (Number.isFinite(eleMeters)) {
            rawProfile.push([cumMiles, Math.round(eleMeters * 3.28084)]); // feet
          }
        }
      });
      if (segCoords.length) segments.push(segCoords);
    });

    // Decimate profile to ~140 points for a crisp, lightweight SVG
    const step = Math.max(1, Math.floor(rawProfile.length / 140));
    const profile = rawProfile.filter((_, i) => i % step === 0 || i === rawProfile.length - 1);

    return { segments, profile };
  }

  function formatMilesLabel(miles) {
    if (!Number.isFinite(miles) || miles <= 0) return "0 mi";
    return miles >= 10 ? `${miles.toFixed(1)} mi` : `${miles.toFixed(2)} mi`;
  }

  function buildProfileGainLossHtml(track) {
    const gainText = formatSignedStat(track.gain ?? track.elevationGain, "+");
    const lossText = formatSignedStat(track.loss ?? track.elevationLoss, "-");
    if (!gainText && !lossText) return "";

    return `
      <div class="profile-elev-stats" role="group" aria-label="Elevation gain and loss">
        ${
          gainText
            ? `<span class="profile-pill profile-gain"><span class="profile-pill-label">Gain</span><strong class="profile-pill-value">${escapeHtml(gainText)}</strong></span>`
            : ""
        }
        ${
          lossText
            ? `<span class="profile-pill profile-loss"><span class="profile-pill-label">Loss</span><strong class="profile-pill-value">${escapeHtml(lossText)}</strong></span>`
            : ""
        }
      </div>
    `;
  }

  function buildElevationSvg(profile, color, track) {
    if (!profile || profile.length < 2) return "";
    const w = 320;
    const h = 92;
    const padX = 6;
    const padTop = 8;
    const plotBottom = 68;

    const maxD = profile[profile.length - 1][0] || 0;
    const safeMaxD = maxD > 0 ? maxD : 1;
    const elevs = profile.map((p) => p[1]);
    const minE = Math.min(...elevs);
    const maxE = Math.max(...elevs);
    const spanE = Math.max(maxE - minE, 1);

    const pts = profile.map(([d, e]) => {
      const x = padX + (d / safeMaxD) * (w - padX * 2);
      const y = plotBottom - ((e - minE) / spanE) * (plotBottom - padTop);
      return [Number(x.toFixed(1)), Number(y.toFixed(1))];
    });

    const linePath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p[0]},${p[1]}`).join(" ");
    const areaPath = `${linePath} L${pts[pts.length - 1][0]},${plotBottom} L${pts[0][0]},${plotBottom} Z`;

    const midMiles = maxD / 2;
    const midX = (w / 2).toFixed(1);

    return `
      <div class="profile-box">
        <div class="profile-head">
          <span>Elevation Profile</span>
          <span>${formatMilesLabel(maxD)}</span>
        </div>
        ${buildProfileGainLossHtml(track)}
        <svg class="profile-svg" viewBox="0 0 ${w} ${h}" aria-hidden="true">
          <path d="${areaPath}" fill="${color}" fill-opacity="0.16"></path>
          <path d="${linePath}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"></path>
          <line x1="${padX}" y1="${plotBottom}" x2="${w - padX}" y2="${plotBottom}" stroke="currentColor" stroke-opacity="0.2" stroke-width="1"></line>
          <text x="${padX}" y="${h - 4}" text-anchor="start" fill="currentColor" fill-opacity="0.7" font-size="10">0 mi</text>
          <text x="${midX}" y="${h - 4}" text-anchor="middle" fill="currentColor" fill-opacity="0.7" font-size="10">${formatMilesLabel(midMiles)}</text>
          <text x="${w - padX}" y="${h - 4}" text-anchor="end" fill="currentColor" fill-opacity="0.7" font-size="10">${formatMilesLabel(maxD)}</text>
        </svg>
      </div>
    `;
  }

  function updateMapStyles() {
    tracks.forEach((track) => {
      const entry = routeState.get(track.targetId);
      if (!entry || !entry.visibleLine) return;
      const isSelected = track.targetId === selectedId;
      if (!selectedId) {
        entry.visibleLine.setStyle({ weight: 4, opacity: 0.9 });
      } else if (isSelected) {
        entry.visibleLine.setStyle({ weight: 6, opacity: 1 });
        entry.visibleLine.bringToFront();
      } else {
        entry.visibleLine.setStyle({ weight: 3, opacity: 0.35 });
      }
    });

    if (pillsEl) {
      pillsEl.querySelectorAll(".pill-btn").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.id === selectedId);
      });
    }
  }

  function renderSummary() {
    if (!summaryPanel) return;
    const track = tracks.find((t) => t.targetId === selectedId);

    // Default state: collapsed on mobile, docked overview list on desktop
    if (!track) {
      summaryPanel.classList.remove("is-open");
      summaryPanel.innerHTML = `
        <div>
          <div class="sheet-handle"></div>
          <h3 class="summary-title">Route Explorer</h3>
          <p class="summary-hook">Click any route on the map or pick a stage below to inspect stats.</p>
          <ul class="overview-list">
            ${tracks
              .map((t) => {
                const subline = [
                  t.variant,
                  t.distance,
                  formatSignedStat(t.gain ?? t.elevationGain, "+"),
                  formatSignedStat(t.loss ?? t.elevationLoss, "-"),
                ]
                  .filter(Boolean)
                  .join(" · ");
                return `
              <li>
                <button type="button" class="overview-item" data-select="${t.targetId}">
                  <div>
                    <strong>${t.label}${t.title ? `: ${t.title}` : ""}</strong>
                    <!-- <span class="overview-meta">${escapeHtml(subline)}</span> -->
                  </div>
                  <span class="dot" style="background:${t.color || "#2563eb"}"></span>
                </button>
              </li>`;
              })
              .join("")}
          </ul>
        </div>
      `;
      summaryPanel.querySelectorAll("[data-select]").forEach((btn) => {
        btn.addEventListener("click", () => selectRoute(btn.dataset.select));
      });
      return;
    }

    const state = routeState.get(track.targetId) || {};

    summaryPanel.innerHTML = `
      <div>
        <div class="sheet-handle"></div>
        <div class="summary-header">
          <div>
            <div class="route-badge">
              <span class="swatch" style="background:${track.color || "#2563eb"}"></span>
              <span>${escapeHtml([track.label, track.variant].filter(Boolean).join(" · "))}</span>
            </div>
            <h3 class="summary-title">${escapeHtml(track.title || track.label)}</h3>
          </div>
          <button type="button" class="close-btn" id="closeSummaryBtn" aria-label="Close summary">×</button>
        </div>

        <div class="kpi-grid">
          ${
            track.movingTime
              ? `<div class="kpi"><span class="kpi-label">Moving Time</span><span class="kpi-value">${escapeHtml(track.movingTime)}</span></div>`
              : ""
          }
          ${
            track.totalTime
              ? `<div class="kpi"><span class="kpi-label">Total Time</span><span class="kpi-value">${escapeHtml(track.totalTime)}</span></div>`
              : ""
          }
        </div>

        ${buildElevationSvg(state.profile, track.color || "#2563eb", track)}
        ${track.hook ? `<p class="summary-hook">${escapeHtml(track.hook)}</p>` : ""}
      </div>

      <a class="jump-btn" href="#${track.targetId}" id="jumpToDayLink">Read ${escapeHtml(track.label)} Entry ↓</a>
    `;

    summaryPanel.classList.add("is-open");

    document.getElementById("closeSummaryBtn").addEventListener("click", clearSelection);
    document.getElementById("jumpToDayLink").addEventListener("click", () => {
      if (!isDesktop()) {
        summaryPanel.classList.remove("is-open");
      }
    });
  }

  function selectRoute(targetId) {
    selectedId = targetId;
    updateMapStyles();
    renderSummary();
  }

  function clearSelection() {
    selectedId = null;
    updateMapStyles();
    renderSummary();
  }

  map.on("click", clearSelection);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && selectedId) clearSelection();
  });

  // Build horizontal stage pills
  if (pillsEl) {
    pillsEl.innerHTML = tracks
      .map(
        (t) => `
        <button type="button" class="pill-btn" data-id="${t.targetId}">
          <span class="dot" style="background:${t.color || "#2563eb"}"></span>
          ${escapeHtml(t.label)}
        </button>`
      )
      .join("");

    pillsEl.querySelectorAll(".pill-btn").forEach((btn) => {
      btn.addEventListener("click", () => selectRoute(btn.dataset.id));
    });
  }

  // Load each <60KB GPX file and build visible + wide touch-target polylines
  tracks.forEach(async (track) => {
    routeState.set(track.targetId, { visibleLine: null, profile: [] });
    try {
      const response = await fetch(track.gpxUrl, { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${track.gpxUrl}`);

      const xmlText = await response.text();
      const { segments, profile } = parseGpxData(xmlText);
      if (!segments.length) throw new Error(`No <trkpt> coordinates in ${track.gpxUrl}`);

      const visibleLine = L.polyline(segments, {
        color: track.color || "#2563eb",
        weight: 4,
        opacity: 0.9,
        lineJoin: "round",
      }).addTo(map);

      // Wide invisible hit buffer for easy mobile tapping
      const hitLine = L.polyline(segments, {
        color: track.color || "#2563eb",
        weight: 22,
        opacity: 0,
        interactive: true,
      }).addTo(map);

      hitLine.on("click", (e) => {
        L.DomEvent.stopPropagation(e);
        selectRoute(track.targetId);
      });

      if (canHover()) {
        hitLine.on("mouseover", () => {
          if (selectedId !== track.targetId) {
            visibleLine.setStyle({ weight: 6, opacity: 1 });
          }
        });
        hitLine.on("mouseout", () => {
          if (selectedId !== track.targetId) {
            visibleLine.setStyle({ weight: 4, opacity: 0.9 });
          }
        });
      }

      routeState.set(track.targetId, { visibleLine, profile });
      extendMapBounds(visibleLine.getBounds());
      if (selectedId === track.targetId) renderSummary();
    } catch (err) {
      console.error("GPX load failed:", track.gpxUrl, err);
    }
  });

  renderSummary();
}

(() => {
  const mapSection = document.getElementById("top-map");
  const btn = document.getElementById("floatingMapBtn");
  if (!mapSection || !btn) return;

  const updateVisibility = () => {
    const rect = mapSection.getBoundingClientRect();
    btn.classList.toggle("is-visible", rect.bottom < 0);
  };

  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver(updateVisibility, { threshold: 0 });
    observer.observe(mapSection);
  }

  window.addEventListener("scroll", updateVisibility, { passive: true });
  window.addEventListener("resize", updateVisibility, { passive: true });
  window.addEventListener("hashchange", () => requestAnimationFrame(updateVisibility));
  if ("onscrollend" in window) {
    window.addEventListener("scrollend", updateVisibility, { passive: true });
  }
  document.addEventListener("DOMContentLoaded", updateVisibility);
  updateVisibility();
})();