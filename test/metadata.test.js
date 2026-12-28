import test from "node:test";
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { load } from "js-yaml";
import CHECKSUMS from "../src/checksums.json" with { type: "json" };
import { DEFAULT_VERSION } from "../src/install.js";

for (const file of ["action.yml", "report/action.yml"]) {
  test(`${file} has valid input metadata and a bundled Node entry point`, async () => {
    // Strict YAML loading catches duplicate fields that formatters can preserve.
    const action = load(await readFile(file, "utf8"));
    assert.equal(action.runs.using, "node24");
    assert.ok((await stat(path.join(path.dirname(file), action.runs.main))).isFile());
    for (const [name, input] of Object.entries(action.inputs)) {
      assert.ok(input && typeof input.description === "string", `${name} needs a description`);
      if (input.default !== undefined) assert.equal(typeof input.default, "string");
    }
    for (const output of Object.values(action.outputs))
      assert.equal(typeof output.description, "string");
  });
}

test("the default Betamax release has checksums for both architectures", () => {
  for (const target of ["aarch64-unknown-linux-gnu", "x86_64-unknown-linux-gnu"])
    assert.match(CHECKSUMS[`${DEFAULT_VERSION}-${target}`] ?? "", /^[a-f0-9]{64}$/);
});

test("Renovate finds the default Betamax release in every file that names it", async () => {
  const { customManagers } = JSON.parse(await readFile(".github/renovate.json", "utf8"));
  const [{ managerFilePatterns, matchStrings }] = customManagers;
  const files = ["action.yml", "src/install.js", "README.md"];
  assert.equal(managerFilePatterns.length, files.length);
  for (const [index, file] of files.entries()) {
    assert.match(file, new RegExp(managerFilePatterns[index].slice(1, -1)));
    const content = await readFile(file, "utf8");
    const versions = matchStrings.flatMap((pattern) =>
      [...content.matchAll(new RegExp(pattern, "g"))].map((match) => match.groups.currentValue),
    );
    assert.deepEqual(versions, [DEFAULT_VERSION], file);
  }
});
