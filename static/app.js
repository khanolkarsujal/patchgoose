(function () {
  "use strict";

  const I18n = window.PatchgooseI18n;

  function formatCategory(cat) {
    return I18n.categoryLabel(cat);
  }

  let allComplaints = [];
  let activeStatus = "";
  let mainMap = null;
  let markersLayer = null;
  let hotspotLayer = null;
  let layerControl = null;
  let pickerMap = null;
  let pickerMarker = null;
  let pendingDupId = null;
  let ignoreDuplicateOnce = false;

  function getBrowserId() {
    let id = localStorage.getItem("patchgoose_browser_id");
    if (!id) {
      id = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + "-" + Math.random().toString(36).slice(2));
      localStorage.setItem("patchgoose_browser_id", id);
    }
    return id;
  }

  function showNotice(el, message, type) {
    el.textContent = message;
    el.className = "notice" + (type ? " notice-" + type : "");
    el.hidden = false;
  }

  function hideNotice(el) {
    el.hidden = true;
    el.textContent = "";
  }

  function makeBadge(text, extraClass) {
    const span = document.createElement("span");
    span.className = "badge" + (extraClass ? " " + extraClass : "");
    span.textContent = text;
    return span;
  }

  function statusBadgeClass(status) {
    if (status === "Closed") return "badge-success";
    if (status === "Awaiting verification") return "badge-accent";
    return "";
  }

  function formatHonkBreakdown(b) {
    return (
      I18n.t("honk_word") + " " + b.total + " = " +
      I18n.t("honk_sev") + " " + b.severity_points + " + " +
      I18n.t("honk_sup") + " " + b.supporter_points + " + " +
      I18n.t("honk_reo") + " " + b.reopen_points + " + " +
      I18n.t("honk_days") + " " + b.days_open
    );
  }

  function initMainMap() {
    mainMap = L.map("map").setView([18.5204, 73.8567], 14);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19,
    }).addTo(mainMap);
    markersLayer = L.layerGroup().addTo(mainMap);
  }

  function renderMarkers(items) {
    if (!markersLayer) return;
    markersLayer.clearLayers();
    items.forEach(function (c) {
      const marker = L.marker([c.lat, c.lng]);
      const popupEl = document.createElement("div");

      const title = document.createElement("strong");
      title.textContent = formatCategory(c.category) + " (#" + c.id + ")";
      popupEl.appendChild(title);

      const meta = document.createElement("div");
      meta.textContent = I18n.statusLabel(c.status) + " · " + I18n.t("honk_word") + " " + c.honk_level;
      popupEl.appendChild(meta);

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm";
      btn.style.marginTop = "6px";
      btn.textContent = I18n.t("details_btn");
      btn.addEventListener("click", function () {
        openDetailModal(c.id);
      });
      popupEl.appendChild(btn);

      marker.bindPopup(popupEl);
      markersLayer.addLayer(marker);
    });
  }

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

  function getWhatsAppLang() {
    const lang = I18n.getLang();
    return lang === "hi" || lang === "mr" ? lang : "en";
  }

  function renderHotspots(map, complaints) {
    if (!map || typeof L === "undefined") return null;

    if (!hotspotLayer) {
      hotspotLayer = L.layerGroup().addTo(map);
      layerControl = L.control.layers(null, { Hotspots: hotspotLayer }).addTo(map);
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

      const circle = L.circle([avgLat, avgLng], {
        radius: radiusM,
        color: accent,
        fillColor: accent,
        fillOpacity: 0.2,
        weight: 2,
      });

      const popup = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = cluster.length + " nearby reports";
      const cats = document.createElement("div");
      cats.textContent = Array.from(new Set(cluster.map(function (c) { return formatCategory(c.category); }))).join(", ");
      popup.appendChild(title);
      popup.appendChild(cats);

      circle.bindPopup(popup);
      circle.addTo(hotspotLayer);
    }

    return hotspotLayer;
  }

  function renderCards(items) {
    const listEl = document.getElementById("complaints-list");
    listEl.textContent = "";

    if (items.length === 0) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = I18n.t("no_complaints");
      listEl.appendChild(empty);
      return;
    }

    items.forEach(function (c) {
      const card = document.createElement("article");
      card.className = "card";

      const header = document.createElement("div");
      header.className = "card-header";

      const badges = document.createElement("div");
      badges.className = "badge-row";
      badges.appendChild(makeBadge(formatCategory(c.category), ""));
      badges.appendChild(makeBadge(I18n.statusLabel(c.status), statusBadgeClass(c.status)));
      if (c.is_sample) {
        badges.appendChild(makeBadge(I18n.t("sample_badge"), ""));
      }
      header.appendChild(badges);

      const honk = document.createElement("span");
      honk.className = "mono";
      honk.textContent = I18n.t("honk_word") + " " + c.honk_level;
      header.appendChild(honk);
      card.appendChild(header);

      const desc = document.createElement("p");
      desc.className = "card-desc";
      desc.textContent = I18n.descriptionForComplaint(c);
      card.appendChild(desc);

      const breakdown = document.createElement("div");
      breakdown.className = "muted mono";
      breakdown.textContent = formatHonkBreakdown(c.honk_breakdown);
      card.appendChild(breakdown);

      const actions = document.createElement("div");
      actions.className = "card-actions";

      const supportBtn = document.createElement("button");
      supportBtn.type = "button";
      supportBtn.className = "btn btn-sm";
      supportBtn.textContent = I18n.t("support_btn") + " (" + c.supporters + ")";
      supportBtn.disabled = c.status === "Closed";
      supportBtn.addEventListener("click", function () {
        supportComplaint(c.id);
      });

      const detailBtn = document.createElement("button");
      detailBtn.type = "button";
      detailBtn.className = "btn btn-sm btn-primary";
      detailBtn.textContent =
        c.status === "Awaiting verification" ? I18n.t("verify_details_btn") : I18n.t("details_btn");
      detailBtn.addEventListener("click", function () {
        openDetailModal(c.id);
      });

      const waBtn = document.createElement("button");
      waBtn.type = "button";
      waBtn.className = "btn btn-sm";
      waBtn.textContent = "WhatsApp";
      waBtn.addEventListener("click", function () {
        if (typeof openWhatsAppForward === "function") {
          openWhatsAppForward(c, getWhatsAppLang());
        }
      });

      actions.appendChild(supportBtn);
      actions.appendChild(waBtn);
      actions.appendChild(detailBtn);
      card.appendChild(actions);

      listEl.appendChild(card);
    });
  }

  async function loadComplaints() {
    const globalStatus = document.getElementById("global-status");
    try {
      const url = activeStatus
        ? "/api/complaints?status=" + encodeURIComponent(activeStatus)
        : "/api/complaints";
      const res = await fetch(url);
      const payload = await res.json();
      if (!res.ok || !payload.ok) {
        showNotice(globalStatus, payload.error || "Failed to load complaints.", "error");
        return;
      }
      hideNotice(globalStatus);
      allComplaints = payload.data;
      renderCards(allComplaints);
      renderMarkers(allComplaints);
      renderHotspots(mainMap, allComplaints);
    } catch (err) {
      showNotice(globalStatus, "Network error loading complaints: " + err.message, "error");
    }
  }

  async function supportComplaint(complaintId) {
    const globalStatus = document.getElementById("global-status");
    try {
      const res = await fetch("/api/complaints/" + complaintId + "/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ browser_id: getBrowserId() }),
      });
      const payload = await res.json();
      if (!res.ok || !payload.ok) {
        showNotice(globalStatus, payload.error || "Could not support complaint.", "error");
        return;
      }
      if (payload.data.added) {
        showNotice(globalStatus, I18n.tf("msg_supported", { id: complaintId }), "success");
      } else {
        showNotice(globalStatus, I18n.tf("msg_already_supported", { id: complaintId }), "");
      }
      await loadComplaints();
    } catch (err) {
      showNotice(globalStatus, "Network error supporting complaint: " + err.message, "error");
    }
  }

  function setPickerCoords(lat, lng) {
    document.getElementById("rep-lat").value = Number(lat).toFixed(6);
    document.getElementById("rep-lng").value = Number(lng).toFixed(6);
    if (pickerMap) {
      if (pickerMarker) {
        pickerMarker.setLatLng([lat, lng]);
      } else {
        pickerMarker = L.marker([lat, lng]).addTo(pickerMap);
      }
      pickerMap.setView([lat, lng], 16);
    }
  }

  function openReportModal() {
    const modal = document.getElementById("report-modal");
    hideNotice(document.getElementById("report-error"));
    document.getElementById("duplicate-box").hidden = true;
    ignoreDuplicateOnce = false;
    pendingDupId = null;
    modal.hidden = false;

    if (!pickerMap) {
      pickerMap = L.map("picker-map").setView([18.5204, 73.8567], 14);
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: "&copy; OpenStreetMap contributors",
        maxZoom: 19,
      }).addTo(pickerMap);
      pickerMap.on("click", function (ev) {
        setPickerCoords(ev.latlng.lat, ev.latlng.lng);
      });
    }
    setTimeout(function () {
      pickerMap.invalidateSize();
    }, 50);
  }

  function closeReportModal() {
    document.getElementById("report-modal").hidden = true;
  }

  function useCurrentLocation() {
    const errEl = document.getElementById("report-error");
    if (!navigator.geolocation) {
      showNotice(errEl, "Geolocation is not supported by your browser. Click the map to place a pin.", "error");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      function (pos) {
        hideNotice(errEl);
        setPickerCoords(pos.coords.latitude, pos.coords.longitude);
      },
      function (err) {
        showNotice(errEl, "Location lookup failed (" + err.message + "). Click the map to pick a pin.", "error");
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  async function handleReportSubmit(ev) {
    ev.preventDefault();
    const errEl = document.getElementById("report-error");
    const dupBox = document.getElementById("duplicate-box");
    const dupText = document.getElementById("duplicate-text");
    hideNotice(errEl);

    const category = document.getElementById("rep-category").value;
    const customCategory = document.getElementById("rep-custom-category").value.trim();
    const lat = document.getElementById("rep-lat").value;
    const lng = document.getElementById("rep-lng").value;

    if (category === "other" && !customCategory) {
      showNotice(errEl, "Please enter a custom category name.", "error");
      return;
    }

    if (!lat || !lng) {
      showNotice(errEl, "Please pick a location on the map or use your location.", "error");
      return;
    }

    if (!ignoreDuplicateOnce) {
      try {
        const dupRes = await fetch(
          "/api/complaints/nearby-duplicate?category=" +
            encodeURIComponent(category) +
            "&custom_category=" +
            encodeURIComponent(customCategory) +
            "&lat=" +
            encodeURIComponent(lat) +
            "&lng=" +
            encodeURIComponent(lng)
        );
        const dupData = await dupRes.json();
        if (dupRes.ok && dupData.ok && dupData.data.duplicate) {
          const match = dupData.data.duplicate;
          pendingDupId = match.id;
          dupText.textContent = I18n.tf("dup_prompt", {
            cat: formatCategory(match.category),
            id: match.id,
            dist: match.distance_m,
            desc: I18n.descriptionForComplaint(match),
          });
          dupBox.hidden = false;
          return;
        }
      } catch (err) {
        showNotice(errEl, "Could not check nearby duplicates: " + err.message, "error");
        return;
      }
    }

    const form = document.getElementById("report-form");
    const formData = new FormData(form);
    const submitBtn = document.getElementById("submit-report-btn");
    submitBtn.disabled = true;

    try {
      const res = await fetch("/api/complaints", {
        method: "POST",
        body: formData,
      });
      const payload = await res.json();
      if (!res.ok || !payload.ok) {
        showNotice(errEl, payload.error || "Failed to submit complaint.", "error");
        return;
      }
      form.reset();
      dupBox.hidden = true;
      closeReportModal();
      showNotice(
        document.getElementById("global-status"),
        I18n.tf("msg_submitted", { id: payload.data.id }),
        "success"
      );
      await loadComplaints();
    } catch (err) {
      showNotice(errEl, "Network error submitting complaint: " + err.message, "error");
    } finally {
      submitBtn.disabled = false;
    }
  }

  async function openDetailModal(complaintId) {
    const modal = document.getElementById("detail-modal");
    const body = document.getElementById("detail-body");
    const title = document.getElementById("detail-title");
    body.textContent = "Loading...";
    modal.hidden = false;

    try {
      const res = await fetch("/api/complaints/" + complaintId);
      const payload = await res.json();
      if (!res.ok || !payload.ok) {
        body.textContent = payload.error || "Could not load complaint.";
        return;
      }
      const c = payload.data;
      title.textContent = formatCategory(c.category) + " #" + c.id;
      renderDetailBody(body, c);
    } catch (err) {
      body.textContent = "Network error: " + err.message;
    }
  }

  function renderDetailBody(container, c) {
    container.textContent = "";

    const badgeRow = document.createElement("div");
    badgeRow.className = "badge-row";
    badgeRow.style.marginBottom = "10px";
    badgeRow.appendChild(makeBadge(I18n.statusLabel(c.status), statusBadgeClass(c.status)));
    badgeRow.appendChild(makeBadge(I18n.t("severity_label") + " " + c.severity + "/5", ""));
    badgeRow.appendChild(makeBadge(I18n.t("supporters_label") + " " + c.supporters, ""));
    if (c.assignee) {
      badgeRow.appendChild(makeBadge(I18n.t("assigned_label") + ": " + c.assignee, ""));
    }
    if (c.is_sample) {
      badgeRow.appendChild(makeBadge(I18n.t("sample_badge"), ""));
    }
    container.appendChild(badgeRow);

    const desc = document.createElement("p");
    desc.textContent = I18n.descriptionForComplaint(c);
    container.appendChild(desc);

    const honk = document.createElement("div");
    honk.className = "notice mono";
    honk.textContent = formatHonkBreakdown(c.honk_breakdown);
    container.appendChild(honk);

    const photos = document.createElement("div");
    photos.className = "photos-pair";

    const beforeBox = document.createElement("div");
    beforeBox.className = "photo-box";
    const beforeLabel = document.createElement("div");
    beforeLabel.className = "muted";
    beforeLabel.style.marginBottom = "6px";
    beforeLabel.textContent = I18n.t("before_photo");
    beforeBox.appendChild(beforeLabel);
    if (c.before_photo) {
      const img = document.createElement("img");
      img.src = c.before_photo;
      img.alt = I18n.t("before_photo") + " " + c.id;
      beforeBox.appendChild(img);
    } else {
      const none = document.createElement("p");
      none.className = "muted";
      none.textContent = I18n.t("no_before_photo");
      beforeBox.appendChild(none);
    }

    const afterBox = document.createElement("div");
    afterBox.className = "photo-box";
    const afterLabel = document.createElement("div");
    afterLabel.className = "muted";
    afterLabel.style.marginBottom = "6px";
    afterLabel.textContent = I18n.t("after_photo");
    afterBox.appendChild(afterLabel);
    if (c.after_photo) {
      const img = document.createElement("img");
      img.src = c.after_photo;
      img.alt = I18n.t("after_photo") + " " + c.id;
      afterBox.appendChild(img);
    } else {
      const none = document.createElement("p");
      none.className = "muted";
      none.textContent = I18n.t("no_after_photo");
      afterBox.appendChild(none);
    }

    photos.appendChild(beforeBox);
    photos.appendChild(afterBox);
    container.appendChild(photos);

    const waDetailBtn = document.createElement("button");
    waDetailBtn.type = "button";
    waDetailBtn.className = "btn btn-sm";
    waDetailBtn.style.marginBottom = "14px";
    waDetailBtn.textContent = "Forward on WhatsApp";
    waDetailBtn.addEventListener("click", function () {
      if (typeof openWhatsAppForward === "function") {
        openWhatsAppForward(c, getWhatsAppLang());
      }
    });
    container.appendChild(waDetailBtn);

    const actionStatus = document.createElement("div");
    actionStatus.className = "notice";
    actionStatus.hidden = true;
    container.appendChild(actionStatus);

    if (c.status === "Awaiting verification") {
      const verifyBox = document.createElement("div");
      verifyBox.className = "card";
      verifyBox.style.marginBottom = "14px";

      const vTitle = document.createElement("strong");
      vTitle.textContent = I18n.t("verify_heading");
      verifyBox.appendChild(vTitle);

      const vHint = document.createElement("p");
      vHint.className = "muted";
      vHint.style.margin = "0";
      vHint.textContent = I18n.t("verify_hint");
      verifyBox.appendChild(vHint);

      const btnRow = document.createElement("div");
      btnRow.style.display = "flex";
      btnRow.style.gap = "8px";
      btnRow.style.flexWrap = "wrap";

      const fixedBtn = document.createElement("button");
      fixedBtn.type = "button";
      fixedBtn.className = "btn btn-success btn-sm";
      fixedBtn.textContent = I18n.t("fixed_btn");
      fixedBtn.addEventListener("click", function () {
        verifyComplaint(c.id, "fixed", actionStatus, container);
      });

      const brokenBtn = document.createElement("button");
      brokenBtn.type = "button";
      brokenBtn.className = "btn btn-error btn-sm";
      brokenBtn.textContent = I18n.t("still_broken_btn");
      brokenBtn.addEventListener("click", function () {
        verifyComplaint(c.id, "still_broken", actionStatus, container);
      });

      btnRow.appendChild(fixedBtn);
      btnRow.appendChild(brokenBtn);
      verifyBox.appendChild(btnRow);
      container.appendChild(verifyBox);
    }

    const timelineTitle = document.createElement("strong");
    timelineTitle.textContent = I18n.t("timeline_heading");
    container.appendChild(timelineTitle);

    const ul = document.createElement("ul");
    ul.className = "timeline";
    (c.events || []).forEach(function (ev) {
      const li = document.createElement("li");
      const when = new Date(ev.created_at).toLocaleString();
      li.textContent = ev.action + " — " + ev.detail + " (" + when + ")";
      ul.appendChild(li);
    });
    container.appendChild(ul);
  }

  function verifyComplaint(complaintId, verdict, statusEl, container) {
    if (!navigator.geolocation) {
      showNotice(statusEl, "Geolocation is not supported by your browser.", "error");
      return;
    }
    showNotice(statusEl, I18n.t("checking_loc"), "");
    navigator.geolocation.getCurrentPosition(
      async function (pos) {
        try {
          const res = await fetch("/api/complaints/" + complaintId + "/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              verdict: verdict,
              lat: pos.coords.latitude,
              lng: pos.coords.longitude,
            }),
          });
          const payload = await res.json();
          if (!res.ok || !payload.ok) {
            showNotice(statusEl, payload.error || "Verification failed.", "error");
            return;
          }
          renderDetailBody(container, payload.data);
          await loadComplaints();
        } catch (err) {
          showNotice(statusEl, "Network error during verification: " + err.message, "error");
        }
      },
      function (err) {
        showNotice(statusEl, "Location lookup failed: " + err.message, "error");
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  async function handleAiDescribe() {
    const errEl = document.getElementById("report-error");
    const aiBtn = document.getElementById("ai-describe-btn");
    const descEl = document.getElementById("rep-description");
    const category = document.getElementById("rep-category").value;
    const customCategory = document.getElementById("rep-custom-category").value.trim();
    const severity = parseInt(document.getElementById("rep-severity").value, 10) || 3;

    hideNotice(errEl);
    aiBtn.disabled = true;
    aiBtn.textContent = I18n.t("ai_writing");

    try {
      const res = await fetch("/api/ai/describe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          category: category,
          custom_category: customCategory || null,
          severity: severity,
          notes: descEl.value.trim(),
          language: I18n.getLang(),
        }),
      });
      const payload = await res.json();
      if (!res.ok || !payload.ok) {
        showNotice(errEl, payload.error || "AI description failed.", "error");
        return;
      }
      descEl.value = payload.data.description;
    } catch (err) {
      showNotice(errEl, "Network error calling AI helper: " + err.message, "error");
    } finally {
      aiBtn.disabled = false;
      aiBtn.textContent = I18n.t("ai_write_btn");
    }
  }

  document.addEventListener("DOMContentLoaded", function () {
    const langSelect = document.getElementById("lang-select");
    langSelect.value = I18n.getLang();
    I18n.applyStatic();

    langSelect.addEventListener("change", function () {
      I18n.setLang(langSelect.value);
      renderCards(allComplaints);
      renderMarkers(allComplaints);
    });

    const catSelect = document.getElementById("rep-category");
    const customField = document.getElementById("custom-category-field");
    const customInput = document.getElementById("rep-custom-category");
    catSelect.addEventListener("change", function () {
      const isOther = catSelect.value === "other";
      customField.hidden = !isOther;
      customInput.required = isOther;
    });

    initMainMap();
    loadComplaints();
    if (window.lucide) {
      window.lucide.createIcons();
    }

    document.getElementById("open-report-btn").addEventListener("click", openReportModal);
    document.getElementById("hero-report-btn").addEventListener("click", openReportModal);
    document.getElementById("close-report-btn").addEventListener("click", closeReportModal);
    document.getElementById("use-my-loc-btn").addEventListener("click", useCurrentLocation);
    document.getElementById("ai-describe-btn").addEventListener("click", handleAiDescribe);
    document.getElementById("report-form").addEventListener("submit", handleReportSubmit);

    document.getElementById("support-dup-btn").addEventListener("click", async function () {
      if (pendingDupId) {
        await supportComplaint(pendingDupId);
        closeReportModal();
      }
    });

    document.getElementById("ignore-dup-btn").addEventListener("click", function () {
      ignoreDuplicateOnce = true;
      document.getElementById("duplicate-box").hidden = true;
      document.getElementById("report-form").requestSubmit();
    });

    document.getElementById("close-detail-btn").addEventListener("click", function () {
      document.getElementById("detail-modal").hidden = true;
    });

    document.getElementById("status-filters").addEventListener("click", function (ev) {
      const btn = ev.target.closest("button[data-status]");
      if (!btn) return;
      activeStatus = btn.getAttribute("data-status") || "";
      document.querySelectorAll("#status-filters button").forEach(function (b) {
        b.classList.remove("pill-active");
      });
      btn.classList.add("pill-active");
      loadComplaints();
    });
  });

  window.renderHotspots = renderHotspots;
})();
