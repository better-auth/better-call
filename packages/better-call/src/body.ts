import { APIError } from "./error";

const jsonContentTypeRegex = /^application\/([a-z0-9.+-]*\+)?json/i;

export type BodyOptions = {
	allowedMediaTypes?: string[] | undefined;
	maxBodyBytes?: number | undefined;
	onLimit?: (() => void) | undefined;
};

/**
 * Interpret a request body by Content-Type.
 * JSON, form, text, and similar types are parsed; anything else stays a stream.
 */
export async function parseBody(
	request: Request,
	{ allowedMediaTypes, maxBodyBytes, onLimit }: BodyOptions = {},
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
			return chunk.slice(n);
		}
		return undefined;
	}
	controller.enqueue(chunk as Uint8Array<ArrayBuffer>);
	return undefined;
}

function constrainCountedStream(
	body: ReadableStream,
	maxBodyBytes: number,
	onLimit?: () => void,
) {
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
		onLimit?.();
		fail(payloadTooLarge(maxBodyBytes));
		return true;
	};
	return new ReadableStream({
		type: "bytes",
		async start(controller) {
			const fail = (error: unknown) =>
				ignoreIfStreamClosed(() => controller.error(error));
			reader = body.getReader();
			let result: ReadableStreamReadResult<Uint8Array>;
			try {
				result = await reader.read();
			} catch (error) {
				fail(error);
				return;
			}
			if (result.done) {
				sourceDone = true;
				closeByteStream(controller);
				return;
			}
			if (!result.value) {
				return;
			}
			if (rejectIfOver(result.value, fail)) {
				return;
			}
			pending = result.value;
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

			if (!pending || pending.byteLength === 0) {
				sourceDone = true;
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
			if (sourceDone || !reader) {
				return;
			}
			let result: ReadableStreamReadResult<Uint8Array>;
			try {
				result = await reader.read();
			} catch (error) {
				fail(error);
				return;
			}
			if (result.done) {
				sourceDone = true;
				return;
			}
			if (!result.value) {
				return;
			}
			if (rejectIfOver(result.value, fail)) {
				return;
			}
			pending = result.value;
		},
		cancel() {
			pending = undefined;
			void reader?.cancel().catch(() => {});
		},
	});
}
