import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { getRequest } from "./adapters/node/request";
import type { BodyParser, Endpoint } from "./endpoint";
import { createEndpoint } from "./endpoint";
import { APIError, BetterCallError } from "./error";
import { createMiddleware } from "./middleware";
import { createRouter } from "./router";
import { toResponse } from "./to-response";

describe("router", () => {
	it("should be able to return simple response", async () => {
		const endpoint = createEndpoint(
			"/",
			{
				method: "GET",
			},
			async () => {
				return "hello world";
			},
		);
		const router = createRouter({
			endpoint,
		});
		const request = new Request("http://localhost:3000");
		const response = await router.handler(request);
		const text = await response.text();
		expect(text).toBe("hello world");
	});
	it("should be able to route server or http scoped endpoints", async () => {
		const endpointServerScoped = createEndpoint(
			"/test-server-scoped",
			{
				method: "GET",
				metadata: {
					scope: "server",
				},
			},
			async () => {
				return "hello world";
			},
		);
		const endpointHTTPScoped = createEndpoint(
			"/test-http-scoped",
			{
				method: "GET",
				metadata: {
					scope: "http",
				},
			},
			async () => {
				return "hello world";
			},
		);
		const endpointNonAction = createEndpoint(
			"/test-non-action",
			{
				method: "GET",
				metadata: {
					isAction: false,
				},
			},
			async () => {
				return "hello world";
			},
		);
		const router = createRouter({
			endpointServerScoped,
			endpointHTTPScoped,
			endpointNonAction,
		});

		const endpointServerScopedResponse = await router.handler(
			new Request("http://localhost:3000/test-server-scoped"),
		);
		expect(endpointServerScopedResponse.status).toBe(200);

		const endpointHTTPScopedResponse = await router.handler(
			new Request("http://localhost:3000/test-http-scoped"),
		);
		expect(endpointHTTPScopedResponse.status).toBe(200);

		const endpointNonActionResponse = await router.handler(
			new Request("http://localhost:3000/test-non-action"),
		);
		expect(endpointNonActionResponse.status).toBe(200);
	});
	it("should not route virtual endpoints", async () => {
		const endpointVirtual = createEndpoint(
			{
				method: "GET",
			},
			async () => {
				return "hello world";
			},
		);
		const endpointServerOnly = createEndpoint(
			"/test-server-only",
			{
				method: "GET",
				metadata: {
					SERVER_ONLY: true,
				},
			},
			async () => {
				return "hello world";
			},
		);
		const router = createRouter({
			endpointVirtual,
			endpointServerOnly,
		});

		const endpointVirtualResponse = await router.handler(
			new Request("http://localhost:3000"),
		);
		expect(endpointVirtualResponse.status).toBe(404);

		const endpointServerOnlyResponse = await router.handler(
			new Request("http://localhost:3000/test-server-only"),
		);
		expect(endpointServerOnlyResponse.status).toBe(404);
	});
	it("should be able to router properly", async () => {
		const routes: {
			path: string;
			method: string;
			body?: any;
		}[] = [
			{
				path: "/",
				method: "GET",
			},
			{
				path: "/post",
				method: "POST",
			},
			{
				path: "/patch",
				method: "PATCH",
			},
			{
				path: "/delete",
				method: "DELETE",
			},
			{
				path: "/put",
				method: "PUT",
			},
		];
		const endpoints: Record<string, Endpoint> = {};
		for (const route of routes) {
			const endpoint = createEndpoint(
				route.path,
				{
					method: route.method as "GET",
				},
				async () => {
					return route.path;
				},
			);
			endpoints[route.path] = endpoint;
		}

		const router = createRouter(endpoints);
		for (const route of routes) {
			const request = new Request(`http://localhost:3000${route.path}`, {
				method: route.method,
			});
			const response = await router.handler(request).then((res) => res.text());
			expect(response).toBe(route.path);
		}
	});

	it("should not work with trailing slashes", async () => {
		const endpoint = createEndpoint(
			"/test",
			{
				method: "GET",
			},
			async () => {
				return "hello world";
			},
		);
		const endpoint2 = createEndpoint("/test2/", { method: "GET" }, async () => {
			return "hello world";
		});
		const router = createRouter({ endpoint, endpoint2 });
		const request = new Request("http://localhost/test/", {
			method: "GET",
		});
		const response = await router.handler(request);
		expect(response.status).toBe(404);
		const response2 = await router.handler(
			new Request("http://localhost/test2", { method: "GET" }),
		);
		expect(response2.status).toBe(404);
	});

	it("should work with trailing slashes if skipTrailingSlashes is set to true", async () => {
		const endpoint = createEndpoint("/test", { method: "GET" }, async () => {
			return "hello world";
		});
		const endpoint2 = createEndpoint("/test2/", { method: "GET" }, async () => {
			return "hello world";
		});
		const router = createRouter(
			{ endpoint, endpoint2 },
			{ skipTrailingSlashes: true },
		);
		const request = new Request("http://localhost/test/", {
			method: "GET",
		});
		const response = await router.handler(request);
		expect(response.status).toBe(200);
		const response2 = await router.handler(
			new Request("http://localhost/test2", { method: "GET" }),
		);
		expect(response2.status).toBe(200);
	});

	it("should not work with double slashes", async () => {
		const endpoint = createEndpoint(
			"/test",
			{
				method: "GET",
			},
			async () => {
				return "hello world";
			},
		);
		const router = createRouter({ endpoint });
		const request = new Request("http://localhost/test//", {
			method: "GET",
		});
		const response = await router.handler(request);
		expect(response.status).toBe(404);
	});

	it("shouldn't work with double slashes in the middle of the path", async () => {
		const endpoint = createEndpoint(
			"/test/test",
			{
				method: "GET",
			},
			async () => {
				return "hello world";
			},
		);
		const router = createRouter({ endpoint });
		const request = new Request("http://localhost//test/test", {
			method: "GET",
		});
		const response = await router.handler(request);
		expect(response.status).toBe(404);
	});

	it("should return 404 for multiple consecutive slashes anywhere in path", async () => {
		const endpoint = createEndpoint(
			"/test/nested/path",
			{
				method: "GET",
			},
			async () => {
				return "hello world";
			},
		);
		const router = createRouter({ endpoint });

		// Test triple slashes
		const request1 = new Request("http://localhost/test///nested/path", {
			method: "GET",
		});
		const response1 = await router.handler(request1);
		expect(response1.status).toBe(404);

		// Test double slashes at start
		const request2 = new Request("http://localhost//test/nested/path", {
			method: "GET",
		});
		const response2 = await router.handler(request2);
		expect(response2.status).toBe(404);

		// Test double slashes at end
		const request3 = new Request("http://localhost/test/nested/path//", {
			method: "GET",
		});
		const response3 = await router.handler(request3);
		expect(response3.status).toBe(404);
	});

	it("requests with a body", async () => {
		const endpoint = createEndpoint(
			"/post",
			{
				method: "POST",
				body: z.object({
					name: z.string(),
				}),
			},
			async (c) => {
				return c.body;
			},
		);
		const router = createRouter({
			endpoint,
		});
		const request = new Request("http://localhost/post", {
			body: JSON.stringify({
				name: "hello",
			}),
			method: "POST",
			headers: {
				"Content-Type": "application/json",
			},
		});
		const response = await router.handler(request).then((res) => res.json());
		expect(response).toMatchObject({ name: "hello" });
	});

	it("should work with request with a query param", async () => {
		const endpoint = createEndpoint(
			"/post",
			{
				method: "POST",
				query: z.object({
					name: z.string(),
				}),
			},
			async (c) => {
				return c.query;
			},
		);
		const router = createRouter({
			endpoint,
		});
		const request = new Request("http://localhost/post?name=hello", {
			method: "POST",
		});
		const response = await router.handler(request).then((res) => res.json());
		expect(response).toMatchObject({ name: "hello" });
	});

	it("should work with request with a query param with multiple values", async () => {
		const endpoint = createEndpoint(
			"/post",
			{
				method: "POST",
				query: z.object({
					name: z.array(z.string()),
				}),
			},
			async (c) => {
				return c.query;
			},
		);
		const router = createRouter({
			endpoint,
		});
		const request = new Request("http://localhost/post?name=hello&name=world", {
			method: "POST",
		});
		const response = await router.handler(request).then((res) => res.json());
		expect(response).toMatchObject({ name: ["hello", "world"] });
	});

	it("should work with request with dynamic param", async () => {
		const endpoint = createEndpoint(
			"/post/:id",
			{
				method: "POST",
			},
			async (c) => {
				return c.params;
			},
		);
		const router = createRouter({
			endpoint,
		});
		const request = new Request("http://localhost/post/1", {
			method: "POST",
		});
		const response = await router.handler(request).then((res) => res.json());
		expect(response).toMatchObject({ id: "1" });
	});

	it("should return numeric keys for unnamed wildcards", async () => {
		const endpoint = createEndpoint(
			"/file-*-*.png",
			{
				method: "GET",
			},
			async (context) => context.params,
		);
		const router = createRouter({ endpoint });

		const response = await router.handler(
			new Request("http://localhost/file-report-final.png"),
		);

		expect(await response.json()).toEqual({ "0": "report", "1": "final" });
	});

	it("should preserve undefined trailing wildcard params", async () => {
		let matchedParams: Record<string, string | undefined> | undefined;
		const endpoint = createEndpoint(
			"/files/*",
			{
				method: "GET",
			},
			async (context) => {
				matchedParams = context.params;
				return "ok";
			},
		);
		const router = createRouter({ endpoint });

		await router.handler(new Request("http://localhost/files"));

		expect(matchedParams).toEqual({ "0": undefined });
	});

	it("should provide numeric wildcard params to middleware", async () => {
		let matchedParams: Record<string, string | undefined> | undefined;
		const endpoint = createEndpoint(
			"/files/*",
			{
				method: "GET",
			},
			async () => "ok",
		);
		const middleware = createMiddleware(async (context) => {
			matchedParams = context.params;
		});
		const router = createRouter(
			{ endpoint },
			{
				routerMiddleware: [{ path: "/files/*", middleware }],
			},
		);

		await router.handler(new Request("http://localhost/files/document.txt"));

		expect(matchedParams).toEqual({ "0": "document.txt" });
	});

	it("should return catch-all wildcard keys", async () => {
		const unnamedEndpoint = createEndpoint(
			"/unnamed/**",
			{
				method: "GET",
			},
			async (context) => context.params,
		);
		const namedEndpoint = createEndpoint(
			"/named/**:path",
			{
				method: "GET",
			},
			async (context) => context.params,
		);
		const router = createRouter({ unnamedEndpoint, namedEndpoint });

		const unnamedResponse = await router.handler(
			new Request("http://localhost/unnamed/path/to/file.txt"),
		);
		const namedResponse = await router.handler(
			new Request("http://localhost/named/path/to/file.txt"),
		);

		expect(await unnamedResponse.json()).toEqual({ _: "path/to/file.txt" });
		expect(await namedResponse.json()).toEqual({
			path: "path/to/file.txt",
		});
	});

	it("should handle API Errors", async () => {
		const endpoint = createEndpoint(
			"/",
			{
				method: "GET",
			},
			async () => {
				throw new APIError("FORBIDDEN");
			},
		);
		const router = createRouter({ endpoint });
		const response = await router.handler(new Request("http://localhost"));
		expect(response.status).toBe(403);
	});

	it("should work with duplicate base path", async () => {
		const endpoint = createEndpoint(
			"/test/api/v1/test",
			{
				method: "GET",
			},
			async (c) => {
				return c.path;
			},
		);
		const router = createRouter({ endpoint }, { basePath: "/api/v1" });
		const response = await router.handler(
			new Request("http://localhost/api/v1/test/api/v1/test"),
		);
		expect(response.status).toBe(200);
		const text = await response.text();
		expect(text).toBe("/test/api/v1/test");
	});

	it("node adapter getRequest should include Express baseUrl when present", async () => {
		const base = "http://localhost:3000";
		const fakeReq: any = {
			headers: { host: "localhost:3000" },
			method: "GET",
			url: "/auth/callback",
			baseUrl: "/api",
			httpVersionMajor: 1,
			destroyed: false,
		};
		const req = getRequest({ base, request: fakeReq });
		expect(new URL(req.url).href).toBe(
			"http://localhost:3000/api/auth/callback",
		);
	});

	it("node adapter getRequest should fall back to url when baseUrl is missing", async () => {
		const base = "http://localhost:3000";
		const fakeReq: any = {
			headers: { host: "localhost:3000" },
			method: "GET",
			url: "/auth/callback",
			httpVersionMajor: 1,
			destroyed: false,
		};
		const req = getRequest({ base, request: fakeReq });
		expect(new URL(req.url).href).toBe("http://localhost:3000/auth/callback");
	});
});

