import type { Server } from "node:http";
import { Agent, createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import supertest from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEndpoint, createRouter } from "../../index";
import { toNodeHandler } from "./index";

describe("toNodeHandler on a plain node:http server", () => {
	const servers: Server[] = [];
	const unhandled = vi.fn();

	const listen = async (handler: ReturnType<typeof toNodeHandler>) => {
		const server = createServer(handler);
		servers.push(server);
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", resolve),
		);
		process.on("unhandledRejection", unhandled);
		return (server.address() as AddressInfo).port;
	};

	const send = (
		port: number,
		options: {
			method?: string;
			path?: string;
			headers?: Record<string, string>;
		} = {},
	) =>
		new Promise<{ status: number; body: string }>((resolve, reject) => {
			const req = httpRequest(
				{
					host: "127.0.0.1",
					port,
					path: options.path ?? "/ok",
					method: options.method ?? "GET",
					headers: options.headers,
					timeout: 2000,
				},
				(res) => {
					let body = "";
					res.setEncoding("utf8");
					res.on("data", (chunk) => {
						body += chunk;
					});
					res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
				},
			);
			req.on("timeout", () => req.destroy(new Error("no response")));
			req.on("error", reject);
			req.end();
		});

	const ok = createEndpoint("/ok", { method: "GET" }, async (ctx) => ({
		ok: true,
		url: ctx.request?.url ?? null,
	}));

	afterEach(async () => {
		process.off("unhandledRejection", unhandled);
		unhandled.mockClear();
		await Promise.all(
			servers
				.splice(0)
				.map((server) => new Promise((resolve) => server.close(resolve))),
		);
	});

	it("answers 500 and keeps serving when onRequest throws", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		let calls = 0;
		const router = createRouter(
			{ ok },
			{
				onRequest() {
					if (calls++ === 0) throw new Error("onRequest failed");
				},
			},
		);
		const port = await listen(toNodeHandler(router.handler));

		const failed = await send(port);
		expect(failed.status).toBe(500);
		expect(failed.body).toBe("");
		expect((await send(port)).status).toBe(200);
		expect(unhandled).not.toHaveBeenCalled();
		log.mockRestore();
	});

	it("answers 500 and keeps serving when onResponse throws", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		let calls = 0;
		const router = createRouter(
			{ ok },
			{
				onResponse() {
					if (calls++ === 0) throw new Error("onResponse failed");
				},
			},
		);
		const port = await listen(toNodeHandler(router.handler));

		const failed = await send(port);
		expect(failed.status).toBe(500);
		expect(failed.body).toBe("");
		expect((await send(port)).status).toBe(200);
		expect(unhandled).not.toHaveBeenCalled();
		log.mockRestore();
	});

	it("answers 500 and keeps serving when throwError rejects the router handler", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		let calls = 0;
		const endpoint = createEndpoint("/ok", { method: "GET" }, async () => {
			if (calls++ === 0) throw new Error("endpoint boom");
			return { ok: true };
		});
		const router = createRouter({ endpoint }, { throwError: true });
		const port = await listen(toNodeHandler(router.handler));

		const failed = await send(port);
		expect(failed.status).toBe(500);
		expect(failed.body).toBe("");
		expect((await send(port)).status).toBe(200);
		expect(unhandled).not.toHaveBeenCalled();
		log.mockRestore();
	});

	it("answers 400 to a malformed Host header and keeps serving", async () => {
		const port = await listen(toNodeHandler(createRouter({ ok }).handler));

		const failed = await send(port, { headers: { host: "[" } });
		expect(failed.status).toBe(400);
		expect(failed.body).toBe("");
		expect((await send(port)).status).toBe(200);
		expect(unhandled).not.toHaveBeenCalled();
	});

	it("falls back to socket encryption for an invalid X-Forwarded-Proto header and keeps serving", async () => {
		const port = await listen(toNodeHandler(createRouter({ ok }).handler));

		const res = await send(port, {
			headers: { "x-forwarded-proto": "ht tp" },
		});
		expect(res.status).toBe(200);
		expect(JSON.parse(res.body).url).toMatch(/^http:\/\//);
		expect((await send(port)).status).toBe(200);
		expect(unhandled).not.toHaveBeenCalled();
	});

	it("answers 400 to the TRACE method and keeps serving", async () => {
		const port = await listen(toNodeHandler(createRouter({ ok }).handler));

		const failed = await send(port, { method: "TRACE" });
		expect(failed.status).toBe(400);
		expect(failed.body).toBe("");
		expect((await send(port)).status).toBe(200);
		expect(unhandled).not.toHaveBeenCalled();
	});

	it("uses the first valid scheme from a multi-valued X-Forwarded-Proto header", async () => {
		const port = await listen(toNodeHandler(createRouter({ ok }).handler));

		const res = await send(port, {
			headers: { "x-forwarded-proto": "https, http" },
		});
		expect(res.status).toBe(200);
		expect(JSON.parse(res.body).url).toMatch(/^https:\/\//);
		expect((await send(port)).status).toBe(200);
		expect(unhandled).not.toHaveBeenCalled();
	});

	it("answers 413 for an oversized unfinished upload", async () => {
		const endpoint = createEndpoint(
			"/post",
			{ method: "POST" },
			async (ctx) => ctx.body,
		);
		const router = createRouter({ endpoint, ok }, { maxBodyBytes: 10 });
		const port = await listen(toNodeHandler(router.handler));

		const result = await new Promise<{ status: number; body: string }>(
			(resolve, reject) => {
				const req = httpRequest(
					{
						host: "127.0.0.1",
						port,
						path: "/post",
						method: "POST",
						headers: {
							"content-type": "application/json",
							"content-length": "100",
						},
						timeout: 2000,
					},
					(res) => {
						let body = "";
						res.setEncoding("utf8");
						res.on("data", (chunk) => {
							body += chunk;
						});
						res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
					},
				);
				req.on("timeout", () => req.destroy(new Error("no response")));
				req.on("error", reject);
				req.write("{");
			},
		);

		expect(result.status).toBe(413);
		expect(JSON.parse(result.body).code).toBe("PAYLOAD_TOO_LARGE");
		expect((await send(port)).status).toBe(200);
		expect(unhandled).not.toHaveBeenCalled();
	});

	it("closes the connection after 413 so keep-alive is not stalled", async () => {
		const endpoint = createEndpoint(
			"/post",
			{ method: "POST" },
			async (ctx) => ctx.body,
		);
		const router = createRouter({ endpoint, ok }, { maxBodyBytes: 10 });
		const port = await listen(toNodeHandler(router.handler));
		const agent = new Agent({ keepAlive: true, maxSockets: 1 });

		try {
			const result = await new Promise<{ status: number; body: string }>(
				(resolve, reject) => {
					const req = httpRequest(
						{
							host: "127.0.0.1",
							port,
							path: "/post",
							method: "POST",
							agent,
							headers: {
								"content-type": "application/json",
								"content-length": "100",
							},
							timeout: 2000,
						},
						(res) => {
							let body = "";
							res.setEncoding("utf8");
							res.on("data", (chunk) => {
								body += chunk;
							});
							res.on("end", () =>
								resolve({ status: res.statusCode ?? 0, body }),
							);
						},
					);
					req.on("timeout", () => req.destroy(new Error("no response")));
					req.on("error", reject);
					req.write("{");
				},
			);

			expect(result.status).toBe(413);

			const followUp = await new Promise<{ status: number }>(
				(resolve, reject) => {
					const req = httpRequest(
						{
							host: "127.0.0.1",
							port,
							path: "/ok",
							method: "GET",
							agent,
							timeout: 2000,
						},
						(res) => {
							res.resume();
							res.on("end", () => resolve({ status: res.statusCode ?? 0 }));
						},
					);
					req.on("timeout", () => req.destroy(new Error("no response")));
					req.on("error", reject);
					req.end();
				},
			);
			expect(followUp.status).toBe(200);
			expect(unhandled).not.toHaveBeenCalled();
		} finally {
			agent.destroy();
		}
	});

	it("closes the connection after 413 for an unparsed stream type", async () => {
		const endpoint = createEndpoint(
			"/post",
			{ method: "POST" },
			async (ctx) => {
				if (ctx.body instanceof ReadableStream) {
					return await new Response(ctx.body).text();
				}
				return ctx.body;
			},
		);
		const router = createRouter({ endpoint, ok }, { maxBodyBytes: 10 });
		const port = await listen(toNodeHandler(router.handler));
		const agent = new Agent({ keepAlive: true, maxSockets: 1 });

		try {
			const result = await new Promise<{ status: number }>(
				(resolve, reject) => {
					const req = httpRequest(
						{
							host: "127.0.0.1",
							port,
							path: "/post",
							method: "POST",
							agent,
							headers: {
								"content-type": "application/xml",
								"content-length": "100",
							},
							timeout: 2000,
						},
						(res) => {
							res.resume();
							res.on("end", () => resolve({ status: res.statusCode ?? 0 }));
						},
					);
					req.on("timeout", () => req.destroy(new Error("no response")));
					req.on("error", reject);
					req.write("<");
				},
			);

			expect(result.status).toBe(413);

			const followUp = await new Promise<{ status: number }>(
				(resolve, reject) => {
					const req = httpRequest(
						{
							host: "127.0.0.1",
							port,
							path: "/ok",
							method: "GET",
							agent,
							timeout: 2000,
						},
						(res) => {
							res.resume();
							res.on("end", () => resolve({ status: res.statusCode ?? 0 }));
						},
					);
					req.on("timeout", () => req.destroy(new Error("no response")));
					req.on("error", reject);
					req.end();
				},
			);
			expect(followUp.status).toBe(200);
			expect(unhandled).not.toHaveBeenCalled();
		} finally {
			agent.destroy();
		}
	});

	it("closes the connection after 413 when Content-Length is over the cap and Content-Type is missing", async () => {
		const endpoint = createEndpoint(
			"/post",
			{ method: "POST" },
			async (ctx) => ctx.body,
		);
		const router = createRouter({ endpoint, ok }, { maxBodyBytes: 10 });
		const port = await listen(toNodeHandler(router.handler));
		const agent = new Agent({ keepAlive: true, maxSockets: 1 });

		try {
			const result = await new Promise<{ status: number }>(
				(resolve, reject) => {
					const req = httpRequest(
						{
							host: "127.0.0.1",
							port,
							path: "/post",
							method: "POST",
							agent,
							headers: {
								"content-length": "100",
							},
							timeout: 2000,
						},
						(res) => {
							res.resume();
							res.on("end", () => resolve({ status: res.statusCode ?? 0 }));
						},
					);
					req.on("timeout", () => req.destroy(new Error("no response")));
					req.on("error", reject);
					req.write("{");
				},
			);

			expect(result.status).toBe(413);

			const followUp = await new Promise<{ status: number }>(
				(resolve, reject) => {
					const req = httpRequest(
						{
							host: "127.0.0.1",
							port,
							path: "/ok",
							method: "GET",
							agent,
							timeout: 2000,
						},
						(res) => {
							res.resume();
							res.on("end", () => resolve({ status: res.statusCode ?? 0 }));
						},
					);
					req.on("timeout", () => req.destroy(new Error("no response")));
					req.on("error", reject);
					req.end();
				},
			);
			expect(followUp.status).toBe(200);
			expect(unhandled).not.toHaveBeenCalled();
		} finally {
			agent.destroy();
		}
	});

	it("closes the connection after 413 when cloneRequest tees the body", async () => {
		const endpoint = createEndpoint(
			"/post",
			{ method: "POST", cloneRequest: true },
			async (ctx) => ctx.body,
		);
		const router = createRouter({ endpoint, ok }, { maxBodyBytes: 10 });
		const port = await listen(toNodeHandler(router.handler));
		const agent = new Agent({ keepAlive: true, maxSockets: 1 });

		try {
			const result = await new Promise<{ status: number; body: string }>(
				(resolve, reject) => {
					const req = httpRequest(
						{
							host: "127.0.0.1",
							port,
							path: "/post",
							method: "POST",
							agent,
							headers: {
								"content-type": "application/json",
								"content-length": "100",
							},
							timeout: 2000,
						},
						(res) => {
							let body = "";
							res.setEncoding("utf8");
							res.on("data", (chunk) => {
								body += chunk;
							});
							res.on("end", () =>
								resolve({ status: res.statusCode ?? 0, body }),
							);
						},
					);
					req.on("timeout", () => req.destroy(new Error("no response")));
					req.on("error", reject);
					req.write("{");
				},
			);

			expect(result.status).toBe(413);

			const followUp = await new Promise<{ status: number }>(
				(resolve, reject) => {
					const req = httpRequest(
						{
							host: "127.0.0.1",
							port,
							path: "/ok",
							method: "GET",
							agent,
							timeout: 2000,
						},
						(res) => {
							res.resume();
							res.on("end", () => resolve({ status: res.statusCode ?? 0 }));
						},
					);
					req.on("timeout", () => req.destroy(new Error("no response")));
					req.on("error", reject);
					req.end();
				},
			);
			expect(followUp.status).toBe(200);
			expect(unhandled).not.toHaveBeenCalled();
		} finally {
			agent.destroy();
		}
	});

	it("closes the connection when onError remaps a cloned 413", async () => {
		const endpoint = createEndpoint(
			"/post",
			{ method: "POST", cloneRequest: true },
			async (ctx) => ctx.body,
		);
		const router = createRouter(
			{ endpoint, ok },
			{
				maxBodyBytes: 10,
				onError: () => new Response("nope", { status: 503 }),
			},
		);
		const port = await listen(toNodeHandler(router.handler));
		const agent = new Agent({ keepAlive: true, maxSockets: 1 });

		try {
			const result = await new Promise<{ status: number }>(
				(resolve, reject) => {
					const req = httpRequest(
						{
							host: "127.0.0.1",
							port,
							path: "/post",
							method: "POST",
							agent,
							headers: {
								"content-type": "application/json",
								"content-length": "100",
							},
							timeout: 2000,
						},
						(res) => {
							res.resume();
							res.on("end", () => resolve({ status: res.statusCode ?? 0 }));
						},
					);
					req.on("timeout", () => req.destroy(new Error("no response")));
					req.on("error", reject);
					req.write("{");
				},
			);

			expect(result.status).toBe(503);

			const followUp = await new Promise<{ status: number }>(
				(resolve, reject) => {
					const req = httpRequest(
						{
							host: "127.0.0.1",
							port,
							path: "/ok",
							method: "GET",
							agent,
							timeout: 2000,
						},
						(res) => {
							res.resume();
							res.on("end", () => resolve({ status: res.statusCode ?? 0 }));
						},
					);
					req.on("timeout", () => req.destroy(new Error("no response")));
					req.on("error", reject);
					req.end();
				},
			);
			expect(followUp.status).toBe(200);
			expect(unhandled).not.toHaveBeenCalled();
		} finally {
			agent.destroy();
		}
	});

	it("closes the connection after a throwError rejection on an oversized body", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const endpoint = createEndpoint(
			"/post",
			{ method: "POST" },
			async (ctx) => ctx.body,
		);
		const router = createRouter(
			{ endpoint, ok },
			{ maxBodyBytes: 10, throwError: true },
		);
		const port = await listen(toNodeHandler(router.handler));
		const agent = new Agent({ keepAlive: true, maxSockets: 1 });

		try {
			const result = await new Promise<{ status: number }>(
				(resolve, reject) => {
					const req = httpRequest(
						{
							host: "127.0.0.1",
							port,
							path: "/post",
							method: "POST",
							agent,
							headers: {
								"content-type": "application/json",
								"content-length": "100",
							},
							timeout: 2000,
						},
						(res) => {
							res.resume();
							res.on("end", () => resolve({ status: res.statusCode ?? 0 }));
						},
					);
					req.on("timeout", () => req.destroy(new Error("no response")));
					req.on("error", reject);
					req.write("{");
				},
			);

			expect(result.status).toBe(500);

			const followUp = await new Promise<{ status: number }>(
				(resolve, reject) => {
					const req = httpRequest(
						{
							host: "127.0.0.1",
							port,
							path: "/ok",
							method: "GET",
							agent,
							timeout: 2000,
						},
						(res) => {
							res.resume();
							res.on("end", () => resolve({ status: res.statusCode ?? 0 }));
						},
					);
					req.on("timeout", () => req.destroy(new Error("no response")));
					req.on("error", reject);
					req.end();
				},
			);
			expect(followUp.status).toBe(200);
			expect(unhandled).not.toHaveBeenCalled();
		} finally {
			agent.destroy();
			log.mockRestore();
		}
	});

	it("destroys the response without ERR_HTTP_HEADERS_SENT if a failure happens after headers were sent", async () => {
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		let calls = 0;
		const port = await listen(
			toNodeHandler(async () => {
				if (calls++ === 0) {
					const response = new Response("ok");
					Object.defineProperty(response, "body", {
						value: {
							locked: false,
							getReader() {
								throw new Error("stream setup failed");
							},
						},
					});
					return response;
				}
				return new Response("ok");
			}),
		);

		await expect(send(port)).rejects.toThrow();
		expect(log).toHaveBeenCalledTimes(1);
		expect(String(log.mock.calls[0]?.[1])).not.toContain(
			"ERR_HTTP_HEADERS_SENT",
		);
		expect((await send(port)).status).toBe(200);
		expect(unhandled).not.toHaveBeenCalled();
		log.mockRestore();
	});
});

