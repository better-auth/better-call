import { FnError, ValidationError } from "./error";
import { fnOptions } from "./fn-options";
import { v } from "./index";
import { extendVar, type Module, type Next } from "./module";
import { asType, type InferArgs, validate } from "./schema";

/**
 * Capabilities: authority carried by a token instead of looked up from an
 * identity. A capability names a TARGET (`session:userId:u1` - every
 * session of user u1) and the ACCESS it holds there: operations, kinds of
 * operation, and the input they fix. Holding it is the permission.
 *
 * better-call owns the mechanism: resources and their operations, how a
 * capability's target and access match an operation on a row, caveats
 * (locked and constrained input), what a constructor grants on what it
 * creates, and whether a delegated capability stays within what its
 * delegator holds. Where capabilities are stored, how a token is read off
 * a request, who holds one and whether its parents are still live belong
 * to the host.
 */

/* --------------------------------- resources -------------------------------- */

/** What an operation does to its resource. */
export type OperationKind =
	| "constructor"
	| "accessor"
	| "mutator"
	| "destructor";

export const KINDS: readonly OperationKind[] = [
	"constructor",
	"accessor",
	"mutator",
	"destructor",
];

/** Whether an operation acts on one row (`instance`) or on the rows under
 * a parent (`collection`: create, list). */
export type OperationScope = "instance" | "collection";

export type OpOptions = {
	description?: string;
	/** Default: inferred from the name's leading verb. */
	kind?: OperationKind;
	/** Default: `collection` for constructors and `list`/`count`/`search`,
	 * `instance` otherwise. */
	scope?: OperationScope;
	/** The operation's input schema (`v.object(...)` or a shape). Locked
	 * values are checked against it when a capability is minted. */
	input?: unknown;
};

/** An operation as declared, before {@link resource} names it. */
export type Op<O extends OpOptions = OpOptions> = {
	readonly $op: true;
	readonly options: O;
};

export function op(): Op<{}>;
export function op<const O extends OpOptions>(options: O): Op<O>;
export function op(options?: OpOptions): Op {
	return { $op: true, options: options ?? {} };
}

const VERBS: Record<OperationKind, readonly string[]> = {
	constructor: [
		"create",
		"new",
		"make",
		"insert",
		"fork",
		"clone",
		"copy",
		"duplicate",
		"link",
		"register",
	],
	accessor: [
		"get",
		"list",
		"read",
		"find",
		"fetch",
		"search",
		"query",
		"count",
		"view",
		"show",
		"check",
		"has",
		"is",
		"export",
		"download",
	],
	mutator: [
		"update",
		"set",
		"change",
		"edit",
		"patch",
		"rename",
		"move",
		"enable",
		"disable",
		"start",
		"stop",
		"run",
		"restart",
		"pause",
		"resume",
		"refresh",
		"reset",
		"verify",
		"toggle",
		"assign",
	],
	destructor: [
		"delete",
		"remove",
		"revoke",
		"destroy",
		"unlink",
		"purge",
		"drop",
	],
};

const COLLECTION_VERBS = ["list", "count", "search"] as const;

const verbOf = (name: string): string => /^[a-z]*/.exec(name)?.[0] ?? "";

/** The kind an operation name implies by its leading verb (the leading
 * lowercase run: `runCommand` → `run` → mutator), or `null`. */
export const inferKind = (name: string): OperationKind | null => {
	const verb = verbOf(name);
	for (const kind of KINDS) if (VERBS[kind].includes(verb)) return kind;
	return null;
};

type ConstructorVerb =
	| "create"
	| "new"
	| "make"
	| "insert"
	| "fork"
	| "clone"
	| "copy"
	| "duplicate"
	| "link"
	| "register";
type CollectionVerb = ConstructorVerb | (typeof COLLECTION_VERBS)[number];
type StartsWithVerb<N extends string, V extends string> = N extends
	| V
	| `${V}${Capitalize<string>}`
	| `${V}_${string}`
	? true
	: false;

/** The scope an op resolves to, at the type level. */
type ScopeOf<N extends string, O> = O extends {
	scope: infer S extends OperationScope;
}
	? S
	: O extends { kind: "constructor" }
		? "collection"
		: O extends { kind: OperationKind }
			? StartsWithVerb<N, (typeof COLLECTION_VERBS)[number]> extends true
				? "collection"
				: "instance"
			: StartsWithVerb<N, CollectionVerb> extends true
				? "collection"
				: "instance";

/** An operation of a resource, resolved. */
export type ResolvedOp<
	Name extends string = string,
	Res extends string = string,
	Scope extends OperationScope = OperationScope,
	Input = unknown,
> = {
	name: Name;
	resource: Res;
	/** `revoke:session` */
	key: `${Name}:${Res}`;
	kind: OperationKind;
	scope: Scope;
	description: string | undefined;
	input: Input;
};

export type ParentEdge = { resource: string; field: string };

export type Resource<
	Id extends string = string,
	Parent extends ParentEdge | null = ParentEdge | null,
	Ops extends Record<string, ResolvedOp<any, any, any, any>> = Record<
		string,
		ResolvedOp
	>,
> = {
	readonly $resource: true;
	id: Id;
	description: string | undefined;
	/** Ownership edge: an instance belongs to the parent instance whose id
	 * is `row[parent.field]`. `null` for a root resource. */
	parent: Parent;
	operations: Ops;
};

type AnyResource = Resource<
	string,
	ParentEdge | null,
	Record<string, ResolvedOp>
>;

type ResolveOps<Id extends string, O extends Record<string, Op<any>>> = {
	[K in keyof O & string]: ResolvedOp<
		K,
		Id,
		ScopeOf<K, O[K]["options"]>,
		O[K]["options"] extends { input: infer I } ? I : undefined
	>;
};

