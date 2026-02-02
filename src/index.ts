interface ZohoOAuthWorker {
	getAccessToken(): Promise<string>;
}

interface Env {
	ZOHO_DESK_DOMAIN: string;
	ZOHO_DESK_ORGID: string;
	ZOHO_OAUTH_WORKER: ZohoOAuthWorker;
	PROXY_API_KEY: string;
}

// Headers to filter from incoming requests
const FILTERED_HEADERS = new Set([
	'host',
	'authorization',
	'x-api-key',
	'cf-connecting-ip',
	'cf-ipcountry',
	'cf-ray',
	'cf-visitor',
	'x-forwarded-proto',
	'x-real-ip',
	'connection',
]);

// CORS headers for open access
const CORS_HEADERS = {
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
	'Access-Control-Allow-Headers': 'Content-Type, X-API-Key, Authorization',
	'Access-Control-Max-Age': '86400',
};

function jsonResponse(body: object, status: number): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			'Content-Type': 'application/json',
			...CORS_HEADERS,
		},
	});
}

function addCorsHeaders(response: Response): Response {
	const newHeaders = new Headers(response.headers);
	for (const [key, value] of Object.entries(CORS_HEADERS)) {
		newHeaders.set(key, value);
	}
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers: newHeaders,
	});
}

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);

		// Handle CORS preflight
		if (request.method === 'OPTIONS') {
			return new Response(null, {
				status: 204,
				headers: CORS_HEADERS,
			});
		}

		// Validate API key
		const apiKey = request.headers.get('X-API-Key');
		if (!apiKey || apiKey !== env.PROXY_API_KEY) {
			return jsonResponse({ error: 'Unauthorized' }, 401);
		}

		try {
			// Get access token from OAuth worker
			const accessToken = await env.ZOHO_OAUTH_WORKER.getAccessToken();

			// Build Zoho Desk URL
			const zohoUrl = `https://${env.ZOHO_DESK_DOMAIN}${url.pathname}${url.search}`;

			// Copy headers, filtering out unwanted ones
			const headers = new Headers();
			for (const [key, value] of request.headers.entries()) {
				if (!FILTERED_HEADERS.has(key.toLowerCase())) {
					headers.set(key, value);
				}
			}

			// Add Zoho auth headers
			headers.set('Authorization', `Zoho-oauthtoken ${accessToken}`);
			headers.set('orgId', env.ZOHO_DESK_ORGID);

			// Forward request to Zoho
			const zohoResponse = await fetch(zohoUrl, {
				method: request.method,
				headers,
				body: request.body,
			});

			// Return response with CORS headers
			return addCorsHeaders(zohoResponse);
		} catch (error) {
			const errorMessage = error instanceof Error ? error.message : 'Unknown error';
			console.error('Proxy error:', errorMessage);
			return jsonResponse({ error: 'Bad Gateway', message: errorMessage }, 502);
		}
	},
} satisfies ExportedHandler<Env>;
