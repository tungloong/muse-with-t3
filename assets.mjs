import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, rmSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

// Only use the known default characters. A user's avatar cache never belongs in a build.
const defaults = {
  light: {
    "avatar.jpg": "8fd09c0409cb7edddf1586fb5fe3a1e0a8abf33e4d63e9cc77337349316c90c8",
    "idle.mp4": "57cd7a2dda006f71b9ea35832e62137c02a857e855c9b89407345f20866742b6",
  },
  dark: {
    "avatar.jpg": "e59a482092e22230c68130a68a503e7770c9f8552ebcfffdc745794618cab3e9",
    "idle.mp4": "22ed0291bef6375cd0f52da7fbe852b118b5ee1900e3e2e5b7cbb9a59d65a255",
  },
};
function verified(file, digest) {
  if (!existsSync(file)) return;
  const bytes = readFileSync(file);
  return createHash("sha256").update(bytes).digest("hex") === digest ? bytes : undefined;
}
const fallback = {
  "logo.svg": [
    "images/hatch/muse-logo.svg",
    "73bdf6aed3c3a03b2181c69532672554fca8a1d303644c301abb1caf5300d703",
  ],
  "avatar.jpg": [
    "images/avatars/hatch.jpg",
    "1a7b2feea735cd2fd5bd65afe9e201e8fc868cc0afc02bb7897025266e49340d",
  ],
  "idle.mp4": [
    "videos/avatars/hatch.mp4",
    "64eea43a4defdeb5db8405954fe881cc48c00bb2ccb66f4527e5d33af9aa2e43",
  ],
};
// The pinned close-up has a slightly warm paper background, a thin JPEG
// border and off-white fur. Only remove neutral pixels reachable from above.
// A soft mask follows the contour without keying out pale detail in the face.
async function headerAvatar(web, jpeg) {
  const sharp = createRequire(join(web, "../../scripts/package.json"))("sharp");
  const {
    data,
    info: { width, height },
  } = await sharp(jpeg).blur(3).raw().toBuffer({ resolveWithObject: true });
  const mask = Buffer.alloc(width * height, 255);
  const queue = new Uint32Array(mask.length);
  let count = 0;
  function visit(i) {
    if (mask[i] !== 255) return;
    const blue = data[i * 3 + 2];
    if (blue < 236 || data[i * 3] - blue > 10) return;
    mask[i] = 0;
    queue[count++] = i;
  }
  for (let x = 0; x < width; x++) visit(x);
  for (let j = 0; j < count; j++) {
    const i = queue[j];
    if (i % width) visit(i - 1);
    if (i % width !== width - 1) visit(i + 1);
    visit(i - width);
    visit(i + width);
  }
  const raw = { width, height, channels: 1 };
  const alpha = await sharp(mask, { raw }).blur(2).greyscale().raw().toBuffer();
  return sharp(jpeg).joinChannel(alpha, { raw }).webp({ quality: 94 }).toBuffer();
}

export async function prepareAssets(local, web, workspace = local, { canvas = false } = {}) {
  const pack = join(local, "muse-defaults");
  const publicAssets = new Map();
  function publicAsset(file) {
    if (publicAssets.has(file)) return publicAssets.get(file);
    const [path, digest] = fallback[file];
    const source = join(workspace, "muse-" + file);
    let bytes = verified(source, digest);
    if (!bytes) {
      const data = execFileSync("curl", [
        "-q",
        "-fsS",
        "--retry",
        "2",
        "--max-time",
        "20",
        "https://muse.ai/" + path,
      ]);
      if (createHash("sha256").update(data).digest("hex") !== digest)
        throw new Error("Muse asset checksum changed: " + file);
      writeFileSync(source, data);
      bytes = data;
    }
    publicAssets.set(file, bytes);
    return bytes;
  }
  writeFileSync(join(web, "public", "muse-logo.svg"), publicAsset("logo.svg"));
  // Keep the public close-up independent of the optional sidebar artwork.
  if (canvas) {
    writeFileSync(join(web, "public", "muse-header.jpg"), publicAsset("avatar.jpg"));
  } else {
    const avatar = await headerAvatar(web, publicAsset("avatar.jpg"));
    writeFileSync(join(web, "public", "muse-header.webp"), avatar);
    rmSync(join(web, "public", "muse-header.jpg"), { force: true });
  }
  for (const [mode, files] of Object.entries(defaults)) {
    const out = join(web, "public", "muse-defaults", mode);
    mkdirSync(out, { recursive: true });
    const entries = Object.entries(files).map(([file, digest]) => [
      file,
      verified(join(pack, mode, file), digest),
    ]);
    // Do not mix a public asset with half of a private local pair.
    const complete = entries.every(([, bytes]) => bytes);
    for (const [file, bytes] of entries) {
      writeFileSync(join(out, file), complete ? bytes : publicAsset(file));
    }
  }
}
