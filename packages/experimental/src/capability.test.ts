import { describe, expect, expectTypeOf, it } from "vitest";
import {
	type ActiveCapability,
	CAPABILITY_DENIED,
	type Capability,
	capabilities,
	createCapabilityModel,
	formatTarget,
	type HeldCapabilities,
	inferKind,
	isResource,
	matchesGlob,
	op,
	parseTarget,
	resource,
	satisfies,
} from "./capability";
import { FnError, ValidationError } from "./error";
import { v } from "./index";
import { createRouter, http } from "./plugins/http";

const user = resource({
	id: "user",
	operations: { create: op(), get: op(), update: op(), delete: op() },
});
const session = resource({
	id: "session",
	parent: { resource: "user", field: "userId" },
	operations: { create: op(), list: op(), get: op(), revoke: op() },
});
const token = resource({
	id: "token",
	parent: { resource: "session", field: "sessionId" },
	operations: { get: op(), rotate: op({ kind: "mutator" }) },
});
const org = resource({ id: "org", operations: { get: op() } });
const invitation = resource({
	id: "invitation",
	parent: { resource: "org", field: "orgId" },
	operations: {
		create: op({
			input: { orgId: v.string(), role: v.string(), email: v.string() },
		}),
		list: op(),
		revoke: op(),
	},
});

const model = createCapabilityModel([user, session, token, org, invitation]);

const rows: Record<string, Record<string, Record<string, unknown>>> = {
	user: { u1: { id: "u1" }, u2: { id: "u2" } },
	session: {
		s1: { id: "s1", userId: "u1" },
		s2: { id: "s2", userId: "u1" },
		s3: { id: "s3", userId: "u2" },
	},
	token: { t1: { id: "t1", sessionId: "s1" } },
	org: { o1: { id: "o1" } },
	invitation: { i1: { id: "i1", orgId: "o1" } },
};
const loads: string[] = [];
const load = (res: string, id: string) => {
	loads.push(`${res}:${id}`);
	return rows[res]?.[id] ?? null;
};
const row = (res: string, id: string) => {
	const found = rows[res]?.[id];
	if (!found) throw new Error(`no ${res} ${id}`);
	return found;
};

let n = 0;
const cap = (
	target: string,
	access: Capability["access"],
	extra: Partial<Capability> = {},
): Capability => ({
	id: `cap_${++n}`,
	holder: "agent",
	target,
	access,
	...extra,
});
const holding = (...capabilities: Capability[]): HeldCapabilities => ({
	holder: "agent",
	capabilities,
});

const allows = async (
	held: HeldCapabilities,
	request: Parameters<typeof model.check>[1],
) => (await model.check(held, request, { load })) !== null;

describe("operations", () => {
	it("infers the kind from the leading verb", () => {
		expect(inferKind("runCommand")).toBe("mutator");
		expect(inferKind("createUser")).toBe("constructor");
		expect(inferKind("list")).toBe("accessor");
		expect(inferKind("revoke_all")).toBe("destructor");
		expect(inferKind("issueToken")).toBe(null);
		expect(inferKind("Create")).toBe(null);
	});

	it("resolves ops with keys, kinds and scopes", () => {
		expect(session.operations.revoke).toEqual({
			name: "revoke",
			resource: "session",
			key: "revoke:session",
			kind: "destructor",
			scope: "instance",
			description: undefined,
			input: undefined,
		});
		expect(session.operations.create.scope).toBe("collection");
		expect(session.operations.list.scope).toBe("collection");
		expect(token.operations.rotate.kind).toBe("mutator");
		expect(
			resource({
				id: "x",
				operations: { archive: op({ kind: "mutator", scope: "collection" }) },
			}).operations.archive.scope,
		).toBe("collection");
		expect(model.op("revoke:session")).toBe(session.operations.revoke);
		expect(model.op("nope:session")).toBe(null);
		expect(isResource(session)).toBe(true);
		expect(isResource({ id: "session" })).toBe(false);
	});

	it("types scopes from the name", () => {
		expectTypeOf(session.operations.create.scope).toEqualTypeOf<"collection">();
		expectTypeOf(session.operations.list.scope).toEqualTypeOf<"collection">();
		expectTypeOf(session.operations.revoke.scope).toEqualTypeOf<"instance">();
	});

	it("refuses an unknown verb without a kind", () => {
		expect(() =>
			resource({ id: "x", operations: { issueToken: op() } }),
		).toThrow(/pass `kind`/);
		expect(() =>
			resource({
				id: "x",
				operations: { issueToken: op({ kind: "constructor" }) },
			}),
		).not.toThrow();
	});

	it("refuses an unknown parent or a cycle", () => {
		expect(() =>
			createCapabilityModel([
				resource({ id: "a", parent: { resource: "b", field: "bId" } }),
			]),
		).toThrow(/unknown parent/);
		expect(() =>
			createCapabilityModel([
				resource({ id: "a", parent: { resource: "b", field: "bId" } }),
				resource({ id: "b", parent: { resource: "a", field: "aId" } }),
			]),
		).toThrow(/cycle/);
	});
});

