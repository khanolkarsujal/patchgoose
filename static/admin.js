(function () {
  "use strict";

  const CATEGORY_LABELS = {
    potholes: "Potholes",
    garbage: "Garbage",
    broken_streetlights: "Broken Streetlights",
    water_leaks: "Water Leaks",
    drainage_flooding: "Drainage / Flooding",
    broken_sidewalks: "Broken Sidewalks",
    traffic_signals: "Traffic Signals",
    illegal_dumping: "Illegal Dumping",
    other: "Other",
  };

  function formatCategory(cat) {
    if (cat && cat.indexOf("other:") === 0) {
      return cat.slice(6).replace(/\b\w/g, function (ch) {
        return ch.toUpperCase();
      });
    }
    return CATEGORY_LABELS[cat] || cat;
  }

  function getAdminKey() {
    return document.getElementById("admin-key-input").value.trim();
  }

  function showStatus(message, type) {
    const el = document.getElementById("admin-status");
    el.textContent = message;
    el.className = "notice" + (type ? " notice-" + type : "");
    el.hidden = false;
  }

  function hideStatus() {
    const el = document.getElementById("admin-status");
    el.hidden = true;
    el.textContent = "";
  }

  async function loadQueue() {
    const key = getAdminKey();
    if (!key) {
      showStatus("Please enter the admin key.", "error");
      return;
    }
    sessionStorage.setItem("patchgoose_admin_key", key);

    try {
      const res = await fetch("/api/admin/complaints", {
        headers: { "X-Admin-Key": key },
      });
      const payload = await res.json();
      if (!res.ok || !payload.ok) {
        showStatus(payload.error || "Failed to load admin queue.", "error");
        return;
      }
      hideStatus();
      renderTable(payload.data);
    } catch (err) {
      showStatus("Network error loading queue: " + err.message, "error");
    }
  }

  function renderTable(items) {
    const tbody = document.getElementById("admin-tbody");
    tbody.textContent = "";

    if (items.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 4;
      td.textContent = "No complaints found.";
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    items.forEach(function (c) {
      const tr = document.createElement("tr");

      // Col 1: ID & Status
      const tdId = document.createElement("td");
      const idLine = document.createElement("div");
      idLine.className = "mono";
      idLine.textContent = "#" + c.id;
      tdId.appendChild(idLine);

      const statusBadge = document.createElement("span");
      statusBadge.className = "badge";
      statusBadge.textContent = c.status;
      tdId.appendChild(statusBadge);

      if (c.is_sample) {
        const sampleBadge = document.createElement("div");
        sampleBadge.className = "muted";
        sampleBadge.style.marginTop = "4px";
        sampleBadge.textContent = "Sample data";
        tdId.appendChild(sampleBadge);
      }
      tr.appendChild(tdId);

      // Col 2: Complaint
      const tdInfo = document.createElement("td");
      const catEl = document.createElement("strong");
      catEl.textContent = formatCategory(c.category) + " (Severity " + c.severity + "/5)";
      tdInfo.appendChild(catEl);

      const descEl = document.createElement("p");
      descEl.style.margin = "4px 0";
      descEl.textContent = c.description;
      tdInfo.appendChild(descEl);

      const metaEl = document.createElement("div");
      metaEl.className = "muted";
      metaEl.textContent =
        "Supporters: " + c.supporters +
        " · Reopens: " + c.reopen_count +
        (c.assignee ? " · Assignee: " + c.assignee : "");
      tdInfo.appendChild(metaEl);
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

      // Col 4: Assign & After Photo
      const tdAction = document.createElement("td");
      if (c.status === "Closed") {
        const doneText = document.createElement("span");
        doneText.className = "muted";
        doneText.textContent = "Closed via on-site verification.";
        tdAction.appendChild(doneText);
      } else {
        const form = document.createElement("form");
        form.className = "form-stack";
        form.style.gap = "8px";

        const assigneeInput = document.createElement("input");
        assigneeInput.type = "text";
        assigneeInput.placeholder = "Assignee / department";
        assigneeInput.value = c.assignee || "";
        assigneeInput.required = true;
        assigneeInput.style.padding = "7px 10px";
        assigneeInput.style.borderRadius = "8px";
        assigneeInput.style.border = "1px solid var(--border-default)";
        form.appendChild(assigneeInput);

        const photoInput = document.createElement("input");
        photoInput.type = "file";
        photoInput.accept = "image/jpeg,image/png";
        form.appendChild(photoInput);

        const saveBtn = document.createElement("button");
        saveBtn.type = "submit";
        saveBtn.className = "btn btn-primary btn-sm";
        saveBtn.textContent = "Save / Upload after photo";
        form.appendChild(saveBtn);

        form.addEventListener("submit", async function (ev) {
          ev.preventDefault();
          const key = getAdminKey();
          const fd = new FormData();
          fd.append("assignee", assigneeInput.value.trim());
          if (photoInput.files && photoInput.files[0]) {
            fd.append("after_photo", photoInput.files[0]);
          }
          saveBtn.disabled = true;
          try {
            const res = await fetch("/api/admin/complaints/" + c.id + "/assign", {
              method: "POST",
              headers: { "X-Admin-Key": key },
              body: fd,
            });
            const payload = await res.json();
            if (!res.ok || !payload.ok) {
              showStatus(payload.error || "Update failed.", "error");
              return;
            }
            showStatus("Updated complaint #" + c.id + " (" + payload.data.status + ").", "success");
            await loadQueue();
          } catch (err) {
            showStatus("Network error updating complaint: " + err.message, "error");
          } finally {
            saveBtn.disabled = false;
          }
        });

        tdAction.appendChild(form);
      }
      tr.appendChild(tdAction);
      tbody.appendChild(tr);
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    const saved = sessionStorage.getItem("patchgoose_admin_key") || "patchgoose-demo";
    document.getElementById("admin-key-input").value = saved;
    document.getElementById("load-admin-btn").addEventListener("click", loadQueue);
    loadQueue();
  });
})();
