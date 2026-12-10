import assert from "node:assert/strict";
import { after, test } from "node:test";
import sqlParser from "node-sql-parser";
import { createServer } from "vite";

const vite = await createServer({
  server: { middlewareMode: true },
  appType: "custom",
  logLevel: "error",
});
after(() => vite.close());

const { DB } = await vite.ssrLoadModule("/src/data/constants.js");
const { importSQL } = await vite.ssrLoadModule("/src/utils/importSQL/index.js");
const { exportSQL } = await vite.ssrLoadModule("/src/utils/exportSQL/index.js");
const parser = new sqlParser.Parser();
const options = { database: "SQLite" };

for (const [expression, expected] of [
  [
    "(value = 1 OR value = 2) AND value > 1",
    '("value" = 1 OR "value" = 2) AND "value" > 1',
  ],
  ["(value + 1) * 2 > 5", '("value" + 1) * 2 > 5'],
  ["value - (2 - 1) > 0", '"value" - (2 - 1) > 0'],
  ["value > 1 AND value < 5", '"value" > 1 AND "value" < 5'],
]) {
  test(`SQL import/export preserves CHECK grouping: ${expression}`, () => {
    const sql = `CREATE TABLE numbers (id INTEGER PRIMARY KEY, value INTEGER CHECK (${expression}));`;
    const ast = parser.astify(sql, options);
    const diagram = importSQL(ast, DB.SQLITE, DB.SQLITE);
    assert.equal(diagram.tables[0].fields[1].check, expected);

    const exported = exportSQL({
      ...diagram,
      database: DB.SQLITE,
      references: diagram.relationships,
      views: [],
    });
    assert.ok(exported.includes(`CHECK(${expected})`));
  });
}
