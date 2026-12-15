import {
	addRoute,
	createRouter as createRou3Router,
	findAllRoutes,
	findRoute,
} from "rou3";
import { parseBody } from "./body";
import type { Endpoint, EndpointOptions } from "./endpoint";
import { createEndpoint } from "./endpoint";
import type { MiddlewareHandler } from "./middleware";
import { generator, getHTML } from "./openapi";
import { toResponse } from "./to-response";
import { isAPIError, isRequest } from "./utils";

export interface RouterConfig {
	/**
	 * When true, rethrows unhandled errors from `onRequest`, `onRoute`,
	 * middleware, endpoints, and `onResponse` instead of converting them
	 * into a `Response`.
	 *
	 * @default false
	 */
	throwError?: boolean;
	basePath?: string;
	routerMiddleware?: Array<{
		path: string;
		middleware: MiddlewareHandler;
	}>;
	/**
	 * additional Context that needs to passed to endpoints
	 *
	 * this will be available on `ctx.context` on endpoints
	 */
	routerContext?: Record<string, any>;
	/**
	 * A callback to run before returning a response.
	 *
	 * Runs for endpoint responses, responses returned from `onRoute`, and
	 * for error responses produced from `onRequest`, `onRoute`, middleware,
	 * or endpoints. Skipped when `onRequest` returns a `Response` directly.
	 * If `onResponse` throws, the error goes through `onError` and default
	 * error handling without invoking `onResponse` again.
	 */
	onResponse?: (response: Response, request: Request) => any | Promise<any>;
	/**
	 * A callback to run before routing a request.
	 *
	 * Returning a `Response` returns it immediately and skips routing and
	 * `onResponse`. Returning a `Request` replaces the request passed
	 * downstream. Throwing sends the error through `onError` and default error
	 * handling, and the resulting error response passes through `onResponse`.
	 */
	onRequest?: (request: Request) => any | Promise<any>;
	/**
	 * A callback to run after a route matches and before the body is parsed.
	 *
	 * Does not run on 404s or when an endpoint is invoked as a function.
	 * Returning a `Response` skips parse, middleware, and the handler; the
	 * response then passes through `onResponse`. Returning a `Request`
	 * replaces the request used for query parsing, the handler,
	 * `onResponse`, and `onError`. The matched route is not recomputed.
	 * Throwing sends the error through `onError` and default error
	 * handling, and the resulting error response passes through `onResponse`.
	 *
	 * The hook does not receive a body. Reading `request.body` here
	 * consumes the stream before parse.
	 */
	onRoute?: (
		request: Request,
		route: {
			path: string;
			method: string;
			params: Record<string, string | undefined>;
			/**
			 * Matched endpoint options (`disableBody`, `maxBodyBytes`, …)
			 */
			options: EndpointOptions;
		},
	) => Request | Response | void | Promise<Request | Response | void>;
	/**
	 * A callback to run when an error is thrown in `onRequest`, `onRoute`,
	 * middleware, an endpoint, or `onResponse`.
	 *
	 * Returning a `Response` uses it as the HTTP response. Throwing an
	 * `APIError` converts it to a `Response`; throwing any other error rejects
	 * the handler. Returning `void` falls back to `throwError`, `APIError`
	 * serialization, or an empty `500` response.
	 *
	 * @param error - the error that was thrown in the router, hooks, or middleware.
	 * @returns a Response object that will be returned to the client.
	 */
	onError?: (
		error: unknown,
		request: Request,
	) => void | Promise<void> | Response | Promise<Response>;
	/**
	 * List of allowed media types (MIME types) for the router
	 *
	 * if provided, only the media types in the list will be allowed to be passed in the body.
	 *
	 * If an endpoint has allowed media types, it will override the router's allowed media types.
	 *
	 * @example
	 * ```ts
	 * const router = createRouter({
	 * 		allowedMediaTypes: ["application/json", "application/x-www-form-urlencoded"],
	 * 	})
	 */
	allowedMediaTypes?: string[];
	/**
	 * Skip trailing slashes
	 *
	 * @default false
	 */
	skipTrailingSlashes?: boolean;
	/**
	 * Open API route configuration
	 */
	openapi?: {
		/**
		 * Disable openapi route
		 *
		 * @default false
		 */
		disabled?: boolean;
		/**
		 * A path to display open api using scalar
		 *
		 * @default "/api/reference"
		 */
		path?: string;
		/**
		 * Scalar Configuration
		 */
		scalar?: {
			/**
			 * Title
			 * @default "Open API Reference"
			 */
			title?: string;
			/**
			 * Description
			 *
			 * @default "Better Call Open API Reference"
			 */
			description?: string;
			/**
			 * Logo URL
			 */
			logo?: string;
			/**
			 * Scalar theme
			 * @default "saturn"
			 */
			theme?: string;
		};
	};
}

