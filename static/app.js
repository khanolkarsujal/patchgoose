(function () {
  "use strict";

  const i18n = window.PatchgooseI18n;
  const mapAdapter = window.PatchgooseMap;

  let publicConfig = {
    google_maps_api_key: "",
    default_lat: 18.5204,
    default_lng: 73.8567,
  };
  let currentUser = null;
  let selectedRole = "Citizen";
  let allComplaints = [];
  let activeStatus = "";
  let activeScope = "all"; // "all" | "mine"
  let activeView = "home";
  let activeDetailId = null;
  let pendingDupId = null;
  let ignoreDuplicateOnce = false;
  let cameraStream = null;
  let capturedPhotoBlob = null;
  let capturedVideoBlob = null;
  let mediaRecorder = null;
  let recordedChunks = [];
  let hotspotLayer = null;
  let layerControl = null;
  let recordTimer = null;

  function showSecurityAlert(message) {
    const modal = document.getElementById("security-alert-modal");
    const msgEl = document.getElementById("security-alert-message");
    if (modal && msgEl) {
      msgEl.textContent = message;
      modal.hidden = false;
    }
  }

  function closeSecurityAlert() {
    const modal = document.getElementById("security-alert-modal");
    if (modal) modal.hidden = true;
  }

  const ROLE_I18N_KEYS = {
    "Citizen": "role_citizen",
    "Department Officer": "role_officer",
    "Municipal Corporation Admin": "role_municipal_admin",
    "Field Verifier": "role_verifier",
    "Super Admin": "role_super_admin",
  };

  function resolveInitialView() {
    const q = new URLSearchParams(window.location.search);
    const viewParam = (q.get("view") || "").toLowerCase();
    if (["home", "report", "complaints", "notifications", "profile", "help", "privacy", "detail"].includes(viewParam)) {
      return viewParam;
    }
    if (q.get("report") === "1") return "report";
    return "home";
  }

  function applySectionVisibility() {
    const allowedOnHome = ["home", "complaints"];
    document.querySelectorAll("main > section[data-section]").forEach(function (sec) {
      const secName = sec.getAttribute("data-section");
      if (activeView === "home") {
        sec.hidden = !allowedOnHome.includes(secName);
      } else {
        sec.hidden = secName !== activeView;
      }
    });

    document.querySelectorAll("nav a[data-nav]").forEach(function (a) {
      a.classList.toggle("nav-link-active", a.getAttribute("data-nav") === activeView);
    });

    // Enforce auth visibility within Home view
    if (activeView === "home") {
      updateAuthUI();
    }
  }

  function getBrowserId() {
    let id = localStorage.getItem("patchgoose_browser_id");
    if (!id) {
      id = crypto.randomUUID
        ? crypto.randomUUID()
        : String(Date.now()) + "-" + Math.random().toString(36).slice(2);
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
    return i18n.t("honk_breakdown_fmt", {
      total: b.total,
      sev: b.severity_points,
      sup: b.supporter_points,
      reo: b.reopen_points,
      days: b.days_open,
    });
  }

  function updateAuthUI() {
    const roleAccess = document.getElementById("role-access-section");
    const sessionBar = document.getElementById("citizen-session-bar");
    const scopePills = document.getElementById("scope-pills");
    const navNotif = document.getElementById("nav-notif-link");
    const navProfile = document.getElementById("nav-profile-link");

    if (!currentUser) {
      if (activeView === "home") {
        roleAccess.hidden = false;
        sessionBar.hidden = true;
      }
      scopePills.hidden = true;
      navNotif.hidden = true;
      navProfile.hidden = true;
      return;
    }

    if (activeView === "home") {
      roleAccess.hidden = true;
      sessionBar.hidden = false;
    }
    navNotif.hidden = false;
    navProfile.hidden = false;
    scopePills.hidden = currentUser.role !== "Citizen";

    const displayName = currentUser.full_name || currentUser.username;
    document.getElementById("citizen-welcome").textContent = displayName + " ";
    document.getElementById("citizen-role-badge").textContent = currentUser.role;
  }

  function selectRoleCard(role) {
    selectedRole = role;
    document.querySelectorAll("#roles-grid .role-card").forEach(function (card) {
      card.classList.toggle("role-card-active", card.getAttribute("data-role") === role);
    });
    const heading = document.getElementById("selected-role-heading");
    heading.textContent = i18n.t(ROLE_I18N_KEYS[role] || "role_citizen");

    const citizenTabs = document.getElementById("citizen-auth-tabs");
    const isCitizen = role === "Citizen";
    citizenTabs.hidden = !isCitizen;
    if (!isCitizen) {
      document.getElementById("portal-login-form").hidden = false;
      document.getElementById("citizen-register-form").hidden = true;
    } else {
      const regActive = document.getElementById("tab-register-btn").classList.contains("pill-active");
      document.getElementById("portal-login-form").hidden = regActive;
      document.getElementById("citizen-register-form").hidden = !regActive;
    }
    hideNotice(document.getElementById("auth-error"));
  }

  function categoryImageUrl(cat) {
    const allowed = ["potholes", "garbage", "water_leaks", "broken_streetlights", "drainage", "other"];
    const key = allowed.includes(cat) ? cat : "other";
    return "/static/images/cat-" + key + ".jpg";
  }

  function complaintImageSrc(c) {
    return c.before_photo || c.after_photo || categoryImageUrl(c.category);
  }

  function complaintMapHref(c) {
    return (
      "/map?complaint=" +
      encodeURIComponent(c.id) +
      "&lat=" +
      encodeURIComponent(c.lat) +
      "&lng=" +
      encodeURIComponent(c.lng)
    );
  }

  function renderCards(items) {
    const listEl = document.getElementById("complaints-list");
    listEl.textContent = "";

    if (items.length === 0) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = i18n.t("empty_complaints");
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
      badges.appendChild(makeBadge(i18n.categoryLabel(c.category), ""));
      badges.appendChild(makeBadge(i18n.statusLabel(c.status), statusBadgeClass(c.status)));
      if (c.is_sample) {
        badges.appendChild(makeBadge(i18n.t("sample_data"), ""));
      }
      header.appendChild(badges);

      const honk = document.createElement("span");
      honk.className = "mono card-honk";
      honk.textContent = i18n.t("honk_level") + " " + c.honk_level;
      header.appendChild(honk);
      card.appendChild(header);

      if (c.before_photo && c.after_photo) {
        const baWrap = document.createElement("div");
        baWrap.className = "card-before-after";
        baWrap.addEventListener("click", function () {
          openDetail(c.id);
        });

        [
          [c.before_photo, i18n.t("before_photo"), "card-ba-tag"],
          [c.after_photo, i18n.t("after_photo"), "card-ba-tag card-ba-tag-after"],
        ].forEach(function (pair) {
          const pane = document.createElement("div");
          pane.className = "card-ba-pane";
          const img = document.createElement("img");
          img.src = pair[0];
          img.alt = pair[1] + " #" + c.id;
          img.loading = "lazy";
          const tag = document.createElement("span");
          tag.className = pair[2];
          tag.textContent = pair[1];
          pane.appendChild(img);
          pane.appendChild(tag);
          baWrap.appendChild(pane);
        });

        card.appendChild(baWrap);
      } else {
        const mediaWrap = document.createElement("div");
        mediaWrap.className = "complaint-card-media";
        mediaWrap.addEventListener("click", function () {
          openDetail(c.id);
        });
        const cardImg = document.createElement("img");
        cardImg.src = complaintImageSrc(c);
        cardImg.alt = i18n.categoryLabel(c.category) + (c.title ? " — " + c.title : "");
        cardImg.loading = "lazy";
        mediaWrap.appendChild(cardImg);
        card.appendChild(mediaWrap);
      }

      if (c.title) {
        const titleEl = document.createElement("strong");
        titleEl.textContent = c.title;
        card.appendChild(titleEl);
      }

      const desc = document.createElement("p");
      desc.className = "card-desc";
      desc.textContent = c.description;
      card.appendChild(desc);

      const metaBar = document.createElement("div");
      metaBar.className = "complaint-meta-bar";

      const reporterPill = makeBadge(
        i18n.t("reported_by_label", { user: c.reported_by || i18n.t("anonymous_citizen") }),
        ""
      );
      metaBar.appendChild(reporterPill);

      const locPill = document.createElement("a");
      locPill.className = "location-tap-pill";
      locPill.href = complaintMapHref(c);
      locPill.target = "_blank";
      locPill.rel = "noopener noreferrer";
      locPill.title = i18n.t("tap_location_btn");
      locPill.textContent =
        "📍 " +
        (c.address_text
          ? c.address_text
          : Number(c.lat).toFixed(4) + ", " + Number(c.lng).toFixed(4));
      metaBar.appendChild(locPill);
      card.appendChild(metaBar);

      const breakdown = document.createElement("div");
      breakdown.className = "muted mono";
      breakdown.textContent = formatHonkBreakdown(c.honk_breakdown);
      card.appendChild(breakdown);

      const actions = document.createElement("div");
      actions.className = "card-actions";

      const supportBtn = document.createElement("button");
      supportBtn.type = "button";
      supportBtn.className = "btn btn-sm";
      supportBtn.textContent = i18n.t("support_btn", { n: c.supporters });
      supportBtn.disabled = c.status === "Closed";
      supportBtn.addEventListener("click", function () {
        supportComplaint(c.id);
      });

      const rightBtns = document.createElement("div");
      rightBtns.style.display = "flex";
      rightBtns.style.gap = "6px";

      const popLink = document.createElement("a");
      popLink.className = "btn btn-sm";
      popLink.href = "/?view=detail&complaint=" + encodeURIComponent(c.id);
      popLink.target = "_blank";
      popLink.rel = "noopener noreferrer";
      popLink.textContent = "↗";
      popLink.title = "Open in new window";

      const detailBtn = document.createElement("button");
      detailBtn.type = "button";
      detailBtn.className = "btn btn-sm btn-primary";
      detailBtn.textContent =
        c.status === "Awaiting verification"
          ? i18n.t("verify_details_btn")
          : i18n.t("details_btn");
      detailBtn.addEventListener("click", function () {
        openDetailModal(c.id);
      });

      const waPicker = typeof createWardPicker === "function" ? createWardPicker() : null;
      if (waPicker) {
        waPicker.style.maxWidth = "100%";
        const sel = waPicker.querySelector("select");
        if (sel) sel.style.maxWidth = "100%";
        rightBtns.appendChild(waPicker);
      }

      const waBtn = document.createElement("button");
      waBtn.type = "button";
      waBtn.className = "btn btn-sm btn-whatsapp";
      waBtn.textContent = "WhatsApp";
      waBtn.addEventListener("click", function () {
        if (typeof openWhatsAppForward === "function") {
          const wardEntry = waPicker ? waPicker.getSelectedWard() : null;
          const phone = wardEntry && wardEntry.phone ? String(wardEntry.phone).replace(/\D/g, "") : "";
          openWhatsAppForward(c, getWhatsAppLang(), phone, wardEntry);
        }
      });

      rightBtns.appendChild(popLink);
      rightBtns.appendChild(waBtn);
      rightBtns.appendChild(detailBtn);

      actions.appendChild(supportBtn);
      actions.appendChild(rightBtns);
      card.appendChild(actions);

      listEl.appendChild(card);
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
      // Keep default config.
    }
  }

  async function loadSession() {
    try {
      const res = await fetch("/api/auth/me");
      const payload = await res.json();
      currentUser = res.ok && payload.ok && payload.data ? payload.data.user : null;
    } catch (_err) {
      currentUser = null;
    }
    updateAuthUI();
    if (currentUser) {
      await loadNotifications();
    }
  }

  async function loadNotifications() {
    if (!currentUser) return;
    try {
      const res = await fetch("/api/notifications");
      const payload = await res.json();
      if (!res.ok || !payload.ok) return;
      const items = payload.data || [];
      const unread = items.filter(function (n) {
        return !n.is_read;
      }).length;
      const navNotif = document.getElementById("nav-notif-link");
      navNotif.textContent = i18n.t("nav_notifications") + (unread > 0 ? " (" + unread + ")" : "");

      const ul = document.getElementById("notifications-list");
      ul.textContent = "";
      if (items.length === 0) {
        const li = document.createElement("li");
        li.textContent = i18n.t("no_notifications");
        ul.appendChild(li);
        return;
      }
      items.forEach(function (n) {
        const li = document.createElement("li");
        li.textContent =
          (n.is_read ? "" : "[New] ") +
          n.message +
          " (" +
          new Date(n.created_at).toLocaleString() +
          ")";
        ul.appendChild(li);
      });
    } catch (_err) {
      // Ignore notification fetch error.
    }
  }

  async function loadComplaints() {
    const globalStatus = document.getElementById("global-status");
    try {
      const params = new URLSearchParams();
      if (activeStatus) params.set("status", activeStatus);
      if (activeScope === "mine" && currentUser) params.set("mine", "true");
      const qs = params.toString();
      const url = qs ? "/api/complaints?" + qs : "/api/complaints";
      const res = await fetch(url);
      const payload = await res.json();
      if (!res.ok || !payload.ok) {
        showNotice(globalStatus, i18n.translateError(payload), "error");
        return;
      }
      hideNotice(globalStatus);
      allComplaints = payload.data;
      renderCards(allComplaints);
      mapAdapter.renderMarkers(allComplaints, openDetailModal);
    } catch (err) {
      showNotice(globalStatus, i18n.t("err_network", { reason: err.message }), "error");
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
        showNotice(globalStatus, i18n.translateError(payload), "error");
        return;
      }
      if (payload.data.added) {
        showNotice(globalStatus, i18n.t("support_added", { id: complaintId }), "success");
      } else {
        showNotice(globalStatus, i18n.t("support_already", { id: complaintId }), "");
      }
      await loadComplaints();
    } catch (err) {
      showNotice(globalStatus, i18n.t("err_network", { reason: err.message }), "error");
    }
  }

  function updatePickerInputs(lat, lng, address) {
    document.getElementById("rep-lat").value = Number(lat).toFixed(6);
    document.getElementById("rep-lng").value = Number(lng).toFixed(6);
    if (typeof address === "string") {
      document.getElementById("rep-address").value = address;
    }
  }

  async function initReportSection(prefill) {
    hideNotice(document.getElementById("report-error"));
    document.getElementById("duplicate-box").hidden = true;
    ignoreDuplicateOnce = false;
    pendingDupId = null;

    await mapAdapter.initPickerMap(
      "picker-map",
      "place-search-input",
      publicConfig,
      updatePickerInputs
    );

    if (prefill && prefill.lat && prefill.lng) {
      mapAdapter.setPickerPin(prefill.lat, prefill.lng, updatePickerInputs);
      if (prefill.address) {
        document.getElementById("rep-address").value = prefill.address;
      }
      document.getElementById("rep-confirm-loc").checked = true;
    }
  }

  function useCurrentLocation() {
    const errEl = document.getElementById("report-error");
    if (!navigator.geolocation) {
      showNotice(errEl, i18n.t("val_geo_unsupported"), "error");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      function (pos) {
        hideNotice(errEl);
        mapAdapter.setPickerPin(
          pos.coords.latitude,
          pos.coords.longitude,
          updatePickerInputs
        );
      },
      function (err) {
        showNotice(errEl, i18n.t("val_geo_failed", { reason: err.message }), "error");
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
    const desc = document.getElementById("rep-description").value.trim();
    const lat = document.getElementById("rep-lat").value;
    const lng = document.getElementById("rep-lng").value;
    const confirmed = document.getElementById("rep-confirm-loc").checked;

    if (!desc) {
      const msg = i18n.t("val_description_required");
      showNotice(errEl, msg, "error");
      showSecurityAlert(msg);
      return;
    }
    if (/<script|javascript:|onerror=|onload=/i.test(desc + " " + (document.getElementById("rep-title").value || ""))) {
      const msg = i18n.t("err_security_blocked_input");
      showNotice(errEl, msg, "error");
      showSecurityAlert(msg);
      return;
    }
    const photoInput = document.getElementById("rep-photo");
    const hasFilePhoto = Boolean(photoInput && photoInput.files && photoInput.files[0]);
    if (!capturedPhotoBlob && !hasFilePhoto) {
      const msg = i18n.t("val_camera_required");
      showNotice(errEl, msg, "error");
      showSecurityAlert(msg);
      return;
    }
    if (!lat || !lng) {
      const msg = i18n.t("val_pick_location");
      showNotice(errEl, msg, "error");
      showSecurityAlert(msg);
      return;
    }
    if (!confirmed) {
      const msg = i18n.t("val_confirm_location");
      showNotice(errEl, msg, "error");
      showSecurityAlert(msg);
      return;
    }

    if (!ignoreDuplicateOnce) {
      try {
        const dupRes = await fetch(
          "/api/complaints/nearby-duplicate?category=" +
            encodeURIComponent(category) +
            "&lat=" +
            encodeURIComponent(lat) +
            "&lng=" +
            encodeURIComponent(lng)
        );
        const dupData = await dupRes.json();
        if (dupRes.ok && dupData.ok && dupData.data.duplicate) {
          const match = dupData.data.duplicate;
          pendingDupId = match.id;
          dupText.textContent = i18n.t("duplicate_found", {
            category: i18n.categoryLabel(match.category),
            id: match.id,
            distance: match.distance_m,
            description: match.description,
          });
          dupBox.hidden = false;
          return;
        }
      } catch (err) {
        showNotice(errEl, i18n.t("err_network", { reason: err.message }), "error");
        return;
      }
    }

    const form = document.getElementById("report-form");
    const formData = new FormData(form);
    formData.append("browser_id", getBrowserId());
    if (capturedPhotoBlob) {
      formData.set("photo", capturedPhotoBlob, "camera-capture.jpg");
      formData.set("capture_source", "live_camera");
    }
    if (capturedVideoBlob) {
      formData.set("video", capturedVideoBlob, "camera-video.webm");
      formData.set("video_capture_source", "live_camera");
    }
    const submitBtn = document.getElementById("submit-report-btn");
    submitBtn.disabled = true;
    submitBtn.textContent = i18n.t("submitting");

    try {
      const res = await fetch("/api/complaints", {
        method: "POST",
        body: formData,
      });
      const payload = await res.json();
      if (!res.ok || !payload.ok) {
        const msg = i18n.translateError(payload);
        showNotice(errEl, msg, "error");
        showSecurityAlert(msg);
        return;
      }
      form.reset();
      capturedPhotoBlob = null;
      capturedVideoBlob = null;
      document.getElementById("captured-photo-preview").hidden = true;
      document.getElementById("captured-video-preview").hidden = true;
      dupBox.hidden = true;
      showNotice(
        document.getElementById("global-status"),
        i18n.t("complaint_submitted", { id: payload.data.id }),
        "success"
      );
      window.scrollTo({ top: 0, behavior: "smooth" });
      await loadComplaints();
      await loadNotifications();
    } catch (err) {
      showNotice(errEl, i18n.t("err_network", { reason: err.message }), "error");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = i18n.t("submit");
    }
  }

  async function openDetailView(complaintId, targetTitleEl, targetBodyEl) {
    activeDetailId = complaintId;
    targetBodyEl.textContent = "...";
    try {
      const res = await fetch("/api/complaints/" + complaintId);
      const payload = await res.json();
      if (!res.ok || !payload.ok) {
        targetBodyEl.textContent = i18n.translateError(payload);
        return;
      }
      const c = payload.data;
      targetTitleEl.textContent = i18n.categoryLabel(c.category) + " #" + c.id;
      renderDetailBody(targetBodyEl, c);
    } catch (err) {
      targetBodyEl.textContent = i18n.t("err_network", { reason: err.message });
    }
  }

  async function openDetailModal(complaintId) {
    const modal = document.getElementById("detail-modal");
    const body = document.getElementById("detail-body");
    const title = document.getElementById("detail-title");
    const tabLink = document.getElementById("detail-open-tab-link");
    if (tabLink) {
      tabLink.href = "/?view=detail&complaint=" + encodeURIComponent(complaintId);
    }
    modal.hidden = false;
    await openDetailView(complaintId, title, body);
  }

  function renderDetailBody(container, c) {
    container.textContent = "";

    const badgeRow = document.createElement("div");
    badgeRow.className = "badge-row";
    badgeRow.style.marginBottom = "10px";
    badgeRow.appendChild(makeBadge(i18n.statusLabel(c.status), statusBadgeClass(c.status)));
    badgeRow.appendChild(makeBadge(i18n.t("severity_short", { n: c.severity }), ""));
    badgeRow.appendChild(makeBadge(i18n.t("supporters_short", { n: c.supporters }), ""));
    badgeRow.appendChild(
      makeBadge(
        i18n.t("reported_by_label", { user: c.reported_by || i18n.t("anonymous_citizen") }),
        ""
      )
    );
    if (c.department_name) {
      badgeRow.appendChild(makeBadge(c.department_name, ""));
    }
    if (c.assignee) {
      badgeRow.appendChild(makeBadge(i18n.t("assigned_to", { assignee: c.assignee }), ""));
    }
    if (c.is_sample) {
      badgeRow.appendChild(makeBadge(i18n.t("sample_data"), ""));
    }
    container.appendChild(badgeRow);

    if (c.title) {
      const titleEl = document.createElement("h3");
      titleEl.style.margin = "0 0 6px";
      titleEl.textContent = c.title;
      container.appendChild(titleEl);
    }

    const desc = document.createElement("p");
    desc.textContent = c.description;
    container.appendChild(desc);

    if (c.progress_note) {
      const pNote = document.createElement("div");
      pNote.className = "notice";
      pNote.textContent = c.progress_note;
      container.appendChild(pNote);
    }

    const locLine = document.createElement("div");
    locLine.className = "complaint-meta-bar";
    locLine.style.marginBottom = "10px";
    const locTap = document.createElement("a");
    locTap.className = "location-tap-pill mono";
    locTap.href = complaintMapHref(c);
    locTap.target = "_blank";
    locTap.rel = "noopener noreferrer";
    locTap.textContent =
      "📍 " +
      Number(c.lat).toFixed(5) +
      ", " +
      Number(c.lng).toFixed(5) +
      (c.address_text ? " · " + c.address_text : "") +
      " (" +
      i18n.t("tap_location_btn") +
      " ↗)";
    locLine.appendChild(locTap);
    container.appendChild(locLine);

    const dirRow = document.createElement("div");
    dirRow.className = "directions-row";
    const dirLabel = document.createElement("strong");
    dirLabel.textContent = i18n.t("directions_title") + ":";
    dirRow.appendChild(dirLabel);

    [
      ["driving", "dir_driving"],
      ["walking", "dir_walking"],
      ["bicycling", "dir_cycling"],
    ].forEach(function (pair) {
      const link = document.createElement("a");
      link.className = "btn btn-sm";
      link.href = mapAdapter.getDirectionsUrl(c.lat, c.lng, pair[0]);
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = i18n.t(pair[1]);
      dirRow.appendChild(link);
    });
    container.appendChild(dirRow);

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
    beforeLabel.textContent = i18n.t("before_photo");
    beforeBox.appendChild(beforeLabel);
    if (c.before_photo) {
      const img = document.createElement("img");
      img.src = c.before_photo;
      img.alt = i18n.t("before_photo") + " #" + c.id;
      beforeBox.appendChild(img);
    } else {
      const none = document.createElement("p");
      none.className = "muted";
      none.textContent = i18n.t("no_before_photo");
      beforeBox.appendChild(none);
    }

    const afterBox = document.createElement("div");
    afterBox.className = "photo-box";
    const afterLabel = document.createElement("div");
    afterLabel.className = "muted";
    afterLabel.style.marginBottom = "6px";
    afterLabel.textContent = i18n.t("after_photo");
    afterBox.appendChild(afterLabel);
    if (c.after_photo) {
      const img = document.createElement("img");
      img.src = c.after_photo;
      img.alt = i18n.t("after_photo") + " #" + c.id;
      afterBox.appendChild(img);
    } else {
      const none = document.createElement("p");
      none.className = "muted";
      none.textContent = i18n.t("no_after_photo");
      afterBox.appendChild(none);
    }

    photos.appendChild(beforeBox);
    photos.appendChild(afterBox);
    container.appendChild(photos);

    if (c.before_video) {
      const vidBox = document.createElement("div");
      vidBox.className = "photo-box";
      vidBox.style.marginBottom = "12px";
      const vidLabel = document.createElement("div");
      vidLabel.className = "muted";
      vidLabel.style.marginBottom = "6px";
      vidLabel.textContent = i18n.t("before_video");
      const vid = document.createElement("video");
      vid.className = "camera-preview-media";
      vid.controls = true;
      vid.playsInline = true;
      vid.src = c.before_video;
      vidBox.appendChild(vidLabel);
      vidBox.appendChild(vid);
      container.appendChild(vidBox);
    }

    if (c.verify_evidence_photo) {
      const evBox = document.createElement("div");
      evBox.className = "photo-box";
      evBox.style.marginBottom = "12px";
      const evLabel = document.createElement("div");
      evLabel.className = "muted";
      evLabel.textContent = i18n.t("verify_evidence_photo");
      const evImg = document.createElement("img");
      evImg.src = c.verify_evidence_photo;
      evImg.alt = i18n.t("verify_evidence_photo") + " #" + c.id;
      evBox.appendChild(evLabel);
      evBox.appendChild(evImg);
      container.appendChild(evBox);
    }

    const waRow = document.createElement("div");
    waRow.style.display = "flex";
    waRow.style.flexWrap = "wrap";
    waRow.style.alignItems = "center";
    waRow.style.gap = "8px";
    waRow.style.marginBottom = "14px";

    const waDetailPicker = typeof createWardPicker === "function" ? createWardPicker() : null;
    if (waDetailPicker) {
      waDetailPicker.style.maxWidth = "100%";
      const sel = waDetailPicker.querySelector("select");
      if (sel) sel.style.maxWidth = "100%";
      waRow.appendChild(waDetailPicker);
    }

    const waDetailBtn = document.createElement("button");
    waDetailBtn.type = "button";
    waDetailBtn.className = "btn btn-sm btn-whatsapp";
    waDetailBtn.textContent = "Forward on WhatsApp";
    waDetailBtn.addEventListener("click", function () {
      if (typeof openWhatsAppForward === "function") {
        const wardEntry = waDetailPicker ? waDetailPicker.getSelectedWard() : null;
        const phone = wardEntry && wardEntry.phone ? String(wardEntry.phone).replace(/\D/g, "") : "";
        openWhatsAppForward(c, getWhatsAppLang(), phone, wardEntry);
      }
    });
    waRow.appendChild(waDetailBtn);
    container.appendChild(waRow);

    const actionStatus = document.createElement("div");
    actionStatus.className = "notice";
    actionStatus.hidden = true;
    container.appendChild(actionStatus);

    if (c.status === "Awaiting verification") {
      const verifyBox = document.createElement("div");
      verifyBox.className = "card";
      verifyBox.style.marginBottom = "14px";

      const vTitle = document.createElement("strong");
      vTitle.textContent = i18n.t("verify_box_title");
      verifyBox.appendChild(vTitle);

      const vHint = document.createElement("p");
      vHint.className = "muted";
      vHint.style.margin = "0";
      vHint.textContent = i18n.t("verify_box_hint");
      verifyBox.appendChild(vHint);

      const evField = document.createElement("div");
      evField.className = "field";
      const evInputLabel = document.createElement("label");
      evInputLabel.textContent = i18n.t("verify_evidence_input");
      const evInput = document.createElement("input");
      evInput.type = "file";
      evInput.accept = "image/jpeg,image/png";
      evField.appendChild(evInputLabel);
      evField.appendChild(evInput);
      verifyBox.appendChild(evField);

      const qrField = document.createElement("div");
      qrField.className = "field";
      const qrLabel = document.createElement("label");
      qrLabel.textContent = i18n.t("qr_token_label");
      const qrInput = document.createElement("input");
      qrInput.type = "text";
      qrInput.placeholder = i18n.t("qr_token_placeholder");
      qrField.appendChild(qrLabel);
      qrField.appendChild(qrInput);
      verifyBox.appendChild(qrField);

      const btnRow = document.createElement("div");
      btnRow.style.display = "flex";
      btnRow.style.gap = "8px";
      btnRow.style.flexWrap = "wrap";

      const fixedBtn = document.createElement("button");
      fixedBtn.type = "button";
      fixedBtn.className = "btn btn-success btn-sm";
      fixedBtn.textContent = i18n.t("fixed");
      fixedBtn.addEventListener("click", function () {
        verifyComplaint(
          c.id,
          "fixed",
          qrInput.value.trim(),
          evInput.files && evInput.files[0],
          actionStatus,
          container
        );
      });

      const brokenBtn = document.createElement("button");
      brokenBtn.type = "button";
      brokenBtn.className = "btn btn-error btn-sm";
      brokenBtn.textContent = i18n.t("still_broken");
      brokenBtn.addEventListener("click", function () {
        verifyComplaint(
          c.id,
          "still_broken",
          qrInput.value.trim(),
          evInput.files && evInput.files[0],
          actionStatus,
          container
        );
      });

      btnRow.appendChild(fixedBtn);
      btnRow.appendChild(brokenBtn);
      verifyBox.appendChild(btnRow);
      container.appendChild(verifyBox);
    }

    const timelineTitle = document.createElement("strong");
    timelineTitle.textContent = i18n.t("status_timeline");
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

  function verifyComplaint(complaintId, verdict, qrToken, evidenceFile, statusEl, container) {
    if (!navigator.geolocation) {
      showNotice(statusEl, i18n.t("val_geo_unsupported"), "error");
      return;
    }
    showNotice(statusEl, i18n.t("checking_location"), "");
    navigator.geolocation.getCurrentPosition(
      async function (pos) {
        try {
          let fetchOptions;
          if (evidenceFile) {
            const fd = new FormData();
            fd.append("verdict", verdict);
            fd.append("lat", String(pos.coords.latitude));
            fd.append("lng", String(pos.coords.longitude));
            fd.append("accuracy_m", String(pos.coords.accuracy));
            fd.append("client_timestamp", new Date(pos.timestamp || Date.now()).toISOString());
            fd.append("browser_id", getBrowserId());
            if (qrToken) fd.append("qr_token", qrToken);
            fd.append("evidence_photo", evidenceFile);
            fetchOptions = { method: "POST", body: fd };
          } else {
            const body = {
              verdict: verdict,
              lat: pos.coords.latitude,
              lng: pos.coords.longitude,
              accuracy_m: pos.coords.accuracy,
              client_timestamp: new Date(pos.timestamp || Date.now()).toISOString(),
              browser_id: getBrowserId(),
            };
            if (qrToken) body.qr_token = qrToken;
            fetchOptions = {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            };
          }

          const res = await fetch("/api/complaints/" + complaintId + "/verify", fetchOptions);
          const payload = await res.json();
          if (!res.ok || !payload.ok) {
            const msg = i18n.translateError(payload);
            showNotice(statusEl, msg, "error");
            showSecurityAlert(msg);
            return;
          }
          renderDetailBody(container, payload.data);
          await loadComplaints();
          await loadNotifications();
        } catch (err) {
          showNotice(statusEl, i18n.t("err_network", { reason: err.message }), "error");
        }
      },
      function (err) {
        showNotice(statusEl, i18n.t("val_geo_failed", { reason: err.message }), "error");
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  }

  document.addEventListener("DOMContentLoaded", async function () {
    activeView = resolveInitialView();
    applySectionVisibility();

    await i18n.init();
    await loadPublicConfig();
    await loadSession();
    applySectionVisibility();

    const qParams = new URLSearchParams(window.location.search);

    if (activeView === "home") {
      await mapAdapter.initMainMap("map", publicConfig);
      await loadComplaints();
    } else if (activeView === "complaints") {
      await loadComplaints();
    } else if (activeView === "report") {
      const lat = qParams.get("lat");
      const lng = qParams.get("lng");
      const address = qParams.get("address") || "";
      await initReportSection(lat && lng ? { lat: Number(lat), lng: Number(lng), address: address } : null);
    } else if (activeView === "detail") {
      const cid = qParams.get("complaint");
      if (cid && /^\d+$/.test(cid)) {
        await openDetailView(
          Number(cid),
          document.getElementById("detail-page-title"),
          document.getElementById("detail-page-body")
        );
      }
    }

    if (activeView === "home") {
      const openCompId = qParams.get("complaint");
      if (openCompId && /^\d+$/.test(openCompId)) {
        openDetailModal(Number(openCompId));
      }
    }

    if (window.lucide) {
      window.lucide.createIcons();
    }

    i18n.onChange(function () {
      selectRoleCard(selectedRole);
      updateAuthUI();
      renderCards(allComplaints);
      mapAdapter.renderMarkers(allComplaints, openDetailModal);
      if (activeDetailId && !document.getElementById("detail-modal").hidden) {
        openDetailModal(activeDetailId);
      }
    });

    // Role Selection Cards
    document.getElementById("roles-grid").addEventListener("click", function (ev) {
      const card = ev.target.closest("button[data-role]");
      if (!card) return;
      selectRoleCard(card.getAttribute("data-role"));
    });

    document.getElementById("tab-login-btn").addEventListener("click", function () {
      this.classList.add("pill-active");
      document.getElementById("tab-register-btn").classList.remove("pill-active");
      document.getElementById("portal-login-form").hidden = false;
      document.getElementById("citizen-register-form").hidden = true;
      hideNotice(document.getElementById("auth-error"));
    });

    document.getElementById("tab-register-btn").addEventListener("click", function () {
      this.classList.add("pill-active");
      document.getElementById("tab-login-btn").classList.remove("pill-active");
      document.getElementById("portal-login-form").hidden = true;
      document.getElementById("citizen-register-form").hidden = false;
      hideNotice(document.getElementById("auth-error"));
    });

    document.getElementById("portal-login-form").addEventListener("submit", async function (ev) {
      ev.preventDefault();
      const errEl = document.getElementById("auth-error");
      hideNotice(errEl);
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: document.getElementById("portal-login-username").value.trim(),
          password: document.getElementById("portal-login-password").value,
          expected_role: selectedRole,
        }),
      });
      const payload = await res.json();
      if (!res.ok || !payload.ok) {
        const msg = i18n.translateError(payload);
        showNotice(errEl, msg, "error");
        showSecurityAlert(msg);
        return;
      }
      document.getElementById("portal-login-password").value = "";
      currentUser = payload.data.user;
      if (currentUser.role !== "Citizen") {
        window.location.href = "/admin";
        return;
      }
      updateAuthUI();
      await loadNotifications();
      await loadComplaints();
    });

    document.getElementById("citizen-register-form").addEventListener("submit", async function (ev) {
      ev.preventDefault();
      const errEl = document.getElementById("auth-error");
      hideNotice(errEl);
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: document.getElementById("reg-full-name").value.trim(),
          username: document.getElementById("reg-username").value.trim(),
          email: document.getElementById("reg-email").value.trim(),
          password: document.getElementById("reg-password").value,
        }),
      });
      const payload = await res.json();
      if (!res.ok || !payload.ok) {
        const msg = i18n.translateError(payload);
        showNotice(errEl, msg, "error");
        showSecurityAlert(msg);
        return;
      }
      ev.target.reset();
      currentUser = payload.data.user;
      updateAuthUI();
      await loadNotifications();
      await loadComplaints();
    });

    async function doLogout() {
      await fetch("/api/auth/logout", { method: "POST" });
      currentUser = null;
      activeScope = "all";
      updateAuthUI();
      if (activeView === "profile" || activeView === "notifications") {
        window.location.href = "/";
        return;
      }
      await loadComplaints();
    }

    document.getElementById("citizen-logout-btn").addEventListener("click", doLogout);
    document.getElementById("profile-logout-btn").addEventListener("click", doLogout);

    document.getElementById("mark-notifs-read-btn").addEventListener("click", async function () {
      await fetch("/api/notifications/read", { method: "POST" });
      await loadNotifications();
    });

    document.getElementById("reset-password-form").addEventListener("submit", async function (ev) {
      ev.preventDefault();
      const st = document.getElementById("profile-status");
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          current_password: document.getElementById("cur-password").value,
          new_password: document.getElementById("new-user-password").value,
        }),
      });
      const payload = await res.json();
      if (!res.ok || !payload.ok) {
        showNotice(st, i18n.translateError(payload), "error");
        return;
      }
      ev.target.reset();
      showNotice(st, i18n.t("password_updated_msg"), "success");
    });

    document.getElementById("home-map-type").addEventListener("change", function (ev) {
      mapAdapter.setMapType(ev.target.value);
    });

    document.getElementById("traffic-toggle").addEventListener("change", function (ev) {
      mapAdapter.setTrafficEnabled(Boolean(ev.target.checked));
    });

    document.getElementById("close-security-alert-btn").addEventListener("click", closeSecurityAlert);
    document.getElementById("ack-security-alert-btn").addEventListener("click", closeSecurityAlert);

    function stopCameraStream() {
      if (recordTimer) {
        clearTimeout(recordTimer);
        recordTimer = null;
      }
      if (mediaRecorder && mediaRecorder.state === "recording") {
        mediaRecorder.stop();
      }
      if (cameraStream) {
        cameraStream.getTracks().forEach(function (t) {
          t.stop();
        });
        cameraStream = null;
      }
      document.getElementById("camera-stream-preview").hidden = true;
      document.getElementById("capture-photo-btn").hidden = true;
      document.getElementById("record-video-btn").hidden = true;
      document.getElementById("stop-video-btn").hidden = true;
      document.getElementById("stop-camera-btn").hidden = true;
      document.getElementById("start-camera-btn").hidden = false;
    }

    document.getElementById("start-camera-btn").addEventListener("click", async function () {
      const statusEl = document.getElementById("camera-status-text");
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        showSecurityAlert("Camera stream is unavailable in this browser context. Use a camera-enabled browser or mobile camera capture.");
        return;
      }
      try {
        cameraStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
          audio: false,
        });
        const preview = document.getElementById("camera-stream-preview");
        preview.srcObject = cameraStream;
        preview.hidden = false;
        document.getElementById("start-camera-btn").hidden = true;
        document.getElementById("capture-photo-btn").hidden = false;
        document.getElementById("record-video-btn").hidden = !window.MediaRecorder;
        document.getElementById("stop-camera-btn").hidden = false;
        statusEl.hidden = true;
      } catch (err) {
        showSecurityAlert("Camera access denied or unavailable (" + err.message + ").");
      }
    });

    document.getElementById("stop-camera-btn").addEventListener("click", stopCameraStream);

    document.getElementById("capture-photo-btn").addEventListener("click", function () {
      const videoEl = document.getElementById("camera-stream-preview");
      if (!cameraStream || !videoEl.videoWidth) return;
      const canvas = document.createElement("canvas");
      canvas.width = videoEl.videoWidth;
      canvas.height = videoEl.videoHeight;
      canvas.getContext("2d").drawImage(videoEl, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(
        function (blob) {
          if (!blob) return;
          capturedPhotoBlob = blob;
          const imgPrev = document.getElementById("captured-photo-preview");
          imgPrev.src = URL.createObjectURL(blob);
          imgPrev.hidden = false;
          document.getElementById("rep-photo").value = "";
          const st = document.getElementById("camera-status-text");
          st.textContent = "Live camera photo captured.";
          st.hidden = false;
        },
        "image/jpeg",
        0.9
      );
    });

    document.getElementById("record-video-btn").addEventListener("click", function () {
      if (!cameraStream || !window.MediaRecorder) return;
      recordedChunks = [];
      const mimeType = MediaRecorder.isTypeSupported("video/webm") ? "video/webm" : "video/mp4";
      mediaRecorder = new MediaRecorder(cameraStream, { mimeType: mimeType });
      mediaRecorder.ondataavailable = function (ev) {
        if (ev.data && ev.data.size > 0) recordedChunks.push(ev.data);
      };
      mediaRecorder.onstop = function () {
        const blob = new Blob(recordedChunks, { type: mimeType });
        capturedVideoBlob = blob;
        const vidPrev = document.getElementById("captured-video-preview");
        vidPrev.src = URL.createObjectURL(blob);
        vidPrev.hidden = false;
        document.getElementById("rep-video").value = "";
        document.getElementById("record-video-btn").hidden = false;
        document.getElementById("stop-video-btn").hidden = true;
        const st = document.getElementById("camera-status-text");
        st.textContent = "Live camera video recorded (" + Math.round(blob.size / 1024) + " KB).";
        st.hidden = false;
      };
      mediaRecorder.start();
      document.getElementById("record-video-btn").hidden = true;
      document.getElementById("stop-video-btn").hidden = false;
      const st = document.getElementById("camera-status-text");
      st.textContent = "Recording live camera video (max 15s)...";
      st.hidden = false;
      recordTimer = setTimeout(function () {
        if (mediaRecorder && mediaRecorder.state === "recording") {
          mediaRecorder.stop();
        }
      }, 15000);
    });

    document.getElementById("stop-video-btn").addEventListener("click", function () {
      if (recordTimer) {
        clearTimeout(recordTimer);
        recordTimer = null;
      }
      if (mediaRecorder && mediaRecorder.state === "recording") {
        mediaRecorder.stop();
      }
    });

    document.getElementById("rep-photo").addEventListener("change", function () {
      if (this.files && this.files[0]) {
        capturedPhotoBlob = null;
        document.getElementById("captured-photo-preview").hidden = true;
      }
    });

    document.getElementById("rep-video").addEventListener("change", function () {
      if (this.files && this.files[0]) {
        capturedVideoBlob = null;
        document.getElementById("captured-video-preview").hidden = true;
      }
    });

    document.getElementById("use-my-loc-btn").addEventListener("click", useCurrentLocation);
    document.getElementById("picker-map-type").addEventListener("change", function (ev) {
      mapAdapter.setPickerMapType(ev.target.value);
    });

    async function runPickerSearch() {
      const q = document.getElementById("place-search-input").value.trim();
      if (!q) return;
      const ok = await mapAdapter.searchPlace(q, function (lat, lng, addr) {
        mapAdapter.setPickerPin(lat, lng, function (pLat, pLng, rAddr) {
          updatePickerInputs(pLat, pLng, addr || rAddr || "");
        });
      });
      if (!ok) {
        showNotice(document.getElementById("report-error"), "Location not found. Click the map directly.", "error");
      } else {
        hideNotice(document.getElementById("report-error"));
      }
    }

    document.getElementById("place-search-btn").addEventListener("click", runPickerSearch);
    document.getElementById("place-search-input").addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") {
        ev.preventDefault();
        runPickerSearch();
      }
    });

    document.getElementById("report-form").addEventListener("submit", handleReportSubmit);

    document.getElementById("support-dup-btn").addEventListener("click", async function () {
      if (pendingDupId) {
        await supportComplaint(pendingDupId);
        document.getElementById("duplicate-box").hidden = true;
      }
    });

    document.getElementById("ignore-dup-btn").addEventListener("click", function () {
      ignoreDuplicateOnce = true;
      document.getElementById("duplicate-box").hidden = true;
      document.getElementById("report-form").requestSubmit();
    });

    document.getElementById("close-detail-btn").addEventListener("click", function () {
      activeDetailId = null;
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

    document.getElementById("scope-pills").addEventListener("click", function (ev) {
      const btn = ev.target.closest("button[data-scope]");
      if (!btn) return;
      activeScope = btn.getAttribute("data-scope") || "all";
      document.querySelectorAll("#scope-pills button").forEach(function (b) {
        b.classList.remove("pill-active");
      });
      btn.classList.add("pill-active");
      loadComplaints();
    });
  });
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
    const lang = i18n.getLang();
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

      const hotspotMarker = L.marker([avgLat, avgLng], {
        icon: L.divIcon({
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

  window.renderHotspots = renderHotspots;
})();
