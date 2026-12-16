import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import { createEndpoint } from "./endpoint";
import { APIError, kAPIErrorHeaderSymbol } from "./error";
import type {
	Middleware,
	MiddlewareHandler,
	MiddlewareInputContext,
	MiddlewareOptions,
} from "./middleware";
import { createMiddleware } from "./middleware";
import { createRouter } from "./router";

describe("type", () => {
	it("should preserve the middleware type", () => {
		expectTypeOf<Middleware>().not.toBeAny();

		const middleware = createMiddleware(
			{ requireHeaders: true },
			async () => undefined,
		);
		expectTypeOf(middleware).not.toBeAny();
		expectTypeOf(middleware.options).toEqualTypeOf<{
			requireHeaders: true;
		}>();
	});

	it("should infer middleware returned type", async () => {
		const middleware = createMiddleware(async (c) => {
			return {
				test: 1,
			};
		});
		const middleware2 = createMiddleware(async (c) => {
			return {
				hello: "world",
			};
		});
		createEndpoint(
			"/",
			{
				method: "POST",
				use: [middleware, middleware2],
			},
			async (c) => {
				expectTypeOf(c.context).toMatchTypeOf<{
					hello: string;
					test: number;
				}>();
			},
		);
	});

	it("should preserve the phase option", () => {
		const middleware = createMiddleware(
			{ phase: "beforeValidate" },
			async () => undefined,
		);
		expectTypeOf(middleware.options).toEqualTypeOf<{
			phase: "beforeValidate";
		}>();
		expect(middleware.options.phase).toBe("beforeValidate");
	});

	it("should accept callable middleware without runtime properties", () => {
		const middleware = (async (
			_context: MiddlewareInputContext<MiddlewareOptions>,
		) => ({ legacy: true })) satisfies MiddlewareHandler;

		createEndpoint(
			"/",
			{
				method: "GET",
				use: [middleware],
			},
			async (context) => {
				expectTypeOf(context.context).toMatchTypeOf<{
					legacy: boolean;
				}>();
			},
		);
	});
});

describe("runtime", () => {
	it("should run middleware", async () => {
		const middleware = createMiddleware(async () => {
			return {
				hello: "world",
			};
		});
		const endpoint = createEndpoint(
			"/test",
			{
				method: "POST",
				use: [middleware],
			},
			async (ctx) => {
				return ctx.context;
			},
		);
		const response = await endpoint();
		expect(response).toMatchObject({
			hello: "world",
		});
	});

	it("should read request cookies in middleware when only a request is passed", async () => {
		const middleware = createMiddleware(async (ctx) => {
			return {
				session: ctx.getCookie("session"),
			};
		});
		const endpoint = createEndpoint(
			"/test",
			{
				method: "GET",
				use: [middleware],
			},
			async (ctx) => {
				return ctx.context.session;
			},
		);
		const request = new Request("http://localhost/test", {
			headers: { cookie: "session=abc" },
		});
		expect(await endpoint({ request })).toBe("abc");
	});

	it("should run multiple middleware", async () => {
		const middleware = createMiddleware(async () => {
			return {
				hello: "world",
			};
		});
		const middleware2 = createMiddleware(async () => {
			return {
				test: 2,
			};
		});
		const endpoint = createEndpoint(
			"/test",
			{
				method: "POST",
				use: [middleware, middleware2],
			},
			async (ctx) => {
				return ctx.context;
			},
		);
		const response = await endpoint();
		expect(response).toMatchObject({
			hello: "world",
			test: 2,
		});
	});

	it("should keep every cookie set by middlewares", async () => {
		const first = createMiddleware(async (ctx) => {
			ctx.setCookie("one", "1");
			ctx.setCookie("two", "2");
		});
		const second = createMiddleware(async (ctx) => {
			ctx.setCookie("three", "3");
		});
		const endpoint = createEndpoint(
			"/test",
			{
				method: "POST",
				use: [first, second],
			},
			async (ctx) => {
				ctx.setCookie("four", "4");
			},
		);
		const response = await endpoint({
			returnHeaders: true,
		});
		expect(response.headers.getSetCookie()).toEqual([
			"one=1",
			"two=2",
			"three=3",
			"four=4",
		]);
	});

	it("should let a later middleware replace a header", async () => {
		const first = createMiddleware(async (ctx) => {
			ctx.setHeader("x-test", "first");
		});
		const second = createMiddleware(async (ctx) => {
			ctx.setHeader("x-test", "second");
		});
		const endpoint = createEndpoint(
			"/test",
			{
				method: "POST",
				use: [first, second],
			},
			async () => {},
		);
		const response = await endpoint({
			returnHeaders: true,
		});
		expect(response.headers.get("x-test")).toBe("second");
	});
});