const assertName = (what: string, name: string) => {
	if (typeof name !== "string" || name === "" || name.includes(":")) {
		throw new Error(`${what} "${name}" must be a non-empty name without ":"`);
	}
};

export const resource = <
	const Id extends string,
	const P extends ParentEdge | undefined = undefined,
	const O extends Record<string, Op<any>> = {},
>(options: {
	id: Id;
	description?: string;
	parent?: P;
	operations?: O;
}): Resource<Id, P extends ParentEdge ? P : null, ResolveOps<Id, O>> => {
	const { id } = options;
	assertName("resource id", id);
	if (options.parent) {
		assertName(`resource "${id}" parent`, options.parent.resource);
		assertName(`resource "${id}" parent field`, options.parent.field);
		if (options.parent.field === "id") {
			throw new Error(`resource "${id}": the parent field cannot be "id"`);
		}
	}
	const operations: Record<string, ResolvedOp> = {};
	for (const [name, declared] of Object.entries(options.operations ?? {})) {
		assertName(`operation of "${id}"`, name);
		if ((KINDS as readonly string[]).includes(name)) {
			throw new Error(
				`operation "${name}" of "${id}" is named like a kind; rename it`,
			);
		}
		const opts = (declared as Op).options;
		const kind = opts.kind ?? inferKind(name);
		if (!kind) {
			throw new Error(
				`operation "${name}" of "${id}": "${verbOf(name)}" is not a known verb; pass \`kind\` (${KINDS.join(", ")})`,
			);
		}
		if (!KINDS.includes(kind)) {
			throw new Error(`operation "${name}" of "${id}": unknown kind "${kind}"`);
		}
		const scope =
			opts.scope ??
			(kind === "constructor" ||
			(COLLECTION_VERBS as readonly string[]).includes(verbOf(name))
				? "collection"
				: "instance");
		operations[name] = {
			name,
			resource: id,
			key: `${name}:${id}`,
			kind,
			scope,
			description: opts.description,
			input: opts.input,
		};
	}
	return {
		$resource: true,
		id,
		description: options.description,
		parent: (options.parent
			? { resource: options.parent.resource, field: options.parent.field }
			: null) as P extends ParentEdge ? P : null,
		operations: operations as ResolveOps<Id, O>,
	};
};

export const isResource = (value: unknown): value is Resource =>
	typeof value === "object" &&
	value !== null &&
	(value as { $resource?: unknown }).$resource === true;

/* -------------------------------- capabilities ------------------------------- */

/** A rule on an input field the caller still supplies. */
export type Constraint =
	/** A string matching the pattern; `*` spans any run of characters. */
	| { glob: string }
	/** One of these values (deep equality). */
	| { oneOf: readonly unknown[] };

/**
 * What a capability allows under its target:
 *
 * - `"accessor"` - every op of that kind, on the target and everything in it;
 * - `"destructor:session"` - every op of that kind on one resource;
 * - `"revoke:session"` - one op;
 * - `"revoke"` - one op of the target's own resource, on the target only.
 *
 * The object form adds caveats (single-op entries only) and `grants`: the
 * access a constructor hands its caller on what it creates.
 */
export type AccessEntry =
	| string
	| {
			operation: string;
			grants?: readonly AccessEntry[];
			/** Input fields fixed to exact values: filled in when omitted,
			 * refused when sent with another value. */
			lock?: Record<string, unknown>;
			/** Input fields the caller supplies, held to a rule. */
			constrain?: Record<string, Constraint>;
	  };

export type Capability = {
	id: string;
	holder: string;
	/** `resource:field:value` - `session:id:s1`, `session:userId:u1`. */
	target: string;
	access: readonly AccessEntry[];
	/** Epoch ms; `null`/absent never expires. */
	expiresAt?: number | null;
	/** The capabilities this one was delegated from. */
	parents?: readonly string[];
};

export type Target = { resource: string; field: string; value: string };

/** `"session:userId:u1"` → `{ resource, field, value }`; the value is
 * everything after the second colon. Throws a `ValidationError`. */
export const parseTarget = (target: string): Target => {
	if (typeof target !== "string") {
		throw new ValidationError("target", "a target is a string");
	}
	const first = target.indexOf(":");
	const second = first < 0 ? -1 : target.indexOf(":", first + 1);
	const resource = target.slice(0, first);
	const field = target.slice(first + 1, second);
	const value = target.slice(second + 1);
	if (first <= 0 || second < 0 || field === "" || value === "") {
		throw new ValidationError(
			"target",
			`"${target}" is not a target (resource:field:value)`,
		);
	}
	return { resource, field, value };
};

export const formatTarget = (t: Target): string =>
	`${t.resource}:${t.field}:${t.value}`;

/** A target for messages: the instance a constructor is about to create
 * shows as `<new>`. */
const showTarget = (t: Target): string =>
	formatTarget(t).replace("\u0000new", "<new>");

export type Loader = (
	resource: string,
	id: string,
) => Promise<Record<string, unknown> | null> | Record<string, unknown> | null;

/** The live capabilities presented for a call, and who presents them. */
export type HeldCapabilities = {
	holder: string;
	capabilities: readonly Capability[];
};

export type CheckRequest =
	/** An instance-scope op on an existing row (needs `row.id`). */
	| { op: string; instance: Record<string, unknown>; input?: unknown }
	/** A collection-scope op under a row of the op resource's parent
	 * resource (`{}` for a root resource). */
	| { op: string; parent: Record<string, unknown>; input?: unknown };

