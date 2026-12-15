import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { getRequest } from "./adapters/node/request";
import type { Endpoint } from "./endpoint";
import { createEndpoint } from "./endpoint";
import { APIError } from "./error";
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

describe("onRoute callback", () => {
	it("is called with path, method, params, and options after a successful match", async () => {
		const endpoint = createEndpoint(
			"/items/:id",
			{
				method: "POST",
				disableBody: true,
				maxBodyBytes: 32,
			},
			async () => "ok",
		);
		const onRoute = vi.fn();
		const router = createRouter({ endpoint }, { onRoute });
		const request = new Request("http://localhost/items/42", {
			method: "POST",
		});

		const response = await router.handler(request);
		expect(response.status).toBe(200);
		expect(onRoute).toHaveBeenCalledExactlyOnceWith(request, {
			path: "/items/:id",
			method: "POST",
			params: { id: "42" },
			options: endpoint.options,
		});
	});

	it("is not called on 404", async () => {
		const onRoute = vi.fn();
		const router = createRouter(
			{
				endpoint: createEndpoint("/", { method: "GET" }, async () => "ok"),
			},
			{ onRoute },
		);

		const response = await router.handler(
			new Request("http://localhost/missing"),
		);
		expect(response.status).toBe(404);
		expect(onRoute).not.toHaveBeenCalled();
	});

	it("is not called for a direct endpoint({ body }) invocation", async () => {
		const onRoute = vi.fn();
		const endpoint = createEndpoint(
			"/post",
			{
				method: "POST",
				body: z.object({ name: z.string() }),
			},
			async (c) => c.body,
		);
		createRouter({ endpoint }, { onRoute });

		const result = await endpoint({ body: { name: "direct" } });
		expect(result).toEqual({ name: "direct" });
		expect(onRoute).not.toHaveBeenCalled();
	});

	it("returns a Response without running the handler, middleware, or reading the body", async () => {
		const early = new Response("blocked", { status: 401 });
		const endpointSpy = vi.fn(async () => "ok");
		const middlewareSpy = vi.fn(async () => undefined);
		const endpoint = createEndpoint("/post", { method: "POST" }, endpointSpy);
		const middleware = createMiddleware(async () => {
			middlewareSpy();
		});
		const onResponse = vi.fn();
		const router = createRouter(
			{ endpoint },
			{
				onRoute: () => early,
				onResponse,
				routerMiddleware: [{ path: "/post", middleware }],
			},
		);
		const request = new Request("http://localhost/post", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name: "secret" }),
		});

		const response = await router.handler(request);
		expect(response).toBe(early);
		expect(request.bodyUsed).toBe(false);
		expect(endpointSpy).not.toHaveBeenCalled();
		expect(middlewareSpy).not.toHaveBeenCalled();
		expect(onResponse).toHaveBeenCalledExactlyOnceWith(early, request);
	});

	it("skips parse on a disableBody route when returning a Response", async () => {
		const endpointSpy = vi.fn(async () => "ok");
		const endpoint = createEndpoint(
			"/post",
			{
				method: "POST",
				disableBody: true,
			},
			endpointSpy,
		);
		const router = createRouter(
			{ endpoint },
			{
				onRoute: () => new Response("blocked", { status: 401 }),
			},
		);
		const request = new Request("http://localhost/post", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name: "secret" }),
		});

		const response = await router.handler(request);
		expect(response.status).toBe(401);
		expect(await response.text()).toBe("blocked");
		expect(request.bodyUsed).toBe(false);
		expect(endpointSpy).not.toHaveBeenCalled();
	});

	it("parses the body of a Request returned from onRoute", async () => {
		const endpoint = createEndpoint(
			"/post",
			{ method: "POST" },
			async (c) => c.body,
		);
		const router = createRouter(
			{ endpoint },
			{
				onRoute: () =>
					new Request("http://localhost/post", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ from: "onRoute" }),
					}),
			},
		);

		const response = await router.handler(
			new Request("http://localhost/post", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ from: "original" }),
			}),
		);
		expect(await response.json()).toEqual({ from: "onRoute" });
	});

	it("uses query values from a Request returned from onRoute", async () => {
		const endpoint = createEndpoint(
			"/search",
			{
				method: "GET",
				query: z.object({
					q: z.string(),
				}),
			},
			async (c) => c.query,
		);
		const router = createRouter(
			{ endpoint },
			{
				onRoute: (request) => {
					const url = new URL(request.url);
					url.searchParams.set("q", "rewritten");
					return new Request(url, request);
				},
			},
		);

		const response = await router.handler(
			new Request("http://localhost/search"),
		);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ q: "rewritten" });
	});

	it("passes a Request returned from onRoute to onResponse and onError", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const rewritten = new Request("http://localhost/?from=onRoute");
		const onResponse = vi.fn();
		const onError = vi.fn();
		const error = new Error("handler failed");
		const endpoint = createEndpoint("/", { method: "GET" }, async () => {
			throw error;
		});
		const router = createRouter(
			{ endpoint },
			{
				onRoute: () => rewritten,
				onResponse,
				onError,
			},
		);

		const response = await router.handler(new Request("http://localhost/"));
		expect(response.status).toBe(500);
		expect(onError).toHaveBeenCalledExactlyOnceWith(error, rewritten);
		expect(onResponse).toHaveBeenCalledExactlyOnceWith(response, rewritten);
		log.mockRestore();
	});

	it("passes undefined trailing wildcard params to onRoute", async () => {
		const onRoute = vi.fn();
		const endpoint = createEndpoint(
			"/files/*",
			{ method: "GET" },
			async () => "ok",
		);
		const router = createRouter({ endpoint }, { onRoute });

		const response = await router.handler(
			new Request("http://localhost/files"),
		);
		expect(response.status).toBe(200);
		expect(onRoute).toHaveBeenCalledExactlyOnceWith(expect.any(Request), {
			path: "/files/*",
			method: "GET",
			params: { "0": undefined },
			options: endpoint.options,
		});
	});

	it("receives the Request returned from onRequest", async () => {
		const rewritten = new Request("http://localhost/post", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ from: "onRequest" }),
		});
		const onRoute = vi.fn();
		const endpoint = createEndpoint(
			"/post",
			{ method: "POST" },
			async (c) => c.body,
		);
		const router = createRouter(
			{ endpoint },
			{
				onRequest: () => rewritten,
				onRoute,
			},
		);

		const response = await router.handler(
			new Request("http://localhost/post", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ from: "original" }),
			}),
		);
		expect(onRoute).toHaveBeenCalledExactlyOnceWith(
			rewritten,
			expect.objectContaining({
				path: "/post",
				method: "POST",
			}),
		);
		expect(await response.json()).toEqual({ from: "onRequest" });
	});

	it("converts an APIError thrown from onRoute to its response", async () => {
		const endpointSpy = vi.fn(async () => "ok");
		const endpoint = createEndpoint("/", { method: "GET" }, endpointSpy);
		const onError = vi.fn();
		const onResponse = vi.fn();
		const error = new APIError("UNAUTHORIZED", { message: "blocked" });
		const request = new Request("http://localhost");
		const router = createRouter(
			{ endpoint },
			{
				onRoute() {
					throw error;
				},
				onError,
				onResponse,
			},
		);

		const response = await router.handler(request);
		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({ message: "blocked" });
		expect(endpointSpy).not.toHaveBeenCalled();
		expect(onError).toHaveBeenCalledExactlyOnceWith(error, request);
		expect(onResponse).toHaveBeenCalledExactlyOnceWith(response, request);
	});

	it("rejects with an onRoute error when throwError is true", async () => {
		const error = new Error("onRoute failed");
		const onError = vi.fn();
		const onResponse = vi.fn();
		const router = createRouter(
			{
				endpoint: createEndpoint("/", { method: "GET" }, async () => "ok"),
			},
			{
				throwError: true,
				onRoute() {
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
});