describe("creator", () => {
	it("should use creator middlewares", async () => {
		const creator = createMiddleware.create({
			use: [
				createMiddleware(async (c) => {
					return {
						hello: "world",
					};
				}),
			],
		});

		const middleware = creator(async (c) => {
			expectTypeOf(c.context).toMatchTypeOf<{
				hello: string;
			}>();

			return c.context;
		});

		const endpoint = createEndpoint(
			"/",
			{
				use: [middleware],
				method: "GET",
			},
			async (c) => {
				return c.context;
			},
		);
		const response = await endpoint();
		expect(response).toMatchObject({
			hello: "world",
		});
	});

	it("should be able to combine with local middleware", async () => {
		const creator = createMiddleware.create({
			use: [
				createMiddleware(async () => {
					return {
						hello: "world",
					};
				}),
			],
		});
		const middleware = creator(
			{
				use: [
					createMiddleware(async () => {
						return {
							test: "payload",
						};
					}),
				],
			},
			async (c) => {
				return c.context;
			},
		);

		const endpoint = createEndpoint(
			"/path",
			{
				use: [middleware],
				method: "POST",
			},
			async (c) => {
				return c.context;
			},
		);
		const response = await endpoint();
		expect(response).toMatchObject({
			hello: "world",
			test: "payload",
		});
	});

	it("should not crash when APIError flows through nested middleware", async () => {
		const inner = createMiddleware(async () => {
			throw new APIError("FORBIDDEN", { message: "blocked" });
		});

		const outer = createMiddleware(async (ctx) => {
			return await inner(ctx);
		});

		// Should throw APIError, NOT TypeError: Cannot redefine property
		await expect(outer({})).rejects.toThrow(APIError);
	});

	it("should get header set in middleware when error is thrown", async () => {
		const middleware = createMiddleware(async (ctx) => {
			ctx.setHeader("X-Test", "test");
			throw new APIError("BAD_REQUEST");
		});

		await expect(middleware({})).rejects.toThrowError(APIError);
		await expect(
			middleware({}).catch((e: any) => {
				const headers = e[kAPIErrorHeaderSymbol] as Headers;
				expect(headers.get("X-Test")).toBe("test");
			}),
		).resolves.toBeUndefined();
	});
});

const fillUsername = createMiddleware(
	{ phase: "beforeValidate" },
	async (ctx) => {
		const body = ctx.body;
		if (body && typeof body === "object" && !Array.isArray(body)) {
			const rec = body as Record<string, unknown>;
			if (
				typeof rec.username !== "string" &&
				typeof rec.displayUsername === "string"
			) {
				rec.username = rec.displayUsername;
			}
		}
	},
);

