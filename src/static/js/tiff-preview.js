import { fromArrayBuffer } from "geotiff";

export async function decodeTiffPreview(buffer, maxPixels) {
  const tiff = await fromArrayBuffer(buffer);
  const image = await tiff.getImage();
  const width = image.getWidth();
  const height = image.getHeight();
  if (![width, height].every(value => Number.isSafeInteger(value) && value > 0)) {
    throw new Error("The TIFF page has invalid dimensions.");
  }
  const blockWidth = image.getTileWidth();
  const blockHeight = image.getTileHeight();
  if (![blockWidth, blockHeight].every(value => Number.isSafeInteger(value) && value > 0)) {
    throw new Error("The TIFF page has invalid strip or tile dimensions.");
  }
  if (width * height > maxPixels || blockWidth * blockHeight > maxPixels) {
    throw new Error("Image exceeds the 40 megapixel local processing limit.");
  }

  const directory = image.getFileDirectory();
  const photometric = directory.getValue("PhotometricInterpretation");
  const grayscale = photometric === 0 || photometric === 1;
  const directColor = grayscale || photometric === 2;
  const channels = grayscale ? 1 : 3;
  const alphaType = directory.getValue("ExtraSamples")?.[0];
  const hasAlpha = directColor && (alphaType === 1 || alphaType === 2);
  const stride = channels + Number(hasAlpha);
  const samples = Array.from({ length: stride }, (_, index) => index);
  const bits = samples.map(index => image.getBitsPerSample(index));
  if (directColor && bits.some((depth, index) =>
    !Number.isInteger(depth) || depth < 1 || depth > 16 || image.getSampleFormat(index) !== 1
  )) {
    throw new Error("This TIFF page uses an unsupported sample format.");
  }

  const raster = directColor
    ? await image.readRasters({ samples, interleave: true })
    : await image.readRGB({ interleave: true });
  const scales = bits.map(depth => 255 / (2 ** depth - 1));
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += stride) {
    const alpha = hasAlpha ? raster[j + channels] * scales[channels] : 255;
    const unpremultiply = hasAlpha && alphaType === 1 && alpha > 0 ? 255 / alpha : 1;
    for (let channel = 0; channel < 3; channel++) {
      const sample = grayscale ? 0 : channel;
      const value = raster[j + sample] * (directColor ? scales[sample] : 1);
      rgba[i + channel] = (photometric === 0 ? 255 - value : value) * unpremultiply;
    }
    rgba[i + 3] = alpha;
  }

  const orientation = directory.getValue("Orientation") || 1;
  const transforms = [
    [1, 0, 0, 1, 0, 0], [-1, 0, 0, 1, width, 0],
    [-1, 0, 0, -1, width, height], [1, 0, 0, -1, 0, height],
    [0, 1, 1, 0, 0, 0], [0, 1, -1, 0, height, 0],
    [0, -1, -1, 0, height, width], [0, -1, 1, 0, 0, width],
  ];
  let canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d").putImageData(new ImageData(rgba, width, height), 0, 0);
  if (orientation > 1 && transforms[orientation - 1]) {
    const rotated = orientation >= 5;
    const oriented = new OffscreenCanvas(rotated ? height : width, rotated ? width : height);
    const context = oriented.getContext("2d");
    context.setTransform(...transforms[orientation - 1]);
    context.drawImage(canvas, 0, 0);
    canvas = oriented;
  }
  return {
    width: canvas.width,
    height: canvas.height,
    previewBlob: await canvas.convertToBlob({ type: "image/png" }),
  };
}
