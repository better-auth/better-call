import type { ZodObject, ZodOptional, ZodType } from "zod";
import type { Endpoint, EndpointOptions } from "./endpoint";

export type OpenAPISchemaType =
	| "string"
	| "number"
	| "integer"
	| "boolean"
	| "array"
	| "object";

export interface OpenAPIParameter {
	in: "query" | "path" | "header" | "cookie";
	name?: string | undefined;
	description?: string | undefined;
	required?: boolean | undefined;
	schema?:
		| {
				type: OpenAPISchemaType;
				format?: string | undefined;
				items?:
					| {
							type: OpenAPISchemaType;
					  }
					| undefined;
				enum?: string[] | undefined;
				minLength?: number | undefined;
				description?: string | undefined;
				default?: string | undefined;
				example?: string | undefined;
		  }
		| undefined;
}

export interface Path {
	get?:
		| {
				tags?: string[] | undefined;
				operationId?: string | undefined;
				description?: string | undefined;
				security?: [{ bearerAuth: string[] }] | undefined;
				parameters?: OpenAPIParameter[] | undefined;
				responses?:
					| {
							[key in string]: {
								description?: string | undefined;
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
							};
					  }
					| undefined;
		  }
		| undefined;
	post?:
		| {
				tags?: string[] | undefined;
				operationId?: string | undefined;
				description?: string | undefined;
				security?: [{ bearerAuth: string[] }] | undefined;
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
							[key in string]: {
								description?: string | undefined;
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
							};
					  }
					| undefined;
		  }
		| undefined;
}
const paths: Record<string, Path> = {};

function getTypeFromZodType(zodType: ZodType<any>) {
	switch (zodType.constructor.name) {
		case "ZodString":
			return "string";
		case "ZodNumber":
			return "number";
		case "ZodBoolean":
			return "boolean";
		case "ZodObject":
			return "object";
		case "ZodArray":
			return "array";
		default:
			return "string";
	}
}

// `zod` is an optional peer, so this module must not import it at runtime. A zod 4 class's
// `instanceof` checks the instance's traits, which is what these do.
function isZodObject(value: unknown): value is ZodObject {
	return hasZodTrait(value, "ZodObject");
}

function isZodOptional(value: unknown): value is ZodOptional {
	return hasZodTrait(value, "ZodOptional");
}

function hasZodTrait(value: unknown, trait: string): boolean {
	return (
		(
			value as { _zod?: { traits?: Set<string> } } | null | undefined
		)?._zod?.traits?.has(trait) === true
	);
}

function getParameters(options: EndpointOptions) {
	const parameters: OpenAPIParameter[] = [];
	if (options.metadata?.openapi?.parameters) {
		parameters.push(...options.metadata.openapi.parameters);
		return parameters;
	}
	if (isZodObject(options.query)) {
		Object.entries(options.query.shape).forEach(([key, value]) => {
			if (isZodObject(value)) {
				parameters.push({
					name: key,
					in: "query",
					schema: {
						type: getTypeFromZodType(value),
						...("minLength" in value && value.minLength
							? {
									minLength: value.minLength as number,
								}
							: {}),
						description: value.description,
					},
				});
			}
		});
	}
	return parameters;
}

function getRequestBody(options: EndpointOptions): any {
	if (options.metadata?.openapi?.requestBody) {
		return options.metadata.openapi.requestBody;
	}
	if (!options.body) return undefined;
	if (isZodObject(options.body) || isZodOptional(options.body)) {
		// @ts-expect-error
		const shape = options.body.shape;
		if (!shape) return undefined;
		const properties: Record<string, any> = {};
		const required: string[] = [];
		Object.entries(shape).forEach(([key, value]) => {
			if (isZodObject(value)) {
				properties[key] = {
					type: getTypeFromZodType(value),
					description: value.description,
				};
				if (!isZodOptional(value)) {
					required.push(key);
				}
			}
		});
		return {
			required: isZodOptional(options.body)
				? false
				: options.body
					? true
					: false,
			content: {
				"application/json": {
					schema: {
						type: "object",
						properties,
						required,
					},
				},
			},
		};
	}
	return undefined;
}

