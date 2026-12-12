// Shared by the worker and the tab strip, in processing order.
export const statisticalOutputs = {
  fft: {
    name: "browser_2d_fft_spectrum.png", label: "2D FFT Frequency Spectrum",
    category: "Frequency Analysis", kind: "spectrum", comparable: false,
    description: "Combined frequency spectrum from source-resolution tiles. Periodic peaks mark structure in the scene and are not by themselves evidence of manipulation.",
  },
  pca: {
    name: "browser_pca_pc3.png", label: "Third Principal Color Component (PC3)",
    category: "Color Decomposition", kind: "map", comparable: true,
    description: "Third principal color component, isolating weaker color variation and noise that the first two components hide.",
  },
  bag: {
    name: "browser_block_grid_map.png", label: "JPEG 8×8 Block Grid",
    category: "Compression Grid", kind: "map",
    description: "Block-phase mismatch map. Deviations can indicate recompression or splicing, but textured scene regions can also vary.",
  },
  dct: {
    name: "browser_dct_energy_map.png", label: "8×8 DCT Coefficient Energy",
    category: "Compression Grid", kind: "map",
    description: "Dequantized AC energy map from the first JPEG component and a periodicity scan of its stored quantized AC coefficients.",
  },
  ghost: {
    name: "browser_jpeg_ghost_map.png", label: "Lower-Quality JPEG Recompression Minima",
    category: "Recompression Analysis", kind: "map",
    description: "Largest lower-quality minimum cluster across 64 JPEG grid offsets. Scene detail can produce similar minima.",
  },
  lsb: {
    name: "browser_lsb_bitplane0.png", label: "RGB Least-Significant Bit Planes",
    category: "Bit-Plane Analysis", kind: "bitplane",
    description: "Least-significant-bit planes. Structure can suggest embedding, but lossy compression and resampling also alter these bits.",
  },
};
