const WA_COPY = {
  en: { head: "Civic complaint", ask: "Please review and take action.", ward: "Ward" },
  hi: { head: "नागरिक शिकायत", ask: "कृपया इस पर कार्रवाई करें।", ward: "वार्ड" },
  mr: { head: "नागरी तक्रार", ask: "कृपया यावर कारवाई करावी.", ward: "प्रभाग" },
};

let pmcWardsPromise = null;

function sanitizePhone(phone) {
  return String(phone || "").replace(/\D/g, "");
}

function loadPmcWards() {
  if (pmcWardsPromise) return pmcWardsPromise;
  if (typeof fetch !== "function") {
    pmcWardsPromise = Promise.resolve([]);
    return pmcWardsPromise;
  }
  pmcWardsPromise = fetch("/static/pmc-wards.json")
    .then((res) => (res.ok ? res.json() : []))
    .then((data) => (Array.isArray(data) ? data : []))
    .catch(() => []);
  return pmcWardsPromise;
}

function formatWardLine(wardEntry, copy) {
  if (!wardEntry) return "";
  const parts = [wardEntry.ward, wardEntry.sub_ward].filter(Boolean).join(" — ");
  const corp = wardEntry.corporator ? ` | ${wardEntry.corporator}` : "";
  return parts ? `${copy.ward}: ${parts}${corp}` : "";
}

function buildComplaintText(complaint, lang = "en", wardEntry = null) {
  const copy = WA_COPY[lang] || WA_COPY.en;
  const mapUrl = `https://maps.google.com/?q=${complaint.lat},${complaint.lng}`;
  return [
    `${copy.head} #${complaint.id}`,
    `${complaint.category} | honk ${complaint.honk_level ?? complaint.severity ?? 1}`,
    formatWardLine(wardEntry, copy),
    complaint.location || "",
    complaint.description || "",
    mapUrl,
    complaint.photo_url || "",
    copy.ask,
  ].filter(Boolean).join("\n");
}

function openWhatsAppForward(complaint, lang = "en", phone = "", wardEntry = null) {
  const digits = sanitizePhone(phone || (wardEntry && wardEntry.phone) || "");
  const text = encodeURIComponent(buildComplaintText(complaint, lang, wardEntry));
  const base = digits ? `https://wa.me/${digits}` : "https://wa.me/";
  window.open(`${base}?text=${text}`, "_blank", "noopener,noreferrer");
}

function createWardPicker(onSelect) {
  const wrap = document.createElement("div");
  wrap.className = "wa-ward-picker";

  const select = document.createElement("select");
  select.className = "lang-select";
  select.setAttribute("aria-label", "Select PMC ward");

  const defaultOpt = document.createElement("option");
  defaultOpt.value = "";
  defaultOpt.textContent = "All / General share";
  select.appendChild(defaultOpt);

  let wards = [];
  loadPmcWards().then((list) => {
    wards = list;
    list.forEach((entry, idx) => {
      const opt = document.createElement("option");
      opt.value = String(idx);
      const label = [entry.ward, entry.sub_ward].filter(Boolean).join(" — ");
      opt.textContent = entry.whatsapp_verified === false ? `${label} (unverified)` : label;
      select.appendChild(opt);
    });
  });

  function getSelectedWard() {
    if (select.value === "") return null;
    return wards[Number(select.value)] || null;
  }

  select.addEventListener("change", () => {
    if (typeof onSelect === "function") {
      onSelect(getSelectedWard());
    }
  });

  wrap.appendChild(select);
  wrap.getSelectedWard = getSelectedWard;
  return wrap;
}

if (typeof window !== "undefined") {
  window.WA_COPY = WA_COPY;
  window.loadPmcWards = loadPmcWards;
  window.buildComplaintText = buildComplaintText;
  window.openWhatsAppForward = openWhatsAppForward;
  window.createWardPicker = createWardPicker;
}