function getResponse(responses?: Record<string, any>) {
	return {
		"400": {
			content: {
				"application/json": {
					schema: {
						type: "object",
						properties: {
							message: {
								type: "string",
							},
						},
						required: ["message"],
					},
				},
			},
			description:
				"Bad Request. Usually due to missing parameters, or invalid parameters.",
		},
		"401": {
			content: {
				"application/json": {
					schema: {
						type: "object",
						properties: {
							message: {
								type: "string",
							},
						},
						required: ["message"],
					},
				},
			},
			description: "Unauthorized. Due to missing or invalid authentication.",
		},
		"403": {
			content: {
				"application/json": {
					schema: {
						type: "object",
						properties: {
							message: {
								type: "string",
							},
						},
					},
				},
			},
			description:
				"Forbidden. You do not have permission to access this resource or to perform this action.",
		},
		"404": {
			content: {
				"application/json": {
					schema: {
						type: "object",
						properties: {
							message: {
								type: "string",
							},
						},
					},
				},
			},
			description: "Not Found. The requested resource was not found.",
		},
		"429": {
			content: {
				"application/json": {
					schema: {
						type: "object",
						properties: {
							message: {
								type: "string",
							},
						},
					},
				},
			},
			description:
				"Too Many Requests. You have exceeded the rate limit. Try again later.",
		},
		"500": {
			content: {
				"application/json": {
					schema: {
						type: "object",
						properties: {
							message: {
								type: "string",
							},
						},
					},
				},
			},
			description:
				"Internal Server Error. This is a problem with the server that you cannot fix.",
		},
		...responses,
	} as any;
}

export async function generator(
	endpoints: Record<string, Endpoint>,
	config?: {
		url: string;
	},
) {
	const components = {
		schemas: {},
	};

	Object.entries(endpoints).forEach(([_, value]) => {
		const options = value.options as EndpointOptions;
		if (!value.path || options.metadata?.SERVER_ONLY) return;
		if (options.method === "GET") {
			paths[value.path] = {
				get: {
					tags: ["Default", ...(options.metadata?.openapi?.tags || [])],
					description: options.metadata?.openapi?.description,
					operationId: options.metadata?.openapi?.operationId,
					security: [
						{
							bearerAuth: [],
						},
					],
					parameters: getParameters(options),
					responses: getResponse(options.metadata?.openapi?.responses),
				},
			};
		}

		if (options.method === "POST") {
			const body = getRequestBody(options);
			paths[value.path] = {
				post: {
					tags: ["Default", ...(options.metadata?.openapi?.tags || [])],
					description: options.metadata?.openapi?.description,
					operationId: options.metadata?.openapi?.operationId,
					security: [
						{
							bearerAuth: [],
						},
					],
					parameters: getParameters(options),
					...(body
						? { requestBody: body }
						: {
								requestBody: {
									//set body none
									content: {
										"application/json": {
											schema: {
												type: "object",
												properties: {},
											},
										},
									},
								},
							}),
					responses: getResponse(options.metadata?.openapi?.responses),
				},
			};
		}
	});

	const res = {
		openapi: "3.1.1",
		info: {
			title: "Better Auth",
			description: "API Reference for your Better Auth Instance",
			version: "1.1.0",
		},
		components,
		security: [
			{
				apiKeyCookie: [],
			},
		],
		servers: [
			{
				url: config?.url,
			},
		],
		tags: [
			{
				name: "Default",
				description:
					"Default endpoints that are included with Better Auth by default. These endpoints are not part of any plugin.",
			},
		],
		paths,
	};
	return res;
}

export const getHTML = (
	apiReference: Record<string, any>,
	config?: {
		logo?: string;
		theme?: string;
		title?: string;
		description?: string;
	},
) => `<!doctype html>
<html>
  <head>
    <title>Scalar API Reference</title>
    <meta charset="utf-8" />
    <meta
      name="viewport"
      content="width=device-width, initial-scale=1" />
  </head>
  <body>
    <script
      id="api-reference"
      type="application/json">
    ${JSON.stringify(apiReference)}
    </script>
	 <script>
      var configuration = {
	  	favicon: ${config?.logo ? `data:image/svg+xml;utf8,${encodeURIComponent(config.logo)}` : undefined} ,
	   	theme: ${config?.theme || "saturn"},
        metaData: {
			title: ${config?.title || "Open API Reference"},
			description: ${config?.description || "Better Call Open API"},
		}
      }
      document.getElementById('api-reference').dataset.configuration =
        JSON.stringify(configuration)
    </script>
	  <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference"></script>
  </body>
</html>`;
