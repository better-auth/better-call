import type { BodyParser } from "./body";
import type {
	InferBody,
	InferHeaders,
	InferMethod,
	InferParam,
	InferQuery,
	InferRequest,
	InferUse,
	InputContext,
} from "./context";
import { createInternalContext } from "./context";
import type { CookieOptions, CookiePrefixOptions } from "./cookies";
import type { Status, statusCodes } from "./error";
import { APIError, BetterCallError, ValidationError } from "./error";
import type { HasRequiredKeys, Prettify } from "./helper";
import type { MiddlewareHandler } from "./middleware";
import type { OpenAPIParameter, OpenAPISchemaType } from "./openapi";
import type { StandardSchemaV1 } from "./standard-schema";
import { toResponse } from "./to-response";
import { assertMaxBodyBytes, isAPIError, tryCatch } from "./utils";

export type { BodyParser };

export interface EndpointBaseOptions {
	/**
	 * Query Schema
	 */
	query?: StandardSchemaV1;
	/**
	 * Error Schema
	 */
	error?: StandardSchemaV1;
	/**
	 * If true headers will be required to be passed in the context
	 */
	requireHeaders?: boolean;
	/**
	 * If true request object will be required
	 */
	requireRequest?: boolean;
	/**
	 * Clone the request object from the router
	 */
	cloneRequest?: boolean;
	/**
	 * If true the body will be undefined
	 */
	disableBody?: boolean;
	/**
	 * Limit how large a request body may be, in bytes.
	 *
	 * If omitted, bodies are not size-limited. Must be a positive integer
	 * when set. Overrides the router `maxBodyBytes` when both are set.
	 * Requests over the limit return 413. Has no effect when
	 * `disableBody` is true.
	 *
	 * Stream bodies are capped as they are read. Returning the stream
	 * as the HTTP response commits the status before the cap can run.
	 */
	maxBodyBytes?: number;
	/**
	 * Content-Type parsers for this endpoint.
	 *
	 * Keys are MIME types without parameters. Each key replaces the
	 * built-in or router parser for that type only. `*+json` types stay
	 * on the built-in JSON parser unless that exact type is set.
	 *
	 * Parsers run after the `maxBodyBytes` Content-Length check and
	 * `allowedMediaTypes`. They must not read `request.body`. Has no
	 * effect when `disableBody` is true.
	 */
	parsers?: Record<string, BodyParser>;
	/**
	 * Endpoint metadata
	 */
	metadata?: {
		/**
		 * Open API definition
		 */
		openapi?:
			| {
					summary?: string | undefined;
					description?: string | undefined;
					tags?: string[] | undefined;
					operationId?: string | undefined;
					parameters?: OpenAPIParameter[] | undefined;
					requestBody?:
						| {
								content: {
									"application/json": {
										schema: {
											type?: OpenAPISchemaType | undefined;
											properties?: Record<string, any> | undefined;
											required?: string[] | undefined;
											$ref?: string | undefined;
										};
									};
								};
						  }
						| undefined;
					responses?:
						| {
								[status: string]: {
									description: string;
									content?:
										| {
												"application/json"?:
													| {
															schema: {
																type?: OpenAPISchemaType | undefined;
																properties?: Record<string, any> | undefined;
																required?: string[] | undefined;
																$ref?: string | undefined;
															};
													  }
													| undefined;
												"text/plain"?:
													| {
															schema?:
																| {
																		type?: OpenAPISchemaType | undefined;
																		properties?:
																			| Record<string, any>
																			| undefined;
																		required?: string[] | undefined;
																		$ref?: string | undefined;
																  }
																| undefined;
													  }
													| undefined;
												"text/html"?:
													| {
															schema?:
																| {
																		type?: OpenAPISchemaType | undefined;
																		properties?:
																			| Record<string, any>
																			| undefined;
																		required?: string[] | undefined;
																		$ref?: string | undefined;
																  }
																| undefined;
													  }
													| undefined;
										  }
										| undefined;
								};
						  }
						| undefined;
			  }
			| undefined;
		/**
		 * Infer body and query type from ts interface
		 *
		 * useful for generic and dynamic types
		 *
		 * @example
		 * ```ts
		 * const endpoint = createEndpoint("/path", {
		 * 		method: "POST",
		 * 		body: z.record(z.string()),
		 * 		$Infer: {
		 * 			body: {} as {
		 * 				type: InferTypeFromOptions<Option> // custom type inference
		 * 			}
		 * 		}
		 * 	}, async(ctx)=>{
		 * 		const body = ctx.body
		 * 	})
		 * ```
		 */
		$Infer?: {
			/**
			 * Body
			 */
			body?: any;
			/**
			 * Query
			 */
			query?: Record<string, any>;
		};
		/**
		 * If enabled, endpoint won't be exposed over a router
		 * @deprecated Use path-less endpoints instead
		 */
		SERVER_ONLY?: boolean;
		/**
		 * If enabled, endpoint won't be exposed as an action to the client
		 * @deprecated Use path-less endpoints instead
		 */
		isAction?: boolean;
		/**
		 * Defines the places where the endpoint will be available
		 *
		 * Possible options:
		 * - `rpc` - the endpoint is exposed to the router, can be invoked directly and is available to the client
		 * - `server` - the endpoint is exposed to the router, can be invoked directly, but is not available to the client
		 * - `http` - the endpoint is only exposed to the router
		 * @default "rpc"
		 */
		scope?: "rpc" | "server" | "http";
		/**
		 * List of allowed media types (MIME types) for the endpoint
		 *
		 * if provided, only the media types in the list will be allowed to be passed in the body
		 *
		 * @example
		 * ```ts
		 * const endpoint = createEndpoint("/path", {
		 * 		method: "POST",
		 * 		allowedMediaTypes: ["application/json", "application/x-www-form-urlencoded"],
		 * 	}, async(ctx)=>{
		 * 		const body = ctx.body
		 * 	})
		 * ```
		 */
		allowedMediaTypes?: string[];
		/**
		 * Extra metadata
		 */
		[key: string]: any;
	};
	/**
	 * List of middlewares to use
	 */
	use?: MiddlewareHandler[] | undefined;
	/**
	 * A callback to run before any API error is throw or returned
	 *
	 * @param e - The API error
	 * @returns - The response to return
	 */
	onAPIError?: (e: APIError) => void | Promise<void>;
	/**
	 * A callback to run before a validation error is thrown
	 * You can customize the validation error message by throwing your own APIError
	 */
	onValidationError?: ({
		issues,
		message,
	}: {
		message: string;
		issues: readonly StandardSchemaV1.Issue[];
	}) => void | Promise<void>;
}

