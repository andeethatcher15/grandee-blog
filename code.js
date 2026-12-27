function escapeSummaryHtml(val) {
  const amp = String.fromCharCode(38);
  return String(val ?? "")
    .replace(/&/g, `${amp}amp;`)
    .replace(/</g, `${amp}lt;`)
    .replace(/>/g, `${amp}gt;`)
    .replace(/"/g, `${amp}quot;`);
}

function createEndpointFlagIcon(kind) {
  const isBoth = kind === "both";
  const label = isBoth ? "S/F" : kind === "start" ? "S" : "F";
  const width = isBoth ? 36 : 26;
  const height = 26;

  return L.divIcon({
    className: `route-flag-icon is-${kind}`,
    html: `
      <span class="flag-pole" aria-hidden="true"></span>
      <span class="flag-pennant">${label}</span>
    `,
    iconSize: [width, height],
    iconAnchor: [3, height], // flagpole base sits on exact GPX point
  });
}

function addStartFinishMarkers(map, segments, canHover) {
  if (!map || !Array.isArray(segments) || !segments.length) return [];

  const startPt = segments[0]?.[0];
  const lastSeg = segments[segments.length - 1];
  const endPt = lastSeg?.[lastSeg.length - 1];
  if (!startPt || !endPt) return [];

  const sameSpot =
    Math.hypot(startPt[0] - endPt[0], startPt[1] - endPt[1]) < 0.00025; // ~25 m

  const created = [];

  if (sameSpot) {
    const bothMarker = L.marker(startPt, {
      icon: createEndpointFlagIcon("both"),
      interactive: canHover,
      keyboard: false,
      zIndexOffset: 200,
    }).addTo(map);

    if (canHover) {
      bothMarker.bindTooltip("Start / Finish", {
        direction: "top",
        offset: [12, -24],
        opacity: 0.95,
        className: "route-hover-tooltip",
      });
    }
    created.push(bothMarker);
    return created;
  }

  const startMarker = L.marker(startPt, {
    icon: createEndpointFlagIcon("start"),
    interactive: canHover,
    keyboard: false,
    zIndexOffset: 200,
  }).addTo(map);

  const finishMarker = L.marker(endPt, {
    icon: createEndpointFlagIcon("finish"),
    interactive: canHover,
    keyboard: false,
    zIndexOffset: 200,
  }).addTo(map);

  if (canHover) {
    startMarker.bindTooltip("Start", {
      direction: "top",
      offset: [12, -24],
      opacity: 0.95,
      className: "route-hover-tooltip",
    });
    finishMarker.bindTooltip("Finish", {
      direction: "top",
      offset: [12, -24],
      opacity: 0.95,
      className: "route-hover-tooltip",
    });
  }

  created.push(startMarker, finishMarker);
  return created;
}

function buildSummaryPhotoHtml(photo, altText, caption) {
  if (!photo) return "";
  const safeSrc = escapeSummaryHtml(photo);
  const safeAlt = escapeSummaryHtml(altText || caption || "Route highlight photo");
  const safeCaption = caption ? `<figcaption>${escapeSummaryHtml(caption)}</figcaption>` : "";

  return `
    <figure class="summary-photo">
      <img src="${safeSrc}" alt="${safeAlt}" loading="lazy">
      ${safeCaption}
    </figure>
  `;
}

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
    const link = event.target.closest('a[href^="#day-"], a[href^="#stop-"]');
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
 * Interactive GPX Route Explorer (Multi-Track / Multi-Day)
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

  tracks.forEach((t) => {
    t.color = resolveTrackColor(t);
  });

  function formatSignedStat(val, fallbackPrefix) {
    const str = String(val ?? "").trim();
    if (!str) return "";
    if (str.startsWith("+") || str.startsWith("-")) return str;
    return `${fallbackPrefix}${str}`;
  }

  const map = L.map(mapElementId, {
    scrollWheelZoom: true,
    minZoom: 8,
    wheelDebounceTime: 40,
    wheelPxPerZoomLevel: 80,
  });

  L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}",
    {
      maxZoom: 18,
      attribution: "Tiles © Esri",
    }
  ).addTo(map);

  map.scrollWheelZoom.disable();
  map.on("mouseover", () => map.scrollWheelZoom.enable());
  map.on("mouseout", () => map.scrollWheelZoom.disable());

  map.setView([45.9237, 6.8694], 10);

  function fitFullRoute(animate = false) {
    map.invalidateSize({ pan: false });
    if (fullBounds.isValid()) {
      const sw = fullBounds.getSouthWest();
      const ne = fullBounds.getNorthEast();
      const latSpan = ne.lat - sw.lat;
      const lngSpan = ne.lng - sw.lng;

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

  new ResizeObserver(() => {
    map.invalidateSize({ pan: false });
    if (!initialFitDone && fullBounds.isValid() && map.getSize().x > 0 && map.getSize().y > 0) {
      initialFitDone = true;
      fitFullRoute(false);
    }
  }).observe(mapEl);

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
            rawProfile.push([cumMiles, Math.round(eleMeters * 3.28084)]);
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
            ? `<span class="profile-pill profile-gain"><span class="profile-pill-label">Gain</span><strong class="profile-pill-value">${escapeSummaryHtml(gainText)}</strong></span>`
            : ""
        }
        ${
          lossText
            ? `<span class="profile-pill profile-loss"><span class="profile-pill-label">Loss</span><strong class="profile-pill-value">${escapeSummaryHtml(lossText)}</strong></span>`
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
        entry.visibleLine.setStyle({ color: track.color || "#2563eb", weight: 4, opacity: 0.9 });
      } else if (isSelected) {
        entry.visibleLine.setStyle({ color: track.color || "#2563eb", weight: 6, opacity: 1 });
        entry.visibleLine.bringToFront();
      } else {
        entry.visibleLine.setStyle({ color: "#9ca3af", weight: 3, opacity: 0.45 });
      }
    });

    if (pillsEl) {
      const hasSelection = Boolean(selectedId);
      pillsEl.classList.toggle("has-selection", hasSelection);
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
                    <strong>${escapeSummaryHtml(t.label)}${t.title ? `: ${escapeSummaryHtml(t.title)}` : ""}</strong>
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
              <span>${escapeSummaryHtml([track.label, track.variant].filter(Boolean).join(" · "))}</span>
            </div>
            <h3 class="summary-title">${escapeSummaryHtml(track.title || track.label)}</h3>
          </div>
          <button type="button" class="close-btn" id="closeSummaryBtn" aria-label="Close summary">×</button>
        </div>

      <div class="kpi-grid">
          ${
            track.movingTime
              ? `<div class="kpi"><span class="kpi-label">Moving Time</span><span class="kpi-value">${escapeSummaryHtml(track.movingTime)}</span></div>`
              : ""
          }
          ${
            track.totalTime
              ? `<div class="kpi"><span class="kpi-label">Total Time</span><span class="kpi-value">${escapeSummaryHtml(track.totalTime)}</span></div>`
              : ""
          }
          ${
            track.stay
              ? `<div class="kpi-stay" style="--stage-accent:${escapeSummaryHtml(track.color || "#1e2421")}">
                   <div class="kpi-stay-head">
                     <span class="kpi-label">Night Stay</span>
                     <span class="kpi-stay-name">${escapeSummaryHtml(track.stay)}</span>
                   </div>
                   ${track.stayNote ? `<p class="kpi-stay-note">${escapeSummaryHtml(track.stayNote)}</p>` : ""}
                 </div>`
              : ""
          }
        </div>

        ${buildElevationSvg(state.profile, track.color || "#2563eb", track)}
        ${buildSummaryPhotoHtml(
          track.photo,
          track.photoAlt || `${track.label} ${track.title || ""}`.trim(),
          track.photoCaption
        )}
        ${track.hook ? `<p class="summary-hook">${escapeSummaryHtml(track.hook)}</p>` : ""}
      </div>

      <a class="jump-btn" href="#${track.targetId}" id="jumpToDayLink">Read ${escapeSummaryHtml(track.label)} Entry ↓</a>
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

  if (pillsEl) {
    pillsEl.innerHTML = tracks
      .map(
        (t) => `
        <button type="button" class="pill-btn" data-id="${t.targetId}">
          <span class="dot" style="background:${t.color || "#2563eb"}"></span>
          ${escapeSummaryHtml(t.label)}
        </button>`
      )
      .join("");

    pillsEl.querySelectorAll(".pill-btn").forEach((btn) => {
      btn.addEventListener("click", () => selectRoute(btn.dataset.id));
    });
  }

  Promise.allSettled(
    tracks.map(async (track) => {
      if (!track.gpxUrl) return;
      routeState.set(track.targetId, { visibleLine: null, bounds: null, profile: [], segments: [] });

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
        hitLine.bindTooltip(escapeSummaryHtml(hoverLabel), {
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

      routeState.set(track.targetId, { visibleLine, bounds: layerBounds, profile, segments });
      if (selectedId === track.targetId) renderSummary();
    })
  ).then((results) => {
    const failed = results.filter((r) => r.status === "rejected");
    if (failed.length) {
      console.warn("Some GPX tracks failed to load:", failed.map((f) => f.reason));
    }

    const loadedSegments = tracks
      .map((t) => routeState.get(t.targetId)?.segments)
      .filter((segs) => Array.isArray(segs) && segs.length);

    if (loadedSegments.length) {
      const startPt = loadedSegments[0][0][0];
      const lastTrackSegs = loadedSegments[loadedSegments.length - 1];
      const endPt = lastTrackSegs[lastTrackSegs.length - 1].slice(-1)[0];
      addStartFinishMarkers(map, [[startPt], [endPt]], canHover());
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

/**
 * Single-GPX Route + Declarative HTML Highlight Markers
 * Reads `data-gpx` on #top-map and `data-lat` / `data-lng` on `[id][data-lat][data-lng]`.
 * Displays single-line `lat, lng` coordinates with one-click Copy and greys out unselected stops.
 */
document.addEventListener("DOMContentLoaded", () => {
  const explorer = document.getElementById("top-map");
  const gpxUrl = explorer?.dataset.gpx;
  const mapEl = document.getElementById("route-map") || document.getElementById("tmb-map");
  if (!explorer || !gpxUrl || !mapEl || typeof L === "undefined") return;

  const pillsEl = document.getElementById("stagePills");
  const summaryPanel = document.getElementById("summaryPanel");
  const routeColor = explorer.dataset.routeColor || "#2b303a";
  const isDesktop = () => window.matchMedia("(min-width: 768px)").matches;
  const canHover = () => window.matchMedia("(hover: hover) and (pointer: fine)").matches;

  const DEFAULT_PALETTE = [
    "#0057b8",
    "#e05a1e",
    "#16803c",
    "#c2185b",
    "#d49b00",
    "#4f46e5",
    "#00838f",
  ];

  let selectedId = null;
  let routeBounds = null;
  let routePolyline = null;
  let initialFitDone = false;
  const allBounds = L.latLngBounds();

  const map = L.map(mapEl, {
    scrollWheelZoom: true,
    minZoom: 8,
    wheelDebounceTime: 40,
    wheelPxPerZoomLevel: 80,
  });

  L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}",
    {
      maxZoom: 18,
      attribution: "Tiles © Esri",
    }
  ).addTo(map);

  map.scrollWheelZoom.disable();
  map.on("mouseover", () => map.scrollWheelZoom.enable());
  map.on("mouseout", () => map.scrollWheelZoom.disable());

  const highlightTargets = Array.from(
    document.querySelectorAll("[id][data-lat][data-lng]")
  );
  const sections = highlightTargets.length
    ? highlightTargets
    : Array.from(
        document.querySelectorAll("section.day-section[id], section.gear-section[id]")
      );

  const stops = sections
    .map((sec, idx) => {
      const lat = parseFloat(sec.dataset.lat);
      const lng = parseFloat(sec.dataset.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

      const cssColor = getComputedStyle(sec).getPropertyValue("--day-accent").trim();
      const color = cssColor || DEFAULT_PALETTE[idx % DEFAULT_PALETTE.length];
      const kicker = sec.querySelector(".day-kicker")?.textContent?.trim() || `Stop ${idx + 1}`;
      const title =
        sec.dataset.label ||
        sec.querySelector(".day-title, h2")?.textContent?.trim() ||
        kicker;
      const hook = sec.dataset.hook || "";
      const elevation = sec.dataset.elevation || "";
      const photo = sec.dataset.photo || "";
      const photoCaption = sec.dataset.photoCaption || "";
      const photoAlt = sec.dataset.photoAlt || "";

      return {
        targetId: sec.id,
        label: title,
        kicker,
        title,
        hook,
        elevation,
        photo,
        photoCaption,
        photoAlt,
        color,
        coords: [lat, lng],
        marker: null,
      };
    })
    .filter(Boolean);

  function fitOverview(animate = false) {
    map.invalidateSize({ pan: false });
    const targetBounds = routeBounds?.isValid() ? routeBounds : allBounds;
    if (targetBounds.isValid()) {
      map.fitBounds(targetBounds, { padding: [24, 24], maxZoom: 15, animate });
    }
  }

  new ResizeObserver(() => {
    map.invalidateSize({ pan: false });
    if (!initialFitDone && allBounds.isValid() && map.getSize().x > 0 && map.getSize().y > 0) {
      initialFitDone = true;
      fitOverview(false);
    }
  }).observe(mapEl);

  stops.forEach((stop, idx) => {
    allBounds.extend(stop.coords);

    const marker = L.circleMarker(stop.coords, {
      radius: 8,
      fillColor: stop.color,
      color: "#ffffff",
      weight: 2.5,
      opacity: 1,
      fillOpacity: 1,
    }).addTo(map);

    if (canHover()) {
      marker.bindTooltip(escapeSummaryHtml(`${idx + 1}. ${stop.label}`), {
        direction: "top",
        offset: [0, -6],
        opacity: 0.95,
        className: "route-hover-tooltip",
      });
    }

    marker.on("click", (e) => {
      L.DomEvent.stopPropagation(e);
      selectStop(stop.targetId);
    });

    stop.marker = marker;
  });

  function updateMapStyles() {
    stops.forEach((stop) => {
      if (!stop.marker) return;
      const isSelected = stop.targetId === selectedId;
      if (!selectedId) {
        stop.marker.setStyle({
          radius: 8,
          fillColor: stop.color,
          color: "#ffffff",
          weight: 2.5,
          opacity: 1,
          fillOpacity: 1,
        });
      } else if (isSelected) {
        stop.marker.setStyle({
          radius: 11,
          fillColor: stop.color,
          color: "#ffffff",
          weight: 3.5,
          opacity: 1,
          fillOpacity: 1,
        });
        stop.marker.bringToFront();
      } else {
        stop.marker.setStyle({
          radius: 7,
          fillColor: "#9ca3af",
          color: "#f3f4f6",
          weight: 2,
          opacity: 0.8,
          fillOpacity: 0.65,
        });
      }
    });

    if (routePolyline) {
      routePolyline.setStyle(
        selectedId
          ? { color: "#6b7280", opacity: 0.45 }
          : { color: routeColor, opacity: 0.85 }
      );
    }

    if (pillsEl) {
      const hasSelection = Boolean(selectedId);
      pillsEl.classList.toggle("has-selection", hasSelection);
      pillsEl.querySelectorAll(".pill-btn").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.id === selectedId);
      });
    }
  }

  function renderSummary() {
    if (!summaryPanel) return;
    const stop = stops.find((s) => s.targetId === selectedId);

    if (!stop) {
      summaryPanel.classList.remove("is-open");
      summaryPanel.innerHTML = `
        <div>
          <div class="sheet-handle"></div>
          <h3 class="summary-title">Route Highlights</h3>
          <p class="summary-hook">Click any pin on the map or pick a highlight below to inspect details.</p>
          <ul class="overview-list">
            ${stops
              .map(
                (s) => `
              <li>
                <button type="button" class="overview-item" data-select="${s.targetId}">
                  <div>
                    <strong>${escapeSummaryHtml(s.label)}</strong>
                  </div>
                  <span class="dot" style="background:${s.color}"></span>
                </button>
              </li>`
              )
              .join("")}
          </ul>
        </div>
      `;
      summaryPanel.querySelectorAll("[data-select]").forEach((btn) => {
        btn.addEventListener("click", () => selectStop(btn.dataset.select));
      });
      return;
    }

    const coordsText = `${stop.coords[0].toFixed(5)}, ${stop.coords[1].toFixed(5)}`;

    summaryPanel.innerHTML = `
      <div>
        <div class="sheet-handle"></div>
        <div class="summary-header">
          <div>
            <div class="route-badge">
              <span class="swatch" style="background:${stop.color}"></span>
              <span>${escapeSummaryHtml(stop.kicker)}</span>
            </div>
            <h3 class="summary-title">${escapeSummaryHtml(stop.title)}</h3>
          </div>
          <button type="button" class="close-btn" id="closeSummaryBtn" aria-label="Close summary">×</button>
        </div>

        <div class="kpi-grid">
          <div class="kpi kpi-coords">
            <span class="kpi-label">Coords</span>
            <code class="kpi-value coords-text" id="stopCoordsText">${coordsText}</code>
            <button type="button" class="copy-coords-btn" id="copyCoordsBtn" data-coords="${coordsText}" aria-label="Copy coordinates">Copy</button>
          </div>
          ${
            stop.elevation
              ? `<div class="kpi"><span class="kpi-label">Elevation</span><span class="kpi-value">${escapeSummaryHtml(stop.elevation)}</span></div>`
              : ""
          }
        </div>

        ${buildSummaryPhotoHtml(stop.photo, stop.photoAlt || stop.title, stop.photoCaption)}
        ${stop.hook ? `<p class="summary-hook">${escapeSummaryHtml(stop.hook)}</p>` : ""}
      </div>

      <a class="jump-btn" href="#${stop.targetId}" id="jumpToStopLink">Read ${escapeSummaryHtml(stop.label)} Entry ↓</a>
    `;

    summaryPanel.classList.add("is-open");

    const copyBtn = document.getElementById("copyCoordsBtn");
    if (copyBtn) {
      copyBtn.addEventListener("click", async () => {
        const text = copyBtn.dataset.coords || "";
        try {
          await navigator.clipboard.writeText(text);
          copyBtn.textContent = "Copied";
          copyBtn.classList.add("is-copied");
          setTimeout(() => {
            copyBtn.textContent = "Copy";
            copyBtn.classList.remove("is-copied");
          }, 1500);
        } catch {
          const range = document.createRange();
          const codeEl = document.getElementById("stopCoordsText");
          if (codeEl) {
            range.selectNodeContents(codeEl);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
          }
        }
      });
    }

    document.getElementById("closeSummaryBtn").addEventListener("click", clearSelection);
    document.getElementById("jumpToStopLink").addEventListener("click", () => {
      if (!isDesktop()) {
        summaryPanel.classList.remove("is-open");
      }
    });
  }

  function selectStop(targetId) {
    selectedId = targetId;
    updateMapStyles();
    renderSummary();

    const stop = stops.find((s) => s.targetId === targetId);
    if (stop) {
      map.setView(stop.coords, Math.max(map.getZoom(), 15), { animate: true });
    }
  }

  function clearSelection() {
    selectedId = null;
    updateMapStyles();
    renderSummary();
    fitOverview(true);
  }

  map.on("click", clearSelection);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && selectedId) clearSelection();
  });

  if (pillsEl) {
    pillsEl.innerHTML = stops
      .map(
        (s) => `
        <button type="button" class="pill-btn" data-id="${s.targetId}">
          <span class="dot" style="background:${s.color}"></span>
          ${escapeSummaryHtml(s.label)}
        </button>`
      )
      .join("");

    pillsEl.querySelectorAll(".pill-btn").forEach((btn) => {
      btn.addEventListener("click", () => selectStop(btn.dataset.id));
    });
  }

  fetch(gpxUrl, { cache: "no-store" })
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${gpxUrl}`);
      return res.text();
    })
    .then((xmlText) => {
      const doc = new DOMParser().parseFromString(xmlText, "application/xml");
      const segments = [];
      doc.querySelectorAll("trkseg").forEach((seg) => {
        const coords = [];
        seg.querySelectorAll("trkpt").forEach((pt) => {
          const lat = parseFloat(pt.getAttribute("lat"));
          const lon = parseFloat(pt.getAttribute("lon"));
          if (Number.isFinite(lat) && Number.isFinite(lon)) coords.push([lat, lon]);
        });
        if (coords.length) segments.push(coords);
      });

      if (segments.length) {
        routePolyline = L.polyline(segments, {
          color: routeColor,
          weight: 4,
          opacity: 0.85,
          lineJoin: "round",
        }).addTo(map);

        routePolyline.bringToBack();
        addStartFinishMarkers(map, segments, canHover());

        routeBounds = routePolyline.getBounds();
        if (routeBounds.isValid()) allBounds.extend(routeBounds);
      }
    })
    .catch((err) => console.warn("Could not load route GPX:", err))
    .finally(() => {
      requestAnimationFrame(() => {
        map.invalidateSize({ pan: false });
        if (!selectedId && allBounds.isValid()) {
          initialFitDone = true;
          fitOverview(false);
        }
      });
    });

  renderSummary();
});

(() => {
  const mapSection = document.getElementById("top-map");
  const strip = document.getElementById("stageStrip");
  const labelEl = document.getElementById("stageStripLabel");
  const dotEl = document.getElementById("stageStripDot");
  const prevLink = document.getElementById("stagePrevLink");
  const nextLink = document.getElementById("stageNextLink");
  const floatingBtn = document.getElementById("floatingMapBtn");
  const highlightTargets = Array.from(
    document.querySelectorAll("[id][data-lat][data-lng]")
  );
  const sections = highlightTargets.length
    ? highlightTargets
    : Array.from(
        document.querySelectorAll("section.day-section[id], section.gear-section[id]")
      );

  if (!mapSection || !strip) return;

  const anchorOffset = 96;
  let rafId = null;

  const getStageLabel = (el) => {
    const dataLabel = el.dataset?.label?.trim();
    const kicker = el.querySelector(".day-kicker")?.textContent?.trim();
    const heading = el.querySelector(".day-title, h2, h3")?.textContent?.trim();
    return dataLabel || kicker || heading || el.id;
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

    const rect = mapSection.getBoundingClientRect();
    const pastMap = rect.bottom < 0 && rect.height > 0;
    strip.hidden = !pastMap;
    strip.classList.toggle("is-visible", pastMap);

    if (floatingBtn) {
      const stripHidden = strip.hidden || strip.getBoundingClientRect().height === 0;
      floatingBtn.classList.toggle("is-visible", pastMap && stripHidden);
    }

    if (!pastMap || !sections.length) return;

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
  update();
})();