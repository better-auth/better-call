import { describe, expect, it } from "vitest";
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

describe("getBody", () => {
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

	it("returns the raw stream for unparsed types", async () => {
		const body = streamOf(encoder.encode("<xml/>"));
		await expect(
			getBody(requestOf(body, { "Content-Type": "application/xml" })),
		).resolves.toBe(body);
	});
});
