let nextId = 0;
let activeInfo;
let listening = false;

export function outputInfo(label, explanation) {
  if (!listening) {
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && activeInfo) { activeInfo(); event.stopPropagation(); }
    });
    listening = true;
  }
  const wrapper = document.createElement('span');
  wrapper.className = 'output-info';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'output-info-button';
  button.textContent = 'i';
  button.setAttribute('aria-label', `About ${label}`);
  button.setAttribute('aria-expanded', 'false');
  const panel = document.createElement('span');
  panel.className = 'output-info-panel';
  panel.id = `output-info-${++nextId}`;
  panel.setAttribute('role', 'tooltip');
  panel.textContent = explanation;
  panel.hidden = true;
  button.setAttribute('aria-describedby', panel.id);
  const hide = () => { panel.hidden = true; button.setAttribute('aria-expanded', 'false'); if (activeInfo === hide) activeInfo = null; };
  const show = () => { if (activeInfo && activeInfo !== hide) activeInfo(); activeInfo = hide; panel.hidden = false; button.setAttribute('aria-expanded', 'true'); };
  wrapper.addEventListener('pointerenter', (event) => { if (event.pointerType !== 'touch') show(); });
  wrapper.addEventListener('pointerleave', () => { if (document.activeElement !== button) hide(); });
  button.addEventListener('focus', show);
  button.addEventListener('blur', (event) => { if (!wrapper.matches(':hover') || event.relatedTarget) hide(); });
  button.addEventListener('click', show);
  wrapper.append(button, panel);
  return wrapper;
}
