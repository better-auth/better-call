import { getWebcryptoSubtle } from "@better-auth/utils";

const algorithm = { name: "HMAC", hash: "SHA-256" };

const importKey = (secret: BufferSource) =>
	getWebcryptoSubtle().importKey("raw", secret, algorithm, false, [
		"sign",
		"verify",
	]);

/**
 * Keys imported from string secrets. Signing or verifying a cookie used to
 * import the same secret every time. The cache holds the import promise, so
 * concurrent calls for the same secret share one import. The least recently
 * used key is evicted once the cache is full, so rotated secrets don't pile
 * up, and a failed import is removed so the next call retries. Buffer secrets
 * are not cached because the caller can change their contents.
 */
const keyCache = new Map<string, Promise<CryptoKey>>();
const KEY_CACHE_LIMIT = 64;

const getCryptoKey = async (secret: string | BufferSource) => {
	if (typeof secret !== "string") {
		return await importKey(secret);
	}
	const cached = keyCache.get(secret);
	if (cached) {
		// Map iterates in insertion order, so re-inserting makes this entry the newest.
		keyCache.delete(secret);
		keyCache.set(secret, cached);
		return await cached;
	}
	const pending = importKey(new TextEncoder().encode(secret));
	keyCache.set(secret, pending);
	if (keyCache.size > KEY_CACHE_LIMIT) {
		keyCache.delete(keyCache.keys().next().value!);
	}
	pending.catch(() => {
		if (keyCache.get(secret) === pending) {
			keyCache.delete(secret);
		}
	});
	return await pending;
};

/**
 * Decodes a base64 signature, or returns `null` when it is not valid base64.
 */
const decodeSignature = (
	base64Signature: string,
): Uint8Array<ArrayBuffer> | null => {
	try {
		const signatureBinStr = atob(base64Signature);
		const signature = new Uint8Array(signatureBinStr.length);
		for (let i = 0, len = signatureBinStr.length; i < len; i++) {
			signature[i] = signatureBinStr.charCodeAt(i);
		}
		return signature;
	} catch {
		return null;
	}
};

const makeSignature = async (
	value: string,
	secret: string | BufferSource,
): Promise<string> => {
	const key = await getCryptoKey(secret);
	const signature = await getWebcryptoSubtle().sign(
		algorithm.name,
		key,
		new TextEncoder().encode(value),
	);
	// the returned base64 encoded signature will always be 44 characters long and end with one or two equal signs
	return btoa(String.fromCharCode(...new Uint8Array(signature)));
};

export const signCookieValue = async (
	value: string,
	secret: string | BufferSource,
) => {
	const signature = await makeSignature(value, secret);
	value = `${value}.${signature}`;
	value = encodeURIComponent(value);
	return value;
};

/**
 * Verifies a decoded `value.signature` string against secrets in order,
 * parsing it once. Returns `null` when it is not a well-formed signed value,
 * `false` when no secret matches, and the value with the index of the first
 * matching secret otherwise.
 */
export const verifySignedValue = async (
	signedValue: string,
	secrets: readonly string[],
): Promise<{ value: string; secretIndex: number } | false | null> => {
	if (secrets.length === 0) {
		throw new TypeError("At least one secret is required to verify a cookie.");
	}
	const signatureStartPos = signedValue.lastIndexOf(".");
	if (signatureStartPos < 1) {
		return null;
	}
	const value = signedValue.substring(0, signatureStartPos);
	const signature = signedValue.substring(signatureStartPos + 1);
	if (signature.length !== 44 || !signature.endsWith("=")) {
		return null;
	}
	const signatureBytes = decodeSignature(signature);
	if (!signatureBytes) {
		return false;
	}
	const valueBytes = new TextEncoder().encode(value);
	for (let secretIndex = 0; secretIndex < secrets.length; secretIndex++) {
		const key = await getCryptoKey(secrets[secretIndex]!);
		const isVerified = await getWebcryptoSubtle().verify(
			algorithm,
			key,
			signatureBytes,
			valueBytes,
		);
		if (isVerified) {
			return { value, secretIndex };
		}
	}
	return false;
};
