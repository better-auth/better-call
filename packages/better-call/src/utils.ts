import { APIError, BetterCallError } from "./error";

const jsonContentTypeRegex = /^application\/([a-z0-9.+-]*\+)?json/i;

export function assertMaxBodyBytes(maxBodyBytes: number | undefined) {
	if (maxBodyBytes === undefined) {
		return;
	}
	if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes <= 0) {
		throw new BetterCallError("maxBodyBytes must be a positive safe integer");
	}
}

export async function getBody(
	request: Request,
	allowedMediaTypes?: string[],
	maxBodyBytes?: number,
	onLimit?: () => void,
) {
	const contentType = request.headers.get("content-type") || "";
	const normalizedContentType = contentType.toLowerCase();

	if (
		maxBodyBytes !== undefined &&
		contentLengthExceedsMax(request.headers.get("content-length"), maxBodyBytes)
	) {
		cancelBody(request.body);
		onLimit?.();
		throw payloadTooLarge(maxBodyBytes);
	}

	if (!request.body) {
		return undefined;
	}

	// Validate content-type if allowedMediaTypes is provided
	if (allowedMediaTypes && allowedMediaTypes.length > 0) {
		const isAllowed = allowedMediaTypes.some((allowed) => {
			// Normalize both content types for comparison
			const normalizedContentTypeBase = normalizedContentType
				.split(";")[0]!
				.trim();
			const normalizedAllowed = allowed.toLowerCase().trim();
			return normalizedContentTypeBase === normalizedAllowed;
		});

		if (!isAllowed) {
			if (!normalizedContentType) {
				// Some runtimes give a request without content an empty stream instead of a null body.
				const reader = request.body.getReader();
				const first = await reader.read().catch(() => null);
				try {
					reader.releaseLock();
				} catch {
					// already closed
				}
				if (first?.done) {
					return undefined;
				}
				throw new APIError(415, {
					message: `Content-Type is required. Allowed types: ${allowedMediaTypes.join(", ")}`,
					code: "UNSUPPORTED_MEDIA_TYPE",
				});
			}
			throw new APIError(415, {
				message: `Content-Type "${contentType}" is not allowed. Allowed types: ${allowedMediaTypes.join(", ")}`,
				code: "UNSUPPORTED_MEDIA_TYPE",
			});
		}
	}

	const isJson = jsonContentTypeRegex.test(normalizedContentType);
	const isFormUrlEncoded = normalizedContentType.includes(
		"application/x-www-form-urlencoded",
	);
	const isMultipart = normalizedContentType.includes("multipart/form-data");
	const isText = normalizedContentType.includes("text/plain");
	const isOctetStream = normalizedContentType.includes(
		"application/octet-stream",
	);
	const isBlob =
		normalizedContentType.includes("application/pdf") ||
		normalizedContentType.includes("image/") ||
		normalizedContentType.includes("video/");
	const isBufferedBody =
		isJson ||
		isFormUrlEncoded ||
		isMultipart ||
		isText ||
		isOctetStream ||
		isBlob;

	if (
		!isBufferedBody &&
		(normalizedContentType.includes("application/stream") ||
			request.body instanceof ReadableStream)
	) {
		if (maxBodyBytes === undefined) {
			return request.body;
		}
		if (request.bodyUsed) {
			throw new TypeError(
				"Failed to read request body: body stream already read",
			);
		}
		return constrainCountedStream(request.body, maxBodyBytes, onLimit);
	}

	const source: Request | Response =
		maxBodyBytes === undefined
			? request
			: limitedBody(request, maxBodyBytes, onLimit);

	if (isJson) {
		try {
			return await source.json();
		} catch (e) {
			if (e instanceof SyntaxError) {
				throw new APIError(400, {
					message: "Invalid JSON in request body",
					code: "BAD_REQUEST",
				});
			}
			throw e;
		}
	}

	if (isFormUrlEncoded) {
		const formData = await source.formData();
		const result: Record<string, string> = {};
		formData.forEach((value, key) => {
			result[key] = value.toString();
		});
		return result;
	}

	if (isMultipart) {
		const formData = await source.formData();
		const result: Record<string, any> = {};
		formData.forEach((value, key) => {
			result[key] = value;
		});
		return result;
	}

	if (isText) {
		return await source.text();
	}

	if (isOctetStream) {
		return await source.arrayBuffer();
	}

	if (isBlob) {
		return await source.blob();
	}

	return await source.text();
}

function payloadTooLarge(maxBodyBytes: number) {
	return new APIError(413, {
		message: `Request body exceeds the ${maxBodyBytes} byte limit`,
		code: "PAYLOAD_TOO_LARGE",
	});
}

function contentLengthExceedsMax(
	value: string | null,
	maxBodyBytes: number,
): boolean {
	if (value === null) {
		return false;
	}
	const trimmed = value.trim();
	if (!/^\d+$/.test(trimmed)) {
		return false;
	}
	return BigInt(trimmed) > BigInt(maxBodyBytes);
}

function cancelBody(body: ReadableStream | null) {
	if (!body) {
		return;
	}
	void body.cancel().catch(() => {});
}

function limitedBody(
	request: Request,
	maxBodyBytes: number,
	onLimit?: () => void,
) {
	if (request.bodyUsed) {
		throw new TypeError(
			"Failed to read request body: body stream already read",
		);
	}
	return new Response(
		constrainCountedStream(request.body!, maxBodyBytes, onLimit),
		{
			headers: request.headers,
		},
	);
}

function constrainCountedStream(
	body: ReadableStream,
	maxBodyBytes: number,
	onLimit?: () => void,
) {
	let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
	let total = 0;
	return new ReadableStream({
		start() {
			reader = body.getReader();
		},
		async pull(controller) {
			if (!reader) {
				controller.close();
				return;
			}
			let result: ReadableStreamReadResult<Uint8Array>;
			try {
				result = await reader.read();
			} catch (error) {
				controller.error(error);
				return;
			}
			if (result.done) {
				controller.close();
				return;
			}
			const value = result.value;
			if (!value) {
				return;
			}
			total += value.byteLength;
			if (total > maxBodyBytes) {
				void reader.cancel().catch(() => {});
				onLimit?.();
				controller.error(payloadTooLarge(maxBodyBytes));
				return;
			}
			controller.enqueue(value);
		},
		cancel() {
			void reader?.cancel().catch(() => {});
		},
	});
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
