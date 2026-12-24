import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  JPEG_QUALITY,
  MAX_DOWNSCALED_SIDE_PX,
  MAX_PHOTO_BYTES,
  PhotoValidationError,
  preparePhotoFile,
} from "./photoFile";

function makeFile(type = "image/png", size = 1024, name = "spot.png") {
  const file = new File(["x".repeat(Math.min(size, 1024))], name, { type });
  if (size > 1024) {
    Object.defineProperty(file, "size", { value: size });
  }
  return file;
}

function mockCanvas({ width = 4000, height = 3000 } = {}) {
  const drawImage = vi.fn();
  const toBlob = vi.fn((callback, type, quality) => {
    callback(new Blob(["downscaled"], { type }));
  });
  const getContext = vi.fn(() => ({ drawImage }));
  const canvas = { width: 0, height: 0, getContext, toBlob };

  const originalCreateElement = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation((tag) =>
    tag === "canvas" ? canvas : originalCreateElement(tag),
  );
  vi.stubGlobal(
    "Image",
    class FakeImage {
      naturalWidth = width;
      naturalHeight = height;
      onload = null;
      onerror = null;
      set src(_value) {
        queueMicrotask(() => this.onload?.());
      }
    },
  );
  return { canvas, drawImage, toBlob };
}

describe("preparePhotoFile", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "URL",
      class FakeURL extends URL {
        static createObjectURL = vi.fn(() => "blob:downscale");
        static revokeObjectURL = vi.fn();
      },
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("returns a JPEG under 5 MB untouched (same File object)", async () => {
    const file = makeFile("image/jpeg", 4096, "spot.jpg");
    await expect(preparePhotoFile(file)).resolves.toBe(file);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("returns a PNG under 5 MB untouched (same File object)", async () => {
    const file = makeFile("image/png", 4096, "spot.png");
    await expect(preparePhotoFile(file)).resolves.toBe(file);
  });

  it("rejects empty or zero-byte files", async () => {
    const empty = new File([], "empty.png", { type: "image/png" });
    await expect(preparePhotoFile(empty)).rejects.toThrow(
      PhotoValidationError,
    );
    await expect(preparePhotoFile(empty)).rejects.toThrow(
      "That photo appears to be empty. Please choose another.",
    );
    await expect(preparePhotoFile(null)).rejects.toThrow(
      "That photo appears to be empty. Please choose another.",
    );
  });

  it("rejects GIF, PDF, and HEIC types without attempting to downscale", async () => {
    for (const type of ["image/gif", "application/pdf", "image/heic"]) {
      await expect(preparePhotoFile(makeFile(type))).rejects.toThrow(
        "Please choose a JPEG or PNG photo.",
      );
    }
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("downscales an oversized file to max 1600px as JPEG quality 0.92", async () => {
    const { canvas, drawImage, toBlob } = mockCanvas();
    const oversized = makeFile("image/png", MAX_PHOTO_BYTES + 1, "big.png");

    const result = await preparePhotoFile(oversized);

    expect(canvas.width).toBe(MAX_DOWNSCALED_SIDE_PX);
    expect(canvas.height).toBe(1200);
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1600, 1200);
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), "image/jpeg", JPEG_QUALITY);
    expect(result).not.toBe(oversized);
    expect(result.type).toBe("image/jpeg");
    expect(URL.createObjectURL).toHaveBeenCalledWith(oversized);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:downscale");
  });

  it("does not upscale an oversized file whose dimensions are under 1600px", async () => {
    const { canvas } = mockCanvas({ width: 800, height: 600 });
    const oversized = makeFile("image/jpeg", MAX_PHOTO_BYTES + 1);

    await preparePhotoFile(oversized);

    expect(canvas.width).toBe(800);
    expect(canvas.height).toBe(600);
  });

  it("rejects a downscaled result that is still over 5 MB", async () => {
    mockCanvas();
    // Force the resulting File to report > 5 MB.
    const originalFile = globalThis.File;
    vi.stubGlobal(
      "File",
      class OversizedFile extends originalFile {
        get size() {
          return MAX_PHOTO_BYTES + 1;
        }
      },
    );

    const oversized = makeFile("image/png", MAX_PHOTO_BYTES + 1);
    await expect(preparePhotoFile(oversized)).rejects.toThrow(
      "That photo is too large. Please use a smaller one.",
    );
  });
});
