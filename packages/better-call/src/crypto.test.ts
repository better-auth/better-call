import { afterEach, describe, expect, it, vi } from "vitest";
import { getCryptoKey, signCookieValue, verifySignature } from "./crypto";

describe("getCryptoKey", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("imports a string secret once", async () => {
		const importKey = vi.spyOn(globalThis.crypto.subtle, "importKey");
		const secret = "string-secret-imported-once";

		const first = await signCookieValue("value", secret);
		const second = await signCookieValue("value", secret);
		const key = await getCryptoKey(secret);

		expect(importKey).toHaveBeenCalledTimes(1);
		expect(second).toBe(first);
		const signature = decodeURIComponent(first).split(".")[1]!;
		expect(await verifySignature(signature, "value", key)).toBe(true);
	});

	it("signs with each secret's own key", async () => {
		const a = await signCookieValue("value", "first-secret-for-signing");
		const b = await signCookieValue("value", "second-secret-for-signing");

		expect(a).not.toBe(b);
	});

	it("imports a buffer secret on every call", async () => {
		const importKey = vi.spyOn(globalThis.crypto.subtle, "importKey");
		const secret = new TextEncoder().encode("buffer-secret");

		await getCryptoKey(secret);
		await getCryptoKey(secret);

		expect(importKey).toHaveBeenCalledTimes(2);
	});

	it("evicts the least recently used key when the cache is full", async () => {
		for (let i = 0; i < 64; i++) {
			await getCryptoKey(`lru-secret-${i}`);
		}
		// Promote the oldest entry so the next one becomes the eviction candidate.
		await getCryptoKey("lru-secret-0");
		await getCryptoKey("lru-secret-new");

		const importKey = vi.spyOn(globalThis.crypto.subtle, "importKey");
		await getCryptoKey("lru-secret-0");
		expect(importKey).toHaveBeenCalledTimes(0);

		await getCryptoKey("lru-secret-1");
		expect(importKey).toHaveBeenCalledTimes(1);
	});

	it("keeps signing and verifying after the cache fills up", async () => {
		for (let i = 0; i < 100; i++) {
			await getCryptoKey(`rotated-secret-${i}`);
		}
		const secret = "secret-after-rotation";

		const signed = await signCookieValue("value", secret);
		const key = await getCryptoKey(secret);

		const signature = decodeURIComponent(signed).split(".")[1]!;
		expect(await verifySignature(signature, "value", key)).toBe(true);
	});

	it("does not cache a failed import", async () => {
		const secret = "secret-whose-import-fails";
		const importKey = vi
			.spyOn(globalThis.crypto.subtle, "importKey")
			.mockRejectedValueOnce(new Error("import failed"));

		await expect(getCryptoKey(secret)).rejects.toThrow("import failed");
		const key = await getCryptoKey(secret);

		expect(importKey).toHaveBeenCalledTimes(2);
		const signature = decodeURIComponent(
			await signCookieValue("value", secret),
		).split(".")[1]!;
		expect(await verifySignature(signature, "value", key)).toBe(true);
		expect(importKey).toHaveBeenCalledTimes(2);
	});

	it("imports once for concurrent calls with the same secret", async () => {
		const importKey = vi.spyOn(globalThis.crypto.subtle, "importKey");
		const secret = "secret-imported-concurrently";
		const [a, b] = await Promise.all([
			getCryptoKey(secret),
			getCryptoKey(secret),
		]);

		expect(b).toBe(a);
		expect(importKey).toHaveBeenCalledTimes(1);
	});
});
