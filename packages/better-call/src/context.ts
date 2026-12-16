import type { InferRouteParams } from "rou3";
import type { CookieOptions, CookiePrefixOptions } from "./cookies";
import {
	getCookieKey,
	parseCookies,
	serializeCookie,
	serializeSignedCookie,
} from "./cookies";
import { verifySignedValue } from "./crypto";
import type { EndpointOptions } from "./endpoint";
import type { Status, statusCodes } from "./error";
import { APIError, ValidationError } from "./error";
import type { IsEmptyObject, Prettify, UnionToIntersection } from "./helper";
import type { MiddlewareHandler, MiddlewareOptions } from "./middleware";
import type { StandardSchemaV1 } from "./standard-schema";
import { copyHeaders } from "./to-response";
import { isRequest } from "./utils";
import { runValidation } from "./validator";

export type HTTPMethod = "GET" | "POST" | "PUT" | "DELETE" | "PATCH";
export type Method = HTTPMethod | "*";

export type InferBodyInput<
	Options extends EndpointOptions | MiddlewareOptions,
	Body = Options["metadata"] extends {
		$Infer: {
			body: infer B;
		};
	}
		? B
		: Options["body"] extends StandardSchemaV1
			? StandardSchemaV1.InferInput<Options["body"]>
			: undefined,
> = undefined extends Body
	? {
			body?: Body;
		}
	: {
			body: Body;
		};

export type InferBody<Options extends EndpointOptions | MiddlewareOptions> =
	Options["metadata"] extends {
		$Infer: {
			body: infer Body;
		};
	}
		? Body
		: Options["body"] extends StandardSchemaV1
			? StandardSchemaV1.InferOutput<Options["body"]>
			: any;

export type InferQueryInput<
	Options extends EndpointOptions | MiddlewareOptions,
	Query = Options["metadata"] extends {
		$Infer: {
			query: infer Query;
		};
	}
		? Query
		: Options["query"] extends StandardSchemaV1
			? StandardSchemaV1.InferInput<Options["query"]>
			: Record<string, any> | undefined,
> = undefined extends Query
	? {
			query?: Query;
		}
	: {
			query: Query;
		};

export type InferQuery<Options extends EndpointOptions | MiddlewareOptions> =
	Options["metadata"] extends {
		$Infer: {
			query: infer Query;
		};
	}
		? Query
		: Options["query"] extends StandardSchemaV1
			? StandardSchemaV1.InferOutput<Options["query"]>
			: Record<string, any> | undefined;

export type InferMethod<Options extends EndpointOptions> =
	Options["method"] extends Array<Method>
		? Options["method"][number]
		: Options["method"] extends "*"
			? HTTPMethod
			: Options["method"];

export type InferInputMethod<
	Options extends EndpointOptions,
	Method = Options["method"] extends Array<any>
		? Options["method"][number] | undefined
		: Options["method"] extends "*"
			? HTTPMethod
			: Options["method"] | undefined,
> = undefined extends Method
	? {
			method?: Method;
		}
	: {
			method: Method;
		};

type TrailingWildcardKey<Path extends string> =
	Path extends `${infer Prefix}/*${"" | "/"}`
		? Exclude<keyof InferRouteParams<Path>, keyof InferRouteParams<Prefix>>
		: never;

type RouteParams<Path extends string> = {
	[Key in keyof InferRouteParams<Path>]: Key extends TrailingWildcardKey<Path>
		? InferRouteParams<Path>[Key] | undefined
		: InferRouteParams<Path>[Key];
};

export type InferParam<Path extends string> = string extends Path
	? Record<string, string | undefined> | undefined
	: [Path] extends [never]
		? Record<string, string | undefined> | undefined
		: IsEmptyObject<RouteParams<Path>> extends true
			? Record<string, string | undefined> | undefined
			: Prettify<RouteParams<Path>>;

