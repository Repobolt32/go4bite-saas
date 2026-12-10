import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(path, "utf8");
const maxTurns = (workflow) => Number(/--max-turns\s+(\d+)/.exec(workflow)[1]);
const tools = (workflow) => /--allowedTools\s+\x22([^\x22]+)\x22/.exec(workflow)[1];

const implementer = read(".github/workflows/claude.yml");
const reviewer = read(".github/workflows/agent-review.yml");
const retro = read(".github/workflows/factory-retro.yml");

assert.ok(maxTurns(implementer) >= 400, "implementer --max-turns must stay >= 400 (S1-02 hit 200)");
assert.ok(maxTurns(reviewer) >= 120, "reviewer --max-turns must stay >= 120 (S1-01 review hit 60)");
assert.ok(maxTurns(retro) >= 120, "retro --max-turns must stay >= 120 (its first live run hit 80)");

assert.match(implementer, /--effort max/, "implementer must run at --effort max");
assert.match(reviewer, /--effort high/, "reviewer must run at --effort high");
assert.match(retro, /--effort high/, "retro must run at --effort high");

const retroTools = tools(retro);
assert.match(retroTools, /(?:^|,)Edit(?:,|$)/, "retro lost Edit (PR #25)");
assert.match(retroTools, /(?:^|,)Write(?:,|$)/, "retro lost Write (PR #25)");

const reviewerTools = tools(reviewer);
assert.doesNotMatch(reviewerTools, /(?:^|,)(?:Edit|Write)(?:,|$)/, "reviewer gained write tools");
assert.match(reviewerTools, /Bash\(gh pr diff:\*\)/, "reviewer lost gh pr diff");

assert.match(reviewer, /timeout-minutes:\s*(?:3[5-9]|[4-9]\d|\d{3,})/, "reviewer timeout fell below 35 minutes");

assert.match(reviewer, /upload-artifact/, "reviewer lost its transcript artifact");
assert.match(reviewer, /execution_file/, "reviewer transcript is not wired");
assert.match(retro, /upload-artifact/, "retro lost its transcript artifact");
assert.match(retro, /execution_file/, "retro transcript is not wired");

assert.match(retro, /stop immediately/, "retro no longer stops after opening its PR");
assert.match(implementer, /NEVER merge anything/, "implementer lost the never-merge limit");
assert.match(implementer, /NEVER push to master/, "implementer lost the never-push-to-master limit");
assert.match(retro, /Never merge anything/, "retro lost the never-merge limit");

console.log("Factory workflow checks passed");