export type CheckResult = {
	/** The input to run with, locks applied. */
	input: unknown;
	/** Every entry that allows the call with that input. */
	matched: { capability: Capability; entry: AccessEntry }[];
	/** The capabilities a constructor's `grants` hand the holder on what it
	 * created, to store; `[]` for other ops. */
	created: (instance: { id: string }) => Omit<Capability, "id">[];
};

/* --------------------------------- caveats --------------------------------- */

const deepEqual = (a: unknown, b: unknown): boolean => {
	if (Object.is(a, b)) return true;
	if (a instanceof Date && b instanceof Date) {
		return a.getTime() === b.getTime();
	}
	if (
		typeof a !== "object" ||
		typeof b !== "object" ||
		a === null ||
		b === null
	) {
		return false;
	}
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	const keysA = Object.keys(a);
	const keysB = Object.keys(b);
	if (keysA.length !== keysB.length) return false;
	return keysA.every(
		(key) =>
			Object.hasOwn(b, key) &&
			deepEqual(
				(a as Record<string, unknown>)[key],
				(b as Record<string, unknown>)[key],
			),
	);
};

const globCache = new Map<string, RegExp>();

/** Does `value` match `pattern`? `*` spans any run of characters (empty
 * included); everything else is literal. */
export const matchesGlob = (pattern: string, value: string): boolean => {
	let re = globCache.get(pattern);
	if (!re) {
		const source = pattern
			.split("*")
			.map((part) => part.replace(/[.+?^${}()|[\]\\/-]/g, "\\$&"))
			.join(".*");
		re = new RegExp(`^${source}$`, "s");
		globCache.set(pattern, re);
	}
	return re.test(value);
};

/** Does `value` satisfy `constraint`? */
export const satisfies = (constraint: Constraint, value: unknown): boolean => {
	if ("glob" in constraint) {
		return typeof value === "string" && matchesGlob(constraint.glob, value);
	}
	return constraint.oneOf.some((allowed) => deepEqual(allowed, value));
};

/** Is every value `inner` accepts also accepted by `outer`? Exact for
 * `oneOf`; for globs only the provable cases (equal patterns, `*`, or a
 * literal inner pattern the outer matches), never a guess. */
const constraintCovers = (outer: Constraint, inner: Constraint): boolean => {
	if ("oneOf" in inner) {
		return inner.oneOf.every((value) => satisfies(outer, value));
	}
	if ("oneOf" in outer) return false;
	if (outer.glob === "*" || outer.glob === inner.glob) return true;
	return !inner.glob.includes("*") && matchesGlob(outer.glob, inner.glob);
};

type Caveats = {
	lock?: Record<string, unknown> | undefined;
	constrain?: Record<string, Constraint> | undefined;
};

const caveatsOf = (entry: AccessEntry): Caveats =>
	typeof entry === "string"
		? {}
		: { lock: entry.lock, constrain: entry.constrain };

const hasCaveats = (entry: AccessEntry): boolean => {
	const { lock, constrain } = caveatsOf(entry);
	return (
		Object.keys(lock ?? {}).length > 0 ||
		Object.keys(constrain ?? {}).length > 0
	);
};

/** Does every input `child` accepts pass `parent` too? Every field the
 * parent locks is locked to the same value; every field it constrains is
 * locked to a value the rule accepts, or constrained at least as tightly.
 * The child may add locks and constraints freely. */
const caveatsCover = (parent: Caveats, child: Caveats): boolean => {
	const childLock = child.lock ?? {};
	const childConstrain = child.constrain ?? {};
	for (const [field, value] of Object.entries(parent.lock ?? {})) {
		if (!Object.hasOwn(childLock, field)) return false;
		if (!deepEqual(childLock[field], value)) return false;
	}
	for (const [field, rule] of Object.entries(parent.constrain ?? {})) {
		if (Object.hasOwn(childLock, field)) {
			if (!satisfies(rule, childLock[field])) return false;
			continue;
		}
		const inner = childConstrain[field];
		if (!inner || !constraintCovers(rule, inner)) return false;
	}
	return true;
};

const NO_MATCH: unique symbol = Symbol("no match");

/** The input a call runs with under `caveats`, or {@link NO_MATCH}:
 * locked fields filled in (or checked when sent), constrained fields
 * checked. */
const applyCaveats = (
	caveats: Caveats,
	input: unknown,
): unknown | typeof NO_MATCH => {
	const lock = caveats.lock ?? {};
	const constrain = caveats.constrain ?? {};
	if (Object.keys(lock).length === 0 && Object.keys(constrain).length === 0) {
		return input;
	}
	if (input !== undefined && (typeof input !== "object" || input === null)) {
		return NO_MATCH;
	}
	const given = (input ?? {}) as Record<string, unknown>;
	for (const [field, value] of Object.entries(lock)) {
		if (given[field] !== undefined && !deepEqual(given[field], value)) {
			return NO_MATCH;
		}
	}
	const next = { ...given, ...lock };
	for (const [field, rule] of Object.entries(constrain)) {
		if (!satisfies(rule, next[field])) return NO_MATCH;
	}
	return next;
};

/* --------------------------------- matching -------------------------------- */

type Node = {
	resource: string;
	row: Record<string, unknown>;
	virtual?: boolean;
};

type ParsedEntry =
	| { form: "kind"; kind: OperationKind }
	| { form: "kindRes"; kind: OperationKind; resource: string }
	| { form: "op"; name: string; resource: string }
	| { form: "bare"; name: string };

const isKind = (value: string): value is OperationKind =>
	(KINDS as readonly string[]).includes(value);

const operationOf = (entry: AccessEntry): unknown =>
	typeof entry === "string"
		? entry
		: (entry as { operation?: unknown })?.operation;

