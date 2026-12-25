(function () {
  "use strict";

  const i18n = window.PatchgooseI18n;
  let currentUser = null;
  let departments = [];
  let allQueueItems = [];
  let lastStats = null;
  let activeTab = "queue";
  let analyticsScopeMode = "auto";
  let activeInlineStream = null;

  function showSecurityAlert(message) {
    const modal = document.getElementById("security-alert-modal");
    const msgEl = document.getElementById("admin-sec-alert-msg");
    if (modal && msgEl) {
      msgEl.textContent = message;
      modal.hidden = false;
    }
  }

  function closeSecurityAlert() {
    const modal = document.getElementById("security-alert-modal");
    if (modal) modal.hidden = true;
  }

  function showStatus(message, type) {
    const el = document.getElementById("admin-status");
    el.textContent = message;
    el.className = "notice" + (type ? " notice-" + type : "");
    el.hidden = false;
    if (type === "error") {
      showSecurityAlert(message);
    }
  }

  function hideStatus() {
    const el = document.getElementById("admin-status");
    el.hidden = true;
    el.textContent = "";
  }

  async function apiJson(url, options) {
    const res = await fetch(url, options || {});
    const payload = await res.json();
    return { ok: res.ok && payload.ok, status: res.status, payload: payload };
  }

  function createIcon(name) {
    const span = document.createElement("span");
    span.className = "material-symbols-rounded";
    span.setAttribute("aria-hidden", "true");
    span.textContent = name;
    return span;
  }

  function setButtonWithIcon(btn, iconName, labelText) {
    btn.classList.add("icon-btn-inline");
    btn.textContent = "";
    btn.appendChild(createIcon(iconName));
    const lbl = document.createElement("span");
    lbl.textContent = labelText;
    btn.appendChild(lbl);
  }

  function getDirectionsUrl(lat, lng) {
    return (
      "https://www.google.com/maps/dir/?api=1&destination=" +
      encodeURIComponent(String(lat) + "," + String(lng)) +
      "&travelmode=driving"
    );
  }

  async function checkSession() {
    const res = await apiJson("/api/auth/me");
    const user = res.ok && res.payload.data ? res.payload.data.user : null;
    if (user && user.role === "Citizen") {
      currentUser = null;
      showStatus(i18n.t("err_forbidden"), "error");
    } else {
      currentUser = user;
    }
    updateViewForAuth();
    if (currentUser) {
      await loadDepartments();
      await loadDashboardData();
    }
  }

  function updateViewForAuth() {
    const loginSec = document.getElementById("admin-login-section");
    const dashSec = document.getElementById("admin-dashboard-section");
    const logoutBtn = document.getElementById("logout-btn");
    const badge = document.getElementById("signed-in-badge");

    if (!currentUser) {
      loginSec.hidden = false;
      dashSec.hidden = true;
      logoutBtn.hidden = true;
      return;
    }

    loginSec.hidden = true;
    dashSec.hidden = false;
    logoutBtn.hidden = false;
    badge.textContent = i18n.t("signed_in_as", {
      username: currentUser.username,
      role: currentUser.role,
    });

    const isSuper = currentUser.role === "Super Admin";
    const isAdmin = isSuper || currentUser.role === "Municipal Corporation Admin";
    const isVerifier = currentUser.role === "Field Verifier";
    document.querySelectorAll("[data-super='true']").forEach(function (el) {
      el.hidden = !isSuper;
    });
    document.querySelectorAll("[data-admin='true']").forEach(function (el) {
      el.hidden = !isAdmin;
    });
    document.querySelectorAll("[data-non-verifier='true']").forEach(function (el) {
      el.hidden = isVerifier;
    });
    document.querySelectorAll("[data-super-opt='true']").forEach(function (el) {
      el.hidden = !isSuper;
      el.disabled = !isSuper;
    });

    const deptBadge = document.getElementById("officer-dept-badge");
    if (deptBadge) {
      if (currentUser.role === "Department Officer" && currentUser.department_id) {
        const match = departments.find(function (d) {
          return Number(d.id) === Number(currentUser.department_id);
        });
        deptBadge.textContent = i18n.t("officer_dept_badge", {
          dept: match ? match.name : "#" + currentUser.department_id,
        });
        deptBadge.hidden = false;
      } else {
        deptBadge.hidden = true;
      }
    }

    const rolePhoto = document.getElementById("console-role-photo");
    if (rolePhoto) {
      const photoMap = {
        "Department Officer": ["/static/images/role-officer.jpg", i18n.t("role_officer_img_alt")],
        "Field Verifier": ["/static/images/role-verifier.jpg", i18n.t("role_verifier_img_alt")],
        "Municipal Corporation Admin": ["/static/images/role-admin.jpg", i18n.t("role_admin_img_alt")],
        "Super Admin": ["/static/images/role-super-admin.jpg", i18n.t("role_admin_img_alt")],
      };
      const entry = photoMap[currentUser.role] || photoMap["Municipal Corporation Admin"];
      rolePhoto.src = entry[0];
      rolePhoto.alt = entry[1];
    }
  }

  async function loadDepartments() {
    const res = await apiJson("/api/departments");
    if (res.ok) {
      departments = res.payload.data || [];
      const userDept = document.getElementById("new-user-dept");
      if (userDept) {
        userDept.textContent = "";
        const emptyOpt = document.createElement("option");
        emptyOpt.value = "";
        emptyOpt.textContent = i18n.t("select_department");
        userDept.appendChild(emptyOpt);
        departments.forEach(function (d) {
          const opt = document.createElement("option");
          opt.value = String(d.id);
          opt.textContent = d.name;
          userDept.appendChild(opt);
        });
      }
      const filterDept = document.getElementById("admin-dept-filter");
      if (filterDept) {
        filterDept.textContent = "";
        const allOpt = document.createElement("option");
        allOpt.value = "";
        allOpt.textContent = "All Departments";
        filterDept.appendChild(allOpt);
        departments.forEach(function (d) {
          const opt = document.createElement("option");
          opt.value = String(d.id);
          opt.textContent = d.name;
          filterDept.appendChild(opt);
        });
      }
      renderDepartmentsCards();
      updateViewForAuth();
    }
  }

  function renderDepartmentsCards() {
    const wrap = document.getElementById("departments-cards");
    if (!wrap) return;
    wrap.textContent = "";
    if (!departments || departments.length === 0) {
      wrap.textContent = i18n.t("no_records");
      return;
    }
    const byDept = (lastStats && lastStats.by_department) || {};
    departments.forEach(function (d) {
      const card = document.createElement("article");
      card.className = "card";
      const header = document.createElement("div");
      header.className = "card-header";
      const title = document.createElement("strong");
      title.style.fontSize = "17px";
      title.textContent = d.name;
      const countBadge = document.createElement("span");
      countBadge.className = "badge badge-accent mono";
      countBadge.textContent = String(byDept[d.name] || 0) + " complaints";
      header.appendChild(title);
      header.appendChild(countBadge);
      card.appendChild(header);

      const desc = document.createElement("p");
      desc.className = "muted";
      desc.style.margin = "0";
      desc.textContent = d.description || "Municipal operations unit";
      card.appendChild(desc);

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm";
      btn.textContent = "View Department Queue";
      btn.addEventListener("click", function () {
        const df = document.getElementById("admin-dept-filter");
        if (df) df.value = String(d.id);
        switchTab("queue");
      });
      card.appendChild(btn);
      wrap.appendChild(card);
    });
  }

  async function loadCityNotice() {
    const box = document.getElementById("city-notice-current");
    if (!box) return;
    try {
      const res = await apiJson("/api/city-notice");
      if (!res.ok) {
        box.textContent = "No active city notice.";
        return;
      }
      const notice = res.payload.data;
      if (!notice || !notice.message) {
        box.textContent = "No active city notice.";
        return;
      }
      box.textContent = "";
      const titleEl = document.createElement("strong");
      titleEl.textContent = (notice.title || "City Notice") + ": ";
      box.appendChild(titleEl);
      const msgEl = document.createElement("span");
      msgEl.textContent = notice.message;
      box.appendChild(msgEl);
      if (notice.created_at) {
        const timeEl = document.createElement("span");
        timeEl.className = "muted mono";
        timeEl.style.marginLeft = "8px";
        timeEl.style.fontSize = "12px";
        timeEl.textContent = "(" + new Date(notice.created_at).toLocaleString() + ")";
        box.appendChild(timeEl);
      }
    } catch (_err) {
      box.textContent = "No active city notice.";
    }
  }

  async function loadDashboardData() {
    await Promise.all([loadStats(), loadQueue(), loadCityNotice()]);
    const isSuper = currentUser && currentUser.role === "Super Admin";
    const isAdmin = isSuper || (currentUser && currentUser.role === "Municipal Corporation Admin");
    if (isAdmin && activeTab === "audit") await loadAuditLogs();
    if (isAdmin && activeTab === "users") await loadUsers();
    if (isSuper && activeTab === "backups") await loadBackups();
  }

  function renderBars(containerId, countsMap, total, labelFn, fillClassFn) {
    const el = document.getElementById(containerId);
    if (!el) return;
    el.textContent = "";
    const entries = Object.entries(countsMap || {});
    if (entries.length === 0) {
      el.textContent = i18n.t("no_records");
      return;
    }
    entries.forEach(function (pair) {
      const key = pair[0];
      const label = labelFn ? labelFn(key) : key;
      const count = Number(pair[1]);
      const pct = total > 0 ? Math.round((count / total) * 100) : 0;

      const row = document.createElement("div");
      row.className = "bar-row";
      const top = document.createElement("div");
      top.style.display = "flex";
      top.style.justifyContent = "space-between";
      top.style.fontSize = "14px";
      const left = document.createElement("span");
      left.textContent = label;
      const right = document.createElement("span");
      right.className = "mono";
      right.textContent = count + " (" + pct + "%)";
      top.appendChild(left);
      top.appendChild(right);

      const track = document.createElement("div");
      track.className = "bar-track";
      const fill = document.createElement("div");
      const extraClass = fillClassFn ? fillClassFn(key) : "";
      fill.className = "bar-fill" + (extraClass ? " " + extraClass : "");
      fill.style.width = pct + "%";
      track.appendChild(fill);

      row.appendChild(top);
      row.appendChild(track);
      el.appendChild(row);
    });
  }

  function renderAnalyticsDashboard(stats) {
    const useScoped = Boolean(stats.scoped && analyticsScopeMode !== "citywide");
    const view = useScoped ? stats.scoped : stats;

    const scopeLabel = document.getElementById("analytics-scope-label");
    const scopeSub = document.getElementById("analytics-scope-sub");
    const scopeToggle = document.getElementById("analytics-scope-toggle");
    if (scopeLabel && scopeSub && scopeToggle) {
      if (useScoped) {
        scopeLabel.textContent = i18n.t("analytics_scope_department", {
          dept: stats.scoped.department_name,
        });
        scopeSub.textContent =
          i18n.t("stat_total") + ": " + view.total + " · " + i18n.t("analytics_scope_citywide") + ": " + stats.total;
        scopeToggle.textContent = i18n.t("analytics_toggle_citywide");
        scopeToggle.hidden = false;
      } else {
        scopeLabel.textContent = i18n.t("analytics_scope_citywide");
        scopeSub.textContent =
          i18n.t("stat_total") + ": " + view.total + " · " + i18n.t("stat_closed") + ": " + view.closed;
        if (stats.scoped) {
          scopeToggle.textContent = i18n.t("analytics_toggle_dept");
          scopeToggle.hidden = false;
        } else {
          scopeToggle.hidden = true;
        }
      }
    }

    const grid = document.getElementById("stats-grid");
    grid.textContent = "";
    [
      ["stat_total", view.total, ""],
      ["stat_open", view.open, "stat-card-accent"],
      ["stat_assigned", view.assigned, ""],
      ["stat_awaiting", view.awaiting_verification, "stat-card-accent"],
      ["stat_closed", view.closed, "stat-card-success"],
      ["stat_overdue", view.overdue || 0, "stat-card-error"],
      ["stat_flagged", view.flagged_reports || 0, "stat-card-error"],
    ].forEach(function (triple) {
      const card = document.createElement("div");
      card.className = "stat-card" + (triple[2] ? " " + triple[2] : "");
      const label = document.createElement("div");
      label.className = "muted";
      label.textContent = i18n.t(triple[0]);
      const val = document.createElement("div");
      val.className = "stat-value";
      val.textContent = String(triple[1]);
      card.appendChild(label);
      card.appendChild(val);
      grid.appendChild(card);
    });

    const kpiGrid = document.getElementById("analytics-kpi-grid");
    if (kpiGrid) {
      kpiGrid.textContent = "";
      const acceptedVer = stats.accepted_verifications || 0;
      const rejectedVer = stats.rejected_verifications || 0;
      [
        {
          label: i18n.t("kpi_resolution_rate"),
          value: String(view.resolution_rate_pct || 0) + "%",
          sub: (view.closed || 0) + " / " + (view.total || 0) + " " + i18n.t("stat_closed"),
          cls: "stat-card-success",
        },
        {
          label: i18n.t("kpi_avg_honk"),
          value: String(view.avg_honk_level || 0),
          sub: i18n.t("kpi_reopens") + ": " + (view.total_reopens || 0),
          cls: "stat-card-accent",
        },
        {
          label: i18n.t("kpi_verifications"),
          value: String(acceptedVer + rejectedVer),
          sub: i18n.t("accepted_label") + ": " + acceptedVer + " · " + i18n.t("rejected_label") + ": " + rejectedVer,
          cls: "",
        },
        {
          label: i18n.t("stat_overdue") + " & " + i18n.t("stat_flagged"),
          value: String((view.overdue || 0) + (view.flagged_reports || 0)),
          sub: i18n.t("stat_overdue") + ": " + (view.overdue || 0) + " · " + i18n.t("stat_flagged") + ": " + (view.flagged_reports || 0),
          cls: "stat-card-error",
        },
      ].forEach(function (kpi) {
        const card = document.createElement("div");
        card.className = "stat-card" + (kpi.cls ? " " + kpi.cls : "");
        const lEl = document.createElement("div");
        lEl.className = "muted";
        lEl.textContent = kpi.label;
        const vEl = document.createElement("div");
        vEl.className = "stat-value";
        vEl.textContent = kpi.value;
        const sEl = document.createElement("div");
        sEl.className = "muted mono";
        sEl.style.fontSize = "12px";
        sEl.textContent = kpi.sub;
        card.appendChild(lEl);
        card.appendChild(vEl);
        card.appendChild(sEl);
        kpiGrid.appendChild(card);
      });
    }

    renderBars(
      "analytics-status",
      view.by_status,
      view.total,
      function (st) {
        return i18n.statusLabel(st);
      },
      function (st) {
        if (st === "Closed") return "bar-fill-success";
        if (st === "Awaiting verification") return "bar-fill-warning";
        return "";
      }
    );
    renderBars("analytics-category", view.by_category, view.total, function (cat) {
      return i18n.categoryLabel(cat);
    });
    renderBars(
      "analytics-severity",
      view.by_severity,
      view.total,
      function (sev) {
        return i18n.t("severity_short", { n: sev });
      },
      function (sev) {
        if (Number(sev) >= 4) return "bar-fill-error";
        if (Number(sev) === 3) return "bar-fill-warning";
        return "";
      }
    );
    renderBars("analytics-department", stats.by_department, stats.total);

    const prioWrap = document.getElementById("analytics-priority-list");
    if (prioWrap) {
      prioWrap.textContent = "";
      const topList = view.top_priority || [];
      if (topList.length === 0) {
        const empty = document.createElement("div");
        empty.className = "muted";
        empty.textContent = i18n.t("no_records");
        prioWrap.appendChild(empty);
      } else {
        topList.forEach(function (item) {
          const row = document.createElement("div");
          row.className = "analytics-mini-row";

          const left = document.createElement("div");
          const title = document.createElement("strong");
          title.textContent =
            "#" + item.id + " · " + (item.title || i18n.categoryLabel(item.category));
          const meta = document.createElement("div");
          meta.className = "muted";
          meta.textContent =
            i18n.statusLabel(item.status) +
            " · " +
            i18n.t("severity_short", { n: item.severity }) +
            " · " +
            item.department_name;
          left.appendChild(title);
          left.appendChild(meta);

          const right = document.createElement("div");
          right.style.display = "flex";
          right.style.alignItems = "center";
          right.style.gap = "8px";
          const honk = document.createElement("span");
          honk.className = "badge badge-accent mono";
          honk.textContent = "H " + item.honk_level;
          const inspectBtn = document.createElement("button");
          inspectBtn.type = "button";
          inspectBtn.className = "btn btn-sm";
          inspectBtn.textContent = i18n.t("inspect_btn");
          inspectBtn.addEventListener("click", function () {
            const search = document.getElementById("admin-search-input");
            if (search) search.value = "#" + item.id;
            const sf = document.getElementById("admin-status-filter");
            if (sf) sf.value = "";
            switchTab("queue");
            applyQueueFilters();
          });
          right.appendChild(honk);
          right.appendChild(inspectBtn);

          row.appendChild(left);
          row.appendChild(right);
          prioWrap.appendChild(row);
        });
      }
    }

    const verWrap = document.getElementById("analytics-verifications-list");
    if (verWrap) {
      verWrap.textContent = "";
      const vList = stats.recent_verifications || [];
      if (vList.length === 0) {
        const empty = document.createElement("div");
        empty.className = "muted";
        empty.textContent = i18n.t("no_records");
        verWrap.appendChild(empty);
      } else {
        vList.forEach(function (v) {
          const row = document.createElement("div");
          row.className = "analytics-mini-row";

          const left = document.createElement("div");
          const title = document.createElement("strong");
          const verdictText = v.verdict === "fixed" ? i18n.t("fixed") : i18n.t("still_broken");
          title.textContent = "#" + v.complaint_id + " · " + verdictText;
          const meta = document.createElement("div");
          meta.className = "muted";
          meta.textContent =
            v.distance_m + "m (±" + v.accuracy_m + "m)" + (v.flag_reason ? " · " + v.flag_reason : "");
          left.appendChild(title);
          left.appendChild(meta);

          const badge = document.createElement("span");
          badge.className = "badge " + (v.accepted ? "badge-success" : "badge-error");
          badge.textContent = v.accepted ? i18n.t("accepted_label") : i18n.t("rejected_label");

          row.appendChild(left);
          row.appendChild(badge);
          verWrap.appendChild(row);
        });
      }
    }
  }

  async function loadStats() {
    const res = await apiJson("/api/admin/stats");
    if (!res.ok) return;
    const s = res.payload.data;
    lastStats = s;
    renderAnalyticsDashboard(s);
    renderDepartmentsCards();
  }

  function applyQueueFilters() {
    const searchVal = (document.getElementById("admin-search-input") ? document.getElementById("admin-search-input").value : "").trim().toLowerCase();
    const statusVal = document.getElementById("admin-status-filter") ? document.getElementById("admin-status-filter").value : "";
    const deptVal = document.getElementById("admin-dept-filter") ? document.getElementById("admin-dept-filter").value : "";

    const filtered = allQueueItems.filter(function (c) {
      if (activeTab === "assignments" && c.status !== "Open" && c.status !== "Assigned") return false;
      if (activeTab === "verification" && c.status !== "Awaiting verification") return false;
      if (statusVal && c.status !== statusVal) return false;
      if (deptVal && String(c.department_id || "") !== deptVal) return false;
      if (searchVal) {
        const hay = (
          "#" + c.id + " " + (c.title || "") + " " + (c.description || "") + " " + (c.assignee || "") + " " + (c.department_name || "")
        ).toLowerCase();
        if (!hay.includes(searchVal)) return false;
      }
      return true;
    });
    renderQueueTable(filtered);
  }

  async function loadQueue() {
    const res = await apiJson("/api/admin/complaints");
    if (!res.ok) {
      showStatus(i18n.translateError(res.payload), "error");
      return;
    }
    allQueueItems = res.payload.data || [];
    applyQueueFilters();
  }

  function renderQueueTable(items) {
    const tbody = document.getElementById("admin-tbody");
    tbody.textContent = "";

    if (items.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 4;
      td.textContent = i18n.t("no_records");
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    const role = currentUser ? currentUser.role : "";
    const isAdmin = role === "Municipal Corporation Admin" || role === "Super Admin";
    const isOfficer = role === "Department Officer";
    const isVerifier = role === "Field Verifier";

    items.forEach(function (c) {
      const tr = document.createElement("tr");

      // Col 1: ID & Status
      const tdId = document.createElement("td");
      const idLine = document.createElement("div");
      idLine.className = "mono";
      idLine.textContent = "#" + c.id;
      tdId.appendChild(idLine);

      const statusBadge = document.createElement("span");
      statusBadge.className =
        "badge" +
        (c.status === "Rejected"
          ? " badge-error"
          : c.status === "Closed"
          ? " badge-success"
          : "");
      statusBadge.textContent = i18n.statusLabel(c.status);
      tdId.appendChild(statusBadge);

      if (c.is_sample) {
        const sampleBadge = document.createElement("div");
        sampleBadge.className = "muted";
        sampleBadge.style.marginTop = "4px";
        sampleBadge.textContent = i18n.t("sample_data");
        tdId.appendChild(sampleBadge);
      }
      if (c.suspicious_flags && c.suspicious_flags.length > 0) {
        const flagBadge = document.createElement("div");
        flagBadge.className = "badge badge-error";
        flagBadge.style.marginTop = "4px";
        flagBadge.textContent = "Flags: " + c.suspicious_flags.join(", ");
        tdId.appendChild(flagBadge);
      }
      tr.appendChild(tdId);

      // Col 2: Complaint (with photo/category thumbnail, user, and tappable location)
      const tdInfo = document.createElement("td");
      const headRow = document.createElement("div");
      headRow.style.display = "flex";
      headRow.style.gap = "10px";
      headRow.style.alignItems = "flex-start";

      const allowedCats = ["potholes", "garbage", "water_leaks", "broken_streetlights", "drainage", "other"];
      const catKey = allowedCats.includes(c.category) ? c.category : "other";
      const thumbSrc = c.before_photo || c.after_photo || "/static/images/cat-" + catKey + ".jpg";
      const thumbLink = document.createElement("a");
      thumbLink.href = thumbSrc;
      thumbLink.target = "_blank";
      thumbLink.rel = "noopener noreferrer";
      const thumbImg = document.createElement("img");
      thumbImg.className = "admin-thumb";
      thumbImg.src = thumbSrc;
      thumbImg.alt = i18n.categoryLabel(c.category);
      thumbLink.appendChild(thumbImg);
      headRow.appendChild(thumbLink);

      const textWrap = document.createElement("div");
      const catEl = document.createElement("strong");
      catEl.textContent =
        (c.title ? c.title + " · " : "") +
        i18n.categoryLabel(c.category) +
        " (" +
        i18n.t("severity_short", { n: c.severity }) +
        ")";
      textWrap.appendChild(catEl);

      const descEl = document.createElement("p");
      descEl.style.margin = "4px 0";
      descEl.textContent = c.description;
      textWrap.appendChild(descEl);
      headRow.appendChild(textWrap);
      tdInfo.appendChild(headRow);

      if (c.gov_note || c.progress_note) {
        const noteEl = document.createElement("div");
        noteEl.className = "muted";
        noteEl.textContent = "Gov Update / ETA: " + (c.gov_note || c.progress_note);
        tdInfo.appendChild(noteEl);
      }

      const metaEl = document.createElement("div");
      metaEl.className = "muted";
      metaEl.textContent =
        i18n.t("reported_by_label", { user: c.reported_by || i18n.t("anonymous_citizen") }) +
        " · " +
        i18n.t("supporters_short", { n: c.supporters }) +
        " · " +
        i18n.t("reopens_short", { n: c.reopen_count }) +
        (c.department_name ? " · " + c.department_name : "") +
        (c.assignee ? " · " + i18n.t("assigned_to", { assignee: c.assignee }) : "");
      tdInfo.appendChild(metaEl);

      const links = document.createElement("div");
      links.style.display = "flex";
      links.style.gap = "10px";
      links.style.flexWrap = "wrap";
      links.style.alignItems = "center";
      links.style.marginTop = "6px";

      const locTap = document.createElement("a");
      locTap.className = "location-tap-pill";
      locTap.href =
        "/map?complaint=" +
        encodeURIComponent(c.id) +
        "&lat=" +
        encodeURIComponent(c.lat) +
        "&lng=" +
        encodeURIComponent(c.lng);
      locTap.target = "_blank";
      locTap.rel = "noopener noreferrer";
      locTap.textContent =
        "📍 " +
        (c.address_text
          ? c.address_text
          : Number(c.lat).toFixed(4) + ", " + Number(c.lng).toFixed(4));
      links.appendChild(locTap);
      if (c.before_photo) {
        const a1 = document.createElement("a");
        a1.href = c.before_photo;
        a1.target = "_blank";
        a1.textContent = i18n.t("before_photo");
        links.appendChild(a1);
      }
      if (c.before_video) {
        const av = document.createElement("a");
        av.href = c.before_video;
        av.target = "_blank";
        av.textContent = i18n.t("before_video");
        links.appendChild(av);
      }
      if (c.after_photo) {
        const a2 = document.createElement("a");
        a2.href = c.after_photo;
        a2.target = "_blank";
        a2.textContent = i18n.t("after_photo");
        links.appendChild(a2);
      }
      const dirLink = document.createElement("a");
      dirLink.href = getDirectionsUrl(c.lat, c.lng);
      dirLink.target = "_blank";
      dirLink.rel = "noopener noreferrer";
      dirLink.className = "icon-btn-inline";
      dirLink.appendChild(createIcon("directions"));
      const dirTxt = document.createElement("span");
      dirTxt.textContent = i18n.t("directions_title");
      dirLink.appendChild(dirTxt);
      links.appendChild(dirLink);
      tdInfo.appendChild(links);
      tr.appendChild(tdInfo);

      // Col 3: Honk Level
      const tdHonk = document.createElement("td");
      const honkTotal = document.createElement("strong");
      honkTotal.className = "mono";
      honkTotal.textContent = String(c.honk_level);
      tdHonk.appendChild(honkTotal);

      const b = c.honk_breakdown;
      const bEl = document.createElement("div");
      bEl.className = "muted mono";
      bEl.textContent =
        "sev " + b.severity_points +
        " + sup " + b.supporter_points +
        " + reo " + b.reopen_points +
        " + days " + b.days_open;
      tdHonk.appendChild(bEl);
      tr.appendChild(tdHonk);

      // Col 4: Role-specific Actions
      const tdAction = document.createElement("td");
      if (c.status === "Closed") {
        const doneText = document.createElement("span");
        doneText.className = "muted";
        doneText.textContent = i18n.t("closed_verified_msg");
        tdAction.appendChild(doneText);
      } else if (c.status === "Rejected") {
        const rejText = document.createElement("span");
        rejText.className = "muted";
        rejText.textContent = "Dismissed as False Report";
        tdAction.appendChild(rejText);
      } else if (isVerifier) {
        tdAction.appendChild(buildVerifierForm(c));
      } else if (isOfficer) {
        tdAction.appendChild(buildOfficerForm(c));
      } else if (isAdmin) {
        tdAction.appendChild(buildAdminAssignForm(c));
      }
      tr.appendChild(tdAction);
      tbody.appendChild(tr);
    });
  }

  function stopInlineCamera() {
    if (activeInlineStream) {
      activeInlineStream.getTracks().forEach(function (t) {
        t.stop();
      });
      activeInlineStream = null;
    }
  }

  function createInlineCameraWidget(inputName) {
    const box = document.createElement("div");
    box.className = "inline-cam-box";

    let capturedBlob = null;
    let captureSource = "";
    let localStream = null;

    const btnRow = document.createElement("div");
    btnRow.style.display = "flex";
    btnRow.style.gap = "6px";
    btnRow.style.flexWrap = "wrap";

    const openCamBtn = document.createElement("button");
    openCamBtn.type = "button";
    openCamBtn.className = "btn btn-sm";
    setButtonWithIcon(openCamBtn, "photo_camera", i18n.t("camera_open_inline"));

    const snapBtn = document.createElement("button");
    snapBtn.type = "button";
    snapBtn.className = "btn btn-primary btn-sm";
    setButtonWithIcon(snapBtn, "camera", i18n.t("capture_photo_btn"));
    snapBtn.hidden = true;

    const retakeBtn = document.createElement("button");
    retakeBtn.type = "button";
    retakeBtn.className = "btn btn-sm";
    setButtonWithIcon(retakeBtn, "refresh", i18n.t("camera_retake_inline"));
    retakeBtn.hidden = true;

    btnRow.appendChild(openCamBtn);
    btnRow.appendChild(snapBtn);
    btnRow.appendChild(retakeBtn);
    box.appendChild(btnRow);

    const videoEl = document.createElement("video");
    videoEl.className = "inline-cam-media";
    videoEl.autoplay = true;
    videoEl.playsInline = true;
    videoEl.muted = true;
    videoEl.hidden = true;
    box.appendChild(videoEl);

    const previewImg = document.createElement("img");
    previewImg.className = "inline-cam-media";
    previewImg.alt = "Captured camera preview";
    previewImg.hidden = true;
    box.appendChild(previewImg);

    const statusBadge = document.createElement("div");
    statusBadge.className = "muted";
    statusBadge.style.fontSize = "12px";
    statusBadge.hidden = true;
    box.appendChild(statusBadge);

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "image/jpeg,image/png";
    fileInput.setAttribute("capture", "environment");
    box.appendChild(fileInput);

    function closeLocalStream() {
      if (localStream) {
        localStream.getTracks().forEach(function (t) {
          t.stop();
        });
        if (activeInlineStream === localStream) activeInlineStream = null;
        localStream = null;
      }
      videoEl.srcObject = null;
      videoEl.hidden = true;
      snapBtn.hidden = true;
    }

    async function startCamera() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        showStatus(i18n.t("val_geo_unsupported"), "error");
        return;
      }
      stopInlineCamera();
      try {
        localStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
          audio: false,
        });
        activeInlineStream = localStream;
        videoEl.srcObject = localStream;
        videoEl.hidden = false;
        previewImg.hidden = true;
        snapBtn.hidden = false;
        retakeBtn.hidden = true;
        openCamBtn.hidden = true;
      } catch (err) {
        showStatus(i18n.t("err_camera_required"), "error");
      }
    }

    openCamBtn.addEventListener("click", startCamera);
    retakeBtn.addEventListener("click", function () {
      capturedBlob = null;
      captureSource = "";
      statusBadge.hidden = true;
      startCamera();
    });

    snapBtn.addEventListener("click", function () {
      const w = videoEl.videoWidth || 640;
      const h = videoEl.videoHeight || 480;
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(videoEl, 0, 0, w, h);
      canvas.toBlob(
        function (blob) {
          if (!blob) return;
          capturedBlob = blob;
          captureSource = "live_camera";
          previewImg.src = URL.createObjectURL(blob);
          previewImg.hidden = false;
          statusBadge.textContent = i18n.t("camera_capture_ready");
          statusBadge.hidden = false;
          retakeBtn.hidden = false;
          openCamBtn.hidden = false;
          fileInput.value = "";
          closeLocalStream();
        },
        "image/jpeg",
        0.9
      );
    });

    fileInput.addEventListener("change", function () {
      if (fileInput.files && fileInput.files[0]) {
        capturedBlob = null;
        captureSource = "";
        previewImg.hidden = true;
        statusBadge.hidden = true;
      }
    });

    function appendToFormData(fd) {
      if (capturedBlob) {
        fd.append(inputName, capturedBlob, "camera_evidence.jpg");
        fd.append("capture_source", captureSource);
        return true;
      }
      if (fileInput.files && fileInput.files[0]) {
        fd.append(inputName, fileInput.files[0]);
        return true;
      }
      return false;
    }

    return { element: box, appendToFormData: appendToFormData };
  }

  function buildRejectButton(c) {
    const rejectBtn = document.createElement("button");
    rejectBtn.type = "button";
    rejectBtn.className = "btn btn-sm btn-danger-outline";
    setButtonWithIcon(rejectBtn, "report_off", "Dismiss as False Report");
    rejectBtn.addEventListener("click", async function () {
      rejectBtn.disabled = true;
      try {
        const res = await apiJson("/api/admin/complaints/" + c.id + "/reject", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: "False Report" }),
        });
        if (!res.ok) {
          showStatus(i18n.translateError(res.payload), "error");
          return;
        }
        showStatus("#" + c.id + " → Rejected (False Report)", "success");
        await loadDashboardData();
      } catch (err) {
        showStatus(i18n.t("err_network", { reason: err.message }), "error");
      } finally {
        rejectBtn.disabled = false;
      }
    });
    return rejectBtn;
  }

  function buildAfterPhotoButton(c, camWidget) {
    const uploadBtn = document.createElement("button");
    uploadBtn.type = "button";
    uploadBtn.className = "btn btn-sm";
    setButtonWithIcon(uploadBtn, "add_a_photo", "Upload After Photo");
    uploadBtn.addEventListener("click", async function () {
      const fd = new FormData();
      const hasPhoto = camWidget.appendToFormData(fd);
      if (!hasPhoto) {
        showStatus("Please capture or select an after-photo first.", "error");
        return;
      }
      uploadBtn.disabled = true;
      try {
        const res = await apiJson("/api/admin/complaints/" + c.id + "/after-photo", {
          method: "POST",
          body: fd,
        });
        if (!res.ok) {
          showStatus(i18n.translateError(res.payload), "error");
          return;
        }
        showStatus("#" + c.id + " → " + i18n.statusLabel(res.payload.data.status), "success");
        await loadDashboardData();
      } catch (err) {
        showStatus(i18n.t("err_network", { reason: err.message }), "error");
      } finally {
        uploadBtn.disabled = false;
      }
    });
    return uploadBtn;
  }

  function buildAdminAssignForm(c) {
    const form = document.createElement("form");
    form.className = "form-stack";
    form.style.gap = "8px";

    const deptSelect = document.createElement("select");
    deptSelect.style.padding = "7px 10px";
    deptSelect.style.borderRadius = "8px";
    deptSelect.style.border = "1px solid var(--border-default)";
    const blankOpt = document.createElement("option");
    blankOpt.value = "";
    blankOpt.textContent = i18n.t("select_department");
    deptSelect.appendChild(blankOpt);
    departments.forEach(function (d) {
      const opt = document.createElement("option");
      opt.value = String(d.id);
      opt.textContent = d.name;
      if (c.department_id === d.id) opt.selected = true;
      deptSelect.appendChild(opt);
    });
    form.appendChild(deptSelect);

    const assigneeInput = document.createElement("input");
    assigneeInput.type = "text";
    assigneeInput.placeholder = i18n.t("assignee_placeholder");
    assigneeInput.value = c.assignee || "";
    assigneeInput.required = true;
    assigneeInput.style.padding = "7px 10px";
    assigneeInput.style.borderRadius = "8px";
    assigneeInput.style.border = "1px solid var(--border-default)";
    form.appendChild(assigneeInput);

    const govNoteInput = document.createElement("input");
    govNoteInput.type = "text";
    govNoteInput.placeholder = "Gov Update / ETA note (e.g. Crew dispatched, ETA 4 PM)";
    govNoteInput.value = c.gov_note || c.progress_note || "";
    govNoteInput.style.padding = "7px 10px";
    govNoteInput.style.borderRadius = "8px";
    govNoteInput.style.border = "1px solid var(--border-default)";
    form.appendChild(govNoteInput);

    const camWidget = createInlineCameraWidget("after_photo");
    form.appendChild(camWidget.element);

    const saveBtn = document.createElement("button");
    saveBtn.type = "submit";
    saveBtn.className = "btn btn-primary btn-sm";
    setButtonWithIcon(saveBtn, "assignment_turned_in", i18n.t("save_assign_btn"));
    form.appendChild(saveBtn);

    if (c.status === "Assigned") {
      form.appendChild(buildAfterPhotoButton(c, camWidget));
    }

    if (c.status === "Awaiting verification") {
      const qrBtn = document.createElement("button");
      qrBtn.type = "button";
      qrBtn.className = "btn btn-sm";
      setButtonWithIcon(qrBtn, "qr_code_2", i18n.t("generate_qr_btn"));
      qrBtn.addEventListener("click", async function () {
        const qRes = await apiJson("/api/admin/complaints/" + c.id + "/qr-token", { method: "POST" });
        if (!qRes.ok) {
          showStatus(i18n.translateError(qRes.payload), "error");
          return;
        }
        showStatus(
          i18n.t("qr_issued_msg", { id: c.id, token: qRes.payload.data.qr_token }),
          "success"
        );
      });
      form.appendChild(qrBtn);
    }

    form.appendChild(buildRejectButton(c));

    form.addEventListener("submit", async function (ev) {
      ev.preventDefault();
      const fd = new FormData();
      fd.append("assignee", assigneeInput.value.trim());
      if (deptSelect.value) fd.append("department_id", deptSelect.value);
      const noteVal = govNoteInput.value.trim();
      if (noteVal) {
        fd.append("gov_note", noteVal);
        fd.append("progress_note", noteVal);
      }
      camWidget.appendToFormData(fd);
      saveBtn.disabled = true;
      try {
        const res = await apiJson("/api/admin/complaints/" + c.id + "/assign", {
          method: "POST",
          body: fd,
        });
        if (!res.ok) {
          showStatus(i18n.translateError(res.payload), "error");
          return;
        }
        showStatus("#" + c.id + " → " + i18n.statusLabel(res.payload.data.status), "success");
        await loadDashboardData();
      } catch (err) {
        showStatus(i18n.t("err_network", { reason: err.message }), "error");
      } finally {
        saveBtn.disabled = false;
      }
    });

    return form;
  }

  function buildOfficerForm(c) {
    const form = document.createElement("form");
    form.className = "form-stack";
    form.style.gap = "8px";

    const noteInput = document.createElement("input");
    noteInput.type = "text";
    noteInput.placeholder = i18n.t("progress_note_placeholder");
    noteInput.value = c.gov_note || c.progress_note || "";
    noteInput.style.padding = "7px 10px";
    noteInput.style.borderRadius = "8px";
    noteInput.style.border = "1px solid var(--border-default)";
    form.appendChild(noteInput);

    const camWidget = createInlineCameraWidget("after_photo");
    form.appendChild(camWidget.element);

    const saveBtn = document.createElement("button");
    saveBtn.type = "submit";
    saveBtn.className = "btn btn-primary btn-sm";
    setButtonWithIcon(saveBtn, "save", i18n.t("save_progress_btn"));
    form.appendChild(saveBtn);

    if (c.status === "Assigned") {
      form.appendChild(buildAfterPhotoButton(c, camWidget));
    }

    form.appendChild(buildRejectButton(c));

    form.addEventListener("submit", async function (ev) {
      ev.preventDefault();
      const fd = new FormData();
      fd.append("progress_note", noteInput.value.trim());
      camWidget.appendToFormData(fd);
      saveBtn.disabled = true;
      try {
        const res = await apiJson("/api/admin/complaints/" + c.id + "/progress", {
          method: "POST",
          body: fd,
        });
        if (!res.ok) {
          showStatus(i18n.translateError(res.payload), "error");
          return;
        }
        showStatus("#" + c.id + " → " + i18n.statusLabel(res.payload.data.status), "success");
        await loadDashboardData();
      } catch (err) {
        showStatus(i18n.t("err_network", { reason: err.message }), "error");
      } finally {
        saveBtn.disabled = false;
      }
    });

    return form;
  }

  function buildVerifierForm(c) {
    const wrap = document.createElement("div");
    wrap.className = "form-stack";
    wrap.style.gap = "8px";

    const hint = document.createElement("div");
    hint.className = "muted";
    hint.textContent = i18n.t("verifier_readonly_msg");
    wrap.appendChild(hint);

    const camWidget = createInlineCameraWidget("evidence_photo");
    wrap.appendChild(camWidget.element);

    const qrInput = document.createElement("input");
    qrInput.type = "text";
    qrInput.placeholder = i18n.t("qr_token_placeholder");
    qrInput.style.padding = "7px 10px";
    qrInput.style.borderRadius = "8px";
    qrInput.style.border = "1px solid var(--border-default)";
    wrap.appendChild(qrInput);

    const btnRow = document.createElement("div");
    btnRow.style.display = "flex";
    btnRow.style.gap = "8px";
    btnRow.style.flexWrap = "wrap";

    function submitVerdict(verdict) {
      if (!navigator.geolocation) {
        showStatus(i18n.t("val_geo_unsupported"), "error");
        return;
      }
      showStatus(i18n.t("checking_location"), "");
      navigator.geolocation.getCurrentPosition(
        async function (pos) {
          const fd = new FormData();
          fd.append("verdict", verdict);
          fd.append("lat", String(pos.coords.latitude));
          fd.append("lng", String(pos.coords.longitude));
          fd.append("accuracy_m", String(pos.coords.accuracy));
          fd.append("client_timestamp", new Date(pos.timestamp || Date.now()).toISOString());
          if (qrInput.value.trim()) fd.append("qr_token", qrInput.value.trim());
          camWidget.appendToFormData(fd);

          const res = await apiJson("/api/complaints/" + c.id + "/verify", {
            method: "POST",
            body: fd,
          });
          if (!res.ok) {
            showStatus(i18n.translateError(res.payload), "error");
            return;
          }
          showStatus("#" + c.id + " → " + i18n.statusLabel(res.payload.data.status), "success");
          await loadDashboardData();
        },
        function (err) {
          showStatus(i18n.t("val_geo_failed", { reason: err.message }), "error");
        },
        { enableHighAccuracy: true, timeout: 10000 }
      );
    }

    const fixedBtn = document.createElement("button");
    fixedBtn.type = "button";
    fixedBtn.className = "btn btn-success btn-sm";
    fixedBtn.textContent = i18n.t("fixed");
    fixedBtn.addEventListener("click", function () {
      submitVerdict("fixed");
    });

    const brokenBtn = document.createElement("button");
    brokenBtn.type = "button";
    brokenBtn.className = "btn btn-error btn-sm";
    brokenBtn.textContent = i18n.t("still_broken");
    brokenBtn.addEventListener("click", function () {
      submitVerdict("still_broken");
    });

    btnRow.appendChild(fixedBtn);
    btnRow.appendChild(brokenBtn);
    wrap.appendChild(btnRow);
    return wrap;
  }

  async function loadAuditLogs() {
    const res = await apiJson("/api/admin/audit-logs");
    const tbody = document.getElementById("audit-tbody");
    tbody.textContent = "";
    if (!res.ok) return;
    const rows = res.payload.data || [];
    if (rows.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 4;
      td.textContent = i18n.t("no_records");
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }
    rows.forEach(function (log) {
      const tr = document.createElement("tr");
      [
        new Date(log.timestamp).toLocaleString(),
        log.actor_username + " (" + log.actor_role + ") · " + log.ip_address,
        log.action + (log.complaint_id ? " #" + log.complaint_id : ""),
        log.detail +
          (log.old_status || log.new_status
            ? " [" + (log.old_status || "-") + " → " + (log.new_status || "-") + "]"
            : ""),
      ].forEach(function (val) {
        const td = document.createElement("td");
        td.textContent = val;
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
  }

  async function loadUsers() {
    const res = await apiJson("/api/admin/users");
    const tbody = document.getElementById("users-tbody");
    tbody.textContent = "";
    if (!res.ok) return;
    (res.payload.data || []).forEach(function (u) {
      const tr = document.createElement("tr");
      [String(u.id), u.username, u.role, u.department_name || "-"].forEach(function (val) {
        const td = document.createElement("td");
        td.textContent = val;
        tr.appendChild(td);
      });
      const tdAct = document.createElement("td");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-sm";
      btn.textContent = u.is_active ? "Active (Disable)" : "Disabled (Enable)";
      btn.addEventListener("click", async function () {
        const uRes = await apiJson("/api/admin/users/" + u.id, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ is_active: !u.is_active }),
        });
        if (!uRes.ok) {
          showStatus(i18n.translateError(uRes.payload), "error");
          return;
        }
        await loadUsers();
      });
      tdAct.appendChild(btn);
      tr.appendChild(tdAct);
      tbody.appendChild(tr);
    });
  }

  async function loadBackups() {
    const res = await apiJson("/api/admin/backups");
    const tbody = document.getElementById("backups-tbody");
    tbody.textContent = "";
    if (!res.ok) return;
    const rows = res.payload.data || [];
    if (rows.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 3;
      td.textContent = i18n.t("no_records");
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }
    rows.forEach(function (b) {
      const tr = document.createElement("tr");
      [b.filename, String(b.size_bytes), new Date(b.modified_at).toLocaleString()].forEach(function (val) {
        const td = document.createElement("td");
        td.className = "mono";
        td.textContent = val;
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
  }

  function switchTab(tabName) {
    activeTab = tabName;
    document.querySelectorAll("#admin-tabs button[data-tab]").forEach(function (btn) {
      btn.classList.toggle("municipal-nav-active", btn.getAttribute("data-tab") === tabName);
    });
    const popLink = document.getElementById("admin-open-tab-link");
    if (popLink) {
      popLink.href = "/admin?tab=" + encodeURIComponent(tabName);
    }
    const showQueuePane = ["queue", "assignments", "verification"].includes(tabName);
    const noticePanel = document.getElementById("city-notice-panel");
    if (noticePanel) {
      noticePanel.hidden = tabName === "analytics";
    }
    document.getElementById("tab-queue").hidden = !showQueuePane;
    ["departments", "analytics", "audit", "users", "backups"].forEach(function (name) {
      const el = document.getElementById("tab-" + name);
      if (el) el.hidden = name !== tabName;
    });
    if (tabName === "notice") {
      loadCityNotice();
      const input = document.getElementById("city-notice-input");
      if (input) input.focus();
    }
    if (showQueuePane) {
      if (allQueueItems.length > 0) {
        applyQueueFilters();
      } else {
        loadQueue();
      }
    }
    if (tabName === "departments") renderDepartmentsCards();
    if (tabName === "analytics") loadStats();
    if (tabName === "audit") loadAuditLogs();
    if (tabName === "users") loadUsers();
    if (tabName === "backups") loadBackups();
  }

  document.addEventListener("DOMContentLoaded", async function () {
    const qTab = new URLSearchParams(window.location.search).get("tab");
    if (qTab && ["queue", "assignments", "verification", "departments", "analytics", "audit", "users", "backups"].includes(qTab)) {
      activeTab = qTab;
    }
    await i18n.init();
    await checkSession();
    if (currentUser && activeTab !== "queue") {
      switchTab(activeTab);
    }

    ["admin-search-input", "admin-status-filter", "admin-dept-filter"].forEach(function (id) {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener(id === "admin-search-input" ? "input" : "change", applyQueueFilters);
      }
    });

    i18n.onChange(function () {
      updateViewForAuth();
      if (currentUser) loadDashboardData();
    });

    document.getElementById("admin-sec-close-btn").addEventListener("click", closeSecurityAlert);
    document.getElementById("admin-sec-ack-btn").addEventListener("click", closeSecurityAlert);

    const headerAnalyticsBtn = document.getElementById("header-analytics-btn");
    if (headerAnalyticsBtn) {
      headerAnalyticsBtn.addEventListener("click", function () {
        switchTab("analytics");
      });
    }

    const scopeToggleBtn = document.getElementById("analytics-scope-toggle");
    if (scopeToggleBtn) {
      scopeToggleBtn.addEventListener("click", function () {
        analyticsScopeMode = analyticsScopeMode === "citywide" ? "auto" : "citywide";
        if (lastStats) renderAnalyticsDashboard(lastStats);
      });
    }

    async function handleDemoLogin(roleKey) {
      hideStatus();
      const res = await apiJson("/api/auth/demo-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: roleKey }),
      });
      if (!res.ok) {
        showStatus(i18n.translateError(res.payload), "error");
        return;
      }
      currentUser = res.payload.data.user;
      updateViewForAuth();
      await loadDepartments();
      await loadDashboardData();
    }

    const demoAdminBtn = document.getElementById("demo-login-admin-btn");
    if (demoAdminBtn) {
      demoAdminBtn.addEventListener("click", function () {
        handleDemoLogin("admin");
      });
    }

    const demoOfficerBtn = document.getElementById("demo-login-officer-btn");
    if (demoOfficerBtn) {
      demoOfficerBtn.addEventListener("click", function () {
        handleDemoLogin("officer");
      });
    }

    const cityNoticeForm = document.getElementById("city-notice-form");
    if (cityNoticeForm) {
      cityNoticeForm.addEventListener("submit", async function (ev) {
        ev.preventDefault();
        const titleInput = document.getElementById("city-notice-title");
        const msgInput = document.getElementById("city-notice-input");
        const title = titleInput ? titleInput.value.trim() : "";
        const message = msgInput ? msgInput.value.trim() : "";
        if (!message) return;

        const submitBtn = document.getElementById("city-notice-submit-btn");
        if (submitBtn) submitBtn.disabled = true;
        try {
          const res = await apiJson("/api/city-notice", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              title: title || "City Notice",
              message: message,
              is_active: true,
            }),
          });
          if (!res.ok) {
            showStatus(i18n.translateError(res.payload), "error");
            return;
          }
          if (msgInput) msgInput.value = "";
          if (titleInput) titleInput.value = "";
          showStatus("City Notice published to citizen feed.", "success");
          await loadCityNotice();
        } catch (err) {
          showStatus(i18n.t("err_network", { reason: err.message }), "error");
        } finally {
          if (submitBtn) submitBtn.disabled = false;
        }
      });
    }

    document.getElementById("admin-login-form").addEventListener("submit", async function (ev) {
      ev.preventDefault();
      hideStatus();
      const username = document.getElementById("login-username").value.trim();
      const password = document.getElementById("login-password").value;
      const expectedRole = document.getElementById("login-role").value || null;
      const body = { username: username, password: password };
      if (expectedRole) body.expected_role = expectedRole;

      const res = await apiJson("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        showStatus(i18n.translateError(res.payload), "error");
        return;
      }
      document.getElementById("login-password").value = "";
      if (res.payload.data.user.role === "Citizen") {
        window.location.href = "/";
        return;
      }
      currentUser = res.payload.data.user;
      updateViewForAuth();
      await loadDepartments();
      await loadDashboardData();
    });

    document.getElementById("logout-btn").addEventListener("click", async function () {
      await apiJson("/api/auth/logout", { method: "POST" });
      currentUser = null;
      hideStatus();
      updateViewForAuth();
    });

    document.getElementById("admin-tabs").addEventListener("click", function (ev) {
      const btn = ev.target.closest("button[data-tab]");
      if (!btn || btn.hidden) return;
      switchTab(btn.getAttribute("data-tab"));
    });

    document.getElementById("create-user-form").addEventListener("submit", async function (ev) {
      ev.preventDefault();
      const deptVal = document.getElementById("new-user-dept").value;
      const res = await apiJson("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          full_name: document.getElementById("new-full-name").value.trim(),
          username: document.getElementById("new-username").value.trim(),
          password: document.getElementById("new-password").value,
          role: document.getElementById("new-role").value,
          department_id: deptVal ? Number(deptVal) : null,
        }),
      });
      if (!res.ok) {
        showStatus(i18n.translateError(res.payload), "error");
        return;
      }
      ev.target.reset();
      showStatus("User created.", "success");
      await loadUsers();
    });

    document.getElementById("create-dept-form").addEventListener("submit", async function (ev) {
      ev.preventDefault();
      const res = await apiJson("/api/admin/departments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: document.getElementById("new-dept-name").value.trim(),
          description: document.getElementById("new-dept-desc").value.trim(),
        }),
      });
      if (!res.ok) {
        showStatus(i18n.translateError(res.payload), "error");
        return;
      }
      ev.target.reset();
      showStatus("Department created.", "success");
      await loadDepartments();
    });

    document.getElementById("create-backup-btn").addEventListener("click", async function () {
      const res = await apiJson("/api/admin/backups", { method: "POST" });
      if (!res.ok) {
        showStatus(i18n.translateError(res.payload), "error");
        return;
      }
      showStatus("Backup created: " + res.payload.data.filename, "success");
      await loadBackups();
    });

    document.getElementById("run-retention-btn").addEventListener("click", async function () {
      const res = await apiJson("/api/admin/maintenance/retention", { method: "POST" });
      if (!res.ok) {
        showStatus(i18n.translateError(res.payload), "error");
        return;
      }
      showStatus(
        "Retention cleanup complete: anonymized=" + res.payload.data.complaints_anonymized,
        "success"
      );
    });
  });
})();
