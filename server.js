const express = require("express");
const session = require("express-session");
const { spawn } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

loadEnvFile();

const app = express();
const router = express.Router();
const PORT = Number(process.env.PORT) || 3005;
const BASE_PATH = "/release_automation";
const HOME = os.homedir();
const GITHUB_CLIENT_ID = process.env.GITHUB_CLIENT_ID || "";
const GITHUB_CLIENT_SECRET = process.env.GITHUB_CLIENT_SECRET || "";
const GITHUB_CALLBACK_URL = process.env.GITHUB_CALLBACK_URL || "";
const SESSION_SECRET = process.env.SESSION_SECRET || "";
const ALLOWED_GITHUB_USERS = String(process.env.ALLOWED_GITHUB_USERS || "")
  .split(",")
  .map((name) => name.trim().toLowerCase())
  .filter(Boolean);

function loadEnvFile() {
  const envPath = path.join(__dirname, ".env");
  if (!fs.existsSync(envPath)) return;

  const text = fs.readFileSync(envPath, "utf8");
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function isAllowedUsername(username) {
  return ALLOWED_GITHUB_USERS.includes(String(username || "").toLowerCase());
}

function requireAuth(req, res, next) {
  const username = req.session?.username;
  if (username && isAllowedUsername(username)) return next();

  if (req.path.startsWith("/api/")) {
    return res.status(401).json({ ok: false, message: "Authentication required" });
  }

  return res.redirect(`${BASE_PATH}/login`);
}

function assertAuthConfig() {
  const missing = [
    ["GITHUB_CLIENT_ID", GITHUB_CLIENT_ID],
    ["GITHUB_CLIENT_SECRET", GITHUB_CLIENT_SECRET],
    ["GITHUB_CALLBACK_URL", GITHUB_CALLBACK_URL],
    ["SESSION_SECRET", SESSION_SECRET],
  ]
    .filter(([, value]) => !value)
    .map(([key]) => key);

  if (ALLOWED_GITHUB_USERS.length === 0) missing.push("ALLOWED_GITHUB_USERS");

  if (missing.length > 0) {
    throw new Error(`Missing required auth config: ${missing.join(", ")}`);
  }
}

async function exchangeGithubCode(code) {
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      client_id: GITHUB_CLIENT_ID,
      client_secret: GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: GITHUB_CALLBACK_URL,
    }),
  });

  const data = await response.json();
  if (!response.ok || !data.access_token) {
    throw new Error(data.error_description || "GitHub token exchange failed");
  }
  return data.access_token;
}