const parseEntry = (entry: AccessEntry): ParsedEntry | null => {
	const name = operationOf(entry);
	if (typeof name !== "string" || name === "") return null;
	const colon = name.indexOf(":");
	if (colon < 0) {
		return isKind(name) ? { form: "kind", kind: name } : { form: "bare", name };
	}
	const left = name.slice(0, colon);
	const right = name.slice(colon + 1);
	if (left === "" || right === "" || right.includes(":")) return null;
	return isKind(left)
		? { form: "kindRes", kind: left, resource: right }
		: { form: "op", name: left, resource: right };
};

const entryAllows = (
	parsed: ParsedEntry,
	o: ResolvedOp,
	targetResource: string,
	depth: number,
): boolean => {
	switch (parsed.form) {
		case "kind":
			return o.kind === parsed.kind;
		case "kindRes":
			return o.kind === parsed.kind && o.resource === parsed.resource;
		case "op":
			return o.name === parsed.name && o.resource === parsed.resource;
		case "bare":
			return (
				depth === 0 && o.resource === targetResource && o.name === parsed.name
			);
	}
};

const nodeMatches = (t: Target, node: Node): boolean => {
	if (node.resource !== t.resource) return false;
	const value = node.row[t.field];
	return value !== undefined && value !== null && String(value) === t.value;
};

const tryParseTarget = (target: string): Target | null => {
	try {
		return parseTarget(target);
	} catch {
		return null;
	}
};

/** The entries of `access` (held at `t`) that allow `o` at `chain`,
 * caveats aside. */
const allowingEntries = (
	t: Target,
	access: readonly AccessEntry[],
	o: ResolvedOp,
	chain: readonly Node[],
): AccessEntry[] => {
	const depths: number[] = [];
	chain.forEach((node, depth) => {
		if (nodeMatches(t, node)) depths.push(depth);
	});
	if (depths.length === 0) return [];
	return access.filter((entry) => {
		const parsed = parseEntry(entry);
		return (
			parsed !== null &&
			depths.some((depth) => entryAllows(parsed, o, t.resource, depth))
		);
	});
};

const isLive = (cap: Capability, now: number): boolean =>
	cap.expiresAt === undefined || cap.expiresAt === null || cap.expiresAt > now;

/* ----------------------------------- model ---------------------------------- */

type CollectionOps<Res> =
	Res extends Resource<any, any, infer Ops>
		? {
				[K in keyof Ops as Ops[K]["scope"] extends "collection"
					? K
					: never]: OpMethod<Ops[K]>;
			}
		: never;

type InstanceOps<Res> =
	Res extends Resource<any, any, infer Ops>
		? {
				[K in keyof Ops as Ops[K]["scope"] extends "instance"
					? K
					: never]: OpMethod<Ops[K]>;
			}
		: never;

type OpMethod<O> = O extends { input: infer I }
	? [I] extends [undefined]
		? (input?: unknown) => Promise<CheckResult>
		: (input?: LooseArgs<InferArgs<I>>) => Promise<CheckResult>
	: (input?: unknown) => Promise<CheckResult>;

/** Locked fields are filled in, so every field may be left out. */
type LooseArgs<A> =
	A extends Record<string, unknown> ? { -readonly [K in keyof A]?: A[K] } : A;

type ChildrenOf<R extends readonly AnyResource[], Id extends string> = {
	[C in R[number] as C["parent"] extends { resource: Id }
		? C["id"]
		: never]: CollectionOps<C>;
};

type InstanceHandle<
	R extends readonly AnyResource[],
	Res extends AnyResource,
> = InstanceOps<Res> & ChildrenOf<R, Res["id"]>;

/** Typed checks over a set of held capabilities: `h.session(row).revoke()`,
 * `h.user(row).session.create(input)`, `h.user.create()` for a root
 * resource's collection ops. Each throws a 403 {@link CAPABILITY_DENIED}
 * when refused. */
export type CapabilityHandle<R extends readonly AnyResource[]> = {
	[Res in R[number] as Res["id"]]: ((
		row: Record<string, unknown>,
	) => InstanceHandle<R, Res>) &
		(Res["parent"] extends null ? CollectionOps<Res> : {});
};

export type CheckOptions = {
	load: Loader;
	/** Epoch ms; default `Date.now()`. */
	now?: number;
};

export type DelegateRequest = {
	target: string;
	access: readonly AccessEntry[];
	expiresAt?: number | null;
};

export type CapabilityModel<R extends readonly AnyResource[]> = {
	resources: Record<string, AnyResource>;
	/** `"revoke:session"` → the op, or `null`. */
	op: (key: string) => ResolvedOp | null;
	/** Parse a target and check its resource is known and its field is
	 * `id` or the resource's parent field. Throws a `ValidationError`. */
	validateTarget: (target: string) => Target;
	/** Check access entries against a target before storing them. Throws
	 * a `ValidationError`; async because locked values run through the
	 * op's input schema. */
	validateAccess: (
		target: string,
		access: readonly AccessEntry[],
	) => Promise<void>;
	/** Does any held capability allow the request? `null` when refused;
	 * throws only on a malformed request. */
	check: (
		held: HeldCapabilities,
		request: CheckRequest,
		options: CheckOptions,
	) => Promise<CheckResult | null>;
	/** Can `held` delegate `child`? Returns the parents it rests on and
	 * its capped expiry; throws a `ValidationError` saying why not. */
	delegate: (
		held: HeldCapabilities,
		child: DelegateRequest,
		options: CheckOptions,
	) => Promise<{ parents: string[]; expiresAt: number | null }>;
	handle: (
		held: HeldCapabilities,
		options: CheckOptions,
	) => CapabilityHandle<R>;
};

/** The id a not-yet-created instance stands under while delegation checks
 * what a constructor's grants hand out on it. */
const NEW_ID = "\u0000new";

