/**
 * Structured, legible "About this tool" documentation for every workspace and subtab.
 * Keeps explanations out of floating (i) tooltips and presents scope, usage, and limits clearly.
 */

export const toolAboutEntries = {
  "meta-tab-summary": {
    scope: "Summary & GPS",
    summary: "Summarizes file format (detected from magic bytes rather than the filename), camera and software declarations, timestamps, JPEG quality estimates, structural warnings, cryptographic digests, and an OpenStreetMap preview when valid GPS coordinates are present.",
    howToRead: [
      "Check JPEG quality estimates, bytes following the primary image terminator (EOI/IEND), C2PA manifest presence, and thumbnail correlation first.",
      "Compare MD5, SHA-1, and SHA-256 digests of the original bytes to confirm exact file identity across copies or references.",
      "Inspect GPS coordinates and open the external map link when geolocation tags are recorded.",
    ],
    limits: [
      "Metadata tags and quantization tables can be stripped, rewritten, or shared across unrelated cameras and editors.",
      "Cryptographic hashes verify byte identity, not whether the image content itself is authentic.",
    ],
  },
  "meta-tab-tags": {
    scope: "EXIF / XMP / IPTC",
    summary: "Parses embedded metadata without value translation and keeps each source separate: EXIF directories (IFD0, Capture settings, GPS, IFD1, Interoperability), XMP namespaces, native IPTC IIM records, ICC headers, JFIF headers, and PNG IHDR.",
    howToRead: [
      "For JPEG and PNG files, parsing stops at the primary image terminator so appended trailing data cannot spoof metadata.",
      "Use the search box to filter across source names, category headings, full tag paths, and tag values.",
      "Cross-check EXIF timestamps and creator software against XMP and IPTC duplicates for inconsistencies.",
    ],
    limits: [
      "Any metadata field can be added, modified, or stripped by editing tools and social platforms.",
      "Tags without a recognized source prefix appear under Unspecified source.",
    ],
  },
  "meta-tab-structure": {
    scope: "Embedded thumbnail",
    summary: "Compares the embedded IFD1 EXIF thumbnail against the decoded primary image by evaluating 0°/90°/180°/270° rotations and horizontal mirroring, then center-cropping the primary image to match the thumbnail's aspect ratio.",
    howToRead: [
      "Choose Decoded image (center-cropped aligned primary) or Original image (full uploaded image) with the Reference selector.",
      "Switch between Compare (RGB difference ×6, raw difference, Split wipe, or Blend overlay), Side-by-side, Embedded thumbnail, and Primary image views.",
      "Review luminance correlation, mean/max pixel differences, rotation, mirroring, and threshold percentages in the metrics summary below the preview.",
    ],
    limits: [
      "Low correlation or visual differences commonly arise from ordinary cropping, camera preview pipelines, or edited metadata rather than localized tampering.",
    ],
  },
  "container-chunks": {
    scope: "PNG and WebP structure",
    summary: "Lists top-level chunks in file order. Offsets start at zero. Payload sizes exclude chunk headers, PNG checksums and WebP padding.",
    howToRead: ["Filter by chunk name or byte offset. Repeated image chunks are common."],
    limits: ["The list stops at an unreadable boundary and retains up to 4,096 entries. Chunk presence alone does not validate the contents."],
  },
  "meta-tab-jpeg": {
    scope: "JPEG structure",
    summary: "Walks the raw JPEG marker stream—reporting coding mode, chroma subsampling, scan count, DHT segments, restart intervals, APP markers, comments, zigzag quantization tables (DQT), and service/encoder compatibility heuristics.",
    howToRead: [
      "Estimated quality (~Q) is shown only when a table uniquely matches a scaled IJG standard table; custom or redefined tables remain unclassified.",
      "Photoshop-compatible preset matches identify tables matching Pillow's documented Photoshop preset pairs.",
    ],
    limits: [
      "Standard and preset quantization tables are reused across many libraries, cameras, and web platforms, so compatibility heuristics cannot attribute a specific creator tool.",
    ],
  },
  "meta-tab-pixels": {
    scope: "Color profile (ICC)",
    summary: "Extracts an embedded RGB ICC color profile (JPEG APP2, PNG iCCP, or WebP ICCP up to 4 MiB), reads its header metadata, and converts pixel samples to sRGB using LittleCMS (relative colorimetric intent).",
    howToRead: [
      "Displays three side-by-side panels at source resolution: unconverted RGB (left), ICC-converted sRGB (center), and an 8× amplified RGB difference map (right).",
      "Inspect the status line for changed pixel count, profile description, color space, PCS, version, and rendering intent.",
    ],
    limits: [
      "Non-RGB profiles (such as CMYK) are excluded because browser-decoded RGB cannot represent their original channels.",
      "Browser decoding and alpha premultiplication alter sampled pixels, so this does not replicate a specific desktop editor's color pipeline.",
    ],
  },
  "meta-tab-c2pa": {
    scope: "C2PA credentials",
    summary: "Reads embedded Content Credentials (C2PA JUMBF manifest stores) locally in your browser using the Content Authenticity Initiative SDK. Remote manifest fetching and OCSP revocation checks are disabled.",
    howToRead: [
      "Embedded claims load automatically when present or when you open this subtab.",
      "Optionally supply a local PEM certificate file to evaluate signer trust against your own trusted root anchors.",
    ],
    limits: [
      "Trust evaluation depends entirely on the PEM anchors you supply and does not check certificate revocation.",
      "A valid signature verifies who signed a claim; it cannot establish that the underlying claims or media are truthful.",
    ],
  },

  "steg-tab-overview": {
    scope: "Overview",
    summary: "Inspects the original file bytes for container boundaries, trailing data after the primary image terminator, ancillary chunks, embedded file signatures, byte entropy, and stored sample statistics. Scanning starts locally when you open Steganography.",
    howToRead: [
      "Review the summary line for byte size, container end offset, trailing byte count, and candidate signature count.",
      "Switching between Steganography subtabs preserves the completed scan and any extracted outputs.",
    ],
    limits: [
      "Trailing data and signature hits frequently come from normal MPF auxiliary images, camera previews, or binary coincidence.",
      "A clean scan cannot rule out hidden content.",
    ],
  },
  "steg-tab-planes": {
    scope: "Bit planes",
    summary: "Extracts individual bit planes (bit 0 = least significant through bit 7 = most significant) directly from uncompressed 8-bit RGB/RGBA PNG scanlines or 24/32-bit Windows BMP pixels, bypassing browser color management.",
    howToRead: [
      "Choose channel layout (RGB, BGR, individual R/G/B/A, or RGBA), bit position, row/column traversal, and MSB/LSB bit packing.",
      "Inspect the rendered plane image or download the packed binary bytes (incomplete trailing bits are omitted).",
    ],
    limits: [
      "Unavailable for lossy formats such as JPEG or indexed/16-bit PNGs.",
      "Random-looking LSB planes are normal in camera noise, film grain, and dithered graphics.",
    ],
  },
  "steg-tab-hidden": {
    scope: "Hidden pixels",
    summary: "Exposes pixel data hidden from ordinary display: stored RGB values beneath transparent alpha pixels in PNG and WebP, or encoded MCU padding extending outside the visible JPEG frame (SOF0, SOF1, and SOF2).",
    howToRead: [
      "Visible or opaque pixels are masked to black so hidden RGB values and edge padding stand out clearly.",
      "For 16-bit PNGs, stored values are scaled down to 8-bit display precision.",
    ],
    limits: [
      "Transparent RGB pixels often retain harmless background color or editor alpha-premultiplication leftovers.",
      "Out-of-frame JPEG edge values depend on decoder padding behavior and usually reflect normal encoder MCU alignment.",
    ],
  },
  "steg-tab-stats": {
    scope: "LSB statistics",
    summary: "Evaluates Sample Pairs and RS (Regular/Singular) estimators on uncompressed RGB/RGBA PNG and BMP samples, plus blue-channel LSB Pairs-of-Values χ²/dof statistics directly on 8-bit PNG scanlines (including pixels under alpha). For JPEGs, reports stored AC coefficient counts.",
    howToRead: [
      "RS and Sample Pairs estimate random spatial LSB replacement proportions under specific embedding assumptions.",
      "χ²/dof tests whether adjacent (2k, 2k+1) blue-channel sample counts are unusually equalized.",
    ],
    limits: [
      "Quantization, tone curves, dithering, and prior lossy processing can trigger elevated readings.",
      "These indicators cannot detect adaptive, encrypted-channel, or transform-domain payloads and never prove a payload exists.",
    ],
  },
  "steg-tab-embedded": {
    scope: "Strings & streams",
    summary: "Lists container end boundaries, trailing byte ranges, ancillary PNG chunks, and embedded file signatures alongside a searchable, paginated table of printable Windows-1252/ASCII sequences (4+ characters) with raw file byte offsets.",
    howToRead: [
      "Click View bytes on any range or click any byte offset in the strings table to jump directly to that location in the Hex viewer.",
      "Filter strings by URLs/emails, software identifiers, or provenance markers; long strings can be downloaded in full.",
    ],
    limits: [
      "Short printable runs and header byte sequences frequently occur by chance inside compressed image streams.",
      "Recognized software or provenance terms (such as Photoshop or C2PA) are investigative leads, not proof of editing.",
    ],
  },
  "steg-tab-carrier": {
    scope: "Steghide carrier",
    summary: "Attempts native browser-side Steghide extraction against compatible baseline JPEG or uncompressed Windows BMP carriers using a passphrase you provide (including an empty passphrase).",
    howToRead: [
      "Enter a candidate passphrase and click Try extraction; recovered payloads appear below with SHA-256 and a hex/signature preview.",
      "Passphrases are kept in memory only for the attempt and are never saved to local case storage or exported reports.",
    ],
    limits: [
      "A failed extraction is inconclusive because a different passphrase or embedding tool may have been used.",
      "A verified CRC confirms payload integrity only and does not establish who embedded the data.",
    ],
  },
  "steg-tab-hex": {
    scope: "Hex & entropy",
    summary: "Plots Shannon byte entropy (0–8 bits per byte) across sequential file blocks from start to finish and provides a 256-byte hexadecimal and ASCII viewer at exact decimal offsets.",
    howToRead: [
      "Select a block or drag across the chart to set the offset and length. The readout shows the range of block entropies.",
      "Use the jump selector to inspect container boundaries, trailing payloads, PNG chunks, or signature matches, or enter any decimal offset and byte length.",
      "Use Previous 256 / Next 256 to step sequentially through raw container headers and trailers.",
    ],
    limits: [
      "Compressed image data (JPEG scans, DEFLATE-compressed PNG IDAT, WebP VP8/VP8L) naturally approaches 7.5–8.0 bits/byte entropy.",
    ],
  },

  "magnifier": {
    scope: "Interactive loupe",
    summary: "Enlarges source pixels using nearest-neighbor sampling (2× to 64×) with optional real-time local contrast and edge filters and a persistent pixel readout.",
    howToRead: [
      "Hover or tap to sample a pixel. The ring marks the sampled pixel and the readout persists with the last sampled coordinates and RGB values when leaving the image.",
      "Click Lock loupe position to freeze the target pixel while switching zoom levels or filters. Press Escape to unlock, and use Arrow keys on the focused canvas to step 1 px (Shift + Arrow for 10 px).",
      "When a comparison image (B) is selected, Δ RGB shows the absolute channel difference between A and B at the sampled pixel.",
      "Try Histogram equalization or Laplacian edges to reveal subtle compositing boundaries or mismatched block noise.",
    ],
    limits: [
      "Enhancements run only on the local loupe crop (skipping fully transparent pixels) and amplify normal sensor grain and JPEG ringing alongside potential edits.",
    ],
  },

  "sweep-tab-slice": {
    scope: "Level sweep",
    summary: "Stretches a narrow tonal window (controlled by Slice position and Window width over RGB or Luminance) across the full 0–255 display range, exposing faint transitions, shadow detail, banding, and hidden watermarks.",
    howToRead: [
      "Hold Shift and scroll the mouse wheel over the image to sweep smoothly across brightness levels.",
      "Watch the luma histogram under Window width to track where the active window sits across shadows, midtones, and highlights.",
      "Look for abrupt noise discontinuities, rectangular patch boundaries, or mismatched gradients inside uniform areas.",
    ],
    limits: [
      "Tight windows strongly amplify natural compression banding, posterization, and ordinary shadow noise.",
    ],
  },
  "sweep-tab-adjust": {
    scope: "Tone adjustments",
    summary: "Applies global Brightness (−100 to +100), Contrast (0–3×), and Gamma (0.1–3.0) curves across RGB channels while preserving alpha transparency, with one-click Auto Levels (1st–99th luminance quantile stretch).",
    howToRead: [
      "Use Compare in the header to wipe between the original and adjusted image, or adjust Layer opacity to blend the output.",
      "Uncheck Reset adjustments on image change to evaluate multiple images under identical tonal settings.",
    ],
    limits: [
      "Global curves boost existing tonal differences and quantization steps evenly; they do not separate intentional edits from lighting variation.",
    ],
  },

  "color-view-gradient": {
    scope: "Luminance gradient",
    summary: "Computes central horizontal and vertical luminance differences (dx, dy) with optional pre-smoothing and maps them as a normal map, directional relief, or gradient angle visualization.",
    howToRead: [
      "Normal map encodes slope direction as RGB hues. Directional relief simulates shading from an adjustable light angle. Gradient angle maps slope direction around the color wheel.",
      "Increase Smoothing radius to suppress pixel noise and compare broader lighting planes across surfaces.",
      "Cross-check suspicious discontinuities against Noise analysis and Error level analysis.",
    ],
    limits: [
      "Surface texture, depth edges, cast shadows, and specular highlights all alter local gradients naturally.",
    ],
  },
  "color-view-edge": {
    scope: "Edge strength",
    summary: "Maps local root-mean-square luminance gradient magnitude across an adjustable window radius and smoothing radius to highlight sharpness changes, blurring, and compositing boundaries.",
    howToRead: [
      "Window radius 0 shows raw per-pixel gradient magnitude; larger radii average energy locally to reveal smooth versus crisp regions.",
      "Use View options → Measure region on any aligned view to compare regional edge strength against the full image.",
      "Raw mean, RMS, 95th percentile, and peak statistics are independent of display gain and palette.",
    ],
    limits: [
      "Depth of field, motion blur, textured backgrounds, and JPEG compression naturally create large differences in local edge strength.",
    ],
  },
  "color-view-channels": {
    scope: "Color channels",
    summary: "Isolates individual RGB, Alpha, or YCbCr components (Y, Cb, Cr) with optional single bit-plane slicing (0–7, or 8 for all bits) and Heat, Gray, or Cyan display palettes.",
    howToRead: [
      "Show in color isolates red, green or blue. Cb ranges from yellow to blue and Cr from green to red. Neutral chroma is gray. Turn it off for grayscale intensity. Luminance always uses grayscale.",
      "Check Cb and Cr chroma channels for pasted objects with mismatched color noise, chroma bleeding, or blocky subsampling boundaries.",
      "Compare channel histograms and standard deviations when inspecting color-cast adjustments or hidden channel anomalies.",
    ],
    limits: [
      "JPEG images commonly subsample chroma (e.g., 4:2:0), producing natural 2×2 or 16×16 blockiness in Cb and Cr on unedited photos.",
    ],
  },

  "noise-view-median": {
    scope: "Median residual",
    summary: "Subtracts a separable median filter (3×3, 5×5, or 7×7 kernel) from the image to suppress smooth scene tones and isolate high-frequency sensor grain, noise texture, and fine edges.",
    howToRead: [
      "Compare regions of similar brightness and focus: airbrushed, blurred, or AI-inpainted regions often appear unusually smooth, while spliced patches may show coarser or finer grain.",
      "Increase Amplitude or toggle Equalize histogram to inspect faint grain differences in flat backgrounds.",
    ],
    limits: [
      "Sharp object edges, fine textures (hair, foliage, fabric), shadows, and out-of-focus bokeh naturally produce different residual amplitudes.",
    ],
  },
  "noise-view-residual-variance": {
    scope: "Residual variance",
    summary: "Measures the blockwise variance (levels²) of the median-filter residual inside non-overlapping 16×16, 32×32, or 64×64 windows and flags statistical outliers above median + 3 × 1.4826 × MAD.",
    howToRead: [
      "Review summary statistics (Mean, Max, SD, Outlier cutoff) and the top ranked blocks in the table below the image.",
      "Click any block origin coordinate in the table to outline that exact window on the canvas; ★ marks blocks exceeding the robust outlier cutoff.",
    ],
    limits: [
      "High-contrast edges, intricate textures, and JPEG ringing naturally elevate block residual variance and often populate the top-ranked blocks.",
    ],
  },
  "noise-view-laplacian": {
    scope: "High-pass (Laplacian)",
    summary: "Applies a 3×3 discrete Laplacian high-pass filter to highlight abrupt pixel-to-pixel transitions, double-edge halos, sharpening artifacts, and compositing seams.",
    howToRead: [
      "Compare edge crispness and sharpening halos around subjects against background objects at a similar focal distance.",
      "Adjust Amplitude and Layer opacity to inspect faint boundary transitions against the original image.",
    ],
    limits: [
      "In-focus natural edges and high-ISO grain respond strongly to Laplacian filtering even in unedited photographs.",
    ],
  },
  "noise-view-variance": {
    scope: "Local variance",
    summary: "Computes 3×3 neighborhood intensity variance at every pixel to visualize local micro-contrast, grain density, and texture transitions across the frame.",
    howToRead: [
      "Look for unnaturally uniform patches inside textured regions (consistent with cloning, healing, or smoothing) or abrupt grain shifts around foreground cutouts.",
    ],
    limits: [
      "Direct 3×3 variance mixes true scene texture and object edges with random noise, so flat skies and detailed foliage differ strongly.",
    ],
  },

  "pca-view-decomposition": {
    scope: "Color components",
    summary: "Performs 3×3 RGB (or luminance-gradient) covariance eigen-decomposition to separate pixel variation into three orthogonal principal axes: PC1 (dominant luminance/color axis), PC2 (secondary color axis), and PC3 (smallest-variance residual/noise axis).",
    howToRead: [
      "Start with PC1 Distance to see how far each pixel’s color falls from the dominant color axis. Try PC3 Projection to inspect subtle color variations.",
      "Review each component's explained variance percentage and eigenvalue (λ) in the stats panel below the image.",
      "Enable Linearize sRGB to undo gamma encoding before computing color covariance.",
    ],
    limits: [
      "Strongly saturated objects, clipped highlights, and single-hue scenes naturally separate into secondary components without manipulation.",
    ],
  },
  "pca-view-anomaly": {
    scope: "Regional anomalies",
    summary: "Evaluates 32×32 pixel blocks along the selected principal component and flags blocks whose root-mean-square projection is at least 2× the global image RMS.",
    howToRead: [
      "Bright heatmap blocks and the Flagged blocks table below the image pinpoint localized projection outliers.",
      "Click any flagged coordinate button below to outline that 32×32 block directly on the preview.",
    ],
    limits: [
      "Small, brightly colored, or high-contrast details (signs, lights, reflections) regularly exceed 2× global RMS in unedited images.",
    ],
  },

  "ela-view-ela": {
    scope: "Difference",
    summary: "Re-encodes the preview as a JPEG in your browser at the chosen Quality (1–100) and amplifies per-channel absolute pixel differences. The quality curve sits under JPEG quality. Statistics and observations appear below the preview.",
    howToRead: [
      "Regions saved once at a uniform quality tend to settle at similar error levels across comparable textures; regions with a different compression history may appear brighter or darker.",
      "Inspect the Q15–Q100 curve in the sidebar to find the lowest global MSE quality, and click any point on the curve to jump the quality slider there.",
      "Click any 32×32 block in the Error level by region table below to highlight it on the canvas.",
    ],
    limits: [
      "High-contrast edges, specular highlights, dark shadows, saturated colors, and prior social-media re-encoding naturally produce bright ELA regions.",
      "Measurements depend on the browser's JPEG encoder; live recompression is unavailable when the decoded image contains transparency.",
    ],
  },
  "ela-view-ghost": {
    scope: "Intensity heatmap",
    summary: "Applies a false-color palette (Default, Viridis, Inferno, Magma, Jet, or Grayscale) to the live JPEG recompression differences so subtle regional intensity gradients are easier to read than raw RGB ELA.",
    howToRead: [
      "Low-error areas map to the cool/dark end of the selected palette and high-error areas map to the warm/bright end.",
      "Use the sidebar quality curve and the 32×32 region table below the preview to compare mean error across areas of similar visual texture.",
    ],
    limits: [
      "Color-mapped intensity reflects edge contrast and scene detail just like standard ELA and depends on the browser JPEG encoder.",
    ],
  },

  "browser_2d_fft_spectrum.png": {
    scope: "Frequency (2D FFT)",
    summary: "Combines 512×512 source-resolution luminance tiles (with Hann, Hamming, or rectangular windowing) into a centered 2D Fourier log-magnitude spectrum and measures local spectral peaks plus 1/8, 2/8, and 3/8 cycles/pixel JPEG-grid harmonics.",
    howToRead: [
      "Center represents zero frequency (DC); distance from center indicates spatial frequency up to 0.5 cycles/pixel.",
      "Use the Peak inspector controls above to cycle through measured peaks, inspect repeat spacing (px) and angle, and view the strongest sampled tile below.",
      "Axial spikes at 1/8, 2/8, and 3/8 cycles/pixel often reflect 8×8 JPEG block structure.",
    ],
    limits: [
      "Repeating real-world patterns—fabric weaves, screens, bricks, blinds, and water ripples—produce strong FFT peaks without manipulation.",
    ],
  },
  "region-spectra": {
    scope: "Region spectrum comparison",
    summary: "Computes 2D FFT log-magnitude spectra for two equal-sized source-pixel selections using a shared power scale so you can compare frequency content side by side.",
    howToRead: [
      "Place Region A and Region B over visually comparable surfaces (such as a suspected insert vs surrounding background).",
      "Look for mismatched high-frequency roll-off, unexpected resampling peaks, or differing block-grid harmonics.",
    ],
    limits: [
      "Smooth areas (sky, walls) and textured areas (foliage, hair) naturally have very different high-frequency power.",
    ],
  },
  "browser_local_spectra.png": {
    scope: "Local spectra",
    summary: "Samples up to 16 (4×4) source-resolution tiles across the image and displays each tile's 2D FFT spectrum on a common decibel scale, labeled with its top-left pixel coordinate.",
    howToRead: [
      "Compare tiles across the frame to verify whether periodic peaks or resampling artifacts are uniform globally or confined to specific regions.",
    ],
    limits: [
      "Adjacent edge tiles may overlap depending on image size, and local scene texture strongly changes spectral energy.",
    ],
  },
  "browser_radial_power.png": {
    scope: "Radial power",
    summary: "Averages non-DC squared 2D FFT magnitudes by radial distance from zero frequency up to 0.5 cycles/pixel, plotted in decibels relative to the strongest bin.",
    howToRead: [
      "Left side corresponds to coarse structure; right side corresponds to fine detail and noise.",
      "Steep high-frequency drop-offs or periodic notches can appear after upscaling, smoothing, or resampling.",
    ],
    limits: [
      "Soft focus, optical blur, and strong JPEG compression also attenuate high-frequency radial power naturally.",
    ],
  },
  "browser_directional_power.png": {
    scope: "Directional power",
    summary: "Averages non-DC squared 2D FFT magnitudes across 5° angular bins around the frequency disk, plotted relative to the strongest bin.",
    howToRead: [
      "Angles indicate the direction of intensity change clockwise from horizontal (perpendicular to visible stripes or edges).",
      "Sharp spikes reveal strong directional periodicity or oriented texture.",
    ],
    limits: [
      "Horizons, buildings, venetian blinds, and directional motion blur naturally create dominant angular peaks.",
    ],
  },
  "detail-map": {
    scope: "Multiscale detail map",
    summary: "Measures local luminance differences at three pixel radii (1 px Blue, 4 px Green, 8 px Red) to visualize how fine, medium, and coarse detail energy is distributed across the image.",
    howToRead: [
      "Compare areas with similar subject matter to spot regions that appear unusually soft (upscaled or blurred) or unusually crisp at fine radii.",
    ],
    limits: [
      "Depth-of-field falloff, lighting, and surface texture differences strongly affect multiscale detail energy.",
    ],
  },
  "resampling-map": {
    scope: "Resampling periodicity map",
    summary: "Scans local blocks for periodic linear-prediction residual correlations that can arise when pixels are interpolated during scaling, rotation, or perspective warping.",
    howToRead: [
      "Higher response areas indicate stronger periodic interpolation structure compared with surrounding regions.",
    ],
    limits: [
      "Lossy JPEG compression, heavy denoising, and natural repeating textures can obscure true resampling or produce false positives.",
    ],
  },
  "statistical-default": {
    scope: "Frequency analysis",
    summary: "Inspects periodic spatial frequencies, directional energy, local spectra, and resampling indicators across the decoded image.",
    howToRead: [
      "Select any output tab above to inspect its spectrum, plot, or interactive region comparison.",
    ],
    limits: [
      "Periodic patterns occur naturally in many photographed scenes and do not by themselves establish manipulation.",
    ],
  },

  "browser_block_grid_map.png": {
    scope: "JPEG block grid",
    summary: "Sums luma neighbor differences per modulo phase (position mod P, selectable as 4, 8, or 16 px) to identify the dominant JPEG block-artifact grid (BAG) and compare local 32×32 tile phases against it.",
    howToRead: [
      "In Grid overlay mode, green tiles match the dominant phase, red tiles differ, and white lines mark the overall detected grid.",
      "In Local phase map mode, red encodes horizontal phase and green encodes vertical phase directly.",
    ],
    limits: [
      "Requires a JPEG source. Flat or heavily textured regions can have indeterminate phases, and normal cropping or resizing alters grid alignment.",
    ],
  },
  "browser_dct_energy_map.png": {
    scope: "DCT coefficient energy",
    summary: "Reads stored Huffman-decoded 8×8 quantized DCT coefficients from baseline JPEGs, maps dequantized AC energy per block, and scans populated AC bands for periodic histogram spacing (periods 2–16).",
    howToRead: [
      "High periodicity ratios across multiple supporting AC bands can arise from double JPEG quantization.",
      "Inspect the energy map for blocks with unusually high or low AC detail relative to surrounding areas.",
    ],
    limits: [
      "Requires a baseline Huffman JPEG; progressive JPEGs and non-JPEG formats are unavailable.",
      "Smooth gradients and high-contrast edges can also induce periodic AC patterns.",
    ],
  },
  "coefficient-histogram": {
    scope: "DCT coefficient histogram",
    summary: "Plots signed stored AC coefficient values for a selected JPEG zigzag band (1–63) from the first component of a baseline JPEG, comparing the whole image against a selected region.",
    howToRead: [
      "Look for periodic gaps or comb-like spikes caused by prior quantization at a different step size.",
    ],
    limits: [
      "Available only for baseline Huffman JPEGs; high-frequency bands may contain too few non-zero coefficients for reliable inspection.",
    ],
  },
  "browser_jpeg_ghost_map.png": {
    scope: "JPEG ghost sweep",
    summary: "Recompresses the image across quality settings (auto-bounded below the estimated source quality, or custom Min/Max/Step) across all 64 (0–7, 0–7) grid origins to locate connected 16×16 block clusters with a lower-error local minimum.",
    howToRead: [
      "Highlights the largest connected cluster minimizing at a foreign quality and reports mean dip depth below neighboring qualities in the stats panel below.",
    ],
    limits: [
      "Computationally intensive on large images (starts on tab open).",
      "Scene texture complexity, shallow dips, and differing encoders can produce ghost clusters in unedited JPEGs.",
    ],
  },
  "browser_jpeg_ghost_quality_map.png": {
    scope: "Per-block quality map",
    summary: "Evaluates every complete 16×16 block on the native (0, 0) grid and color-codes the quality index where each block achieves its strongest local recompression minimum.",
    howToRead: [
      "Palette colors encode quality from low to high; dimmed blocks had no measurable local minimum across the tested range.",
    ],
    limits: [
      "Evaluates offset (0, 0) only, so cropped or off-grid splices may not align cleanly (use JPEG ghost sweep or Shifted double-JPEG map for other offsets).",
    ],
  },
  "regional-ghost": {
    scope: "JPEG Ghost region curves",
    summary: "Plots mean squared RGB error versus JPEG recompression quality for two chosen regions (Candidate vs Reference) at a shared block size and (dx, dy) grid offset.",
    howToRead: [
      "Click Use Ghost sweep candidate to populate the strongest sweep cluster's location and grid offset, then compare whether the Candidate curve dips at a different quality than the Reference.",
    ],
    limits: [
      "Regions with different visual detail (e.g., smooth sky vs foliage) naturally have different overall MSE heights; compare visually similar textures.",
    ],
  },
  "quantization-comparison": {
    scope: "Quantization table comparison",
    summary: "Displays the target JPEG's 64-entry zigzag quantization tables side by side against any other JPEG loaded in the current session, highlighting every differing entry.",
    howToRead: [
      "Add another JPEG to the case ribbon, select it in the Comparison JPEG control, and inspect how many of the 64 entries per component match or differ.",
    ],
    limits: [
      "Standard IJG and software preset tables are shared by many cameras and services, so matching tables show compatible settings rather than proof of common origin.",
    ],
  },
  "shifted-jpeg": {
    scope: "Shifted double-JPEG map",
    summary: "Tests all 64 (dx, dy) block phase shifts (0–7 px) for stronger low-frequency DCT periodicity than on the current (0, 0) JPEG grid.",
    howToRead: [
      "Stronger periodicity at a non-zero (dx, dy) offset suggests an image was previously JPEG-compressed, cropped or shifted off the 8×8 grid, and re-saved.",
    ],
    limits: [
      "Available for JPEG images only; periodic scene patterns (grids, fabrics, screens) can elevate shifted periodicity scores.",
    ],
  },
  "jpeg-default": {
    scope: "JPEG compression",
    summary: "Analyzes JPEG block-grid alignment, stored 8×8 DCT coefficients, quantization tables, and multi-quality recompression minima.",
    howToRead: [
      "Select any output tab above to view the corresponding map, curve, or table comparison.",
    ],
    limits: [
      "Compression checks require a JPEG source and reflect encoding history rather than direct proof of tampering.",
    ],
  },

  "keypoint-spatial": {
    scope: "Spatial copy-move",
    summary: "Searches within the image for cloned or duplicated regions using exact 8×8 rolling hashes and approximate 4×4 quantized Haar block descriptors, grouping matches that share consistent displacement vectors.",
    howToRead: [
      "Colored patches mark separated blocks sharing a consistent displacement vector (with optional match lines); gray areas mark overlapping local repetition.",
      "Use Spatial search settings to adjust block size (2×2 to 32×32), analysis resolution, match error limit, or preview quantized luminance blocks.",
    ],
    limits: [
      "Genuine repeating scene structures—windows, bricks, tiles, foliage, water ripples, and fences—routinely trigger block matches.",
    ],
  },
  "keypoint-features": {
    scope: "Feature matching (ORB)",
    summary: "Extracts up to 5,000 ORB keypoints within the target image, ranks descriptor matches by nearest-neighbor distance ratio, and fits affine transforms using RANSAC (3 px residual tolerance) to detect rotated or scaled copies.",
    howToRead: [
      "Ranked descriptor candidates are displayed even when no affine fit is found; amber lines highlight geometric inliers of the leading affine fit.",
    ],
    limits: [
      "Repeated real-world objects, architectural symmetry, and logos regularly yield valid affine ORB matches in authentic images.",
    ],
  },
  "pairwise-side-by-side": {
    scope: "Side by side",
    summary: "Shows the active target (A) and selected comparison image (B) next to each other immediately without running feature matching.",
    howToRead: [
      "Use Swap A / B in the sidebar to flip left and right positions.",
      "Compare overall framing, dimensions, color tone, and obvious additions or removals before switching to Matches, Aligned view, or Difference.",
    ],
    limits: ["Subtle edits, small color shifts, and compression differences are easier to spot with Difference or the Pixel magnifier Δ RGB readout."],
  },
  "pairwise-aligned": {
    scope: "Aligned view",
    summary: "Projects the reference onto the target using a perspective transform estimated from matching features.",
    howToRead: ["Use Compare to check whether edges line up. Overlay blends the two images at adjustable opacity.", "Transparent areas have no shared opaque pixels."],
    limits: ["A single transform cannot account for moving objects or depth changes. With weak matches, equal-size images use their original pixel positions."],
  },
  "pairwise-difference": {
    scope: "Difference",
    summary: "Measures absolute red, green and blue differences at corresponding opaque pixels, either after ORB alignment or directly on the original or resized grid.",
    howToRead: [
      "Choose RGB amplified, Heat map, Threshold mask, or Signed luminance (red = target brighter, cyan = reference brighter).",
      "MAE, RMSE, and PSNR always use unscaled 0–255 values before gain or ignore-threshold filtering. PSNR is ∞ when compared pixels are identical.",
      "Ignore threshold suppresses small differences (such as compression noise) in the preview and changed-pixel count.",
    ],
    limits: ["Even small alignment errors or different resize filters highlight edges. Check Aligned view or try Direct modes when interpreting differences."],
  },
  "pairwise-details": {
    scope: "Details",
    summary: "Compares file properties, SHA-256 digests, 64-bit perceptual hashes (aHash, dHash, pHash), and every parsed EXIF/XMP/IPTC/ICC/JFIF/PNG metadata tag between the two files.",
    howToRead: [
      "Switch between Summary & hashes and All metadata using the toggle above the table.",
      "Hamming distance counts differing bits out of 64. Small distances (roughly 0–10) indicate visually similar images even after resizing or re-encoding.",
      "In All metadata, filter by Metadata group, Differences only, Raw values, or search text. Export CSV files from the Export dossier section.",
    ],
    limits: ["Tags can be changed, copied, or removed. Perceptual hashes compress the image to tiny grids and can collide on uniform or similarly composed scenes."],
  },
  "pairwise-metadata-diff": {
    scope: "Metadata diff",
    summary: "Compares every parsed EXIF, XMP, IPTC, ICC, JFIF, and PNG tag side by side between the target and reference files.",
    howToRead: [
      "Enable Differences only to hide identical tags, filter by Metadata group or search text, or toggle Raw values to inspect unformatted parser output.",
      "Highlighted rows indicate changed values or tags present in only one file. Export comparison CSV files from the Export dossier section.",
    ],
    limits: ["Metadata can be stripped, copied, or altered by editors and platforms. Missing tags do not prove editing."],
  },
  "keypoint-pairwise": {
    scope: "Pairwise matching",
    summary: "Decodes the active target and a chosen comparison image to grayscale at source resolution, compares up to 2,500 ORB keypoints via Hamming distance, and attempts a homography RANSAC fit (4 px residual tolerance).",
    howToRead: [
      "Add a comparison image in the sidebar control, then inspect ranked descriptor matches and amber-highlighted homography inliers below.",
      "Review inlier counts and bounding-box area metrics in the stats panel below the image.",
    ],
    limits: [
      "Matching features show shared visual content (crops, stock elements, composites, or photos of the same landmark); they do not prove which file is original or establish provenance.",
    ],
  },

  "shadow": {
    scope: "Solar & shadow vectors",
    summary: "Calculates theoretical sun azimuth and elevation from recorded EXIF capture time (requiring an explicit UTC offset) and GPS coordinates using NOAA solar equations, then segments dark regions to propose candidate image-space shadow vectors.",
    howToRead: [
      "Inspect whether proposed candidate vectors appear consistent across objects and review the solar metrics and findings below the image.",
    ],
    limits: [
      "Shadow segmentation is heuristic and frequently mistakes dark objects or textures for cast shadows.",
      "Camera heading, tilt, and 3D scene geometry are unknown, so 2D image-space vectors cannot be compared directly with world-space solar azimuth, and GPS/time metadata can be edited.",
    ],
  },

  "prnu": {
    scope: "Reference residuals",
    summary: "Extracts a 3×3 high-pass luma residual (luma − 3×3 mean) at source resolution for the target and up to 6 opaque, dimension-matched reference images (excluding SHA-256 duplicates), then maps global and tile-level correlation.",
    howToRead: [
      "Add one or more reference images with identical pixel dimensions from the sidebar.",
      "Review global correlation, median tile correlation, and colored correlation tiles below the image.",
    ],
    limits: [
      "Experimental correlation check only. The 1-pixel border is excluded, references must already be spatially aligned, and residuals still carry strong scene edges and shared processing artifacts—so colored tiles never verify camera sensor provenance.",
    ],
  },
};

