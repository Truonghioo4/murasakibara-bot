import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HOP_HEADERS = new Set(['connection', 'keep-alive', 'proxy-authenticate',
  'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade',
  'host', 'content-length', 'accept-encoding']);
export const DEFAULT_FALLBACK = {
  "quota": {
    "statuses": [
      429
    ],
    "codes": [
      "rate_limit_error",
      "rate_limit_exceeded",
      "insufficient_quota",
      "usage_limit_reached",
      "credential_quota",
      "model_cooldown",
      "resource_exhausted"
    ]
  },
  "unavailable": {
    "statuses": [
      503,
      529
    ],
    "codes": [
      "auth_unavailable",
      "server_is_overloaded",
      "overloaded_error",
      "service_unavailable_error"
    ]
  },
  "exclude_codes": [
    "credential_busy",
    "concurrency_limit_exceeded",
    "connection_limit_exceeded"
  ]
};
const MAX_BODY = 64 * 1024 * 1024;

function errorCode(body) {
  try {
    const data = typeof body === 'object' && !Buffer.isBuffer(body)
      ? body : JSON.parse(body.toString());
    return String(data.error?.code ?? data.error?.type ?? data.error?.status ?? '').toLowerCase();
  } catch { return ''; }
}

export function isQuota(status, body) {
  return fallbackReason(status, body) === 'quota';
}

export function fallbackReason(status, body, rules = DEFAULT_FALLBACK) {
  const code = errorCode(body);
  if (rules.exclude_codes.includes(code)) return null;
  if (rules.quota.statuses.includes(status) || rules.quota.codes.includes(code)) return 'quota';
  if (rules.unavailable.statuses.includes(status) || rules.unavailable.codes.includes(code)) return 'unavailable';
  return null;
}

// Effort ceiling per bot (bots.<name>.effort). Orca launches every bot with --effort=xhigh, which beats the
// bot's own settings.json, so the router is the one place that can still bound it. Only lowers: an effort
// below the ceiling, a model that sends none (Haiku), or an unknown value passes through untouched.
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
export function cappedEffort(requested, ceiling) {
  const cap = EFFORT_LEVELS.indexOf(ceiling);
  const have = typeof requested === 'string' ? EFFORT_LEVELS.indexOf(requested.toLowerCase()) : -1;
  return cap >= 0 && have > cap ? ceiling : null;
}

function filteredHeaders(headers) {
  const blocked = new Set(HOP_HEADERS);
  for (const name of String(headers.connection ?? '').split(',')) blocked.add(name.trim().toLowerCase());
  return Object.fromEntries(Object.entries(headers).filter(([key]) => !blocked.has(key.toLowerCase())));
}

async function collect(stream) {
  let size = 0;
  const chunks = [];
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('body limit'), { code: 'BODY_TOO_LARGE' });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// Buffer only the stream bootstrap. Once content or a tool call is exposed to
// the client, a failed generation must never be replayed on another model.
function inspectBootstrap(buffer, rules) {
  const frames = buffer.toString('utf8').replace(/\r\n/g, '\n').split('\n\n');
  frames.pop(); // The last frame may be incomplete.
  for (const frame of frames) {
    const raw = frame.split('\n').filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trimStart()).join('\n');
    if (!raw || raw === '[DONE]') continue;
    let data;
    try { data = JSON.parse(raw); } catch { continue; }
    if (data.type === 'error' || data.error) return fallbackReason(200, data, rules) ?? 'ready';
    if (data.type === 'content_block_delta' || data.type === 'message_stop'
        || data.type === 'message_delta' || (data.type === 'content_block_start'
          && (data.content_block?.type === 'tool_use' || data.content_block?.text))) return 'ready';
  }
  return buffer.length >= 65536 ? 'ready' : 'pending';
}

