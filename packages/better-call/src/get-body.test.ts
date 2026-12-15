import { describe, expect, it, vi } from "vitest";
import { parseBody } from "./body";
import { APIError } from "./error";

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

async function expectAPIError(
	promise: Promise<unknown>,
	statusCode: number,
	code?: string,
) {
	await expect(promise).rejects.toSatisfy((error: unknown) => {
		expect(error).toBeInstanceOf(APIError);
		if (!(error instanceof APIError)) return false;
		expect(error.statusCode).toBe(statusCode);
		if (code) {
			expect(error.body?.code).toBe(code);
		}
		return true;
	});
}

describe("parseBody contract (no maxBodyBytes)", () => {
	it("returns undefined when request.body is null", async () => {
		const request = new Request("http://localhost/");
		expect(request.body).toBeNull();
		await expect(parseBody(request)).resolves.toBeUndefined();
	});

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

	it("returns 415 when bytes have no Content-Type and allowlist is set", async () => {
		await expectAPIError(
			parseBody(requestOf(streamOf(encoder.encode("{}"))), {
				allowedMediaTypes: ["application/json"],
			}),
			415,
			"UNSUPPORTED_MEDIA_TYPE",
		);
	});

	it("returns 415 when Content-Type is not in allowlist", async () => {
		await expectAPIError(
			parseBody(requestOf("plain", { "Content-Type": "text/plain" }), {
				allowedMediaTypes: ["application/json"],
			}),
			415,
			"UNSUPPORTED_MEDIA_TYPE",
		);
	});

	it("returns 400 Invalid JSON for empty application/json body, not undefined", async () => {
		try {
			await parseBody(requestOf("", { "Content-Type": "application/json" }));
			throw new Error("expected APIError");
		} catch (error) {
			expect(error).toBeInstanceOf(APIError);
			if (!(error instanceof APIError)) return;
			expect(error.statusCode).toBe(400);
			expect(error.body?.code).toBe("BAD_REQUEST");
			expect(error.body?.message).toBe("Invalid JSON in request body");
		}
	});

	it("returns 400 Invalid JSON for empty application/*+json body, not undefined", async () => {
		await expectAPIError(
			parseBody(
				requestOf(streamOf(), {
					"Content-Type": "application/scim+json",
				}),
			),
			400,
			"BAD_REQUEST",
		);
	});

	it("returns 400 Invalid JSON for invalid application/json", async () => {
		await expectAPIError(
			parseBody(requestOf("{", { "Content-Type": "application/json" })),
			400,
			"BAD_REQUEST",
		);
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
			parseBody(
				requestOf(bytes, { "Content-Type": "application/json" }),
				{ maxBodyBytes: bytes.byteLength + 1 },
			),
		).resolves.toEqual({ name: "test" });
	});

	it("allows JSON equal to the cap", async () => {
		const bytes = jsonBytes({ name: "test" });
		await expect(
			parseBody(
				requestOf(bytes, { "Content-Type": "application/json" }),
				{ maxBodyBytes: bytes.byteLength },
			),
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
		const promise = parseBody(
			requestOf(body, {
				"Content-Type": "application/json",
				"Content-Length": "100",
			}),
			{ maxBodyBytes: 10 },
		);
		await expectAPIError(promise, 413, "PAYLOAD_TOO_LARGE");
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
		await expectAPIError(
			parseBody(
				requestOf(new ReadableStream({ pull, cancel }), {
					"Content-Type": "application/json",
					"Content-Length": "9007199254740993",
				}),
				{ maxBodyBytes: 10 },
			),
			413,
			"PAYLOAD_TOO_LARGE",
		);
		expect(pull).not.toHaveBeenCalled();
		expect(cancel).toHaveBeenCalled();
	});

	it("returns 413 when the stream exceeds the cap without Content-Length", async () => {
		await expectAPIError(
			parseBody(
				requestOf(streamOf(encoder.encode('{"name":"abcdefghij"}')), {
					"Content-Type": "application/json",
				}),
				{ maxBodyBytes: 10 },
			),
			413,
			"PAYLOAD_TOO_LARGE",
		);
	});

	it("returns 413 when Content-Length is under the cap but the stream is over", async () => {
		await expectAPIError(
			parseBody(
				requestOf(streamOf(encoder.encode('{"name":"abcdefghij"}')), {
					"Content-Type": "application/json",
					"Content-Length": "5",
				}),
				{ maxBodyBytes: 10 },
			),
			413,
			"PAYLOAD_TOO_LARGE",
		);
	});

	it("returns 413 from Content-Length over the cap even when the type is disallowed", async () => {
		const pull = vi.fn(() => {
			throw new Error("body should not be read");
		});
		const cancel = vi.fn();
		await expectAPIError(
			parseBody(
				requestOf(new ReadableStream({ pull, cancel }), {
					"Content-Type": "text/plain",
					"Content-Length": "999",
				}),
				{ allowedMediaTypes: ["application/json"], maxBodyBytes: 10 },
			),
			413,
			"PAYLOAD_TOO_LARGE",
		);
		expect(pull).not.toHaveBeenCalled();
		expect(cancel).toHaveBeenCalled();
	});

	it("returns 415 for a disallowed Content-Type under the cap without cancelling the body", async () => {
		const pull = vi.fn(() => {
			throw new Error("body should not be read");
		});
		const cancel = vi.fn();
		await expectAPIError(
			parseBody(
				requestOf(new ReadableStream({ pull, cancel }), {
					"Content-Type": "text/plain",
					"Content-Length": "5",
				}),
				{ allowedMediaTypes: ["application/json"], maxBodyBytes: 10 },
			),
			415,
			"UNSUPPORTED_MEDIA_TYPE",
		);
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
		await expectAPIError(
			parseBody(request, { maxBodyBytes: 10 }),
			413,
			"PAYLOAD_TOO_LARGE",
		);
	});

	it("does not 413 an empty no-Content-Type peek that returns undefined", async () => {
		await expect(
			parseBody(requestOf(streamOf()), {
				allowedMediaTypes: ["application/json"],
				maxBodyBytes: 10,
			}),
		).resolves.toBeUndefined();
	});

	it("returns the raw stream when maxBodyBytes is unset", async () => {
		const body = streamOf(encoder.encode("<xml/>"));
		await expect(
			parseBody(requestOf(body, { "Content-Type": "application/xml" })),
		).resolves.toBe(body);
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

	it("errors a counted stream with 413 when an unparsed body exceeds the cap", async () => {
		const body = await parseBody(
			requestOf(streamOf(encoder.encode("<xml>abcdefghij</xml>")), {
				"Content-Type": "application/xml",
			}),
			{ maxBodyBytes: 10 },
		);
		expect(body).toBeInstanceOf(ReadableStream);
		await expectAPIError(
			new Response(body as ReadableStream).arrayBuffer(),
			413,
			"PAYLOAD_TOO_LARGE",
		);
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
		await expectAPIError(
			readByobText(body as ReadableStream<Uint8Array>),
			413,
			"PAYLOAD_TOO_LARGE",
		);
	});

	it("still returns 400 for empty application/json under the cap, not undefined", async () => {
		await expectAPIError(
			parseBody(
				requestOf("", { "Content-Type": "application/json" }),
				{ maxBodyBytes: 1024 },
			),
			400,
			"BAD_REQUEST",
		);
	});

	it("returns 413 with a message that states the max, not 400", async () => {
		try {
			await parseBody(
				requestOf(encoder.encode("abcdefghijk"), {
					"Content-Type": "text/plain",
				}),
				{ maxBodyBytes: 10 },
			);
			throw new Error("expected APIError");
		} catch (error) {
			expect(error).toBeInstanceOf(APIError);
			if (!(error instanceof APIError)) return;
			expect(error.statusCode).toBe(413);
			expect(error.body?.code).toBe("PAYLOAD_TOO_LARGE");
			expect(error.body?.message).toContain("10");
		}
	});
});