type Source = {
	capability: Capability;
	target: Target;
	access: readonly AccessEntry[];
};

export const createCapabilityModel = <const R extends readonly AnyResource[]>(
	list: R,
): CapabilityModel<R> => {
	const resources: Record<string, AnyResource> = {};
	for (const res of list) {
		if (!isResource(res))
			throw new Error("createCapabilityModel takes resources");
		if (Object.hasOwn(resources, res.id)) {
			throw new Error(`resource "${res.id}" is declared twice`);
		}
		resources[res.id] = res;
	}
	const children: Record<string, AnyResource[]> = {};
	for (const res of list) children[res.id] = [];
	for (const res of list) {
		if (!res.parent) continue;
		if (!Object.hasOwn(resources, res.parent.resource)) {
			throw new Error(
				`resource "${res.id}" has unknown parent "${res.parent.resource}"`,
			);
		}
		children[res.parent.resource]?.push(res);
		const seen = new Set<string>([res.id]);
		for (
			let p: ParentEdge | null = res.parent;
			p;
			p = resources[p.resource]?.parent ?? null
		) {
			if (seen.has(p.resource)) {
				throw new Error(`resource "${res.id}" has a parent cycle`);
			}
			seen.add(p.resource);
		}
	}
	for (const res of list) {
		for (const child of children[res.id] ?? []) {
			if (Object.hasOwn(res.operations, child.id)) {
				throw new Error(
					`resource "${res.id}" has an operation named like its child resource "${child.id}"`,
				);
			}
		}
	}
	const ops = new Map<string, ResolvedOp>();
	for (const res of list) {
		for (const o of Object.values(res.operations)) ops.set(o.key, o);
	}

	const opsOf = (id: string): ResolvedOp[] =>
		Object.values(resources[id]?.operations ?? {});

	/** Is `s` the resource `r` or one of its descendants? */
	const within = (s: string, r: string): boolean => {
		for (let cur: string | undefined = s; cur; ) {
			if (cur === r) return true;
			cur = resources[cur]?.parent?.resource;
		}
		return false;
	};

	/** Could `o` ever run under a capability targeting `t`? An id target
	 * holds its own row's instance ops; a collection target both scopes of
	 * its resource; either holds every op of its descendants. */
	const reachable = (t: Target, o: ResolvedOp): boolean => {
		if (o.resource === t.resource) {
			return t.field !== "id" || o.scope === "instance";
		}
		return within(o.resource, t.resource);
	};

	const validateTarget = (target: string): Target => {
		const t = parseTarget(target);
		const res = resources[t.resource];
		if (!res) {
			throw new ValidationError("target", `unknown resource "${t.resource}"`);
		}
		if (t.field !== "id" && t.field !== res.parent?.field) {
			throw new ValidationError(
				"target",
				`"${t.resource}" is targeted by "id"${res.parent ? ` or "${res.parent.field}"` : ""}, not "${t.field}"`,
			);
		}
		return t;
	};

	/** The ops `entry` allows anywhere under `t`, or a reason it is
	 * malformed. */
	const entryOps = (t: Target, parsed: ParsedEntry): ResolvedOp[] | string => {
		switch (parsed.form) {
			case "kind":
				break;
			case "kindRes":
			case "op": {
				if (!resources[parsed.resource]) {
					return `unknown resource "${parsed.resource}"`;
				}
				if (!within(parsed.resource, t.resource)) {
					return `"${parsed.resource}" is not "${t.resource}" or inside it`;
				}
				if (
					parsed.form === "op" &&
					!resources[parsed.resource]?.operations[parsed.name]
				) {
					return `"${parsed.resource}" has no operation "${parsed.name}"`;
				}
				break;
			}
			case "bare":
				if (!resources[t.resource]?.operations[parsed.name]) {
					return `"${t.resource}" has no operation "${parsed.name}"`;
				}
		}
		// Depth 0 is the widest: only bare names are bound to it, and they
		// name the target's own resource.
		return [...ops.values()].filter(
			(o) => reachable(t, o) && entryAllows(parsed, o, t.resource, 0),
		);
	};

	const validateAccessAt = async (
		t: Target,
		access: readonly AccessEntry[],
		path: string,
	): Promise<void> => {
		if (!Array.isArray(access)) {
			throw new ValidationError(path, "access is a list of entries");
		}
		for (const [i, entry] of access.entries()) {
			const at = `${path}[${i}]`;
			if (
				typeof entry !== "string" &&
				(typeof entry !== "object" || entry === null)
			) {
				throw new ValidationError(at, "an entry is a string or an object");
			}
			const parsed = parseEntry(entry);
			if (!parsed) {
				throw new ValidationError(
					at,
					`"${String(operationOf(entry))}" is not a kind, kind:resource, operation:resource or operation`,
				);
			}
			const allowed = entryOps(t, parsed);
			if (typeof allowed === "string") throw new ValidationError(at, allowed);
			if (allowed.length === 0) {
				throw new ValidationError(
					at,
					`"${operationOf(entry)}" allows nothing under "${showTarget(t)}"`,
				);
			}
			if (typeof entry === "string") continue;
			const lock = entry.lock ?? {};
			const constrain = entry.constrain ?? {};
			if (typeof lock !== "object" || lock === null) {
				throw new ValidationError(`${at}.lock`, "lock is an object");
			}
			if (typeof constrain !== "object" || constrain === null) {
				throw new ValidationError(`${at}.constrain`, "constrain is an object");
			}
			if (Object.keys(lock).length > 0 || Object.keys(constrain).length > 0) {
				const single =
					parsed.form === "op" || parsed.form === "bare"
						? allowed[0]
						: undefined;
				if (!single) {
					throw new ValidationError(
						at,
						"lock and constrain need an entry naming a single operation",
					);
				}
				await checkCaveats(single, lock, constrain, at);
			}
			if (entry.grants !== undefined) {
				const constructors = allowed.filter((o) => o.kind === "constructor");
				if (constructors.length === 0) {
					throw new ValidationError(
						`${at}.grants`,
						`grants need an entry that allows a constructor; "${parsed.form === "bare" || parsed.form === "op" ? parsed.name : operationOf(entry)}" allows none`,
					);
				}
				const created = new Set(constructors.map((o) => o.resource));
				for (const res of created) {
					await validateAccessAt(
						{ resource: res, field: "id", value: NEW_ID },
						entry.grants,
						`${at}.grants`,
					);
				}
			}
		}
	};

	const checkCaveats = async (
		o: ResolvedOp,
		lock: Record<string, unknown>,
		constrain: Record<string, Constraint>,
		at: string,
	) => {
		const shape =
			o.input === undefined
				? undefined
				: (asType(o.input) as {
						name?: string;
						shape?: Record<string, unknown>;
					});
		const fieldOf = (rule: "lock" | "constrain", field: string) => {
			if (shape?.name !== "object") return undefined;
			const fieldSchema = shape.shape?.[field];
			if (fieldSchema === undefined) {
				throw new ValidationError(
					`${at}.${rule}.${field}`,
					`"${o.key}" has no input field "${field}"`,
				);
			}
			return fieldSchema;
		};
		for (const [field, rule] of Object.entries(constrain)) {
			fieldOf("constrain", field);
			const valid =
				typeof rule === "object" &&
				rule !== null &&
				(("glob" in rule && typeof rule.glob === "string") ||
					("oneOf" in rule && Array.isArray(rule.oneOf)));
			if (!valid) {
				throw new ValidationError(
					`${at}.constrain.${field}`,
					"a constraint is { glob } or { oneOf }",
				);
			}
			if (Object.hasOwn(lock, field)) {
				throw new ValidationError(
					`${at}.constrain.${field}`,
					`"${field}" is locked; a field is locked or constrained, not both`,
				);
			}
		}
		for (const [field, value] of Object.entries(lock)) {
			const fieldSchema = fieldOf("lock", field);
			if (fieldSchema !== undefined) {
				await validate(asType(fieldSchema), value, `${at}.lock.${field}`);
			}
		}
	};

	const validateAccess = async (
		target: string,
		access: readonly AccessEntry[],
	): Promise<void> => {
		const t = validateTarget(target);
		if (Array.isArray(access) && access.length === 0) {
			throw new ValidationError("access", "access allows nothing");
		}
		await validateAccessAt(t, access, "access");
	};

	/** Loads rows once per call. */
	const loader = (load: Loader) => {
		const cache = new Map<string, Promise<Record<string, unknown> | null>>();
		return (res: string, id: string) => {
			const key = `${res}\u0000${id}`;
			let row = cache.get(key);
			if (!row) {
				row = Promise.resolve(load(res, id));
				cache.set(key, row);
			}
			return row;
		};
	};

	/** `node` followed by the rows it belongs to, up the parent edges. */
	const withAncestors = async (
		node: Node,
		load: ReturnType<typeof loader>,
	): Promise<Node[]> => {
		const chain = [node];
		for (let cur = node; ; ) {
			const edge = resources[cur.resource]?.parent;
			const fk = edge ? cur.row[edge.field] : undefined;
			if (!edge || fk === undefined || fk === null) return chain;
			const row = await load(edge.resource, String(fk));
			if (!row) return chain;
			cur = { resource: edge.resource, row };
			chain.push(cur);
		}
	};

	const requestChain = async (
		o: ResolvedOp,
		request: CheckRequest,
		load: ReturnType<typeof loader>,
	): Promise<Node[]> => {
		if ("instance" in request) {
			if (o.scope !== "instance") {
				throw new ValidationError(
					"request",
					`"${o.key}" is a collection op; pass \`parent\``,
				);
			}
			const row = request.instance;
			if (row?.id === undefined || row.id === null) {
				throw new ValidationError("request.instance", "the row needs an id");
			}
			return withAncestors({ resource: o.resource, row }, load);
		}
		if (o.scope !== "collection") {
			throw new ValidationError(
				"request",
				`"${o.key}" is an instance op; pass \`instance\``,
			);
		}
		const edge = resources[o.resource]?.parent;
		if (!edge) return [{ resource: o.resource, row: {}, virtual: true }];
		const parent = request.parent;
		if (parent?.id === undefined || parent.id === null) {
			throw new ValidationError("request.parent", "the parent row needs an id");
		}
		return [
			{ resource: o.resource, row: { [edge.field]: parent.id }, virtual: true },
			...(await withAncestors({ resource: edge.resource, row: parent }, load)),
		];
	};

	const check = async (
		held: HeldCapabilities,
		request: CheckRequest,
		options: CheckOptions,
	): Promise<CheckResult | null> => {
		const o = ops.get(request.op);
		if (!o)
			throw new ValidationError("request.op", `unknown op "${request.op}"`);
		const chain = await requestChain(o, request, loader(options.load));
		const now = options.now ?? Date.now();
		const hits: { capability: Capability; entry: AccessEntry }[] = [];
		for (const cap of held.capabilities) {
			if (!isLive(cap, now)) continue;
			const t = tryParseTarget(cap.target);
			if (!t) continue;
			for (const entry of allowingEntries(t, cap.access, o, chain)) {
				hits.push({ capability: cap, entry });
			}
		}
		if (hits.length === 0) return null;
		// An entry without caveats runs the input as sent; otherwise the
		// first caveated entry that accepts it decides the input.
		let input: unknown = NO_MATCH;
		if (hits.some((hit) => !hasCaveats(hit.entry))) input = request.input;
		else {
			for (const hit of hits) {
				const applied = applyCaveats(caveatsOf(hit.entry), request.input);
				if (applied !== NO_MATCH) {
					input = applied;
					break;
				}
			}
		}
		if (input === NO_MATCH) return null;
		const matched = hits.filter((hit) => {
			const applied = applyCaveats(caveatsOf(hit.entry), input);
			return applied !== NO_MATCH && deepEqual(applied, input);
		});
		return {
			input,
			matched,
			created: (instance) => {
				if (o.kind !== "constructor") return [];
				return matched.flatMap(({ capability, entry }) =>
					typeof entry === "string" || entry.grants === undefined
						? []
						: [
								{
									holder: held.holder,
									target: `${o.resource}:id:${instance.id}`,
									access: entry.grants,
									parents: [capability.id],
									expiresAt: capability.expiresAt ?? null,
								},
							],
				);
			},
		};
	};

	/** One chain per op that could run under target `t` anchored at
	 * `anchor`: the anchor itself for its own resource, virtual rows down
	 * to each descendant (a direct child of an id anchor knows its foreign
	 * key; deeper rows don't). */
	const representatives = (
		t: Target,
		anchor: Node[],
	): { op: ResolvedOp; chain: Node[] }[] => {
		const out: { op: ResolvedOp; chain: Node[] }[] = [];
		for (const o of opsOf(t.resource)) {
			if (reachable(t, o)) out.push({ op: o, chain: anchor });
		}
		const walk = (id: string, chain: Node[], parentId: string | null) => {
			for (const child of children[id] ?? []) {
				const edge = child.parent as ParentEdge;
				const row = parentId === null ? {} : { [edge.field]: parentId };
				const next = [{ resource: child.id, row, virtual: true }, ...chain];
				for (const o of opsOf(child.id)) out.push({ op: o, chain: next });
				walk(child.id, next, null);
			}
		};
		walk(t.resource, anchor, t.field === "id" ? t.value : null);
		return out;
	};

	const delegate = async (
		held: HeldCapabilities,
		child: DelegateRequest,
		options: CheckOptions,
	): Promise<{ parents: string[]; expiresAt: number | null }> => {
		await validateAccess(child.target, child.access);
		const t = validateTarget(child.target);
		const load = loader(options.load);
		let anchor: Node[];
		if (t.field === "id") {
			const row = await load(t.resource, t.value);
			if (!row) {
				throw new ValidationError("target", `"${child.target}" does not exist`);
			}
			anchor = await withAncestors({ resource: t.resource, row }, load);
		} else {
			const edge = resources[t.resource]?.parent as ParentEdge;
			const virtual: Node = {
				resource: t.resource,
				row: { [t.field]: t.value },
				virtual: true,
			};
			const parent = await load(edge.resource, t.value);
			anchor = parent
				? [
						virtual,
						...(await withAncestors(
							{ resource: edge.resource, row: parent },
							load,
						)),
					]
				: [virtual];
		}
		const now = options.now ?? Date.now();
		const sources: Source[] = [];
		for (const cap of held.capabilities) {
			if (!isLive(cap, now)) continue;
			const ct = tryParseTarget(cap.target);
			if (ct) sources.push({ capability: cap, target: ct, access: cap.access });
		}
		const used: Capability[] = [];

		const cover = (
			ct: Target,
			access: readonly AccessEntry[],
			chainAnchor: Node[],
			from: Source[],
			path: string,
		) => {
			for (const { op: o, chain } of representatives(ct, chainAnchor)) {
				for (const entry of allowingEntries(ct, access, o, chain)) {
					const covering: Source[] = [];
					for (const source of from) {
						const ok = allowingEntries(
							source.target,
							source.access,
							o,
							chain,
						).some(
							(h) =>
								!hasCaveats(h) ||
								(parseEntry(entry)?.form === "op" ||
								parseEntry(entry)?.form === "bare"
									? caveatsCover(caveatsOf(h), caveatsOf(entry))
									: false),
						);
						if (ok) covering.push(source);
					}
					if (covering.length === 0) {
						throw new ValidationError(
							path,
							`"${o.key}" ${hasCaveats(entry) ? "with these caveats " : ""}is not held under "${showTarget(ct)}"`,
						);
					}
					const pick =
						covering.find((s) => used.includes(s.capability)) ?? covering[0];
					if (pick && !used.includes(pick.capability)) {
						used.push(pick.capability);
					}
					if (
						o.kind !== "constructor" ||
						typeof entry === "string" ||
						entry.grants === undefined
					) {
						continue;
					}
					// What the constructor hands out on the new instance must be
					// held there already, or handed out by a held constructor.
					const head = chain[0] as Node;
					const created: Node = {
						resource: o.resource,
						row: { ...head.row, id: NEW_ID },
					};
					const newTarget: Target = {
						resource: o.resource,
						field: "id",
						value: NEW_ID,
					};
					const granting: Source[] = [];
					for (const source of from) {
						for (const h of allowingEntries(
							source.target,
							source.access,
							o,
							chain,
						)) {
							if (typeof h !== "string" && h.grants !== undefined) {
								granting.push({
									capability: source.capability,
									target: newTarget,
									access: h.grants,
								});
							}
						}
					}
					cover(
						newTarget,
						entry.grants,
						[created, ...chain.slice(1)],
						[...from, ...granting],
						`${path}.grants`,
					);
				}
			}
		};
		cover(t, child.access, anchor, sources, "access");

		let expiresAt = child.expiresAt ?? null;
		for (const cap of used) {
			const at = cap.expiresAt ?? null;
			if (at !== null && (expiresAt === null || at < expiresAt)) expiresAt = at;
		}
		return { parents: used.map((cap) => cap.id), expiresAt };
	};

	const handle = (
		held: HeldCapabilities,
		options: CheckOptions,
	): CapabilityHandle<R> => {
		const run = async (request: CheckRequest): Promise<CheckResult> => {
			const result = await check(held, request, options);
			if (!result) {
				throw denied(
					request.op,
					`the capability does not allow "${request.op}" here`,
				);
			}
			return result;
		};
		const collectionOps = (
			id: string,
			parent: Record<string, unknown>,
		): Record<string, (input?: unknown) => Promise<CheckResult>> => {
			const out: Record<string, (input?: unknown) => Promise<CheckResult>> = {};
			for (const o of opsOf(id)) {
				if (o.scope !== "collection") continue;
				out[o.name] = (input?: unknown) =>
					run({ op: o.key, parent, ...(input === undefined ? {} : { input }) });
			}
			return out;
		};
		const h: Record<string, unknown> = {};
		for (const res of Object.values(resources)) {
			const instance = (row: Record<string, unknown>) => {
				const out: Record<string, unknown> = {};
				for (const o of opsOf(res.id)) {
					if (o.scope !== "instance") continue;
					out[o.name] = (input?: unknown) =>
						run({
							op: o.key,
							instance: row,
							...(input === undefined ? {} : { input }),
						});
				}
				for (const c of children[res.id] ?? []) {
					out[c.id] = collectionOps(c.id, row);
				}
				return out;
			};
			if (!res.parent) {
				for (const [name, method] of Object.entries(
					collectionOps(res.id, {}),
				)) {
					Object.defineProperty(instance, name, {
						value: method,
						enumerable: true,
						configurable: true,
					});
				}
			}
			h[res.id] = instance;
		}
		return h as CapabilityHandle<R>;
	};

	return {
		resources,
		op: (key) => ops.get(key) ?? null,
		validateTarget,
		validateAccess,
		check,
		delegate,
		handle,
	};
};

