import { describe, expect, it } from "vitest";
import { parseBody } from "./body";

const encoder = new TextEncoder();

const streamOf = (...chunks: Uint8Array[]) =>
	new ReadableStream({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(chunk);
			controller.close();
		},
	});

const requestOf = (
	body: BodyInit | null,
	headers?: Record<string, string>,
	method = "POST",
) =>
	new Request("http://localhost/post", {
		method,
		body,
		headers,
		// @ts-expect-error
		duplex: "half",
	});

describe("parseBody", () => {
	it("returns undefined when request.body is null", async () => {
		const request = new Request("http://localhost/");
		expect(request.body).toBeNull();
		await expect(parseBody(request)).resolves.toBeUndefined();
	});

	it("throws 400 for empty application/json body", async () => {
		await expect(
			parseBody(requestOf("", { "Content-Type": "application/json" })),
		).rejects.toMatchObject({
			statusCode: 400,
			body: {
				code: "BAD_REQUEST",
				message: "Invalid JSON in request body",
			},
		});
	});

	it("throws 400 for empty application/*+json body", async () => {
		await expect(
			parseBody(
				requestOf(streamOf(), {
					"Content-Type": "application/scim+json",
				}),
			),
		).rejects.toMatchObject({
			statusCode: 400,
			body: { code: "BAD_REQUEST" },
		});
	});

	it("throws 400 for invalid application/json", async () => {
		await expect(
			parseBody(requestOf("{", { "Content-Type": "application/json" })),
		).rejects.toMatchObject({
			statusCode: 400,
			body: { code: "BAD_REQUEST" },
		});
	});

	it("parses application/x-www-form-urlencoded with last-wins on repeated keys", async () => {
		await expect(
			parseBody(
				requestOf("a=1&a=2&b=3", {
					"Content-Type": "application/x-www-form-urlencoded",
				}),
			),
		).resolves.toEqual({ a: "2", b: "3" });
	});

	it("parses allowed JSON into an object", async () => {
		await expect(
			parseBody(
				requestOf(JSON.stringify({ name: "test" }), {
					"Content-Type": "application/json",
				}),
			),
		).resolves.toEqual({ name: "test" });
	});

	it("parses text/plain as text", async () => {
		await expect(
			parseBody(requestOf("hello", { "Content-Type": "text/plain" })),
		).resolves.toBe("hello");
	});

	it("returns the raw stream for unparsed types", async () => {
		const body = streamOf(encoder.encode("<xml/>"));
		await expect(
			parseBody(requestOf(body, { "Content-Type": "application/xml" })),
		).resolves.toBe(body);
	});

	describe("allowedMediaTypes", () => {
		it("returns undefined for empty stream with no Content-Type (peek; no 415)", async () => {
			await expect(
				parseBody(requestOf(streamOf()), {
					allowedMediaTypes: ["application/json"],
				}),
			).resolves.toBeUndefined();
		});

		it("returns undefined for empty stream with no Content-Type and Content-Length: 0 (peek; no 415)", async () => {
			await expect(
				parseBody(requestOf(streamOf(), { "Content-Length": "0" }), {
					allowedMediaTypes: ["application/json"],
				}),
			).resolves.toBeUndefined();
		});

		it("throws 415 when bytes have no Content-Type and allowlist is set", async () => {
			await expect(
				parseBody(requestOf(streamOf(encoder.encode("{}"))), {
					allowedMediaTypes: ["application/json"],
				}),
			).rejects.toMatchObject({
				statusCode: 415,
				body: { code: "UNSUPPORTED_MEDIA_TYPE" },
			});
		});

		it("throws 415 when Content-Type is not in allowlist", async () => {
			await expect(
				parseBody(requestOf("plain", { "Content-Type": "text/plain" }), {
					allowedMediaTypes: ["application/json"],
				}),
			).rejects.toMatchObject({
				statusCode: 415,
				body: { code: "UNSUPPORTED_MEDIA_TYPE" },
			});
		});
	});
});
