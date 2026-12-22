const sources = new Map([
  ["exif", ["EXIF", "EXIF directories can record camera settings, capture time, location, and thumbnail information. Editors can rewrite these fields."]],
  ["xmp", ["XMP", "XMP stores properties in named namespaces. Values can duplicate or differ from native EXIF or IPTC records."]],
  ["iptc", ["IPTC", "IPTC IIM tags record content, credits, rights, and publishing information. Applications can copy these fields into XMP."]],
  ["icc", ["ICC", "The embedded color profile describes how to interpret color values. Its creator and date refer to the profile."]],
  ["jfif", ["JFIF", "This JPEG header records version, pixel density, units, and optional thumbnail information."]],
  ["ihdr", ["PNG", "The IHDR chunk records stored dimensions, bit depth, color type, and encoding settings."]],
]);

const exifDirectories = new Map([
  ["ifd0", "Primary image (IFD0)"],
  ["exif", "Capture settings"],
  ["gps", "GPS"],
  ["ifd1", "Thumbnail (IFD1)"],
  ["interop", "Interoperability"],
]);

const iptcCategories = new Map([
  ["Content", "ObjectName Headline Caption LocalCaption RasterizedCaption Keywords SubjectReference Category SupplementalCategories ObjectTypeReference ObjectAttributeReference LanguageIdentifier ImageType ImageOrientation"],
  ["Credits and rights", "Byline BylineTitle Credit Source CopyrightNotice Contact Writer OwnerID"],
  ["Location", "City Sublocation State Country CountryCode ContentLocationName ContentLocationCode"],
  ["Dates and workflow", "ApplicationRecordVersion DateCreated TimeCreated DigitalCreationDate DigitalCreationTime ReleaseDate ReleaseTime ExpirationDate ExpirationTime EditorialUpdate EditStatus Urgency SpecialInstructions ActionAdvised ReferenceService ReferenceDate ReferenceNumber OriginalTransmissionReference OriginatingProgram ProgramVersion ObjectCycle JobID"],
].flatMap(([category, names]) => names.split(" ").map(name => [name.toLowerCase(), category])));

function metadataCategory(directory, field, property) {
  // XMP properties stay under their namespace even when it is EXIF or IPTC.
  switch (directory) {
    case "xmp": return property === undefined ? "Properties" : field;
    case "iptc": return iptcCategories.get(field.toLowerCase()) ?? "Other fields";
    case "icc": return "Color profile";
    case "jfif": return "JPEG header";
    case "ihdr": return "Image header";
    default: return exifDirectories.get(directory) ?? "Tags";
  }
}

const enumLabels = {
  orientation: {
    1: "Horizontal (normal)", 2: "Mirror horizontal", 3: "Rotate 180°",
    4: "Mirror vertical", 5: "Mirror horizontal and rotate 270° CW",
    6: "Rotate 90° CW", 7: "Mirror horizontal and rotate 90° CW", 8: "Rotate 270° CW",
  },
  resolutionunit: { 1: "None", 2: "Inches", 3: "Centimeters" },
  colorspace: { 1: "sRGB", 2: "Adobe RGB", 65535: "Uncalibrated" },
  meteringmode: { 0: "Unknown", 1: "Average", 2: "Center-weighted average", 3: "Spot", 4: "Multi-spot", 5: "Pattern", 6: "Partial", 255: "Other" },
  exposureprogram: { 0: "Not defined", 1: "Manual", 2: "Program AE", 3: "Aperture priority", 4: "Shutter priority", 5: "Creative", 6: "Action", 7: "Portrait", 8: "Landscape" },
  compression: { 1: "Uncompressed", 5: "LZW", 6: "JPEG", 7: "JPEG (new)", 8: "Deflate" },
  ycbcrpositioning: { 1: "Centered", 2: "Co-sited" },
};

export const orientationLabels = enumLabels.orientation;

export function formatMetadataValue(path, rawValue, raw = false) {
  if (rawValue === null || rawValue === undefined) return "";
  if (raw) return typeof rawValue === "object" ? JSON.stringify(rawValue) : String(rawValue);
  const tag = path.split(".").at(-1)?.toLowerCase() ?? "";
  if (typeof rawValue === "number" && enumLabels[tag]?.[rawValue]) {
    return `${enumLabels[tag][rawValue]} (${rawValue})`;
  }
  if (Array.isArray(rawValue)) {
    if (rawValue.length > 8 && rawValue.every(v => typeof v === "number")) {
      return `Byte array (${rawValue.length} values)`;
    }
    return rawValue.join(", ");
  }
  if (typeof rawValue === "object") return JSON.stringify(rawValue);
  return String(rawValue);
}

export function metadataGroups(tags, options = {}) {
  const raw = options.raw !== false;
  const groups = new Map();
  for (const [path, value] of Object.entries(tags)) {
    const [prefix, field, property] = path.split(".");
    const directory = field === undefined ? "" : prefix.toLowerCase();
    const key = exifDirectories.has(directory) ? "exif" : directory;
    const category = metadataCategory(directory, field, property);
    if (!groups.has(key)) {
      const [title, info] = sources.get(key) ?? (key
        ? [prefix, "These fields come from the same section in the metadata parser. Their meaning depends on the file format."]
        : ["Unspecified source", "These tags have no source directory in the parsed metadata."]);
      groups.set(key, { title, info, categories: new Map() });
    }
    const { categories } = groups.get(key);
    if (!categories.has(category)) categories.set(category, []);
    categories.get(category).push([path, formatMetadataValue(path, value, raw)]);
  }

  const sourceOrder = new Set([...sources.keys(), ...groups.keys()]);
  return [...sourceOrder].filter(key => groups.has(key)).map(key => {
    const { title, info, categories } = groups.get(key);
    const categoryOrder = key === "exif"
      ? [...exifDirectories.values()]
      : key === "xmp" ? [...categories.keys()].sort() : [...categories.keys()];
    return {
      title,
      info,
      categories: categoryOrder.filter(category => categories.has(category))
        .map(category => ({ title: category, entries: categories.get(category) })),
    };
  });
}
