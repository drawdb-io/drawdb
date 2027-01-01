import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import sqlParser from "@drawdb/node-sql-parser";
import { build } from "vite";
import { DB } from "../src/data/constants.js";

test("imports SQLite foreign keys regardless of table declaration order", async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), "drawdb-test-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));

  // Bundle the importer so the parser's CommonJS exports load in Node.
  await build({
    configFile: false,
    logLevel: "warn",
    build: {
      ssr: "src/utils/importSQL/index.js",
      outDir,
      copyPublicDir: false,
      emptyOutDir: false,
      rolldownOptions: { output: { entryFileNames: "index.mjs" } },
    },
    ssr: { noExternal: true },
  });
  const { importSQL } = await import(pathToFileURL(join(outDir, "index.mjs")));
  const parser = new sqlParser.Parser();

  const createStatements = [
    "CREATE TABLE shops (id INTEGER PRIMARY KEY)",
    "CREATE TABLE orders (shop_id INTEGER REFERENCES shops(id) ON DELETE CASCADE)",
    "CREATE TABLE shop_orders (shop_id INTEGER, order_id INTEGER, PRIMARY KEY (shop_id, order_id))",
    "CREATE TABLE shipments (shop_id INTEGER, order_id INTEGER, FOREIGN KEY (shop_id, order_id) REFERENCES shop_orders(shop_id, order_id))",
  ];
  const cases = {
    "parent tables first": createStatements,
    "referencing tables first": [...createStatements].reverse(),
  };

  for (const [name, statements] of Object.entries(cases)) {
    await t.test(name, () => {
      const ast = parser.astify(statements.join(";\n"), {
        database: DB.SQLITE,
      });
      const { tables, relationships } = importSQL(ast, DB.SQLITE, DB.SQLITE);
      const tableById = new Map(tables.map((table) => [table.id, table]));

      assert.deepEqual(
        relationships
          .map((relationship) => {
            const source = tableById.get(relationship.startTableId);
            const target = tableById.get(relationship.endTableId);
            return {
              source: source.name,
              target: target.name,
              fields: relationship.fields.map((pair) => [
                source.fields.find((field) => field.id === pair.startFieldId)
                  .name,
                target.fields.find((field) => field.id === pair.endFieldId)
                  .name,
              ]),
              onDelete: relationship.deleteConstraint.toLowerCase(),
            };
          })
          .sort((left, right) => left.source.localeCompare(right.source)),
        [
          {
            source: "orders",
            target: "shops",
            fields: [["shop_id", "id"]],
            onDelete: "cascade",
          },
          {
            source: "shipments",
            target: "shop_orders",
            fields: [
              ["shop_id", "shop_id"],
              ["order_id", "order_id"],
            ],
            onDelete: "no action",
          },
        ],
      );
    });
  }
});
