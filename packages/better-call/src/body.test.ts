import { describe, expect, it, vi } from "vitest";
import type { BodyParser } from "./body";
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

	it("allows a body equal to the cap", async () => {
		const bytes = jsonBytes({ name: "test" });
		await expect(
			parseBody(requestOf(bytes, { "Content-Type": "application/json" }), {
				maxBodyBytes: bytes.byteLength,
			}),
		).resolves.toEqual({ name: "test" });
	});

	it("does not read the body when Content-Length exceeds the cap", async () => {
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

	it("rejects a body that was already read", async () => {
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

	it("rejects a Content-Length larger than MAX_SAFE_INTEGER", async () => {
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

	it("returns 413 when the body exceeds the cap", async () => {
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

	it("returns 413 when the body exceeds the cap even if Content-Length does not", async () => {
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

	it("returns 413 before 415 when an unknown-length body with no Content-Type exceeds the cap", async () => {
		await expect(
			parseBody(requestOf(streamOf(encoder.encode("abcdefghijk"))), {
				allowedMediaTypes: ["application/json"],
				maxBodyBytes: 10,
			}),
		).rejects.toMatchObject({
			statusCode: 413,
			body: { code: "PAYLOAD_TOO_LARGE" },
		});
	});

	it("returns 413 before 415 when Content-Length exceeds the cap", async () => {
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

	it("does not cancel the body for a disallowed type under the cap", async () => {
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

	it("returns 413 from Content-Length even when there is no body", async () => {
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

	it("does not reject an empty body with no Content-Type under the cap", async () => {
		await expect(
			parseBody(requestOf(streamOf()), {
				allowedMediaTypes: ["application/json"],
				maxBodyBytes: 10,
			}),
		).resolves.toBeUndefined();
	});

	it("returns a readable stream for unparsed types under the cap", async () => {
		const bytes = encoder.encode("<xml/>");
		const body = await parseBody(
			requestOf(streamOf(bytes), { "Content-Type": "application/xml" }),
			{ maxBodyBytes: bytes.byteLength },
		);
		expect(body).toBeInstanceOf(ReadableStream);
		expect(await new Response(body as ReadableStream).text()).toBe("<xml/>");
	});

	it("ignores empty chunks when counting an unparsed body", async () => {
		const bytes = encoder.encode("<xml/>");
		const body = await parseBody(
			requestOf(streamOf(new Uint8Array(0), bytes, new Uint8Array(0)), {
				"Content-Type": "application/xml",
			}),
			{ maxBodyBytes: bytes.byteLength },
		);
		expect(await new Response(body as ReadableStream).text()).toBe("<xml/>");
	});

	it("ignores empty chunks when parsing under the cap", async () => {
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

	it("does not reuse source chunk buffers in a counted stream", async () => {
		const shared = encoder.encode("<xml/>");
		const body = await parseBody(
			requestOf(streamOf(shared), { "Content-Type": "application/xml" }),
			{ maxBodyBytes: shared.byteLength },
		);
		expect(await new Response(body as ReadableStream).text()).toBe("<xml/>");
		expect(new TextDecoder().decode(shared)).toBe("<xml/>");
	});

	it("errors an unparsed stream with 413 when it exceeds the cap", async () => {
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

	it("supports BYOB reads on a counted stream under the cap", async () => {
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

	it("supports BYOB reads smaller than a chunk", async () => {
		const bytes = encoder.encode("<xml/>");
		const body = await parseBody(
			requestOf(streamOf(bytes), { "Content-Type": "application/xml" }),
			{ maxBodyBytes: bytes.byteLength },
		);
		expect(await readByobText(body as ReadableStream<Uint8Array>, 1)).toBe(
			"<xml/>",
		);
	});

	it("copies a counted chunk a linear number of times for small BYOB reads", async () => {
		const bytes = new Uint8Array(4096);
		bytes.fill(97);
		const set = Uint8Array.prototype.set;
		let copied = 0;
		const spy = vi
			.spyOn(Uint8Array.prototype, "set")
			.mockImplementation(function (this: Uint8Array, ...args) {
				const source = args[0];
				if (ArrayBuffer.isView(source) && source.byteLength > 1) {
					copied += source.byteLength;
				}
				return set.apply(this, args as Parameters<typeof set>);
			});
		try {
			const body = await parseBody(
				requestOf(streamOf(bytes), { "Content-Type": "application/xml" }),
				{ maxBodyBytes: bytes.byteLength },
			);
			expect(await readByobText(body as ReadableStream<Uint8Array>, 1)).toBe(
				"a".repeat(bytes.byteLength),
			);
		} finally {
			spy.mockRestore();
		}
		expect(copied).toBeLessThanOrEqual(bytes.byteLength);
	});

	it("errors a BYOB read with 413 when the stream exceeds the cap", async () => {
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

	it("includes the cap in the 413 message", async () => {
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

const parseUrlencodedRepeats: BodyParser = ({ text }) => {
	const params = new URLSearchParams(text);
	const result: Record<string, string | string[]> = {};
	for (const key of new Set(params.keys())) {
		const all = params.getAll(key);
		result[key] = all.length > 1 ? all : all[0]!;
	}
	return result;
};

describe("parsers", () => {
	it("overrides one content type without replacing another", async () => {
		const parsers = {
			"application/x-www-form-urlencoded": parseUrlencodedRepeats,
		};
		await expect(
			parseBody(
				requestOf("a=1&a=2&b=3", {
					"Content-Type": "application/x-www-form-urlencoded",
				}),
				{ parsers },
			),
		).resolves.toEqual({ a: ["1", "2"], b: "3" });
		await expect(
			parseBody(
				requestOf(JSON.stringify({ name: "test" }), {
					"Content-Type": "application/json",
				}),
				{ parsers },
			),
		).resolves.toEqual({ name: "test" });
	});

	it("matches a charset parameter to the bare parser key", async () => {
		const parser = vi.fn<BodyParser>(({ text }) => ({ raw: text }));
		await expect(
			parseBody(
				requestOf('{"name":"test"}', {
					"Content-Type": "application/json; charset=utf-8",
				}),
				{ parsers: { "application/json": parser } },
			),
		).resolves.toEqual({ raw: '{"name":"test"}' });
		expect(parser).toHaveBeenCalledOnce();
		expect(parser.mock.calls[0]?.[0].contentType).toBe("application/json");
	});

	it("does not apply an application/json parser to a structured JSON suffix", async () => {
		const parser = vi.fn<BodyParser>(() => {
			throw new Error("json parser should not run for a structured suffix");
		});
		await expect(
			parseBody(
				requestOf(JSON.stringify({ name: "test" }), {
					"Content-Type": "application/scim+json",
				}),
				{ parsers: { "application/json": parser } },
			),
		).resolves.toEqual({ name: "test" });
		expect(parser).not.toHaveBeenCalled();
	});

	it("returns 400 for invalid JSON with the default parser", async () => {
		await expect(
			parseBody(requestOf("{", { "Content-Type": "application/json" }), {
				parsers: {
					"application/x-www-form-urlencoded": parseUrlencodedRepeats,
				},
			}),
		).rejects.toMatchObject({
			statusCode: 400,
			body: { code: "BAD_REQUEST" },
		});
	});

	it("returns 413 from Content-Length over the cap without invoking the parser", async () => {
		const parser = vi.fn<BodyParser>(() => ({}));
		const pull = vi.fn(() => {
			throw new Error("body should not be read");
		});
		const cancel = vi.fn();
		await expect(
			parseBody(
				requestOf(new ReadableStream({ pull, cancel }), {
					"Content-Type": "application/json",
					"Content-Length": "100",
				}),
				{
					maxBodyBytes: 10,
					parsers: { "application/json": parser },
				},
			),
		).rejects.toMatchObject({
			statusCode: 413,
			body: { code: "PAYLOAD_TOO_LARGE" },
		});
		expect(parser).not.toHaveBeenCalled();
		expect(pull).not.toHaveBeenCalled();
		expect(cancel).toHaveBeenCalled();
	});

	it("returns 413 when the stream exceeds the cap without invoking the parser", async () => {
		const parser = vi.fn<BodyParser>(() => ({}));
		await expect(
			parseBody(
				requestOf(streamOf(encoder.encode('{"name":"abcdefghij"}')), {
					"Content-Type": "application/json",
				}),
				{
					maxBodyBytes: 10,
					parsers: { "application/json": parser },
				},
			),
		).rejects.toMatchObject({
			statusCode: 413,
			body: { code: "PAYLOAD_TOO_LARGE" },
		});
		expect(parser).not.toHaveBeenCalled();
	});

	it("returns 415 for a disallowed type without invoking the parser", async () => {
		const parser = vi.fn<BodyParser>(() => ({}));
		await expect(
			parseBody(requestOf("plain", { "Content-Type": "text/plain" }), {
				allowedMediaTypes: ["application/json"],
				parsers: { "text/plain": parser },
			}),
		).rejects.toMatchObject({
			statusCode: 415,
			body: { code: "UNSUPPORTED_MEDIA_TYPE" },
		});
		expect(parser).not.toHaveBeenCalled();
	});

	it("passes UTF-8 text and bytes to the custom parser", async () => {
		const payload = '{"ok":true}';
		const parser = vi.fn<BodyParser>(({ text, bytes }) => ({
			text,
			byteLength: bytes.byteLength,
		}));
		await expect(
			parseBody(requestOf(payload, { "Content-Type": "application/json" }), {
				parsers: { "application/json": parser },
			}),
		).resolves.toEqual({
			text: payload,
			byteLength: encoder.encode(payload).byteLength,
		});
	});
});
