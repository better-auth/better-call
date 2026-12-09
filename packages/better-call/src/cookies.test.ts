import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
	parseCookies,
	serializeCookie,
	verifySignedCookieValue,
} from "./cookies";
import { signCookieValue } from "./crypto";
import { createEndpoint } from "./endpoint";

describe("parseCookies", () => {
	it("should parse cookies", () => {
		const cookies = parseCookies("test=test; test2=test 2");
		expect(cookies.get("test")).toBe("test");
		expect(cookies.get("test2")).toBe("test 2");
	});

	it("should parse cookies with encoded values", () => {
		const cookies = parseCookies("test=test; test2=test%202");
		expect(cookies.get("test")).toBe("test");
		expect(cookies.get("test2")).toBe("test 2");
	});

	/**
	 * @see https://datatracker.ietf.org/doc/html/rfc6265#section-4.1.1
	 */
	it("removes double quotes only when they surround the value", () => {
		const cookies = parseCookies('quoted="abc"; unbalanced="abc; empty=""');
		expect(cookies.get("quoted")).toBe("abc");
		expect(cookies.get("unbalanced")).toBe('"abc');
		expect(cookies.get("empty")).toBe("");
	});

	/**
	 * @see https://datatracker.ietf.org/doc/html/rfc6265#section-5.4
	 */
	it("keeps the first valid value of a repeated name", () => {
		expect(parseCookies("a=1; a=2").get("a")).toBe("1");
		expect(parseCookies("a=\x01; a=2").get("a")).toBe("2");
	});

	/**
	 * @see https://datatracker.ietf.org/doc/html/rfc9110#section-5.6.2
	 */
	it("skips pairs whose name is not a token", () => {
		const cookies = parseCookies("\u00a0a=1; b c=2; =3; d=4");
		expect([...cookies.keys()]).toEqual(["d"]);
	});

	it("skips values that contain control characters", () => {
		const cookies = parseCookies("a=1\v; b=2\x00; c=3");
		expect([...cookies.keys()]).toEqual(["c"]);
	});

	/**
	 * @see https://datatracker.ietf.org/doc/html/rfc9110#section-5.6.3
	 */
	it("trims only spaces and tabs around names and values", () => {
		const cookies = parseCookies(" \ta = 1 ;b=2");
		expect(cookies.get("a")).toBe("1");
		expect(cookies.get("b")).toBe("2");
	});

	it("keeps the raw value when it cannot be percent-decoded", () => {
		expect(parseCookies("a=%E0%A4%A").get("a")).toBe("%E0%A4%A");
	});
});

describe("serializeCookie", () => {
	it.each([
		["secure", "__Secure-session=value; Secure"],
		["host", "__Host-session=value; Path=/; Secure"],
	] as const)("applies the %s prefix requirements", (prefix, expected) => {
		expect(serializeCookie("session", "value", { prefix })).toBe(expected);
	});

	it("does not mutate options when applying a prefix", () => {
		const options = {
			prefix: "host",
			secure: false,
			path: "/auth",
			domain: "example.com",
		} as const;

		expect(serializeCookie("session", "value", options)).toBe(
			"__Host-session=value; Path=/; Secure",
		);
		expect(options).toEqual({
			prefix: "host",
			secure: false,
			path: "/auth",
			domain: "example.com",
		});
	});

	it.each([
		["__Secure-session", {}, "__Secure-session=value; Secure"],
		["__secure-session", {}, "__secure-session=value; Secure"],
		["__Host-session", {}, "__Host-session=value; Path=/; Secure"],
		[
			"__HOST-session",
			{ secure: true },
			"__HOST-session=value; Path=/; Secure",
		],
		[
			"__Host-session",
			{ secure: true, path: "/", domain: "example.com" },
			"__Host-session=value; Path=/; Secure",
		],
	] as const)(
		"adds required attributes to a directly prefixed cookie %s",
		(name, options, expected) => {
			expect(serializeCookie(name, "value", options)).toBe(expected);
		},
	);

	it("adds Secure to Partitioned cookies", () => {
		expect(serializeCookie("session", "value", { partitioned: true })).toBe(
			"session=value; Secure; Partitioned",
		);
	});

	it("adds Secure to SameSite=None cookies", () => {
		expect(serializeCookie("session", "value", { sameSite: "none" })).toBe(
			"session=value; Secure; SameSite=None",
		);
	});

	it("keeps an unknown runtime prefix unprefixed", () => {
		expect(
			serializeCookie("session", "value", {
				prefix: "unknown" as "secure",
			}),
		).toBe("session=value");
	});
});

