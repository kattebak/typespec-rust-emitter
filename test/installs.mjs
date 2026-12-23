// Fails unless the package is the file with this integrity, and everything else that npm
// installed is what the lockfile has.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const [integrity] = process.argv.slice(2);
const read = (file) => JSON.parse(readFileSync(file, "utf8")).packages;
const own = "node_modules/@kattebak/typespec-rust-emitter";
const expected = { ...read("locked.json"), [own]: { integrity } };
const installed = read("package-lock.json");
assert.ok(installed[own], "npm didn't install the package.");
for (const [path, found] of Object.entries(installed)) {
	assert.ok(expected[path], `${path} isn't in the lockfile.`);
	assert.equal(
		found.integrity,
		expected[path].integrity,
		`${path} isn't the file it has to be.`,
	);
}
