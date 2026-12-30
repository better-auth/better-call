import { describe, expectTypeOf, it } from "vitest";
import type { InferParam } from "./context";
import type { EndpointContext, EndpointOptions } from "./endpoint";
import type { InferParamPath, InferParamWildCard } from "./helper";
import type { OpenAPIParameter } from "./openapi";

describe("infer param", () => {
	it("empty path", () => {
		expectTypeOf<InferParamPath<"/">>().toEqualTypeOf<{}>();
		expectTypeOf<InferParamWildCard<"/">>().toEqualTypeOf<{}>();
		expectTypeOf<InferParam<"/">>().toEqualTypeOf<
			Record<string, string | undefined> | undefined
		>();
		expectTypeOf<InferParam<never>>().toEqualTypeOf<
			Record<string, string | undefined> | undefined
		>();
		expectTypeOf<InferParam<string>>().toEqualTypeOf<
			Record<string, string | undefined> | undefined
		>();
	});
	it("static path", () => {
		expectTypeOf<InferParamPath<"/static/path">>().toEqualTypeOf<{}>();
		expectTypeOf<InferParamWildCard<"/static/path">>().toEqualTypeOf<{}>();
		expectTypeOf<InferParam<"/static/path">>().toEqualTypeOf<
			Record<string, string | undefined> | undefined
		>();
	});
	it("single param", () => {
		expectTypeOf<InferParamPath<"/user/:id">>().toEqualTypeOf<{ id: string }>();
		expectTypeOf<InferParamWildCard<"/user/:id">>().toEqualTypeOf<{}>();
		expectTypeOf<InferParam<"/user/:id">>().toEqualTypeOf<{ id: string }>();
	});
	it("multiple params", () => {
		expectTypeOf<InferParamPath<"/user/:userId/post/:postId">>().toEqualTypeOf<{
			userId: string;
			postId: string;
		}>();
		expectTypeOf<
			InferParamWildCard<"/user/:userId/post/:postId">
		>().toEqualTypeOf<{}>();
		expectTypeOf<InferParam<"/user/:userId/post/:postId">>().toEqualTypeOf<{
			userId: string;
			postId: string;
		}>();
	});
	it("wildcard param", () => {
		expectTypeOf<InferParamPath<"/files/*">>().toEqualTypeOf<{}>();
		expectTypeOf<InferParamWildCard<"/files/*">>().toEqualTypeOf<{
			_: string;
		}>();
		expectTypeOf<InferParam<"/files/*">>().toEqualTypeOf<{
			"0": string | undefined;
		}>();
		expectTypeOf<InferParam<"/files/*/">>().toEqualTypeOf<{
			"0": string | undefined;
		}>();
		expectTypeOf<InferParam<"/file-*-*.png">>().toEqualTypeOf<{
			"0": string;
			"1": string;
		}>();
		expectTypeOf<InferParam<"/files/**">>().toEqualTypeOf<{ _: string }>();
		expectTypeOf<InferParam<"/files/**:path">>().toEqualTypeOf<{
			path: string;
		}>();
	});
	it("params with a modifier", () => {
		expectTypeOf<InferParam<"/items/:id?">>().toEqualTypeOf<{
			id: string | undefined;
		}>();
		expectTypeOf<InferParam<"/files/:path+">>().toEqualTypeOf<{
			path: string;
		}>();
		expectTypeOf<InferParam<"/files/:path*">>().toEqualTypeOf<{
			path: string | undefined;
		}>();
		expectTypeOf<InferParam<"/user/:userId/files/:path*">>().toEqualTypeOf<{
			userId: string;
			path: string | undefined;
		}>();
	});
	it("mixed params", () => {
		expectTypeOf<InferParamPath<"/user/:userId/files/*">>().toEqualTypeOf<{
			userId: string;
		}>();
		expectTypeOf<InferParamWildCard<"/user/:userId/files/*">>().toEqualTypeOf<{
			_: string;
		}>();
		expectTypeOf<InferParam<"/user/:userId/files/*">>().toEqualTypeOf<{
			userId: string;
			"0": string | undefined;
		}>();
	});
});

describe("endpoint context", () => {
	it("preserves explicit context with generic endpoint options", () => {
		type Context = EndpointContext<
			string,
			EndpointOptions,
			{ adapter: object }
		>["context"];

		expectTypeOf<Context>().not.toBeAny();
		expectTypeOf<Context>().toMatchTypeOf<{ adapter: object }>();
	});

	it("widens route-specific paths without losing inferred params", () => {
		const widenContext = <
			Path extends string,
			Options extends EndpointOptions,
			Context extends object,
		>(
			context: EndpointContext<Path, Options, Context>,
		): EndpointContext<string, Options, Context, InferParam<string>> => context;

		expectTypeOf(widenContext).toBeFunction();
	});
});

/**
 * @see https://github.com/better-auth/better-auth/issues/10213
 */
describe("openapi metadata under exactOptionalPropertyTypes", () => {
	it("accepts the parameter shape emitted for a mixed-shape literal", () => {
		// A library built without exactOptionalPropertyTypes emits a mixed-shape
		// `parameters` literal as a union whose members carry `prop?: undefined`.
		type EmittedParameters = (
			| {
					name: string;
					in: "query";
					schema: { type: "string"; format?: undefined; items?: undefined };
			  }
			| {
					name: string;
					in: "query";
					schema: { type: "string"; format: string; items?: undefined };
			  }
			| {
					name: string;
					in: "query";
					schema: {
						type: "array";
						format?: undefined;
						items: { type: "string" };
					};
			  }
		)[];
		expectTypeOf<EmittedParameters>().toExtend<OpenAPIParameter[]>();
		expectTypeOf<{
			openapi: { parameters: EmittedParameters; description?: undefined };
		}>().toExtend<NonNullable<EndpointOptions["metadata"]>>();
	});
});
