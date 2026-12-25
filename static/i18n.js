(function () {
  "use strict";

  const STORAGE_KEY = "patchgoose_lang";
  const SUPPORTED = ["en", "hi", "mr"];
  let currentLang = "en";
  let dicts = {};
  const listeners = [];

  function interpolate(template, params) {
    if (!params) return template;
    return String(template).replace(/\{(\w+)\}/g, function (_, k) {
      return Object.prototype.hasOwnProperty.call(params, k) ? String(params[k]) : "{" + k + "}";
    });
  }

  function t(key, params) {
    const active = dicts[currentLang] || {};
    const fallback = dicts.en || {};
    const raw = Object.prototype.hasOwnProperty.call(active, key)
      ? active[key]
      : Object.prototype.hasOwnProperty.call(fallback, key)
      ? fallback[key]
      : key;
    return interpolate(raw, params);
  }

  function categoryLabel(cat) {
    return t("cat_" + cat);
  }

  function statusLabel(status) {
    const map = {
      "Open": "status_open",
      "Assigned": "status_assigned",
      "Awaiting verification": "status_awaiting_verification",
      "Closed": "status_closed",
    };
    return map[status] ? t(map[status]) : status;
  }

  function translateError(payload, fallbackMessage) {
    if (payload && payload.error_code) {
      const key = "err_" + payload.error_code;
      const active = dicts[currentLang] || {};
      const en = dicts.en || {};
      if (currentLang !== "en" && (active[key] || en[key])) {
        return t(key);
      }
      if (payload.error) return payload.error;
      if (active[key] || en[key]) return t(key);
    }
    return (payload && payload.error) || fallbackMessage || t("err_validation_error");
  }

  function applyDomTranslations() {
    document.documentElement.lang = currentLang;
    document.querySelectorAll("[data-i18n]").forEach(function (el) {
      const key = el.getAttribute("data-i18n");
      if (key) el.textContent = t(key);
    });
    document.querySelectorAll("[data-i18n-placeholder]").forEach(function (el) {
      const key = el.getAttribute("data-i18n-placeholder");
      if (key) el.placeholder = t(key);
    });
    const selector = document.getElementById("lang-select");
    if (selector && selector.value !== currentLang) {
      selector.value = currentLang;
    }
  }

  async function loadLanguageFile(lang) {
    if (dicts[lang]) return dicts[lang];
    const res = await fetch("/static/languages/" + lang + ".json?v=" + Date.now(), {
      cache: "no-store",
    });
    if (!res.ok) throw new Error("Failed to load language: " + lang);
    dicts[lang] = await res.json();
    return dicts[lang];
  }

  async function setLanguage(lang) {
    const next = SUPPORTED.includes(lang) ? lang : "en";
    await loadLanguageFile("en");
    if (next !== "en") {
      await loadLanguageFile(next);
    }
    currentLang = next;
    try {
      localStorage.setItem(STORAGE_KEY, currentLang);
    } catch (_err) {
      // Ignore storage failures in restricted contexts.
    }
    applyDomTranslations();
    listeners.forEach(function (fn) {
      try {
        fn(currentLang);
      } catch (_err) {
        // Keep other listeners running.
      }
    });
  }

  async function init() {
    let saved = "en";
    try {
      saved = localStorage.getItem(STORAGE_KEY) || "en";
    } catch (_err) {
      saved = "en";
    }
    await setLanguage(saved);
    const selector = document.getElementById("lang-select");
    if (selector) {
      selector.addEventListener("change", function () {
        setLanguage(selector.value);
      });
    }
  }

  function onChange(fn) {
    if (typeof fn === "function") listeners.push(fn);
  }

  function getLang() {
    return currentLang;
  }

  window.PatchgooseI18n = {
    init: init,
    setLanguage: setLanguage,
    getLang: getLang,
    t: t,
    categoryLabel: categoryLabel,
    statusLabel: statusLabel,
    translateError: translateError,
    applyDomTranslations: applyDomTranslations,
    onChange: onChange,
  };
})();
