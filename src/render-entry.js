import * as core from "@actions/core";
import { DefaultArtifactClient } from "@actions/artifact";
import { mkdtemp, readdir } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { identifier, integer, regularPath } from "./common.js";
import { DEFAULT_VERSION, prepareBinary } from "./install.js";
import { parseFormats, render } from "./render.js";

const UPLOAD_TIMEOUT = 120_000;

// The artifact client has no deadline of its own; a stalled upload must fail the step.
async function upload(client, name, files, directory, options) {
  core.info(`Uploading ${name}`);
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Uploading ${name} exceeded ${UPLOAD_TIMEOUT / 1000}s`)),
      UPLOAD_TIMEOUT,
    );
  });
  try {
    return await Promise.race([client.uploadArtifact(name, files, directory, options), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

try {
  if (["workflow_run", "pull_request_target"].includes(process.env.GITHUB_EVENT_NAME)) {
    throw new Error(
      "Run tapes in a pull_request job with read-only permissions, never in a privileged event",
    );
  }
  const key = identifier(core.getInput("comment-key") || "betamax", "comment-key");
  const variant = identifier(core.getInput("variant") || "default", "variant");
  const attempt = integer(process.env.GITHUB_RUN_ATTEMPT || "1", "run attempt", 1, 10000);
  const prefix = `betamax-${key}-${variant}-r${attempt}`;
  const directory = await mkdtemp(path.join(process.env.RUNNER_TEMP || os.tmpdir(), "betamax-"));
  const root = await regularPath(
    process.env.GITHUB_WORKSPACE,
    core.getInput("working-directory") || ".",
    true,
  );
  const formats = parseFormats(core.getInput("formats") || "gif,png");
  const timeout =
    integer(core.getInput("timeout-seconds") || "120", "timeout-seconds", 1, 1800) * 1000;
  const retentionDays = integer(core.getInput("retention-days") || "14", "retention-days", 1, 90);
  const suppliedBinary = core.getInput("binary");
  core.info(
    suppliedBinary
      ? "Rendering tapes with the supplied Betamax executable"
      : "Installing a verified Betamax release and rendering terminal tapes",
  );
  core.setOutput("output-directory", directory);
  try {
    const binary = await prepareBinary({
      root,
      directory: path.join(directory, "bin"),
      binary: suppliedBinary,
      version: core.getInput("version") || DEFAULT_VERSION,
      checksum: core.getInput("sha256"),
      dependencies: core.getBooleanInput("install-dependencies"),
      formats,
      // Later steps, such as media checks, find the downloaded ffmpeg and ffprobe too.
      addPath: core.addPath,
      info: core.info,
    });
    const result = await render({
      root,
      directory,
      binary,
      patterns: core.getInput("tapes") || "**/*.tape",
      formats,
      timeout,
      extraOutputs: core.getInput("extra-outputs"),
      prefix,
      info: core.info,
    });
    const client = new DefaultArtifactClient();
    const gallery = await upload(
      client,
      path.basename(result.gallery),
      [result.gallery],
      directory,
      { retentionDays, skipArchive: true },
    );
    const url = `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}/artifacts/${gallery.id}`;
    core.setOutput("artifact-url", url);
    core.setOutput("artifact-id", gallery.id);
    for (const item of result.media) {
      await upload(client, item.name, [item.path], directory, {
        retentionDays,
        skipArchive: true,
      });
    }
    const passed = result.results.filter((row) => row.status === "passed").length;
    core.setOutput("tapes-passed", passed);
    core.setOutput("tapes-failed", result.results.length - passed);
    await core.summary
      .addHeading("Terminal previews")
      .addLink("Open gallery", url)
      .addRaw(
        `\n\n${passed}/${result.results.length} tapes passed. Artifacts require GitHub sign-in and expire after retention.\n`,
      )
      .write();
    if (passed !== result.results.length || result.problems.length)
      core.setFailed("Some tapes or media outputs failed. Open the gallery and diagnostics.");
  } finally {
    try {
      const logs = (await readdir(directory))
        .filter((name) => name.endsWith(".log") || name === "manifest.json")
        .map((name) => path.join(directory, name));
      try {
        const setupLogs = await readdir(path.join(directory, "bin"));
        logs.push(
          ...setupLogs
            .filter((name) => name.endsWith(".log"))
            .map((name) => path.join(directory, "bin", name)),
        );
      } catch (error) {
        if (error.code !== "ENOENT") core.warning(`Could not collect setup logs: ${error.message}`);
      }
      if (logs.length) {
        await upload(new DefaultArtifactClient(), `${prefix}-diagnostics`, logs, directory, {
          retentionDays,
        });
      }
    } catch (error) {
      core.warning(`Could not upload diagnostics: ${error.message}`);
    }
  }
} catch (error) {
  core.setFailed(error.message);
}
