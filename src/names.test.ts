import assert from "node:assert/strict";
import { test } from "node:test";
import {
	claimName,
	toFieldName,
	toHead,
	toPascalCase,
	toTypeName,
} from "./names.js";

test("type and variant names become Pascal case", () => {
	assert.equal(toPascalCase("UUID"), "Uuid");
	assert.equal(toPascalCase("listGitHubRepos"), "ListGitHubRepos");
	assert.equal(toPascalCase("\\Seen"), "Seen");
	assert.equal(toPascalCase("not_authenticated"), "NotAuthenticated");
	assert.equal(toPascalCase("7bit"), "N7bit");
	assert.equal(toPascalCase("*"), "Value");
});

test("a type never takes a name the written code uses", () => {
	assert.equal(toTypeName("Option"), "OptionValue");
	assert.equal(toTypeName("Options"), "Options");
});

test("field names become snake case and escape keywords", () => {
	assert.equal(toFieldName("imapStartTls"), "imap_start_tls");
	assert.equal(toFieldName("type"), "r#type");
	assert.equal(toFieldName("self"), "self_");
	assert.equal(toFieldName("2fa"), "n2fa");
});

test("a table head is words, with every letter", () => {
	assert.equal(toHead("accountId"), "ACCOUNT ID");
	assert.equal(toHead("dtStart"), "DT START");
	assert.equal(toHead("imapTLSPort"), "IMAP TLS PORT");
	assert.equal(toHead("full_path"), "FULL PATH");
	assert.equal(toHead("$ref"), "REF");
	assert.equal(toHead("prénomUsuel"), "PRÉNOM USUEL");
	assert.equal(toHead("*"), "*");
});

test("a second claim on a name gets a suffix", () => {
	const taken = new Set(["Unknown"]);
	assert.equal(claimName("Unknown", taken, "Value"), "UnknownValue");
	assert.equal(claimName("Unknown", taken, "Value"), "UnknownValueValue");
});
