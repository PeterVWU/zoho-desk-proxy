import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import worker from '../src/index';

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

// Mock environment with API key and OAuth worker
const mockEnv = {
	ZOHO_DESK_DOMAIN: 'desk.zoho.com',
	ZOHO_DESK_ORGID: '729742506',
	PROXY_API_KEY: 'test-api-key',
	ZOHO_OAUTH_WORKER: {
		getAccessToken: vi.fn().mockResolvedValue('mock-access-token'),
	},
};

describe('Zoho Desk Proxy Worker', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	describe('API Key Validation', () => {
		it('returns 401 when X-API-Key header is missing', async () => {
			const request = new IncomingRequest('http://example.com/api/v1/tickets');
			const ctx = createExecutionContext();
			const response = await worker.fetch(request, mockEnv as any, ctx);
			await waitOnExecutionContext(ctx);

			expect(response.status).toBe(401);
			const body = await response.json();
			expect(body).toEqual({ error: 'Unauthorized' });
		});

		it('returns 401 when X-API-Key header is invalid', async () => {
			const request = new IncomingRequest('http://example.com/api/v1/tickets', {
				headers: { 'X-API-Key': 'wrong-key' },
			});
			const ctx = createExecutionContext();
			const response = await worker.fetch(request, mockEnv as any, ctx);
			await waitOnExecutionContext(ctx);

			expect(response.status).toBe(401);
			const body = await response.json();
			expect(body).toEqual({ error: 'Unauthorized' });
		});
	});

	describe('CORS Handling', () => {
		it('returns 204 with CORS headers for OPTIONS preflight', async () => {
			const request = new IncomingRequest('http://example.com/api/v1/tickets', {
				method: 'OPTIONS',
			});
			const ctx = createExecutionContext();
			const response = await worker.fetch(request, mockEnv as any, ctx);
			await waitOnExecutionContext(ctx);

			expect(response.status).toBe(204);
			expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
			expect(response.headers.get('Access-Control-Allow-Methods')).toContain('GET');
			expect(response.headers.get('Access-Control-Allow-Methods')).toContain('POST');
			expect(response.headers.get('Access-Control-Allow-Headers')).toContain('X-API-Key');
		});

		it('includes CORS headers in error responses', async () => {
			const request = new IncomingRequest('http://example.com/api/v1/tickets');
			const ctx = createExecutionContext();
			const response = await worker.fetch(request, mockEnv as any, ctx);
			await waitOnExecutionContext(ctx);

			expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
		});
	});

	describe('Request Forwarding', () => {
		it('calls OAuth worker to get access token', async () => {
			// Mock global fetch
			const originalFetch = globalThis.fetch;
			globalThis.fetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ data: 'test' }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				})
			);

			const request = new IncomingRequest('http://example.com/api/v1/tickets', {
				headers: { 'X-API-Key': 'test-api-key' },
			});
			const ctx = createExecutionContext();
			await worker.fetch(request, mockEnv as any, ctx);
			await waitOnExecutionContext(ctx);

			expect(mockEnv.ZOHO_OAUTH_WORKER.getAccessToken).toHaveBeenCalled();

			globalThis.fetch = originalFetch;
		});

		it('forwards request to correct Zoho URL with auth headers', async () => {
			const originalFetch = globalThis.fetch;
			const mockFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ data: 'test' }), {
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				})
			);
			globalThis.fetch = mockFetch;

			const request = new IncomingRequest('http://example.com/api/v1/tickets?limit=10', {
				headers: {
					'X-API-Key': 'test-api-key',
					'Content-Type': 'application/json',
				},
			});
			const ctx = createExecutionContext();
			await worker.fetch(request, mockEnv as any, ctx);
			await waitOnExecutionContext(ctx);

			expect(mockFetch).toHaveBeenCalledWith(
				'https://desk.zoho.com/api/v1/tickets?limit=10',
				expect.objectContaining({
					method: 'GET',
					headers: expect.any(Headers),
				})
			);

			// Verify auth headers were added
			const callArgs = mockFetch.mock.calls[0];
			const headers = callArgs[1].headers as Headers;
			expect(headers.get('Authorization')).toBe('Zoho-oauthtoken mock-access-token');
			expect(headers.get('orgId')).toBe('729742506');

			globalThis.fetch = originalFetch;
		});

		it('filters out sensitive headers from forwarded request', async () => {
			const originalFetch = globalThis.fetch;
			const mockFetch = vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ data: 'test' }), { status: 200 })
			);
			globalThis.fetch = mockFetch;

			const request = new IncomingRequest('http://example.com/api/v1/tickets', {
				headers: {
					'X-API-Key': 'test-api-key',
					'Host': 'example.com',
					'CF-Connecting-IP': '1.2.3.4',
					'Content-Type': 'application/json',
				},
			});
			const ctx = createExecutionContext();
			await worker.fetch(request, mockEnv as any, ctx);
			await waitOnExecutionContext(ctx);

			const callArgs = mockFetch.mock.calls[0];
			const headers = callArgs[1].headers as Headers;
			expect(headers.has('Host')).toBe(false);
			expect(headers.has('CF-Connecting-IP')).toBe(false);
			expect(headers.has('X-API-Key')).toBe(false);
			expect(headers.get('Content-Type')).toBe('application/json');

			globalThis.fetch = originalFetch;
		});

		it('returns 502 when OAuth token retrieval fails', async () => {
			const failingEnv = {
				...mockEnv,
				ZOHO_OAUTH_WORKER: {
					getAccessToken: vi.fn().mockRejectedValue(new Error('Token refresh failed')),
				},
			};

			const request = new IncomingRequest('http://example.com/api/v1/tickets', {
				headers: { 'X-API-Key': 'test-api-key' },
			});
			const ctx = createExecutionContext();
			const response = await worker.fetch(request, failingEnv as any, ctx);
			await waitOnExecutionContext(ctx);

			expect(response.status).toBe(502);
			const body = await response.json();
			expect(body.error).toBe('Bad Gateway');
			expect(body.message).toContain('Token refresh failed');
		});
	});
});