describe("phase", () => {
	it("should see the validated body when no phase is set", async () => {
		let seen: unknown;
		const middleware = createMiddleware(async (ctx) => {
			seen = ctx.body;
		});
		const endpoint = createEndpoint(
			"/test",
			{
				method: "POST",
				body: z.object({
					name: z.string().transform((val) => `${val}-validated`),
				}),
				use: [middleware],
			},
			async (ctx) => {
				return ctx.body;
			},
		);
		const response = await endpoint({
			body: { name: "test" },
		});
		expect(seen).toEqual({ name: "test-validated" });
		expect(response).toEqual({ name: "test-validated" });
	});

	it("should run createMiddleware without phase after validation", async () => {
		let seen: unknown;
		const middleware = createMiddleware(async (ctx) => {
			seen = ctx.body;
			return { ran: true };
		});
		const endpoint = createEndpoint(
			"/test",
			{
				method: "POST",
				body: z.object({
					name: z.string().transform((val) => `${val}-validated`),
				}),
				use: [middleware],
			},
			async (ctx) => {
				return ctx.context;
			},
		);
		const response = await endpoint({
			body: { name: "test" },
		});
		expect(seen).toEqual({ name: "test-validated" });
		expect(response).toMatchObject({ ran: true });
	});

	it("should keep list order for two default middlewares", async () => {
		const order: string[] = [];
		const first = createMiddleware(async () => {
			order.push("first");
			return { first: true };
		});
		const second = createMiddleware(async () => {
			order.push("second");
			return { second: true };
		});
		const endpoint = createEndpoint(
			"/test",
			{
				method: "POST",
				use: [first, second],
			},
			async (ctx) => {
				return ctx.context;
			},
		);
		const response = await endpoint();
		expect(order).toEqual(["first", "second"]);
		expect(response).toMatchObject({
			first: true,
			second: true,
		});
	});

	it("should run a plain use function after validation", async () => {
		let seen: unknown;
		const middleware = (async (
			ctx: MiddlewareInputContext<MiddlewareOptions>,
		) => {
			seen = ctx.body;
		}) satisfies MiddlewareHandler;
		const endpoint = createEndpoint(
			"/test",
			{
				method: "POST",
				body: z.object({
					name: z.string().transform((val) => `${val}-validated`),
				}),
				use: [middleware],
			},
			async (ctx) => {
				return ctx.body;
			},
		);
		await endpoint({
			body: { name: "test" },
		});
		expect(seen).toEqual({ name: "test-validated" });
	});

	it("should run beforeValidate after parse and before Zod", async () => {
		let seenBefore: unknown;
		const before = createMiddleware(
			{ phase: "beforeValidate" },
			async (ctx) => {
				seenBefore = ctx.body;
				const body = ctx.body as Record<string, unknown>;
				if (typeof body.username !== "string") {
					body.username = body.displayUsername;
				}
			},
		);
		const endpoint = createEndpoint(
			"/sign-up",
			{
				method: "POST",
				body: z.object({
					email: z.email(),
					username: z.string().min(1),
				}),
				use: [before],
			},
			async (ctx) => {
				return ctx.body;
			},
		);
		const response = await endpoint({
			body: {
				displayUsername: "jane",
				email: "jane@example.com",
			} as any,
		});
		expect(seenBefore).toMatchObject({
			displayUsername: "jane",
			email: "jane@example.com",
			username: "jane",
		});
		expect(response).toEqual({
			email: "jane@example.com",
			username: "jane",
		});
	});

	it("should fill a required field on a direct endpoint call", async () => {
		const endpoint = createEndpoint(
			"/sign-up",
			{
				method: "POST",
				body: z.object({
					email: z.email(),
					username: z.string().min(1),
				}),
				use: [fillUsername],
			},
			async (ctx) => {
				return ctx.body;
			},
		);
		const response = await endpoint({
			body: {
				displayUsername: "jane",
				email: "jane@example.com",
			} as any,
		});
		expect(response).toEqual({
			email: "jane@example.com",
			username: "jane",
		});
	});

	it("should stop before handler and afterValidate when beforeValidate throws APIError", async () => {
		let handlerRan = false;
		let afterRan = false;
		const before = createMiddleware({ phase: "beforeValidate" }, async () => {
			throw new APIError("BAD_REQUEST", { message: "blocked" });
		});
		const after = createMiddleware(async () => {
			afterRan = true;
			return { after: true };
		});
		const endpoint = createEndpoint(
			"/sign-up",
			{
				method: "POST",
				body: z.object({
					email: z.email(),
					username: z.string().min(1),
				}),
				use: [after, before],
			},
			async () => {
				handlerRan = true;
			},
		);
		await expect(
			endpoint({
				body: {
					username: "jane",
					email: "jane@example.com",
				},
			}),
		).rejects.toThrow(APIError);
		expect(handlerRan).toBe(false);
		expect(afterRan).toBe(false);
	});

	it("should bucket mixed use by phase and preserve order within each bucket", async () => {
		const order: string[] = [];
		let seenAfter: unknown;
		const afterFirst = createMiddleware(async (ctx) => {
			order.push("after-first");
			seenAfter = ctx.body;
			return { afterFirst: true };
		});
		const beforeFirst = createMiddleware(
			{ phase: "beforeValidate" },
			async (ctx) => {
				order.push("before-first");
				const body = ctx.body as Record<string, unknown>;
				body.username = "from-first";
			},
		);
		const beforeSecond = createMiddleware(
			{ phase: "beforeValidate" },
			async (ctx) => {
				order.push("before-second");
				const body = ctx.body as Record<string, unknown>;
				body.username = `${body.username}-second`;
			},
		);
		const afterSecond = createMiddleware(async () => {
			order.push("after-second");
			return { afterSecond: true };
		});
		const endpoint = createEndpoint(
			"/sign-up",
			{
				method: "POST",
				body: z.object({
					email: z.email(),
					username: z.string().min(1),
				}),
				use: [afterFirst, beforeFirst, afterSecond, beforeSecond],
			},
			async (ctx) => {
				return {
					body: ctx.body,
					context: ctx.context,
				};
			},
		);
		const response = await endpoint({
			body: {
				email: "jane@example.com",
			} as any,
		});
		expect(order).toEqual([
			"before-first",
			"before-second",
			"after-first",
			"after-second",
		]);
		expect(seenAfter).toEqual({
			email: "jane@example.com",
			username: "from-first-second",
		});
		expect(response.body).toEqual({
			email: "jane@example.com",
			username: "from-first-second",
		});
		expect(response.context).toMatchObject({
			afterFirst: true,
			afterSecond: true,
		});
	});

	it("should not merge beforeValidate return values into ctx.context", async () => {
		const before = createMiddleware(
			{ phase: "beforeValidate" },
			async (ctx) => {
				const body = ctx.body as Record<string, unknown>;
				body.username = "jane";
				return { fromBefore: true };
			},
		);
		const after = createMiddleware(async () => {
			return { fromAfter: true };
		});
		const endpoint = createEndpoint(
			"/sign-up",
			{
				method: "POST",
				body: z.object({
					email: z.email(),
					username: z.string().min(1),
				}),
				use: [before, after],
			},
			async (ctx) => {
				return ctx.context;
			},
		);
		const response = await endpoint({
			body: {
				email: "jane@example.com",
			} as any,
		});
		expect(response).toMatchObject({
			fromAfter: true,
		});
		expect(response).not.toHaveProperty("fromBefore");
	});

	it("should run beforeValidate for HTTP JSON bodies", async () => {
		const endpoint = createEndpoint(
			"/sign-up",
			{
				method: "POST",
				body: z.object({
					email: z.email(),
					username: z.string().min(1),
				}),
				use: [fillUsername],
			},
			async (ctx) => {
				return ctx.body;
			},
		);
		const router = createRouter({
			endpoint,
		});
		const response = await router.handler(
			new Request("http://localhost/sign-up", {
				method: "POST",
				headers: {
					"content-type": "application/json",
				},
				body: JSON.stringify({
					displayUsername: "jane",
					email: "jane@example.com",
				}),
			}),
		);
		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toEqual({
			email: "jane@example.com",
			username: "jane",
		});
	});

	it("should still run beforeValidate when the body is missing", async () => {
		let ran = false;
		let seen: unknown;
		const before = createMiddleware(
			{ phase: "beforeValidate" },
			async (ctx) => {
				ran = true;
				seen = ctx.body;
			},
		);
		const endpoint = createEndpoint(
			"/test",
			{
				method: "POST",
				use: [before],
			},
			async () => {
				return { ok: true };
			},
		);
		await expect(endpoint()).resolves.toEqual({ ok: true });
		expect(ran).toBe(true);
		expect(seen).toBeUndefined();
	});
});