describe("targets", () => {
	it("parses resource:field:value, the value taking the rest", () => {
		expect(parseTarget("session:userId:u1")).toEqual({
			resource: "session",
			field: "userId",
			value: "u1",
		});
		expect(parseTarget("doc:id:a:b").value).toBe("a:b");
		expect(formatTarget(parseTarget("doc:id:a:b"))).toBe("doc:id:a:b");
		for (const bad of [
			"session",
			"session:id",
			"session:id:",
			":id:x",
			"a::x",
		]) {
			expect(() => parseTarget(bad)).toThrow(ValidationError);
		}
	});

	it("validates the resource and field against the model", () => {
		expect(model.validateTarget("session:userId:u1").field).toBe("userId");
		expect(model.validateTarget("session:id:s1").field).toBe("id");
		expect(() => model.validateTarget("nope:id:x")).toThrow(ValidationError);
		expect(() => model.validateTarget("session:orgId:x")).toThrow(
			ValidationError,
		);
		expect(() => model.validateTarget("user:userId:x")).toThrow(
			ValidationError,
		);
	});
});

describe("validateAccess", () => {
	const ok = (target: string, access: Capability["access"]) =>
		expect(model.validateAccess(target, access)).resolves.toBeUndefined();
	const bad = (
		target: string,
		access: Capability["access"],
		message?: RegExp,
	) =>
		expect(model.validateAccess(target, access)).rejects.toThrow(
			message ?? ValidationError,
		);

	it("accepts each entry form", async () => {
		await ok("user:id:u1", [
			"accessor",
			"destructor:session",
			"revoke:session",
			"get",
			"get:token",
		]);
		await ok("session:userId:u1", ["create", "list", "revoke"]);
	});

	it("refuses unknown ops, kinds and resources", async () => {
		await bad("user:id:u1", ["nope"], /no operation "nope"/);
		await bad("user:id:u1", ["nope:session"], /no operation/);
		await bad("user:id:u1", ["accessor:nope"], /unknown resource/);
		await bad("user:id:u1", ["a:b:c"]);
		await bad("user:id:u1", [{} as never]);
		await bad("user:id:u1", [], /allows nothing/);
	});

	it("refuses entries outside the target", async () => {
		await bad("session:id:s1", ["get:user"], /not "session" or inside it/);
		await bad("session:id:s1", ["accessor:user"]);
		await bad("session:id:s1", ["delete"], /no operation/);
	});

	it("refuses entries that allow nothing under the target", async () => {
		// An id target holds its row: creating siblings is not in it.
		await bad("session:id:s1", ["create"], /allows nothing/);
		await bad("session:id:s1", ["constructor:session"], /allows nothing/);
		await bad("user:id:u1", ["constructor:user"], /allows nothing/);
		await bad("token:id:t1", ["constructor"], /allows nothing/);
		await ok("user:id:u1", ["constructor"]);
	});

	it("puts caveats on single-op entries only, on declared fields", async () => {
		await ok("org:id:o1", [
			{
				operation: "create:invitation",
				lock: { orgId: "o1", role: "member" },
				constrain: { email: { glob: "*@acme.com" } },
			},
		]);
		await bad(
			"org:id:o1",
			[{ operation: "constructor", lock: { role: "member" } }],
			/single operation/,
		);
		await bad(
			"org:id:o1",
			[{ operation: "create:invitation", lock: { nope: "x" } }],
			/no input field "nope"/,
		);
		await bad(
			"org:id:o1",
			[{ operation: "create:invitation", constrain: { nope: { oneOf: [1] } } }],
			/no input field "nope"/,
		);
		await bad("org:id:o1", [
			{ operation: "create:invitation", lock: { role: 1 } },
		]);
		await bad(
			"org:id:o1",
			[
				{
					operation: "create:invitation",
					lock: { role: "a" },
					constrain: { role: { oneOf: ["a", "b"] } },
				},
			],
			/locked or constrained, not both/,
		);
	});

	it("takes grants on constructor entries, checked against what they create", async () => {
		await ok("user:id:u1", [
			{ operation: "create:session", grants: ["revoke", "accessor"] },
		]);
		await ok("session:userId:u1", [
			{ operation: "create", grants: ["get", "get:token"] },
		]);
		await bad(
			"user:id:u1",
			[{ operation: "revoke:session", grants: ["revoke"] }],
			/allows a constructor/,
		);
		// Bare names in grants are the created session's ops.
		await bad(
			"user:id:u1",
			[{ operation: "create:session", grants: ["delete"] }],
			/"session" has no operation "delete"/,
		);
		await bad(
			"user:id:u1",
			[{ operation: "create:session", grants: ["create"] }],
			/allows nothing/,
		);
	});
});

