import { expect, it, vi } from "vitest";

// `zod` is an optional peer dependency: an app without it must still load and serve.
vi.mock("zod", () => {
	throw new Error("Cannot find package 'zod'");
});

it("loads and serves routes, including the OpenAPI reference, without zod", async () => {
	const { createEndpoint, createRouter } = await import("./index");
	const router = createRouter({
		item: createEndpoint("/item", { method: "GET" }, async () => "ok"),
	});

	const response = await router.handler(new Request("http://localhost/item"));
	expect(await response.text()).toBe("ok");

	const reference = await router.handler(
		new Request("http://localhost/api/reference"),
	);
	expect(reference.status).toBe(200);
	expect(await reference.text()).toContain('"/item"');
});
