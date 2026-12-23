import assert from "node:assert/strict";
import { test } from "node:test";
import { joinLines } from "./help.js";

test("the lines of a paragraph become one, and paragraphs stay apart", () => {
	assert.equal(
		joinLines("Moves the\nmessages in\n2024. Then stops.\n\nMore\nof it.\n"),
		"Moves the messages in 2024. Then stops.\n\nMore of it.",
	);
});

test("each item of a list keeps a line of its own", () => {
	assert.equal(
		joinLines(`One of
these:
- the first
  goes on
  1. inner
     goes on
  2. inner
- the second

  has more
  to say
* the third

After the
list.`),
		`One of these:
- the first goes on
  1. inner goes on
  2. inner
- the second

  has more to say
* the third

After the list.`,
	);
});

test("what has its own lines in Markdown keeps them", () => {
	const text = `# Head
Text  
apart

| a | b |
| 1 | 2 |

> quoted
> twice

    indented
    code

\`\`\`json
{
  "a": 1
}
\`\`\``;
	assert.equal(joinLines(text), text.replace("Text  ", "Text"));
});
