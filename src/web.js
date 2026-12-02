/**
 * The same-origin HTTP channel the browser half talks to, modelled on dsh-mcp-glue's control
 * route: loopback peers only, a same-origin check, and a per-process token injected into the page
 * shell. The token is what keeps another local web page from driving a package operation through
 * the loopback port.
 */
import { randomBytes, randomUUID } from 'node:crypto';

import { normalizeVersionView } from './versions.js';

const ROUTE = '/git-versions';
const TOKEN_GLOBAL = '__DSH_GIT_VERSIONS_TOKEN__';
const TOKEN_HEADER = 'x-git-versions-token';
const MAX_BODY_BYTES = 64 * 1024;
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** One token per Host process, so reloading the plugin never invalidates an open page. */
let processToken;

/** @param {import('node:http').ServerResponse} res */
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

/** @param {import('node:http').IncomingMessage} req */
function sameOrigin(req) {
  const site = req.headers['sec-fetch-site'];
  if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers.origin;
  if (typeof origin !== 'string') return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

/** A body problem the route reports with its own status. */
class BodyError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) { super(message); this.code = code; }
}

/** @param {import('node:http').IncomingMessage} req */
async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new BodyError('REQUEST_TOO_LARGE', 'request body too large');
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new BodyError('INVALID_JSON', 'request body must be JSON'); }
}

/**
 * Register the control route and inject the page token.
 * @param {{ register: Function, tapIndex: Function }} webServer
 * @param {{
 *   overview: (options: { refresh?: boolean }) => Promise<any>,
 *   findRow: (name: string) => Promise<any | undefined>,
 *   versions: any, switcher: any, bus: { on: Function },
 *   logger?: { warn: Function },
 * }} deps
 */