export function renderAboutTool(target, key, fallbackKey) {
  const host = typeof target === "string" ? document.getElementById(target) : target;
  if (!host) return;
  const entry = toolAboutEntries[key] ?? (fallbackKey ? toolAboutEntries[fallbackKey] : null);
  if (!entry) return;

  const card = host.closest(".dock-description-card");
  const scopeEl = card?.querySelector(".dock-about-scope");
  if (scopeEl) scopeEl.textContent = entry.scope || "";

  const fragment = document.createDocumentFragment();

  const summary = document.createElement("p");
  summary.className = "dock-about-summary";
  summary.textContent = entry.summary;
  fragment.append(summary);

  const appendSection = (headingText, items) => {
    if (!items?.length) return;
    const section = document.createElement("div");
    section.className = "dock-about-section";
    const heading = document.createElement("h4");
    heading.className = "dock-about-heading";
    heading.textContent = headingText;
    const list = document.createElement("ul");
    list.className = "dock-about-list";
    for (const text of items) {
      const li = document.createElement("li");
      li.textContent = text;
      list.append(li);
    }
    section.append(heading, list);
    fragment.append(section);
  };

  appendSection("How to read & use", entry.howToRead);
  appendSection("Limits & caveats", entry.limits);

  host.replaceChildren(fragment);
}
