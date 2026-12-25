(function () {
  "use strict";

  const i18n = window.PatchgooseI18n;
  const mapAdapter = window.PatchgooseMap;

  const CATEGORY_ICONS = {
    potholes: "construction",
    garbage: "delete",
    water_leaks: "water_drop",
    broken_streetlights: "lightbulb",
    drainage: "waves",
    other: "report_problem",
  };

  const STATUS_STEPS = ["Open", "Assigned", "Awaiting verification", "Closed"];

  let publicConfig = {
    google_maps_api_key: "",
    default_lat: 18.5204,
    default_lng: 73.8567,
  };
  let currentUser = null;
  let allComplaints = [];
  let activeStatus = "";
  let activeScope = "all"; // "all" | "mine"
  let activeSort = "newest";
  let activeSearch = "";
  let activeHashtag = "";
  let activeDetailId = null;
  let pendingDupId = null;
  let ignoreDuplicateOnce = false;
  let userGps = null; // { lat, lng, accuracy_m }
  let cityNotice = null;
  let notifications = [];

  let cameraStream = null;
  let capturedPhotoBlob = null;

  function msIcon(name, extraClass) {
    const span = document.createElement("span");
    span.className = "material-symbols-rounded" + (extraClass ? " " + extraClass : "");
    span.textContent = name;
    return span;
  }

  function unwrapData(payload) {
    if (payload && typeof payload === "object" && Object.prototype.hasOwnProperty.call(payload, "data")) {
      return payload.data;
    }
    return payload;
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

  function getHonkedSet() {
    try {
      const raw = JSON.parse(localStorage.getItem("patchgoose_honked_ids") || "[]");
      return new Set(Array.isArray(raw) ? raw : []);
    } catch (_e) {
      return new Set();
    }
  }

  function saveHonkedSet(set) {
    try {
      localStorage.setItem("patchgoose_honked_ids", JSON.stringify(Array.from(set)));
    } catch (_e) {
      // Ignore storage failures
    }
  }

  function haversineMeters(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function formatDistance(meters) {
    if (!Number.isFinite(meters)) return "";
    if (meters < 1000) return Math.round(meters) + " m away";
    return (meters / 1000).toFixed(1) + " km away";
  }

  function formatRelativeTime(iso) {
    if (!iso) return "";
    const ts = Date.parse(iso);
    if (Number.isNaN(ts)) return "";
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return "Just now";
    if (diffSec < 3600) return Math.floor(diffSec / 60) + "m ago";
    if (diffSec < 86400) return Math.floor(diffSec / 3600) + "h ago";
    return Math.floor(diffSec / 86400) + "d ago";
  }

  function showToast(message, type) {
    const container = document.getElementById("toast-container");
    if (!container) return;
    const toast = document.createElement("div");
    toast.className = "toast" + (type ? " toast-" + type : "");
    const iconName = type === "error" ? "error" : type === "success" ? "check_circle" : "info";
    toast.appendChild(msIcon(iconName, "ms-18"));
    const span = document.createElement("span");
    span.textContent = message;
    toast.appendChild(span);
    container.appendChild(toast);
    setTimeout(function () {
      toast.remove();
    }, 3400);
  }

  function showNotice(el, message, type) {
    if (!el) return;
    el.textContent = message;
    el.className = "notice" + (type ? " notice-" + type : "");
    el.hidden = false;
  }

  function hideNotice(el) {
    if (!el) return;
    el.hidden = true;
    el.textContent = "";
  }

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

  function statusBadgeClass(status) {
    if (status === "Closed") return "badge-success";
    if (status === "Awaiting verification") return "badge-accent";
    return "";
  }

  function renderSkeletons() {
    const stream = document.getElementById("feed-stream");
    if (!stream) return;
    stream.textContent = "";
    for (let i = 0; i < 3; i++) {
      const card = document.createElement("div");
      card.className = "skeleton-card";

      const header = document.createElement("div");
      header.className = "skeleton-header";

      const avatar = document.createElement("div");
      avatar.className = "skeleton-shimmer skeleton-avatar";

      const linesWrap = document.createElement("div");
      linesWrap.style.flex = "1";
      linesWrap.style.display = "flex";
      linesWrap.style.flexDirection = "column";
      linesWrap.style.gap = "6px";

      const l1 = document.createElement("div");
      l1.className = "skeleton-shimmer";
      l1.style.height = "12px";
      l1.style.width = "45%";

      const l2 = document.createElement("div");
      l2.className = "skeleton-shimmer";
      l2.style.height = "10px";
      l2.style.width = "30%";

      linesWrap.appendChild(l1);
      linesWrap.appendChild(l2);
      header.appendChild(avatar);
      header.appendChild(linesWrap);

      const media = document.createElement("div");
      media.className = "skeleton-shimmer skeleton-media";

      const bodyLine1 = document.createElement("div");
      bodyLine1.className = "skeleton-shimmer skeleton-line";
      bodyLine1.style.width = "75%";

      const bodyLine2 = document.createElement("div");
      bodyLine2.className = "skeleton-shimmer skeleton-line";
      bodyLine2.style.width = "52%";

      card.appendChild(header);
      card.appendChild(media);
      card.appendChild(bodyLine1);
      card.appendChild(bodyLine2);
      stream.appendChild(card);
    }
  }

  function appendTextWithHashtags(parent, text) {
    const str = String(text || "");
    const parts = str.split(/(#[a-zA-Z0-9_]+)/g);
    parts.forEach(function (part) {
      if (/^#[a-zA-Z0-9_]+$/.test(part)) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "hashtag-link";
        btn.textContent = part;
        btn.addEventListener("click", function () {
          setHashtagFilter(part);
        });
        parent.appendChild(btn);
      } else if (part) {
        parent.appendChild(document.createTextNode(part));
      }
    });
  }

  function setHashtagFilter(tag) {
    activeHashtag = tag ? tag.toLowerCase() : "";
    const pill = document.getElementById("active-hashtag-pill");
    const txt = document.getElementById("active-hashtag-text");
    if (pill && txt) {
      pill.hidden = !activeHashtag;
      txt.textContent = activeHashtag;
    }
    renderFeed();
  }

  function buildStepper(status) {
    const wrap = document.createElement("div");
    wrap.className = "stepper-4";
    const idx = STATUS_STEPS.indexOf(status);
    const currentIdx = idx === -1 ? 0 : idx;

    STATUS_STEPS.forEach(function (step, i) {
      const col = document.createElement("div");
      col.className = "stepper-step";
      if (i < currentIdx || (status === "Closed" && i === 3)) {
        col.classList.add("is-done");
      } else if (i === currentIdx) {
        col.classList.add("is-current");
      }
      const bar = document.createElement("div");
      bar.className = "stepper-bar";
      const label = document.createElement("span");
      label.className = "stepper-label";
      label.textContent = i18n.statusLabel(step);
      col.appendChild(bar);
      col.appendChild(label);
      wrap.appendChild(col);
    });
    return wrap;
  }

  function buildGovCallout(c) {
    const note = (c.gov_note || c.progress_note || "").trim();
    const dept = c.department_name || "";
    const assignee = c.assignee || "";
    if (!note && !dept && !assignee) return null;

    const box = document.createElement("div");
    box.className = "gov-callout";
    box.appendChild(msIcon("account_balance"));

    const copy = document.createElement("div");
    copy.style.flex = "1";
    const heading = document.createElement("strong");
    heading.style.display = "block";
    heading.style.fontSize = "12px";
    heading.textContent = dept
      ? dept + (assignee ? " · " + assignee : "")
      : assignee
      ? "Assigned: " + assignee
      : "Municipal Update";
    copy.appendChild(heading);

    if (note) {
      const body = document.createElement("span");
      body.textContent = note;
      copy.appendChild(body);
    }
    box.appendChild(copy);
    return box;
  }

  function createBeforeAfterMedia(c) {
    const wrap = document.createElement("div");
    wrap.className = "feed-media-wrap";

    const hasBefore = Boolean(c.before_photo);
    const hasAfter = Boolean(c.after_photo);

    if (hasBefore || hasAfter) {
      const img = document.createElement("img");
      let showingAfter = !hasBefore && hasAfter;
      img.src = showingAfter ? c.after_photo : c.before_photo;
      img.alt = c.title || i18n.categoryLabel(c.category);
      img.loading = "lazy";
      wrap.appendChild(img);

      const tag = document.createElement("span");
      tag.className = "feed-media-tag";
      tag.textContent = showingAfter ? i18n.t("after_photo") : i18n.t("before_photo");
      wrap.appendChild(tag);

      if (hasBefore && hasAfter) {
        const toggle = document.createElement("div");
        toggle.className = "ba-toggle";

        const beforeBtn = document.createElement("button");
        beforeBtn.type = "button";
        beforeBtn.className = "ba-toggle-btn is-active";
        beforeBtn.textContent = "Before";

        const afterBtn = document.createElement("button");
        afterBtn.type = "button";
        afterBtn.className = "ba-toggle-btn";
        afterBtn.textContent = "After";

        beforeBtn.addEventListener("click", function () {
          img.src = c.before_photo;
          tag.textContent = i18n.t("before_photo");
          beforeBtn.classList.add("is-active");
          afterBtn.classList.remove("is-active");
        });
        afterBtn.addEventListener("click", function () {
          img.src = c.after_photo;
          tag.textContent = i18n.t("after_photo");
          afterBtn.classList.add("is-active");
          beforeBtn.classList.remove("is-active");
        });

        toggle.appendChild(beforeBtn);
        toggle.appendChild(afterBtn);
        wrap.appendChild(toggle);
      }
      return wrap;
    }

    if (c.before_video) {
      const video = document.createElement("video");
      video.src = c.before_video;
      video.controls = true;
      video.playsInline = true;
      wrap.appendChild(video);
      return wrap;
    }

    const placeholder = document.createElement("div");
    placeholder.className = "feed-media-placeholder";
    const icon = msIcon(CATEGORY_ICONS[c.category] || "report_problem");
    icon.style.fontSize = "40px";
    placeholder.appendChild(icon);
    const lbl = document.createElement("span");
    lbl.textContent = i18n.categoryLabel(c.category);
    placeholder.appendChild(lbl);
    wrap.appendChild(placeholder);
    return wrap;
  }

  function getFilteredComplaints() {
    let items = allComplaints.slice();

    if (activeSearch.trim()) {
      const q = activeSearch.trim().toLowerCase();
      items = items.filter(function (c) {
        return (
          String(c.title || "").toLowerCase().includes(q) ||
          String(c.description || "").toLowerCase().includes(q) ||
          String(c.address_text || "").toLowerCase().includes(q) ||
          ("#" + c.id).includes(q)
        );
      });
    }

    if (activeHashtag) {
      items = items.filter(function (c) {
        const hay = (String(c.title || "") + " " + String(c.description || "")).toLowerCase();
        return hay.includes(activeHashtag);
      });
    }

    return items;
  }

  function renderFeed() {
    const stream = document.getElementById("feed-stream");
    if (!stream) return;
    stream.textContent = "";

    const items = getFilteredComplaints();
    if (items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "card";
      empty.style.textAlign = "center";
      empty.style.padding = "28px 16px";
      const p = document.createElement("p");
      p.className = "muted";
      p.style.margin = "0 0 12px";
      p.textContent = i18n.t("empty_complaints");
      empty.appendChild(p);
      if (activeHashtag) {
        const clearBtn = document.createElement("button");
        clearBtn.type = "button";
        clearBtn.className = "btn btn-sm";
        clearBtn.textContent = "Clear " + activeHashtag;
        clearBtn.addEventListener("click", function () {
          setHashtagFilter("");
        });
        empty.appendChild(clearBtn);
      }
      stream.appendChild(empty);
      return;
    }

    const honkedSet = getHonkedSet();

    items.forEach(function (c) {
      const card = document.createElement("article");
      card.className = "feed-card";

      // 1. Header
      const header = document.createElement("div");
      header.className = "feed-card-header";

      const author = document.createElement("div");
      author.className = "feed-card-author";

      const avatar = document.createElement("div");
      avatar.className = "feed-cat-avatar";
      avatar.appendChild(msIcon(CATEGORY_ICONS[c.category] || "report_problem"));

      const meta = document.createElement("div");
      meta.className = "feed-card-meta";

      const catLine = document.createElement("div");
      catLine.className = "feed-card-catline";
      const catText = document.createElement("span");
      catText.textContent = i18n.categoryLabel(c.category);
      const idSpan = document.createElement("span");
      idSpan.className = "muted mono";
      idSpan.style.fontSize = "12px";
      idSpan.textContent = "#" + c.id;
      catLine.appendChild(catText);
      catLine.appendChild(idSpan);

      const subLine = document.createElement("div");
      subLine.className = "feed-card-subline";
      const timeSpan = document.createElement("span");
      timeSpan.textContent = formatRelativeTime(c.created_at);
      subLine.appendChild(timeSpan);
      if (userGps && Number.isFinite(c.lat) && Number.isFinite(c.lng)) {
        const dist = haversineMeters(userGps.lat, userGps.lng, c.lat, c.lng);
        const distSpan = document.createElement("span");
        distSpan.textContent = "· " + formatDistance(dist);
        subLine.appendChild(distSpan);
      }

      meta.appendChild(catLine);
      meta.appendChild(subLine);
      author.appendChild(avatar);
      author.appendChild(meta);

      const statusBadge = document.createElement("span");
      statusBadge.className = ("badge " + statusBadgeClass(c.status)).trim();
      statusBadge.textContent = i18n.statusLabel(c.status);

      header.appendChild(author);
      header.appendChild(statusBadge);
      card.appendChild(header);

      // 2. Photo on top (with Before/After toggle when available)
      card.appendChild(createBeforeAfterMedia(c));

      // 3. Action Row: Optimistic Honk + 1-Tap Share (WhatsApp / Copy Link) + Verify/Details
      const actionRow = document.createElement("div");
      actionRow.className = "feed-action-row";

      const leftActions = document.createElement("div");
      leftActions.className = "feed-actions-left";

      const honkBtn = document.createElement("button");
      honkBtn.type = "button";
      honkBtn.className = "honk-pill" + (honkedSet.has(c.id) ? " is-honked" : "");
      honkBtn.appendChild(msIcon("campaign", "ms-18"));
      const honkText = document.createElement("span");
      honkText.textContent = "Honk · " + (c.honk_level ?? c.supporters ?? 0);
      honkBtn.appendChild(honkText);
      honkBtn.addEventListener("click", function () {
        handleOptimisticHonk(c, honkBtn, honkText);
      });

      const waBtn = document.createElement("button");
      waBtn.type = "button";
      waBtn.className = "share-pill share-pill-wa";
      waBtn.appendChild(msIcon("share", "ms-18"));
      const waSpan = document.createElement("span");
      waSpan.textContent = "WhatsApp";
      waBtn.appendChild(waSpan);
      waBtn.addEventListener("click", function () {
        if (typeof window.openWhatsAppForward === "function") {
          window.openWhatsAppForward(c, i18n.getLanguage());
        }
      });

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "share-pill";
      copyBtn.appendChild(msIcon("link", "ms-18"));
      const copySpan = document.createElement("span");
      copySpan.textContent = "Copy";
      copyBtn.appendChild(copySpan);
      copyBtn.addEventListener("click", function () {
        copyComplaintLink(c.id);
      });

      leftActions.appendChild(honkBtn);
      leftActions.appendChild(waBtn);
      leftActions.appendChild(copyBtn);

      const detailBtn = document.createElement("button");
      detailBtn.type = "button";
      detailBtn.className = "btn btn-sm";
      detailBtn.style.minHeight = "32px";
      detailBtn.style.padding = "5px 12px";
      detailBtn.style.fontSize = "12px";
      detailBtn.appendChild(
        msIcon(c.status === "Awaiting verification" ? "verified" : "open_in_full", "ms-18")
      );
      const detailSpan = document.createElement("span");
      detailSpan.textContent =
        c.status === "Awaiting verification" ? i18n.t("verify_details_btn") : i18n.t("details_btn");
      detailBtn.appendChild(detailSpan);
      detailBtn.addEventListener("click", function () {
        openDetailModal(c.id);
      });

      actionRow.appendChild(leftActions);
      actionRow.appendChild(detailBtn);
      card.appendChild(actionRow);

      // 4. Card Body: Title, Description + clickable #hashtags, Location, 4-step progress, Gov callout
      const body = document.createElement("div");
      body.className = "feed-card-body";

      if (c.title) {
        const title = document.createElement("h3");
        title.className = "feed-card-title";
        appendTextWithHashtags(title, c.title);
        body.appendChild(title);
      }

      const desc = document.createElement("p");
      desc.className = "feed-card-desc";
      appendTextWithHashtags(desc, c.description);
      body.appendChild(desc);

      const locRow = document.createElement("div");
      locRow.className = "feed-loc-row";
      locRow.appendChild(msIcon("location_on"));
      const locText = document.createElement("span");
      locText.textContent =
        c.address_text || Number(c.lat).toFixed(4) + ", " + Number(c.lng).toFixed(4);
      locRow.appendChild(locText);
      body.appendChild(locRow);

      body.appendChild(buildStepper(c.status));

      const govCallout = buildGovCallout(c);
      if (govCallout) {
        body.appendChild(govCallout);
      }

      card.appendChild(body);
      stream.appendChild(card);
    });
  }

  function renderTopHonked() {
    const list = document.getElementById("top-honked-list");
    if (!list) return;
    list.textContent = "";

    const top = allComplaints
      .slice()
      .sort(function (a, b) {
        return (b.honk_level || 0) - (a.honk_level || 0);
      })
      .slice(0, 4);

    if (top.length === 0) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.style.fontSize = "12px";
      empty.style.margin = "0";
      empty.textContent = "No active reports yet.";
      list.appendChild(empty);
      return;
    }

    top.forEach(function (c) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "top-honked-item";

      const textWrap = document.createElement("div");
      textWrap.className = "top-honked-text";

      const t = document.createElement("div");
      t.className = "top-honked-title";
      t.textContent = c.title || c.description;

      const s = document.createElement("div");
      s.className = "top-honked-sub";
      s.textContent = i18n.categoryLabel(c.category) + " · #" + c.id;

      textWrap.appendChild(t);
      textWrap.appendChild(s);

      const score = document.createElement("span");
      score.className = "top-honked-score";
      score.appendChild(msIcon("campaign", "ms-18"));
      const num = document.createElement("span");
      num.textContent = String(c.honk_level ?? 0);
      score.appendChild(num);

      btn.appendChild(textWrap);
      btn.appendChild(score);
      btn.addEventListener("click", function () {
        openDetailModal(c.id);
      });
      list.appendChild(btn);
    });
  }

  async function handleOptimisticHonk(c, btn, labelSpan) {
    if (c.status === "Closed") {
      showToast("Closed complaints cannot be honked.", "error");
      return;
    }
    const honkedSet = getHonkedSet();
    const prevHonk = c.honk_level ?? c.supporters ?? 0;
    const alreadyLocal = honkedSet.has(c.id);

    if (!alreadyLocal) {
      btn.classList.add("is-honked", "honk-pulse");
      labelSpan.textContent = "Honk · " + (prevHonk + 1);
      setTimeout(function () {
        btn.classList.remove("honk-pulse");
      }, 300);
    }

    try {
      const res = await fetch("/api/complaints/" + c.id + "/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ browser_id: getBrowserId() }),
      });
      const raw = await res.json();
      if (!res.ok) {
        if (!alreadyLocal) {
          btn.classList.remove("is-honked");
          labelSpan.textContent = "Honk · " + prevHonk;
        }
        showToast(i18n.translateError(raw), "error");
        return;
      }
      const data = unwrapData(raw) || {};

      honkedSet.add(c.id);
      saveHonkedSet(honkedSet);
      btn.classList.add("is-honked");

      if (data.complaint) {
        c.supporters = data.complaint.supporters;
        c.honk_level = data.complaint.honk_level;
        c.honk_breakdown = data.complaint.honk_breakdown;
        labelSpan.textContent = "Honk · " + (c.honk_level ?? c.supporters ?? 0);
      }
      showToast(
        data.added ? i18n.t("support_added", { id: c.id }) : i18n.t("support_already", { id: c.id }),
        data.added ? "success" : "info"
      );
      renderTopHonked();
    } catch (err) {
      if (!alreadyLocal) {
        btn.classList.remove("is-honked");
        labelSpan.textContent = "Honk · " + prevHonk;
      }
      showToast(i18n.t("err_network", { reason: err.message }), "error");
    }
  }

  function copyComplaintLink(id) {
    const url = window.location.origin + "/?complaint=" + id;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(
        function () {
          showToast("Link copied to clipboard", "success");
        },
        function () {
          fallbackCopy(url);
        }
      );
    } else {
      fallbackCopy(url);
    }
  }

  function fallbackCopy(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
      showToast("Link copied to clipboard", "success");
    } catch (_e) {
      showToast("Could not copy link", "error");
    }
    ta.remove();
  }

  async function loadCityNotice() {
    try {
      const res = await fetch("/api/city-notice");
      if (!res.ok) return;
      const payload = await res.json();
      const notice = payload && payload.data !== undefined ? payload.data : payload;
      if (notice && notice.is_active !== false && (notice.message || notice.title || notice.notice)) {
        cityNotice = {
          title: notice.title || "Municipal Notice",
          message: notice.message || notice.notice || "",
        };
        const banner = document.getElementById("city-notice-banner");
        const titleEl = document.getElementById("city-notice-title");
        const bodyEl = document.getElementById("city-notice-body");
        if (banner && titleEl && bodyEl && cityNotice.message) {
          titleEl.textContent = cityNotice.title;
          bodyEl.textContent = cityNotice.message;
          banner.hidden = false;
        }
      }
    } catch (_e) {
      // Optional endpoint; ignore if unavailable
    }
  }

  async function loadComplaints() {
    const params = new URLSearchParams();
    if (activeStatus) params.set("status", activeStatus);
    if (activeScope === "mine" && currentUser) params.set("mine", "true");
    params.set("sort", activeSort);

    try {
      const res = await fetch("/api/complaints?" + params.toString());
      const raw = await res.json();
      if (!res.ok) {
        showToast(i18n.translateError(raw), "error");
        return;
      }
      const data = unwrapData(raw);
      allComplaints = Array.isArray(data) ? data : [];
      renderFeed();
      renderTopHonked();
      mapAdapter.renderMarkers(allComplaints, openDetailModal);
    } catch (err) {
      showToast(i18n.t("err_network", { reason: err.message }), "error");
    }
  }

  /* ------------------------------------------------------------------------
     Alerts Drawer & Notifications
     ------------------------------------------------------------------------ */
  function updateAlertBadges() {
    const unread = notifications.filter(function (n) {
      return !n.is_read;
    }).length;
    const railBadge = document.getElementById("rail-alert-badge");
    const mobDot = document.getElementById("mob-alert-dot");
    if (railBadge) {
      railBadge.textContent = String(unread);
      railBadge.hidden = unread === 0;
    }
    if (mobDot) {
      mobDot.hidden = unread === 0;
    }
  }

  async function loadNotifications() {
    if (!currentUser) {
      notifications = [];
      updateAlertBadges();
      return;
    }
    try {
      const res = await fetch("/api/notifications");
      if (!res.ok) return;
      const data = unwrapData(await res.json());
      notifications = Array.isArray(data) ? data : [];
      updateAlertBadges();
    } catch (_e) {
      // Ignore
    }
  }

  function renderAlertsDrawer() {
    const body = document.getElementById("alerts-drawer-body");
    if (!body) return;
    body.textContent = "";

    if (cityNotice && cityNotice.message) {
      const noticeCard = document.createElement("div");
      noticeCard.className = "city-notice-banner";
      noticeCard.appendChild(msIcon("campaign", "ms-20 ms-filled"));
      const txt = document.createElement("div");
      const strong = document.createElement("strong");
      strong.style.display = "block";
      strong.textContent = cityNotice.title;
      const span = document.createElement("span");
      span.textContent = cityNotice.message;
      txt.appendChild(strong);
      txt.appendChild(span);
      noticeCard.appendChild(txt);
      body.appendChild(noticeCard);
    }

    if (!currentUser) {
      const prompt = document.createElement("div");
      prompt.className = "alert-item";
      const p = document.createElement("p");
      p.style.margin = "0 0 8px";
      p.textContent = "Sign in to receive status updates when your reports are assigned or repaired.";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-primary btn-sm";
      btn.textContent = i18n.t("sign_in");
      btn.addEventListener("click", function () {
        closeAlertsDrawer();
        openAuthModal();
      });
      prompt.appendChild(p);
      prompt.appendChild(btn);
      body.appendChild(prompt);
      return;
    }

    if (notifications.length === 0) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = i18n.t("no_notifications");
      body.appendChild(empty);
      return;
    }

    notifications.forEach(function (n) {
      const item = document.createElement("div");
      item.className = "alert-item" + (n.is_read ? "" : " is-unread");
      const msg = document.createElement("div");
      msg.textContent = n.message;
      const meta = document.createElement("div");
      meta.className = "muted mono";
      meta.style.fontSize = "11px";
      meta.textContent = formatRelativeTime(n.created_at);
      item.appendChild(msg);
      item.appendChild(meta);
      body.appendChild(item);
    });
  }

  function openAlertsDrawer() {
    renderAlertsDrawer();
    document.getElementById("alerts-drawer-backdrop").hidden = false;
  }

  function closeAlertsDrawer() {
    document.getElementById("alerts-drawer-backdrop").hidden = true;
  }

  /* ------------------------------------------------------------------------
     Focused Report Modal (Auto-GPS = 0m, AI Write, Live Camera, Picker Map)
     ------------------------------------------------------------------------ */
  function updateGpsBadge() {
    const badge = document.getElementById("gps-distance-badge");
    const text = document.getElementById("gps-distance-text");
    const lat = Number(document.getElementById("rep-lat").value);
    const lng = Number(document.getElementById("rep-lng").value);
    if (!badge || !text) return;

    if (!userGps) {
      badge.classList.remove("is-warn");
      text.textContent = "Tap Re-center GPS for 0 m pin";
      return;
    }

    if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
      badge.classList.remove("is-warn");
      text.textContent = "GPS ready";
      return;
    }

    const dist = haversineMeters(userGps.lat, userGps.lng, lat, lng);
    if (dist <= 5) {
      badge.classList.remove("is-warn");
      text.textContent = "0 m from you — Exact GPS pin";
    } else if (dist <= 200) {
      badge.classList.remove("is-warn");
      text.textContent = Math.round(dist) + " m from GPS (within 200 m limit)";
    } else {
      badge.classList.add("is-warn");
      text.textContent = Math.round(dist) + " m away — Move pin within 200 m";
    }
  }

  function setPickerCoords(lat, lng, address) {
    document.getElementById("rep-lat").value = Number(lat).toFixed(6);
    document.getElementById("rep-lng").value = Number(lng).toFixed(6);
    if (address) {
      document.getElementById("rep-address").value = address;
    }
    updateGpsBadge();
  }

  function acquireAutoGps(showFailureToast) {
    const text = document.getElementById("gps-distance-text");
    if (!navigator.geolocation) {
      if (text) text.textContent = "GPS unavailable — pick on map";
      return;
    }
    if (text) text.textContent = "Acquiring GPS (0 m)...";
    navigator.geolocation.getCurrentPosition(
      function (pos) {
        userGps = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy_m: pos.coords.accuracy,
        };
        mapAdapter.setPickerPin(userGps.lat, userGps.lng, function (lat, lng, addr) {
          setPickerCoords(lat, lng, addr);
        });
        setPickerCoords(userGps.lat, userGps.lng);
      },
      function (err) {
        if (text) text.textContent = "GPS unavailable — pick on map";
        if (showFailureToast) {
          showToast(i18n.t("val_geo_failed", { reason: err.message }), "error");
        }
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 10000 }
    );
  }

  function runAiWrite() {
    const category = document.getElementById("rep-category").value;
    const severity = Number(document.getElementById("rep-severity").value || 3);
    const addr = (document.getElementById("rep-address").value || "").trim();
    const locSnippet = addr ? " near " + addr.split(",")[0] : " at this street location";

    const templates = {
      potholes: {
        title: "Deep road pothole causing traffic hazard" + locSnippet,
        desc:
          "Large pothole on the carriageway" +
          locSnippet +
          ". Two-wheelers and cars are forced to swerve abruptly, creating a safety risk especially after dark. Needs urgent patching and resurfacing. #pothole #roadsafety #civicfix",
      },
      garbage: {
        title: "Uncollected garbage pileup" + locSnippet,
        desc:
          "Overflowing solid waste and litter accumulating" +
          locSnippet +
          ". Foul odor and stray animals are creating unhygienic conditions for pedestrians and nearby residents. Requesting immediate sanitation clearance. #garbage #swachh #sanitation",
      },
      water_leaks: {
        title: "Continuous drinking water pipe leak" + locSnippet,
        desc:
          "Clean water leaking continuously from a damaged roadside pipeline" +
          locSnippet +
          ". Causing water wastage and slippery road surface. Needs urgent plumbing repair. #waterleak #waterwaste #municipal",
      },
      broken_streetlights: {
        title: "Non-functional streetlight leaving stretch dark" + locSnippet,
        desc:
          "Streetlight pole is completely out" +
          locSnippet +
          ", leaving the footpath and crossing dark after sunset. Poses a safety hazard for commuters and pedestrians. #streetlight #darkspot #safety",
      },
      drainage: {
        title: "Blocked stormwater drain overflowing" + locSnippet,
        desc:
          "Clogged roadside drainage chamber" +
          locSnippet +
          " causing stagnant water and foul smell on the road edge. Needs desilting and cover inspection. #drainage #waterlogging #civic",
      },
      other: {
        title: "Civic infrastructure issue needing attention" + locSnippet,
        desc:
          "Public infrastructure damage observed" +
          locSnippet +
          ". Impacting daily commuter safety and neighborhood upkeep. Requesting municipal inspection. #civicissue #neighborhood",
      },
    };

    const chosen = templates[category] || templates.other;
    const urgencyPrefix = severity >= 4 ? "[Urgent] " : "";
    document.getElementById("rep-title").value = (urgencyPrefix + chosen.title).slice(0, 140);
    document.getElementById("rep-description").value = chosen.desc;
    showToast("AI Write drafted title, description & #hashtags", "success");
  }

  function stopCameraStream() {
    if (cameraStream) {
      cameraStream.getTracks().forEach(function (t) {
        t.stop();
      });
      cameraStream = null;
    }
    const videoEl = document.getElementById("camera-stream-preview");
    if (videoEl) {
      videoEl.srcObject = null;
      videoEl.hidden = true;
    }
    document.getElementById("capture-photo-btn").hidden = true;
    document.getElementById("stop-camera-btn").hidden = true;
    document.getElementById("start-camera-btn").hidden = false;
  }

  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showToast("Camera API unavailable; use Upload / Mobile Cam.", "error");
      return;
    }
    try {
      cameraStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      const videoEl = document.getElementById("camera-stream-preview");
      videoEl.srcObject = cameraStream;
      videoEl.hidden = false;
      document.getElementById("start-camera-btn").hidden = true;
      document.getElementById("capture-photo-btn").hidden = false;
      document.getElementById("stop-camera-btn").hidden = false;
    } catch (err) {
      showToast("Camera access denied: " + err.message, "error");
    }
  }

  function capturePhoto() {
    const videoEl = document.getElementById("camera-stream-preview");
    if (!videoEl || !cameraStream) return;
    const canvas = document.createElement("canvas");
    canvas.width = videoEl.videoWidth || 1280;
    canvas.height = videoEl.videoHeight || 720;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      function (blob) {
        if (!blob) return;
        capturedPhotoBlob = blob;
        const imgPreview = document.getElementById("captured-photo-preview");
        imgPreview.src = URL.createObjectURL(blob);
        imgPreview.hidden = false;
        stopCameraStream();
        showToast(i18n.t("camera_capture_ready"), "success");
      },
      "image/jpeg",
      0.92
    );
  }

  function openReportModal(prefillLat, prefillLng) {
    const modal = document.getElementById("report-modal");
    hideNotice(document.getElementById("report-error"));
    document.getElementById("duplicate-box").hidden = true;
    modal.hidden = false;

    const initLat = prefillLat ?? (userGps ? userGps.lat : publicConfig.default_lat);
    const initLng = prefillLng ?? (userGps ? userGps.lng : publicConfig.default_lng);

    mapAdapter.initPickerMap(
      "picker-map",
      "place-search-input",
      {
        google_maps_api_key: publicConfig.google_maps_api_key,
        default_lat: initLat,
        default_lng: initLng,
      },
      function (lat, lng, addr) {
        setPickerCoords(lat, lng, addr);
      }
    );
    setPickerCoords(initLat, initLng);

    if (prefillLat == null && prefillLng == null) {
      acquireAutoGps(false);
    }
  }

  function closeReportModal() {
    stopCameraStream();
    document.getElementById("report-modal").hidden = true;
  }

  async function handleReportSubmit(ev) {
    ev.preventDefault();
    const errBox = document.getElementById("report-error");
    hideNotice(errBox);

    const category = document.getElementById("rep-category").value;
    const severity = document.getElementById("rep-severity").value;
    const title = document.getElementById("rep-title").value.trim();
    const description = document.getElementById("rep-description").value.trim();
    const lat = Number(document.getElementById("rep-lat").value);
    const lng = Number(document.getElementById("rep-lng").value);
    const address = document.getElementById("rep-address").value.trim();
    const confirmed = document.getElementById("rep-confirm-loc").checked;

    if (!description) {
      showNotice(errBox, i18n.t("val_description_required"), "error");
      return;
    }
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      showNotice(errBox, i18n.t("val_pick_location"), "error");
      return;
    }
    if (!confirmed) {
      showNotice(errBox, i18n.t("val_confirm_location"), "error");
      return;
    }

    const submitBtn = document.getElementById("submit-report-btn");
    submitBtn.disabled = true;

    try {
      if (!ignoreDuplicateOnce) {
        const dupRes = await fetch(
          "/api/complaints/nearby-duplicate?category=" +
            encodeURIComponent(category) +
            "&lat=" +
            encodeURIComponent(lat) +
            "&lng=" +
            encodeURIComponent(lng)
        );
        const dupRaw = await dupRes.json();
        const dupData = unwrapData(dupRaw);
        if (dupRes.ok && dupData && dupData.duplicate) {
          pendingDupId = dupData.duplicate.id;
          document.getElementById("duplicate-text").textContent = i18n.t("duplicate_found", {
            category: i18n.categoryLabel(category),
            id: dupData.duplicate.id,
            distance: dupData.duplicate.distance_m,
            description: dupData.duplicate.description,
          });
          document.getElementById("duplicate-box").hidden = false;
          submitBtn.disabled = false;
          return;
        }
      }
      ignoreDuplicateOnce = false;

      const fd = new FormData();
      fd.append("category", category);
      fd.append("severity", severity);
      fd.append("title", title);
      fd.append("description", description);
      fd.append("lat", String(lat));
      fd.append("lng", String(lng));
      if (address) fd.append("address_text", address);
      fd.append("browser_id", getBrowserId());
      if (userGps) {
        fd.append("reporter_lat", String(userGps.lat));
        fd.append("reporter_lng", String(userGps.lng));
      }

      const fileInput = document.getElementById("rep-photo");
      if (capturedPhotoBlob) {
        fd.append("photo", capturedPhotoBlob, "live-camera.jpg");
        fd.append("capture_source", "live_camera");
      } else if (fileInput.files && fileInput.files[0]) {
        fd.append("photo", fileInput.files[0]);
      }

      const res = await fetch("/api/complaints", {
        method: "POST",
        body: fd,
      });
      const raw = await res.json();
      if (!res.ok) {
        const msg = i18n.translateError(raw);
        if (
          raw &&
          ["camera_required", "invalid_image", "security_blocked_input"].includes(raw.error_code)
        ) {
          showSecurityAlert(msg);
        } else {
          showNotice(errBox, msg, "error");
        }
        submitBtn.disabled = false;
        return;
      }
      const data = unwrapData(raw) || {};

      document.getElementById("report-form").reset();
      capturedPhotoBlob = null;
      document.getElementById("captured-photo-preview").hidden = true;
      closeReportModal();
      showToast(i18n.t("complaint_submitted", { id: data.id }), "success");
      await loadComplaints();
    } catch (err) {
      showNotice(errBox, i18n.t("err_network", { reason: err.message }), "error");
    } finally {
      submitBtn.disabled = false;
    }
  }

  /* ------------------------------------------------------------------------
     Detail / On-Site Verify Modal
     ------------------------------------------------------------------------ */
  async function openDetailModal(id) {
    activeDetailId = id;
    const modal = document.getElementById("detail-modal");
    const titleEl = document.getElementById("detail-title");
    const bodyEl = document.getElementById("detail-body");
    bodyEl.textContent = "Loading...";
    modal.hidden = false;

    try {
      const res = await fetch("/api/complaints/" + id);
      const raw = await res.json();
      if (!res.ok) {
        bodyEl.textContent = i18n.translateError(raw);
        return;
      }
      const c = unwrapData(raw);

      titleEl.textContent = "#" + c.id + " · " + i18n.categoryLabel(c.category);
      bodyEl.textContent = "";

      // Media with Before/After toggle
      bodyEl.appendChild(createBeforeAfterMedia(c));

      const stack = document.createElement("div");
      stack.className = "form-stack";
      stack.style.marginTop = "14px";

      if (c.title) {
        const h3 = document.createElement("h3");
        h3.style.margin = "0";
        h3.textContent = c.title;
        stack.appendChild(h3);
      }

      const desc = document.createElement("p");
      desc.style.margin = "0";
      desc.textContent = c.description;
      stack.appendChild(desc);

      stack.appendChild(buildStepper(c.status));

      const gov = buildGovCallout(c);
      if (gov) stack.appendChild(gov);

      if (c.honk_breakdown) {
        const hb = document.createElement("div");
        hb.className = "muted mono";
        hb.style.fontSize = "12px";
        hb.textContent = i18n.t("honk_breakdown_fmt", {
          total: c.honk_breakdown.total,
          sev: c.honk_breakdown.severity_points,
          sup: c.honk_breakdown.supporter_points,
          reo: c.honk_breakdown.reopen_points,
          days: c.honk_breakdown.days_open,
        });
        stack.appendChild(hb);
      }

      // Directions
      const dirRow = document.createElement("div");
      dirRow.style.display = "flex";
      dirRow.style.gap = "8px";
      dirRow.style.flexWrap = "wrap";
      ["driving", "walking", "bicycling"].forEach(function (mode) {
        const a = document.createElement("a");
        a.href = mapAdapter.getDirectionsUrl(c.lat, c.lng, mode);
        a.className = "btn btn-sm";
        a.appendChild(msIcon("directions", "ms-18"));
        const span = document.createElement("span");
        span.textContent = mode.charAt(0).toUpperCase() + mode.slice(1);
        a.appendChild(span);
        dirRow.appendChild(a);
      });
      stack.appendChild(dirRow);

      // On-Site Verification (when Awaiting verification)
      if (c.status === "Awaiting verification") {
        const vBox = document.createElement("div");
        vBox.className = "card";
        vBox.style.background = "var(--bg-base)";

        const vTitle = document.createElement("strong");
        vTitle.textContent = i18n.t("verify_box_title");
        const vHint = document.createElement("p");
        vHint.className = "muted";
        vHint.style.fontSize = "13px";
        vHint.style.margin = "4px 0 10px";
        vHint.textContent = i18n.t("verify_box_hint");

        const vNotice = document.createElement("div");
        vNotice.className = "notice";
        vNotice.hidden = true;

        const qrInput = document.createElement("input");
        qrInput.type = "text";
        qrInput.placeholder = i18n.t("qr_token_placeholder");
        qrInput.style.marginBottom = "8px";

        const evInput = document.createElement("input");
        evInput.type = "file";
        evInput.accept = "image/jpeg,image/png";
        evInput.capture = "environment";
        evInput.style.marginBottom = "10px";

        const btnRow = document.createElement("div");
        btnRow.style.display = "flex";
        btnRow.style.gap = "8px";
        btnRow.style.flexWrap = "wrap";

        const fixedBtn = document.createElement("button");
        fixedBtn.type = "button";
        fixedBtn.className = "btn btn-success btn-sm";
        fixedBtn.appendChild(msIcon("check_circle", "ms-18"));
        const fixedSpan = document.createElement("span");
        fixedSpan.textContent = i18n.t("fixed");
        fixedBtn.appendChild(fixedSpan);

        const brokenBtn = document.createElement("button");
        brokenBtn.type = "button";
        brokenBtn.className = "btn btn-error btn-sm";
        brokenBtn.appendChild(msIcon("cancel", "ms-18"));
        const brokenSpan = document.createElement("span");
        brokenSpan.textContent = i18n.t("still_broken");
        brokenBtn.appendChild(brokenSpan);

        async function submitVerify(verdict) {
          if (!navigator.geolocation) {
            showNotice(vNotice, i18n.t("val_geo_unsupported"), "error");
            return;
          }
          showNotice(vNotice, i18n.t("checking_location"), "");
          navigator.geolocation.getCurrentPosition(
            async function (pos) {
              const fd = new FormData();
              fd.append("verdict", verdict);
              fd.append("lat", String(pos.coords.latitude));
              fd.append("lng", String(pos.coords.longitude));
              fd.append("accuracy_m", String(pos.coords.accuracy));
              fd.append("client_timestamp", new Date().toISOString());
              fd.append("browser_id", getBrowserId());
              if (qrInput.value.trim()) fd.append("qr_token", qrInput.value.trim());
              if (evInput.files && evInput.files[0]) fd.append("evidence_photo", evInput.files[0]);

              try {
                const vRes = await fetch("/api/complaints/" + c.id + "/verify", {
                  method: "POST",
                  body: fd,
                });
                const vData = await vRes.json();
                if (!vRes.ok) {
                  showNotice(vNotice, i18n.translateError(vData), "error");
                  return;
                }
                showToast("Verification recorded!", "success");
                await loadComplaints();
                openDetailModal(c.id);
              } catch (err) {
                showNotice(vNotice, i18n.t("err_network", { reason: err.message }), "error");
              }
            },
            function (err) {
              showNotice(vNotice, i18n.t("val_geo_failed", { reason: err.message }), "error");
            },
            { enableHighAccuracy: true, timeout: 8000 }
          );
        }

        fixedBtn.addEventListener("click", function () {
          submitVerify("fixed");
        });
        brokenBtn.addEventListener("click", function () {
          submitVerify("still_broken");
        });

        btnRow.appendChild(fixedBtn);
        btnRow.appendChild(brokenBtn);
        vBox.appendChild(vTitle);
        vBox.appendChild(vHint);
        vBox.appendChild(vNotice);
        vBox.appendChild(qrInput);
        vBox.appendChild(evInput);
        vBox.appendChild(btnRow);
        stack.appendChild(vBox);
      }

      // Timeline
      if (Array.isArray(c.events) && c.events.length > 0) {
        const tlTitle = document.createElement("strong");
        tlTitle.textContent = i18n.t("status_timeline");
        stack.appendChild(tlTitle);

        const ul = document.createElement("ul");
        ul.className = "timeline";
        c.events.forEach(function (evItem) {
          const li = document.createElement("li");
          li.textContent = evItem.action + (evItem.detail ? " — " + evItem.detail : "");
          ul.appendChild(li);
        });
        stack.appendChild(ul);
      }

      bodyEl.appendChild(stack);
    } catch (err) {
      bodyEl.textContent = i18n.t("err_network", { reason: err.message });
    }
  }

  function closeDetailModal() {
    activeDetailId = null;
    document.getElementById("detail-modal").hidden = true;
  }

  /* ------------------------------------------------------------------------
     Account / Auth Modal
     ------------------------------------------------------------------------ */
  function updateAuthUI() {
    const label = document.getElementById("rail-account-label");
    const loggedOut = document.getElementById("auth-logged-out-view");
    const loggedIn = document.getElementById("auth-logged-in-view");

    if (!currentUser) {
      if (label) label.textContent = "Sign In / Register";
      if (loggedOut) loggedOut.hidden = false;
      if (loggedIn) loggedIn.hidden = true;
      return;
    }

    const displayName = currentUser.full_name || currentUser.username;
    if (label) label.textContent = displayName;
    if (loggedOut) loggedOut.hidden = true;
    if (loggedIn) loggedIn.hidden = false;
    document.getElementById("citizen-welcome").textContent = displayName + " ";
    document.getElementById("citizen-role-badge").textContent = currentUser.role;
  }

  function openAuthModal() {
    hideNotice(document.getElementById("auth-error"));
    updateAuthUI();
    document.getElementById("auth-modal").hidden = false;
  }

  function closeAuthModal() {
    document.getElementById("auth-modal").hidden = true;
  }

  async function refreshSession() {
    try {
      const res = await fetch("/api/auth/me");
      if (res.ok) {
        const data = unwrapData(await res.json());
        currentUser = data && data.user !== undefined ? data.user : data;
      } else {
        currentUser = null;
      }
    } catch (_e) {
      currentUser = null;
    }
    updateAuthUI();
    await loadNotifications();
  }

  /* ------------------------------------------------------------------------
     Mobile Bottom Tabs
     ------------------------------------------------------------------------ */
  function setMobileTab(tabName) {
    const feedCol = document.getElementById("center-feed-col");
    const rightRail = document.getElementById("right-sticky-rail");
    document.querySelectorAll(".mobile-tab-btn[data-mob-tab]").forEach(function (btn) {
      btn.classList.toggle("is-active", btn.getAttribute("data-mob-tab") === tabName);
    });

    if (tabName === "map") {
      feedCol.classList.add("is-hidden-mobile");
      rightRail.classList.add("is-mobile-map-active");
      setTimeout(function () {
        mapAdapter.invalidateSize();
      }, 60);
    } else {
      feedCol.classList.remove("is-hidden-mobile");
      rightRail.classList.remove("is-mobile-map-active");
    }
  }

  function bindEvents() {
    // Language selectors
    const mobLang = document.getElementById("mobile-lang-select");
    const deskLang = document.getElementById("lang-select");
    if (mobLang && deskLang) {
      mobLang.addEventListener("change", function () {
        deskLang.value = mobLang.value;
        i18n.setLanguage(mobLang.value);
      });
      deskLang.addEventListener("change", function () {
        mobLang.value = deskLang.value;
      });
    }

    // Left Rail navigation
    document.getElementById("rail-report-btn").addEventListener("click", function () {
      openReportModal();
    });
    document.getElementById("rail-nav-feed").addEventListener("click", function () {
      activeScope = "all";
      document.getElementById("rail-nav-feed").classList.add("is-active");
      document.getElementById("rail-nav-mine").classList.remove("is-active");
      loadComplaints();
    });
    document.getElementById("rail-nav-mine").addEventListener("click", function () {
      if (!currentUser) {
        openAuthModal();
        showToast("Sign in to view your submitted reports.", "info");
        return;
      }
      activeScope = "mine";
      document.getElementById("rail-nav-mine").classList.add("is-active");
      document.getElementById("rail-nav-feed").classList.remove("is-active");
      loadComplaints();
    });
    document.getElementById("rail-nav-alerts").addEventListener("click", openAlertsDrawer);
    document.getElementById("rail-account-btn").addEventListener("click", openAuthModal);
    document.getElementById("mobile-account-btn").addEventListener("click", openAuthModal);

    // Mobile Bottom Tabs
    document.getElementById("mob-tab-feed").addEventListener("click", function () {
      setMobileTab("feed");
    });
    document.getElementById("mob-tab-map").addEventListener("click", function () {
      setMobileTab("map");
    });
    document.getElementById("mob-tab-report").addEventListener("click", function () {
      openReportModal();
    });
    document.getElementById("mob-tab-alerts").addEventListener("click", openAlertsDrawer);

    // Feed search, sort, status chips, hashtag clear
    document.getElementById("feed-search-input").addEventListener("input", function (ev) {
      activeSearch = ev.target.value || "";
      renderFeed();
    });
    document.getElementById("feed-sort-select").addEventListener("change", function (ev) {
      activeSort = ev.target.value;
      loadComplaints();
    });
    document.querySelectorAll("#status-filters .feed-chip").forEach(function (chip) {
      chip.addEventListener("click", function () {
        document.querySelectorAll("#status-filters .feed-chip").forEach(function (c) {
          c.classList.remove("is-active");
        });
        chip.classList.add("is-active");
        activeStatus = chip.getAttribute("data-status") || "";
        loadComplaints();
      });
    });
    document.getElementById("active-hashtag-pill").addEventListener("click", function () {
      setHashtagFilter("");
    });

    // Report modal controls
    document.getElementById("close-report-btn").addEventListener("click", closeReportModal);
    document.getElementById("use-my-loc-btn").addEventListener("click", function () {
      acquireAutoGps(true);
    });
    document.getElementById("ai-write-btn").addEventListener("click", runAiWrite);
    document.getElementById("start-camera-btn").addEventListener("click", startCamera);
    document.getElementById("capture-photo-btn").addEventListener("click", capturePhoto);
    document.getElementById("stop-camera-btn").addEventListener("click", stopCameraStream);
    document.getElementById("place-search-btn").addEventListener("click", function () {
      const q = document.getElementById("place-search-input").value.trim();
      if (q) {
        mapAdapter.searchPlace(q, function (lat, lng, addr) {
          setPickerCoords(lat, lng, addr);
        });
      }
    });
    document.getElementById("rep-lat").addEventListener("input", updateGpsBadge);
    document.getElementById("rep-lng").addEventListener("input", updateGpsBadge);
    document.getElementById("rep-photo").addEventListener("change", function (ev) {
      const file = ev.target.files && ev.target.files[0];
      if (file) {
        capturedPhotoBlob = null;
        const img = document.getElementById("captured-photo-preview");
        img.src = URL.createObjectURL(file);
        img.hidden = false;
      }
    });
    document.getElementById("support-dup-btn").addEventListener("click", async function () {
      if (!pendingDupId) return;
      await fetch("/api/complaints/" + pendingDupId + "/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ browser_id: getBrowserId() }),
      });
      closeReportModal();
      showToast(i18n.t("support_added", { id: pendingDupId }), "success");
      loadComplaints();
    });
    document.getElementById("ignore-dup-btn").addEventListener("click", function () {
      ignoreDuplicateOnce = true;
      document.getElementById("duplicate-box").hidden = true;
      document.getElementById("report-form").requestSubmit();
    });
    document.getElementById("report-form").addEventListener("submit", handleReportSubmit);

    // Detail modal
    document.getElementById("close-detail-btn").addEventListener("click", closeDetailModal);
    document.getElementById("detail-modal").addEventListener("click", function (ev) {
      if (ev.target.id === "detail-modal") closeDetailModal();
    });

    // Alerts drawer
    document.getElementById("close-alerts-btn").addEventListener("click", closeAlertsDrawer);
    document.getElementById("alerts-drawer-backdrop").addEventListener("click", function (ev) {
      if (ev.target.id === "alerts-drawer-backdrop") closeAlertsDrawer();
    });
    document.getElementById("mark-notifs-read-btn").addEventListener("click", async function () {
      if (!currentUser) return;
      await fetch("/api/notifications/read", { method: "POST" });
      notifications.forEach(function (n) {
        n.is_read = true;
      });
      updateAlertBadges();
      renderAlertsDrawer();
    });

    // Auth modal
    document.getElementById("close-auth-btn").addEventListener("click", closeAuthModal);
    document.getElementById("tab-login-btn").addEventListener("click", function () {
      document.getElementById("tab-login-btn").classList.add("pill-active");
      document.getElementById("tab-register-btn").classList.remove("pill-active");
      document.getElementById("portal-login-form").hidden = false;
      document.getElementById("citizen-register-form").hidden = true;
    });
    document.getElementById("tab-register-btn").addEventListener("click", function () {
      document.getElementById("tab-register-btn").classList.add("pill-active");
      document.getElementById("tab-login-btn").classList.remove("pill-active");
      document.getElementById("portal-login-form").hidden = true;
      document.getElementById("citizen-register-form").hidden = false;
    });

    document.getElementById("portal-login-form").addEventListener("submit", async function (ev) {
      ev.preventDefault();
      const errBox = document.getElementById("auth-error");
      hideNotice(errBox);
      const username = document.getElementById("portal-login-username").value.trim();
      const password = document.getElementById("portal-login-password").value;
      try {
        const res = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: username, password: password, role: "Citizen" }),
        });
        const data = await res.json();
        if (!res.ok) {
          showNotice(errBox, i18n.translateError(data), "error");
          return;
        }
        await refreshSession();
        closeAuthModal();
        showToast("Signed in as " + (currentUser.full_name || currentUser.username), "success");
      } catch (err) {
        showNotice(errBox, i18n.t("err_network", { reason: err.message }), "error");
      }
    });

    document.getElementById("citizen-register-form").addEventListener("submit", async function (ev) {
      ev.preventDefault();
      const errBox = document.getElementById("auth-error");
      hideNotice(errBox);
      const payload = {
        full_name: document.getElementById("reg-full-name").value.trim(),
        username: document.getElementById("reg-username").value.trim(),
        email: document.getElementById("reg-email").value.trim(),
        password: document.getElementById("reg-password").value,
      };
      try {
        const res = await fetch("/api/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) {
          showNotice(errBox, i18n.translateError(data), "error");
          return;
        }
        await refreshSession();
        closeAuthModal();
        showToast("Account created!", "success");
      } catch (err) {
        showNotice(errBox, i18n.t("err_network", { reason: err.message }), "error");
      }
    });

    document.getElementById("citizen-logout-btn").addEventListener("click", async function () {
      await fetch("/api/auth/logout", { method: "POST" });
      currentUser = null;
      activeScope = "all";
      updateAuthUI();
      updateAlertBadges();
      closeAuthModal();
      showToast("Signed out", "info");
      loadComplaints();
    });

    document.getElementById("reset-password-form").addEventListener("submit", async function (ev) {
      ev.preventDefault();
      const statusEl = document.getElementById("profile-status");
      const cur = document.getElementById("cur-password").value;
      const next = document.getElementById("new-user-password").value;
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ current_password: cur, new_password: next }),
      });
      const data = await res.json();
      if (!res.ok) {
        showNotice(statusEl, i18n.translateError(data), "error");
        return;
      }
      showNotice(statusEl, i18n.t("password_updated_msg"), "success");
      ev.target.reset();
    });

    // Security alert modal
    document.getElementById("close-security-alert-btn").addEventListener("click", closeSecurityAlert);
    document.getElementById("ack-security-alert-btn").addEventListener("click", closeSecurityAlert);
  }

  async function init() {
    renderSkeletons();
    await i18n.init();
    i18n.onChange(function () {
      renderFeed();
      renderTopHonked();
    });

    try {
      const cfgRes = await fetch("/api/config/public");
      if (cfgRes.ok) {
        const cfgData = unwrapData(await cfgRes.json());
        if (cfgData && typeof cfgData === "object") {
          publicConfig = cfgData;
        }
      }
    } catch (_e) {
      // Use defaults
    }

    await mapAdapter.initMainMap("map", publicConfig);

    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        function (pos) {
          userGps = {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy_m: pos.coords.accuracy,
          };
          renderFeed();
        },
        function () {
          // Silent fallback
        },
        { maximumAge: 60000, timeout: 4000 }
      );
    }

    bindEvents();
    await Promise.all([refreshSession(), loadCityNotice(), loadComplaints()]);

    const q = new URLSearchParams(window.location.search);
    const complaintParam = Number(q.get("complaint") || q.get("id"));
    if (complaintParam > 0) {
      openDetailModal(complaintParam);
    } else if ((q.get("view") || "").toLowerCase() === "report" || q.get("report") === "1") {
      openReportModal(
        q.get("lat") ? Number(q.get("lat")) : null,
        q.get("lng") ? Number(q.get("lng")) : null
      );
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
