import assert from "node:assert/strict";
import { test } from "node:test";
import { compileGlob, DataClassification, normalizeText } from "./classification.ts";

const POLICY = `
default = "confidential"
default_message = "team"

[[class]]
name = "open"

[[class]]
name = "team"

[[class]]
name = "confidential"
keywords = ["health", "salary", "médecin", "impôt", "psy"]
patterns = ['\\b(?:10\\.\\d{1,3}|192\\.168)\\.\\d{1,3}\\.\\d{1,3}\\b', '\\b[a-z0-9-]+\\.internal\\b']

[[class]]
name = "forbidden"
blocked = true

[[rule]]
path = "docs/**"
class = "team"

[[rule]]
path = "**/*.env"
class = "forbidden"

[[rule]]
path = "secrets/**"
class = "forbidden"

[[rule]]
path = "docs/public-*"
class = "open"

[[rule]]
path = "ops/notes.md"
class = "confidential"
`;

test("DataClassification supports custom renamed categories and sensitivity order", () => {
  const cls = DataClassification.fromToml(POLICY);
  assert.deepEqual(cls.names, ["open", "team", "confidential", "forbidden"]);
  assert.deepEqual(cls.usableNames, ["open", "team", "confidential"]);
  assert.deepEqual(cls.blockedNames, ["forbidden"]);
  assert.equal(cls.defaultClass, "confidential");
  assert.equal(cls.defaultMessageClass, "team");
  assert.ok(cls.compare("open", "confidential") < 0);
  assert.equal(cls.highest(["open", "team", "open"]), "team");
  assert.equal(cls.highest([]), "confidential");
});

test("DataClassification enforces mandatory blocked class invariant by default", () => {
  const noBlocked = `
[[class]]
name = "open"

[[class]]
name = "private"
`;
  assert.throws(() => DataClassification.fromToml(noBlocked), /blocked = true/);
  // Explicit opt-out works when a caller genuinely wants no blocked class.
  const optedOut = DataClassification.fromToml(`require_blocked = false\n${noBlocked}`);
  assert.deepEqual(optedOut.blockedNames, []);
});

test("DataClassification: blocked path rules always win even when listed after broader rules", () => {
  const cls = DataClassification.fromToml(POLICY);
  // docs/** is listed BEFORE **/*.env in POLICY, yet docs/prod.env MUST still classify as forbidden.
  assert.equal(cls.classifyPath("docs/prod.env").name, "forbidden");
  assert.equal(cls.classifyPath("docs/prod.env").blocked, true);
  assert.equal(cls.classifyPath("secrets/api.key").name, "forbidden");
  assert.equal(cls.classifyPath("docs/guide.md").name, "team");
  assert.equal(cls.classifyPath("unmatched/file.ts").name, "confidential");
  // Highest class across multiple paths wins.
  assert.equal(cls.classifyPaths(["docs/guide.md", "docs/prod.env"]).name, "forbidden");
  assert.equal(cls.classifyPaths(["docs/guide.md", "ops/notes.md"]).name, "confidential");
});

test("DataClassification.classifyText normalizes diacritics, respects word boundaries, and matches regex patterns", () => {
  const cls = DataClassification.fromToml(POLICY);
  assert.equal(cls.classifyText("verifier mes impots 2026").name, "confidential");
  assert.equal(cls.classifyText("rdv medecin demain").name, "confidential");
  // Word-start boundary prevents "autopsy" from triggering "psy".
  assert.equal(cls.classifyText("run autopsy on the failing test").name, "team");
  assert.equal(cls.classifyText("call the psy tomorrow").name, "confidential");
  // Regex patterns match private IPs and internal hostnames.
  assert.equal(cls.classifyText("check 192.168.10.1 firewall").name, "confidential");
  assert.equal(cls.classifyText("restart app.internal now").name, "confidential");
  // Extra keywords supplied at runtime extend the named class without modifying config.
  assert.equal(
    cls.classifyText("project codename zephyr", { confidential: ["zephyr"] }).name,
    "confidential",
  );
  assert.equal(cls.classifyText("ordinary status check").name, "team");
});

test("DataClassification rejects duplicate classes, unknown rule classes and invalid regexes", () => {
  assert.throws(
    () =>
      DataClassification.fromToml(`
[[class]]
name = "a"
[[class]]
name = "a"
blocked = true
`),
    /duplicate class/,
  );
  assert.throws(
    () =>
      DataClassification.fromToml(`
[[class]]
name = "a"
blocked = true
[[rule]]
path = "x/**"
class = "missing"
`),
    /unknown class/,
  );
  assert.throws(
    () =>
      DataClassification.fromToml(`
[[class]]
name = "a"
blocked = true
patterns = ["[unclosed"]
`),
    /invalid regular expression/,
  );
});

test("compileGlob and normalizeText handle common patterns cleanly", () => {
  assert.equal(normalizeText("Impôt Médecin"), "impot medecin");
  assert.ok(compileGlob("**/*.env").test("a/b/c.env"));
  assert.ok(compileGlob("**/*.env").test(".env"));
  assert.ok(!compileGlob("*.env").test("a/.env"));
  assert.ok(compileGlob("dir/?/file.ts").test("dir/x/file.ts"));
});
