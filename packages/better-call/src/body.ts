import { APIError } from "./error";

const jsonContentTypeRegex = /^application\/([a-z0-9.+-]*\+)?json/i;

export type BodyOptions = {
	allowedMediaTypes?: string[] | undefined;
};

/**
 * Interpret a request body by Content-Type.
 * JSON, form, text, and similar types are parsed; anything else stays a stream.
 */
export async function parseBody(
	request: Request,
	{ allowedMediaTypes }: BodyOptions = {},
) {
	const contentType = request.headers.get("content-type") || "";
	const normalizedContentType = contentType.toLowerCase();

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
				reader.releaseLock();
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

	if (jsonContentTypeRegex.test(normalizedContentType)) {
		try {
			return await request.json();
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

	if (normalizedContentType.includes("application/x-www-form-urlencoded")) {
		const formData = await request.formData();
		const result: Record<string, string> = {};
		formData.forEach((value, key) => {
			result[key] = value.toString();
		});
		return result;
	}

	if (normalizedContentType.includes("multipart/form-data")) {
		const formData = await request.formData();
		const result: Record<string, any> = {};
		formData.forEach((value, key) => {
			result[key] = value;
		});
		return result;
	}

	if (normalizedContentType.includes("text/plain")) {
		return await request.text();
	}

	if (normalizedContentType.includes("application/octet-stream")) {
		return await request.arrayBuffer();
	}

	if (
		normalizedContentType.includes("application/pdf") ||
		normalizedContentType.includes("image/") ||
		normalizedContentType.includes("video/")
	) {
		const blob = await request.blob();
		return blob;
	}

	if (
		normalizedContentType.includes("application/stream") ||
		request.body instanceof ReadableStream
	) {
		return request.body;
	}

	return await request.text();
}