export type InferParamInput<Path extends string> = string extends Path
	? { params?: Record<string, string | undefined> }
	: [Path] extends [never]
		? { params?: Record<string, string | undefined> }
		: IsEmptyObject<RouteParams<Path>> extends true
			? {
					params?: Record<string, string | undefined>;
				}
			: {
					params: Prettify<RouteParams<Path>>;
				};

export type InferRequest<Option extends EndpointOptions | MiddlewareOptions> =
	Option["requireRequest"] extends true ? Request : Request | undefined;

export type InferRequestInput<
	Option extends EndpointOptions | MiddlewareOptions,
> = Option["requireRequest"] extends true
	? {
			request: Request;
		}
	: {
			request?: Request | undefined;
		};

export type InferHeaders<Option extends EndpointOptions | MiddlewareOptions> =
	Option["requireHeaders"] extends true ? Headers : Headers | undefined;

export type InferHeadersInput<
	Option extends EndpointOptions | MiddlewareOptions,
> = Option["requireHeaders"] extends true
	? {
			headers: HeadersInit;
		}
	: {
			headers?: HeadersInit | undefined;
		};

type InferMiddlewareContext<T> = T extends (...args: never[]) => infer Result
	? unknown extends Awaited<Result>
		? never
		: Extract<Awaited<Result>, object>
	: never;

type InferMiddlewareContexts<Opts extends EndpointOptions["use"]> =
	Opts extends MiddlewareHandler[]
		? InferMiddlewareContext<Opts[number]>
		: never;

export type InferUse<Opts extends EndpointOptions["use"]> = [
	InferMiddlewareContexts<Opts>,
] extends [never]
	? object
	: UnionToIntersection<InferMiddlewareContexts<Opts>>;

export type InferMiddlewareBody<Options extends MiddlewareOptions> =
	Options["body"] extends StandardSchemaV1<infer T> ? T : any;

export type InferMiddlewareQuery<Options extends MiddlewareOptions> =
	Options["query"] extends StandardSchemaV1<infer T>
		? T
		: Record<string, any> | undefined;

export type InputContext<
	Path extends string,
	Options extends EndpointOptions,
> = InferBodyInput<Options> &
	InferInputMethod<Options> &
	InferQueryInput<Options> &
	InferParamInput<Path> &
	InferRequestInput<Options> &
	InferHeadersInput<Options> & {
		asResponse?: boolean;
		returnHeaders?: boolean;
		returnStatus?: boolean;
		use?: MiddlewareHandler[];
		path?: string;
		context?: Record<string, any>;
	};

