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
  let initialFitDone = false;
  const routeState = new Map();
  const fullBounds = L.latLngBounds();
  const FALLBACK_COLORS = {
  "day-1": "#0057b8",
  "day-2": "#e05a1e",
  "day-3": "#16803c",
  "day-4": "#c2185b",
  "day-5": "#d49b00",
  "day-6": "#4f46e5",
  "day-7": "#00838f",
  "day-gear": "#2b303a",
  "day-midi": "#2b303a",
};

function resolveTrackColor(track) {
  if (track.color) return track.color;
  const el = track.targetId ? document.getElementById(track.targetId) : null;
  const cssColor = el
    ? getComputedStyle(el).getPropertyValue("--day-accent").trim()
    : "";
  return cssColor || FALLBACK_COLORS[track.targetId] || "#0057b8";
}

// Normalize once so polylines, pills, overview dots, and SVG profiles all share the exact hex
tracks.forEach((t) => {
  t.color = resolveTrackColor(t);
});

  function formatSignedStat(val, fallbackPrefix) {
    const str = String(val ?? "").trim();
    if (!str) return "";
    if (str.startsWith("+") || str.startsWith("-")) return str;
    return `${fallbackPrefix}${str}`;
  }

  function escapeHtml(val) {
    const amp = String.fromCharCode(38);
    return String(val ?? "")
      .replace(/&/g, `${amp}amp;`)
      .replace(/</g, `${amp}lt;`)
      .replace(/>/g, `${amp}gt;`)
      .replace(/"/g, `${amp}quot;`);
  }

  const map = L.map(mapElementId, { scrollWheelZoom: false, minZoom: 8 });
  L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}",
    {
      maxZoom: 18,
      attribution: "Tiles © Esri",
    }
  ).addTo(map);

  // Neutral Mont Blanc fallback while GPX files fetch
  map.setView([45.9237, 6.8694], 10);

  function fitFullRoute(animate = false) {
    map.invalidateSize({ pan: false });
    if (fullBounds.isValid()) {
      const sw = fullBounds.getSouthWest();
      const ne = fullBounds.getNorthEast();
      const latSpan = ne.lat - sw.lat;
      const lngSpan = ne.lng - sw.lng;

      // Guard against an outlier point pulling the camera far outside the route area
      if (latSpan > 2.5 || lngSpan > 2.5) {
        console.warn("Outlier GPX bounds detected:", fullBounds.toBBoxString());
        map.setView([45.9237, 6.8694], 10, { animate });
        return;
      }

      map.fitBounds(fullBounds, {
        padding: [12, 12],
        maxZoom: 13,
        animate,
      });
    }
  }

  // Keep Leaflet tiles synced with container resizes; re-fit once if first paint was 0x0
  new ResizeObserver(() => {
    map.invalidateSize({ pan: false });
    if (!initialFitDone && fullBounds.isValid() && map.getSize().x > 0 && map.getSize().y > 0) {
      initialFitDone = true;
      fitFullRoute(false);
    }
  }).observe(mapEl);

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
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) return;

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

    if (!track) {
      summaryPanel.classList.remove("is-open");
      summaryPanel.innerHTML = `
        <div>
          <div class="sheet-handle"></div>
          <h3 class="summary-title">Route Explorer</h3>
          <p class="summary-hook">Click any route on the map or pick a stage below to inspect stats.</p>
          <ul class="overview-list">
            ${tracks
              .map(
                (t) => `
              <li>
                <button type="button" class="overview-item" data-select="${t.targetId}">
                  <div>
                    <strong>${t.label}${t.title ? `: ${t.title}` : ""}</strong>
                  </div>
                  <span class="dot" style="background:${t.color || "#2563eb"}"></span>
                </button>
              </li>`
              )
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

    const entry = routeState.get(targetId);
    if (entry?.bounds?.isValid()) {
      map.fitBounds(entry.bounds, { padding: [36, 36], maxZoom: 13, animate: true });
    }
  }

  function clearSelection() {
    selectedId = null;
    updateMapStyles();
    renderSummary();
    fitFullRoute(true);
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

  // Load all GPX files first, then fit the full loop ONCE deterministically
  Promise.allSettled(
    tracks.map(async (track) => {
      if (!track.gpxUrl) return;
      routeState.set(track.targetId, { visibleLine: null, bounds: null, profile: [] });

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

      const hoverLabel = track.title ? `${track.label}: ${track.title}` : track.label;

      if (canHover()) {
        hitLine.bindTooltip(escapeHtml(hoverLabel), {
          sticky: true,
          direction: "top",
          opacity: 0.95,
          className: "route-hover-tooltip",
        });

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

      const layerBounds = visibleLine.getBounds();
      if (layerBounds.isValid()) {
        fullBounds.extend(layerBounds);
      }

      routeState.set(track.targetId, { visibleLine, bounds: layerBounds, profile });
      if (selectedId === track.targetId) renderSummary();
    })
  ).then((results) => {
    const failed = results.filter((r) => r.status === "rejected");
    if (failed.length) {
      console.warn("Some GPX tracks failed to load:", failed.map((f) => f.reason));
    }

    requestAnimationFrame(() => {
      map.invalidateSize({ pan: false });
      if (!selectedId && fullBounds.isValid()) {
        initialFitDone = true;
        fitFullRoute(false);
      }
    });
    setTimeout(() => map.invalidateSize({ pan: false }), 250);
  });

  renderSummary();
}

(() => {
  const mapSection = document.getElementById("top-map");
  const strip = document.getElementById("stageStrip");
  const labelEl = document.getElementById("stageStripLabel");
  const dotEl = document.getElementById("stageStripDot");
  const prevLink = document.getElementById("stagePrevLink");
  const nextLink = document.getElementById("stageNextLink");
  const floatingBtn = document.getElementById("floatingMapBtn");
  const sections = Array.from(
  document.querySelectorAll("section.day-section[id], section.gear-section[id]")
);

  if (!mapSection || !strip || !sections.length) return;

  const anchorOffset = 96; // matches scroll-margin-top clearance
  let rafId = null;

  const getStageLabel = (section) => {
    const kicker = section.querySelector(".day-kicker")?.textContent?.trim();
    const heading = section.querySelector(".day-title, h2, h3")?.textContent?.trim();
    return kicker || heading || section.id;
  };

  const setNavLink = (link, targetSection, prefix) => {
    if (!link) return;
    if (!targetSection) {
      link.href = "#";
      link.setAttribute("aria-disabled", "true");
      link.removeAttribute("title");
      return;
    }
    const label = getStageLabel(targetSection);
    link.href = `#${targetSection.id}`;
    link.removeAttribute("aria-disabled");
    link.title = `${prefix}: ${label}`;
  };

  const update = () => {
    rafId = null;

    const pastMap = mapSection.getBoundingClientRect().bottom < 0;
    strip.hidden = !pastMap;
    strip.classList.toggle("is-visible", pastMap);

    if (floatingBtn) {
      floatingBtn.classList.toggle("is-visible", pastMap && strip.offsetHeight === 0);
    }

    if (!pastMap) return;

    let currentIndex = 0;
    for (let i = 0; i < sections.length; i += 1) {
      if (sections[i].getBoundingClientRect().top <= anchorOffset) {
        currentIndex = i;
      } else {
        break;
      }
    }

    const current = sections[currentIndex];
    const accent = getComputedStyle(current).getPropertyValue("--day-accent").trim();

    if (labelEl) labelEl.textContent = getStageLabel(current);
    if (dotEl && accent) dotEl.style.backgroundColor = accent;

    setNavLink(prevLink, sections[currentIndex - 1] || null, "Previous");
    setNavLink(nextLink, sections[currentIndex + 1] || null, "Next");
  };

  const scheduleUpdate = () => {
    if (rafId !== null) return;
    rafId = window.requestAnimationFrame(update);
  };

  window.addEventListener("scroll", scheduleUpdate, { passive: true });
  window.addEventListener("resize", scheduleUpdate, { passive: true });
  document.addEventListener("DOMContentLoaded", update);
  update();
})();