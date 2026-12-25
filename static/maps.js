(function () {
  "use strict";

  let googleLoaded = false;
  let googleFailed = false;
  let googleLoadPromise = null;

  let leafletLoaded = false;
  let leafletLoadPromise = null;
  let activeProvider = null; // "google" | "leaflet" | null

  let gMainMap = null;
  let gMainMarkers = [];
  let gInfoWindow = null;
  let gTrafficLayer = null;
  let gPickerMap = null;
  let gPickerMarker = null;
  let gGeocoder = null;
  let gSelectPinMarker = null;

  let lMainMap = null;
  let lActiveTileLayer = null;
  let lTileLayers = null;
  let lMarkersLayer = null;
  let lPickerMap = null;
  let lPickerActiveLayer = null;
  let lPickerTileLayers = null;
  let lPickerMarker = null;
  let lSelectPinMarker = null;

  function createLeafletTileLayers() {
    return {
      roadmap: window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: "&copy; OpenStreetMap contributors",
        maxZoom: 19,
      }),
      satellite: window.L.tileLayer(
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
        {
          attribution: "Tiles &copy; Esri",
          maxZoom: 19,
        }
      ),
      terrain: window.L.tileLayer("https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", {
        attribution: "&copy; OpenTopoMap (CC-BY-SA)",
        maxZoom: 17,
      }),
    };
  }

  const CATEGORY_MARKER_COLORS = {
    potholes: "#C2410C",
    garbage: "#78350F",
    water_leaks: "#0369A1",
    broken_streetlights: "#B45309",
    drainage: "#0F766E",
    other: "#4B5563",
  };

  function getDirectionsUrl(lat, lng, travelMode) {
    const mode = ["driving", "walking", "bicycling"].includes(travelMode)
      ? travelMode
      : "driving";
    return (
      "https://www.google.com/maps/dir/?api=1&destination=" +
      encodeURIComponent(String(lat) + "," + String(lng)) +
      "&travelmode=" +
      encodeURIComponent(mode)
    );
  }

  function loadGoogleMaps(apiKey) {
    if (googleLoaded && window.google && window.google.maps) {
      return Promise.resolve(true);
    }
    if (!apiKey || googleFailed) {
      googleFailed = true;
      return Promise.resolve(false);
    }
    if (googleLoadPromise) return googleLoadPromise;

    googleLoadPromise = new Promise(function (resolve) {
      const callbackName = "__patchgooseInitMaps";
      window.gm_authFailure = function () {
        googleFailed = true;
        resolve(false);
      };
      window[callbackName] = function () {
        googleLoaded = Boolean(window.google && window.google.maps);
        if (googleLoaded && window.google.maps.Geocoder) {
          gGeocoder = new window.google.maps.Geocoder();
        }
        resolve(googleLoaded);
      };

      const script = document.createElement("script");
      script.src =
        "https://maps.googleapis.com/maps/api/js?key=" +
        encodeURIComponent(apiKey) +
        "&libraries=places&callback=" +
        callbackName;
      script.async = true;
      script.defer = true;
      script.onerror = function () {
        googleFailed = true;
        resolve(false);
      };
      document.head.appendChild(script);
    });
    return googleLoadPromise;
  }

  function loadLeaflet() {
    if (leafletLoaded && window.L) {
      return Promise.resolve(true);
    }
    if (leafletLoadPromise) return leafletLoadPromise;

    leafletLoadPromise = new Promise(function (resolve) {
      if (!document.getElementById("patchgoose-leaflet-css")) {
        const link = document.createElement("link");
        link.id = "patchgoose-leaflet-css";
        link.rel = "stylesheet";
        link.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
        document.head.appendChild(link);
      }

      const script = document.createElement("script");
      script.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
      script.async = true;
      script.onload = function () {
        leafletLoaded = Boolean(window.L);
        resolve(leafletLoaded);
      };
      script.onerror = function () {
        resolve(false);
      };
      document.head.appendChild(script);
    });
    return leafletLoadPromise;
  }

  function buildPopupElement(c, onViewDetails) {
    const i18n = window.PatchgooseI18n;
    const content = document.createElement("div");
    content.style.maxWidth = "250px";
    content.style.fontFamily = "Inter, sans-serif";

    const title = document.createElement("strong");
    title.textContent =
      (c.title ? c.title + " — " : "") + i18n.categoryLabel(c.category) + " (#" + c.id + ")";
    content.appendChild(title);

    const meta = document.createElement("div");
    meta.style.fontSize = "12px";
    meta.style.margin = "4px 0";
    meta.textContent =
      i18n.statusLabel(c.status) +
      " · " +
      i18n.t("severity_short", { n: c.severity }) +
      " · " +
      i18n.t("honk_level") +
      " " +
      c.honk_level;
    content.appendChild(meta);

    if (c.address_text) {
      const addr = document.createElement("div");
      addr.style.fontSize = "12px";
      addr.style.color = "#5F5A52";
      addr.textContent = c.address_text;
      content.appendChild(addr);
    }

    const desc = document.createElement("p");
    desc.style.fontSize = "13px";
    desc.style.margin = "4px 0 6px";
    desc.textContent = c.description;
    content.appendChild(desc);

    if (c.before_photo) {
      const img = document.createElement("img");
      img.src = c.before_photo;
      img.alt = "Complaint " + c.id;
      img.style.width = "100%";
      img.style.maxHeight = "110px";
      img.style.objectFit = "cover";
      img.style.borderRadius = "6px";
      img.style.marginBottom = "6px";
      content.appendChild(img);
    }

    if (typeof onViewDetails === "function") {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm btn-primary";
      btn.textContent = i18n.t("details_btn");
      btn.addEventListener("click", function () {
        onViewDetails(c.id);
      });
      content.appendChild(btn);
    } else {
      const link = document.createElement("a");
      link.href = "/?complaint=" + encodeURIComponent(c.id);
      link.className = "btn btn-sm btn-primary";
      link.textContent = i18n.t("details_btn");
      content.appendChild(link);
    }

    return content;
  }

  function renderFallbackBox(containerId, message, onSelectSampleCoord) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.textContent = "";
    const box = document.createElement("div");
    box.className = "map-fallback";

    const msg = document.createElement("p");
    msg.className = "muted";
    msg.style.margin = "0 0 8px";
    msg.textContent = message;
    box.appendChild(msg);

    if (typeof onSelectSampleCoord === "function") {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm";
      btn.textContent = "18.5204, 73.8567";
      btn.addEventListener("click", function () {
        onSelectSampleCoord(18.5204, 73.8567);
      });
      box.appendChild(btn);
    }
    container.appendChild(box);
  }

  async function initMainMap(containerId, cfg, options) {
    const el = document.getElementById(containerId);
    if (!el) return { ok: false, provider: null };
    const opts = options || {};

    const gOk = await loadGoogleMaps(cfg.google_maps_api_key);
    if (gOk) {
      activeProvider = "google";
      gMainMap = new window.google.maps.Map(el, {
        center: { lat: cfg.default_lat, lng: cfg.default_lng },
        zoom: 14,
        mapTypeId: "roadmap",
        mapTypeControl: true,
        streetViewControl: true,
        zoomControl: true,
        fullscreenControl: true,
      });
      gInfoWindow = new window.google.maps.InfoWindow();
      gTrafficLayer = new window.google.maps.TrafficLayer();

      if (typeof opts.onMapClick === "function") {
        gMainMap.addListener("click", function (ev) {
          opts.onMapClick(ev.latLng.lat(), ev.latLng.lng());
        });
      }

      if (opts.searchInputId && window.google.maps.places && window.google.maps.places.Autocomplete) {
        const searchEl = document.getElementById(opts.searchInputId);
        if (searchEl) {
          const ac = new window.google.maps.places.Autocomplete(searchEl, {
            fields: ["geometry", "formatted_address", "name"],
          });
          ac.addListener("place_changed", function () {
            const place = ac.getPlace();
            if (place && place.geometry && place.geometry.location) {
              panTo(place.geometry.location.lat(), place.geometry.location.lng(), 16);
              if (typeof opts.onPlaceSelected === "function") {
                opts.onPlaceSelected(
                  place.geometry.location.lat(),
                  place.geometry.location.lng(),
                  place.formatted_address || place.name || ""
                );
              }
            }
          });
        }
      }
      return { ok: true, provider: "google" };
    }

    const lOk = await loadLeaflet();
    if (lOk) {
      activeProvider = "leaflet";
      lMainMap = window.L.map(containerId).setView([cfg.default_lat, cfg.default_lng], 14);
      lTileLayers = createLeafletTileLayers();
      lActiveTileLayer = lTileLayers.roadmap.addTo(lMainMap);
      lMarkersLayer = window.L.layerGroup().addTo(lMainMap);
      if (typeof opts.onMapClick === "function") {
        lMainMap.on("click", function (ev) {
          opts.onMapClick(ev.latlng.lat, ev.latlng.lng);
        });
      }
      return { ok: true, provider: "leaflet" };
    }

    activeProvider = null;
    renderFallbackBox(containerId, window.PatchgooseI18n.t("map_fallback_notice"));
    return { ok: false, provider: null };
  }

  function setMapType(mapType) {
    if (activeProvider === "google" && gMainMap) {
      if (["roadmap", "satellite", "terrain", "hybrid"].includes(mapType)) {
        gMainMap.setMapTypeId(mapType);
      }
      return;
    }
    if (activeProvider === "leaflet" && lMainMap && lTileLayers) {
      const nextKey = mapType === "hybrid" ? "satellite" : mapType;
      const nextLayer = lTileLayers[nextKey] || lTileLayers.roadmap;
      if (lActiveTileLayer && lMainMap.hasLayer(lActiveTileLayer)) {
        lMainMap.removeLayer(lActiveTileLayer);
      }
      lActiveTileLayer = nextLayer.addTo(lMainMap);
    }
  }

  function panTo(lat, lng, zoom) {
    const nLat = Number(lat);
    const nLng = Number(lng);
    if (activeProvider === "google" && gMainMap) {
      gMainMap.panTo({ lat: nLat, lng: nLng });
      if (zoom) gMainMap.setZoom(zoom);
    } else if (activeProvider === "leaflet" && lMainMap) {
      lMainMap.setView([nLat, nLng], zoom || 16);
    }
  }

  function invalidateSize() {
    if (activeProvider === "google" && gMainMap && window.google && window.google.maps) {
      window.google.maps.event.trigger(gMainMap, "resize");
    } else if (activeProvider === "leaflet" && lMainMap) {
      lMainMap.invalidateSize();
    }
  }

  function setTrafficEnabled(enabled) {
    if (activeProvider !== "google" || !gMainMap || !gTrafficLayer) return;
    gTrafficLayer.setMap(enabled ? gMainMap : null);
  }

  function setSelectionPin(lat, lng, onDrag) {
    const nLat = Number(lat);
    const nLng = Number(lng);
    if (activeProvider === "google" && gMainMap && window.google && window.google.maps) {
      const pos = { lat: nLat, lng: nLng };
      if (!gSelectPinMarker) {
        gSelectPinMarker = new window.google.maps.Marker({
          position: pos,
          map: gMainMap,
          draggable: true,
        });
        gSelectPinMarker.addListener("dragend", function (ev) {
          const dLat = ev.latLng.lat();
          const dLng = ev.latLng.lng();
          reverseGeocode(dLat, dLng, function (addr) {
            if (onDrag) onDrag(dLat, dLng, addr);
          });
        });
      } else {
        gSelectPinMarker.setPosition(pos);
      }
      reverseGeocode(nLat, nLng, function (addr) {
        if (onDrag) onDrag(nLat, nLng, addr);
      });
      return;
    }

    if (activeProvider === "leaflet" && lMainMap && window.L) {
      if (!lSelectPinMarker) {
        lSelectPinMarker = window.L.marker([nLat, nLng], { draggable: true }).addTo(lMainMap);
        lSelectPinMarker.on("dragend", function (ev) {
          const p = ev.target.getLatLng();
          reverseGeocode(p.lat, p.lng, function (addr) {
            if (onDrag) onDrag(p.lat, p.lng, addr);
          });
        });
      } else {
        lSelectPinMarker.setLatLng([nLat, nLng]);
      }
      reverseGeocode(nLat, nLng, function (addr) {
        if (onDrag) onDrag(nLat, nLng, addr);
      });
    }
  }

  function clearSelectionPin() {
    if (gSelectPinMarker) {
      gSelectPinMarker.setMap(null);
      gSelectPinMarker = null;
    }
    if (lSelectPinMarker && lMainMap) {
      lMainMap.removeLayer(lSelectPinMarker);
      lSelectPinMarker = null;
    }
  }

  function renderMarkers(items, onViewDetails) {
    const i18n = window.PatchgooseI18n;

    if (activeProvider === "google" && gMainMap && window.google && window.google.maps) {
      gMainMarkers.forEach(function (m) {
        m.setMap(null);
      });
      gMainMarkers = [];

      items.forEach(function (c) {
        const color = CATEGORY_MARKER_COLORS[c.category] || "#C2410C";
        const marker = new window.google.maps.Marker({
          position: { lat: Number(c.lat), lng: Number(c.lng) },
          map: gMainMap,
          title: i18n.categoryLabel(c.category) + " (#" + c.id + ")",
          icon: {
            path: window.google.maps.SymbolPath.CIRCLE,
            scale: 9,
            fillColor: color,
            fillOpacity: 0.92,
            strokeColor: "#FFFFFF",
            strokeWeight: 2,
          },
        });

        marker.addListener("click", function () {
          const content = buildPopupElement(c, onViewDetails);
          gInfoWindow.setContent(content);
          gInfoWindow.open(gMainMap, marker);
        });

        gMainMarkers.push(marker);
      });
      return;
    }

    if (activeProvider === "leaflet" && lMarkersLayer && window.L) {
      lMarkersLayer.clearLayers();
      items.forEach(function (c) {
        const color = CATEGORY_MARKER_COLORS[c.category] || "#C2410C";
        const marker = window.L.circleMarker([Number(c.lat), Number(c.lng)], {
          radius: 9,
          color: "#FFFFFF",
          weight: 2,
          fillColor: color,
          fillOpacity: 0.92,
        });
        marker.bindPopup(buildPopupElement(c, onViewDetails));
        lMarkersLayer.addLayer(marker);
      });
    }
  }

  function reverseGeocode(lat, lng, onAddress) {
    if (activeProvider === "google" && gGeocoder) {
      gGeocoder.geocode({ location: { lat: lat, lng: lng } }, function (results, status) {
        if (status === "OK" && results && results[0]) {
          onAddress(results[0].formatted_address || "");
        } else {
          onAddress("");
        }
      });
      return;
    }
    fetch(
      "https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=" +
        encodeURIComponent(String(lat)) +
        "&lon=" +
        encodeURIComponent(String(lng))
    )
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (data) {
        onAddress((data && data.display_name) || "");
      })
      .catch(function () {
        onAddress("");
      });
  }

  async function searchPlace(query, onResult) {
    const q = (query || "").trim();
    if (!q) return false;
    try {
      const res = await fetch(
        "https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=" +
          encodeURIComponent(q)
      );
      if (!res.ok) return false;
      const list = await res.json();
      if (!Array.isArray(list) || list.length === 0) return false;
      const hit = list[0];
      const lat = Number(hit.lat);
      const lng = Number(hit.lon);
      if (Number.isNaN(lat) || Number.isNaN(lng)) return false;
      if (typeof onResult === "function") {
        onResult(lat, lng, hit.display_name || q);
      }
      return true;
    } catch (_err) {
      return false;
    }
  }

  function setPickerMapType(mapType) {
    if (activeProvider === "google" && gPickerMap) {
      if (["roadmap", "satellite", "terrain", "hybrid"].includes(mapType)) {
        gPickerMap.setMapTypeId(mapType);
      }
      return;
    }
    if (activeProvider === "leaflet" && lPickerMap && lPickerTileLayers) {
      const nextKey = mapType === "hybrid" ? "satellite" : mapType;
      const nextLayer = lPickerTileLayers[nextKey] || lPickerTileLayers.roadmap;
      if (lPickerActiveLayer && lPickerMap.hasLayer(lPickerActiveLayer)) {
        lPickerMap.removeLayer(lPickerActiveLayer);
      }
      lPickerActiveLayer = nextLayer.addTo(lPickerMap);
    }
  }

  async function initPickerMap(containerId, searchInputId, cfg, onPick) {
    const el = document.getElementById(containerId);
    if (!el) return false;

    const gOk = await loadGoogleMaps(cfg.google_maps_api_key);
    if (gOk) {
      activeProvider = "google";
      if (!gPickerMap) {
        gPickerMap = new window.google.maps.Map(el, {
          center: { lat: cfg.default_lat, lng: cfg.default_lng },
          zoom: 14,
          mapTypeControl: false,
          streetViewControl: false,
        });

        gPickerMap.addListener("click", function (ev) {
          setPickerPin(ev.latLng.lat(), ev.latLng.lng(), onPick);
        });

        const searchEl = document.getElementById(searchInputId);
        if (searchEl && window.google.maps.places && window.google.maps.places.Autocomplete) {
          const autocomplete = new window.google.maps.places.Autocomplete(searchEl, {
            fields: ["geometry", "formatted_address", "name"],
          });
          autocomplete.addListener("place_changed", function () {
            const place = autocomplete.getPlace();
            if (place && place.geometry && place.geometry.location) {
              const lat = place.geometry.location.lat();
              const lng = place.geometry.location.lng();
              setPickerPin(lat, lng, function (aLat, aLng) {
                onPick(aLat, aLng, place.formatted_address || place.name || "");
              });
            }
          });
        }
      } else {
        window.google.maps.event.trigger(gPickerMap, "resize");
      }
      return true;
    }

    const lOk = await loadLeaflet();
    if (lOk) {
      activeProvider = "leaflet";
      if (!lPickerMap) {
        lPickerMap = window.L.map(containerId).setView([cfg.default_lat, cfg.default_lng], 14);
        lPickerTileLayers = createLeafletTileLayers();
        lPickerActiveLayer = lPickerTileLayers.roadmap.addTo(lPickerMap);
        lPickerMap.on("click", function (ev) {
          setPickerPin(ev.latlng.lat, ev.latlng.lng, onPick);
        });
      }
      setTimeout(function () {
        if (lPickerMap) lPickerMap.invalidateSize();
      }, 60);
      return true;
    }

    renderFallbackBox(
      containerId,
      window.PatchgooseI18n.t("map_fallback_notice"),
      function (lat, lng) {
        onPick(lat, lng, "");
      }
    );
    return false;
  }

  function setPickerPin(lat, lng, onPick) {
    const nLat = Number(lat);
    const nLng = Number(lng);

    if (activeProvider === "google" && gPickerMap && window.google && window.google.maps) {
      const pos = { lat: nLat, lng: nLng };
      if (!gPickerMarker) {
        gPickerMarker = new window.google.maps.Marker({
          position: pos,
          map: gPickerMap,
          draggable: true,
        });
        gPickerMarker.addListener("dragend", function (ev) {
          const dLat = ev.latLng.lat();
          const dLng = ev.latLng.lng();
          reverseGeocode(dLat, dLng, function (addr) {
            if (onPick) onPick(dLat, dLng, addr);
          });
        });
      } else {
        gPickerMarker.setPosition(pos);
      }
      gPickerMap.panTo(pos);
      if ((gPickerMap.getZoom() || 14) < 16) {
        gPickerMap.setZoom(16);
      }
      reverseGeocode(nLat, nLng, function (addr) {
        if (onPick) onPick(nLat, nLng, addr);
      });
      return;
    }

    if (activeProvider === "leaflet" && lPickerMap && window.L) {
      if (!lPickerMarker) {
        lPickerMarker = window.L.marker([nLat, nLng], { draggable: true }).addTo(lPickerMap);
        lPickerMarker.on("dragend", function (ev) {
          const pos = ev.target.getLatLng();
          if (onPick) onPick(pos.lat, pos.lng);
          reverseGeocode(pos.lat, pos.lng, function (addr) {
            if (onPick && addr) onPick(pos.lat, pos.lng, addr);
          });
        });
      } else {
        lPickerMarker.setLatLng([nLat, nLng]);
      }
      lPickerMap.setView([nLat, nLng], 16);
      if (onPick) onPick(nLat, nLng);
      reverseGeocode(nLat, nLng, function (addr) {
        if (onPick && addr) onPick(nLat, nLng, addr);
      });
      return;
    }

    if (onPick) {
      onPick(nLat, nLng, "");
    }
  }

  window.PatchgooseMap = {
    initMainMap: initMainMap,
    renderMarkers: renderMarkers,
    setTrafficEnabled: setTrafficEnabled,
    setMapType: setMapType,
    setPickerMapType: setPickerMapType,
    searchPlace: searchPlace,
    invalidateSize: invalidateSize,
    panTo: panTo,
    setSelectionPin: setSelectionPin,
    clearSelectionPin: clearSelectionPin,
    initPickerMap: initPickerMap,
    setPickerPin: setPickerPin,
    getDirectionsUrl: getDirectionsUrl,
    getLeafletMap: function () {
      return lMainMap;
    },
  };
})();
