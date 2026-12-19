import { spawn } from "node:child_process";

const npxCmd = process.platform === "win32" ? "npx.cmd" : "npx";

const api = spawn("node", ["server/index.js"], { stdio: "inherit" });
const web = spawn(npxCmd, ["vite"], {
  stdio: "inherit",
  shell: process.platform === "win32",
});

function shutdown(code = 0) {
  api.kill();
  web.kill();
  process.exit(code);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
api.on("exit", (code) => {
  if (code && code !== 0) shutdown(code);
});
web.on("exit", (code) => {
  if (code && code !== 0) shutdown(code);
});
