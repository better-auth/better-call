import { APIError } from "./error";
import { isAPIError } from "./utils";

const jsonContentTypeRegex = /^application\/([a-z0-9.+-]*\+)?json/i;

/**
 * Parse a body after the media-type allowlist and `maxBodyBytes` cap.
 *
 * `contentType` is the essence MIME (no parameters). `text` is UTF-8 of
 * `bytes`. Do not read `request.body`; it has already been consumed.
 */
export type BodyParser = (input: {
	request: Request;
	contentType: string;
	text: string;
	bytes: Uint8Array;
}) => unknown | Promise<unknown>;

export type BodyOptions = {
	allowedMediaTypes?: string[] | undefined;
	maxBodyBytes?: number | undefined;
	parsers?: Record<string, BodyParser> | undefined;
};

/**
 * Apply `maxBodyBytes` to a request body. No-op when the cap is unset.
 */
export function limitRequestBody(request: Request, maxBodyBytes?: number) {
	if (maxBodyBytes === undefined) {
		return request;
	}
	if (
		contentLengthExceedsMax(request.headers.get("content-length"), maxBodyBytes)
	) {
		cancelBody(request.body);
		throw payloadTooLarge(maxBodyBytes);
	}
	if (!request.body) {
		return request;
	}
	if (request.bodyUsed) {
		throw new TypeError(
			"Failed to read request body: body stream already read",
		);
	}
	return new Request(request, {
		body: constrainCountedStream(request.body, maxBodyBytes),
		// @ts-expect-error duplex is required for stream bodies in Node
		duplex: "half",
	});
}

/**
 * Interpret a request body by Content-Type.
 * JSON, form, text, and similar types are parsed; anything else stays a stream.
 */
export async function parseBody(
	request: Request,
	{ allowedMediaTypes, maxBodyBytes, parsers }: BodyOptions = {},
) {
	request = limitRequestBody(request, maxBodyBytes);
	const contentType = request.headers.get("content-type") || "";
	const normalizedContentType = contentType.toLowerCase();
	const mediaType = normalizedContentType.split(";")[0]!.trim();

	if (!request.body) {
		return undefined;
	}

	// Validate content-type if allowedMediaTypes is provided
	if (allowedMediaTypes && allowedMediaTypes.length > 0) {
		const isAllowed = allowedMediaTypes.some((allowed) => {
			const normalizedAllowed = allowed.toLowerCase().trim();
			return mediaType === normalizedAllowed;
		});

		if (!isAllowed) {
			if (!normalizedContentType) {
				// Some runtimes give a request without content an empty stream instead of a null body.
				const reader = request.body.getReader();
				let first: ReadableStreamReadResult<Uint8Array> | null;
				try {
					first = await reader.read();
				} catch (error) {
					if (isAPIError(error) && error.statusCode === 413) {
						throw error;
					}
					first = null;
				} finally {
					reader.releaseLock();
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

	const parser = parserFor(parsers, mediaType);
	if (parser) {
		const bytes = await readBodyBytes(request);
		return parser({
			request,
			contentType: mediaType,
			text: new TextDecoder().decode(bytes),
			bytes,
		});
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
		return request.body;
	}

	const source = request;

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

function parserFor(
	parsers: Record<string, BodyParser> | undefined,
	mediaType: string,
): BodyParser | undefined {
	if (!parsers || !Object.hasOwn(parsers, mediaType)) {
		return undefined;
	}
	return parsers[mediaType];
}

async function readBodyBytes(request: Request) {
	if (request.bodyUsed) {
		throw new TypeError(
			"Failed to read request body: body stream already read",
		);
	}
	return new Uint8Array(await request.arrayBuffer());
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

function ignoreIfStreamClosed(fn: () => void) {
	try {
		fn();
	} catch {
		// already closed, cancelled, or errored
	}
}

function closeByteStream(controller: ReadableByteStreamController) {
	ignoreIfStreamClosed(() => controller.close());
	ignoreIfStreamClosed(() => controller.byobRequest?.respond(0));
}

function copyOwnedBytes(chunk: Uint8Array): Uint8Array {
	const copy = new Uint8Array(chunk.byteLength);
	copy.set(chunk);
	return copy;
}

function writeCountedChunk(
	controller: ReadableByteStreamController,
	chunk: Uint8Array,
): Uint8Array | undefined {
	const byob = controller.byobRequest;
	const view = byob?.view;
	if (byob && view && view.byteLength > 0) {
		const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
		const n = Math.min(bytes.byteLength, chunk.byteLength);
		bytes.set(chunk.subarray(0, n));
		byob.respond(n);
		if (n < chunk.byteLength) {
			return chunk.subarray(n);
		}
		return undefined;
	}
	controller.enqueue(chunk as Uint8Array<ArrayBuffer>);
	return undefined;
}

function constrainCountedStream(body: ReadableStream, maxBodyBytes: number) {
	let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
	let pending: Uint8Array | undefined;
	let sourceDone = false;
	let total = 0;
	const rejectIfOver = (chunk: Uint8Array, fail: (error: unknown) => void) => {
		total += chunk.byteLength;
		if (total <= maxBodyBytes) {
			return false;
		}
		void reader?.cancel().catch(() => {});
		fail(payloadTooLarge(maxBodyBytes));
		return true;
	};
	const readNextChunk = async (fail: (error: unknown) => void) => {
		if (!reader) {
			sourceDone = true;
			return true;
		}
		while (!sourceDone) {
			let result: ReadableStreamReadResult<Uint8Array>;
			try {
				result = await reader.read();
			} catch (error) {
				fail(error);
				return true;
			}
			if (result.done) {
				sourceDone = true;
				return false;
			}
			if (!result.value || result.value.byteLength === 0) {
				continue;
			}
			if (rejectIfOver(result.value, fail)) {
				return true;
			}
			pending = copyOwnedBytes(result.value);
			return false;
		}
		return false;
	};
	return new ReadableStream({
		type: "bytes",
		async start(controller) {
			const fail = (error: unknown) =>
				ignoreIfStreamClosed(() => controller.error(error));
			reader = body.getReader();
			const errored = await readNextChunk(fail);
			if (errored) {
				return;
			}
			if (sourceDone) {
				closeByteStream(controller);
			}
		},
		async pull(controller) {
			const fail = (error: unknown) =>
				ignoreIfStreamClosed(() => controller.error(error));
			const write = (chunk: Uint8Array) => {
				try {
					pending = writeCountedChunk(controller, chunk);
					return true;
				} catch (error) {
					fail(error);
					return false;
				}
			};

			if (pending && pending.byteLength === 0) {
				pending = undefined;
			}
			if (!pending) {
				const errored = await readNextChunk(fail);
				if (errored) {
					return;
				}
			}
			if (!pending) {
				closeByteStream(controller);
				return;
			}
			const chunk = pending;
			pending = undefined;
			if (!write(chunk)) {
				return;
			}
			if (pending) {
				return;
			}
			if (sourceDone) {
				return;
			}
			await readNextChunk(fail);
		},
		cancel() {
			pending = undefined;
			void reader?.cancel().catch(() => {});
		},
	});
}