export const createRouter = <
	E extends Record<string, Endpoint>,
	Config extends RouterConfig,
>(
	endpoints: E,
	config?: Config,
) => {
	if (!config?.openapi?.disabled) {
		const openapi = {
			path: "/api/reference",
			...config?.openapi,
		};
		//@ts-expect-error
		endpoints["openapi"] = createEndpoint(
			openapi.path,
			{
				method: "GET",
			},
			async (c) => {
				const schema = await generator(endpoints);
				return new Response(getHTML(schema, openapi.scalar), {
					headers: {
						"Content-Type": "text/html",
					},
				});
			},
		);
	}
	const router = createRou3Router<Endpoint>();
	const middlewareRouter = createRou3Router<MiddlewareHandler>();

	for (const endpoint of Object.values(endpoints)) {
		if (!endpoint.options || !endpoint.path) {
			continue;
		}
		if (endpoint.options?.metadata?.SERVER_ONLY) continue;

		const methods = Array.isArray(endpoint.options?.method)
			? endpoint.options.method
			: [endpoint.options?.method];

		for (const method of methods) {
			addRoute(router, method, endpoint.path, endpoint);
		}
	}

	if (config?.routerMiddleware?.length) {
		for (const { path, middleware } of config.routerMiddleware) {
			addRoute(middlewareRouter, "*", path, middleware);
		}
	}

	// Normalize the configured base path once. `basePath` is configuration, not
	// per-request input, so trailing-slash normalization belongs here rather than
	// in the request hot path. An empty result (unset, "/", or all slashes) means
	// "no base path": route on the full pathname.
	const basePath =
		config?.basePath && config.basePath !== "/"
			? config.basePath.replace(/\/+$/, "")
			: "";

	const handleError = async (
		error: unknown,
		request: Request,
	): Promise<Response> => {
		if (config?.onError) {
			try {
				const errorResponse = await config.onError(error, request);

				if (errorResponse instanceof Response) {
					return toResponse(errorResponse);
				}
			} catch (error) {
				if (isAPIError(error)) {
					return toResponse(error);
				}

				throw error;
			}
		}

		if (config?.throwError) {
			throw error;
		}

		if (isAPIError(error)) {
			return toResponse(error);
		}

		console.error(`# SERVER_ERROR: `, error);
		return new Response(null, {
			status: 500,
			statusText: "Internal Server Error",
		});
	};

	const processRequest = async (
		request: Request,
		setActiveRequest?: (request: Request) => void,
	) => {
		const url = new URL(request.url);
		const pathname = url.pathname;
		// Strip `basePath` only when it is a leading, "/"-boundary prefix of the
		// request pathname. A pathname that does not start with the configured
		// basePath is outside this router and resolves to a 404, so a path like
		// "/x/api/test" never reaches "/test". The "/" boundary also rejects a
		// path where basePath is only a leading substring, not a full segment.
		// The previous implementation stripped basePath wherever it occurred
		// (`pathname.split(basePath)`).
		let path: string;
		if (basePath) {
			if (!pathname.startsWith(`${basePath}/`)) {
				return new Response(null, { status: 404, statusText: "Not Found" });
			}
			path = pathname.slice(basePath.length);
		} else {
			path = pathname;
		}

		// Reject empty paths and paths with consecutive slashes.
		if (path.length === 0 || /\/{2,}/.test(path)) {
			return new Response(null, { status: 404, statusText: "Not Found" });
		}

		const route = findRoute(router, request.method, path);
		const hasTrailingSlash = path.endsWith("/");
		const routeHasTrailingSlash = route?.data?.path?.endsWith("/");

		// If the path has a trailing slash and the route doesn't have a trailing slash and skipTrailingSlashes is not set, return 404
		if (
			hasTrailingSlash !== routeHasTrailingSlash &&
			!config?.skipTrailingSlashes
		) {
			return new Response(null, { status: 404, statusText: "Not Found" });
		}
		if (!route?.data)
			return new Response(null, { status: 404, statusText: "Not Found" });

		const handler = route.data;

		const onRouteRes = await config?.onRoute?.(request, {
			path: handler.path,
			method: request.method,
			params: route.params ? { ...route.params } : {},
			options: handler.options,
		});
		if (onRouteRes instanceof Response) {
			return onRouteRes;
		}
		const routedRequest = isRequest(onRouteRes) ? onRouteRes : request;
		if (routedRequest !== request) {
			setActiveRequest?.(routedRequest);
		}

		const query: Record<string, string | string[]> = {};
		const queryParams =
			routedRequest === request
				? url.searchParams
				: new URL(routedRequest.url).searchParams;
		queryParams.forEach((value, key) => {
			if (key in query) {
				if (Array.isArray(query[key])) {
					(query[key] as string[]).push(value);
				} else {
					query[key] = [query[key] as string, value];
				}
			} else {
				query[key] = value;
			}
		});

		// Determine which allowedMediaTypes to use: endpoint-level overrides router-level
		const allowedMediaTypes =
			handler.options.metadata?.allowedMediaTypes || config?.allowedMediaTypes;
		const context = {
			path,
			method: routedRequest.method as "GET",
			headers: routedRequest.headers,
			params: route.params ? { ...route.params } : {},
			request: routedRequest,
			body: handler.options.disableBody
				? undefined
				: await parseBody(
						handler.options.cloneRequest
							? routedRequest.clone()
							: routedRequest,
						{ allowedMediaTypes },
					),
			query,
			_flag: "router" as const,
			asResponse: true,
			// Middleware results merge into this object, so each request needs its own copy.
			context: { ...config?.routerContext },
		};
		const middlewareRoutes = findAllRoutes(middlewareRouter, "*", path);
		if (middlewareRoutes?.length) {
			for (const { data: middleware, params } of middlewareRoutes) {
				const res = await (middleware as Endpoint)({
					...context,
					params: params ? { ...params } : {},
					asResponse: false,
				});

				if (res instanceof Response) return res;
			}
		}

		const response = (await handler(context)) as Response;
		return response;
	};

	return {
		handler: async (request: Request) => {
			let activeRequest = request;
			let response: Response;
			try {
				const onReq = await config?.onRequest?.(request);
				if (onReq instanceof Response) {
					return onReq;
				}
				if (isRequest(onReq)) {
					activeRequest = onReq;
				}
				response = await processRequest(activeRequest, (nextRequest) => {
					activeRequest = nextRequest;
				});
			} catch (error) {
				response = await handleError(error, activeRequest);
			}
			try {
				const onRes = await config?.onResponse?.(response, activeRequest);
				if (onRes instanceof Response) {
					return onRes;
				}
				return response;
			} catch (error) {
				return await handleError(error, activeRequest);
			}
		},
		endpoints,
	};
};

export type Router = ReturnType<typeof createRouter>;