describe("get-cookies", () => {
	it("should get cookies", async () => {
		const endpoint = createEndpoint(
			"/",
			{
				method: "POST",
				body: z.object({
					cookieName: z.string(),
				}),
				requireHeaders: true,
			},
			async (c) => {
				return c.getCookie(c.body.cookieName);
			},
		);
		const response = await endpoint({
			body: {
				cookieName: "test",
			},
			headers: {
				cookie: "test=test",
			},
		});
		expect(response).toBe("test");
	});

	it("should get signed cookies", async () => {
		const secret = "test";
		const endpoint = createEndpoint(
			"/",
			{
				method: "POST",
				body: z.object({
					cookieName: z.string(),
				}),
				requireHeaders: true,
			},
			async (c) => {
				return c.getSignedCookie(c.body.cookieName, secret);
			},
		);
		const response = await endpoint({
			body: {
				cookieName: "test",
			},
			headers: {
				cookie: `test=${await signCookieValue("test", secret)}`,
			},
		});
		expect(response).toBe("test");
	});

	it("should return null if signature is invalid", async () => {
		const secret = "test";
		const endpoint = createEndpoint(
			"/",
			{
				method: "POST",
				body: z.object({
					cookieName: z.string(),
				}),
				requireHeaders: true,
			},
			async (c) => {
				return c.getSignedCookie(c.body.cookieName, secret);
			},
		);
		const response = await endpoint({
			body: {
				cookieName: "test",
			},
			headers: {
				cookie: `test=invalid_signature`,
			},
		});
		expect(response).toBe(null);
	});

	it("should return false if secret is invalid", async () => {
		const secret = "test";
		const endpoint = createEndpoint(
			"/",
			{
				method: "POST",
				body: z.object({
					cookieName: z.string(),
				}),
				requireHeaders: true,
			},
			async (c) => {
				return c.getSignedCookie(c.body.cookieName, "invalid_secret");
			},
		);
		const response = await endpoint({
			body: {
				cookieName: "test",
			},
			headers: {
				cookie: `test=${await signCookieValue("test", secret)}`,
			},
		});
		expect(response).toBe(false);
	});
});

describe("set-cookies", () => {
	it("should set cookie", async () => {
		const endpoint = createEndpoint(
			"/",
			{
				method: "POST",
			},
			async (c) => {
				c.setCookie("test", "test");
			},
		);
		const response = await endpoint({
			returnHeaders: true,
		});
		expect(response.headers.get("set-cookie")).toBe("test=test");
	});

	it("should set multiple cookies", async () => {
		const endpoint = createEndpoint(
			"/",
			{
				method: "POST",
			},
			async (c) => {
				c.setCookie("test", "test");
				c.setCookie("test2", "test2");
				c.setCookie("test3", "test3");
			},
		);
		const response = await endpoint({
			returnHeaders: true,
		});
		expect(response.headers.get("set-cookie")).toBe(
			"test=test, test2=test2, test3=test3",
		);
	});

	it("should apply options", async () => {
		const endpoint = createEndpoint(
			"/",
			{
				method: "POST",
			},
			async (c) => {
				c.setCookie("test", "test", {
					secure: true,
					httpOnly: true,
					path: "/",
				});
			},
		);
		const response = await endpoint({
			returnHeaders: true,
		});

		expect(response.headers.get("Set-Cookie")).toBe(
			"test=test; Path=/; HttpOnly; Secure",
		);
	});

	it("should apply multiple cookies with options", async () => {
		const endpoint = createEndpoint(
			"/",
			{
				method: "POST",
			},
			async (c) => {
				c.setCookie("test", "test", {
					secure: true,
					httpOnly: true,
					path: "/",
				});
				c.setCookie("test2", "test2", {
					secure: true,
					httpOnly: true,
					path: "/",
				});
			},
		);
		const response = await endpoint({
			returnHeaders: true,
		});
		expect(response.headers.get("Set-Cookie")).toBe(
			"test=test; Path=/; HttpOnly; Secure, test2=test2; Path=/; HttpOnly; Secure",
		);
	});

	it("should set signed cookie", async () => {
		const endpoint = createEndpoint(
			"/",
			{
				method: "POST",
			},
			async (c) => {
				await c.setSignedCookie("test", "test", "test");
			},
		);
		const response = await endpoint({
			returnHeaders: true,
		});
		const setCookie = response.headers.get("set-cookie");
		const signature = setCookie?.split(".")[1];
		expect(setCookie).toContain("test=test.");
		expect(signature?.length).toBeGreaterThan(10);
	});

	it("should properly sign cookies", async () => {
		const endpoint = createEndpoint(
			"/",
			{
				method: "POST",
			},
			async (c) => {
				await c.setSignedCookie("test", "test", "test");
			},
		);
		const response = await endpoint({
			returnHeaders: true,
		});
		const setCookie = response.headers.get("set-cookie");
		const endpoint2 = createEndpoint(
			"/",
			{
				method: "POST",
				requireHeaders: true,
			},
			async (c) => {
				return await c.getSignedCookie("test", "test");
			},
		);
		const response2 = await endpoint2({
			headers: {
				cookie: setCookie!,
			},
		});
		expect(response2).toBe("test");
	});
});

