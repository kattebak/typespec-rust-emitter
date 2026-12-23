// Fails when npm installed anything next to the package that the lockfile doesn't have.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (file) => JSON.parse(readFileSync(file, "utf8")).packages;
const locked = read("locked.json");
const installed = read("package-lock.json");
delete installed["node_modules/@kattebak/typespec-rust-emitter"];
for (const [path, found] of Object.entries(installed)) {
	assert.ok(locked[path], `${path} isn't in the lockfile.`);
	assert.equal(
		found.integrity,
		locked[path].integrity,
		`${path} isn't the file in the lockfile.`,
	);
}
