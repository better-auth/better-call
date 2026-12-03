import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createEndpoint } from "./endpoint";
import { generator } from "./openapi";

describe("openapi generator", () => {
	it("documents zod query and body schemas", async () => {
		const endpoints = {
			search: createEndpoint(
				"/search",
				{
					method: "GET",
					query: z.object({
						filter: z.object({ tag: z.string() }).describe("Filter"),
						q: z.string(),
					}),
				},
				async () => "ok",
			),
			create: createEndpoint(
				"/items",
				{
					method: "POST",
					body: z.object({
						item: z.object({ name: z.string() }).describe("Item"),
						extra: z.object({ note: z.string() }).optional(),
						count: z.number(),
					}),
				},
				async () => "ok",
			),
			update: createEndpoint(
				"/items/:id",
				{
					method: "POST",
					body: z.object({ item: z.object({ name: z.string() }) }).optional(),
				},
				async () => "ok",
			),
		};
		const { paths } = await generator(endpoints);
		expect(paths["/search"]?.get?.parameters).toEqual([
			{
				name: "filter",
				in: "query",
				schema: { type: "object", description: "Filter" },
			},
		]);
		expect(paths["/items"]?.post?.requestBody).toEqual({
			required: true,
			content: {
				"application/json": {
					schema: {
						type: "object",
						properties: { item: { type: "object", description: "Item" } },
						required: ["item"],
					},
				},
			},
		});
		expect(paths["/items/:id"]?.post?.requestBody).toEqual({
			content: {
				"application/json": { schema: { type: "object", properties: {} } },
			},
		});
	});
});
