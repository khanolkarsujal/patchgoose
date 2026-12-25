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
      btns.style.gap = "6px";
      btns.style.marginTop = "4px";

      const focusBtn = document.createElement("button");
      focusBtn.type = "button";
      focusBtn.className = "btn btn-sm";
      focusBtn.textContent = i18n.t("location");
      focusBtn.addEventListener("click", function () {
        mapAdapter.panTo(c.lat, c.lng, 17);
      });

      const detailLink = document.createElement("a");
      detailLink.className = "btn btn-sm btn-primary";
      detailLink.href = "/?complaint=" + encodeURIComponent(c.id);
      detailLink.textContent = i18n.t("details_btn");

      btns.appendChild(focusBtn);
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
})();