export type EndpointBodyMethodOptions =
	| {
			/**
			 * Request Method
			 */
			method:
				| "POST"
				| "PUT"
				| "DELETE"
				| "PATCH"
				| ("POST" | "PUT" | "DELETE" | "PATCH")[];
			/**
			 * Body Schema
			 */
			body?: StandardSchemaV1;
	  }
	| {
			/**
			 * Request Method
			 */
			method: "GET" | "HEAD" | ("GET" | "HEAD")[];
			/**
			 * Body Schema
			 */
			body?: never;
	  }
	| {
			/**
			 * Request Method
			 */
			method: "*";
			/**
			 * Body Schema
			 */
			body?: StandardSchemaV1;
	  }
	| {
			/**
			 * Request Method
			 */
			method: ("POST" | "PUT" | "DELETE" | "PATCH" | "GET" | "HEAD")[];
			/**
			 * Body Schema
			 */
			body?: StandardSchemaV1;
	  };

export type EndpointOptions = EndpointBaseOptions & EndpointBodyMethodOptions;

type EndpointParams = Record<string, string | undefined> | undefined;

export type EndpointContext<
	Path extends string,
	Options extends EndpointOptions,
	Context extends object = object,
	ResolvedParams extends EndpointParams = InferParam<Path>,
> = {
	/**
	 * Method
	 *
	 * The request method
	 */
	method: InferMethod<Options>;
	/**
	 * Path
	 *
	 * The path of the endpoint
	 */
	path: Path;
	/**
	 * Body
	 *
	 * The body object will be the parsed JSON from the request and validated
	 * against the body schema if it exists.
	 */
	body: InferBody<Options>;
	/**
	 * Query
	 *
	 * The query object will be the parsed query string from the request
	 * and validated against the query schema if it exists
	 */
	query: InferQuery<Options>;
	/**
	 * Params
	 *
	 * If the path is `/user/:id` and the request is `/user/1` then the params will
	 * be `{ id: "1" }`. An unnamed wildcard like `/user/*` uses a numeric key,
	 * while a named catch-all like `/user/**:path` uses its declared name.
	 */
	params: ResolvedParams;
	/**
	 * Request object
	 *
	 * If `requireRequest` is set to true in the endpoint options this will be
	 * required
	 */
	request: InferRequest<Options>;
	/**
	 * Headers
	 *
	 * If `requireHeaders` is set to true in the endpoint options this will be
	 * required
	 */
	headers: InferHeaders<Options>;
	/**
	 * Set header
	 *
	 * If it's called outside of a request it will just be ignored.
	 */
	setHeader: (key: string, value: string) => void;
	/**
	 * Set the response status code
	 */
	setStatus: (status: Status) => void;
	/**
	 * Get header
	 *
	 * If it's called outside of a request it will just return null
	 *
	 * @param key  - The key of the header
	 * @returns
	 */
	getHeader: (key: string) => string | null;
	/**
	 * Get a cookie value from the request
	 *
	 * @param key - The key of the cookie
	 * @param prefix - The prefix of the cookie between `__Secure-` and `__Host-`
	 * @returns - The value of the cookie
	 */
	getCookie: (key: string, prefix?: CookiePrefixOptions) => string | null;
	/**
	 * Get a signed cookie value from the request
	 *
	 * @param key - The key of the cookie
	 * @param secret - The secret of the signed cookie
	 * @param prefix - The prefix of the cookie between `__Secure-` and `__Host-`
	 * @returns - The value of the cookie or null if the cookie is not found or false if the signature is invalid
	 */
	getSignedCookie: (
		key: string,
		secret: string,
		prefix?: CookiePrefixOptions,
	) => Promise<string | null | false>;
	/**
	 * Set a cookie value in the response
	 *
	 * @param key - The key of the cookie
	 * @param value - The value to set
	 * @param options - The options of the cookie
	 * @returns - The cookie string
	 */
	setCookie: (key: string, value: string, options?: CookieOptions) => string;
	/**
	 * Set signed cookie
	 *
	 * @param key - The key of the cookie
	 * @param value  - The value to set
	 * @param secret - The secret to sign the cookie with
	 * @param options - The options of the cookie
	 * @returns - The cookie string
	 */
	setSignedCookie: (
		key: string,
		value: string,
		secret: string,
		options?: CookieOptions,
	) => Promise<string>;
	/**
	 * Response headers
	 *
	 * The live `Headers` for the response being built in the current
	 * request. Read it to inspect what has already been queued, e.g. to
	 * avoid emitting a `Set-Cookie` twice or to check headers set by an
	 * earlier handler in the chain.
	 *
	 * @example
	 * ```ts
	 * const alreadySet = ctx.responseHeaders
	 *   .getSetCookie()
	 *   .some((c) => c.startsWith("session="));
	 * ```
	 */
	responseHeaders: Headers;
	/**
	 * JSON
	 *
	 * a helper function to create a JSON response with
	 * the correct headers
	 * and status code. If `asResponse` is set to true in
	 * the context then
	 * it will return a Response object instead of the
	 * JSON object.
	 *
	 * @param json - The JSON object to return
	 * @param routerResponse - The response object to
	 * return if `asResponse` is
	 * true in the context this will take precedence
	 */
	json: <R extends Record<string, any> | null>(
		json: R,
		routerResponse?:
			| {
					status?: number;
					headers?: Record<string, string>;
					response?: Response;
					body?: Record<string, string>;
			  }
			| Response,
	) => Promise<R>;
	/**
	 * Middleware context
	 */
	context: Prettify<Context & InferUse<Options["use"]>>;
	/**
	 * Redirect to a new URL
	 */
	redirect: (url: string) => APIError;
	/**
	 * Return error
	 */
	error: (
		status: keyof typeof statusCodes | Status,
		body?: {
			message?: string;
			code?: string;
		} & Record<string, any>,
		headers?: HeadersInit,
	) => APIError;
};