describe("route middleware", () => {
	it("should apply middleware as context", async () => {
		const endpoint = createEndpoint(
			"/",
			{
				method: "GET",
			},
			async (c) => {
				const cx = c.json({ name: "hello" });
				return cx;
			},
		);
		const router = createRouter({ endpoint });
		const response = await router.handler(new Request("http://localhost"));
		const json = await response.json();
		expect(json).toMatchObject({ name: "hello" });
	});
});

describe("error handling", () => {
	it("should use onError callback when provided", async () => {
		const endpoint = createEndpoint(
			"/",
			{
				method: "GET",
			},
			async () => {
				throw new Error("Test error");
			},
		);

		let errorCaught = false;
		let receivedRequest: Request | undefined;
		const customResponse = new Response("Custom error response", {
			status: 418,
		});

		const router = createRouter(
			{ endpoint },
			{
				onError: (error, request) => {
					errorCaught = true;
					receivedRequest = request;
					return customResponse;
				},
			},
		);

		const request = new Request("http://localhost");
		const response = await router.handler(request);
		expect(errorCaught).toBe(true);
		expect(receivedRequest).toBe(request);
		expect(response).toBe(customResponse);
		expect(response.status).toBe(418);
	});

	it("should handle APIError converted to Response from onError callback", async () => {
		const endpoint = createEndpoint(
			"/",
			{
				method: "GET",
			},
			async () => {
				throw new Error("Test error");
			},
		);

		let errorCaught = false;
		const apiError = new APIError("BAD_REQUEST", {
			message: "Custom API error",
		});

		const router = createRouter(
			{ endpoint },
			{
				onError: (error, request) => {
					errorCaught = true;
					// Convert APIError to Response
					return toResponse(apiError);
				},
			},
		);

		const response = await router.handler(new Request("http://localhost"));
		expect(errorCaught).toBe(true);
		expect(response.status).toBe(400);
		const body = await response.json();
		expect(body.message).toBe("Custom API error");
	});

	it("should throw custom error from onError callback", async () => {
		const endpoint = createEndpoint(
			"/",
			{
				method: "GET",
			},
			async () => {
				throw new Error("Original error");
			},
		);

		const newError = new Error("New error from onError");

		const router = createRouter(
			{ endpoint },
			{
				onError: (error, request) => {
					// Throw the error in the callback
					throw newError;
				},
			},
		);

		await expect(async () => {
			await router.handler(new Request("http://localhost"));
		}).rejects.toThrow(newError);
	});

	it("should re-throw error when throwError is true", async () => {
		const testError = new Error("Test error");
		const endpoint = createEndpoint(
			"/",
			{
				method: "GET",
			},
			async () => {
				throw testError;
			},
		);

		const router = createRouter({ endpoint }, { throwError: true });

		await expect(async () => {
			await router.handler(new Request("http://localhost"));
		}).rejects.toThrow(testError);
	});

	it("should return 500 response when no error handling is provided", async () => {
		const endpoint = createEndpoint(
			"/",
			{
				method: "GET",
			},
			async () => {
				throw new Error("Test error");
			},
		);

		const router = createRouter({ endpoint });
		const response = await router.handler(new Request("http://localhost"));
		expect(response.status).toBe(500);
	});

	it("should handle APIError directly when no onError is provided", async () => {
		const apiError = new APIError("NOT_FOUND", {
			message: "Resource not found",
		});
		const endpoint = createEndpoint(
			"/",
			{
				method: "GET",
			},
			async () => {
				throw apiError;
			},
		);

		const router = createRouter({ endpoint });
		const response = await router.handler(new Request("http://localhost"));
		expect(response.status).toBe(404);
		const body = await response.json();
		expect(body.message).toBe("Resource not found");
	});

	describe("invalid JSON body", () => {
		it("should return 400 for empty JSON body", async () => {
			const endpoint = createEndpoint(
				"/post",
				{
					method: "POST",
				},
				async (c) => {
					return c.body;
				},
			);
			const router = createRouter({ endpoint });
			const request = new Request("http://localhost/post", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: "",
			});
			const response = await router.handler(request);
			expect(response.status).toBe(400);
			const body = await response.json();
			expect(body.code).toBe("BAD_REQUEST");
			expect(body.message).toBe("Invalid JSON in request body");
		});

		it("should return 400 for malformed JSON body", async () => {
			const endpoint = createEndpoint(
				"/post",
				{
					method: "POST",
				},
				async (c) => {
					return c.body;
				},
			);
			const router = createRouter({ endpoint });
			const request = new Request("http://localhost/post", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: "not json",
			});
			const response = await router.handler(request);
			expect(response.status).toBe(400);
			const body = await response.json();
			expect(body.code).toBe("BAD_REQUEST");
		});

		it("should return 200 for valid JSON body", async () => {
			const endpoint = createEndpoint(
				"/post",
				{
					method: "POST",
				},
				async (c) => {
					return c.body;
				},
			);
			const router = createRouter({ endpoint });
			const request = new Request("http://localhost/post", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: "{}",
			});
			const response = await router.handler(request);
			expect(response.status).toBe(200);
		});
	});

	describe("allowedMediaTypes", () => {
		it("should reject media types that only contain an allowed type", async () => {
			let called = false;
			const endpoint = createEndpoint(
				"/post",
				{
					method: "POST",
					metadata: {
						allowedMediaTypes: ["application/x-www-form-urlencoded"],
					},
				},
				async (c) => {
					called = true;
					return c.body;
				},
			);
			const router = createRouter({ endpoint });

			for (const contentType of [
				"application/x-www-form-urlencoded+json",
				"application/x-www-form-urlencoded-json",
				"text/application/x-www-form-urlencoded",
			]) {
				const response = await router.handler(
					new Request("http://localhost/post", {
						method: "POST",
						headers: { "Content-Type": contentType },
						body: JSON.stringify({ name: { nested: true } }),
					}),
				);
				expect(response.status).toBe(415);
			}
			expect(called).toBe(false);

			const response = await router.handler(
				new Request("http://localhost/post", {
					method: "POST",
					headers: {
						"Content-Type": "Application/X-WWW-Form-Urlencoded; charset=utf-8",
					},
					body: "name=test",
				}),
			);
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({ name: "test" });
		});

		it("should allow requests with allowed media type at router level", async () => {
			const endpoint = createEndpoint(
				"/post",
				{
					method: "POST",
					body: z.object({
						name: z.string(),
					}),
				},
				async (c) => {
					return c.body;
				},
			);

			const router = createRouter(
				{ endpoint },
				{
					allowedMediaTypes: ["application/json"],
				},
			);

			const request = new Request("http://localhost/post", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ name: "test" }),
			});

			const response = await router.handler(request);
			expect(response.status).toBe(200);
			const body = await response.json();
			expect(body.name).toBe("test");
		});

		it("should reject requests with disallowed media type at router level", async () => {
			const endpoint = createEndpoint(
				"/post",
				{
					method: "POST",
					body: z.object({
						name: z.string(),
					}),
				},
				async (c) => {
					return c.body;
				},
			);

			const router = createRouter(
				{ endpoint },
				{
					allowedMediaTypes: ["application/json"],
				},
			);

			const request = new Request("http://localhost/post", {
				method: "POST",
				headers: {
					"Content-Type": "text/plain",
				},
				body: "plain text",
			});

			const response = await router.handler(request);
			expect(response.status).toBe(415);
			const body = await response.json();
			expect(body.code).toBe("UNSUPPORTED_MEDIA_TYPE");
			expect(body.message).toContain("text/plain");
			expect(body.message).toContain("application/json");
		});

		it("should allow endpoint-level allowedMediaTypes to override router-level", async () => {
			const endpoint = createEndpoint(
				"/post",
				{
					method: "POST",
					body: z.object({
						name: z.string(),
					}),
					metadata: {
						allowedMediaTypes: ["application/x-www-form-urlencoded"],
					},
				},
				async (c) => {
					return c.body;
				},
			);

			const router = createRouter(
				{ endpoint },
				{
					allowedMediaTypes: ["application/json"],
				},
			);

			// Should reject JSON (router-level) and accept form-urlencoded (endpoint-level)
			const jsonRequest = new Request("http://localhost/post", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ name: "test" }),
			});

			const jsonResponse = await router.handler(jsonRequest);
			expect(jsonResponse.status).toBe(415);

			// Should accept form-urlencoded
			const formData = new URLSearchParams();
			formData.append("name", "test");
			const formRequest = new Request("http://localhost/post", {
				method: "POST",
				headers: {
					"Content-Type": "application/x-www-form-urlencoded",
				},
				body: formData.toString(),
			});

			const formResponse = await router.handler(formRequest);
			expect(formResponse.status).toBe(200);
		});

		it("should handle multiple allowed media types", async () => {
			const endpoint = createEndpoint(
				"/post",
				{
					method: "POST",
					body: z.object({
						name: z.string(),
					}),
				},
				async (c) => {
					return c.body;
				},
			);

			const router = createRouter(
				{ endpoint },
				{
					allowedMediaTypes: [
						"application/json",
						"application/x-www-form-urlencoded",
					],
				},
			);

			// Test JSON
			const jsonRequest = new Request("http://localhost/post", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ name: "test" }),
			});

			const jsonResponse = await router.handler(jsonRequest);
			expect(jsonResponse.status).toBe(200);

			// Test form-urlencoded
			const formData = new URLSearchParams();
			formData.append("name", "test");
			const formRequest = new Request("http://localhost/post", {
				method: "POST",
				headers: {
					"Content-Type": "application/x-www-form-urlencoded",
				},
				body: formData.toString(),
			});

			const formResponse = await router.handler(formRequest);
			expect(formResponse.status).toBe(200);

			// Test disallowed type
			const textRequest = new Request("http://localhost/post", {
				method: "POST",
				headers: {
					"Content-Type": "text/plain",
				},
				body: "plain text",
			});

			const textResponse = await router.handler(textRequest);
			expect(textResponse.status).toBe(415);
		});

		it("should handle content-type with charset parameter", async () => {
			const endpoint = createEndpoint(
				"/post",
				{
					method: "POST",
					body: z.object({
						name: z.string(),
					}),
				},
				async (c) => {
					return c.body;
				},
			);

			const router = createRouter(
				{ endpoint },
				{
					allowedMediaTypes: ["application/json"],
				},
			);

			const request = new Request("http://localhost/post", {
				method: "POST",
				headers: {
					"Content-Type": "application/json; charset=utf-8",
				},
				body: JSON.stringify({ name: "test" }),
			});

			const response = await router.handler(request);
			expect(response.status).toBe(200);
			const body = await response.json();
			expect(body.name).toBe("test");
		});

		it("should not validate content-type when no body is present", async () => {
			const endpoint = createEndpoint(
				"/get",
				{
					method: "GET",
				},
				async () => {
					return { message: "success" };
				},
			);

			const router = createRouter(
				{ endpoint },
				{
					allowedMediaTypes: ["application/json"],
				},
			);

			const request = new Request("http://localhost/get", {
				method: "GET",
			});

			const response = await router.handler(request);
			expect(response.status).toBe(200);
		});

		describe("request without Content-Type", () => {
			const streamOf = (...chunks: Uint8Array[]) =>
				new ReadableStream({
					start(controller) {
						for (const chunk of chunks) controller.enqueue(chunk);
						controller.close();
					},
				});
			const post = (body: ReadableStream, headers?: Record<string, string>) =>
				new Request("http://localhost/post", {
					method: "POST",
					body,
					headers,
					// @ts-expect-error
					duplex: "half",
				});
			const createPostRouter = () => {
				const handler = vi.fn(async (c: { body: unknown }) => ({
					hasBody: c.body !== undefined,
				}));
				const endpoint = createEndpoint("/post", { method: "POST" }, handler);
				const router = createRouter(
					{ endpoint },
					{
						allowedMediaTypes: ["application/json"],
					},
				);
				return { router, handler };
			};

			it.each([
				["an empty stream", () => post(streamOf())],
				[
					"an empty stream with Content-Length: 0",
					() => post(streamOf(), { "Content-Length": "0" }),
				],
			])("treats %s as no content", async (_, request) => {
				const { router } = createPostRouter();
				const response = await router.handler(request());
				expect(response.status).toBe(200);
				expect(await response.json()).toEqual({ hasBody: false });
			});

			it.each([
				["content", () => post(streamOf(new TextEncoder().encode("{}")))],
				[
					"content after a zero-length chunk",
					() =>
						post(streamOf(new Uint8Array(0), new TextEncoder().encode("{}"))),
				],
			])("rejects %s", async (_, request) => {
				const { router, handler } = createPostRouter();
				const response = await router.handler(request());
				expect(response.status).toBe(415);
				expect(await response.json()).toMatchObject({
					code: "UNSUPPORTED_MEDIA_TYPE",
				});
				expect(handler).not.toHaveBeenCalled();
			});

			it("leaves refused content to the server", async () => {
				const { router } = createPostRouter();
				const cancel = vi.fn();
				const body = new ReadableStream({
					pull(controller) {
						controller.enqueue(new TextEncoder().encode("{}"));
					},
					cancel,
				});
				const request = post(body);
				const response = await router.handler(request);
				expect(response.status).toBe(415);
				expect(cancel).not.toHaveBeenCalled();
				expect(request.body?.locked).toBe(false);
			});

			it("rejects content that fails while it is read", async () => {
				const { router, handler } = createPostRouter();
				const body = new ReadableStream({
					start(controller) {
						controller.error(new Error("body exceeds the limit"));
					},
				});
				const response = await router.handler(post(body));
				expect(response.status).toBe(415);
				expect(handler).not.toHaveBeenCalled();
			});
		});

		it("should work without allowedMediaTypes configured", async () => {
			const endpoint = createEndpoint(
				"/post",
				{
					method: "POST",
					body: z.object({
						name: z.string(),
					}),
				},
				async (c) => {
					return c.body;
				},
			);

			const router = createRouter({ endpoint });

			// Should accept any content type
			const request = new Request("http://localhost/post", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ name: "test" }),
			});

			const response = await router.handler(request);
			expect(response.status).toBe(200);
		});

		it("should work with JSON structured suffixes", async () => {
			// See https://datatracker.ietf.org/doc/html/rfc6839#section-3.1

			const endpoint = createEndpoint(
				"/post",
				{
					method: "POST",
					body: z.object({
						name: z.string(),
					}),
				},
				async (c) => {
					return c.body;
				},
			);

			const router = createRouter(
				{ endpoint },
				{
					allowedMediaTypes: ["application/scim+json"],
				},
			);

			const request = new Request("http://localhost/post", {
				method: "POST",
				headers: {
					"Content-Type": "application/scim+json",
				},
				body: JSON.stringify({ name: "test" }),
			});

			const response = await router.handler(request);
			expect(response.status).toBe(200);
		});
	});

	describe("maxBodyBytes", () => {
		it("returns 413 when the body exceeds the cap", async () => {
			const endpoint = createEndpoint(
				"/post",
				{
					method: "POST",
				},
				async (c) => c.body,
			);
			const router = createRouter({ endpoint }, { maxBodyBytes: 10 });
			const response = await router.handler(
				new Request("http://localhost/post", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ name: "abcdefghij" }),
				}),
			);
			expect(response.status).toBe(413);
			expect(await response.json()).toMatchObject({
				code: "PAYLOAD_TOO_LARGE",
			});
		});

		it("lets the endpoint cap override the router cap", async () => {
			const payload = JSON.stringify({ name: "abcdefghij" });
			const endpoint = createEndpoint(
				"/post",
				{
					method: "POST",
					maxBodyBytes: new TextEncoder().encode(payload).byteLength,
				},
				async (c) => c.body,
			);
			const router = createRouter({ endpoint }, { maxBodyBytes: 10 });
			const response = await router.handler(
				new Request("http://localhost/post", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: payload,
				}),
			);
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({ name: "abcdefghij" });
		});

		it("throws on an invalid router cap", () => {
			const endpoint = createEndpoint(
				"/post",
				{ method: "POST" },
				async () => null,
			);
			expect(() =>
				createRouter({ endpoint }, { maxBodyBytes: 0 }),
			).toThrowError(BetterCallError);
		});

		it("keeps the original body for onError after a parse error", async () => {
			const payload = "{";
			const endpoint = createEndpoint(
				"/post",
				{
					method: "POST",
					cloneRequest: true,
				},
				async (c) => c.body,
			);
			const onError = vi.fn(async (_error: unknown, request: Request) => {
				expect(await request.text()).toBe(payload);
			});
			const router = createRouter({ endpoint }, { onError });
			const response = await router.handler(
				new Request("http://localhost/post", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: payload,
				}),
			);
			expect(response.status).toBe(400);
			expect(onError).toHaveBeenCalledOnce();
		});

		it("keeps the original body after reading a capped clone", async () => {
			const payload = "<xml/>";
			const endpoint = createEndpoint(
				"/post",
				{ method: "POST", cloneRequest: true },
				async (c) => {
					const cloned = await new Response(c.body as ReadableStream).text();
					if (!c.request) {
						throw new Error("expected request");
					}
					return { cloned, original: await c.request.text() };
				},
			);
			const router = createRouter({ endpoint }, { maxBodyBytes: 1024 });
			const response = await router.handler(
				new Request("http://localhost/post", {
					method: "POST",
					headers: { "Content-Type": "application/xml" },
					body: payload,
				}),
			);
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({
				cloned: payload,
				original: payload,
			});
		});

		it("keeps the original body when a cloned stream is cancelled", async () => {
			const payload = "<xml/>";
			const endpoint = createEndpoint(
				"/post",
				{ method: "POST", cloneRequest: true },
				async (c) => {
					await (c.body as ReadableStream).cancel();
					if (!c.request) {
						throw new Error("expected request");
					}
					return { original: await c.request.text() };
				},
			);
			const router = createRouter({ endpoint }, { maxBodyBytes: 1024 });
			const response = await router.handler(
				new Request("http://localhost/post", {
					method: "POST",
					headers: { "Content-Type": "application/xml" },
					body: payload,
				}),
			);
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({ original: payload });
		});

		it("returns 413 when the original request is read past the cap", async () => {
			const encoder = new TextEncoder();
			const endpoint = createEndpoint(
				"/post",
				{ method: "POST", cloneRequest: true },
				async (c) => {
					if (!c.request) {
						throw new Error("expected request");
					}
					return { original: await c.request.text() };
				},
			);
			const router = createRouter({ endpoint }, { maxBodyBytes: 10 });
			const response = await router.handler(
				new Request("http://localhost/post", {
					method: "POST",
					headers: { "Content-Type": "application/xml" },
					body: new ReadableStream({
						start(controller) {
							controller.enqueue(encoder.encode("small"));
							controller.enqueue(encoder.encode("x".repeat(100)));
							controller.close();
						},
					}),
					// @ts-expect-error
					duplex: "half",
				}),
			);
			expect(response.status).toBe(413);
			expect(await response.json()).toMatchObject({
				code: "PAYLOAD_TOO_LARGE",
			});
		});

		it("returns 413 when an unparsed stream is read past the cap", async () => {
			const endpoint = createEndpoint(
				"/post",
				{ method: "POST" },
				async (c) => await new Response(c.body as ReadableStream).text(),
			);
			const router = createRouter({ endpoint }, { maxBodyBytes: 10 });
			const response = await router.handler(
				new Request("http://localhost/post", {
					method: "POST",
					headers: { "Content-Type": "application/xml" },
					body: "<xml>abcdefghij</xml>",
					// @ts-expect-error
					duplex: "half",
				}),
			);
			expect(response.status).toBe(413);
			expect(await response.json()).toMatchObject({
				code: "PAYLOAD_TOO_LARGE",
			});
		});

		it("does not apply the cap when disableBody is set", async () => {
			const endpoint = createEndpoint(
				"/post",
				{
					method: "POST",
					disableBody: true,
					maxBodyBytes: 10,
				},
				async (c) => ({ hasBody: c.body !== undefined }),
			);
			const router = createRouter({ endpoint }, { maxBodyBytes: 10 });
			const response = await router.handler(
				new Request("http://localhost/post", {
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						"Content-Length": "9999",
					},
					body: "x".repeat(100),
				}),
			);
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({ hasBody: false });
		});
	});

	describe("parsers", () => {
		const parseUrlencodedRepeats: BodyParser = ({ text }) => {
			const params = new URLSearchParams(text);
			const result: Record<string, string | string[]> = {};
			for (const key of new Set(params.keys())) {
				const all = params.getAll(key);
				result[key] = all.length > 1 ? all : all[0]!;
			}
			return result;
		};

		const formRequest = (path: string, body = "a=1&a=2&b=3") =>
			new Request(`http://localhost${path}`, {
				method: "POST",
				headers: {
					"Content-Type": "application/x-www-form-urlencoded",
				},
				body,
			});

		it("lets a route override one content type without changing a sibling route", async () => {
			const token = createEndpoint(
				"/token",
				{
					method: "POST",
					parsers: {
						"application/x-www-form-urlencoded": parseUrlencodedRepeats,
					},
				},
				async (c) => c.body,
			);
			const login = createEndpoint(
				"/login",
				{ method: "POST" },
				async (c) => c.body,
			);
			const router = createRouter({ token, login });
			const tokenResponse = await router.handler(formRequest("/token"));
			const loginResponse = await router.handler(formRequest("/login"));
			expect(tokenResponse.status).toBe(200);
			expect(await tokenResponse.json()).toEqual({ a: ["1", "2"], b: "3" });
			expect(loginResponse.status).toBe(200);
			expect(await loginResponse.json()).toEqual({ a: "2", b: "3" });
		});

		it("inherits a router parser and lets the endpoint override that type", async () => {
			const inherited = createEndpoint(
				"/inherited",
				{ method: "POST" },
				async (c) => c.body,
			);
			const overridden = createEndpoint(
				"/overridden",
				{
					method: "POST",
					parsers: {
						"application/x-www-form-urlencoded": ({ text }) => ({
							raw: text,
						}),
					},
				},
				async (c) => c.body,
			);
			const router = createRouter(
				{ inherited, overridden },
				{
					parsers: {
						"application/x-www-form-urlencoded": parseUrlencodedRepeats,
					},
				},
			);
			const inheritedResponse = await router.handler(formRequest("/inherited"));
			const overriddenResponse = await router.handler(
				formRequest("/overridden"),
			);
			expect(await inheritedResponse.json()).toEqual({
				a: ["1", "2"],
				b: "3",
			});
			expect(await overriddenResponse.json()).toEqual({ raw: "a=1&a=2&b=3" });
		});

		it("replaces only the overridden type on a route", async () => {
			const endpoint = createEndpoint(
				"/post",
				{
					method: "POST",
					parsers: {
						"application/json": ({ text }) => ({ raw: text }),
					},
				},
				async (c) => c.body,
			);
			const router = createRouter({ endpoint });
			const jsonResponse = await router.handler(
				new Request("http://localhost/post", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: '{"name":"test"}',
				}),
			);
			const formResponse = await router.handler(formRequest("/post"));
			expect(await jsonResponse.json()).toEqual({ raw: '{"name":"test"}' });
			expect(await formResponse.json()).toEqual({ a: "2", b: "3" });
		});

		it("does not call a custom JSON parser when disableBody is set", async () => {
			const parser = vi.fn<BodyParser>(() => ({ parsed: true }));
			const endpoint = createEndpoint(
				"/post",
				{
					method: "POST",
					disableBody: true,
					parsers: {
						"application/json": parser,
					},
				},
				async (c) => ({ hasBody: c.body !== undefined }),
			);
			const router = createRouter({ endpoint });
			const response = await router.handler(
				new Request("http://localhost/post", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ name: "test" }),
				}),
			);
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({ hasBody: false });
			expect(parser).not.toHaveBeenCalled();
		});

		it("returns 413 over maxBodyBytes without invoking the custom parser", async () => {
			const parser = vi.fn<BodyParser>(() => ({ parsed: true }));
			const endpoint = createEndpoint(
				"/post",
				{
					method: "POST",
					parsers: {
						"application/json": parser,
					},
				},
				async (c) => c.body,
			);
			const router = createRouter({ endpoint }, { maxBodyBytes: 10 });
			const response = await router.handler(
				new Request("http://localhost/post", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ name: "abcdefghij" }),
				}),
			);
			expect(response.status).toBe(413);
			expect(await response.json()).toMatchObject({
				code: "PAYLOAD_TOO_LARGE",
			});
			expect(parser).not.toHaveBeenCalled();
		});

		it("returns 415 for a type not in allowedMediaTypes without invoking the parser", async () => {
			const parser = vi.fn<BodyParser>(() => ({ parsed: true }));
			const endpoint = createEndpoint(
				"/post",
				{
					method: "POST",
					parsers: {
						"text/plain": parser,
					},
					metadata: {
						allowedMediaTypes: ["application/json"],
					},
				},
				async (c) => c.body,
			);
			const router = createRouter({ endpoint });
			const response = await router.handler(
				new Request("http://localhost/post", {
					method: "POST",
					headers: { "Content-Type": "text/plain" },
					body: "hello",
				}),
			);
			expect(response.status).toBe(415);
			expect(parser).not.toHaveBeenCalled();
		});

		it("still returns 400 for invalid JSON with the default parser", async () => {
			const endpoint = createEndpoint(
				"/post",
				{ method: "POST" },
				async (c) => c.body,
			);
			const router = createRouter({ endpoint });
			const response = await router.handler(
				new Request("http://localhost/post", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: "{",
				}),
			);
			expect(response.status).toBe(400);
			expect(await response.json()).toMatchObject({
				code: "BAD_REQUEST",
				message: "Invalid JSON in request body",
			});
		});

		it("matches a charset in Content-Type to the bare parser key", async () => {
			const endpoint = createEndpoint(
				"/post",
				{
					method: "POST",
					parsers: {
						"application/x-www-form-urlencoded": parseUrlencodedRepeats,
					},
				},
				async (c) => c.body,
			);
			const router = createRouter({ endpoint });
			const response = await router.handler(
				new Request("http://localhost/post", {
					method: "POST",
					headers: {
						"Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
					},
					body: "a=1&a=2",
				}),
			);
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({ a: ["1", "2"] });
		});
	});
});