describe("verifySignedCookieValue", () => {
	const secrets = ["current-secret", "previous-secret", "oldest-secret"];
	const sign = async (value: string, secret: string) =>
		decodeURIComponent(await signCookieValue(value, secret));

	it.each(secrets.map((secret, index) => [index, secret] as const))(
		"returns the index of the matching secret at position %i",
		async (index, secret) => {
			const signed = await sign("session-token", secret);

			expect(await verifySignedCookieValue(signed, secrets)).toEqual({
				value: "session-token",
				secretIndex: index,
			});
		},
	);

	it("returns the first matching secret when several match", async () => {
		const signed = await sign("value", "shared-secret");

		expect(
			await verifySignedCookieValue(signed, [
				"a",
				"shared-secret",
				"shared-secret",
			]),
		).toEqual({ value: "value", secretIndex: 1 });
	});

	it("returns false when no secret matches", async () => {
		const signed = await sign("value", "unknown-secret");

		expect(await verifySignedCookieValue(signed, secrets)).toBe(false);
	});

	it("returns false for a tampered value", async () => {
		const signed = await sign("value", secrets[0]!);

		expect(
			await verifySignedCookieValue(signed.replace("value", "other"), secrets),
		).toBe(false);
	});

	it("returns false for a well-formed signature that is not valid base64", async () => {
		const signature = `${"!".repeat(43)}=`;

		expect(await verifySignedCookieValue(`value.${signature}`, secrets)).toBe(
			false,
		);
	});

	it.each([
		["an empty string", ""],
		["an unsigned value", "plain-value"],
		["a value without a dot", encodeURIComponent("no-dot")],
		["a leading dot", ".YWJjZGVmZ2hpamtsbW5vcGdyc3R1dnd4eXowMTIzNDU="],
		["a short signature", `value.${"a".repeat(7)}=`],
		["a signature without padding", `value.${"a".repeat(44)}`],
	])("returns null for %s", async (_name, value) => {
		expect(await verifySignedCookieValue(value, secrets)).toBeNull();
	});

	it("treats a string secret as a one-element array", async () => {
		const signed = await sign("value", "only-secret");

		expect(await verifySignedCookieValue(signed, "only-secret")).toEqual(
			await verifySignedCookieValue(signed, ["only-secret"]),
		);
		expect(await verifySignedCookieValue(signed, "other")).toBe(
			await verifySignedCookieValue(signed, ["other"]),
		);
	});

	it("throws a TypeError for an empty list of secrets", async () => {
		const signed = await sign("value", "secret");

		await expect(verifySignedCookieValue(signed, [])).rejects.toThrow(
			TypeError,
		);
		await expect(verifySignedCookieValue("malformed", [])).rejects.toThrow(
			"At least one secret",
		);
	});

	it("round-trips values with dots and URL-encoded characters", async () => {
		const value = "a.b.c=d; e/f?g&h %20 \u00e9";
		const signed = await sign(value, "secret");

		expect(await verifySignedCookieValue(signed, "secret")).toEqual({
			value,
			secretIndex: 0,
		});
	});

	it("does not decode the value a second time", async () => {
		const signed = await sign("a%41", "secret");

		expect(await verifySignedCookieValue(signed, "secret")).toEqual({
			value: "a%41",
			secretIndex: 0,
		});
	});

	describe("parity with ctx.getSignedCookie", () => {
		const read = createEndpoint(
			"/",
			{ method: "POST", requireHeaders: true },
			async (c) => c.getSignedCookie("test", "parity-secret"),
		);

		it.each([
			["a valid value", async () => signCookieValue("a.b c", "parity-secret")],
			["another secret", async () => signCookieValue("value", "other-secret")],
			[
				"a tampered value",
				async () =>
					(await signCookieValue("value", "parity-secret")).replace(
						"value",
						"x",
					),
			],
			["an unsigned value", async () => "plain"],
			["a short signature", async () => `value.${"a".repeat(7)}=`],
			["a leading dot", async () => `.${"a".repeat(43)}=`],
			["an undecodable escape", async () => "%E0%A4%A.abc"],
		])("matches for %s", async (_name, make) => {
			const cookieValue = await make();
			const fromContext = await read({
				headers: { cookie: `test=${cookieValue}` },
			});
			const parsed = parseCookies(`test=${cookieValue}`).get("test");
			const fromHelper = parsed
				? await verifySignedCookieValue(parsed, "parity-secret")
				: null;

			expect(
				fromHelper === false || fromHelper === null
					? fromHelper
					: fromHelper.value,
			).toBe(fromContext);
		});
	});
});
