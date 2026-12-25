const DEFAULT_CENTER = [18.5204, 73.8567];
const HOTSPOT_RADIUS_M = 150;

let hotspotLayer = null;
let layerControl = null;

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function distanceMeters(aLat, aLng, bLat, bLng) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const r = 6371000;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
}

function getSelectedLang() {
  const select = document.getElementById("wa-lang");
  return select ? select.value : "en";
}

function showStatus(message, isError = false) {
  const box = document.getElementById("status-msg");
  if (!box) return;
  box.hidden = !message;
  box.textContent = message || "";
  box.classList.toggle("error", Boolean(isError));
}

function makePopupNode(titleText, bodyText) {
  const wrap = document.createElement("div");
  const title = document.createElement("strong");
  title.textContent = titleText;
  const body = document.createElement("div");
  body.textContent = bodyText;
  wrap.append(title, body);
  return wrap;
}

function renderHotspots(map, complaints) {
  if (!map || typeof L === "undefined") return null;

  if (!hotspotLayer) {
    hotspotLayer = L.layerGroup().addTo(map);
    layerControl = L.control.layers(null, { Hotspots: hotspotLayer }).addTo(map);
  } else {
    hotspotLayer.clearLayers();
  }

  const valid = (complaints || []).filter(
    (c) => Number.isFinite(Number(c.lat)) && Number.isFinite(Number(c.lng))
  );

  const visited = new Set();
  const accent = cssVar("--accent-primary");

  for (let i = 0; i < valid.length; i += 1) {
    if (visited.has(i)) continue;
    visited.add(i);

    const cluster = [valid[i]];
    for (let j = i + 1; j < valid.length; j += 1) {
      if (visited.has(j)) continue;
      const dist = distanceMeters(
        Number(valid[i].lat),
        Number(valid[i].lng),
        Number(valid[j].lat),
        Number(valid[j].lng)
      );
      if (dist <= HOTSPOT_RADIUS_M) {
        visited.add(j);
        cluster.push(valid[j]);
      }
    }

    if (cluster.length < 2) continue;

    const avgLat = cluster.reduce((sum, c) => sum + Number(c.lat), 0) / cluster.length;
    const avgLng = cluster.reduce((sum, c) => sum + Number(c.lng), 0) / cluster.length;

    const circle = L.circle([avgLat, avgLng], {
      radius: HOTSPOT_RADIUS_M,
      color: accent,
      fillColor: accent,
      fillOpacity: 0.2,
      weight: 2,
    });

    const categories = [...new Set(cluster.map((c) => c.category || "Issue"))].join(", ");
    circle.bindPopup(makePopupNode(`${cluster.length} nearby reports`, categories));
    circle.addTo(hotspotLayer);
  }

  return hotspotLayer;
}

function renderComplaintCard(complaint) {
  const card = document.createElement("article");
  card.className = "card";

  const head = document.createElement("div");
  head.className = "card-head";

  const title = document.createElement("h3");
  title.className = "card-title";
  title.textContent = `#${complaint.id ?? "-"} ${complaint.category || "Issue"}`;

  const honk = document.createElement("span");
  honk.className = "honk-badge";
  honk.textContent = `Honk ${complaint.honk_level ?? complaint.severity ?? 1}`;

  head.append(title, honk);

  const meta = document.createElement("div");
  meta.className = "card-meta";
  meta.textContent = [complaint.status || "Open", complaint.location || ""]
    .filter(Boolean)
    .join(" · ");

  const desc = document.createElement("p");
  desc.className = "card-desc";
  desc.textContent = complaint.description || "";

  const actions = document.createElement("div");
  actions.className = "card-actions";

  const waBtn = document.createElement("button");
  waBtn.type = "button";
  waBtn.className = "btn";
  waBtn.textContent = "Forward on WhatsApp";
  waBtn.addEventListener("click", () => {
    openWhatsAppForward(complaint, getSelectedLang());
  });

  actions.append(waBtn);
  card.append(head, meta, desc, actions);
  return card;
}

function renderComplaints(map, complaints) {
  const list = document.getElementById("complaint-list");
  if (!list) return;
  list.replaceChildren();

  if (!complaints.length) {
    showStatus("No complaints reported yet.");
    return;
  }

  showStatus("");

  for (const complaint of complaints) {
    list.append(renderComplaintCard(complaint));

    const lat = Number(complaint.lat);
    const lng = Number(complaint.lng);
    if (map && Number.isFinite(lat) && Number.isFinite(lng)) {
      L.marker([lat, lng])
        .bindPopup(
          makePopupNode(
            `#${complaint.id ?? "-"} ${complaint.category || "Issue"}`,
            complaint.description || ""
          )
        )
        .addTo(map);
    }
  }

  renderHotspots(map, complaints);
}

async function init() {
  const mapEl = document.getElementById("map");
  let map = null;

  if (mapEl && typeof L !== "undefined") {
    map = L.map(mapEl).setView(DEFAULT_CENTER, 13);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
    }).addTo(map);
  }

  try {
    const res = await fetch("/api/complaints");
    if (!res.ok) {
      throw new Error(`Request failed (${res.status})`);
    }
    const payload = await res.json();
    if (payload && payload.ok === false) {
      throw new Error(payload.error || "Could not load complaints.");
    }
    const complaints = Array.isArray(payload) ? payload : payload.data || [];
    renderComplaints(map, complaints);
  } catch (err) {
    showStatus(`Could not load complaints: ${err.message}`, true);
  }
}

window.renderHotspots = renderHotspots;
document.addEventListener("DOMContentLoaded", init);
