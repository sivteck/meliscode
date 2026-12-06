export function loadHeicDecoder(): Promise<{
  heicTo: (input: { blob: Blob; type: "bitmap" }) => Promise<ImageBitmap>;
}> {
  return Promise.reject(new Error("HEIC software decoder is not bundled."));
}