async function fetchGithubUser(accessToken) {
  const response = await fetch("https://api.github.com/user", {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${accessToken}`,
      "User-Agent": "pmjvk-release-automation",
    },
  });

  if (!response.ok) {
    throw new Error("Failed to fetch GitHub user");
  }

  return response.json();
}

const TARGETS = {
  "pmjvk-pms-backend": {
    label: "pmjvk-pms-backend",
    cwd: path.join(HOME, "pmjvk-pms-backend"),
    envFile: path.join(HOME, "pmjvk-pms-backend", ".env"),
    commands: [
      { display: "cd ~/pmjvk-pms-backend", skip: true },
      { display: "git pull origin qa", cmd: "git", args: ["pull", "origin", "qa"] },
      { display: "npm run migration", cmd: "npm", args: ["run", "migration"] },
      { display: "pm2 restart pms-backend", cmd: "pm2", args: ["restart", "pms-backend"] },
    ],
  },
  "pmjvk-fms-ms": {
    label: "pmjvk-fms-ms",
    cwd: path.join(HOME, "pmjvk-fms-ms"),
    envFile: path.join(HOME, "pmjvk-fms-ms", ".env"),
    commands: [
      { display: "cd ~/pmjvk-fms-ms", skip: true },
      { display: "git pull origin qa", cmd: "git", args: ["pull", "origin", "qa"] },
      { display: "npm run migration", cmd: "npm", args: ["run", "migration"] },
      { display: "pm2 restart fms-backend", cmd: "pm2", args: ["restart", "fms-backend"] },
    ],
  },
  "pmjvk-pms-frontend": {
    label: "pmjvk-pms-frontend",
    cwd: path.join(HOME, "pmjvk-pms-frontend"),
    envFile: path.join(HOME, "pmjvk-pms-frontend", ".env"),
    commands: [
      { display: "cd ~/pmjvk-pms-frontend", skip: true },
      { display: 'git pull origin "QA"', cmd: "git", args: ["pull", "origin", "QA"] },
      { display: "npm run build", cmd: "npm", args: ["run", "build"] },
    ],
  },
};

const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

let busy = false;
const sseClients = new Set();

assertAuthConfig();
app.set("trust proxy", 1);
app.use(express.json({ limit: "32kb" }));
app.use(
  session({
    name: "release_automation.sid",
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      path: BASE_PATH,
      httpOnly: true,
      sameSite: "lax",
      secure: "auto",
    },
  })
);

router.get("/login", (req, res) => {
  if (req.session?.username && isAllowedUsername(req.session.username)) {
    return res.redirect(`${BASE_PATH}/`);
  }
  res.sendFile(path.join(__dirname, "public", "login.html"));
});

router.get("/login.js", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "login.js"));
});

router.get("/styles.css", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "styles.css"));
});

router.get("/auth/github", (req, res) => {
  const state = crypto.randomBytes(16).toString("hex");
  req.session.oauthState = state;

  const params = new URLSearchParams({
    client_id: GITHUB_CLIENT_ID,
    redirect_uri: GITHUB_CALLBACK_URL,
    scope: "read:user",
    state,
  });

  req.session.save(() => {
    res.redirect(`https://github.com/login/oauth/authorize?${params.toString()}`);
  });
});

router.get("/auth/github/callback", async (req, res) => {
  const { code, state } = req.query;

  if (!code || !state || state !== req.session.oauthState) {
    return res.redirect(`${BASE_PATH}/login?error=oauth`);
  }

  delete req.session.oauthState;

  try {
    const accessToken = await exchangeGithubCode(String(code));
    const user = await fetchGithubUser(accessToken);
    const username = String(user.login || "");

    if (!isAllowedUsername(username)) {
      req.session.destroy(() => {});
      return res.redirect(`${BASE_PATH}/login?error=denied`);
    }

    req.session.username = username;
    return req.session.save(() => {
      res.redirect(`${BASE_PATH}/`);
    });
  } catch (_err) {
    return res.redirect(`${BASE_PATH}/login?error=oauth`);
  }
});

router.get("/auth/logout", (req, res) => {
  req.session.destroy(() => {
    res.redirect(`${BASE_PATH}/login`);
  });
});

router.use(requireAuth);

router.get("/api/me", (req, res) => {
  res.json({ username: req.session.username });
});

router.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});
router.use(express.static(path.join(__dirname, "public")));

