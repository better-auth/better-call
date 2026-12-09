import { signCookieValue, verifySignedValue } from "./crypto";
import { tryDecode } from "./utils";

export type CookiePrefixOptions = "host" | "secure";

const COOKIE_PREFIXES = {
	secure: "__Secure-",
	host: "__Host-",
} as const satisfies Record<CookiePrefixOptions, string>;

export type CookieOptions = {
	/**
	 * Domain of the cookie
	 *
	 * The Domain attribute specifies which server can receive a cookie. If specified, cookies are
	 * available on the specified server and its subdomains. If the it is not
	 * specified, the cookies are available on the server that sets it but not on
	 * its subdomains.
	 *
	 * @example
	 * `domain: "example.com"`
	 */
	domain?: string | undefined;
	/**
	 * A lifetime of a cookie. Permanent cookies are deleted after the date specified in the
	 * Expires attribute:
	 *
	 * Expires has been available for longer than Max-Age, however Max-Age is less error-prone, and
	 * takes precedence when both are set. The rationale behind this is that when you set an
	 * Expires date and time, they're relative to the client the cookie is being set on. If the
	 * server is set to a different time, this could cause errors
	 */
	expires?: Date;
	/**
	 * Forbids JavaScript from accessing the cookie, for example, through the Document.cookie
	 * property. Note that a cookie that has been created with HttpOnly will still be sent with
	 * JavaScript-initiated requests, for example, when calling XMLHttpRequest.send() or fetch().
	 * This mitigates attacks against cross-site scripting
	 */
	httpOnly?: boolean;
	/**
	 * Indicates the number of seconds until the cookie expires. A zero or negative number will
	 * expire the cookie immediately. If both Expires and Max-Age are set, Max-Age has precedence.
	 *
	 * @example 604800 - 7 days
	 */
	maxAge?: number;
	/**
	 * Indicates the path that must exist in the requested URL for the browser to send the Cookie
	 * header.
	 *
	 * @example
	 * "/docs"
	 * // -> the request paths /docs, /docs/, /docs/Web/, and /docs/Web/HTTP will all match. the request paths /, /fr/docs will not match.
	 */
	path?: string;
	/**
	 * Indicates that the cookie is sent to the server only when a request is made with the https:
	 * scheme (except on localhost), and therefore, is more resistant to man-in-the-middle attacks.
	 */
	secure?: boolean;
	/**
	 * Controls whether or not a cookie is sent with cross-site requests, providing some protection
	 * against cross-site request forgery attacks (CSRF).
	 *
	 * Strict -  Means that the browser sends the cookie only for same-site requests, that is,
	 * requests originating from the same site that set the cookie. If a request originates from a
	 * different domain or scheme (even with the same domain), no cookies with the SameSite=Strict
	 * attribute are sent.
	 *
	 * Lax - Means that the cookie is not sent on cross-site requests, such as on requests to load
	 * images or frames, but is sent when a user is navigating to the origin site from an external
	 * site (for example, when following a link). This is the default behavior if the SameSite
	 * attribute is not specified.
	 *
	 * None - Means that the browser sends the cookie with both cross-site and same-site requests.
	 * The Secure attribute must also be set when setting this value.
	 */
	sameSite?: "Strict" | "Lax" | "None" | "strict" | "lax" | "none";
	/**
	 * Indicates that the cookie should be stored using partitioned storage. Note that if this is
	 * set, the Secure directive must also be set.
	 *
	 * @see https://developer.mozilla.org/en-US/docs/Web/Privacy/Privacy_sandbox/Partitioned_cookies
	 */
	partitioned?: boolean;
	/**
	 * Cooke Prefix
	 *
	 * - secure: `__Secure-` -> `__Secure-cookie-name`
	 * - host: `__Host-` -> `__Host-cookie-name`
	 *
	 * Required Secure, Path, and Domain attributes are applied automatically.
	 */
	prefix?: CookiePrefixOptions;
};

type Cookie = {
	name: string;
	value: string;
	options: CookieOptions;
};

export const getCookieKey = (key: string, prefix?: CookiePrefixOptions) => {
	if (!prefix) return key;
	if (prefix !== "secure" && prefix !== "host") return undefined;
	return COOKIE_PREFIXES[prefix] + key;
};

/**
 * Cookie-name characters: an RFC 9110 token.
 *
 * @see https://datatracker.ietf.org/doc/html/rfc6265#section-4.1.1
 * @see https://datatracker.ietf.org/doc/html/rfc9110#section-5.6.2
 */
const COOKIE_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/** Control characters, which no cookie value may contain. */
const CONTROL_CHARACTER = /[\x00-\x1F\x7F]/;

/**
 * Removes spaces and horizontal tabs only. `String.prototype.trim()` also
 * removes characters such as NBSP and vertical tab, which would let a
 * malformed name or value pass as a valid one.
 *
 * @see https://datatracker.ietf.org/doc/html/rfc9110#section-5.6.3
 */
