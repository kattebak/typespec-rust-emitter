import assert from "node:assert/strict";
import { test } from "node:test";
import { renderLiteral } from "./render.js";

test("a string keeps its backslashes, quotes and control characters", () => {
	assert.equal(
		renderLiteral('\\bar "x"\b\u202e'),
		String.raw`"\\bar \"x\"\u{8}\u{202e}"`,
	);
});
