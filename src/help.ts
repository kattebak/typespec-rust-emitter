/**
 * Joins the lines of each paragraph, which the contract breaks to fit its file. What
 * Markdown keeps apart stays: paragraphs, the items of a list, headings, quotes, tables and
 * code.
 */
export function joinLines(text: string): string {
	const lines: string[] = [];
	let fence: string | undefined;
	let isOpen = false;
	let isInList = false;
	for (const line of text.trim().split(/\r?\n/)) {
		const own = line.trim();
		const mark = /^(```|~~~)/.exec(own)?.[0];
		if (fence || mark) {
			lines.push(line.trimEnd());
			fence = fence ? (own.startsWith(fence) ? undefined : fence) : mark;
			isOpen = false;
			continue;
		}
		const item = /^(?:[-*+]|(\d+)[.)])\s/.exec(own);
		// A number at the start of a line is mostly a part of the sentence.
		const isItem = item && (!isOpen || isInList || Number(item[1] ?? 1) === 1);
		const isCode: boolean = !isOpen && !isInList && /^( {4}|\t)/.test(line);
		const isWhole: boolean =
			own === "" || isCode || /^(#{1,6}\s|>|\|)/.test(own);
		if (isOpen && !isItem && !isWhole) {
			lines[lines.length - 1] += ` ${own}`;
		} else {
			lines.push(line.trimEnd());
		}
		if (isItem) isInList = true;
		else if (own !== "" && !isOpen && !/^\s/.test(line)) isInList = false;
		// Two spaces at the end of a line keep the next one apart.
		isOpen = !isWhole && !/ {2}$/.test(line);
	}
	return lines.join("\n");
}
