const WA_COPY = {
  en: { head: "Civic complaint", ask: "Please review and take action." },
  hi: { head: "नागरिक शिकायत", ask: "कृपया इस पर कार्रवाई करें।" },
  mr: { head: "नागरी तक्रार", ask: "कृपया यावर कारवाई करावी." },
};

function buildComplaintText(complaint, lang = "en") {
  const copy = WA_COPY[lang] || WA_COPY.en;
  const mapUrl = `https://maps.google.com/?q=${complaint.lat},${complaint.lng}`;
  return [
    `${copy.head} #${complaint.id}`,
    `${complaint.category} | honk ${complaint.honk_level ?? complaint.severity ?? 1}`,
    complaint.location || "",
    complaint.description || "",
    mapUrl,
    complaint.photo_url || "",
    copy.ask,
  ].filter(Boolean).join("\n");
}

function openWhatsAppForward(complaint, lang = "en", phone = "") {
  const text = encodeURIComponent(buildComplaintText(complaint, lang));
  const base = phone ? `https://wa.me/${phone}` : "https://wa.me/";
  window.open(`${base}?text=${text}`, "_blank", "noopener,noreferrer");
}