async function writeChunk(response, chunk) {
  if (response.destroyed) throw Object.assign(new Error('client closed'), { code: 'CLIENT_CLOSED' });
  if (response.write(chunk)) return;
  await new Promise((resolve, reject) => {
    const cleanup = () => { response.off('drain', drain); response.off('close', close); };
    const drain = () => { cleanup(); resolve(); };
    const close = () => { cleanup(); reject(Object.assign(new Error('client closed'), { code: 'CLIENT_CLOSED' })); };
    response.once('drain', drain);
    response.once('close', close);
  });
}

function defaultLog(config, record) {
  if (!config.log_file) return;
  try {
    if (fs.existsSync(config.log_file) && fs.statSync(config.log_file).size > 5 * 1024 * 1024) {
      fs.renameSync(config.log_file, config.log_file + '.1');
    }
    fs.appendFileSync(config.log_file, JSON.stringify({ at: new Date().toISOString(), ...record }) + '\n', { mode: 0o600 });
  } catch { /* Logging must not interrupt an inference. Never log request bodies or secrets. */ }
}

export function loadRouterConfig(configPath) {
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const directory = path.dirname(configPath);
  const bots = Object.fromEntries(Object.entries(config.bots).map(([bot, entry]) => {
    const botConfigPath = typeof entry === 'string' ? path.resolve(directory, entry) : configPath;
    const settings = typeof entry === 'string' ? JSON.parse(fs.readFileSync(botConfigPath, 'utf8')) : entry;
    const resolved = { ...settings };
    for (const field of ['key_file', 'router_file']) {
      if (resolved[field]) resolved[field] = path.resolve(path.dirname(botConfigPath), resolved[field]);
    }
    return [bot, resolved];
  }));
  return { ...config, bots };
}

