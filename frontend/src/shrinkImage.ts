// A picture made small enough to go with a pair's note: a JPEG the plane takes
// (pair_api.IMAGE_MAX), its longer side at most 2000 px.
const MOST = 850_000;

export async function shrinkImage(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => { throw new Error("this picture could not be read"); });
    for (const side of [2000, 1600, 1200, 800]) {
      const k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.naturalWidth * k));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * k));
      const g = canvas.getContext("2d")!;
      g.fillStyle = "#fff";   // a transparent picture is on white, not black
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.drawImage(img, 0, 0, canvas.width, canvas.height);
      const out = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.85));
      if (out && out.size <= MOST) return out;
    }
    throw new Error("this picture is too large");
  } finally {
    URL.revokeObjectURL(url);
  }
}
