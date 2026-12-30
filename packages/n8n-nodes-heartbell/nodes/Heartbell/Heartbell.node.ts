import type {
	IDataObject,
	INode,
	IExecuteFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import { properties } from './properties';

export const DEFAULT_BASE_URL = 'https://heartbell.dev';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The full ping URL for a signal. Accepts a ping URL (Heartbell or any Healthchecks-compatible host) or a bare UUID. */
export function pingUrl(node: INode, raw: string, signal: string, exitStatus?: number): string {
	const fail = (m: string) => new NodeOperationError(node, m);
	const input = String(raw ?? '').trim();
	let base: string;
	if (UUID_RE.test(input)) base = `${DEFAULT_BASE_URL}/p/${input.toLowerCase()}`;
	else {
		let url: URL;
		try {
			url = new URL(input);
		} catch {
			throw fail('Ping URL must be a URL like https://heartbell.dev/p/<uuid>, or the UUID alone.');
		}
		if (url.protocol !== 'https:' && url.protocol !== 'http:')
			throw fail('Ping URL must start with https://');
		base = input.replace(/\/+$/, '');
	}
	if (signal === 'success') return base;
	if (signal === 'exitStatus') {
		const code = Number(exitStatus);
		if (!Number.isInteger(code) || code < 0 || code > 255)
			throw fail('Exit status must be a whole number from 0 to 255.');
		return `${base}/${code}`;
	}
	if (signal === 'start' || signal === 'fail' || signal === 'log') return `${base}/${signal}`;
	throw fail(`Unknown signal: ${signal}`);
}

const trimmed = (v: unknown): string => String(v ?? '').trim();

/** JSON body of PUT /v1/checks/<name>. */
export function checkBody(p: {
	scheduleType: string;
	every?: string;
	cron?: string;
	timezone?: string;
	options?: IDataObject;
}): IDataObject {
	const body: IDataObject = {};
	if (p.scheduleType === 'cron') {
		body.cron = trimmed(p.cron);
		if (p.timezone) body.tz = trimmed(p.timezone);
	} else body.every = trimmed(p.every);
	const o = p.options ?? {};
	if (o.grace) body.grace = trimmed(o.grace);
	if (o.status) body.status = String(o.status);
	if (o.message) body.message = String(o.message);
	if (o.ping === false) body.ping = false;
	if (o.accountName) body.account_name = trimmed(o.accountName);
	return body;
}

/** JSON body of POST /v1/timers. */
export function timerBody(p: {
	when: string;
	in?: string;
	at?: string;
	cron?: string;
	timezone?: string;
	payload?: unknown;
	options?: IDataObject;
}, node: INode): IDataObject {
	const body: IDataObject = {};
	if (p.when === 'at') body.at = trimmed(p.at);
	else if (p.when === 'cron') body.cron = trimmed(p.cron);
	else body.in = trimmed(p.in);
	if (p.timezone && p.when !== 'in') body.tz = trimmed(p.timezone);
	if (p.payload !== undefined && p.payload !== '' && p.payload !== null) {
		let payload = p.payload;
		if (typeof payload === 'string') {
			try {
				payload = JSON.parse(payload);
			} catch {
				throw new NodeOperationError(node, 'Payload must be valid JSON, like {"task":"follow-up"}.');
			}
		}
		body.payload = payload as IDataObject;
	}
	const o = p.options ?? {};
	if (o.idempotencyKey) body.idempotency_key = String(o.idempotencyKey);
	if (o.maxRuns) body.max_runs = Number(o.maxRuns);
	return body;
}

/** Query string of GET /v1/events. */
export function eventsQuery(p: { options?: IDataObject }): IDataObject {
	const o = p.options ?? {};
	const qs: IDataObject = {};
	if (o.cursor) qs.cursor = o.cursor;
	if (Array.isArray(o.types) && o.types.length) qs.types = o.types.join(',');
	if (o.limit) qs.limit = o.limit;
	if (o.wait) qs.wait = o.wait;
	return qs;
}

interface HttpResult {
	statusCode: number;
	body: unknown;
}

export class Heartbell implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Heartbell',
		name: 'heartbell',
		icon: { light: 'file:../../icons/heartbell.svg', dark: 'file:../../icons/heartbell.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Heartbeat checks, ping URLs and timers. Get alerted when a workflow stops running.',
		defaults: { name: 'Heartbell' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [
			{
				name: 'heartbellApi',
				required: false,
				displayOptions: { show: { resource: ['check', 'timer', 'event'] } },
			},
		],
		properties,
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const out: INodeExecutionData[] = [];

		let creds: IDataObject | null = null;
		let credsLoaded = false;
		const loadCreds = async () => {
			if (credsLoaded) return creds;
			credsLoaded = true;
			try {
				creds = (await this.getCredentials('heartbellApi')) as IDataObject;
			} catch {
				creds = null;
			}
			return creds;
		};

		const call = async (
			i: number,
			method: IHttpRequestMethods,
			path: string,
			opts: { body?: IDataObject; qs?: IDataObject; needsToken?: boolean } = {},
		): Promise<unknown> => {
			const c = await loadCreds();
			const base = String((c && c.baseUrl) || DEFAULT_BASE_URL).replace(/\/+$/, '');
			const hasToken = !!(c && typeof c.token === 'string' && c.token.trim());
			if (opts.needsToken && !hasToken)
				throw new NodeOperationError(
					this.getNode(),
					'This operation needs an account token. Add Heartbell API credentials with the token that Create or Update Check returned.',
					{ itemIndex: i },
				);
			const req: IHttpRequestOptions = {
				method,
				url: `${base}${path}`,
				json: true,
				returnFullResponse: true,
				ignoreHttpStatusErrors: true,
				headers: { 'user-agent': 'n8n-nodes-heartbell' },
			};
			if (opts.body) req.body = opts.body;
			if (opts.qs && Object.keys(opts.qs).length) req.qs = opts.qs;
			const res = (
				hasToken
					? await this.helpers.httpRequestWithAuthentication.call(this, 'heartbellApi', req)
					: await this.helpers.httpRequest(req)
			) as HttpResult;
			return checkStatus(this, res, i);
		};

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;
				let result: unknown;

				if (resource === 'ping') {
					const signal = this.getNodeParameter('signal', i) as string;
					const exitStatus =
						signal === 'exitStatus' ? (this.getNodeParameter('exitStatus', i) as number) : undefined;
					const url = pingUrl(this.getNode(), this.getNodeParameter('pingUrl', i) as string, signal, exitStatus);
					const message = (this.getNodeParameter('message', i, '') as string) || '';
					const req: IHttpRequestOptions = {
						method: message ? 'POST' : 'GET',
						url,
						returnFullResponse: true,
						ignoreHttpStatusErrors: true,
						json: false,
						headers: { 'user-agent': 'n8n-nodes-heartbell' },
					};
					if (message) {
						req.body = message;
						req.headers!['content-type'] = 'text/plain';
					}
					const res = (await this.helpers.httpRequest(req)) as HttpResult;
					checkStatus(this, res, i);
					result = { ok: true, signal, ...(exitStatus !== undefined && { exit_status: exitStatus }) };
				} else if (resource === 'check') {
					if (operation === 'getAll') result = await call(i, 'GET', '/v1/checks', { needsToken: true });
					else {
						const name = String(this.getNodeParameter('name', i)).trim();
						const path = `/v1/checks/${encodeURIComponent(name)}`;
						if (operation === 'upsert') {
							const body = checkBody({
								scheduleType: this.getNodeParameter('scheduleType', i) as string,
								every: this.getNodeParameter('every', i, '') as string,
								cron: this.getNodeParameter('cron', i, '') as string,
								timezone: this.getNodeParameter('timezone', i, '') as string,
								options: this.getNodeParameter('options', i, {}) as IDataObject,
							});
							result = await call(i, 'PUT', path, { body });
						} else if (operation === 'get') result = await call(i, 'GET', path, { needsToken: true });
						else if (operation === 'delete') result = await call(i, 'DELETE', path, { needsToken: true });
						else throw new NodeOperationError(this.getNode(), `Unknown operation: ${operation}`, { itemIndex: i });
					}
				} else if (resource === 'timer') {
					if (operation === 'create') {
						const when = this.getNodeParameter('when', i) as string;
						const body = timerBody({
							when,
							in: this.getNodeParameter('in', i, '') as string,
							at: this.getNodeParameter('at', i, '') as string,
							cron: this.getNodeParameter('cron', i, '') as string,
							timezone: when === 'in' ? '' : (this.getNodeParameter('timezone', i, '') as string),
							payload: this.getNodeParameter('payload', i, '') as unknown,
							options: this.getNodeParameter('options', i, {}) as IDataObject,
						}, this.getNode());
						result = await call(i, 'POST', '/v1/timers', { body });
					} else if (operation === 'getAll') result = await call(i, 'GET', '/v1/timers', { needsToken: true });
					else {
						const id = String(this.getNodeParameter('timerId', i)).trim();
						if (!/^tmr_[\w-]+$/.test(id))
							throw new NodeOperationError(this.getNode(), 'Timer ID looks like tmr_...', { itemIndex: i });
						const method = operation === 'delete' ? 'DELETE' : 'GET';
						result = await call(i, method, `/v1/timers/${id}`, { needsToken: true });
					}
				} else if (resource === 'event') {
					const qs = eventsQuery({ options: this.getNodeParameter('options', i, {}) as IDataObject });
					result = await call(i, 'GET', '/v1/events', { qs, needsToken: true });
				} else throw new NodeOperationError(this.getNode(), `Unknown resource: ${resource}`, { itemIndex: i });

				out.push({ json: (result ?? {}) as IDataObject, pairedItem: { item: i } });
			} catch (error) {
				if (this.continueOnFail()) {
					out.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}
		return [out];
	}
}

/** Heartbell errors look like {"error":{"code","message","next_step"}}: show message and next_step to the user. */
function checkStatus(ctx: IExecuteFunctions, res: HttpResult, itemIndex: number): unknown {
	if (res.statusCode < 400) return res.body;
	let body = res.body as unknown;
	if (typeof body === 'string') {
		try {
			body = JSON.parse(body);
		} catch {
			// plain text, like "not found" from a ping URL
		}
	}
	const err = (body && typeof body === 'object' && (body as IDataObject).error) as IDataObject | undefined;
	const message =
		(err && typeof err.message === 'string' && err.message) ||
		(typeof body === 'string' && body.trim()) ||
		`Heartbell answered ${res.statusCode}`;
	const description = err && typeof err.next_step === 'string' ? err.next_step : undefined;
	throw new NodeApiError(
		ctx.getNode(),
		(body && typeof body === 'object' ? body : { message }) as JsonObject,
		{ message, description, httpCode: String(res.statusCode), itemIndex },
	);
}
