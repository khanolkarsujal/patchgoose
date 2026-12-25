(function () {
  "use strict";

  const reducedMotionQuery = window.matchMedia
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : { matches: false };

  function prefersReducedMotion() {
    return Boolean(reducedMotionQuery && reducedMotionQuery.matches);
  }

  function animateCounter(el) {
    if (!el || prefersReducedMotion()) return;
    const raw = (el.textContent || "").trim();
    if (!raw || el.getAttribute("data-pg-counted") === raw) return;

    const match = raw.match(/^(-?\d+(?:\.\d+)?)(.*)$/);
    if (!match) return;

    const target = Number(match[1]);
    const suffix = match[2] || "";
    if (!Number.isFinite(target)) return;

    el.setAttribute("data-pg-counted", raw);
    if (target === 0) return;

    const decimals = match[1].includes(".") ? match[1].split(".")[1].length : 0;
    const duration = 560;
    const start = performance.now();

    function step(now) {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      const current = target * eased;
      el.textContent =
        (decimals > 0 ? current.toFixed(decimals) : String(Math.round(current))) + suffix;
      if (progress < 1) {
        window.requestAnimationFrame(step);
      } else {
        el.textContent = raw;
      }
    }

    window.requestAnimationFrame(step);
  }

  let io = null;

  function ensureObserver() {
    if (io || prefersReducedMotion() || !("IntersectionObserver" in window)) return io;
    io = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          const el = entry.target;
          el.classList.add("is-visible");
          io.unobserve(el);
        });
      },
      { threshold: 0.06, rootMargin: "0px 0px -20px 0px" }
    );
    return io;
  }

  function markRevealElements(selector, scope) {
    const root = scope || document;
    const nodes = root.querySelectorAll(selector);
    if (!nodes.length) return;

    const observer = ensureObserver();
    nodes.forEach(function (el, idx) {
      if (el.getAttribute("data-pg-reveal-bound") === "1") return;
      el.setAttribute("data-pg-reveal-bound", "1");

      if (prefersReducedMotion()) {
        el.classList.add("pg-reveal", "is-visible");
        return;
      }

      const delay = Math.min(idx % 8, 7) * 45;
      el.style.setProperty("--pg-delay", delay + "ms");
      el.classList.add("pg-reveal");

      const rect = el.getBoundingClientRect();
      const inView = rect.top < window.innerHeight * 0.96 && rect.bottom > 0;
      if (inView || !observer) {
        window.requestAnimationFrame(function () {
          el.classList.add("is-visible");
        });
      } else {
        observer.observe(el);
      }
    });
  }

  function animateDynamicContainer(container) {
    if (!container) return;
    markRevealElements(".card, .stat-card, .role-card, .sidebar-item, tr", container);
    container.querySelectorAll(".stat-value").forEach(animateCounter);
    container.querySelectorAll(".bar-fill").forEach(function (bar) {
      if (prefersReducedMotion() || bar.getAttribute("data-pg-bar") === "1") return;
      bar.setAttribute("data-pg-bar", "1");
      bar.classList.add("pg-bar-animate");
    });
  }

  function watchDynamicLists() {
    if (!("MutationObserver" in window)) return;
    const ids = [
      "complaints-list",
      "departments-cards",
      "stats-grid",
      "analytics-kpi-grid",
      "analytics-status",
      "analytics-category",
      "analytics-severity",
      "analytics-department",
      "analytics-priority-list",
      "analytics-verifications-list",
      "map-sidebar-list",
      "admin-tbody",
    ];

    ids.forEach(function (id) {
      const el = document.getElementById(id);
      if (!el) return;
      animateDynamicContainer(el);
      const mo = new MutationObserver(function () {
        animateDynamicContainer(el);
      });
      mo.observe(el, { childList: true });
    });
  }

  function watchVisibilityTransitions() {
    if (!("MutationObserver" in window) || prefersReducedMotion()) return;
    const targets = document.querySelectorAll(
      ".modal-backdrop, #tab-queue, #tab-departments, #tab-analytics, #tab-audit, #tab-users, #tab-backups, [data-section]"
    );
    targets.forEach(function (el) {
      const mo = new MutationObserver(function () {
        if (el.hidden) {
          el.classList.remove("pg-panel-enter");
          return;
        }
        el.classList.remove("pg-panel-enter");
        void el.offsetWidth;
        el.classList.add("pg-panel-enter");
        if (el.id === "tab-analytics") {
          el.querySelectorAll(".stat-value").forEach(function (sv) {
            sv.removeAttribute("data-pg-counted");
            animateCounter(sv);
          });
          el.querySelectorAll(".bar-fill").forEach(function (bar) {
            bar.classList.remove("pg-bar-animate");
            void bar.offsetWidth;
            bar.classList.add("pg-bar-animate");
          });
        }
      });
      mo.observe(el, { attributes: true, attributeFilter: ["hidden"] });
    });
  }

  function init() {
    document.body.classList.add("pg-page-enter");

    markRevealElements(
      ".hero-split > *, .role-card, .auth-panel, .municipal-header-card, .municipal-sidebar, .map-card, .map-toolbar, .map-sidebar"
    );
    document.querySelectorAll(".stat-value").forEach(animateCounter);

    watchDynamicLists();
    watchVisibilityTransitions();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.PatchgooseMotion = {
    animateCounter: animateCounter,
    reveal: markRevealElements,
  };
})();
