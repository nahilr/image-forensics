const stops = {
  viridis: [0x440154, 0x3b528b, 0x21918c, 0x5ec962, 0xfde725],
  inferno: [0x000004, 0x57106e, 0xbc3754, 0xf98c0a, 0xfcffa4],
  magma: [0x000004, 0x51127c, 0xb73779, 0xfc8961, 0xfcfdbf],
  jet: [0x000080, 0x0080ff, 0x80ff80, 0xff8000, 0x800000],
  cyan: [0x000000, 0x06b6d4, 0xffffff],
  grayscale: [0x000000, 0xffffff],
};

export function heatmapColors(name) {
  const anchors = Object.hasOwn(stops, name) ? stops[name] : stops.viridis;
  return Array.from({ length: 256 }, (_, value) => {
    const position = value * (anchors.length - 1) / 255;
    const index = Math.min(Math.floor(position), anchors.length - 2);
    const weight = position - index;
    return [16, 8, 0].map(shift => {
      const low = (anchors[index] >>> shift) & 255;
      const high = (anchors[index + 1] >>> shift) & 255;
      return Math.round(low + (high - low) * weight);
    });
  });
}