describe("onRequest and onResponse callbacks", () => {
	const okEndpoint = createEndpoint("/", { method: "GET" }, async () => "ok");

	it("reports an onRequest error to onError, skips the endpoint, runs onResponse, and answers empty 500", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const error = new Error("onRequest failed");
		const endpointSpy = vi.fn(async () => "ok");
		const endpoint = createEndpoint("/", { method: "GET" }, endpointSpy);
		const onError = vi.fn();
		const onResponse = vi.fn();
		const request = new Request("http://localhost");
		const router = createRouter(
			{ endpoint },
			{
				onRequest() {
					throw error;
				},
				onError,
				onResponse,
			},
		);

		const response = await router.handler(request);
		expect(response.status).toBe(500);
		expect(await response.text()).toBe("");
		expect(endpointSpy).not.toHaveBeenCalled();
		expect(onError).toHaveBeenCalledExactlyOnceWith(error, request);
		expect(onResponse).toHaveBeenCalledExactlyOnceWith(response, request);
		log.mockRestore();
	});

	it("converts an APIError thrown from onRequest to its response", async () => {
		const endpointSpy = vi.fn(async () => "ok");
		const endpoint = createEndpoint("/", { method: "GET" }, endpointSpy);
		const router = createRouter(
			{ endpoint },
			{
				onRequest() {
					throw new APIError("UNAUTHORIZED", { message: "blocked" });
				},
			},
		);

		const response = await router.handler(new Request("http://localhost"));
		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({ message: "blocked" });
		expect(endpointSpy).not.toHaveBeenCalled();
	});

	it("uses the custom Response returned by onError for an onRequest error", async () => {
		const onResponse = vi.fn();
		const router = createRouter(
			{ endpoint: okEndpoint },
			{
				onRequest() {
					throw new Error("onRequest failed");
				},
				onError: () => new Response("handled", { status: 503 }),
				onResponse,
			},
		);

		const response = await router.handler(new Request("http://localhost"));
		expect(response.status).toBe(503);
		expect(await response.text()).toBe("handled");
		expect(onResponse).toHaveBeenCalledExactlyOnceWith(
			response,
			expect.any(Request),
		);
	});

	it("rejects with an onRequest error when throwError is true", async () => {
		const error = new Error("onRequest failed");
		const onError = vi.fn();
		const onResponse = vi.fn();
		const router = createRouter(
			{ endpoint: okEndpoint },
			{
				throwError: true,
				onRequest() {
					throw error;
				},
				onError,
				onResponse,
			},
		);

		await expect(router.handler(new Request("http://localhost"))).rejects.toBe(
			error,
		);
		expect(onError).toHaveBeenCalledOnce();
		expect(onResponse).not.toHaveBeenCalled();
	});

	it("reports an onResponse Error to onError once and does not re-run onResponse", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const error = new Error("onResponse failed");
		const onError = vi.fn();
		const onResponse = vi.fn(() => {
			throw error;
		});
		const request = new Request("http://localhost");
		const router = createRouter(
			{ endpoint: okEndpoint },
			{ onResponse, onError },
		);

		const response = await router.handler(request);
		expect(response.status).toBe(500);
		expect(await response.text()).toBe("");
		expect(onError).toHaveBeenCalledExactlyOnceWith(error, request);
		expect(onResponse).toHaveBeenCalledOnce();
		log.mockRestore();
	});

	it("converts an APIError thrown from onResponse and does not re-run onResponse", async () => {
		const error = new APIError("FORBIDDEN", { message: "denied" });
		const onError = vi.fn();
		const onResponse = vi.fn(() => {
			throw error;
		});
		const request = new Request("http://localhost");
		const router = createRouter(
			{ endpoint: okEndpoint },
			{ onResponse, onError },
		);

		const response = await router.handler(request);
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ message: "denied" });
		expect(onError).toHaveBeenCalledExactlyOnceWith(error, request);
		expect(onResponse).toHaveBeenCalledOnce();
	});

	it("reports an onResponse error thrown after an endpoint error", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const endpointError = new Error("endpoint failed");
		const responseError = new APIError("SERVICE_UNAVAILABLE", {
			message: "post-process failed",
		});
		const endpoint = createEndpoint("/", { method: "GET" }, async () => {
			throw endpointError;
		});
		const onError = vi.fn();
		const onResponse = vi.fn(() => {
			throw responseError;
		});
		const request = new Request("http://localhost");
		const router = createRouter({ endpoint }, { onError, onResponse });

		const response = await router.handler(request);
		expect(response.status).toBe(503);
		expect(await response.json()).toMatchObject({
			message: "post-process failed",
		});
		expect(onError).toHaveBeenCalledTimes(2);
		expect(onError).toHaveBeenNthCalledWith(1, endpointError, request);
		expect(onError).toHaveBeenNthCalledWith(2, responseError, request);
		expect(onResponse).toHaveBeenCalledOnce();
		log.mockRestore();
	});

	it("returns an early onRequest Response without calling the endpoint or onResponse", async () => {
		const early = new Response("early", { status: 429 });
		const endpointSpy = vi.fn(async () => "ok");
		const endpoint = createEndpoint("/", { method: "GET" }, endpointSpy);
		const onResponse = vi.fn();
		const router = createRouter(
			{ endpoint },
			{ onRequest: () => early, onResponse },
		);

		const response = await router.handler(new Request("http://localhost"));
		expect(response).toBe(early);
		expect(endpointSpy).not.toHaveBeenCalled();
		expect(onResponse).not.toHaveBeenCalled();
	});

	it("calls onError exactly once for an endpoint error when throwError is true", async () => {
		const error = new Error("endpoint failed");
		const onError = vi.fn();
		const onResponse = vi.fn();
		const router = createRouter(
			{
				endpoint: createEndpoint("/", { method: "GET" }, async () => {
					throw error;
				}),
			},
			{ throwError: true, onError, onResponse },
		);

		await expect(router.handler(new Request("http://localhost"))).rejects.toBe(
			error,
		);
		expect(onError).toHaveBeenCalledOnce();
		expect(onResponse).not.toHaveBeenCalled();
	});

	it("should pass request to onRequest callback", async () => {
		const endpoint = createEndpoint(
			"/",
			{
				method: "GET",
			},
			async () => {
				return "hello world";
			},
		);

		let receivedRequest: Request | undefined;
		const router = createRouter(
			{ endpoint },
			{
				onRequest: (request) => {
					receivedRequest = request;
				},
			},
		);

		const request = new Request("http://localhost");
		await router.handler(request);
		expect(receivedRequest).toBe(request);
	});

	it("should pass response and request to onResponse callback", async () => {
		const endpoint = createEndpoint(
			"/",
			{
				method: "GET",
			},
			async () => {
				return "hello world";
			},
		);

		let receivedResponse: Response | undefined;
		let receivedRequest: Request | undefined;
		const router = createRouter(
			{ endpoint },
			{
				onResponse: (response, request) => {
					receivedResponse = response;
					receivedRequest = request;
				},
			},
		);

		const request = new Request("http://localhost");
		await router.handler(request);
		expect(receivedRequest).toBe(request);
		expect(receivedResponse).toBeInstanceOf(Response);
	});

	it("should pass request to onError callback", async () => {
		const endpoint = createEndpoint(
			"/",
			{
				method: "GET",
			},
			async () => {
				throw new Error("Test error");
			},
		);

		let receivedError: unknown;
		let receivedRequest: Request | undefined;
		const router = createRouter(
			{ endpoint },
			{
				onError: (error, request) => {
					receivedError = error;
					receivedRequest = request;
				},
			},
		);

		const request = new Request("http://localhost");
		await router.handler(request);
		expect(receivedRequest).toBe(request);
		expect(receivedError).toBeInstanceOf(Error);
		expect((receivedError as Error).message).toBe("Test error");
	});
});