export function createRouter(config, { log = record => defaultLog(config, record) } = {}) {
  const upstream = new URL(config.upstream);
  if (upstream.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(upstream.hostname)) {
    throw new Error('Upstream must be local HTTP');
  }
  const identities = new Map(Object.entries(config.bots).map(([bot, entry]) => [
    entry.key ?? JSON.parse(fs.readFileSync(entry.key_file, 'utf8')).client_api_key,
    { bot, ...entry },
  ]));
  for (const [bot, entry] of Object.entries(config.bots)) {
    if (entry.effort !== undefined && !EFFORT_LEVELS.includes(entry.effort)) {
      throw new Error(`Bot ${bot}: effort must be one of ${EFFORT_LEVELS.join(', ')}`);
    }
    for (const [provider, model] of Object.entries(entry.models ?? {})) {
      if (!config.policies[entry.policy]?.includes(provider) || !config.aliases[provider]?.[model]) {
        throw new Error(`Bot ${bot}: invalid model ${model} for provider ${provider}`);
      }
    }
  }
  const selections = new Map();
  const record = item => {
    log(item);
    if (item.outcome === 'selected') selections.set(item.bot, {
      provider: item.provider, model: item.model, at: new Date().toISOString(),
    });
  };

  const server = http.createServer(async (request, response) => {
    const requestId = crypto.randomUUID();
    let active = null;
    response.on('close', () => { if (!response.writableFinished) active?.destroy(); });
    try {
      const path = new URL(request.url, 'http://localhost').pathname;
      if (request.method === 'GET' && path === '/orca-router/health') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ status: 'ok', policy_names: Object.keys(config.policies) }));
        return;
      }
      const auth = String(request.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
        || String(request.headers['x-api-key'] ?? '');
      const identity = identities.get(auth);
      if (request.method === 'GET' && path === '/orca-router/status') {
        response.writeHead(identity ? 200 : 401, { 'content-type': 'application/json' });
        response.end(JSON.stringify(identity ? {
          bot: identity.bot, order: config.policies[identity.policy],
          defaults: { ...config.models, ...identity.models }, fallback: identity.fallback ?? DEFAULT_FALLBACK,
          last_selection: selections.get(identity.bot) ?? null,
        } : { error: 'Valid bot key required' }));
        return;
      }
      // CLIProxyAPI remains the authentication authority, including management
      // endpoints. Unknown keys are forwarded and rejected there as usual.
      const body = await collect(request);
      const routed = identity && request.method === 'POST'
        && ['/v1/messages', '/v1/messages/count_tokens'].includes(path);
      let input;
      if (routed) {
        try { input = JSON.parse(body); }
        catch {
          response.writeHead(400, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Invalid JSON' } }));
          return;
        }
      }
      const providers = routed ? config.policies[identity.policy] : [null];
      for (let index = 0; index < providers.length; index++) {
        if (response.destroyed) return;
        const provider = providers[index];
        const model = provider
          ? (config.aliases[provider][identity.models?.[provider]] ?? config.aliases[provider][input.model]
            ?? config.aliases[provider][config.models[provider]]) : null;
        const capped = routed && path === '/v1/messages' ? cappedEffort(input.output_config?.effort, identity.effort) : null;
        const rewritten = capped ? { ...input, model, output_config: { ...input.output_config, effort: capped } } : { ...input, model };
        const outgoing = routed ? Buffer.from(JSON.stringify(rewritten)) : body;
        const headers = { ...filteredHeaders(request.headers), 'accept-encoding': 'identity' };
        if (request.method !== 'GET' && request.method !== 'HEAD') headers['content-length'] = outgoing.length;
        const incoming = await new Promise((resolve, reject) => {
          const connection = http.request({ hostname: upstream.hostname, port: upstream.port,
            path: request.url, method: request.method, headers, timeout: config.timeout_ms ?? 300000 }, resolve);
          active = connection;
          connection.once('error', reject);
          connection.once('timeout', () => connection.destroy(Object.assign(new Error('upstream timeout'), { code: 'UPSTREAM_TIMEOUT' })));
          connection.end(outgoing);
        });
        active = incoming;
        // count_tokens falls back too: Claude Code waits on it while reading a large file, so a 503 here stalls the bot.
        const canFallback = routed && index < providers.length - 1;
        const metadata = routed ? { request_id: requestId, bot: identity.bot, policy: identity.policy, provider,
          model: Object.entries(config.aliases[provider]).find(([, alias]) => alias === model)?.[0], status: incoming.statusCode,
          ...(capped ? { effort_capped: `${input.output_config.effort}->${capped}` } : {}) } : null;
        const replyHeaders = { ...filteredHeaders(incoming.headers),
          ...(routed ? { 'x-orca-router-provider': provider, 'x-orca-router-request-id': requestId } : {}) };
        const streaming = incoming.statusCode === 200
          && String(incoming.headers['content-type'] ?? '').includes('text/event-stream');
        if (!streaming) {
          const payload = await collect(incoming);
          const reason = canFallback && fallbackReason(incoming.statusCode, payload, identity.fallback);
          if (reason) {
            record({ ...metadata, outcome: `${reason}_fallback`, next_provider: providers[index + 1] });
            continue;
          }
          let reply = payload;
          if (identity && request.method === 'GET' && path === '/v1/models' && incoming.statusCode === 200) {
            try {
              const catalog = JSON.parse(payload.toString());
              if (Array.isArray(catalog.data)) {
                catalog.data = catalog.data.filter(item => !String(item.id).startsWith('orca-route-'));
                reply = Buffer.from(JSON.stringify(catalog));
              }
            } catch { /* Leave non-JSON catalog responses unchanged. */ }
          }
          if (metadata) record({ ...metadata, outcome: incoming.statusCode < 400 ? 'selected' : 'failed' });
          response.writeHead(incoming.statusCode, replyHeaders);
          response.end(reply);
          return;
        }
        const iterator = incoming[Symbol.asyncIterator]();
        let prefix = Buffer.alloc(0);
        let streamEnded = false;
        let bootstrap = 'pending';
        while (bootstrap === 'pending') {
          const next = await iterator.next();
          if (next.done) { streamEnded = true; break; }
          prefix = Buffer.concat([prefix, next.value]);
          bootstrap = inspectBootstrap(prefix, identity?.fallback);
        }
        const failedBootstrap = bootstrap === 'quota' || bootstrap === 'unavailable';
        if (failedBootstrap && canFallback) {
          incoming.destroy();
          record({ ...metadata, outcome: `${bootstrap}_fallback`, next_provider: providers[index + 1], stream_bootstrap: true });
          continue;
        }
        if (metadata) record({ ...metadata, outcome: failedBootstrap ? 'failed' : 'selected' });
        response.writeHead(incoming.statusCode, replyHeaders);
        await writeChunk(response, prefix);
        if (!streamEnded) {
          while (true) {
            const next = await iterator.next();
            if (next.done) break;
            await writeChunk(response, next.value);
          }
        }
        response.end();
        return;
      }
    } catch (error) {
      active?.destroy();
      if (response.destroyed) return;
      record({ request_id: requestId, outcome: 'transport_error', code: error.code ?? 'ROUTER_ERROR' });
      if (response.headersSent) { response.destroy(); return; }
      response.writeHead(error.code === 'BODY_TOO_LARGE' ? 413 : 502, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'Local model router could not complete the request' } }));
    }
  });
  server.requestTimeout = 0; // Long generations are bounded by the upstream socket timeout.
  server.headersTimeout = 30000;
  return server;
}

