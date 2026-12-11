import assert from "node:assert/strict";
import test from "node:test";
import { scanText } from "../tools/check-repository.mjs";

test("accepts ordinary repository text", () => {
  assert.deepEqual(scanText("Wil stores local project metadata."), []);
});

test("reports credential-like values without returning their contents", () => {
  const content = `token=${"sk-"}${"x".repeat(24)}`;
  const findings = scanText(content);

  assert.deepEqual(findings, [{ line: 1, category: "credential-like value" }]);
  assert.equal(JSON.stringify(findings).includes(content), false);
});

test("reports personal Windows user paths", () => {
  const path = `D:${"\\Users\\"}developer${"\\"}project`;
  assert.deepEqual(scanText(path), [{ line: 1, category: "absolute user path" }]);
});

test("reports private key markers", () => {
  const marker = ["-----BEGIN", " PRIVATE KEY-----"].join("");
  assert.deepEqual(scanText(marker), [{ line: 1, category: "private key material" }]);
});