/* -------------------------------- enforcement ------------------------------- */

/** `c.capability` while a call runs under capabilities: what the host's
 * `resolve` returned. */
export type ActiveCapability = HeldCapabilities & Record<string, unknown>;

/** The capabilities the current call runs under; `null` for an ordinary
 * call (a session, an internal call). */
export const capability = v.var("capability", {
	default: null as ActiveCapability | null,
});

/** Unlocks the `capability` fn option: `true` lets the fn be called with
 * a capability. Fns without it refuse every capability call. */
export const capabilityOptions = extendVar(fnOptions, {
	capability: v.boolean({ optional: true }),
});

/** The tag every refused capability call throws, as a 403. */
export const CAPABILITY_DENIED = "CAPABILITY_DENIED";

const denied = (fnKey: string, message: string) =>
	new FnError(CAPABILITY_DENIED, {}, fnKey, 403, message);

type Boundary = string | RegExp | readonly (string | RegExp)[];

const hits = (target: Boundary, key: string): boolean => {
	if (typeof target === "string") return matchesGlob(target, key);
	if (target instanceof RegExp) return target.test(key);
	return target.some((one) => hits(one, key));
};

export type CapabilitiesOptions = {
	/**
	 * The fns a call enters through: the token is read in their frame and
	 * the first fn called below one is the call's entry. Default: the http
	 * router's `http.router.dispatch`.
	 */
	boundary?: Boundary;
	/**
	 * Read the presented token off the boundary frame and look up the
	 * live capabilities it carries. `null`: none presented - the call runs
	 * as usual. Throw to refuse a token that is presented but invalid.
	 */
	resolve: (
		c: Record<string, any>,
	) => ActiveCapability | null | Promise<ActiveCapability | null>;
};