function sendEvent(payload) {
  const data = `data: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    res.write(data);
  }
}

function log(line) {
  sendEvent({ type: "log", line });
}

function createLineLogger() {
  let buffer = "";
  return {
    push(chunk) {
      buffer += chunk.toString("utf8");
      const parts = buffer.split(/\r?\n/);
      buffer = parts.pop();
      for (const line of parts) log(line);
    },
    flush() {
      if (buffer.length > 0) {
        log(buffer);
        buffer = "";
      }
    },
  };
}

function runCommand(command, args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      env: process.env,
      // Windows needs a shell so npm/pm2 resolve as .cmd shims.
      shell: process.platform === "win32",
    });

    const stdoutLog = createLineLogger();
    const stderrLog = createLineLogger();
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      stdoutLog.flush();
      stderrLog.flush();
      resolve(result);
    };

    child.stdout.on("data", (chunk) => stdoutLog.push(chunk));
    child.stderr.on("data", (chunk) => stderrLog.push(chunk));

    child.on("error", (err) => {
      log(`ERROR: ${err.message}`);
      finish({ ok: false, code: 1 });
    });

    child.on("close", (code) => {
      finish({ ok: code === 0, code: code ?? 1 });
    });
  });
}

async function runDeployment(targetKey) {
  const target = TARGETS[targetKey];
  log(`=== Starting deployment: ${target.label} (qa) ===`);

  if (!fs.existsSync(target.cwd)) {
    log(`ERROR: directory not found: ${target.cwd}`);
    log(`=== Deployment failed: ${target.label} ===`);
    return { ok: false, message: `Directory not found: ${target.cwd}` };
  }

  for (const step of target.commands) {
    log(`$ ${step.display}`);

    if (step.skip) {
      log(`cwd: ${target.cwd}`);
      continue;
    }

    const result = await runCommand(step.cmd, step.args, target.cwd);
    if (!result.ok) {
      log(`Command failed with exit code ${result.code}`);
      log(`=== Deployment failed: ${target.label} ===`);
      return {
        ok: false,
        message: `${target.label} deployment failed at: ${step.display}`,
      };
    }
  }

  log(`=== Deployment succeeded: ${target.label} ===`);
  return { ok: true, message: `${target.label} deployed successfully` };
}

function appendEnvVar(targetKey, key, value) {
  const target = TARGETS[targetKey];
  const envPath = target.envFile;
  const dir = path.dirname(envPath);

  if (!fs.existsSync(dir)) {
    throw new Error(`Directory not found: ${dir}`);
  }

  let prefix = "";
  if (fs.existsSync(envPath)) {
    const existing = fs.readFileSync(envPath, "utf8");
    if (existing.length > 0 && !existing.endsWith("\n")) {
      prefix = "\n";
    }
  }

  const line = `${prefix}${key}=${value}\n`;
  fs.appendFileSync(envPath, line, "utf8");
  return envPath;
}

router.get("/api/status", (_req, res) => {
  res.json({ busy });
});

router.get("/api/events", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
  res.write(`data: ${JSON.stringify({ type: "hello" })}\n\n`);

  sseClients.add(res);
  req.on("close", () => {
    sseClients.delete(res);
  });
});

router.post("/api/deploy", async (req, res) => {
  const targetKey = req.body?.target;
  const environment = req.body?.environment || "qa";

  if (!TARGETS[targetKey]) {
    return res.status(400).json({ ok: false, message: "Invalid deployment target" });
  }

  if (environment !== "qa") {
    return res.status(400).json({ ok: false, message: "Only qa environment is supported" });
  }

  if (busy) {
    return res.status(409).json({ ok: false, message: "A deployment is already in progress" });
  }

  busy = true;
  sendEvent({ type: "status", busy: true });

  try {
    const result = await runDeployment(targetKey);
    res.json(result);
    sendEvent({ type: "done", ...result });
  } catch (err) {
    const message = err.message || "Deployment failed";
    log(`ERROR: ${message}`);
    res.status(500).json({ ok: false, message });
    sendEvent({ type: "done", ok: false, message });
  } finally {
    busy = false;
    sendEvent({ type: "status", busy: false });
  }
});

router.post("/api/env", (req, res) => {
  const targetKey = req.body?.target;
  const key = String(req.body?.key || "").trim();
  const value = String(req.body?.value ?? "");

  if (!TARGETS[targetKey]) {
    return res.status(400).json({ ok: false, message: "Invalid target" });
  }

  if (!ENV_KEY_RE.test(key)) {
    return res.status(400).json({
      ok: false,
      message: "Env key must start with a letter or underscore and contain only letters, numbers, and underscores",
    });
  }

  if (value.includes("\n") || value.includes("\r")) {
    return res.status(400).json({ ok: false, message: "Env value cannot contain newlines" });
  }

  try {
    const envPath = appendEnvVar(targetKey, key, value);
    const message = `Appended ${key} to ${envPath}`;
    log(`$ append ${key}=*** >> ${envPath}`);
    log(message);
    res.json({ ok: true, message });
  } catch (err) {
    const message = err.message || "Failed to append env variable";
    log(`ERROR: ${message}`);
    res.status(500).json({ ok: false, message });
  }
});

app.use(BASE_PATH, router);

app.listen(PORT, () => {
  console.log(`PMJVK release automation running at http://localhost:${PORT}${BASE_PATH}/`);
});
