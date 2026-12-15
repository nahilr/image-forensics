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

export function metadataGroups(tags) {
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
    categories.get(category).push([path, typeof value === "object" ? JSON.stringify(value) : String(value)]);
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
