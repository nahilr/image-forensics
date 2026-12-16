// Shared by the worker and the tab strip, in processing order.
export const statisticalOutputs = {
  fft: {
    name: "browser_2d_fft_spectrum.png", label: "2D FFT Frequency Spectrum",
    category: "Frequency Analysis", kind: "spectrum", comparable: false,
    description: "Combined frequency spectrum from source-resolution tiles. Periodic peaks mark structure in the scene and are not by themselves evidence of manipulation.",
  },
  radial: {
    name: "browser_radial_power.png", label: "Radial power",
    category: "Frequency Analysis", kind: "spectrum", comparable: false,
    description: "Mean power by distance from zero frequency, up to 0.5 cycles/pixel. DC is excluded. Higher frequencies represent finer detail. Power is relative to the strongest bin.",
  },
  directional: {
    name: "browser_directional_power.png", label: "Directional power",
    category: "Frequency Analysis", kind: "spectrum", comparable: false,
    description: "Mean power in 5° bins within the same frequency disk. Angles describe the direction of intensity change clockwise from horizontal, perpendicular to visible stripes. Power is relative to the strongest bin.",
  },
  local: {
    name: "browser_local_spectra.png", label: "Local spectra",
    category: "Frequency Analysis", kind: "spectrum", comparable: false,
    description: "Spectra for up to 16 tiles sampled across the source image. Each panel labels its top-left pixel and uses the same power scale.",
  },
};

export const jpegOutputs = {
  bag: {
    name: "browser_block_grid_map.png", label: "JPEG Block Grid",
    category: "Compression Grid", kind: "map",
    description: "Block-phase mismatch map. Deviations can indicate recompression or splicing, but textured scene regions can also vary.",
  },
  dct: {
    name: "browser_dct_energy_map.png", label: "8×8 DCT Coefficient Energy",
    category: "Compression Grid", kind: "map",
    description: "Dequantized AC energy map from the first JPEG component and a periodicity scan of its stored quantized AC coefficients.",
  },
  ghost: {
    name: "browser_jpeg_ghost_map.png", label: "JPEG Recompression Minima",
    category: "Recompression Analysis", kind: "map",
    description: "Largest measured local minimum across the available JPEG grid offsets. Scene detail can produce similar minima.",
  },
  ghostQuality: {
    name: "browser_jpeg_ghost_quality_map.png", label: "Per-block quality map",
    category: "Recompression Analysis", kind: "map",
    description: "Strongest local recompression minimum per complete 16 × 16 block on the native grid. Colors encode quality from low to high. Dimmed blocks have no measured minimum.",
  },
};
