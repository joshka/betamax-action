import { access, chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import { constants } from "node:fs";
import path from "node:path";
import CHECKSUMS from "./checksums.json" with { type: "json" };
import { digest, regularPath } from "./common.js";
import { download } from "./download.js";
import { execute } from "./process.js";

// Renovate updates this along with action.yml and the README.
export const DEFAULT_VERSION = "0.7.1";

export async function prepareBinary({
  root,
  directory,
  binary,
  version,
  checksum,
  dependencies,
  formats = [],
  fonts = FONTS,
  fontDirectory = path.join(os.homedir(), ".local/share/fonts/betamax"),
  ffmpeg,
  addPath = prependPath,
  info = () => {},
}) {
  const executable = binary
    ? await localBinary(root, binary)
    : await installRelease(directory, version, checksum, info);
  if (dependencies) {
    await installFfmpeg(directory, formats, info, addPath, ffmpeg);
    await installFonts(fontDirectory, fonts, info);
  }
  return executable;
}

async function localBinary(root, candidate) {
  try {
    const executable = await regularPath(root, candidate);
    await access(executable, constants.X_OK);
    return executable;
  } catch (error) {
    throw new Error(
      `Invalid binary input: provide an existing executable file inside working-directory, without symlinks (${error.message})`,
      { cause: error },
    );
  }
}

async function installRelease(directory, version, checksum, info) {
  if (process.platform !== "linux" || !["x64", "arm64"].includes(process.arch)) {
    throw new Error("The action supports Ubuntu x64 and ARM64 runners");
  }
  if (!/^\d+\.\d+\.\d+$/.test(version))
    throw new Error("version must be an exact release such as 0.1.18");
  const target = `${process.arch === "x64" ? "x86_64" : "aarch64"}-unknown-linux-gnu`;
  const expected = checksum || CHECKSUMS[`${version}-${target}`];
  if (!/^[a-f0-9]{64}$/.test(expected ?? ""))
    throw new Error("This version requires an explicit sha256 archive checksum");
  const name = `betamax-${version}-${target}.tgz`;
  const url = `https://github.com/joshka/betamax/releases/download/betamax-v${version}/${name}`;
  const bytes = await download(url, { label: "Betamax", timeout: 60_000, info });
  if (digest(bytes) !== expected) throw new Error("Betamax archive checksum mismatch");
  await mkdir(directory, { recursive: true });
  const archive = path.join(directory, name);
  await writeFile(archive, bytes);
  const result = await execute("tar", ["-xzf", archive, "-C", directory, "betamax"]);
  if (result.code !== 0) throw new Error("Could not extract verified Betamax archive");
  const binary = path.join(directory, "betamax");
  await chmod(binary, 0o755);
  return binary;
}

// Betamax bundles JetBrains Mono and writes GIF, PNG and WebP itself; only MP4 and WebM need
// ffmpeg. It comes from a pinned FFmpeg-Builds static release instead of apt, because Ubuntu's
// archives on hosted runners can take minutes to serve packages or stall entirely. Month-end
// autobuilds are kept long term upstream; daily ones are pruned after a few weeks.
const FFMPEG_RELEASE =
  "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-10-31-12-59";
const FFMPEG = {
  x64: {
    name: "ffmpeg-n9.0.2-39-g7adfbe40dc-linux64-gpl-9.0",
    sha256: "73e29a56974ae5a651133a04584c7483b21afe941e17dc91d79814a758b608d3",
  },
  arm64: {
    name: "ffmpeg-n9.0.2-39-g7adfbe40dc-linuxarm64-gpl-9.0",
    sha256: "6cad88ae5bcec356cfc5d7979a036cc4007128201928a0cf243df3db483276cc",
  },
};

export function needsFfmpeg(formats) {
  return formats.some((format) => ["mp4", "webm"].includes(format));
}

// Fallback fonts come from fast CDNs with pinned digests instead of apt: Ubuntu's archives can take
// minutes to serve them. Noto Sans CJK (which also contains Noto Sans Mono CJK) is the upstream
// Sans2.004 release. DejaVu and Noto core are Debian's builds of the same versions Ubuntu 24.04
// ships; the Noto files are byte-identical to Ubuntu's. fontdb and fontconfig both scan
// ~/.local/share/fonts, so nothing needs root.
const CJK = "https://raw.githubusercontent.com/notofonts/noto-cjk/Sans2.004/Sans/OTC";
const DEBIAN = "https://deb.debian.org/debian/pool/main/f";
const FONTS = {
  "NotoSansCJK-Regular.ttc": {
    url: `${CJK}/NotoSansCJK-Regular.ttc`,
    sha256: "b76b0433203017ca80401b2ee0dd69350349871c4b19d504c34dbdd80541690a",
  },
  "NotoSansCJK-Bold.ttc": {
    url: `${CJK}/NotoSansCJK-Bold.ttc`,
    sha256: "faa5f3656a78b2e2d450d27fe8382c778bc2b6bb5ea29c986664a6a435056ceb",
  },
  "fonts-dejavu-core": {
    url: `${DEBIAN}/fonts-dejavu/fonts-dejavu-core_2.37-8_all.deb`,
    sha256: "86635b3d25b3655fc11cb3ecc3af59f0bf19643b02b94f2de48bd10253cdba12",
    deb: true,
  },
  "fonts-dejavu-mono": {
    url: `${DEBIAN}/fonts-dejavu/fonts-dejavu-mono_2.37-8_all.deb`,
    sha256: "3003e98a5debfdeadc7040a7f715fe9fe6fb67f68deacf6049b54e30f07fc014",
    deb: true,
  },
  "fonts-noto-core": {
    url: `${DEBIAN}/fonts-noto/fonts-noto-core_20201225-2_all.deb`,
    sha256: "97978d09b68445fcf85342b106cd2e812d7813e3d5626f9884a5f344c3a55973",
    deb: true,
  },
  "fonts-noto-mono": {
    url: `${DEBIAN}/fonts-noto/fonts-noto-mono_20201225-2_all.deb`,
    sha256: "7636f002caeb4a4082f69e2d9b8eb89da6c50b9c67f55db84e68638049b06006",
    deb: true,
  },
};

async function installFonts(directory, fonts, info) {
  await mkdir(directory, { recursive: true });
  for (const [name, { url, sha256, deb }] of Object.entries(fonts)) {
    const target = path.join(directory, name);
    // A package unpacks to a directory, so a marker records which verified archive it came from.
    const marker = deb ? path.join(target, ".sha256") : target;
    try {
      const installed = await readFile(marker);
      if ((deb ? installed.toString() : digest(installed)) === sha256) continue;
    } catch {
      // Not installed yet.
    }
    info(`Downloading ${name}`);
    const bytes = await download(url, { label: `Font ${name}`, timeout: 120_000, info });
    if (digest(bytes) !== sha256) throw new Error(`Font checksum mismatch for ${name}`);
    if (!deb) {
      await writeFile(target, bytes);
      continue;
    }
    const scratch = await mkdtemp(path.join(os.tmpdir(), "betamax-fonts-"));
    try {
      const archive = path.join(scratch, `${name}.deb`);
      await writeFile(archive, bytes);
      const result = await execute("dpkg-deb", ["-x", archive, path.join(scratch, "root")]);
      if (result.code !== 0) throw new Error(`Could not unpack verified font package ${name}`);
      await rm(target, { recursive: true, force: true });
      await cp(path.join(scratch, "root/usr/share/fonts"), target, { recursive: true });
      await writeFile(marker, sha256);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
}

async function installFfmpeg(directory, formats, info, addPath, build = FFMPEG[process.arch]) {
  if (!needsFfmpeg(formats)) return;
  if (!build) throw new Error("ffmpeg is available only for x64 and ARM64 runners");
  const { name, sha256, url = `${FFMPEG_RELEASE}/${name}.tar.xz` } = build;
  info(`Downloading ${name}`);
  const bytes = await download(url, { label: "ffmpeg", timeout: 180_000, info });
  if (digest(bytes) !== sha256) throw new Error("ffmpeg archive checksum mismatch");
  await mkdir(directory, { recursive: true });
  const archive = path.join(directory, `${name}.tar.xz`);
  await writeFile(archive, bytes);
  const members = ["ffmpeg", "ffprobe"].map((tool) => `${name}/bin/${tool}`);
  const result = await execute("tar", ["-xJf", archive, "-C", directory, ...members]);
  await rm(archive, { force: true });
  if (result.code !== 0) throw new Error("Could not extract verified ffmpeg archive");
  addPath(path.join(directory, name, "bin"));
}

function prependPath(directory) {
  process.env.PATH = `${directory}${path.delimiter}${process.env.PATH ?? ""}`;
}
