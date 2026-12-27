const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const yaml = require("js-yaml");

const workflowPath = path.resolve(__dirname, "../../.github/workflows/build.yml");

function loadWorkflow() {
    const raw = fs.readFileSync(workflowPath, "utf8");
    return yaml.load(raw);
}

function extractPrepareReleaseNotesScript(workflow) {
    const releaseJob = workflow.jobs?.release;
    assert.ok(releaseJob, "release job should exist");
    const step = releaseJob.steps.find((item) => item.id === "release-notes");
    assert.ok(step, "release-notes step should exist");
    assert.equal(step.env?.RELEASE_NOTES, "${{ inputs.release_notes }}");

    const runScript = step.run.trim();
    const match = runScript.match(/^node -e '([\s\S]*)'$/);
    assert.ok(match, "Prepare release notes step should invoke single-quoted node -e script");
    assert.equal(match[1].includes("'"), false, "Inline JS must not contain single quotes inside bash single-quoted string");
    return match[1];
}

function runPrepareReleaseNotes(jsCode, releaseNotes) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-release-notes-test-"));
    const githubOutput = path.join(tmpDir, "github-output.txt");
    fs.writeFileSync(githubOutput, "", "utf8");

    try {
        execFileSync(process.execPath, ["-e", jsCode], {
            env: {
                ...process.env,
                RELEASE_NOTES: releaseNotes,
                GITHUB_OUTPUT: githubOutput,
                RUNNER_TEMP: tmpDir,
            },
            encoding: "utf8",
        });

        const outputContent = fs.readFileSync(githubOutput, "utf8");
        const line = outputContent
            .split(/\r?\n/)
            .find((entry) => entry.startsWith("body_path="));
        assert.notEqual(line, undefined, "GITHUB_OUTPUT should include body_path=");
        const bodyPath = line.slice("body_path=".length);
        const bodyContent = bodyPath ? fs.readFileSync(bodyPath, "utf8") : null;
        return { bodyPath, bodyContent };
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

test("build.yml defines pre-release toggle and release notes workflow_dispatch inputs", () => {
    const workflow = loadWorkflow();
    const inputs = workflow.on?.workflow_dispatch?.inputs;
    assert.ok(inputs, "workflow_dispatch.inputs should exist");

    assert.ok(inputs.release_prerelease, "release_prerelease input should exist");
    assert.equal(inputs.release_prerelease.type, "boolean");
    assert.equal(inputs.release_prerelease.default, false);
    assert.match(inputs.release_prerelease.description, /pre-release/i);
    assert.match(inputs.release_prerelease.description, /latest/i);

    assert.ok(inputs.release_notes, "release_notes input should exist");
    assert.equal(inputs.release_notes.type, "string");
    assert.equal(inputs.release_notes.required, false);
    assert.equal(inputs.release_notes.default, "");
    assert.match(inputs.release_notes.description, /release notes/i);
});

test("build.yml wires prerelease, make_latest, and body_path into Upload GitHub Release", () => {
    const workflow = loadWorkflow();
    const releaseSteps = workflow.jobs?.release?.steps || [];
    const prepareIndex = releaseSteps.findIndex((step) => step.id === "release-notes");
    const uploadIndex = releaseSteps.findIndex(
        (step) => typeof step.uses === "string" && step.uses.startsWith("softprops/action-gh-release@")
    );

    assert.ok(prepareIndex >= 0, "Prepare release notes step should exist");
    assert.ok(uploadIndex > prepareIndex, "Upload GitHub Release should run after Prepare release notes");

    const uploadStep = releaseSteps[uploadIndex];
    assert.equal(uploadStep.with.prerelease, "${{ inputs.release_prerelease }}");
    assert.equal(
        uploadStep.with.make_latest,
        "${{ inputs.release_prerelease && 'false' || 'true' }}"
    );
    assert.equal(uploadStep.with.body_path, "${{ steps.release-notes.outputs.body_path }}");

    // Verify GitHub Actions ternary semantics for both toggle states
    const evaluateReleaseFlags = (isPrerelease) => ({
        prerelease: isPrerelease,
        make_latest: (isPrerelease && "false") || "true",
    });
    assert.deepEqual(evaluateReleaseFlags(false), { prerelease: false, make_latest: "true" });
    assert.deepEqual(evaluateReleaseFlags(true), { prerelease: true, make_latest: "false" });
});

test("build.yml Prepare release notes script handles empty, single-line, multiline, escaped, and special inputs", () => {
    const workflow = loadWorkflow();
    const jsCode = extractPrepareReleaseNotesScript(workflow);

    // Empty and whitespace-only inputs produce an empty body_path
    assert.deepEqual(runPrepareReleaseNotes(jsCode, ""), { bodyPath: "", bodyContent: null });
    assert.deepEqual(runPrepareReleaseNotes(jsCode, "   \t\r\n  "), { bodyPath: "", bodyContent: null });

    // Single-line input
    const singleLine = runPrepareReleaseNotes(jsCode, "Fixed subtitle scaling on Linux.");
    assert.ok(singleLine.bodyPath.endsWith("release-notes.md"));
    assert.equal(singleLine.bodyContent, "Fixed subtitle scaling on Linux.\n");

    // Literal \n sequences become Markdown newlines (GitHub UI single-line input box)
    const escapedNewlines = runPrepareReleaseNotes(
        jsCode,
        "## What's New\\n- Added pre-release toggle\\n- Added release notes input"
    );
    assert.equal(
        escapedNewlines.bodyContent,
        "## What's New\n- Added pre-release toggle\n- Added release notes input\n"
    );

    // Escaped \\n stays literal \n, and Windows paths without \n remain untouched
    const escapedLiteral = runPrepareReleaseNotes(
        jsCode,
        "Use \\\\n for line breaks; path C:\\Users\\Overlord\\app.exe"
    );
    assert.equal(
        escapedLiteral.bodyContent,
        "Use \\n for line breaks; path C:\\Users\\Overlord\\app.exe\n"
    );

    // Real multiline CRLF input preserves nested Markdown indentation
    const realMultiline = runPrepareReleaseNotes(
        jsCode,
        "## Highlights\r\n- Top item\r\n  - Nested item\r\n"
    );
    assert.equal(realMultiline.bodyContent, "## Highlights\n- Top item\n  - Nested item\n");

    // Special shell characters, quotes, backticks, and Unicode are preserved verbatim
    const specialChars = runPrepareReleaseNotes(
        jsCode,
        "Supports `code`, \"double\", 'single', $HOME, $(whoami) & 🚀"
    );
    assert.equal(
        specialChars.bodyContent,
        "Supports `code`, \"double\", 'single', $HOME, $(whoami) & 🚀\n"
    );
});