export function installWebControl(webServer, deps) {
  const token = processToken ??= randomBytes(24).toString('hex');
  /** @type {Set<import('node:http').ServerResponse>} */
  const streams = new Set();

  const broadcast = payload => {
    const frame = 'data: ' + JSON.stringify(payload) + '\n\n';
    for (const stream of streams) {
      if (stream.writableEnded || stream.destroyed) { streams.delete(stream); continue; }
      try { stream.write(frame); } catch { streams.delete(stream); }
    }
  };
  const offLog = deps.bus.on('install-log', chunk => {
    if (chunk?.requestId === undefined) return;
    broadcast({
      type: 'install-log', requestId: chunk.requestId, stream: chunk.stream,
      text: typeof chunk.text === 'string' ? chunk.text.slice(-2000) : '',
    });
  });
  const offState = deps.bus.on('install-state', state => {
    if (state?.requestId === undefined) return;
    broadcast({ type: 'install-state', requestId: state.requestId, phase: state.phase, ...state.attempt === undefined ? {} : { attempt: state.attempt } });
  });

  const tap = html => html.includes(TOKEN_GLOBAL)
    ? html
    : html.includes('</head>')
      ? html.replace('</head>', '<script>window.' + TOKEN_GLOBAL + '=' + JSON.stringify(token) + '</script></head>')
      : '<script>window.' + TOKEN_GLOBAL + '=' + JSON.stringify(token) + '</script>' + html;
  const untap = webServer.tapIndex(tap);

  /** @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res */
  const handler = async (req, res) => {
    try {
      if (!LOOPBACK.has(req.socket?.remoteAddress ?? '')) { sendJson(res, 403, { error: 'loopback clients only' }); return; }
      if (!sameOrigin(req)) { sendJson(res, 403, { error: 'cross-origin requests are not accepted' }); return; }
      const url = new URL(req.url ?? '/', 'http://localhost');
      const action = url.pathname.slice(ROUTE.length).replace(/^\//, '');

      if (action === 'events') {
        if (req.method !== 'GET') { sendJson(res, 405, { error: 'use GET' }); return; }
        if (url.searchParams.get('token') !== token) { sendJson(res, 403, { error: 'stale token; reload the page' }); return; }
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });
        res.write('retry: 3000\n\n');
        // A page opens this stream only while a switch is pending, so a closed stream that leaves
        // the set is the normal end of a switch rather than a lost subscriber.
        res.__gitVersionsRequest = url.searchParams.get('requestId') ?? undefined;
        streams.add(res);
        const ping = setInterval(() => {
          if (res.writableEnded || res.destroyed) { clearInterval(ping); return; }
          try { res.write(': ping\n\n'); } catch { clearInterval(ping); }
        }, 15000);
        const close = () => { clearInterval(ping); streams.delete(res); };
        res.on('close', close);
        res.on('error', close);
        res.write('data: ' + JSON.stringify({ type: 'ready' }) + '\n\n');
        return;
      }

      if (action === 'handshake') {
        if (req.method !== 'GET') { sendJson(res, 405, { error: 'use GET' }); return; }
        sendJson(res, 200, { token });
        return;
      }
      // A loopback probe proves the Host half loaded without reading the page; it exposes only counts.
      if (action === 'health') {
        if (req.method !== 'GET') { sendJson(res, 405, { error: 'use GET' }); return; }
        const overview = await deps.overview({ refresh: false });
        sendJson(res, 200, {
          loaded: true, profile: overview.profile, dshVersion: overview.dshVersion, rows: overview.rows.length,
          ...deps.configStatus === undefined ? {} : { config: deps.configStatus() },
        });
        return;
      }
      if (req.headers[TOKEN_HEADER] !== token) { sendJson(res, 403, { error: 'stale token; reload the page' }); return; }

      if (action === 'overview') {
        if (req.method !== 'GET') { sendJson(res, 405, { error: 'use GET' }); return; }
        sendJson(res, 200, await deps.overview({ refresh: url.searchParams.get('refresh') === '1' }));
        return;
      }

      if (action === 'versions') {
        if (req.method !== 'GET') { sendJson(res, 405, { error: 'use GET' }); return; }
        const name = url.searchParams.get('name');
        if (name === null || name === '') { sendJson(res, 400, { error: 'name is required' }); return; }
        const row = await deps.findRow(name);
        if (row === undefined) { sendJson(res, 404, { error: name + ' is not an installed Git bundle' }); return; }
        if (row.git === undefined) { sendJson(res, 409, { error: name + ' does not come from Git' }); return; }
        const branch = url.searchParams.get('branch');
        // Which sources to show: tags only, tracked commits only, or both. Anything else reads as
        // "all", so a page built before this parameter existed keeps working.
        const view = normalizeVersionView(url.searchParams.get('view'));
        // "Show more": the page raises this read's row limit above the saved default. A missing or
        // malformed value leaves the configured default in charge.
        const parsedLimit = Number.parseInt(url.searchParams.get('limit') ?? '', 10);
        const limit = Number.isInteger(parsedLimit) && parsedLimit > 0 ? parsedLimit : undefined;
        // The page paints before it refreshes: this answers from memory or the persisted lists only,
        // whatever their age, and 404 means nothing was ever read for this row.
        if (url.searchParams.get('stale') === '1') {
          const cached = await deps.versions.cached(row.git, {
            includePrerelease: url.searchParams.get('includePrerelease') === '1',
            view,
            ...limit === undefined ? {} : { limit },
            ...branch === null || branch === '' ? {} : { branch },
            installedVersion: row.version,
            installedCommit: row.installedCommit,
          });
          if (cached === undefined) { sendJson(res, 404, { error: 'no cached list for ' + name }); return; }
          sendJson(res, 200, { ...cached, name });
          return;
        }
        const list = await deps.versions.list(row.git, {
          refresh: url.searchParams.get('refresh') === '1',
          includePrerelease: url.searchParams.get('includePrerelease') === '1',
          view,
          ...limit === undefined ? {} : { limit },
          ...branch === null || branch === '' ? {} : { branch },
          installedVersion: row.version,
          installedCommit: row.installedCommit,
        });
        sendJson(res, 200, { ...list, name });
        return;
      }

      if (action === 'cache') {
        if (req.method !== 'GET') { sendJson(res, 405, { error: 'use GET' }); return; }
        sendJson(res, 200, await deps.cache.stats());
        return;
      }

      if (action === 'cache/open') {
        if (req.method !== 'POST') { sendJson(res, 405, { error: 'use POST' }); return; }
        sendJson(res, 200, { opened: await deps.cache.open() });
        return;
      }

      if (action === 'cache/clear') {
        if (req.method !== 'POST') { sendJson(res, 405, { error: 'use POST' }); return; }
        deps.logger?.warn?.('git-versions: clearing the repository cache');
        sendJson(res, 200, await deps.cache.clear());
        return;
      }

      if (action === 'switch') {
        if (req.method !== 'POST') { sendJson(res, 405, { error: 'use POST' }); return; }
        const body = await readJson(req);
        const name = typeof body?.name === 'string' ? body.name : '';
        const version = typeof body?.version === 'string' ? body.version : '';
        if (name === '' || version === '') { sendJson(res, 400, { error: 'name and version are required' }); return; }
        const row = await deps.findRow(name);
        if (row === undefined) { sendJson(res, 404, { error: name + ' is not an installed Git bundle' }); return; }
        const requestId = typeof body.requestId === 'string' && body.requestId !== '' ? body.requestId : randomUUID();
        deps.logger?.warn?.('git-versions: switching ' + name + ' to ' + version);
        const result = await deps.switcher.switchBundle(row, {
          version,
          ...typeof body.commit === 'string' && body.commit !== '' ? { commit: body.commit } : {},
          ...typeof body.branch === 'string' && body.branch !== '' ? { branch: body.branch } : {},
          acceptRisk: body.acceptRisk === true,
          approvedBuilds: Array.isArray(body.approvedBuilds) ? body.approvedBuilds.filter(item => typeof item === 'string') : [],
          // Names the page checked as "leave at its current commit this time"; only a display hint,
          // the plan itself is read from the profile on the Host.
          skipSatellites: Array.isArray(body.skipSatellites) ? body.skipSatellites.filter(item => typeof item === 'string') : [],
          requestId,
        });
        sendJson(res, 200, result);
        return;
      }

      if (action === 'cancel') {
        if (req.method !== 'POST') { sendJson(res, 405, { error: 'use POST' }); return; }
        const body = await readJson(req);
        if (typeof body?.requestId !== 'string') { sendJson(res, 400, { error: 'requestId is required' }); return; }
        sendJson(res, 200, await deps.switcher.cancel(body.requestId));
        return;
      }

      sendJson(res, 404, { error: 'no such route' });
    } catch (error) {
      if (error instanceof BodyError) { sendJson(res, 400, { error: error.message, code: error.code }); return; }
      deps.logger?.warn?.('git-versions: route failed: ' + (error instanceof Error ? error.message : String(error)));
      if (!res.headersSent) sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) });
      else res.end();
    }
  };

  const disposeRoute = webServer.register({ kind: 'prefix', path: ROUTE, auth: 'anonymous', handler });
  return () => {
    for (const stream of streams) { try { stream.end(); } catch { /* already closed */ } }
    streams.clear();
    offLog?.();
    offState?.();
    try { disposeRoute(); } catch { /* already gone */ }
    try { untap(); } catch { /* already gone */ }
  };
}