describe("base path", () => {
	it("should work with base path", async () => {
		const endpoint = createEndpoint(
			"/test",
			{
				method: "GET",
			},
			async () => {
				return "hello world";
			},
		);
		const router = createRouter({ endpoint }, { basePath: "/api" });
		const response = await router.handler(
			new Request("http://localhost/api/test"),
		);
		expect(response.status).toBe(200);
		const text = await response.text();
		expect(text).toBe("hello world");
	});

	it("should work with base path with '/'", async () => {
		const endpoint = createEndpoint(
			"/test",
			{
				method: "GET",
			},
			async () => {
				return "hello world";
			},
		);
		const router = createRouter({ endpoint }, { basePath: "/" });
		const response = await router.handler(new Request("http://localhost/test"));
		expect(response.status).toBe(200);
		const text = await response.text();
		expect(text).toBe("hello world");
	});

	it("should not route a path where the base path is not a leading prefix", async () => {
		const endpoint = createEndpoint(
			"/test",
			{
				method: "GET",
			},
			async () => {
				return "hello world";
			},
		);
		const router = createRouter({ endpoint }, { basePath: "/api" });
		// The base path appears mid-path, not as a leading prefix, so it should
		// not be stripped and the request should not resolve onto "/test".
		const response = await router.handler(
			new Request("http://localhost/x/api/test"),
		);
		expect(response.status).toBe(404);
	});

	it("should not invoke a handler when the base path appears after another segment", async () => {
		let called = false;
		const endpoint = createEndpoint(
			"/test",
			{
				method: "GET",
			},
			async () => {
				called = true;
				return "hello world";
			},
		);
		const router = createRouter({ endpoint }, { basePath: "/api" });
		const response = await router.handler(
			new Request("http://localhost/foo/api/test"),
		);
		expect(response.status).toBe(404);
		expect(called).toBe(false);
	});

	it("should normalize a base path with a trailing slash", async () => {
		const endpoint = createEndpoint(
			"/test",
			{
				method: "GET",
			},
			async () => {
				return "hello world";
			},
		);
		const router = createRouter({ endpoint }, { basePath: "/api/" });
		const response = await router.handler(
			new Request("http://localhost/api/test"),
		);
		expect(response.status).toBe(200);
		expect(await response.text()).toBe("hello world");
	});

	it("should not route when the base path matches without a '/' boundary", async () => {
		let called = false;
		const endpoint = createEndpoint(
			"/test",
			{
				method: "GET",
			},
			async () => {
				called = true;
				return "hello world";
			},
		);
		const router = createRouter({ endpoint }, { basePath: "/admin" });
		// "/admin" is a leading substring of "/administrator" but not a
		// "/"-boundary prefix, so the request must not resolve onto "/test".
		const response = await router.handler(
			new Request("http://localhost/administrator/test"),
		);
		expect(response.status).toBe(404);
		expect(called).toBe(false);
	});
});

