// Client-side photo checks before calling /image-screen.
// Files already under the limit are never re-encoded, so the model service
// sees the original pixels. Photos are held in memory only.

export const ACCEPTED_PHOTO_TYPES = ["image/jpeg", "image/png"];
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export const MAX_DOWNSCALED_SIDE_PX = 1600;
export const JPEG_QUALITY = 0.92;

export class PhotoValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "PhotoValidationError";
  }
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () =>
      reject(
        new PhotoValidationError("That photo could not be read. Please choose another."),
      );
    image.src = src;
  });
}

async function downscaleToJpeg(file) {
  if (!URL || typeof URL.createObjectURL !== "function") {
    throw new PhotoValidationError("That photo is too large. Please use a smaller one.");
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await loadImage(objectUrl);
    const originalWidth = image.naturalWidth || image.width;
    const originalHeight = image.naturalHeight || image.height;
    if (!originalWidth || !originalHeight) {
      throw new PhotoValidationError("That photo could not be read. Please choose another.");
    }

    const scale = Math.min(
      1,
      MAX_DOWNSCALED_SIDE_PX / Math.max(originalWidth, originalHeight),
    );
    const width = Math.max(1, Math.round(originalWidth * scale));
    const height = Math.max(1, Math.round(originalHeight * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0, width, height);

    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob(
        (result) => {
          if (result) {
            resolve(result);
          } else {
            reject(
              new PhotoValidationError(
                "That photo is too large. Please use a smaller one.",
              ),
            );
          }
        },
        "image/jpeg",
        JPEG_QUALITY,
      );
    });

    return new File([blob], "photo.jpg", { type: "image/jpeg" });
  } finally {
    if (typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

export async function preparePhotoFile(file) {
  if (!file || file.size === 0) {
    throw new PhotoValidationError("That photo appears to be empty. Please choose another.");
  }
  if (!ACCEPTED_PHOTO_TYPES.includes(file.type)) {
    throw new PhotoValidationError("Please choose a JPEG or PNG photo.");
  }
  if (file.size <= MAX_PHOTO_BYTES) {
    return file;
  }

  const downscaled = await downscaleToJpeg(file);
  if (downscaled.size > MAX_PHOTO_BYTES) {
    throw new PhotoValidationError("That photo is too large. Please use a smaller one.");
  }
  return downscaled;
}
