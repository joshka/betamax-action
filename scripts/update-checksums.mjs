import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import CHECKSUMS from "../src/checksums.json" with { type: "json" };
import { digest } from "../src/common.js";
import { DEFAULT_VERSION } from "../src/install.js";

// Adds the default Betamax release to src/checksums.json. Needs an authenticated gh. An archive is
// accepted only if its hash matches GitHub's asset digest and its build attestation verifies.
const REPOSITORY = "joshka/betamax";
const tag = `betamax-v${DEFAULT_VERSION}`;
const targets = ["aarch64-unknown-linux-gnu", "x86_64-unknown-linux-gnu"];
const missing = targets.filter((target) => !CHECKSUMS[`${DEFAULT_VERSION}-${target}`]);
const gh = (...args) => execFileSync("gh", [...args, "--repo", REPOSITORY], { encoding: "utf8" });

if (missing.length) {
  const { assets } = JSON.parse(gh("release", "view", tag, "--json", "assets"));
  const directory = await mkdtemp(path.join(os.tmpdir(), "betamax-checksums-"));
  const added = {};
  try {
    for (const target of missing) {
      const name = `betamax-${DEFAULT_VERSION}-${target}.tgz`;
      const asset = assets.find((candidate) => candidate.name === name);
      if (!asset) throw new Error(`${tag} has no ${name} yet; rerun once its assets are uploaded`);
      gh("release", "download", tag, "--pattern", name, "--dir", directory);
      const archive = path.join(directory, name);
      const sha256 = digest(await readFile(archive));
      if (asset.digest !== `sha256:${sha256}`)
        throw new Error(`${name} does not match its release asset digest`);
      gh("attestation", "verify", archive);
      added[`${DEFAULT_VERSION}-${target}`] = sha256;
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  await writeFile("src/checksums.json", `${JSON.stringify({ ...added, ...CHECKSUMS }, null, 2)}\n`);
}
console.log(`Betamax ${DEFAULT_VERSION}: added ${missing.length} checksums`);