describe("check", () => {
	it("bare kinds allow that kind on the target and everything in it", async () => {
		const held = holding(cap("user:id:u1", ["destructor"]));
		expect(
			await allows(held, {
				op: "revoke:session",
				instance: row("session", "s1"),
			}),
		).toBe(true);
		expect(
			await allows(held, { op: "delete:user", instance: row("user", "u1") }),
		).toBe(true);
		expect(
			await allows(held, {
				op: "revoke:session",
				instance: row("session", "s3"),
			}),
		).toBe(false);
		expect(
			await allows(held, { op: "get:session", instance: row("session", "s1") }),
		).toBe(false);
	});

	it("walks the parent chain through loads, cached per call", async () => {
		loads.length = 0;
		const held = holding(
			cap("user:id:u1", ["accessor"]),
			cap("user:id:u1", ["get:token"]),
		);
		expect(
			await allows(held, { op: "get:token", instance: row("token", "t1") }),
		).toBe(true);
		expect(loads).toEqual(["session:s1", "user:u1"]);
	});

	it("kind:resource and op:resource name one resource", async () => {
		const byKind = holding(cap("user:id:u1", ["destructor:session"]));
		expect(
			await allows(byKind, {
				op: "revoke:session",
				instance: row("session", "s2"),
			}),
		).toBe(true);
		expect(
			await allows(byKind, { op: "delete:user", instance: row("user", "u1") }),
		).toBe(false);
		const byOp = holding(cap("user:id:u1", ["get:session"]));
		expect(
			await allows(byOp, { op: "get:session", instance: row("session", "s1") }),
		).toBe(true);
		expect(
			await allows(byOp, { op: "get:user", instance: row("user", "u1") }),
		).toBe(false);
	});

	it("bare names act on the target only (depth 0)", async () => {
		const held = holding(
			cap("user:id:u1", ["get"]),
			cap("session:id:s1", ["revoke"]),
		);
		expect(
			await allows(held, { op: "get:user", instance: row("user", "u1") }),
		).toBe(true);
		expect(
			await allows(held, { op: "get:session", instance: row("session", "s1") }),
		).toBe(false);
		expect(
			await allows(held, {
				op: "revoke:session",
				instance: row("session", "s1"),
			}),
		).toBe(true);
		expect(
			await allows(held, {
				op: "revoke:session",
				instance: row("session", "s2"),
			}),
		).toBe(false);
	});

	it("collection targets cover every row under the parent, and its collection ops", async () => {
		const held = holding(
			cap("session:userId:u1", ["revoke", "create", "list"]),
		);
		for (const id of ["s1", "s2"]) {
			expect(
				await allows(held, {
					op: "revoke:session",
					instance: row("session", id),
				}),
			).toBe(true);
		}
		expect(
			await allows(held, {
				op: "revoke:session",
				instance: row("session", "s3"),
			}),
		).toBe(false);
		expect(
			await allows(held, { op: "create:session", parent: row("user", "u1") }),
		).toBe(true);
		expect(
			await allows(held, { op: "list:session", parent: row("user", "u1") }),
		).toBe(true);
		expect(
			await allows(held, { op: "create:session", parent: row("user", "u2") }),
		).toBe(false);
	});

	it("skips expired capabilities", async () => {
		const held = holding(cap("user:id:u1", ["accessor"], { expiresAt: 1000 }));
		const request = { op: "get:user", instance: row("user", "u1") };
		expect(await model.check(held, request, { load, now: 999 })).not.toBe(null);
		expect(await model.check(held, request, { load, now: 1000 })).toBe(null);
	});

	it("throws on a malformed request, not on a refusal", async () => {
		const held = holding();
		await expect(
			model.check(held, { op: "nope:user", instance: {} }, { load }),
		).rejects.toThrow(ValidationError);
		await expect(
			model.check(
				held,
				{ op: "create:session", instance: { id: "x" } },
				{ load },
			),
		).rejects.toThrow(/collection op/);
		await expect(
			model.check(held, { op: "get:user", instance: {} }, { load }),
		).rejects.toThrow(/needs an id/);
		expect(
			await model.check(
				held,
				{ op: "get:user", instance: { id: "u1" } },
				{ load },
			),
		).toBe(null);
	});

	describe("caveats", () => {
		const invite = cap("org:id:o1", [
			{
				operation: "create:invitation",
				lock: { orgId: "o1", role: "member" },
				constrain: { email: { glob: "*@acme.com" } },
			},
		]);
		const create = (input: unknown) =>
			model.check(
				holding(invite),
				{ op: "create:invitation", parent: row("org", "o1"), input },
				{ load },
			);

		it("fills locked fields", async () => {
			const result = await create({ email: "dave@acme.com" });
			expect(result?.input).toEqual({
				orgId: "o1",
				role: "member",
				email: "dave@acme.com",
			});
			expect(result?.matched.map((m) => m.capability.id)).toEqual([invite.id]);
		});

		it("refuses a lock sent with another value, or a broken rule", async () => {
			expect(await create({ email: "dave@acme.com", role: "owner" })).toBe(
				null,
			);
			expect(await create({ email: "x@evil.com" })).toBe(null);
			expect(await create({})).toBe(null);
			expect(await create("nope")).toBe(null);
		});

		it("prefers an entry without caveats, leaving the input as sent", async () => {
			const open = cap("org:id:o1", ["create:invitation"]);
			const result = await model.check(
				holding(invite, open),
				{
					op: "create:invitation",
					parent: row("org", "o1"),
					input: { email: "x@evil.com" },
				},
				{ load },
			);
			expect(result?.input).toEqual({ email: "x@evil.com" });
			expect(result?.matched.map((m) => m.capability.id)).toEqual([open.id]);
		});
	});

	describe("constructor grants", () => {
		it("a bare constructor entry grants nothing on what it creates", async () => {
			const result = await model.check(
				holding(cap("user:id:u1", ["create:session"])),
				{ op: "create:session", parent: row("user", "u1") },
				{ load },
			);
			expect(result?.created({ id: "s9" })).toEqual([]);
		});

		it("grants hand out access on the new instance", async () => {
			const parent = cap(
				"user:id:u1",
				[{ operation: "create:session", grants: ["revoke", "accessor"] }],
				{ expiresAt: 5000 },
			);
			const result = await model.check(
				holding(parent),
				{ op: "create:session", parent: row("user", "u1") },
				{ load, now: 0 },
			);
			expect(result?.created({ id: "s9" })).toEqual([
				{
					holder: "agent",
					target: "session:id:s9",
					access: ["revoke", "accessor"],
					parents: [parent.id],
					expiresAt: 5000,
				},
			]);
		});

		it("only constructors produce grants", async () => {
			const result = await model.check(
				holding(cap("user:id:u1", ["accessor"])),
				{ op: "get:user", instance: row("user", "u1") },
				{ load },
			);
			expect(result?.created({ id: "x" })).toEqual([]);
		});
	});
});

