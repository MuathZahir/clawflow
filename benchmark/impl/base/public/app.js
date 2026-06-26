// Optional: emit a clawflow runtime marker. Safe no-op if unused.
function clawflowMarker(feature, name, phase, data = {}) {
  console.info("[clawflow:marker]", JSON.stringify({ feature, name, phase, data }));
}
window.clawflowMarker = clawflowMarker;

// Feature code goes here.