type ExtractBody<E extends EndpointBodyMethodOptions> = E extends {
	method: ("POST" | "PUT" | "DELETE" | "PATCH" | "GET" | "HEAD")[];
	body?: StandardSchemaV1<infer B>;
}
	? E extends {
			method: infer M;
			body?: StandardSchemaV1<B>;
		}
		? { method: M; body: StandardSchemaV1<B> }
		: never
	: E extends {
				method:
					| "POST"
					| "PUT"
					| "DELETE"
					| "PATCH"
					| ("POST" | "PUT" | "DELETE" | "PATCH")[];
				body?: StandardSchemaV1<infer B>;
			}
		? E extends {
				method: infer M;
				body?: StandardSchemaV1<B>;
			}
			? { method: M; body: StandardSchemaV1<B> }
			: never
		: E extends {
					method: "*";
					body?: StandardSchemaV1<infer B>;
				}
			? {
					method: "*";
					body?: StandardSchemaV1<B>;
				}
			: E extends {
						method: "GET" | "HEAD" | ("GET" | "HEAD")[];
						body?: never;
					}
				? E extends { method: infer M }
					? { method: M }
					: never
				: never;
type ExtractError<E extends EndpointOptions> = E extends {
	error?: StandardSchemaV1<infer Err>;
}
	? {
			error: StandardSchemaV1<Err>;
		}
	: {};