/**
 * @see https://github.com/better-auth/better-call/issues/12
 */
describe("streaming response", () => {
	it("returns a Response with a ReadableStream body unchanged from the handler", async () => {
		const encoder = new TextEncoder();
		const messages = ["Message 0\n", "Message 1\n", "Message 2\n"];
		const endpoint = createEndpoint(
			"/ai/realtime",
			{ method: "POST" },
			async () => {
				const queue = [...messages];
				const stream = new ReadableStream({
					pull(controller) {
						const next = queue.shift();
						if (next === undefined) {
							controller.close();
							return;
						}
						controller.enqueue(encoder.encode(next));
					},
				});
				return new Response(stream, {
					status: 200,
					headers: {
						"Content-Type": "application/x-ndjson",
						"Cache-Control": "no-cache",
					},
				});
			},
		);
		const router = createRouter({ endpoint });

		const res = await router.handler(
			new Request("http://localhost/ai/realtime", { method: "POST" }),
		);

		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toBe("application/x-ndjson");
		expect(res.headers.get("Cache-Control")).toBe("no-cache");

		if (!res.body) {
			throw new Error("Body is null");
		}
		const reader = res.body.getReader();
		const decoder = new TextDecoder();
		let combined = "";
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			combined += decoder.decode(value, { stream: true });
		}
		combined += decoder.decode();
		expect(combined).toBe(messages.join(""));
	});
});

