export interface CompressImageOptions {
  maxDimension?: number;
  quality?: number;
  maxBytes?: number;
}

async function loadBitmap(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file);
    } catch {
      // certains navigateurs échouent sur les fichiers HEIC ou trop grands : repli sur <img>
    }
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () =>
        reject(new Error("Impossible de lire cette image. Choisissez une photo JPEG ou PNG."));
      image.src = objectUrl;
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function compressImageFile(file: File, options: CompressImageOptions = {}): Promise<string> {
  const { maxDimension = 1280, quality = 0.72, maxBytes = 450_000 } = options;
  if (!file.type.startsWith("image/")) {
    throw new Error("Choisissez une photo au format image (JPEG, PNG ou WebP).");
  }
  if (file.size > 25 * 1024 * 1024) {
    throw new Error("Cette photo est trop lourde (25 Mo maximum).");
  }

  const bitmap = await loadBitmap(file);
  const sourceWidth = bitmap.width;
  const sourceHeight = bitmap.height;
  if (!sourceWidth || !sourceHeight) {
    throw new Error("Image illisible. Reprenez la photo et réessayez.");
  }

  let scale = Math.min(1, maxDimension / Math.max(sourceWidth, sourceHeight));
  let currentQuality = quality;
  let lastDataUrl = "";

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Impossible de préparer la photo sur cet appareil.");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(bitmap as CanvasImageSource, 0, 0, width, height);
    lastDataUrl = canvas.toDataURL("image/jpeg", currentQuality);
    if (lastDataUrl.length * 0.75 <= maxBytes) return lastDataUrl;
    if (currentQuality > 0.5) {
      currentQuality -= 0.1;
    } else {
      scale *= 0.8;
    }
  }
  return lastDataUrl;
}
