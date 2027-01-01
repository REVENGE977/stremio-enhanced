/**
 * Checks that plugins can't get at each other's settings or press Enhanced's buttons, and that a mouse, a keyboard and
 * a controller still can.
 *
 * The other E2E tests use `--test-bridge`, which treats every click as real, so they can't check this. This one runs the
 * app's preload script on a small local page, in a window that is never shown. It needs no internet connection.
 *
 * Usage:
 *   npm run dist && npm run test:e2e:security
 */
const { spawn } = require("node:child_process");
const path = require("node:path");
const { useTemporaryAppData } = require("./harness");

const { appData, remove } = useTemporaryAppData();
const env = { ...process.env, SECURITY_TEST_DATA: appData };
delete env.ELECTRON_RUN_AS_NODE;
delete env.STREMIO_TEST_BRIDGE;

const child = spawn(require("electron"), [path.join(__dirname, "security", "main.js")], { stdio: "inherit", env });
child.on("exit", (code) => {
    remove();
    process.exit(code ?? 1);
});
