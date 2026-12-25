#!/usr/bin/env node
/**
 * Meridian unified cross-platform dev runner.
 * Spawns the Express/Soroban backend (`node server/index.mjs`) and the Vite
 * frontend dev server (`npm --prefix web run dev`) together and shuts both
 * down cleanly on SIGINT/SIGTERM or if either process exits.
 */

import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const backendPort = process.env.PORT?.trim() || "4020";
const apiUrl = `http://127.0.0.1:${backendPort}`;
const isWin = process.platform === "win32";
const npmCmd = isWin ? "npm.cmd" : "npm";

const children = [];
let shuttingDown = false;

let serverRestarts = 0;
const MAX_SERVER_RESTARTS = 20;

function spawnChild(label, command, args, extraEnv = {}) {
  const child = spawn(command, args, {
    cwd: ROOT_DIR,
    env: { ...process.env, ...extraEnv },
    stdio: "inherit",
    shell: isWin && command.endsWith(".cmd"),
  });

  const entry = { label, child };
  children.push(entry);

  child.on("error", (err) => {
    console.error(`[dev:${label}] Failed to start:`, err.message);
    if (label !== "server") {
      shutdown(1);
    }
  });

  child.on("exit", (code, signal) => {
    const idx = children.indexOf(entry);
    if (idx !== -1) children.splice(idx, 1);

    if (shuttingDown) return;

    const reason = signal ? `signal ${signal}` : `code ${code ?? 0}`;
    // Auto-recover backend from transient native crashes (e.g. Node 24 Windows libuv 3221226505)
    // without tearing down the Vite frontend dev server.
    if (label === "server" && serverRestarts < MAX_SERVER_RESTARTS) {
      serverRestarts += 1;
      console.warn(
        `[dev:server] Exited unexpectedly (${reason}); auto-restarting backend (attempt ${serverRestarts}/${MAX_SERVER_RESTARTS})...`
      );
      setTimeout(() => {
        if (!shuttingDown) {
          spawnChild(label, command, args, extraEnv);
        }
      }, 600).unref();
      return;
    }

    console.error(`[dev:${label}] Exited (${reason}); stopping all services.`);
    shutdown(typeof code === "number" ? code : 1);
  });

  return child;
}

function killChildTree(child) {
  if (!child || child.exitCode !== null || child.killed) {
    return;
  }
  if (isWin && child.pid) {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
    });
  } else {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
}

function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  for (const { child } of children) {
    killChildTree(child);
  }

  setTimeout(() => {
    process.exit(exitCode);
  }, 300).unref();
}

process.once("SIGINT", () => {
  console.log("\n[dev] SIGINT received — stopping backend and frontend...");
  shutdown(0);
});

process.once("SIGTERM", () => {
  console.log("\n[dev] SIGTERM received — stopping backend and frontend...");
  shutdown(0);
});

console.log("===============================================================");
console.log("  Meridian Full-Stack Dev Runner (Stellar Testnet)");
console.log(`  Backend API : ${apiUrl}`);
console.log("  Frontend UI : http://localhost:3000");
console.log("===============================================================");

spawnChild("server", process.execPath, ["server/index.mjs"], {
  PORT: backendPort,
});

spawnChild("web", npmCmd, ["--prefix", "web", "run", "dev"], {
  MERIDIAN_API_URL: apiUrl,
});
