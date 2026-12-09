import { afterEach, describe, expect, it, vi } from "vitest";
import { signCookieValue, verifySignedValue } from "./crypto";

const sign = (value: string, secret: string | BufferSource) =>
	signCookieValue(value, secret);

const verify = async (signed: string, secret: string) =>
	verifySignedValue(decodeURIComponent(signed), [secret]);

describe("imported key cache", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("imports a string secret once", async () => {
		const importKey = vi.spyOn(globalThis.crypto.subtle, "importKey");
		const secret = "string-secret-imported-once";

		const first = await sign("value", secret);
		const second = await sign("value", secret);

		expect(second).toBe(first);
		expect(await verify(first, secret)).toEqual({
			value: "value",
			secretIndex: 0,
		});
		expect(importKey).toHaveBeenCalledTimes(1);
	});

	it("signs with each secret's own key", async () => {
		const a = await sign("value", "first-secret-for-signing");
		const b = await sign("value", "second-secret-for-signing");

		expect(a).not.toBe(b);
	});

	it("imports a buffer secret on every call", async () => {
		const importKey = vi.spyOn(globalThis.crypto.subtle, "importKey");
		const secret = new TextEncoder().encode("buffer-secret");

		await sign("value", secret);
		await sign("value", secret);

		expect(importKey).toHaveBeenCalledTimes(2);
	});

	it("evicts the least recently used key when the cache is full", async () => {
		for (let i = 0; i < 64; i++) {
			await sign("value", `lru-secret-${i}`);
		}
		// Promote the oldest entry so the next one becomes the eviction candidate.
		await sign("value", "lru-secret-0");
		await sign("value", "lru-secret-new");

		const importKey = vi.spyOn(globalThis.crypto.subtle, "importKey");
		await sign("value", "lru-secret-0");
		expect(importKey).toHaveBeenCalledTimes(0);

		await sign("value", "lru-secret-1");
		expect(importKey).toHaveBeenCalledTimes(1);
	});

	it("keeps signing and verifying after the cache fills up", async () => {
		for (let i = 0; i < 100; i++) {
			await sign("value", `rotated-secret-${i}`);
		}
		const secret = "secret-after-rotation";

		const signed = await sign("value", secret);

		expect(await verify(signed, secret)).toEqual({
			value: "value",
			secretIndex: 0,
		});
	});

	it("does not cache a failed import", async () => {
		const secret = "secret-whose-import-fails";
		const importKey = vi
			.spyOn(globalThis.crypto.subtle, "importKey")
			.mockRejectedValueOnce(new Error("import failed"));

		await expect(sign("value", secret)).rejects.toThrow("import failed");
		const signed = await sign("value", secret);

		expect(await verify(signed, secret)).toEqual({
			value: "value",
			secretIndex: 0,
		});
		expect(importKey).toHaveBeenCalledTimes(2);
	});

	it("imports once for concurrent calls with the same secret", async () => {
		const importKey = vi.spyOn(globalThis.crypto.subtle, "importKey");
		const secret = "secret-imported-concurrently";

		const [a, b] = await Promise.all([
			sign("value", secret),
			sign("value", secret),
		]);

		expect(b).toBe(a);
		expect(importKey).toHaveBeenCalledTimes(1);
	});

	it("imports each secret once when verifying against several", async () => {
		const secrets = ["verify-current", "verify-previous"];
		const signed = decodeURIComponent(await sign("value", secrets[1]!));
		const importKey = vi.spyOn(globalThis.crypto.subtle, "importKey");

		expect(await verifySignedValue(signed, secrets)).toEqual({
			value: "value",
			secretIndex: 1,
		});
		expect(await verifySignedValue(signed, secrets)).toEqual({
			value: "value",
			secretIndex: 1,
		});
		expect(importKey).toHaveBeenCalledTimes(1);
	});
});
