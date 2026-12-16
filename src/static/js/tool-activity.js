// Independent jobs can share a row or tab. Keep their targets across tab rebuilds.
const activities = new Map();

export function syncTabBusy(tab) {
  if (!tab) return;
  for (const jobs of activities.values()) {
    for (const targets of jobs.values()) {
      if (targets.includes(tab.id)) {
        tab.setAttribute("aria-busy", "true");
        return;
      }
    }
  }
  tab.removeAttribute("aria-busy");
}

export function setToolBusy(key, busy, source = "analysis", sections = []) {
  const id = key === "keypoint" ? "keypoint-copy-move" : key;
  const jobs = activities.get(key) ?? new Map();
  const previous = jobs.get(source) ?? [];
  const targets = busy ? [`nav-tab-${id}`, ...sections] : [];
  if (busy) jobs.set(source, targets);
  else jobs.delete(source);
  if (jobs.size) activities.set(key, jobs);
  else activities.delete(key);
  for (const target of new Set([...previous, ...targets])) {
    syncTabBusy(document.getElementById(target));
  }
}


export function setRunButtonBusy(button, busy) {
  if (!button) return;
  const label = button.querySelector("span") ?? button;
  if (!button.dataset.idleLabel) button.dataset.idleLabel = label.textContent.trim();
  const text = busy ? "Running…" : button.dataset.idleLabel;
  if (label.textContent.trim() !== text) label.textContent = text;
  if (busy) button.setAttribute("aria-busy", "true");
  else button.removeAttribute("aria-busy");
}