type ExtractQuery<E extends EndpointOptions> = E extends {
	query?: StandardSchemaV1<infer Q>;
}
	? {
			query: StandardSchemaV1<Q>;
		}
	: {};

type ExtractOthers<E extends EndpointOptions> = Pick<
	E,
	Exclude<keyof E, "method" | "body" | "query" | "error">
>;

/**
 * DO NOT EXPORT THIS TYPE
 */
type ExtractStandSchema<E extends EndpointOptions> = ExtractOthers<E> &
	ExtractBody<E> &
	ExtractQuery<E> &
	ExtractError<E>;

export type EndpointHandler<
	Path extends string,
	Options extends EndpointOptions,
	R,
	Context extends object = object,
> = (context: EndpointContext<Path, Options, Context>) => Promise<R>;

type PathlessEndpointHandler<
	Options extends EndpointOptions,
	R,
	Context extends object = object,
> = EndpointHandler<string, Options, R, Context>;

export function createEndpoint<
	Path extends string,
	Options extends EndpointOptions,
	R,
>(
	path: Path,
	options: Options,
	handler: EndpointHandler<Path, Options, R>,
): StrictEndpoint<Path, ExtractStandSchema<Options>, R>;

export function createEndpoint<Options extends EndpointOptions, R>(
	options: Options,
	handler: PathlessEndpointHandler<Options, R>,
): StrictEndpoint<never, ExtractStandSchema<Options>, R>;

export function createEndpoint<
	Path extends string,
	Options extends EndpointOptions,
	R,
>(
	pathOrOptions: Path | Options,
	handlerOrOptions: EndpointHandler<Path, Options, R> | Options,
	handlerOrNever?: any,
): StrictEndpoint<Path, ExtractStandSchema<Options>, R> {
	const path: string | undefined =
		typeof pathOrOptions === "string" ? pathOrOptions : undefined;
	const options: Options =
		typeof handlerOrOptions === "object"
			? handlerOrOptions
			: (pathOrOptions as Options);
	const handler: EndpointHandler<Path, Options, R> =
		typeof handlerOrOptions === "function" ? handlerOrOptions : handlerOrNever;

	if ((options.method === "GET" || options.method === "HEAD") && options.body) {
		throw new BetterCallError("Body is not allowed with GET or HEAD methods");
	}

	if (path && /\/{2,}/.test(path)) {
		throw new BetterCallError("Path cannot contain consecutive slashes");
	}
	assertMaxBodyBytes(options.maxBodyBytes);
	type Context = InputContext<Path, Options>;

	type ResultType<
		AsResponse extends boolean,
		ReturnHeaders extends boolean,
		ReturnStatus extends boolean,
	> = AsResponse extends true
		? Response
		: ReturnHeaders extends true
			? ReturnStatus extends true
				? {
						headers: Headers;
						status: number;
						response: Awaited<R>;
					}
				: {
						headers: Headers;
						response: Awaited<R>;
					}
			: ReturnStatus extends true
				? {
						status: number;
						response: Awaited<R>;
					}
				: Awaited<R>;

	const internalHandler = async <
		AsResponse extends boolean = false,
		ReturnHeaders extends boolean = false,
		ReturnStatus extends boolean = false,
	>(
		...inputCtx: HasRequiredKeys<Context> extends true
			? [
					Context & {
						asResponse?: AsResponse;
						returnHeaders?: ReturnHeaders;
						returnStatus?: ReturnStatus;
					},
				]
			: [
					(Context & {
						asResponse?: AsResponse;
						returnHeaders?: ReturnHeaders;
						returnStatus?: ReturnStatus;
					})?,
				]
	): Promise<ResultType<AsResponse, ReturnHeaders, ReturnStatus>> => {
		const context = (inputCtx[0] || {}) as InputContext<any, any>;
		const { data: internalContext, error: validationError } = await tryCatch(
			createInternalContext(context, {
				options,
				path,
			}),
		);

		if (validationError) {
			// If it's not a validation error, we throw it
			if (!(validationError instanceof ValidationError)) throw validationError;

			// Check if the endpoint has a custom onValidationError callback
			if (options.onValidationError) {
				// This can possibly throw an APIError in order to customize the validation error message
				await options.onValidationError({
					message: validationError.message,
					issues: validationError.issues,
				});
			}

			throw new APIError(400, {
				message: validationError.message,
				code: "VALIDATION_ERROR",
			});
		}
		const response = await handler(internalContext as any).catch(async (e) => {
			if (isAPIError(e)) {
				const onAPIError = options.onAPIError;
				if (onAPIError) {
					await onAPIError(e);
				}
				if (context.asResponse) {
					return e;
				}
			}
			throw e;
		});
		const headers = internalContext.responseHeaders;
		const status = internalContext.responseStatus;

		return (
			context.asResponse
				? toResponse(
						response,
						status === undefined ? { headers } : { headers, status },
					)
				: context.returnHeaders
					? context.returnStatus
						? {
								headers,
								response,
								status,
							}
						: {
								headers,
								response,
							}
					: context.returnStatus
						? { response, status }
						: response
		) as ResultType<AsResponse, ReturnHeaders, ReturnStatus>;
	};
	internalHandler.options = options;
	internalHandler.path = path;
	return internalHandler as unknown as StrictEndpoint<
		Path,
		ExtractStandSchema<Options>,
		R
	>;
}

