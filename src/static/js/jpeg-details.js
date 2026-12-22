const markers = {
  D8: "SOI · Start of image", D9: "EOI · End of image", DA: "SOS · Start of scan",
  DB: "DQT · Quantization tables", C4: "DHT · Huffman tables", DD: "DRI · Restart interval",
  FE: "COM · Comment", CC: "DAC · Arithmetic conditioning", DC: "DNL · Number of lines",
};

export function markerLabel(code) {
  if (markers[code]) return markers[code];
  const n = parseInt(code, 16);
  if (n >= 224 && n <= 239) return 'APP' + (n - 224) + ' · Application data';
  if (n >= 208 && n <= 215) return 'RST' + (n - 208) + ' · Restart';
  if (n >= 192 && n <= 207 && n !== 200) return 'SOF' + (n - 192) + ' · Frame header';
  return 'Other marker';
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function jpegOverview(jpeg) {
  const root = element('div', null, 'jpeg-overview');
  const facts = element('div', null, 'jpeg-facts');
  const size = jpeg.frame_dimensions;
  for (const [label, value] of [
    ['Frame', size && size.width + ' × ' + size.height], ['Coding', jpeg.coding_mode],
    ['Subsampling', jpeg.subsampling], ['Components', jpeg.component_count],
    ['Scans', jpeg.scan_count], ['Huffman segments', jpeg.dht_count],
    ['Restart interval (MCUs)', jpeg.restart_interval], ['After EOI', jpeg.eoi_offset >= 0 ? jpeg.trailing_bytes.toLocaleString() + ' B' : 'EOI missing'],
  ]) {
    if (value == null) continue;
    const item = element('div', label);
    item.append(element('strong', value));
    facts.append(item);
  }
  root.append(facts);
  if (jpeg.structure_warning) root.append(element('p', jpeg.structure_warning, 'text-amber-400'));
  if (jpeg.app_segments?.length) root.append(element('p', jpeg.app_segments.join(' · ')));
  const details = element('details', null, 'jpeg-dqt-card');
  const entries = jpeg.markers || [];
  const total = jpeg.marker_count ?? entries.length;
  details.append(element('summary', 'Marker sequence · ' + total.toLocaleString()));
  details.addEventListener('toggle', () => {
    if (!details.open) return;
    const filter = element('input');
    filter.type = 'search';
    filter.placeholder = 'Filter by name, code or byte offset';
    filter.setAttribute('aria-label', 'Filter JPEG markers');
    const status = element('p');
    const list = element('div', null, 'jpeg-markers');
    const rows = entries.map(({marker, offset}) => ['FF' + marker, markerLabel(marker), offset]);
    function update() {
      const query = filter.value.trim().toLowerCase();
      const matches = rows.filter(row => row.join(' ').toLowerCase().includes(query));
      status.textContent = matches.length + ' matches · offsets in bytes' +
        (total > rows.length ? ' · first ' + rows.length + ' markers only' : '');
      list.replaceChildren();
      list.scrollTop = 0;
      for (const [code, name, offset] of matches) {
        const row = element('div');
        row.append(element('code', code), element('span', name), element('code', offset));
        list.append(row);
      }
    }
    filter.oninput = update;
    details.append(filter, status, list);
    update();
  }, {once: true});
  root.append(details);
  return root;
}