export async function createConfiguredRouter(config, options) {
  const entries = Object.entries(config.bots);
  if (!entries.some(([, entry]) => entry.router_file)) return createRouter(config, options);

  const botRouters = new Map();
  for (const [bot, entry] of entries) {
    const implementation = entry.router_file
      ? (await import(pathToFileURL(entry.router_file).href)).createRouter
      : createRouter;
    const models = entry.default_models ?? config.models;
    const order = entry.providers ?? config.policies?.[entry.policy];
    if (!Array.isArray(order) || !order.length || order.some(provider => !config.aliases[provider]?.[models?.[provider]])) {
      throw new Error(`Bot ${bot}: missing provider order or model defaults`);
    }
    const rules = entry.fallback ?? DEFAULT_FALLBACK;
    if (![rules.quota?.statuses, rules.quota?.codes, rules.unavailable?.statuses,
          rules.unavailable?.codes, rules.exclude_codes].every(Array.isArray)) {
      throw new Error(`Bot ${bot}: invalid fallback rules`);
    }
    const key = entry.key ?? JSON.parse(fs.readFileSync(entry.key_file, 'utf8')).client_api_key;
    const router = implementation({
      ...config, models, policies: { [entry.policy]: order }, bots: { [bot]: { ...entry, key } },
    }, options);
    botRouters.set(key, router);
  }

  const policies = [...new Set(entries.map(([, entry]) => entry.policy))];
  const passthrough = createRouter({ ...config, bots: {}, policies: {} }, options);
  const server = http.createServer((request, response) => {
    if (request.method === 'GET' && new URL(request.url, 'http://localhost').pathname === '/orca-router/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ status: 'ok', policy_names: policies }));
      return;
    }
    const key = String(request.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
      || String(request.headers['x-api-key'] ?? '');
    const router = botRouters.get(key) ?? passthrough;
    router.emit('request', request, response);
  });
  server.requestTimeout = passthrough.requestTimeout;
  server.headersTimeout = passthrough.headersTimeout;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077);
  const config = loadRouterConfig(process.argv[2]);
  const server = await createConfiguredRouter(config);
  server.listen(config.port, '127.0.0.1', () => process.stdout.write('Orca model router listening on loopback\n'));
  server.on('error', error => { process.stderr.write(String(error.code ?? 'ROUTER_START_FAILED') + '\n'); process.exit(1); });
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => {
    server.close(() => process.exit(0));
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 15000).unref();
  });
}
