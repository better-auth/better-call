import { APIError } from "./error";

export function isAPIError(error: any): error is APIError {
	return error instanceof APIError || error?.name === "APIError";
}

/**
 * Collect query or form entries into an object. A repeated name keeps every
 * value, in order, as an array.
 */
export function collectEntries<T>(entries: Iterable<[string, T]>) {
	const result: Record<string, T | T[]> = {};
	for (const [key, value] of entries) {
		// Assigning "__proto__" would replace the object's prototype.
		if (key === "__proto__") {
			continue;
		}
		if (!Object.hasOwn(result, key)) {
			result[key] = value;
			continue;
		}
		const existing = result[key]!;
		if (Array.isArray(existing)) {
			existing.push(value);
			continue;
		}
		result[key] = [existing, value];
	}
	return result;
}

export function tryDecode(str: string) {
	try {
		return str.includes("%") ? decodeURIComponent(str) : str;
	} catch {
		return str;
	}
}

type Success<T> = {
	data: T;
	error: null;
};

type Failure<E> = {
	data: null;
	error: E;
};

type Result<T, E = Error> = Success<T> | Failure<E>;

export async function tryCatch<T, E = Error>(
	promise: Promise<T>,
): Promise<Result<T, E>> {
	try {
		const data = await promise;
		return { data, error: null };
	} catch (error) {
		return { data: null, error: error as E };
	}
}

/**
 * Check if an object is a `Request`
 * - `instanceof`: works for native Request instances
 * - `toString`: handles where instanceof check fails but the object is still a valid Request
 */
export function isRequest(obj: unknown): obj is Request {
	return (
		obj instanceof Request ||
		Object.prototype.toString.call(obj) === "[object Request]"
	);
}
