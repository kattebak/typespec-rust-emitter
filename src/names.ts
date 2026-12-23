const KEYWORDS = new Set(
	"abstract as async await become box break const continue do dyn else enum extern false final fn for gen if impl in let loop macro match mod move mut override priv pub ref return static struct trait true try type typeof unsafe unsized use virtual where while yield".split(
		" ",
	),
);

/** Keywords that Rust refuses as raw identifiers. */
const PATH_KEYWORDS = new Set(["crate", "self", "super"]);

/** Names the written code uses itself, so no type of the contract gets one. */
const TAKEN_TYPES = new Set(
	"BTreeMap Box Deserialize Option Self Serialize String Vec".split(" "),
);

function spaced(name: string): string {
	return name
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
}

function words(name: string): string[] {
	return spaced(name)
		.split(/[^A-Za-z0-9]+/)
		.filter((word) => word !== "");
}

/** `UUID` gives `Uuid`, `\\Seen` gives `Seen` and `1` gives `N1`. */
export function toPascalCase(name: string): string {
	const joined = words(name)
		.map((word) => word[0].toUpperCase() + word.slice(1).toLowerCase())
		.join("");
	return /^[0-9]/.test(joined) ? `N${joined}` : joined || "Value";
}

/** Like `toPascalCase`, but `Option` gives `OptionValue`. */
export function toTypeName(name: string): string {
	const type = toPascalCase(name);
	return TAKEN_TYPES.has(type) ? `${type}Value` : type;
}

/** `accountId` gives `account_id` and `type` gives `r#type`. */
export function toFieldName(name: string): string {
	const joined = words(name).join("_").toLowerCase();
	if (KEYWORDS.has(joined)) return `r#${joined}`;
	if (PATH_KEYWORDS.has(joined)) return `${joined}_`;
	return /^[0-9]/.test(joined) ? `n${joined}` : joined || "value";
}

/** `accountId` gives `account-id`. */
export function toKebabCase(name: string): string {
	return words(name).join("-").toLowerCase();
}

/** `accountId` gives `ACCOUNT ID`. Rust never sees it, so it keeps every letter. */
export function toHead(name: string): string {
	const text = spaced(name)
		.replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
		.trim();
	return (text || name).toUpperCase();
}

/** `listLabels` gives `List labels`. */
export function toSentence(name: string): string {
	const text = words(name).join(" ").toLowerCase();
	return text.slice(0, 1).toUpperCase() + text.slice(1);
}

/** Adds the suffix until no other name in `taken` is the same, then takes it. */
export function claimName(
	name: string,
	taken: Set<string>,
	suffix: string,
): string {
	if (taken.has(name)) return claimName(name + suffix, taken, suffix);
	taken.add(name);
	return name;
}