describe("toNodeHandler with next callback", () => {
	it("forwards a throwError rejection to a plain next callback without unhandledRejection", async () => {
		const error = new Error("endpoint boom");
		const endpoint = createEndpoint("/ok", { method: "GET" }, async () => {
			throw error;
		});
		const router = createRouter({ endpoint }, { throwError: true });
		const nodeHandler = toNodeHandler(router.handler);
		const unhandled = vi.fn();
		const seen = vi.fn();

		const server = createServer((req, res) => {
			void nodeHandler(req, res, (err) => {
				seen(err);
				res.writeHead(502).end("forwarded");
			});
		});
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", resolve),
		);
		process.on("unhandledRejection", unhandled);
		try {
			const port = (server.address() as AddressInfo).port;
			const response = await new Promise<{ status: number; body: string }>(
				(resolve, reject) => {
					const req = httpRequest(
						{ host: "127.0.0.1", port, path: "/ok" },
						(res) => {
							let body = "";
							res.setEncoding("utf8");
							res.on("data", (chunk) => {
								body += chunk;
							});
							res.on("end", () =>
								resolve({ status: res.statusCode ?? 0, body }),
							);
						},
					);
					req.on("error", reject);
					req.end();
				},
			);
			expect(response.status).toBe(502);
			expect(response.body).toBe("forwarded");
			expect(seen).toHaveBeenCalledExactlyOnceWith(error);
			expect(unhandled).not.toHaveBeenCalled();
		} finally {
			process.off("unhandledRejection", unhandled);
			await new Promise((resolve) => server.close(resolve));
		}
	});

	it("passes a throwError rejection to Express next()", async () => {
		const error = new Error("endpoint boom");
		const endpoint = createEndpoint("/ok", { method: "GET" }, async () => {
			throw error;
		});
		const router = createRouter({ endpoint }, { throwError: true });
		const app = express();
		app.use(toNodeHandler(router.handler));
		const seen = vi.fn();
		app.use(
			(
				received: unknown,
				_req: express.Request,
				res: express.Response,
				_next: express.NextFunction,
			) => {
				seen(received);
				res.status(503).send("from express");
			},
		);

		const response = await supertest(app).get("/ok").expect(503);
		expect(response.text).toBe("from express");
		expect(seen).toHaveBeenCalledExactlyOnceWith(error);
	});

	it("closes the connection after forwarding an oversized throwError rejection to next", async () => {
		const endpoint = createEndpoint(
			"/post",
			{ method: "POST" },
			async (ctx) => ctx.body,
		);
		const ok = createEndpoint("/ok", { method: "GET" }, async () => ({
			ok: true,
		}));
		const router = createRouter(
			{ endpoint, ok },
			{ maxBodyBytes: 10, throwError: true },
		);
		const nodeHandler = toNodeHandler(router.handler);
		const unhandled = vi.fn();
		const seen = vi.fn();

		const server = createServer((req, res) => {
			void nodeHandler(req, res, (err) => {
				seen(err);
				res.writeHead(502).end("forwarded");
			});
		});
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", resolve),
		);
		process.on("unhandledRejection", unhandled);
		const agent = new Agent({ keepAlive: true, maxSockets: 1 });
		try {
			const port = (server.address() as AddressInfo).port;
			const result = await new Promise<{ status: number; body: string }>(
				(resolve, reject) => {
					const req = httpRequest(
						{
							host: "127.0.0.1",
							port,
							path: "/post",
							method: "POST",
							agent,
							headers: {
								"content-type": "application/json",
								"content-length": "100",
							},
							timeout: 2000,
						},
						(res) => {
							let body = "";
							res.setEncoding("utf8");
							res.on("data", (chunk) => {
								body += chunk;
							});
							res.on("end", () =>
								resolve({ status: res.statusCode ?? 0, body }),
							);
						},
					);
					req.on("timeout", () => req.destroy(new Error("no response")));
					req.on("error", reject);
					req.write("{");
				},
			);
			expect(result.status).toBe(502);
			expect(result.body).toBe("forwarded");
			expect(seen).toHaveBeenCalledOnce();

			const followUp = await new Promise<{ status: number }>(
				(resolve, reject) => {
					const req = httpRequest(
						{
							host: "127.0.0.1",
							port,
							path: "/ok",
							method: "GET",
							agent,
							timeout: 2000,
						},
						(res) => {
							res.resume();
							res.on("end", () => resolve({ status: res.statusCode ?? 0 }));
						},
					);
					req.on("timeout", () => req.destroy(new Error("no response")));
					req.on("error", reject);
					req.end();
				},
			);
			expect(followUp.status).toBe(200);
			expect(unhandled).not.toHaveBeenCalled();
		} finally {
			process.off("unhandledRejection", unhandled);
			agent.destroy();
			await new Promise((resolve) => server.close(resolve));
		}
	});
});
