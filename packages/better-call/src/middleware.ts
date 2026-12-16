import type {
	InferBodyInput,
	InferHeaders,
	InferHeadersInput,
	InferMiddlewareBody,
	InferMiddlewareQuery,
	InferQueryInput,
	InferRequest,
	InferRequestInput,
	InferUse,
	InputContext,
} from "./context";
import { createInternalContext } from "./context";
import type { EndpointContext, EndpointOptions } from "./endpoint";
import { kAPIErrorHeaderSymbol } from "./error";
import type { Prettify } from "./helper";
import { isAPIError } from "./utils";

export type MiddlewarePhase = "beforeValidate" | "afterValidate";

export interface MiddlewareOptions extends Omit<EndpointOptions, "method"> {
	/**
	 * When this middleware runs relative to request validation.
	 *
	 * - `"beforeValidate"` — after the body is parsed (or provided), before
	 *   schema validation. Mutate `ctx.body` in place if you need to fill or
	 *   canonicalize fields the schema would otherwise reject.
	 * - `"afterValidate"` — after schema validation (default). Same timing as
	 *   today's `use` list.
	 *
	 * Default: `"afterValidate"`.
	 *
	 * The `use` array is not a global timeline when phases mix. Items in each
	 * phase run in `use` array order. Arrays that only use the default phase
	 * stay a single timeline.
	 */
	phase?: MiddlewarePhase;
}

export type MiddlewareResponse = null | void | undefined | Record<string, any>;

export type MiddlewareContext<
	Options extends MiddlewareOptions,
	Context = {},
> = EndpointContext<
	string,
	Options & {
		method: "*";
	}
> & {
	/**
	 * Method
	 *
	 * The request method
	 */
	method: string;
	/**
	 * Path
	 *
	 * The path of the endpoint
	 */
	path: string;
	/**
	 * Body
	 *
	 * The body object will be the parsed JSON from the request. Default
	 * (`afterValidate`) middleware sees it after the body schema is applied
	 * when the endpoint defines one. `beforeValidate` middleware sees the
	 * parsed or provided body before that schema runs.
	 */
	body: InferMiddlewareBody<Options>;
	/**
	 * Query
	 *
	 * The query object will be the parsed query string from the request
	 * and validated against the query schema if it exists
	 */
	query: InferMiddlewareQuery<Options>;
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
	 * Get header
	 *
	 * If it's called outside of a request it will just return null
	 *
	 * @param key  - The key of the header
	 * @returns
	 */
	getHeader: (key: string) => string | null;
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
			  }
			| Response,
	) => Promise<R>;
	/**
	 * Middleware context
	 */
	context: Prettify<Context>;
};

export function createMiddleware<Options extends MiddlewareOptions, R>(
	options: Options,
	handler: (context: MiddlewareContext<Options>) => Promise<R>,
): Middleware<
	Options,
	<InputCtx extends MiddlewareInputContext<Options>>(
		inputContext: InputCtx,
	) => Promise<R>
>;
export function createMiddleware<Options extends MiddlewareOptions, R>(
	handler: (context: MiddlewareContext<Options>) => Promise<R>,
): Middleware<
	Options,
	<InputCtx extends MiddlewareInputContext<Options>>(
		inputContext: InputCtx,
	) => Promise<R>
>;
export function createMiddleware(optionsOrHandler: any, handler?: any) {
	const internalHandler = async (inputCtx: InputContext<any, any>) => {
		const context = inputCtx as InputContext<any, any>;
		const _handler =
			typeof optionsOrHandler === "function" ? optionsOrHandler : handler;
		const options =
			typeof optionsOrHandler === "function" ? {} : optionsOrHandler;
		const internalContext = await createInternalContext(context, {
			options,
			path: "/",
		});

		if (!_handler) {
			throw new Error("handler must be defined");
		}
		try {
			const response = await _handler(internalContext as any);
			const headers = internalContext.responseHeaders;
			return context.returnHeaders
				? {
						headers,
						response,
					}
				: response;
		} catch (e) {
			// fixme(alex): this is workaround that set-cookie headers are not accessible when error is thrown from middleware
			if (isAPIError(e)) {
				Object.defineProperty(e, kAPIErrorHeaderSymbol, {
					enumerable: false,
					configurable: true,
					get() {
						return internalContext.responseHeaders;
					},
				});
			}
			throw e;
		}
	};
	internalHandler.options =
		typeof optionsOrHandler === "function" ? {} : optionsOrHandler;
	return internalHandler;
}

export type MiddlewareInputContext<Options extends MiddlewareOptions> =
	InferBodyInput<Options> &
		InferQueryInput<Options> &
		InferRequestInput<Options> &
		InferHeadersInput<Options> & {
			asResponse?: boolean;
			returnHeaders?: boolean;
			use?: MiddlewareHandler[];
		};

type MiddlewareFunction = (...args: never[]) => Promise<unknown>;
export type MiddlewareHandler = (
	inputContext: MiddlewareInputContext<MiddlewareOptions>,
) => Promise<unknown>;

export type Middleware<
	Options extends MiddlewareOptions = MiddlewareOptions,
	Handler extends MiddlewareFunction = MiddlewareHandler,
> = Handler & {
	options: Options;
};

createMiddleware.create = <
	E extends {
		use?: MiddlewareHandler[];
	},
>(
	opts?: E,
) => {
	type InferredContext = InferUse<E["use"]>;
	function fn<Options extends MiddlewareOptions, R>(
		options: Options,
		handler: (ctx: MiddlewareContext<Options, InferredContext>) => Promise<R>,
	): Middleware<
		Options,
		(inputContext: MiddlewareInputContext<Options>) => Promise<R>
	>;
	function fn<Options extends MiddlewareOptions, R>(
		handler: (ctx: MiddlewareContext<Options, InferredContext>) => Promise<R>,
	): Middleware<
		Options,
		(inputContext: MiddlewareInputContext<Options>) => Promise<R>
	>;
	function fn(optionsOrHandler: any, handler?: any) {
		if (typeof optionsOrHandler === "function") {
			return createMiddleware(
				{
					use: opts?.use,
				},
				optionsOrHandler,
			);
		}
		if (!handler) {
			throw new Error("Middleware handler is required");
		}
		const middleware = createMiddleware(
			{
				...optionsOrHandler,
				method: "*",
				use: [...(opts?.use || []), ...(optionsOrHandler.use || [])],
			},
			handler,
		);
		return middleware as any;
	}
	return fn;
};
