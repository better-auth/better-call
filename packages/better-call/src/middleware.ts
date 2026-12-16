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
	 * When this middleware runs relative to the endpoint's body and query
	 * schemas.
	 *
	 * - `"afterValidate"` (default) — after those schemas. `ctx.body` is the
	 *   validated value. Omit `phase` for the same timing.
	 * - `"beforeValidate"` — before those schemas, with the parsed or
	 *   directly provided body. Assign fields on `ctx.body` (or `ctx.query`)
	 *   if the schema should see different input. `ctx.body` may be
	 *   `undefined`.
	 *
	 * In both cases, a returned object is merged into `ctx.context`.
	 * Returning `{ body }` does not replace `ctx.body`.
	 *
	 * If `use` mixes phases, `beforeValidate` middleware all run before the
	 * schema, in the order they appear in `use`. The rest run after, also in
	 * that order.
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
	 * After validation this is the schema output when the endpoint defines a
	 * body schema. Before validation it is the parsed or directly provided
	 * value, and it may be `undefined`.
	 */
	body: InferMiddlewareBody<Options>;
	/**
	 * Query
	 *
	 * After validation this is the schema output when the endpoint defines a
	 * query schema. Before validation it is the parsed or directly provided
	 * query.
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