function trimWhitespace(str: string) {
	let start = 0;
	let end = str.length;
	while (start < end && (str[start] === " " || str[start] === "\t")) start++;
	while (end > start && (str[end - 1] === " " || str[end - 1] === "\t")) end--;
	return str.slice(start, end);
}

/**
 * Parse an HTTP Cookie header string and returning an object of all cookie
 * name-value pairs.
 *
 * A pair whose name is not a token or whose value contains a control
 * character is skipped. Surrounding double quotes are removed only when the
 * value both starts and ends with one. When a name repeats, the first valid
 * value wins, as in most server cookie parsers.
 *
 * @see https://datatracker.ietf.org/doc/html/rfc6265#section-4.2.1
 * @see https://datatracker.ietf.org/doc/html/rfc6265#section-5.4
 *
 * @param str the string representing a `Cookie` header value
 */
export function parseCookies(str: string) {
	if (typeof str !== "string") {
		throw new TypeError("argument str must be a string");
	}

	const cookies: Map<string, string> = new Map();

	for (const pair of str.split(";")) {
		const eqIdx = pair.indexOf("=");
		if (eqIdx === -1) {
			continue;
		}
		const key = trimWhitespace(pair.slice(0, eqIdx));
		if (cookies.has(key) || !COOKIE_NAME.test(key)) {
			continue;
		}
		let val = trimWhitespace(pair.slice(eqIdx + 1));
		if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) {
			val = val.slice(1, -1);
		}
		if (CONTROL_CHARACTER.test(val)) {
			continue;
		}
		cookies.set(key, tryDecode(val));
	}

	return cookies;
}

function resolveCookie(
	name: string,
	value: string,
	options: CookieOptions = {},
): Cookie {
	const resolvedName = getCookieKey(name, options.prefix) ?? name;
	const resolvedOptions = { ...options };

	const lowerName = resolvedName.toLowerCase();
	if (lowerName.startsWith("__host-")) {
		resolvedOptions.secure = true;
		resolvedOptions.path = "/";
		resolvedOptions.domain = undefined;
	} else if (lowerName.startsWith("__secure-")) {
		resolvedOptions.secure = true;
	}
	if (
		resolvedOptions.partitioned === true ||
		resolvedOptions.sameSite?.toLowerCase() === "none"
	) {
		resolvedOptions.secure = true;
	}

	return { name: resolvedName, value, options: resolvedOptions };
}

function serializeCookieValue({ name, value, options }: Cookie) {
	let cookie = `${name}=${value}`;
	if (typeof options.maxAge === "number" && options.maxAge >= 0) {
		if (options.maxAge > 34560000) {
			throw new Error(
				"Cookies Max-Age SHOULD NOT be greater than 400 days (34560000 seconds) in duration.",
			);
		}
		cookie += `; Max-Age=${Math.floor(options.maxAge)}`;
	}

	if (options.domain) {
		cookie += `; Domain=${options.domain}`;
	}

	if (options.path) {
		cookie += `; Path=${options.path}`;
	}

	if (options.expires) {
		if (options.expires.getTime() - Date.now() > 34560000_000) {
			throw new Error(
				"Cookies Expires SHOULD NOT be greater than 400 days (34560000 seconds) in the future.",
			);
		}
		cookie += `; Expires=${options.expires.toUTCString()}`;
	}

	if (options.httpOnly) {
		cookie += "; HttpOnly";
	}

	if (options.secure) {
		cookie += "; Secure";
	}

	if (options.sameSite) {
		cookie += `; SameSite=${options.sameSite.charAt(0).toUpperCase() + options.sameSite.slice(1)}`;
	}

	if (options.partitioned) {
		cookie += "; Partitioned";
	}

	return cookie;
}

export const serializeCookie = (
	key: string,
	value: string,
	opt?: CookieOptions,
) => {
	value = encodeURIComponent(value);
	return serializeCookieValue(resolveCookie(key, value, opt));
};

export const serializeSignedCookie = async (
	key: string,
	value: string,
	secret: string,
	opt?: CookieOptions,
) => {
	value = await signCookieValue(value, secret);
	return serializeCookieValue(resolveCookie(key, value, opt));
};

/**
 * Verifies a signed cookie value against one or more secrets, parsing the
 * value and its signature once and stopping at the first secret that matches.
 *
 * @param signedValue the decoded cookie value, `value.signature`, as returned
 * by `ctx.getCookie` or `parseCookies`.
 * @param secrets the secrets to try, in order. Put the current secret first.
 * @returns `null` when `signedValue` is not a well-formed signed value, `false`
 * when no secret matches, otherwise the decoded `value` and the `secretIndex`
 * of the first matching secret. When `secretIndex` is not the index of the
 * current secret, callers should sign the cookie again with the current secret.
 * @throws {TypeError} when `secrets` is an empty array.
 */
export async function verifySignedCookieValue(
	signedValue: string,
	secrets: string | readonly string[],
): Promise<{ value: string; secretIndex: number } | false | null> {
	return verifySignedValue(
		signedValue,
		typeof secrets === "string" ? [secrets] : secrets,
	);
}