describe("routerContext", () => {
	it("should not share middleware results across requests", async () => {
		const routerContext = { db: "db" };
		const auth = createMiddleware(async (c) => {
			const user = c.headers?.get("x-user");
			return user ? { user } : {};
		});
		const gates = new Map<string, () => void>();
		const endpoint = createEndpoint(
			"/me",
			{
				method: "GET",
				use: [auth],
			},
			async (c) => {
				const user = c.headers?.get("x-user");
				if (user) {
					await new Promise<void>((resolve) => gates.set(user, resolve));
				}
				const context = c.context as { db: string; user?: string };
				return {
					db: context.db,
					user: context.user ?? null,
				};
			},
		);
		const router = createRouter({ endpoint }, { routerContext });
		const request = (user?: string) =>
			router.handler(
				new Request("http://localhost/me", {
					headers: user ? { "x-user": user } : {},
				}),
			);

		const alice = request("alice");
		await vi.waitFor(() => expect(gates.has("alice")).toBe(true));
		const bob = request("bob");
		await vi.waitFor(() => expect(gates.has("bob")).toBe(true));
		gates.get("alice")!();
		gates.get("bob")!();

		expect(await (await alice).json()).toEqual({ db: "db", user: "alice" });
		expect(await (await bob).json()).toEqual({ db: "db", user: "bob" });
		expect(await (await request()).json()).toEqual({ db: "db", user: null });
		expect(routerContext).toEqual({ db: "db" });
	});
});
