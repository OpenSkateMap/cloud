import { describe, expect, test } from "bun:test";

type Schema = {
  $ref?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
};
type Operation = { responses?: Record<string, { content?: Record<string, { schema?: Schema }> }> };
type Spec = { components: { schemas: Record<string, Schema> }; paths: Record<string, Record<string, Operation>> };

// A cast, not validation: both files are specs this repo generated.
const readSpec = async (path: string) => JSON.parse(await Bun.file(new URL(path, import.meta.url)).text()) as Spec;

const REF_PREFIX = "#/components/schemas/";

/** The schema with its `$ref`s followed and its `allOf` branches merged into one set of properties and `required`. */
function flatten(spec: Spec, schema: Schema, seen: Set<string> = new Set()): { schema: Schema; refs: string[] } {
  if (schema.$ref !== undefined) {
    const name = schema.$ref.slice(REF_PREFIX.length);
    const target = spec.components.schemas[name];
    if (target === undefined || seen.has(name)) return { schema: {}, refs: [name] };
    const inner = flatten(spec, target, new Set([...seen, name]));
    return { schema: inner.schema, refs: [name, ...inner.refs] };
  }
  if (schema.allOf === undefined) return { schema, refs: [] };
  const branches = schema.allOf.map((branch) => flatten(spec, branch, seen));
  const { allOf: _, ...own } = schema;
  return {
    schema: {
      ...own,
      properties: Object.assign({}, own.properties, ...branches.map((branch) => branch.schema.properties ?? {})),
      required: [...(own.required ?? []), ...branches.flatMap((branch) => branch.schema.required ?? [])],
    },
    refs: branches.flatMap((branch) => branch.refs),
  };
}

/** Paths of properties `now` requires that `before` didn't: new ones, or ones that were optional. An app built from `before` can't decode their absence. */
function newlyRequired(shipped: Spec, current: Spec, before: Schema, now: Schema, path: string, compared: Set<string> = new Set()): string[] {
  const left = flatten(shipped, before);
  const right = flatten(current, now);
  const pair = `${left.refs.join(">")}|${right.refs.join(">")}`;
  if (left.refs.length + right.refs.length > 0) {
    if (compared.has(pair)) return [];
    compared.add(pair);
  }
  const was = left.schema;
  const is = right.schema;
  const found: string[] = [];
  if (was.properties && is.properties) {
    for (const [name, property] of Object.entries(is.properties)) {
      const earlier = was.properties[name];
      const required = is.required?.includes(name) ?? false;
      if (required && !(earlier !== undefined && was.required?.includes(name))) found.push(`${path}.${name}`);
      if (earlier !== undefined) found.push(...newlyRequired(shipped, current, earlier, property, `${path}.${name}`, compared));
    }
  }
  if (was.items && is.items) found.push(...newlyRequired(shipped, current, was.items, is.items, `${path}[]`, compared));
  for (const key of ["anyOf", "oneOf"] as const) {
    was[key]?.forEach((branch, index) => {
      const counterpart = is[key]?.[index];
      if (counterpart) found.push(...newlyRequired(shipped, current, branch, counterpart, `${path}.${key}[${index}]`, compared));
    });
  }
  return found;
}

function breakingChanges(shipped: Spec, current: Spec): string[] {
  const components = Object.entries(current.components.schemas).flatMap(([name, schema]) => {
    const before = shipped.components.schemas[name];
    return before ? newlyRequired(shipped, current, before, schema, name) : [];
  });
  const responses = Object.entries(current.paths).flatMap(([path, methods]) =>
    Object.entries(methods).flatMap(([method, operation]) =>
      Object.entries(operation.responses ?? {}).flatMap(([status, response]) => {
        const now = response.content?.["application/json"]?.schema;
        const before = shipped.paths[path]?.[method]?.responses?.[status]?.content?.["application/json"]?.schema;
        return now && before ? newlyRequired(shipped, current, before, now, `${method.toUpperCase()} ${path} ${status}`) : [];
      }),
    ),
  );
  return [...components, ...responses];
}

const endingIn = (paths: string[], suffix: string) => paths.filter((path) => path.endsWith(suffix));

describe("response compatibility", () => {
  test("a property added to a schema or response the shipped app knows is optional, and nothing optional became required", async () => {
    expect(breakingChanges(await readSpec("./fixtures/shipped-openapi.json"), await readSpec("../openapi.json"))).toEqual([]);
  });

  test("it sees through a $ref to a new component and an added allOf branch", async () => {
    const shipped = await readSpec("./fixtures/shipped-openapi.json");
    const behindRef = await readSpec("../openapi.json");
    behindRef.components.schemas.NewVotes = {
      allOf: [{ $ref: `${REF_PREFIX}SpotVotes` }, { properties: { mood: {} }, required: ["mood"] }],
    };
    behindRef.components.schemas.SpotDetail!.properties!.votes = { $ref: `${REF_PREFIX}NewVotes` };
    expect(breakingChanges(shipped, behindRef)).toContain("SpotDetail.votes.mood");

    const extraBranch = await readSpec("../openapi.json");
    extraBranch.components.schemas.VideoReviewCard!.allOf!.push({ properties: { flagged: {} }, required: ["flagged"] });
    expect(breakingChanges(shipped, extraBranch)).toContain("VideoReviewCard.flagged");
  });

  test("it flags a shipped optional property that became required", async () => {
    const tightened = await readSpec("../openapi.json");
    tightened.components.schemas.SpotPhoto!.required!.push("clip");
    const flagged = breakingChanges(await readSpec("./fixtures/shipped-openapi.json"), tightened);
    expect(flagged).toContain("SpotPhoto.clip");
    expect(endingIn(flagged, ".photos[].clip").some((path) => path.startsWith("GET /v1/spots 200"))).toBe(true);
  });

  test("it walks each operation's response, also one no longer behind a shipped component", async () => {
    const inlined = await readSpec("../openapi.json");
    const response = inlined.paths["/v1/me/submissions"]!.get!.responses!["200"]!.content!["application/json"]!;
    const { schema } = flatten(inlined, response.schema!);
    response.schema = { ...schema, properties: { ...schema.properties, cursor: {} }, required: [...(schema.required ?? []), "cursor"] };
    expect(breakingChanges(await readSpec("./fixtures/shipped-openapi.json"), inlined)).toEqual(["GET /v1/me/submissions 200.cursor"]);
  });
});
