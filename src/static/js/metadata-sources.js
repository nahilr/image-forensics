// The inspector prefixes every XMP namespace with "XMP.". Classify by the
// outermost section so XMP.exif and XMP.iptc cannot be mistaken for native tags.
const sources = new Map([
  ["ifd0", ["TIFF / EXIF · Primary image", "IFD0 is the main image directory. It can record camera make and model, orientation, software and modification time. Editors can rewrite these fields."]],
  ["exif", ["EXIF · Capture settings", "The EXIF directory can record exposure, lens, sensitivity and capture time. Check time zone fields before comparing timestamps. These values can be edited."]],
  ["gps", ["EXIF · GPS", "The GPS directory holds coordinates, reference directions, altitude and time when present. Coordinates can be added later and may reveal a private location."]],
  ["ifd1", ["TIFF / EXIF · Thumbnail", "IFD1 describes a secondary image, often an embedded preview. Its dimensions, orientation and compression can differ from the main image."]],
  ["interop", ["EXIF · Interoperability", "These fields describe compatibility conventions for reading the image and may reference a related image."]],
  ["xmp", ["XMP", "Extensible Metadata Platform stores named properties in an XML packet. Namespaces such as dc, photoshop and exif indicate the property vocabulary. Values may duplicate or differ from native EXIF and IPTC records."]],
  ["iptc", ["IPTC", "IPTC Information Interchange Model fields can hold captions, credits, keywords and rights information. Publishing software can copy them into XMP or update them independently."]],
  ["icc", ["ICC · Color profile", "The embedded color profile describes how to interpret color values. Its creator and date refer to the profile and may differ from the camera or capture date."]],
  ["jfif", ["JFIF · JPEG header", "The JPEG File Interchange Format header describes version, pixel density, units and optional thumbnail information. Density alone cannot establish the original print size."]],
  ["ihdr", ["IHDR · PNG header", "The PNG header specifies stored dimensions, bit depth, color type, compression, filtering and interlacing. These describe the current file encoding."]],
]);

export function metadataGroups(tags) {
  const groups = new Map();
  for (const [path, value] of Object.entries(tags)) {
    const source = path.includes(".") ? path.split(".",1)[0] : "";
    const key = source.toLowerCase();
    if (!groups.has(key)) {
      const [title, info] = sources.get(key) ?? (source
        ? [source, "The metadata parser returned these fields under the " + source + " section. Their meaning depends on the file format and writing application."]
        : ["Unspecified source", "These tags have no source directory in the parsed metadata."]);
      groups.set(key, {title, info, entries:[]});
    }
    groups.get(key).entries.push([path, typeof value === "object" ? JSON.stringify(value) : String(value)]);
  }
  const order = new Set([...sources.keys(), ...groups.keys()]);
  return [...order].filter(key => groups.has(key)).map(key => groups.get(key));
}
