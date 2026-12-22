#!/usr/bin/env node
/**
 * Cloud/production entrypoint.
 *
 * Railway was starting the local lifecycle manager (`pnpm start` ->
 * `run-smartload.mjs start`), which launches Vite, tsx watch, pnpm wrappers,
 * esbuild, and the Tally bridge. This script runs only the compiled processes.
 *
 * - API: node apps/api/dist/server.js
 * - worker: node apps/api/dist/worker-process.js
 * - web service: static apps/web/dist on PORT, with API/socket proxy
 *
 * Tally bridge stays off unless START_TALLY_BRIDGE=true.
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIST = path.join(ROOT, 'apps', 'web', 'dist');

function resolveApiOutput(fileName) {
  const candidates = [
    path.join(ROOT, 'apps', 'api', 'dist', fileName),
    // Current tsc output nests under dist because shared sources sit outside apps/api.
    path.join(ROOT, 'apps', 'api', 'dist', 'apps', 'api', 'src', fileName),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[1];
}

const API_ENTRY = resolveApiOutput('server.js');
const WORKER_ENTRY = resolveApiOutput('worker-process.js');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};

process.env.NODE_ENV = process.env.NODE_ENV || 'production';

if (!process.env.DIRECT_DATABASE_URL && process.env.DATABASE_URL) {
  process.env.DIRECT_DATABASE_URL = process.env.DATABASE_URL;
  console.log('[production] DIRECT_DATABASE_URL was unset; using DATABASE_URL for migrations');
}

const publicPort = Number(process.env.PORT) || 9461;
const serviceName = String(process.env.RAILWAY_SERVICE_NAME || '').toLowerCase();
const serveWeb =
  process.env.SMARTLOAD_SERVE_WEB === 'true' ||
  serviceName === 'web' ||
  publicPort === 19460 ||
  publicPort === 29460;
const apiPort = serveWeb
  ? Number(process.env.API_INTERNAL_PORT) || publicPort + 1
  : publicPort;

const children = [];
let shuttingDown = false;

function requireFile(filePath, label) {
  if (!fs.existsSync(filePath)) {
    console.error(`[production] Missing ${label}: ${filePath}`);
    process.exit(1);
  }
}

function runChecked(command, args) {
  console.log(`[production] ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, {
    cwd: ROOT,
    env: process.env,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    console.error(`[production] Command failed: ${command} ${args.join(' ')}`);
    process.exit(result.status || 1);
  }
}

function ensureCompiledArtifacts() {
  const generatedClient = path.join(ROOT, 'packages', 'db', 'generated', 'client', 'index.js');
  if (!fs.existsSync(generatedClient)) {
    runChecked('pnpm', ['--filter', '@smartload/db', 'run', 'generate']);
  }

  // Railpack builds these, but a gitignored dist folder can be dropped from the runtime image.
  if (!fs.existsSync(resolveApiOutput('server.js')) || !fs.existsSync(resolveApiOutput('worker-process.js'))) {
    console.log('[production] Compiled API output missing; building @smartload/api');
    runChecked('pnpm', ['--filter', '@smartload/api', 'run', 'build']);
  }

  if (serveWeb && !fs.existsSync(path.join(WEB_DIST, 'index.html'))) {
    console.log('[production] Compiled web output missing; building @smartload/web');
    runChecked('pnpm', ['--filter', '@smartload/web', 'run', 'build']);
  }
}

function runMigrations() {
  if (!process.env.DATABASE_URL) {
    console.warn('[production] DATABASE_URL is unset; skipping prisma migrate deploy');
    return;
  }
  if (!process.env.DIRECT_DATABASE_URL) {
    console.warn('[production] DIRECT_DATABASE_URL is unset; skipping prisma migrate deploy');
    return;
  }

  console.log('[production] Running prisma migrate deploy');
  const result = spawnSync(
    'pnpm',
    ['--filter', '@smartload/db', 'exec', 'prisma', 'migrate', 'deploy'],
    {
      cwd: ROOT,
      env: process.env,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    },
  );
  if (result.status !== 0) {
    console.warn('[production] prisma migrate deploy failed; continuing so the API can still start');
  }
}

function startChild(name, entry, extraEnv) {
  requireFile(entry, name);
  const child = spawn(process.execPath, [entry], {
    cwd: ROOT,
    env: { ...process.env, ...extraEnv },
    stdio: 'inherit',
  });
  child.on('exit', (code, signal) => {
    if (shuttingDown) return;
    // Staging Serverless: do not restart inside Railway's 5–10m idle window.
    // A restart reconnects to Postgres and keeps both services Online forever.
    // When the whole container eventually sleeps, the next user hit cold-starts fresh.
    const serverlessIdle =
      process.env.SMARTLOAD_SERVERLESS_IDLE === 'true' ||
      String(process.env.RAILWAY_ENVIRONMENT_NAME || '').toLowerCase() === 'staging';
    const delayMs = serverlessIdle ? 15 * 60 * 1000 : 10_000;
    console.error(
      `[production] ${name} exited code=${code} signal=${signal || ''}; restarting in ${delayMs}ms`,
    );
    setTimeout(() => {
      if (!shuttingDown) startChild(name, entry, extraEnv);
    }, delayMs);
  });
  children.push(child);
  console.log(`[production] started ${name} pid=${child.pid}`);
  return child;
}

function isApiPath(urlPath) {
  return (
    urlPath === '/health' ||
    urlPath.startsWith('/health?') ||
    urlPath.startsWith('/api') ||
    urlPath.startsWith('/renverse') ||
    urlPath.startsWith('/socket.io') ||
    urlPath.startsWith('/issa')
  );
}

function proxyHttp(req, res) {
  const headers = { ...req.headers, host: `127.0.0.1:${apiPort}` };
  const upstream = http.request(
    {
      hostname: '127.0.0.1',
      port: apiPort,
      path: req.url,
      method: req.method,
      headers,
    },
    (pres) => {
      res.writeHead(pres.statusCode || 502, pres.headers);
      pres.pipe(res);
    },
  );
  upstream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'application/json' });
    }
    res.end(JSON.stringify({ status: 'error', message: 'API unavailable' }));
  });
  req.pipe(upstream);
}

function proxyUpgrade(req, socket, head) {
  const upstream = net.connect(apiPort, '127.0.0.1', () => {
    const headerLines = [`${req.method} ${req.url} HTTP/1.1`];
    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      headerLines.push(`${key}: ${Array.isArray(value) ? value.join(', ') : value}`);
    }
    upstream.write(`${headerLines.join('\r\n')}\r\n\r\n`);
    if (head?.length) upstream.write(head);
    socket.pipe(upstream);
    upstream.pipe(socket);
  });
  const closeBoth = () => {
    socket.destroy();
    upstream.destroy();
  };
  upstream.on('error', closeBoth);
  socket.on('error', closeBoth);
}

function safeFilePath(urlPath) {
  const decoded = decodeURIComponent((urlPath || '/').split('?')[0]);
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const resolved = path.resolve(WEB_DIST, relative);
  if (!resolved.startsWith(WEB_DIST)) return null;
  return resolved;
}

function sendFile(res, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'content-type': MIME[ext] || 'application/octet-stream',
    'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
  });
  fs.createReadStream(filePath).pipe(res);
}

function startWebGateway() {
  requireFile(path.join(WEB_DIST, 'index.html'), 'web build');
  const server = http.createServer((req, res) => {
    const urlPath = req.url || '/';
    if (isApiPath(urlPath)) {
      proxyHttp(req, res);
      return;
    }

    const candidate = safeFilePath(urlPath);
    if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      sendFile(res, candidate);
      return;
    }

    sendFile(res, path.join(WEB_DIST, 'index.html'));
  });

  server.on('upgrade', (req, socket, head) => {
    if ((req.url || '').startsWith('/socket.io')) {
      proxyUpgrade(req, socket, head);
      return;
    }
    socket.destroy();
  });

  server.listen(publicPort, '0.0.0.0', () => {
    console.log(`[production] web gateway listening on 0.0.0.0:${publicPort}, proxying API to ${apiPort}`);
  });
  return server;
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
  setTimeout(() => process.exit(code), 250).unref();
}

process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));

ensureCompiledArtifacts();
const apiEntry = resolveApiOutput('server.js');
const workerEntry = resolveApiOutput('worker-process.js');
if (process.env.DATABASE_URL) requireFile(apiEntry, 'API build');
if (process.env.REDIS_URL) requireFile(workerEntry, 'worker build');
if (serveWeb) requireFile(path.join(WEB_DIST, 'index.html'), 'web build');

console.log(
  `[production] NODE_ENV=${process.env.NODE_ENV} service=${serviceName || 'local'} publicPort=${publicPort} apiPort=${apiPort} serveWeb=${serveWeb}`,
);

runMigrations();

if (process.env.DATABASE_URL) {
  startChild('api', apiEntry, {
    PORT: String(apiPort),
    HOST: '0.0.0.0',
    NODE_ENV: 'production',
  });
} else {
  console.warn('[production] DATABASE_URL is unset; API not started');
}

if (process.env.REDIS_URL) {
  startChild('worker', workerEntry, {
    NODE_ENV: 'production',
  });
} else {
  console.warn('[production] REDIS_URL is unset; worker not started');
}

if (process.env.START_TALLY_BRIDGE === 'true') {
  const tallyEntry = path.join(ROOT, 'apps', 'tally-bridge', 'dist', 'index.js');
  startChild('tally-bridge', tallyEntry, { NODE_ENV: 'production' });
} else {
  console.log('[production] Tally bridge skipped');
}

if (serveWeb) {
  startWebGateway();
} else {
  console.log(`[production] API listening port ${apiPort}; static web gateway disabled`);
}

if (!serveWeb && !process.env.DATABASE_URL) {
  // Keep the Railway container alive without starting unused Node processes.
  setInterval(() => {}, 60 * 60 * 1000);
  console.log('[production] supervisor idle until DATABASE_URL is set');
}