describe("delegate", () => {
	const delegate = (
		held: HeldCapabilities,
		target: string,
		access: Capability["access"],
		expiresAt?: number | null,
	) =>
		model.delegate(
			held,
			{ target, access, ...(expiresAt === undefined ? {} : { expiresAt }) },
			{ load, now: 0 },
		);

	it("narrows to a row inside the target", async () => {
		const parent = cap("user:id:u1", ["accessor", "destructor:session"]);
		await expect(
			delegate(holding(parent), "session:id:s1", ["revoke", "get"]),
		).resolves.toEqual({ parents: [parent.id], expiresAt: null });
		await expect(
			delegate(holding(parent), "session:userId:u1", ["revoke", "list"]),
		).resolves.toEqual({ parents: [parent.id], expiresAt: null });
		await expect(
			delegate(holding(parent), "user:id:u1", ["get:token"]),
		).resolves.toEqual({ parents: [parent.id], expiresAt: null });
	});

	it("refuses a wider target", async () => {
		const one = holding(cap("session:id:s1", ["revoke"]));
		await expect(
			delegate(one, "session:userId:u1", ["revoke"]),
		).rejects.toThrow(/"revoke:session" is not held/);
		await expect(
			delegate(holding(cap("user:id:u1", ["accessor"])), "user:id:u2", ["get"]),
		).rejects.toThrow(ValidationError);
		// A specific parent's rows don't cover a grandchild collection.
		await expect(
			delegate(holding(cap("token:sessionId:s1", ["get"])), "user:id:u1", [
				"get:token",
			]),
		).rejects.toThrow(/"get:token" is not held/);
	});

	it("refuses a wider kind", async () => {
		await expect(
			delegate(holding(cap("user:id:u1", ["revoke:session"])), "user:id:u1", [
				"destructor",
			]),
		).rejects.toThrow(/"delete:user" is not held/);
	});

	it("refuses a target that does not exist", async () => {
		await expect(
			delegate(holding(cap("user:id:u1", ["accessor"])), "session:id:nope", [
				"get",
			]),
		).rejects.toThrow(/does not exist/);
	});

	it("validates the child access first", async () => {
		await expect(
			delegate(holding(cap("user:id:u1", ["accessor"])), "session:id:s1", [
				"create",
			]),
		).rejects.toThrow(/allows nothing/);
	});

	it("ignores expired held capabilities", async () => {
		await expect(
			delegate(
				holding(cap("user:id:u1", ["accessor"], { expiresAt: 0 })),
				"session:id:s1",
				["get"],
			),
		).rejects.toThrow(ValidationError);
	});

	describe("grants", () => {
		const child = [{ operation: "create:session", grants: ["revoke"] }];

		it("refuses grants the delegator doesn't hold", async () => {
			await expect(
				delegate(
					holding(cap("user:id:u1", ["create:session"])),
					"user:id:u1",
					child,
				),
			).rejects.toThrow(
				/"revoke:session" is not held under "session:id:<new>"/,
			);
		});

		it("accepts grants covered by access on the new instance", async () => {
			const a = cap("user:id:u1", ["create:session"]);
			const b = cap("user:id:u1", ["destructor:session"]);
			await expect(
				delegate(holding(a, b), "user:id:u1", child),
			).resolves.toEqual({ parents: [a.id, b.id], expiresAt: null });
		});

		it("accepts grants covered by a held constructor's grants", async () => {
			const a = cap("user:id:u1", [
				{ operation: "create:session", grants: ["revoke", "get"] },
			]);
			await expect(delegate(holding(a), "user:id:u1", child)).resolves.toEqual({
				parents: [a.id],
				expiresAt: null,
			});
			await expect(
				delegate(holding(a), "session:userId:u1", [
					{ operation: "create", grants: ["get"] },
				]),
			).resolves.toEqual({ parents: [a.id], expiresAt: null });
			await expect(
				delegate(holding(a), "user:id:u1", [
					{ operation: "create:session", grants: ["accessor"] },
				]),
			).rejects.toThrow(/"get:token" is not held/);
		});
	});

	describe("caveats", () => {
		const parent = cap("org:id:o1", [
			{
				operation: "create:invitation",
				lock: { orgId: "o1" },
				constrain: { email: { glob: "*@acme.com" } },
			},
		]);
		const held = holding(parent);

		it("accepts kept locks and kept or tightened rules", async () => {
			await expect(
				delegate(held, "org:id:o1", [
					{
						operation: "create:invitation",
						lock: { orgId: "o1", role: "member" },
						constrain: { email: { oneOf: ["a@acme.com"] } },
					},
				]),
			).resolves.toEqual({ parents: [parent.id], expiresAt: null });
			await expect(
				delegate(held, "org:id:o1", [
					{
						operation: "create:invitation",
						lock: { orgId: "o1", email: "dave@acme.com" },
					},
				]),
			).resolves.toBeDefined();
		});

		it("refuses widening", async () => {
			for (const entry of [
				"create:invitation",
				"constructor",
				{
					operation: "create:invitation",
					constrain: { email: { glob: "*@acme.com" } },
				},
				{ operation: "create:invitation", lock: { orgId: "o2" } },
				{
					operation: "create:invitation",
					lock: { orgId: "o1" },
					constrain: { email: { glob: "*" } },
				},
			]) {
				await expect(delegate(held, "org:id:o1", [entry])).rejects.toThrow(
					/"create:invitation" (with these caveats )?is not held/,
				);
			}
		});

		it("a held entry without caveats covers caveated children", async () => {
			const open = cap("org:id:o1", ["constructor"]);
			await expect(
				delegate(holding(parent, open), "org:id:o1", [
					{ operation: "create:invitation", lock: { orgId: "o2" } },
				]),
			).resolves.toEqual({ parents: [open.id], expiresAt: null });
		});
	});

	it("chooses only the parents it uses, and caps expiry", async () => {
		const reader = cap("user:id:u1", ["accessor"], { expiresAt: 9000 });
		const revoker = cap("user:id:u1", ["destructor:session"], {
			expiresAt: 4000,
		});
		const stranger = cap("user:id:u2", ["accessor"]);
		const held = holding(stranger, reader, revoker);
		await expect(delegate(held, "session:id:s1", ["get"])).resolves.toEqual({
			parents: [reader.id],
			expiresAt: 9000,
		});
		await expect(
			delegate(held, "session:id:s1", ["get"], 3000),
		).resolves.toEqual({ parents: [reader.id], expiresAt: 3000 });
		await expect(
			delegate(held, "session:id:s1", ["get", "revoke"], null),
		).resolves.toEqual({ parents: [reader.id, revoker.id], expiresAt: 4000 });
	});
});

