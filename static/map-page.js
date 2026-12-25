(function () {
  "use strict";

  const i18n = window.PatchgooseI18n;
  const mapAdapter = window.PatchgooseMap;

  let publicConfig = {
    google_maps_api_key: "",
    default_lat: 18.5204,
    default_lng: 73.8567,
  };
  let pickMode = false;
  let pickedCoord = null;
  let currentItems = [];
  let hotspotLayer = null;
  let hotspotsEnabled = true;

  function cssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function distanceMeters(aLat, aLng, bLat, bLng) {
    const toRad = function (deg) { return (deg * Math.PI) / 180; };
    const r = 6371000;
    const dLat = toRad(bLat - aLat);
    const dLng = toRad(bLng - aLng);
    const s =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
    return 2 * r * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
  }

  function renderHotspots(map, complaints) {
    if (!map || typeof window.L === "undefined") return null;

    if (!hotspotLayer) {
      hotspotLayer = window.L.layerGroup().addTo(map);
    } else {
      hotspotLayer.clearLayers();
    }

    const radiusM = 150;
    const valid = (complaints || []).filter(function (c) {
      return Number.isFinite(Number(c.lat)) && Number.isFinite(Number(c.lng));
    });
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
        if (dist <= radiusM) {
          visited.add(j);
          cluster.push(valid[j]);
        }
      }

      if (cluster.length < 2) continue;

      const avgLat = cluster.reduce(function (s, c) { return s + Number(c.lat); }, 0) / cluster.length;
      const avgLng = cluster.reduce(function (s, c) { return s + Number(c.lng); }, 0) / cluster.length;

      const circle = window.L.circle([avgLat, avgLng], {
        radius: radiusM,
        color: accent,
        fillColor: accent,
        fillOpacity: 0.2,
        weight: 2,
      });

      const makePopup = function () {
        const popup = document.createElement("div");
        const title = document.createElement("strong");
        title.textContent = cluster.length + " complaints";
        const list = document.createElement("ul");
        list.className = "hotspot-popup-list";
        cluster.forEach(function (c) {
          const item = document.createElement("li");
          item.textContent = "#" + (c.id ?? "-") + " · " + i18n.categoryLabel(c.category);
          list.appendChild(item);
        });
        popup.appendChild(title);
        popup.appendChild(list);
        return popup;
      };

      circle.bindPopup(makePopup());
      circle.addTo(hotspotLayer);

      const pin = document.createElement("div");
      pin.className = "hotspot-pin";
      pin.textContent = "!" + cluster.length;

      const hotspotMarker = window.L.marker([avgLat, avgLng], {
        icon: window.L.divIcon({
          className: "hotspot-icon",
          html: pin.outerHTML,
          iconSize: [34, 34],
          iconAnchor: [17, 17],
        }),
      });
      hotspotMarker.bindPopup(makePopup());
      hotspotMarker.addTo(hotspotLayer);
    }

    return hotspotLayer;
  }

  function syncHotspots() {
    renderHotspots(mapAdapter.getLeafletMap(), hotspotsEnabled ? currentItems : []);
  }

  function showNotice(msg, type) {
    const el = document.getElementById("map-notice");
    el.textContent = msg;
    el.className = "notice" + (type ? " notice-" + type : "");
    el.hidden = false;
  }

  function renderSidebar(items) {
    const list = document.getElementById("map-sidebar-list");
    const countEl = document.getElementById("sidebar-count");
    list.textContent = "";
    countEl.textContent = String(items.length);

    if (items.length === 0) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = i18n.t("empty_complaints");
      list.appendChild(empty);
      return;
    }

    items.forEach(function (c) {
      const row = document.createElement("div");
      row.className = "sidebar-item";

      const head = document.createElement("div");
      head.style.display = "flex";
      head.style.justifyContent = "space-between";
      head.style.gap = "6px";
      const title = document.createElement("strong");
      title.textContent = "#" + c.id + " · " + i18n.categoryLabel(c.category);
      const status = document.createElement("span");
      status.className = "badge";
      status.textContent = i18n.statusLabel(c.status);
      head.appendChild(title);
      head.appendChild(status);
      row.appendChild(head);

      if (c.title) {
        const t = document.createElement("div");
        t.style.fontSize = "14px";
        t.style.fontWeight = "500";
        t.textContent = c.title;
        row.appendChild(t);
      }

      const desc = document.createElement("div");
      desc.className = "muted";
      desc.textContent = c.description;
      row.appendChild(desc);

      const meta = document.createElement("div");
      meta.className = "mono muted";
      meta.textContent =
        i18n.t("severity_short", { n: c.severity }) +
        " · " +
        i18n.t("honk_level") +
        " " +
        c.honk_level;
      row.appendChild(meta);

      const btns = document.createElement("div");
      btns.style.display = "flex";
      btns.style.flexWrap = "wrap";
      btns.style.gap = "6px";
      btns.style.marginTop = "4px";

      const focusBtn = document.createElement("button");
      focusBtn.type = "button";
      focusBtn.className = "btn btn-sm";
      focusBtn.textContent = i18n.t("location");
      focusBtn.addEventListener("click", function () {
        mapAdapter.panTo(c.lat, c.lng, 17);
      });

      const waPicker = typeof createWardPicker === "function" ? createWardPicker() : null;
      if (waPicker) {
        waPicker.style.maxWidth = "100%";
        const sel = waPicker.querySelector("select");
        if (sel) sel.style.maxWidth = "100%";
        btns.appendChild(waPicker);
      }

      const waBtn = document.createElement("button");
      waBtn.type = "button";
      waBtn.className = "btn btn-sm btn-whatsapp";
      waBtn.textContent = "WhatsApp";
      waBtn.addEventListener("click", function () {
        if (typeof openWhatsAppForward === "function") {
          const lang = i18n.getLang();
          const wardEntry = waPicker ? waPicker.getSelectedWard() : null;
          const phone = wardEntry && wardEntry.phone ? String(wardEntry.phone).replace(/\D/g, "") : "";
          openWhatsAppForward(c, lang === "hi" || lang === "mr" ? lang : "en", phone, wardEntry);
        }
      });

      const detailLink = document.createElement("a");
      detailLink.className = "btn btn-sm btn-primary";
      detailLink.href = "/?complaint=" + encodeURIComponent(c.id);
      detailLink.textContent = i18n.t("details_btn");

      btns.appendChild(focusBtn);
      btns.appendChild(waBtn);
      btns.appendChild(detailLink);
      row.appendChild(btns);
      list.appendChild(row);
    });
  }

  async function loadPublicConfig() {
    try {
      const res = await fetch("/api/config/public");
      const payload = await res.json();
      if (res.ok && payload.ok && payload.data) {
        publicConfig = payload.data;
      }
    } catch (_err) {
      // Default config fallback.
    }
  }

  async function loadMapComplaints() {
    const params = new URLSearchParams();
    const cat = document.getElementById("map-cat-filter").value;
    const status = document.getElementById("map-status-filter").value;
    const sev = document.getElementById("map-sev-filter").value;
    const q = document.getElementById("map-search-input").value.trim();

    if (cat) params.set("category", cat);
    if (status) params.set("status", status);
    if (sev) params.set("severity", sev);
    if (q) params.set("q", q);

    try {
      const res = await fetch("/api/map/complaints?" + params.toString());
      const payload = await res.json();
      if (!res.ok || !payload.ok) {
        showNotice(i18n.translateError(payload), "error");
        return;
      }
      document.getElementById("map-role-badge").textContent = payload.data.role || "Citizen";
      currentItems = payload.data.items || [];
      renderSidebar(currentItems);
      mapAdapter.renderMarkers(currentItems);
      syncHotspots();
    } catch (err) {
      showNotice(i18n.t("err_network", { reason: err.message }), "error");
    }
  }

  function onPickedCoord(lat, lng, addr) {
    pickedCoord = { lat: lat, lng: lng, address: addr || "" };
    document.getElementById("picked-coords-label").textContent =
      lat.toFixed(6) + ", " + lng.toFixed(6) + (addr ? " · " + addr : "");
    document.getElementById("confirm-map-pin-btn").disabled = false;
  }

  document.addEventListener("DOMContentLoaded", async function () {
    await i18n.init();
    if (typeof loadPmcWards === "function") loadPmcWards();
    await loadPublicConfig();

    await mapAdapter.initMainMap("live-map-canvas", publicConfig, {
      searchInputId: "map-search-input",
      onMapClick: function (lat, lng) {
        if (!pickMode) return;
        mapAdapter.setSelectionPin(lat, lng, onPickedCoord);
      },
    });

    await loadMapComplaints();

    const urlParams = new URLSearchParams(window.location.search);
    const focusComplaintId = Number(urlParams.get("complaint"));
    const focusLat = Number(urlParams.get("lat"));
    const focusLng = Number(urlParams.get("lng"));
    if (focusComplaintId) {
      const target = currentItems.find(function (item) {
        return Number(item.id) === focusComplaintId;
      });
      if (target) {
        mapAdapter.panTo(target.lat, target.lng, 17);
      } else if (!Number.isNaN(focusLat) && !Number.isNaN(focusLng) && focusLat !== 0) {
        mapAdapter.panTo(focusLat, focusLng, 17);
      }
    } else if (!Number.isNaN(focusLat) && !Number.isNaN(focusLng) && urlParams.has("lat")) {
      mapAdapter.panTo(focusLat, focusLng, 17);
    }

    i18n.onChange(function () {
      renderSidebar(currentItems);
      mapAdapter.renderMarkers(currentItems);
      syncHotspots();
    });

    ["map-cat-filter", "map-status-filter", "map-sev-filter"].forEach(function (id) {
      document.getElementById(id).addEventListener("change", loadMapComplaints);
    });

    let searchTimer = null;
    document.getElementById("map-search-input").addEventListener("input", function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(loadMapComplaints, 250);
    });

    document.getElementById("map-type-select").addEventListener("change", function (ev) {
      mapAdapter.setMapType(ev.target.value);
    });

    document.getElementById("live-traffic-toggle").addEventListener("change", function (ev) {
      mapAdapter.setTrafficEnabled(Boolean(ev.target.checked));
    });

    document.getElementById("live-hotspots-toggle").addEventListener("change", function (ev) {
      hotspotsEnabled = Boolean(ev.target.checked);
      syncHotspots();
    });

    document.getElementById("map-my-loc-btn").addEventListener("click", function () {
      if (!navigator.geolocation) {
        showNotice(i18n.t("val_geo_unsupported"), "error");
        return;
      }
      navigator.geolocation.getCurrentPosition(
        function (pos) {
          mapAdapter.panTo(pos.coords.latitude, pos.coords.longitude, 16);
          if (pickMode) {
            mapAdapter.setSelectionPin(pos.coords.latitude, pos.coords.longitude, onPickedCoord);
          }
        },
        function (err) {
          showNotice(i18n.t("val_geo_failed", { reason: err.message }), "error");
        },
        { enableHighAccuracy: true, timeout: 10000 }
      );
    });

    const mapCard = document.getElementById("live-map-card");
    const exitFsBtn = document.getElementById("map-exit-fs-btn");

    function syncFullscreenState() {
      const isNativeFs = Boolean(document.fullscreenElement);
      const isCssExpanded = mapCard.classList.contains("map-expanded");
      exitFsBtn.hidden = !(isNativeFs || isCssExpanded);
      setTimeout(function () {
        mapAdapter.invalidateSize();
      }, 100);
    }

    document.getElementById("map-fullscreen-btn").addEventListener("click", function () {
      if (mapCard.requestFullscreen) {
        mapCard.requestFullscreen().catch(function () {
          mapCard.classList.add("map-expanded");
          syncFullscreenState();
        });
      } else {
        mapCard.classList.add("map-expanded");
        syncFullscreenState();
      }
    });

    exitFsBtn.addEventListener("click", function () {
      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(function () {});
      }
      mapCard.classList.remove("map-expanded");
      syncFullscreenState();
    });

    document.addEventListener("fullscreenchange", syncFullscreenState);
    window.addEventListener("resize", function () {
      mapAdapter.invalidateSize();
    });

    document.getElementById("map-pick-mode-btn").addEventListener("click", function () {
      pickMode = true;
      pickedCoord = null;
      document.getElementById("picked-coords-label").textContent = "";
      document.getElementById("confirm-map-pin-btn").disabled = true;
      document.getElementById("map-picker-bar").hidden = false;
    });

    document.getElementById("cancel-map-pin-btn").addEventListener("click", function () {
      pickMode = false;
      pickedCoord = null;
      mapAdapter.clearSelectionPin();
      document.getElementById("map-picker-bar").hidden = true;
    });

    document.getElementById("confirm-map-pin-btn").addEventListener("click", function () {
      if (!pickedCoord) return;
      const url =
        "/?report=1&lat=" +
        encodeURIComponent(pickedCoord.lat.toFixed(6)) +
        "&lng=" +
        encodeURIComponent(pickedCoord.lng.toFixed(6)) +
        (pickedCoord.address ? "&address=" + encodeURIComponent(pickedCoord.address) : "");
      window.location.href = url;
    });
  });

  window.renderHotspots = renderHotspots;
})();
