import { describe, expect, test } from "bun:test";

type Schema = {
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
};
type Spec = { components: { schemas: Record<string, Schema> } };

// A cast, not validation: both files are specs this repo generated.
const spec = async (path: string) => JSON.parse(await Bun.file(new URL(path, import.meta.url)).text()) as Spec;

/** Paths of properties `now` requires that `before` didn't have: an app built from `before` can't decode their absence. */
function newlyRequired(before: Schema, now: Schema, path: string): string[] {
  const found: string[] = [];
  if (before.properties && now.properties) {
    for (const [name, property] of Object.entries(now.properties)) {
      const earlier = before.properties[name];
      if (earlier === undefined) {
        if (now.required?.includes(name)) found.push(`${path}.${name}`);
      } else {
        found.push(...newlyRequired(earlier, property, `${path}.${name}`));
      }
    }
  }
  if (before.items && now.items) found.push(...newlyRequired(before.items, now.items, `${path}[]`));
  for (const key of ["anyOf", "oneOf", "allOf"] as const) {
    before[key]?.forEach((branch, index) => {
      const counterpart = now[key]?.[index];
      if (counterpart) found.push(...newlyRequired(branch, counterpart, `${path}.${key}[${index}]`));
    });
  }
  return found;
}

describe("response compatibility", () => {
  test("a property added to a schema the shipped app knows is optional", async () => {
    const before = (await spec("./fixtures/shipped-openapi.json")).components.schemas;
    const now = (await spec("../openapi.json")).components.schemas;
    const added = Object.entries(now).flatMap(([name, schema]) => (before[name] ? newlyRequired(before[name], schema, name) : []));
    expect(added).toEqual([]);
  });
});