describe("handle", () => {
	const held = holding(
		cap("session:userId:u1", ["revoke", "create", "list"]),
		cap("org:id:o1", [
			{ operation: "create:invitation", lock: { orgId: "o1", role: "member" } },
		]),
	);
	const h = model.handle(held, { load });

	it("checks instance ops", async () => {
		await expect(
			h.session(row("session", "s1")).revoke(),
		).resolves.toMatchObject({
			input: undefined,
		});
		const refused = await h
			.session(row("session", "s3"))
			.revoke()
			.catch((e: unknown) => e);
		expect(refused).toBeInstanceOf(FnError);
		expect(refused).toMatchObject({ tag: CAPABILITY_DENIED, status: 403 });
	});

	it("checks a child's collection ops under a parent row", async () => {
		await expect(
			h.user(row("user", "u1")).session.create(),
		).resolves.toBeDefined();
		await expect(
			h.user(row("user", "u1")).session.list(),
		).resolves.toBeDefined();
		await expect(
			h.user(row("user", "u2")).session.list(),
		).rejects.toMatchObject({
			tag: CAPABILITY_DENIED,
		});
		const result = await h
			.org(row("org", "o1"))
			.invitation.create({ email: "a@b.c" });
		expect(result.input).toEqual({
			email: "a@b.c",
			orgId: "o1",
			role: "member",
		});
	});

	it("puts a root resource's collection ops on the resource", async () => {
		await expect(h.user.create()).rejects.toMatchObject({
			tag: CAPABILITY_DENIED,
		});
	});

	it("is typed from the resources", () => {
		expectTypeOf(h.org(row("org", "o1")).invitation.create)
			.parameter(0)
			.toEqualTypeOf<
				{ orgId?: string; role?: string; email?: string } | undefined
			>();
		// @ts-expect-error a collection op is not on an instance
		h.session(row("session", "s1")).create;
		// @ts-expect-error session is not a root resource
		h.session.list;
		// @ts-expect-error token is not a child of user
		h.user(row("user", "u1")).token;
	});
});

