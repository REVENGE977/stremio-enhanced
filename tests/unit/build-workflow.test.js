const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");
const yaml = require("js-yaml");

const repoRoot = path.resolve(__dirname, "../..");
const workflowPath = path.join(repoRoot, ".github/workflows/build.yml");

function loadWorkflow() {
    const raw = fs.readFileSync(workflowPath, "utf8");
    return yaml.load(raw);
}

function extractPrepareReleaseNotesScript(workflow) {
    const releaseJob = workflow.jobs?.release;
    assert.ok(releaseJob, "release job should exist");
    const step = releaseJob.steps.find((item) => item.id === "release-notes");
    assert.ok(step, "release-notes step should exist");

    const runScript = step.run.trim();
    const match = runScript.match(/^node -e '([\s\S]*)'$/);
    assert.ok(match, "Prepare release notes step should invoke single-quoted node -e script");
    assert.equal(match[1].includes("'"), false, "Inline JS must not contain single quotes inside bash single-quoted string");
    return match[1];
}

function runPrepareReleaseNotes(jsCode, options = {}) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-release-notes-test-"));
    const githubOutput = path.join(tmpDir, "github-output.txt");
    fs.writeFileSync(githubOutput, "", "utf8");

    const env = {
        ...process.env,
        GITHUB_OUTPUT: githubOutput,
        RUNNER_TEMP: tmpDir,
    };
    if (options.changelogPath !== undefined) {
        env.CHANGELOG_PATH = options.changelogPath;
    } else {
        delete env.CHANGELOG_PATH;
    }

    try {
        execFileSync(process.execPath, ["-e", jsCode], {
            cwd: repoRoot,
            env,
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

test("build.yml defines pre-release toggle and omits manual release_notes text input", () => {
    const workflow = loadWorkflow();
    const inputs = workflow.on?.workflow_dispatch?.inputs;
    assert.ok(inputs, "workflow_dispatch.inputs should exist");

    assert.ok(inputs.release_prerelease, "release_prerelease input should exist");
    assert.equal(inputs.release_prerelease.type, "boolean");
    assert.equal(inputs.release_prerelease.default, false);
    assert.match(inputs.release_prerelease.description, /pre-release/i);
    assert.match(inputs.release_prerelease.description, /latest/i);

    assert.equal(inputs.release_notes, undefined, "release_notes manual text input should not be present");
});

test("build.yml wires prerelease, make_latest, and changelog body_path into Upload GitHub Release", () => {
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

    const evaluateReleaseFlags = (isPrerelease) => ({
        prerelease: isPrerelease,
        make_latest: (isPrerelease && "false") || "true",
    });
    assert.deepEqual(evaluateReleaseFlags(false), { prerelease: false, make_latest: "true" });
    assert.deepEqual(evaluateReleaseFlags(true), { prerelease: true, make_latest: "false" });
});

test("build.yml writes the preview version into every build, before anything is built", () => {
    const { jobs } = loadWorkflow();
    assert.equal(jobs.configure.outputs.preview_version, "${{ steps.preview.outputs.version }}");
    assert.equal(jobs.configure.steps.find((step) => step.id === "preview").if, "inputs.release_prerelease");

    for (const jobName of ["build", "flatpak"]) {
        const job = jobs[jobName];
        assert.equal(job.needs, "configure", `${jobName} needs the configure outputs`);
        const index = job.steps.findIndex((step) => step.name === "Set preview version");
        assert.equal(index, 2, `${jobName} should set the version right after checkout and Node.js setup`);
        const step = job.steps[index];
        assert.equal(step.if, "needs.configure.outputs.preview_version != ''");
        assert.equal(step.env.PREVIEW_VERSION, "${{ needs.configure.outputs.preview_version }}");
    }
});

test("build.yml sets the preview version in the version file and package.json", (t) => {
    const { jobs } = loadWorkflow();
    for (const jobName of ["build", "flatpak"]) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-set-version-test-"));
        t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
        const original = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
        fs.copyFileSync(path.join(repoRoot, "package.json"), path.join(dir, "package.json"));

        const script = jobs[jobName].steps.find((step) => step.name === "Set preview version").run;
        const result = spawnSync("bash", ["-c", script], {
            cwd: dir,
            env: { ...process.env, PREVIEW_VERSION: "1.3.3-preview.4" },
            encoding: "utf8",
        });
        assert.equal(result.status, 0, result.stderr);
        assert.equal(fs.readFileSync(path.join(dir, "version"), "utf8"), "1.3.3-preview.4");
        const updated = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
        assert.deepEqual(updated, { ...original, version: "1.3.3-preview.4" });
    }
});

test("build.yml takes the preview version from the release tag and rejects unusable tags", (t) => {
    const script = loadWorkflow().jobs.configure.steps.find((step) => step.id === "preview").run;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-preview-version-test-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    const resolve = (releaseTag, ref = {}) => {
        fs.writeFileSync(path.join(dir, "output"), "");
        const result = spawnSync("bash", ["-c", script], {
            cwd: dir,
            env: { ...process.env, GITHUB_REF_TYPE: "branch", GITHUB_REF_NAME: "main", ...ref, RELEASE_TAG: releaseTag, GITHUB_OUTPUT: "output" },
            encoding: "utf8",
        });
        if (result.error) throw result.error;
        const output = fs.readFileSync(path.join(dir, "output"), "utf8");
        return result.status === 0 ? output.trim().replace(/^version=/, "") : null;
    };

    assert.equal(resolve("v1.3.3-preview.3"), "1.3.3-preview.3");
    assert.equal(resolve("  1.3.3-preview  "), "1.3.3-preview");
    assert.equal(resolve("", { GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: "v1.3.3-preview.4" }), "1.3.3-preview.4");
    for (const bad of ["", "v1.3.3", "preview.3", "v20261225181539", "v1.3.3-preview.", "v1.3.3-preview 3"]) {
        assert.equal(resolve(bad), null, `"${bad}" should be rejected`);
    }
});

// Without this, electron-builder uploads its own files to the release when the build runs from a tag. For v1.4.1
// that added the ARM64 installer under a name the updater would have given to x64 PCs.
test("every electron-builder command leaves publishing to the release job", () => {
    const { scripts } = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
    const sources = Object.entries(scripts).map(([name, script]) => [`package.json ${name}`, script]);
    for (const [jobName, job] of Object.entries(loadWorkflow().jobs)) {
        for (const step of job.steps) {
            if (step.run) sources.push([`build.yml ${jobName}: ${step.name}`, step.run]);
        }
    }

    const commands = sources.flatMap(([source, script]) =>
        script
            .split(/&&|\n/)
            .map((command) => command.trim())
            .filter((command) => /^(npx )?electron-builder\b/.test(command))
            .map((command) => ({ source, command }))
    );
    for (const prefix of ["package.json build:win:x64", "build.yml flatpak"]) {
        assert.ok(commands.some(({ source }) => source.startsWith(prefix)), `${prefix} should run electron-builder`);
    }
    for (const { source, command } of commands) {
        assert.match(command, / --publish never(\s|$)/, `${source} should pass --publish never`);
    }
});

test("build.yml extracts the latest section from the repository changelog.md", () => {
    const workflow = loadWorkflow();
    const jsCode = extractPrepareReleaseNotesScript(workflow);

    const result = runPrepareReleaseNotes(jsCode);
    assert.ok(result.bodyPath.endsWith("release-notes.md"));
    assert.ok(result.bodyContent, "bodyContent should be populated");

    const rawChangelog = fs.readFileSync(path.join(repoRoot, "changelog.md"), "utf8").replace(/\r\n?/g, "\n");
    const headings = [...rawChangelog.matchAll(/^##\s+.+$/gm)];
    assert.ok(headings.length > 0, "changelog.md should have at least one ## heading");
    const expectedLatest = rawChangelog.slice(headings[headings.length - 1].index).trim() + "\n";

    // If the changelog doesn't have the notes of the earlier previews, they're added after it.
    if (expectedLatest.includes("\n### Previous previews\n")) assert.equal(result.bodyContent, expectedLatest);
    else assert.equal(result.bodyContent.split("\n\n### Previous previews\n")[0].trim() + "\n", expectedLatest);
    assert.equal(result.bodyContent.includes("\r"), false, "output should normalize line endings to LF");
});

test("build.yml changelog extraction handles subheadings, fenced code blocks, CRLF, and empty/missing files", () => {
    const workflow = loadWorkflow();
    const jsCode = extractPrepareReleaseNotesScript(workflow);
    const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-changelog-fixtures-"));

    try {
        // Preserves ###/#### subheadings and ignores ## lines inside fenced code blocks
        const trickyPath = path.join(fixtureDir, "tricky.md");
        fs.writeFileSync(
            trickyPath,
            [
                "## Update v1.0.0",
                "- Older change",
                "",
                "## Update v1.1.0",
                "- Main feature",
                "### Notes",
                "- Nested detail",
                "```sh",
                "## Not a release heading",
                "echo hello",
                "```",
                "- Final bullet",
                "",
            ].join("\r\n"),
            "utf8"
        );
        const tricky = runPrepareReleaseNotes(jsCode, { changelogPath: trickyPath });
        assert.equal(
            tricky.bodyContent,
            [
                "## Update v1.1.0",
                "- Main feature",
                "### Notes",
                "- Nested detail",
                "```sh",
                "## Not a release heading",
                "echo hello",
                "```",
                "- Final bullet",
                "",
            ].join("\n")
        );

        // Empty changelog produces empty body_path
        const emptyPath = path.join(fixtureDir, "empty.md");
        fs.writeFileSync(emptyPath, "   \r\n  ", "utf8");
        assert.deepEqual(runPrepareReleaseNotes(jsCode, { changelogPath: emptyPath }), {
            bodyPath: "",
            bodyContent: null,
        });

        // Missing changelog produces empty body_path without failing
        const missingPath = path.join(fixtureDir, "does-not-exist.md");
        assert.deepEqual(runPrepareReleaseNotes(jsCode, { changelogPath: missingPath }), {
            bodyPath: "",
            bodyContent: null,
        });
    } finally {
        fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
});

test("build.yml adds the notes of earlier previews of the same version, collapsed", () => {
    const jsCode = extractPrepareReleaseNotesScript(loadWorkflow());
    const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), "stremio-changelog-fixtures-"));
    const changelogPath = path.join(fixtureDir, "changelog.md");
    const notesFor = (sections) => {
        fs.writeFileSync(changelogPath, sections.join("\r\n\r\n"), "utf8");
        return runPrepareReleaseNotes(jsCode, { changelogPath }).bodyContent;
    };

    const older = ["## v1.4.0-preview.1\n- Other version", "## Update v1.4.0\n- Stable"];
    const first = "## v1.5.0-preview.1\n### New\n- One";
    const second = "## v1.5.0-preview.2\n- Two\n```\n## Not a heading\n```";

    try {
        assert.equal(notesFor([...older, first]), `${first}\n`);
        assert.equal(
            notesFor([...older, first, second, "## v1.5.0-preview.10\n- Ten"]),
            [
                "## v1.5.0-preview.10\n- Ten",
                "### Previous previews",
                "<details>\n<summary>v1.5.0-preview.2</summary>",
                "- Two\n```\n## Not a heading\n```",
                "</details>",
                "<details>\n<summary>v1.5.0-preview.1</summary>",
                "### New\n- One",
                "</details>\n",
            ].join("\n\n")
        );
        // Notes that are in the changelog already aren't added again, or repeated inside of each other.
        const collapsed = "### Previous previews\n\n<details>\n<summary>v1.5.0-preview.1</summary>\n\n### New\n- One\n\n</details>";
        const secondWithNotes = `## v1.5.0-preview.2\n- Two\n\n${collapsed}`;
        assert.equal(notesFor([first, secondWithNotes]), `${secondWithNotes}\n`);
        const third = notesFor([first, secondWithNotes, "## v1.5.0-preview.3\n- Three"]);
        assert.equal(third.match(/<details>/g).length, 2);
        assert.equal(third.match(/- One/g).length, 1);
        // Full releases describe everything themselves.
        assert.equal(notesFor([first, second, "## Update v1.5.0\n- Final"]), "## Update v1.5.0\n- Final\n");
    } finally {
        fs.rmSync(fixtureDir, { recursive: true, force: true });
    }
});

test("build.yml uses Node 24-compatible major versions for all GitHub Actions", () => {
    const workflow = loadWorkflow();
    const minMajorByAction = {
        "actions/checkout": 5,
        "actions/setup-node": 5,
        "actions/setup-python": 6,
        "actions/cache": 5,
        "actions/upload-artifact": 6,
        "actions/download-artifact": 7,
        "softprops/action-gh-release": 3,
    };

    const usesEntries = [];
    for (const [jobName, job] of Object.entries(workflow.jobs || {})) {
        for (const step of job.steps || []) {
            if (typeof step.uses === "string") {
                usesEntries.push({ jobName, uses: step.uses });
            }
        }
    }

    assert.ok(usesEntries.length > 0, "workflow should contain action steps");
    for (const { jobName, uses } of usesEntries) {
        const match = uses.match(/^([^@]+)@v(\d+)(?:\.|$)/);
        assert.ok(match, `Unexpected action ref format in ${jobName}: ${uses}`);
        const [, actionName, majorStr] = match;
        const major = Number(majorStr);
        const minMajor = minMajorByAction[actionName];
        assert.notEqual(minMajor, undefined, `Unverified action in ${jobName}: ${uses}`);
        assert.ok(
            major >= minMajor,
            `${actionName}@v${major} in ${jobName} is below Node 24 minimum v${minMajor}`
        );
    }
});
