import { APIError, BetterCallError } from "./error";

export function assertMaxBodyBytes(maxBodyBytes: number | undefined) {
	if (maxBodyBytes === undefined) {
		return;
	}
	if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes <= 0) {
		throw new BetterCallError("maxBodyBytes must be a positive safe integer");
	}
}

export function isAPIError(error: any): error is APIError {
	return error instanceof APIError || error?.name === "APIError";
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