describe("matchesGlob / satisfies", () => {
	it("treats * as any run and everything else literally", () => {
		expect(matchesGlob("*@acme.com", "dave@acme.com")).toBe(true);
		expect(matchesGlob("*@acme.com", "dave@acme.com.evil")).toBe(false);
		expect(matchesGlob("a.b", "axb")).toBe(false);
		expect(matchesGlob("*", "")).toBe(true);
	});

	it("checks oneOf by deep equality", () => {
		expect(satisfies({ oneOf: [["a"], ["b"]] }, ["b"])).toBe(true);
		expect(satisfies({ oneOf: [["a"]] }, ["c"])).toBe(false);
		expect(satisfies({ glob: "*" }, 1)).toBe(false);
	});
});

describe("capabilities over http", () => {
	const store = new Map<string, ActiveCapability>();
	const caps = capabilities({
		resolve: (c) => {
			const header = c.req?.headers.get("authorization") as string | null;
			if (!header?.startsWith("Capability ")) return null;
			const found = store.get(header.slice("Capability ".length));
			if (!found) throw new Error("unknown capability");
			return found;
		},
	});
	const app = v.fn({ use: [http(), caps] });

	const audit = app.fn("capt.audit", { input: { what: v.string() } }, (c) => ({
		audited: c.input.what,
		holder: c.capability?.holder ?? null,
	}));
	const revoke = app.fn(
		"capt.revoke",
		{
			path: "/revoke",
			method: "POST",
			capability: true,
			input: { id: v.string() },
			use: [{ audit }],
		},
		async (c) => ({
			revoked: c.input.id,
			// Called by reference from the entry: not checked again.
			audit: await c.audit({ what: c.input.id }),
			held: c.capability?.capabilities.length ?? 0,
		}),
	);
	const remove = app.fn(
		"capt.remove",
		{ path: "/remove", method: "POST", input: { id: v.string() } },
		(c) => ({ removed: c.input.id }),
	);
	const router = createRouter({ revoke, remove }, { use: [caps] });
	store.set("tok", {
		holder: "agent",
		capabilities: [cap("session:userId:u1", ["revoke"])],
	});

	const call = (path: string, body: unknown, auth?: string) =>
		router(
			new Request(`http://x.test${path}`, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					...(auth ? { authorization: `Capability ${auth}` } : {}),
				},
				body: JSON.stringify(body),
			}),
		);

	it("leaves calls without a capability alone", async () => {
		const res = await call("/remove", { id: "s1" });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ removed: "s1" });
	});

	it("runs an opted-in entry with c.capability set", async () => {
		const res = await call("/revoke", { id: "s1" }, "tok");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			revoked: "s1",
			audit: { audited: "s1", holder: "agent" },
			held: 1,
		});
		// The cached value resolve returns is not marked spent.
		expect((await call("/revoke", { id: "s2" }, "tok")).status).toBe(200);
	});

	it("refuses an entry that did not opt in, before validating its input", async () => {
		const res = await call("/remove", {}, "tok");
		expect(res.status).toBe(403);
		expect(await res.json()).toMatchObject({ tag: CAPABILITY_DENIED });
	});
});

describe("capabilities at a custom boundary", () => {
	const caps = capabilities({
		boundary: "boundary.enter",
		resolve: () => ({ holder: "agent", capabilities: [] }),
	});
	const read = v
		.fn({ use: [caps] })
		.fn(
			"boundary.read",
			{ capability: true, readonly: true, use: [caps] },
			(c) => ({ holder: c.capability?.holder ?? null }),
		);
	const closed = v
		.fn({ use: [caps] })
		.fn("boundary.closed", { use: [caps] }, () => "ran");
	const enter = v.fn(
		"boundary.enter",
		{ input: { which: v.string() }, use: [caps, { read, closed }] },
		(c): unknown => (c.input.which === "read" ? c.read() : c.closed()),
	);

	it("runs a readonly entry: the guard writes no var", async () => {
		await expect(enter({ which: "read" })).resolves.toEqual({
			holder: "agent",
		});
	});

	it("refuses a non-opted-in entry", async () => {
		await expect(enter({ which: "closed" })).rejects.toMatchObject({
			tag: CAPABILITY_DENIED,
			status: 403,
		});
	});
});