export const createInternalContext = async (
	context: InputContext<any, any>,
	{
		options,
		path,
	}: {
		options: EndpointOptions;
		path?: string | undefined;
	},
) => {
	const headers = new Headers();
	let responseStatus: Status | undefined = undefined;

	const beforeValidate: MiddlewareHandler[] = [];
	const afterValidate: MiddlewareHandler[] = [];
	for (const middleware of options.use || []) {
		if (getMiddlewarePhase(middleware) === "beforeValidate") {
			beforeValidate.push(middleware);
		} else {
			afterValidate.push(middleware);
		}
	}

	const requestHeaders: Headers | null =
		context.headers !== undefined
			? context.headers instanceof Headers
				? context.headers
				: new Headers(context.headers)
			: "request" in context && isRequest(context.request)
				? context.request.headers
				: null;
	const requestCookies = requestHeaders?.get("cookie");
	const parsedCookies = requestCookies
		? parseCookies(requestCookies)
		: undefined;

	const createContext = (body: any, query: any) => ({
		...context,
		body,
		query,
		path: context.path || path || "virtual:",
		context: "context" in context && context.context ? context.context : {},
		returned: undefined as any,
		headers: context?.headers,
		request: context?.request,
		params: "params" in context ? context.params : undefined,
		method:
			context.method ??
			(Array.isArray(options.method)
				? options.method[0]
				: options.method === "*"
					? "GET"
					: options.method),
		setHeader: (key: string, value: string) => {
			headers.set(key, value);
		},
		getHeader: (key: string) => {
			if (!requestHeaders) return null;
			return requestHeaders.get(key);
		},
		getCookie: (key: string, prefix?: CookiePrefixOptions) => {
			const finalKey = getCookieKey(key, prefix);
			if (!finalKey) {
				return null;
			}
			return parsedCookies?.get(finalKey) || null;
		},
		getSignedCookie: async (
			key: string,
			secret: string,
			prefix?: CookiePrefixOptions,
		) => {
			const finalKey = getCookieKey(key, prefix);
			if (!finalKey) {
				return null;
			}
			const value = parsedCookies?.get(finalKey);
			if (!value) {
				return null;
			}
			const result = await verifySignedValue(value, [secret]);
			return result ? result.value : result;
		},
		setCookie: (key: string, value: string, options?: CookieOptions) => {
			const cookie = serializeCookie(key, value, options);
			headers.append("set-cookie", cookie);
			return cookie;
		},
		setSignedCookie: async (
			key: string,
			value: string,
			secret: string,
			options?: CookieOptions,
		) => {
			const cookie = await serializeSignedCookie(key, value, secret, options);
			headers.append("set-cookie", cookie);
			return cookie;
		},
		redirect: (url: string) => {
			headers.set("location", url);
			return new APIError("FOUND", undefined, headers);
		},
		error: (
			status: keyof typeof statusCodes | Status,
			body?:
				| {
						message?: string;
						code?: string;
				  }
				| undefined,
			headers?: HeadersInit,
		) => {
			return new APIError(status, body, headers);
		},
		setStatus: (status: Status) => {
			responseStatus = status;
		},
		json: (
			json: Record<string, any>,
			routerResponse?:
				| {
						status?: number;
						headers?: Record<string, string>;
						response?: Response;
						body?: Record<string, any>;
				  }
				| Response,
		) => {
			if (!context.asResponse) {
				return json;
			}
			return {
				body: routerResponse?.body || json,
				routerResponse,
				_flag: "json",
			};
		},
		responseHeaders: headers,
		get responseStatus() {
			return responseStatus;
		},
	});

	if (beforeValidate.length) {
		const internalContext = createContext(context.body, context.query);
		await applyMiddleware(internalContext, beforeValidate, false);
		const { data, error } = await runValidation(options, {
			...context,
			body: internalContext.body,
			query: internalContext.query,
		});
		if (error) {
			throw new ValidationError(error.message, error.issues);
		}
		internalContext.body = data.body;
		internalContext.query = data.query;
		await applyMiddleware(internalContext, afterValidate, true);
		return internalContext;
	}

	const { data, error } = await runValidation(options, context);
	if (error) {
		throw new ValidationError(error.message, error.issues);
	}
	const internalContext = createContext(data.body, data.query);
	//if context was shimmed through the input we want to apply it
	await applyMiddleware(internalContext, options.use || [], true);
	return internalContext;
};

function getMiddlewarePhase(middleware: MiddlewareHandler) {
	return "options" in middleware &&
		(middleware as { options?: { phase?: string } }).options?.phase ===
			"beforeValidate"
		? "beforeValidate"
		: "afterValidate";
}

async function applyMiddleware(
	internalContext: {
		context: Record<string, any>;
		responseHeaders: Headers;
	},
	hooks: MiddlewareHandler[],
	mergeContext: boolean,
) {
	for (const middleware of hooks) {
		const response = (await middleware({
			...internalContext,
			returnHeaders: true,
			asResponse: false,
		})) as {
			response?: any;
			headers?: Headers;
		};
		if (mergeContext && response?.response) {
			Object.assign(internalContext.context, response.response);
		}
		/**
		 * Apply headers from the middleware to the endpoint headers
		 */
		copyHeaders(internalContext.responseHeaders, response?.headers);
	}
}
