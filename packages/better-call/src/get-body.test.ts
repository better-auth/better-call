import { describe, expect, it, vi } from "vitest";
import { APIError } from "./error";
import { getBody } from "./utils";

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

describe("getBody contract (no maxBodyBytes)", () => {
	it("returns undefined when request.body is null", async () => {
		const request = new Request("http://localhost/");
		expect(request.body).toBeNull();
		await expect(getBody(request)).resolves.toBeUndefined();
	});

	it("returns undefined for empty stream with no Content-Type (peek; no 415)", async () => {
		await expect(
			getBody(requestOf(streamOf()), ["application/json"]),
		).resolves.toBeUndefined();
	});

	it("returns undefined for empty stream with no Content-Type and Content-Length: 0 (peek; no 415)", async () => {
		await expect(
			getBody(requestOf(streamOf(), { "Content-Length": "0" }), [
				"application/json",
			]),
		).resolves.toBeUndefined();
	});

	it("returns 415 when bytes have no Content-Type and allowlist is set", async () => {
		await expectAPIError(
			getBody(requestOf(streamOf(encoder.encode("{}"))), ["application/json"]),
			415,
			"UNSUPPORTED_MEDIA_TYPE",
		);
	});

	it("returns 415 when Content-Type is not in allowlist", async () => {
		await expectAPIError(
			getBody(requestOf("plain", { "Content-Type": "text/plain" }), [
				"application/json",
			]),
			415,
			"UNSUPPORTED_MEDIA_TYPE",
		);
	});

	it("returns 400 Invalid JSON for empty application/json body, not undefined", async () => {
		try {
			await getBody(requestOf("", { "Content-Type": "application/json" }));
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
			getBody(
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
			getBody(requestOf("{", { "Content-Type": "application/json" })),
			400,
			"BAD_REQUEST",
		);
	});

	it("parses application/x-www-form-urlencoded with last-wins on repeated keys", async () => {
		await expect(
			getBody(
				requestOf("a=1&a=2&b=3", {
					"Content-Type": "application/x-www-form-urlencoded",
				}),
			),
		).resolves.toEqual({ a: "2", b: "3" });
	});

	it("parses allowed JSON into an object", async () => {
		await expect(
			getBody(
				requestOf(JSON.stringify({ name: "test" }), {
					"Content-Type": "application/json",
				}),
			),
		).resolves.toEqual({ name: "test" });
	});

	it("parses text/plain as text", async () => {
		await expect(
			getBody(requestOf("hello", { "Content-Type": "text/plain" })),
		).resolves.toBe("hello");
	});
});

describe("maxBodyBytes", () => {
	const jsonBytes = (value: unknown) => encoder.encode(JSON.stringify(value));

	it("keeps form last-wins after a bounded read", async () => {
		const body = "a=1&a=2&b=3";
		await expect(
			getBody(
				requestOf(body, {
					"Content-Type": "application/x-www-form-urlencoded",
				}),
				undefined,
				encoder.encode(body).byteLength,
			),
		).resolves.toEqual({ a: "2", b: "3" });
	});

	it("parses JSON under the cap into an object", async () => {
		const bytes = jsonBytes({ name: "test" });
		await expect(
			getBody(
				requestOf(bytes, { "Content-Type": "application/json" }),
				undefined,
				bytes.byteLength + 1,
			),
		).resolves.toEqual({ name: "test" });
	});

	it("allows JSON equal to the cap", async () => {
		const bytes = jsonBytes({ name: "test" });
		await expect(
			getBody(
				requestOf(bytes, { "Content-Type": "application/json" }),
				undefined,
				bytes.byteLength,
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
		const promise = getBody(
			requestOf(body, {
				"Content-Type": "application/json",
				"Content-Length": "100",
			}),
			undefined,
			10,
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
		await expect(getBody(request, undefined, 6)).rejects.toThrow(TypeError);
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
		await expect(getBody(request, undefined, 11)).rejects.toThrow(TypeError);
	});

	it("returns 413 for a digit Content-Length above MAX_SAFE_INTEGER without reading", async () => {
		const pull = vi.fn(() => {
			throw new Error("body should not be read");
		});
		const cancel = vi.fn();
		await expectAPIError(
			getBody(
				requestOf(new ReadableStream({ pull, cancel }), {
					"Content-Type": "application/json",
					"Content-Length": "9007199254740993",
				}),
				undefined,
				10,
			),
			413,
			"PAYLOAD_TOO_LARGE",
		);
		expect(pull).not.toHaveBeenCalled();
		expect(cancel).toHaveBeenCalled();
	});

	it("returns 413 when the stream exceeds the cap without Content-Length", async () => {
		await expectAPIError(
			getBody(
				requestOf(streamOf(encoder.encode('{"name":"abcdefghij"}')), {
					"Content-Type": "application/json",
				}),
				undefined,
				10,
			),
			413,
			"PAYLOAD_TOO_LARGE",
		);
	});

	it("returns 413 when Content-Length is under the cap but the stream is over", async () => {
		await expectAPIError(
			getBody(
				requestOf(streamOf(encoder.encode('{"name":"abcdefghij"}')), {
					"Content-Type": "application/json",
					"Content-Length": "5",
				}),
				undefined,
				10,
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
			getBody(
				requestOf(new ReadableStream({ pull, cancel }), {
					"Content-Type": "text/plain",
					"Content-Length": "999",
				}),
				["application/json"],
				10,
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
			getBody(
				requestOf(new ReadableStream({ pull, cancel }), {
					"Content-Type": "text/plain",
					"Content-Length": "5",
				}),
				["application/json"],
				10,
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
			getBody(request, undefined, 10),
			413,
			"PAYLOAD_TOO_LARGE",
		);
	});

	it("does not 413 an empty no-Content-Type peek that returns undefined", async () => {
		await expect(
			getBody(requestOf(streamOf()), ["application/json"], 10),
		).resolves.toBeUndefined();
	});

	it("returns the raw stream when maxBodyBytes is unset", async () => {
		const body = streamOf(encoder.encode("<xml/>"));
		await expect(
			getBody(requestOf(body, { "Content-Type": "application/xml" })),
		).resolves.toBe(body);
	});

	it("returns 413 from Content-Length over the cap for an unparsed stream type", async () => {
		const pull = vi.fn(() => {
			throw new Error("body should not be read");
		});
		const cancel = vi.fn();
		await expectAPIError(
			getBody(
				requestOf(new ReadableStream({ pull, cancel }), {
					"Content-Type": "application/xml",
					"Content-Length": "100",
				}),
				undefined,
				10,
			),
			413,
			"PAYLOAD_TOO_LARGE",
		);
		expect(pull).not.toHaveBeenCalled();
		expect(cancel).toHaveBeenCalled();
	});

	it("returns a counted stream that stays under the cap for unparsed types", async () => {
		const bytes = encoder.encode("<xml/>");
		const body = await getBody(
			requestOf(streamOf(bytes), { "Content-Type": "application/xml" }),
			undefined,
			bytes.byteLength,
		);
		expect(body).toBeInstanceOf(ReadableStream);
		expect(await new Response(body as ReadableStream).text()).toBe("<xml/>");
	});

	it("errors a counted stream with 413 when an unparsed body exceeds the cap", async () => {
		const body = await getBody(
			requestOf(streamOf(encoder.encode("<xml>abcdefghij</xml>")), {
				"Content-Type": "application/xml",
			}),
			undefined,
			10,
		);
		expect(body).toBeInstanceOf(ReadableStream);
		await expectAPIError(
			new Response(body as ReadableStream).arrayBuffer(),
			413,
			"PAYLOAD_TOO_LARGE",
		);
	});

	it("still returns 400 for empty application/json under the cap, not undefined", async () => {
		await expectAPIError(
			getBody(
				requestOf("", { "Content-Type": "application/json" }),
				undefined,
				1024,
			),
			400,
			"BAD_REQUEST",
		);
	});

	it("returns 413 with a message that states the max, not 400", async () => {
		try {
			await getBody(
				requestOf(encoder.encode("abcdefghijk"), {
					"Content-Type": "text/plain",
				}),
				undefined,
				10,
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
