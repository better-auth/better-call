import { describe, expect, it, vi } from "vitest";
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

async function readByobText(
	stream: ReadableStream<Uint8Array>,
	bufferSize = 16,
) {
	const reader = stream.getReader({ mode: "byob" });
	const chunks: Uint8Array[] = [];
	for (;;) {
		const result = await reader.read(new Uint8Array(bufferSize));
		if (result.done) {
			break;
		}
		chunks.push(result.value.slice());
	}
	let total = 0;
	for (const chunk of chunks) {
		total += chunk.byteLength;
	}
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return new TextDecoder().decode(out);
}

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

describe("maxBodyBytes", () => {
	const jsonBytes = (value: unknown) => encoder.encode(JSON.stringify(value));

	it("keeps form last-wins after a bounded read", async () => {
		const body = "a=1&a=2&b=3";
		await expect(
			parseBody(
				requestOf(body, {
					"Content-Type": "application/x-www-form-urlencoded",
				}),
				{ maxBodyBytes: encoder.encode(body).byteLength },
			),
		).resolves.toEqual({ a: "2", b: "3" });
	});

	it("parses JSON under the cap into an object", async () => {
		const bytes = jsonBytes({ name: "test" });
		await expect(
			parseBody(requestOf(bytes, { "Content-Type": "application/json" }), {
				maxBodyBytes: bytes.byteLength + 1,
			}),
		).resolves.toEqual({ name: "test" });
	});

	it("allows JSON equal to the cap", async () => {
		const bytes = jsonBytes({ name: "test" });
		await expect(
			parseBody(requestOf(bytes, { "Content-Type": "application/json" }), {
				maxBodyBytes: bytes.byteLength,
			}),
		).resolves.toEqual({ name: "test" });
	});

	it("returns 413 from Content-Length over the cap without reading the body", async () => {
		const pull = vi.fn(() => {
			throw new Error("body should not be read");
		});
		const cancel = vi.fn();
		const body = new ReadableStream({
			pull,
			cancel,
		});
		await expect(
			parseBody(
				requestOf(body, {
					"Content-Type": "application/json",
					"Content-Length": "100",
				}),
				{ maxBodyBytes: 10 },
			),
		).rejects.toMatchObject({
			statusCode: 413,
			body: { code: "PAYLOAD_TOO_LARGE" },
		});
		expect(pull).not.toHaveBeenCalled();
		expect(cancel).toHaveBeenCalled();
	});

	it("rejects a disturbed unparsed stream instead of wrapping leftover bytes under the cap", async () => {
		const request = requestOf(
			streamOf(
				encoder.encode("                    "),
				encoder.encode("<xml/>"),
			),
			{ "Content-Type": "application/xml" },
		);
		const reader = request.body!.getReader();
		await reader.read();
		reader.releaseLock();
		expect(request.bodyUsed).toBe(true);
		await expect(parseBody(request, { maxBodyBytes: 6 })).rejects.toThrow(
			TypeError,
		);
	});

	it("rejects a disturbed body instead of parsing leftover bytes under the cap", async () => {
		const request = requestOf(
			streamOf(
				encoder.encode("                    "),
				encoder.encode('{"ok":true}'),
			),
			{ "Content-Type": "application/json" },
		);
		const reader = request.body!.getReader();
		await reader.read();
		reader.releaseLock();
		expect(request.bodyUsed).toBe(true);
		await expect(parseBody(request, { maxBodyBytes: 11 })).rejects.toThrow(
			TypeError,
		);
	});

	it("returns 413 for a digit Content-Length above MAX_SAFE_INTEGER without reading", async () => {
		const pull = vi.fn(() => {
			throw new Error("body should not be read");
		});
		const cancel = vi.fn();
		await expect(
			parseBody(
				requestOf(new ReadableStream({ pull, cancel }), {
					"Content-Type": "application/json",
					"Content-Length": "9007199254740993",
				}),
				{ maxBodyBytes: 10 },
			),
		).rejects.toMatchObject({
			statusCode: 413,
			body: { code: "PAYLOAD_TOO_LARGE" },
		});
		expect(pull).not.toHaveBeenCalled();
		expect(cancel).toHaveBeenCalled();
	});

	it("returns 413 when the stream exceeds the cap without Content-Length", async () => {
		await expect(
			parseBody(
				requestOf(streamOf(encoder.encode('{"name":"abcdefghij"}')), {
					"Content-Type": "application/json",
				}),
				{ maxBodyBytes: 10 },
			),
		).rejects.toMatchObject({
			statusCode: 413,
			body: { code: "PAYLOAD_TOO_LARGE" },
		});
	});

	it("returns 413 when Content-Length is under the cap but the stream is over", async () => {
		await expect(
			parseBody(
				requestOf(streamOf(encoder.encode('{"name":"abcdefghij"}')), {
					"Content-Type": "application/json",
					"Content-Length": "5",
				}),
				{ maxBodyBytes: 10 },
			),
		).rejects.toMatchObject({
			statusCode: 413,
			body: { code: "PAYLOAD_TOO_LARGE" },
		});
	});

	it("returns 413 from Content-Length over the cap even when the type is disallowed", async () => {
		const pull = vi.fn(() => {
			throw new Error("body should not be read");
		});
		const cancel = vi.fn();
		await expect(
			parseBody(
				requestOf(new ReadableStream({ pull, cancel }), {
					"Content-Type": "text/plain",
					"Content-Length": "999",
				}),
				{ allowedMediaTypes: ["application/json"], maxBodyBytes: 10 },
			),
		).rejects.toMatchObject({
			statusCode: 413,
			body: { code: "PAYLOAD_TOO_LARGE" },
		});
		expect(pull).not.toHaveBeenCalled();
		expect(cancel).toHaveBeenCalled();
	});

	it("returns 415 for a disallowed Content-Type under the cap without cancelling the body", async () => {
		const pull = vi.fn(() => {
			throw new Error("body should not be read");
		});
		const cancel = vi.fn();
		await expect(
			parseBody(
				requestOf(new ReadableStream({ pull, cancel }), {
					"Content-Type": "text/plain",
					"Content-Length": "5",
				}),
				{ allowedMediaTypes: ["application/json"], maxBodyBytes: 10 },
			),
		).rejects.toMatchObject({
			statusCode: 415,
			body: { code: "UNSUPPORTED_MEDIA_TYPE" },
		});
		expect(cancel).not.toHaveBeenCalled();
	});

	it("returns 413 from Content-Length over the cap when there is no body stream", async () => {
		const request = new Request("http://localhost/post", {
			method: "POST",
			headers: {
				"Content-Length": "999",
			},
		});
		expect(request.body).toBeNull();
		await expect(
			parseBody(request, { maxBodyBytes: 10 }),
		).rejects.toMatchObject({
			statusCode: 413,
			body: { code: "PAYLOAD_TOO_LARGE" },
		});
	});

	it("does not 413 an empty no-Content-Type peek that returns undefined", async () => {
		await expect(
			parseBody(requestOf(streamOf()), {
				allowedMediaTypes: ["application/json"],
				maxBodyBytes: 10,
			}),
		).resolves.toBeUndefined();
	});

	it("returns a counted stream that stays under the cap for unparsed types", async () => {
		const bytes = encoder.encode("<xml/>");
		const body = await parseBody(
			requestOf(streamOf(bytes), { "Content-Type": "application/xml" }),
			{ maxBodyBytes: bytes.byteLength },
		);
		expect(body).toBeInstanceOf(ReadableStream);
		expect(await new Response(body as ReadableStream).text()).toBe("<xml/>");
	});

	it("skips empty chunks under the cap for unparsed types", async () => {
		const bytes = encoder.encode("<xml/>");
		const body = await parseBody(
			requestOf(streamOf(new Uint8Array(0), bytes, new Uint8Array(0)), {
				"Content-Type": "application/xml",
			}),
			{ maxBodyBytes: bytes.byteLength },
		);
		expect(await new Response(body as ReadableStream).text()).toBe("<xml/>");
	});

	it("parses JSON under the cap when the stream emits empty chunks", async () => {
		const bytes = encoder.encode('{"ok":true}');
		await expect(
			parseBody(
				requestOf(streamOf(new Uint8Array(0), bytes, new Uint8Array(0)), {
					"Content-Type": "application/json",
				}),
				{ maxBodyBytes: bytes.byteLength },
			),
		).resolves.toEqual({ ok: true });
	});

	it("does not detach source chunk buffers when enqueueing a counted stream", async () => {
		const shared = encoder.encode("<xml/>");
		const body = await parseBody(
			requestOf(streamOf(shared), { "Content-Type": "application/xml" }),
			{ maxBodyBytes: shared.byteLength },
		);
		expect(await new Response(body as ReadableStream).text()).toBe("<xml/>");
		expect(new TextDecoder().decode(shared)).toBe("<xml/>");
	});

	it("errors a counted stream with 413 when an unparsed body exceeds the cap", async () => {
		const body = await parseBody(
			requestOf(streamOf(encoder.encode("<xml>abcdefghij</xml>")), {
				"Content-Type": "application/xml",
			}),
			{ maxBodyBytes: 10 },
		);
		expect(body).toBeInstanceOf(ReadableStream);
		await expect(
			new Response(body as ReadableStream).arrayBuffer(),
		).rejects.toMatchObject({
			statusCode: 413,
			body: { code: "PAYLOAD_TOO_LARGE" },
		});
	});

	it("returns a counted byte stream that supports BYOB reads under the cap", async () => {
		const bytes = encoder.encode("<xml/>");
		const body = await parseBody(
			requestOf(streamOf(bytes), { "Content-Type": "application/xml" }),
			{ maxBodyBytes: bytes.byteLength },
		);
		expect(body).toBeInstanceOf(ReadableStream);
		expect(await readByobText(body as ReadableStream<Uint8Array>)).toBe(
			"<xml/>",
		);
	});

	it("returns a counted byte stream that supports 1-byte BYOB reads under the cap", async () => {
		const bytes = encoder.encode("<xml/>");
		const body = await parseBody(
			requestOf(streamOf(bytes), { "Content-Type": "application/xml" }),
			{ maxBodyBytes: bytes.byteLength },
		);
		expect(await readByobText(body as ReadableStream<Uint8Array>, 1)).toBe(
			"<xml/>",
		);
	});

	it("errors a counted byte stream with 413 on a BYOB read over the cap", async () => {
		const body = await parseBody(
			requestOf(streamOf(encoder.encode("<xml>abcdefghij</xml>")), {
				"Content-Type": "application/xml",
			}),
			{ maxBodyBytes: 10 },
		);
		expect(body).toBeInstanceOf(ReadableStream);
		await expect(
			readByobText(body as ReadableStream<Uint8Array>),
		).rejects.toMatchObject({
			statusCode: 413,
			body: { code: "PAYLOAD_TOO_LARGE" },
		});
	});

	it("still returns 400 for empty application/json under the cap, not undefined", async () => {
		await expect(
			parseBody(requestOf("", { "Content-Type": "application/json" }), {
				maxBodyBytes: 1024,
			}),
		).rejects.toMatchObject({
			statusCode: 400,
			body: { code: "BAD_REQUEST" },
		});
	});

	it("returns 413 with a message that states the max, not 400", async () => {
		await expect(
			parseBody(
				requestOf(encoder.encode("abcdefghijk"), {
					"Content-Type": "text/plain",
				}),
				{ maxBodyBytes: 10 },
			),
		).rejects.toMatchObject({
			statusCode: 413,
			body: {
				code: "PAYLOAD_TOO_LARGE",
				message: expect.stringContaining("10"),
			},
		});
	});
});