/** Capability values whose entry fn already passed the guard. Kept off
 * the value and out of vars: the entry may be a readonly fn. */
const spent = new WeakSet<object>();

/**
 * Mount on the root (`use: [capabilities({ resolve })]`) to enforce
 * capabilities for every fn below:
 *
 * - At a boundary frame, `resolve` reads the token; what it returns
 *   becomes `c.capability`.
 * - The first fn called below the boundary is the entry. It must have
 *   opted in (`capability: true`), or the call fails with a 403
 *   {@link CAPABILITY_DENIED}. What the capability allows there is the
 *   entry's own check (a {@link CapabilityModel}).
 * - Every fn the entry calls runs unchecked: the entry reaches them by
 *   reference, not by the token.
 *
 * Mount it after other boundary hooks: a fn called by a boundary hook
 * that runs inside this one would count as the entry.
 */
export const capabilities = (options: CapabilitiesOptions) => {
	const boundary = options.boundary ?? "http.router.dispatch";
	return {
		capability,
		capabilityOptions,
		$capabilityResolve: v.on(
			boundary as string,
			async (c: any, next: () => Promise<unknown>) => {
				if (c.capability) return next();
				const held = await options.resolve(c);
				// A fresh value per call: `spent` marks it, and `resolve` may
				// hand back a cached object.
				if (held) c.capability = { ...held };
				return next();
			},
		),
		$capabilityGuard: v.on(
			"*",
			(c: any, next: Next<any>) => {
				const held = c.capability as ActiveCapability | null | undefined;
				if (!held || spent.has(held) || hits(boundary, c.fnKey)) return next();
				spent.add(held);
				if (c.$schema?.capability !== true) {
					throw denied(c.fnKey, `"${c.fnKey}" does not accept capabilities`);
				}
				return next();
			},
			// Before validation: a refused entry is a 403, not a 400 for
			// input it never gets to read.
			{ raw: true },
		),
	} satisfies Module;
};
