// A minimal stand-in for n8n's IExecuteFunctions: enough to run Heartbell.execute() outside n8n.
const { Heartbell } = require('../dist/nodes/Heartbell/Heartbell.node.js');

const NODE = { id: 'n1', name: 'Heartbell', type: 'n8n-nodes-heartbell.heartbell', typeVersion: 1, position: [0, 0], parameters: {} };

/**
 * params: node parameters (one item), or an array of them (one per item).
 * creds: the heartbellApi credential, or null for none.
 * http(req, { authenticated }) -> { statusCode, body }. Every request is recorded in ctx.requests.
 */
function makeContext({ params, creds = null, http, continueOnFail = false }) {
  const list = Array.isArray(params) ? params : [params];
  const requests = [];
  const run = async (req, authenticated) => {
    const headers = { ...(req.headers || {}) };
    if (authenticated) headers.Authorization = `Bearer ${creds.token}`;
    const full = { ...req, headers };
    requests.push(full);
    return http(full);
  };
  const ctx = {
    requests,
    getInputData: () => list.map(() => ({ json: {} })),
    getNodeParameter: (name, i, fallback) => {
      const p = list[i] || {};
      if (name in p) return p[name];
      if (fallback !== undefined) return fallback;
      throw new Error(`missing parameter ${name}`);
    },
    getNode: () => NODE,
    getCredentials: async () => {
      if (!creds) throw new Error('Node does not have any credentials set');
      return creds;
    },
    continueOnFail: () => continueOnFail,
    helpers: {
      httpRequest: (req) => run(req, false),
      httpRequestWithAuthentication(name, req) {
        if (name !== 'heartbellApi') throw new Error(`unexpected credential ${name}`);
        return run(req, true);
      },
    },
  };
  return ctx;
}

async function execute(ctx) {
  return new Heartbell().execute.call(ctx);
}

/** http() for real requests: what n8n's httpRequest does for the options this node uses. */
async function realHttp(req) {
  const url = new URL(req.url);
  for (const [k, v] of Object.entries(req.qs || {})) url.searchParams.set(k, String(v));
  const headers = { ...req.headers };
  let body;
  if (req.body !== undefined) {
    if (typeof req.body === 'string') body = req.body;
    else {
      body = JSON.stringify(req.body);
      headers['content-type'] = 'application/json';
    }
  }
  const res = await fetch(url, { method: req.method, headers, body });
  const text = await res.text();
  let parsed = text;
  if (req.json) {
    try {
      parsed = JSON.parse(text);
    } catch {}
  }
  return { statusCode: res.status, body: parsed };
}

module.exports = { makeContext, execute, realHttp, NODE };
