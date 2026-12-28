// Only the pinned public close-up goes here. Keep one small, transparent
// thumbnail in memory per renderer. Never process personal media in this path.
export function cutout(image) {
  const canvas = document.createElement("canvas");
  const w = (canvas.width = image.width);
  const h = (canvas.height = image.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, w, h);
  ctx.filter = "blur(3px)";
  ctx.drawImage(image, 0, 0);
  const mask = ctx.getImageData(0, 0, w, h);
  const pixels = mask.data;
  const queue = new Uint32Array(w * h);
  let count = 0;
  function visit(i) {
    const j = 4 * i;
    if (pixels[j + 3] !== 255 || pixels[j + 2] < 236 || pixels[j] - pixels[j + 2] > 10) return;
    pixels[j + 3] = 0;
    queue[count++] = i;
  }
  for (let x = 0; x < w; x++) visit(x);
  for (let k = 0; k < count; k++) {
    const i = queue[k];
    if (i % w) visit(i - 1);
    if (i % w !== w - 1) visit(i + 1);
    visit(i - w);
    visit(i + w);
  }
  ctx.putImageData(mask, 0, 0);
  const out = document.createElement("canvas");
  out.width = out.height = 112;
  const pen = out.getContext("2d");
  pen.drawImage(image, 0, 0, 112, 112);
  pen.globalCompositeOperation = "destination-in";
  pen.filter = "blur(" + 224 / w + "px)";
  pen.drawImage(canvas, 0, 0, 112, 112);
  return out.toDataURL("image/png");
}

let cached;
export function headerAvatar() {
  return (cached ??= fetch("/muse-header.jpg")
    .then((response) => response.blob())
    .then((blob) => createImageBitmap(blob))
    .then((image) => {
      try {
        return cutout(image);
      } finally {
        image.close();
      }
    })
    .catch(() => "/muse-header.jpg"));
}