function combineMiddleware(
	local: MiddlewareHandler[] | undefined,
	configured: MiddlewareHandler[] | undefined,
): MiddlewareHandler[] {
	return [...(local ?? []), ...(configured ?? [])];
}

createEndpoint.create = <E extends { use?: MiddlewareHandler[] }>(opts?: E) => {
	function createConfiguredEndpoint<
		Path extends string,
		Opts extends EndpointOptions,
		R,
	>(
		path: Path,
		options: Opts,
		handler: EndpointHandler<Path, Opts, R, InferUse<E["use"]>>,
	): StrictEndpoint<
		Path,
		ExtractStandSchema<Opts & { use: MiddlewareHandler[] }>,
		R
	>;

	function createConfiguredEndpoint<Opts extends EndpointOptions, R>(
		options: Opts,
		handler: PathlessEndpointHandler<Opts, R, InferUse<E["use"]>>,
	): StrictEndpoint<
		never,
		ExtractStandSchema<Opts & { use: MiddlewareHandler[] }>,
		R
	>;

	function createConfiguredEndpoint<
		Path extends string,
		Opts extends EndpointOptions,
		R,
	>(
		...args:
			| [
					path: Path,
					options: Opts,
					handler: EndpointHandler<Path, Opts, R, InferUse<E["use"]>>,
			  ]
			| [
					options: Opts,
					handler: PathlessEndpointHandler<Opts, R, InferUse<E["use"]>>,
			  ]
	) {
		if (args.length === 3) {
			const [path, options, handler] = args;
			return createEndpoint(
				path,
				{
					...options,
					use: combineMiddleware(options.use, opts?.use),
				},
				handler,
			);
		}

		const [options, handler] = args;
		return createEndpoint(
			{
				...options,
				use: combineMiddleware(options.use, opts?.use),
			},
			handler,
		);
	}

	return createConfiguredEndpoint;
};

export type StrictEndpoint<
	Path extends string,
	Options extends EndpointOptions,
	R = any,
> = {
	// asResponse cases
	(
		context: InputContext<Path, Options> & { asResponse: true },
	): Promise<Response>;

	// returnHeaders & returnStatus cases
	(
		context: InputContext<Path, Options> & {
			returnHeaders: true;
			returnStatus: true;
		},
	): Promise<{ headers: Headers; status: number; response: Awaited<R> }>;
	(
		context: InputContext<Path, Options> & {
			returnHeaders: true;
			returnStatus: false;
		},
	): Promise<{ headers: Headers; response: Awaited<R> }>;
	(
		context: InputContext<Path, Options> & {
			returnHeaders: false;
			returnStatus: true;
		},
	): Promise<{ status: number; response: Awaited<R> }>;
	(
		context: InputContext<Path, Options> & {
			returnHeaders: false;
			returnStatus: false;
		},
	): Promise<R>;

	// individual flag cases
	(
		context: InputContext<Path, Options> & { returnHeaders: true },
	): Promise<{ headers: Headers; response: Awaited<R> }>;
	(
		context: InputContext<Path, Options> & { returnStatus: true },
	): Promise<{ status: number; response: Awaited<R> }>;

	// default case
	(context?: InputContext<Path, Options>): Promise<R>;

	options: Options;
	path: Path;
};

export type Endpoint<
	Path extends string = string,
	Options extends EndpointOptions = EndpointOptions,
	Handler extends (inputCtx: any) => Promise<any> = (
		inputCtx: any,
	) => Promise<any>,
> = Handler & {
	options: Options;
	path: Path;
};
